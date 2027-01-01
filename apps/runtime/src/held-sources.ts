import {
  type MediaRefusal,
  MEDIA_CONTENT_LIMITS,
  hostFileRef,
  isDocumentMimeType,
  markHiddenCharacters,
  mediaRefusal,
  paginateDocumentText,
} from "@clarkcant/contracts";
import { DOCUMENT } from "@clarkcant/data-canvas";
import { type Database, getAttachment, getBrokerArtifact } from "@clarkcant/storage";
import { validateProps } from "@clarkcant/widget-host";

import { attachmentRefFromRecord, readAttachmentBytes } from "./attachments.ts";
import { readBlob } from "./blobs.ts";
import { countPdfPages, extractPdfText } from "./pdf-text.ts";

/**
 * Files a conversation holds, read for a widget that shows them.
 *
 * A model names an ArtifactRef or an attachment; the node reads it for the person whose conversation it is, so a widget's
 * own card and a part of a composed surface are held to the same checks.
 */

/** A source this conversation holds: its bytes, the type the node recorded for it, and the name it goes by. */
export interface HeldSource {
  ref: string;
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

const DOCUMENT_INPUT_KEYS = new Set(["title", "artifactId", "attachmentId"]);
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function refuse(definitionId: string, refusal: MediaRefusal | string): never {
  throw new Error(`${definitionId} cannot be shown: ${typeof refusal === "string" ? refusal : refusal.message}`);
}

export function checkKeys(definitionId: string, props: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  const unknown = Object.keys(props).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    refuse(
      definitionId,
      `${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not something a model sets; name the source (${[...allowed].join(", ")}) and the node reads the type, size and length from the file`,
    );
  }
}

/** Exactly one of the sources, as a model named it. */
export function oneSource(definitionId: string, props: Record<string, unknown>, keys: readonly string[]): { key: string; value: string } {
  const named = keys.filter((key) => props[key] !== undefined);
  if (named.length !== 1) refuse(definitionId, mediaRefusal("source", `name exactly one source: ${keys.join(", ")}`));
  const key = named[0] as string;
  const value = props[key];
  if (typeof value !== "string" || value.trim() === "") refuse(definitionId, mediaRefusal("source", `${key} must be a non-empty string`));
  if (key !== "url" && !ID_PATTERN.test(value)) refuse(definitionId, mediaRefusal("source", `${key} is not an id this node issues`));
  return { key, value };
}

/** Whose conversation a file is read for. */
export interface SourceScope {
  principalId: string;
  conversationId: string;
}

/**
 * Read a file this conversation holds, for the person who placed the widget.
 *
 * One answer for absent, someone else's, another conversation's and unsealed, as the content routes give: the
 * difference would let a model ask which ids exist.
 */
export function heldSource(db: Database, dataDir: string, scope: SourceScope, source: { key: string; value: string }): HeldSource | MediaRefusal {
  const missing = mediaRefusal("not-found", `there is no file with that ${source.key} in this conversation`);
  if (source.key === "artifactId") {
    const record = getBrokerArtifact(db, source.value);
    if (
      record === undefined ||
      record.ownerPrincipalId !== scope.principalId ||
      record.conversationId !== scope.conversationId ||
      record.state !== "sealed" ||
      record.blobPath === undefined
    ) {
      return missing;
    }
    const blob = readBlob({ dataDir, blobPath: record.blobPath });
    if (!blob.ok) return mediaRefusal("not-found", blob.message);
    return { ref: hostFileRef("artifact", record.artifactId), name: record.name, mimeType: record.mimeType, bytes: blob.bytes };
  }
  const record = getAttachment(db, source.value, scope.principalId);
  if (record === undefined || record.conversationId !== scope.conversationId) return missing;
  const blob = readAttachmentBytes(dataDir, attachmentRefFromRecord(record));
  if (!blob.ok) return mediaRefusal("not-found", blob.message);
  return { ref: hostFileRef("attachment", record.attachmentId), name: record.filename, mimeType: record.mime, bytes: blob.bytes };
}

/** Code points in UTF-8 bytes, counted without decoding: every byte that does not continue a sequence starts one. */
function utf8CodePoints(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) if ((byte & 0xc0) !== 0x80) count += 1;
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 1 : 0;
  return count - bom;
}

const MAX_DOCUMENT_NAME = 255;
const MAX_SOURCE_PAGES = 100_000;

/**
 * A document preview's props, from the file a model named: its text read by the node and cut into pages, with a
 * sentence saying what it is. Throws with the reason, which the model is told.
 */
export function readDocumentProps(
  db: Database,
  dataDir: string,
  scope: SourceScope,
  props: Record<string, unknown>,
): { props: Record<string, unknown>; fallback: string } {
  checkKeys(DOCUMENT.id, props, DOCUMENT_INPUT_KEYS);
  const title = props.title;
  if (title !== undefined && typeof title !== "string") refuse(DOCUMENT.id, "props.title must be text");
  const source = oneSource(DOCUMENT.id, props, ["artifactId", "attachmentId"]);
  const held = heldSource(db, dataDir, scope, source);
  if (!("bytes" in held)) refuse(DOCUMENT.id, held);
  if (!isDocumentMimeType(held.mimeType)) {
    refuse(DOCUMENT.id, mediaRefusal("type-not-allowed", `that file is ${held.mimeType}; a preview reads a PDF or a text file`));
  }

  let text: string;
  let knownTotalChars: number | undefined;
  let sourcePages: number | undefined;
  if (held.mimeType === "application/pdf") {
    const extracted = extractPdfText(held.bytes);
    if (!extracted.ok) refuse(DOCUMENT.id, `its text could not be read: ${extracted.reason}`);
    text = extracted.text;
    const counted = countPdfPages(held.bytes);
    sourcePages = counted === undefined || counted < 1 ? undefined : Math.min(counted, MAX_SOURCE_PAGES);
  } else {
    // Only the beginning a preview can show is decoded (a code point is at most four bytes); the rest is counted.
    const head = held.bytes.subarray(0, MEDIA_CONTENT_LIMITS.maxDocumentChars * 4);
    text = new TextDecoder("utf-8", { fatal: false }).decode(head, { stream: true });
    if (head.byteLength < held.bytes.byteLength) knownTotalChars = utf8CodePoints(held.bytes);
  }
  const preview = paginateDocumentText(text, knownTotalChars);
  const stored: Record<string, unknown> = {
    ...(typeof title === "string" && title.trim() !== "" ? { title: title.trim() } : {}),
    // A name a schema can hold: long names are clipped by code point, never mid-character.
    name: Array.from(held.name).slice(0, MAX_DOCUMENT_NAME).join(""),
    mimeType: held.mimeType,
    documentRef: held.ref,
    pages: preview.pages,
    ...(sourcePages === undefined ? {} : { sourcePages }),
    totalChars: preview.totalChars,
    truncated: preview.truncated,
  };
  const schema = validateProps(DOCUMENT, stored);
  if (!schema.ok) refuse(DOCUMENT.id, `its props do not fit its schema: ${schema.problems.join(", ")}`);
  const pageWord = preview.pages.length === 1 ? "page" : "pages";
  const fallback =
    `Document: ${markHiddenCharacters(held.name).text} — a text preview in ${String(preview.pages.length)} ${pageWord}` +
    `${sourcePages === undefined ? "" : ` of a ${String(sourcePages)}-page PDF`}${preview.truncated ? ", cut short" : ""}.`;
  return { props: stored, fallback };
}
