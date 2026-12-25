import { normaliseIntentText } from "@clarkcant/core";
import {
  getAttachment,
  getBrokerArtifact,
  getSavedToolVersion,
  readLibraryWidgetState,
  type Database,
} from "@clarkcant/storage";

import { readBlobRange } from "../blobs.ts";

/**
 * Whether the words a person searches for are inside a thing the library lists, read from what the node already keeps
 * and only for the person who owns it. There is no index: each search reads again, within a budget, and says when the
 * budget left something unread.
 *
 * Text is what is searched: saved tools' and widgets' own words, and files whose type is text. A PDF, an office file or
 * a picture is found by its name only.
 */

export const CONTENT_SEARCH_LIMITS = Object.freeze({
  /** The most read from one file. */
  fileBytes: 1024 * 1024,
  /** The most read from files for one search. */
  totalBytes: 24 * 1024 * 1024,
});

const TEXT_TYPES = /^(?:text\/|application\/(?:json|x-ndjson)$)/;

/** Keys whose values name or date things rather than saying anything. */
const NOT_WORDS = new Set([
  "artifactId",
  "attachmentId",
  "at",
  "by",
  "definitionRef",
  "digest",
  "hash",
  "id",
  "instanceId",
  "mimeType",
  "packageDigest",
  "time",
  "type",
  "version",
]);

interface Found {
  words: string[];
  /** The files the value names, which hold more of its words. */
  files: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Versions of one thing, each naming its file: only the newest says what the thing holds now. */
function currentOf(list: readonly unknown[]): readonly unknown[] {
  if (list.length < 2 || !list.every((entry) => isRecord(entry) && Number.isInteger(entry["n"]) && isRecord(entry["ref"]))) return list;
  return [list.reduce((latest, entry) => ((entry as { n: number }).n > (latest as { n: number }).n ? entry : latest))];
}

function collect(value: unknown, found: Found, depth = 0): void {
  if (depth > 12) return;
  if (typeof value === "string") {
    found.words.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of currentOf(value)) collect(entry, found, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  if (typeof value["artifactId"] === "string") {
    found.files.push(value["artifactId"]);
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    // What was undone is no longer part of the thing.
    if (key === "redo" || NOT_WORDS.has(key)) continue;
    collect(entry, found, depth + 1);
  }
}

export interface ContentSearch {
  savedTool(toolId: string, version: number): boolean;
  /** A finished file, or one a message carried. */
  file(source: "artifact" | "attachment", id: string): boolean;
  /** A placed widget: its props, its saved state and the current files that state names. */
  widget(instanceId: string, document: string, extra?: unknown): boolean;
  /** Whether something was left unread, so a miss is not proof the words are nowhere. */
  partial(): boolean;
}

export function contentSearch(input: { db: Database; dataDir: string; owner: string; needle: string }): ContentSearch {
  const { db, dataDir, owner, needle } = input;
  let spent = 0;
  let partial = false;

  const holds = (text: string): boolean => normaliseIntentText(text).includes(needle);

  const readText = (blobPath: string, sizeBytes: number): string | undefined => {
    const length = Math.min(sizeBytes, CONTENT_SEARCH_LIMITS.fileBytes);
    if (spent + length > CONTENT_SEARCH_LIMITS.totalBytes) {
      partial = true;
      return undefined;
    }
    if (sizeBytes > length) partial = true;
    if (length === 0) return "";
    spent += length;
    const read = readBlobRange({ dataDir, location: { blobPath }, offset: 0, length });
    // A file whose bytes are gone is reported by the routes that open it; here it simply holds no words.
    return read.ok ? new TextDecoder("utf-8", { fatal: false }).decode(read.bytes) : undefined;
  };

  /** The words of a text file: a JSON file's values, so its keys and ids never match, and anything else as written. */
  const textHolds = (mimeType: string, blobPath: string, sizeBytes: number): boolean => {
    if (!TEXT_TYPES.test(mimeType)) return false;
    const text = readText(blobPath, sizeBytes);
    if (text === undefined) return false;
    if (mimeType === "application/json") {
      try {
        const found: Found = { words: [], files: [] };
        collect(JSON.parse(text) as unknown, found);
        return holds(found.words.join("\n"));
      } catch {
        /* cut short or not JSON after all: searched as written */
      }
    }
    return holds(mimeType === "text/html" ? text.replace(/<[^>]*>/g, " ") : text);
  };

  const artifactHolds = (artifactId: string): boolean => {
    const record = getBrokerArtifact(db, artifactId);
    if (record === undefined || record.ownerPrincipalId !== owner || record.state !== "sealed" || record.blobPath === undefined) return false;
    return textHolds(record.mimeType, record.blobPath, record.sizeBytes);
  };

  const valueHolds = (value: unknown): boolean => {
    const found: Found = { words: [], files: [] };
    collect(value, found);
    return holds(found.words.join("\n")) || found.files.some(artifactHolds);
  };

  const parsed = (text: string): unknown => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return undefined;
    }
  };

  return {
    savedTool: (toolId, version) => valueHolds(getSavedToolVersion(db, toolId, version)?.document),
    file: (source, id) => {
      if (source === "artifact") return artifactHolds(id);
      const record = getAttachment(db, id, owner);
      return record !== undefined && textHolds(record.mime, record.blobPath, record.sizeBytes);
    },
    widget: (instanceId, document, extra) => {
      const props = (parsed(document) as { props?: unknown } | undefined)?.props;
      const state = readLibraryWidgetState(db, instanceId, owner);
      return valueHolds([props, state === undefined ? undefined : parsed(state), extra]);
    },
    partial: () => partial,
  };
}
