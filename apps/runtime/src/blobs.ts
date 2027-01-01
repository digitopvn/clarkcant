import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { join, resolve } from "node:path";

import { DOCX_MIME_TYPE } from "@clarkcant/contracts";

import { isWithinRoot } from "./path-roots.ts";
import { isStaticSvg } from "./svg-static.ts";
import { sniffVideo } from "./video-content.ts";

/**
 * The node's blob store.
 *
 * One writer for every kind of byte this node keeps — an imported image, an attached file — because
 * a second writer is how a store acquires two naming schemes, two digest implementations and two
 * file modes, and only one of them gets the mode right. The image store already wrote
 * content-addressed names with `mode: 0o600` under `dataDir/blobs`; this module is that code, lifted
 * out so an attachment cannot land world-readable beside the node's identity file by accident.
 *
 * Three properties are load-bearing:
 *
 * - **Content-addressed.** The name is the first 32 hex characters of the SHA-256 of the bytes, so
 *   identical files are one file and a name cannot be chosen by a caller.
 * - **Owner-only.** `mode: 0o600`. These bytes are the user's; nobody else on the machine has a
 *   reason to read them, and a default umask would otherwise hand them to every account on the host.
 * - **Containment re-checked on read.** A row in the database is a reference, and a reference that
 *   was edited by hand must not become an arbitrary file read, so the resolved path is checked
 *   against the blob root before anything is opened. A length or pattern limit is not a security
 *   boundary; this check is.
 */

export function blobsDir(dataDir: string): string {
  return join(dataDir, "blobs");
}

export type BlobWriteResult = {
  /** Absolute path on this node. Never returned to a client and never put in a prompt. */
  blobPath: string;
  /** `sha256:<64 hex>`, the same shape the image store records. */
  digest: string;
  /** The file name inside the blob directory: content-addressed, and not a path. */
  blobRef: string;
};

export function writeBlob(input: {
  dataDir: string;
  bytes: Uint8Array;
  /** File extension without the dot, e.g. `png`, `pdf`, `md`. */
  extension: string;
}): BlobWriteResult {
  const digest = `sha256:${createHash("sha256").update(input.bytes).digest("hex")}`;
  const directory = blobsDir(input.dataDir);
  mkdirSync(directory, { recursive: true });
  const blobRef = `${digest.slice("sha256:".length, "sha256:".length + 32)}.${input.extension}`;
  const blobPath = join(directory, blobRef);
  writeFileSync(blobPath, input.bytes, { mode: 0o600 });
  return { blobPath, digest, blobRef };
}

export type BlobReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: "BLOB_MISSING" | "BLOB_PATH_ESCAPES_ROOT"; message: string };

/**
 * Read back the bytes a stored row points at.
 *
 * `BLOB_MISSING` is deliberately distinct from a server fault: a row whose bytes are gone is a
 * missing file the interface can explain, and the row stays so the reader can see what was there.
 */
export function readBlob(input: { dataDir: string; blobPath: string }): BlobReadResult {
  const root = resolve(blobsDir(input.dataDir));
  const target = resolve(input.blobPath);
  if (!isWithinRoot(root, target)) {
    return {
      ok: false,
      code: "BLOB_PATH_ESCAPES_ROOT",
      message: "the stored blob path is outside the blob directory",
    };
  }
  try {
    return { ok: true, bytes: readFileSync(target) };
  } catch {
    return { ok: false, code: "BLOB_MISSING", message: "the stored bytes for that file are no longer on disk" };
  }
}

/**
 * The 32 hex characters a blob file is named by, or nothing when the digest is not one we wrote.
 *
 * This is also the traversal guard. The digest arrives from a peer — it is what an artifact offer
 * names — and a caller that could choose the file name could ask for any file on the machine, so the
 * shape is checked before anything is joined to a directory.
 */
export function digestPrefix(digest: string): string | undefined {
  const hex = digest.startsWith("sha256:") ? digest.slice("sha256:".length) : "";
  return /^[0-9a-f]{64}$/.test(hex) ? hex.slice(0, 32) : undefined;
}

/**
 * Where the bytes for a digest live, if this node holds them.
 *
 * The blob directory is content-addressed, but a file name also carries the extension, and an
 * extension is not recoverable from a digest. So the lookup matches the digest's own prefix rather
 * than guessing one, which is also what lets two nodes agree about an artifact without agreeing about
 * what to call it.
 */
export function blobPathForDigest(input: { dataDir: string; digest: string }): string | undefined {
  const prefix = digestPrefix(input.digest);
  if (prefix === undefined) return undefined;
  const directory = blobsDir(input.dataDir);
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    // No blob directory yet is the same answer as no blob: nothing here holds those bytes.
    return undefined;
  }
  const match = entries.find((entry) => entry.startsWith(`${prefix}.`));
  return match === undefined ? undefined : join(directory, match);
}

/** Remove bytes this node wrote. A file that is already gone is not an error. */
export function removeBlob(input: { dataDir: string; blobPath: string }): boolean {
  const root = resolve(blobsDir(input.dataDir));
  const target = resolve(input.blobPath);
  if (!isWithinRoot(root, target)) return false;
  try {
    unlinkSync(target);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * Chunked writes
 * ------------------------------------------------------------------ */

/*
 * Bytes a widget is still writing.
 *
 * A working artifact arrives a chunk at a time, and its content address is not known until the last chunk has: so its
 * bytes are staged under `blobs/staging/`, appended in order, and moved into the content-addressed store when they are
 * sealed. This stays in the one writer on purpose — the staging file gets the same owner-only mode and the same
 * containment check as every other blob, and sealing names it exactly as `writeBlob` would have.
 *
 * A staging ref is a file name the node chose (`<artifactId>.part`), checked by pattern before it is joined to a
 * directory, and never a path a caller supplies.
 */

const STAGING_REF_PATTERN = /^[A-Za-z0-9_-]{1,120}\.part$/;

export function stagingDir(dataDir: string): string {
  return join(blobsDir(dataDir), "staging");
}

/** The staging file for a ref, or nothing when the ref is not one this module would have made. */
function stagingPath(dataDir: string, stagingRef: string): string | undefined {
  if (!STAGING_REF_PATTERN.test(stagingRef)) return undefined;
  const directory = resolve(stagingDir(dataDir));
  const target = resolve(directory, stagingRef);
  return isWithinRoot(directory, target) ? target : undefined;
}

export type StagedBlobResult =
  | { ok: true; sizeBytes: number }
  | { ok: false; code: "STAGING_REF_INVALID" | "STAGING_MISSING" | "STAGING_OFFSET_MISMATCH"; message: string; sizeBytes?: number };

/** Start an empty staged file. Refuses to reuse one that exists, so two artifacts cannot share staged bytes. */
export function createStagedBlob(input: { dataDir: string; stagingRef: string }): StagedBlobResult {
  const target = stagingPath(input.dataDir, input.stagingRef);
  if (target === undefined) return { ok: false, code: "STAGING_REF_INVALID", message: "that staging name is not one the node makes" };
  mkdirSync(stagingDir(input.dataDir), { recursive: true });
  writeFileSync(target, new Uint8Array(), { mode: 0o600, flag: "wx" });
  return { ok: true, sizeBytes: 0 };
}

/**
 * Append one chunk at the offset the writer expects.
 *
 * The offset is the writer's view of how long the file is, and a mismatch is refused rather than appended: a chunk
 * sent twice, or two writers racing, would otherwise be stored twice or out of order and nobody would find out until
 * the file was read.
 */
export function appendStagedBlob(input: {
  dataDir: string;
  stagingRef: string;
  expectedSize: number;
  bytes: Uint8Array;
}): StagedBlobResult {
  const target = stagingPath(input.dataDir, input.stagingRef);
  if (target === undefined) return { ok: false, code: "STAGING_REF_INVALID", message: "that staging name is not one the node makes" };
  let current: number;
  try {
    current = statSync(target).size;
  } catch {
    return { ok: false, code: "STAGING_MISSING", message: "the staged bytes for that artifact are no longer on disk" };
  }
  if (current !== input.expectedSize) {
    return {
      ok: false,
      code: "STAGING_OFFSET_MISMATCH",
      message: `the artifact is ${current} bytes long, so a chunk for offset ${input.expectedSize} does not follow it`,
      sizeBytes: current,
    };
  }
  appendFileSync(target, input.bytes, { mode: 0o600 });
  return { ok: true, sizeBytes: current + input.bytes.byteLength };
}

/** Every staged byte, for sniffing before the bytes are sealed. */
export function readStagedBlob(input: { dataDir: string; stagingRef: string }): BlobReadResult {
  const target = stagingPath(input.dataDir, input.stagingRef);
  if (target === undefined) {
    return { ok: false, code: "BLOB_PATH_ESCAPES_ROOT", message: "that staging name is not one the node makes" };
  }
  try {
    return { ok: true, bytes: readFileSync(target) };
  } catch {
    return { ok: false, code: "BLOB_MISSING", message: "the staged bytes for that artifact are no longer on disk" };
  }
}

/**
 * Move staged bytes into the content-addressed store.
 *
 * Named exactly as `writeBlob` names bytes, so a sealed artifact and an attachment of the same content are one file.
 * When that file already exists the staged copy is dropped rather than written over it.
 */
export function sealStagedBlob(input: {
  dataDir: string;
  stagingRef: string;
  extension: string;
}): (BlobWriteResult & { ok: true; sizeBytes: number }) | Extract<BlobReadResult, { ok: false }> {
  const staged = readStagedBlob(input);
  if (!staged.ok) return staged;
  const target = stagingPath(input.dataDir, input.stagingRef);
  if (target === undefined) {
    return { ok: false, code: "BLOB_PATH_ESCAPES_ROOT", message: "that staging name is not one the node makes" };
  }
  const digest = `sha256:${createHash("sha256").update(staged.bytes).digest("hex")}`;
  const blobRef = `${digest.slice("sha256:".length, "sha256:".length + 32)}.${input.extension}`;
  const blobPath = join(blobsDir(input.dataDir), blobRef);
  if (existsSync(blobPath)) unlinkSync(target);
  else renameSync(target, blobPath);
  return { ok: true, blobPath, digest, blobRef, sizeBytes: staged.bytes.byteLength };
}

/** Drop staged bytes nobody will seal. A file that is already gone is not an error. */
export function removeStagedBlob(input: { dataDir: string; stagingRef: string }): boolean {
  const target = stagingPath(input.dataDir, input.stagingRef);
  if (target === undefined) return false;
  try {
    unlinkSync(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read a bounded range of stored bytes, sealed or staged.
 *
 * The caller has already bounded `length` (`checkArtifactRange`); this reads at most that many bytes from `offset`
 * and never the whole file, so a reader walking a large artifact holds one chunk at a time.
 */
export function readBlobRange(input: BlobRangeInput): BlobReadResult {
  const target = rangeTarget(input);
  if (target === undefined) return ESCAPES_ROOT;
  let descriptor: number;
  try {
    descriptor = openSync(target, "r");
  } catch {
    return { ok: false, code: "BLOB_MISSING", message: "the stored bytes for that file are no longer on disk" };
  }
  try {
    const buffer = Buffer.alloc(Math.max(0, input.length));
    const read = input.length === 0 ? 0 : readSync(descriptor, buffer, 0, input.length, input.offset);
    return { ok: true, bytes: buffer.subarray(0, read) };
  } finally {
    closeSync(descriptor);
  }
}

/**
 * `readBlobRange` off the main thread: the open and the read run on the I/O pool, so a package service streaming a
 * large file through the node does not hold every other conversation on the node while the disk answers.
 */
export async function readBlobRangeAsync(input: BlobRangeInput): Promise<BlobReadResult> {
  const target = rangeTarget(input);
  if (target === undefined) return ESCAPES_ROOT;
  let handle: FileHandle;
  try {
    handle = await open(target, "r");
  } catch {
    return { ok: false, code: "BLOB_MISSING", message: "the stored bytes for that file are no longer on disk" };
  }
  try {
    const buffer = Buffer.alloc(Math.max(0, input.length));
    const read = input.length === 0 ? 0 : (await handle.read(buffer, 0, input.length, input.offset)).bytesRead;
    return { ok: true, bytes: buffer.subarray(0, read) };
  } finally {
    await handle.close();
  }
}

interface BlobRangeInput {
  dataDir: string;
  location: { blobPath: string } | { stagingRef: string };
  offset: number;
  length: number;
}

const ESCAPES_ROOT: BlobReadResult = {
  ok: false,
  code: "BLOB_PATH_ESCAPES_ROOT",
  message: "the stored blob path is outside the blob directory",
};

/** The file a range is read from, or undefined when a stored path would leave the blob directory. */
function rangeTarget(input: BlobRangeInput): string | undefined {
  if ("stagingRef" in input.location) return stagingPath(input.dataDir, input.location.stagingRef);
  const root = resolve(blobsDir(input.dataDir));
  const candidate = resolve(input.location.blobPath);
  return isWithinRoot(root, candidate) ? candidate : undefined;
}

/* ------------------------------------------------------------------ *
 * What the bytes actually are
 * ------------------------------------------------------------------ */

export const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

export type ImageFormat = {
  mimeType: (typeof ALLOWED_IMAGE_TYPES)[number];
  width: number | undefined;
  height: number | undefined;
};

/**
 * Identify an image from its own bytes.
 *
 * The declared MIME type is not trusted and the extension is not consulted, because both are
 * supplied by whoever is uploading. This is the one implementation: the image importer needs the
 * dimensions it returns, and the attachment path needs the format, and neither may disagree.
 */
export function detectImageFormat(bytes: Uint8Array): ImageFormat | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG: 89 50 4E 47 0D 0A 1A 0A, then IHDR at offset 16.
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: "image/png", width: view.getUint32(16), height: view.getUint32(20) };
  }

  // JPEG: FF D8 FF, then scan for a start-of-frame marker carrying the dimensions.
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let offset = 2;
    while (offset + 9 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1] ?? 0;
      const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isStartOfFrame) {
        return {
          mimeType: "image/jpeg",
          height: view.getUint16(offset + 5),
          width: view.getUint16(offset + 7),
        };
      }
      const length = view.getUint16(offset + 2);
      if (length < 2) break;
      offset += 2 + length;
    }
    return { mimeType: "image/jpeg", width: undefined, height: undefined };
  }

  // GIF: "GIF87a" or "GIF89a", little-endian dimensions.
  if (bytes.byteLength >= 10 && String.fromCharCode(...bytes.subarray(0, 3)) === "GIF") {
    return { mimeType: "image/gif", width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }

  // WebP: "RIFF" .... "WEBP".
  if (
    bytes.byteLength >= 16 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  ) {
    const chunk = String.fromCharCode(...bytes.subarray(12, 16));
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24] ?? 0) + ((bytes[25] ?? 0) << 8) + ((bytes[26] ?? 0) << 16);
      const height = 1 + (bytes[27] ?? 0) + ((bytes[28] ?? 0) << 8) + ((bytes[29] ?? 0) << 16);
      return { mimeType: "image/webp", width, height };
    }
    // A plain lossy file is one key frame, a plain lossless one a stream that opens with its size less one.
    if (chunk === "VP8 " && bytes.byteLength >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { mimeType: "image/webp", width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    }
    if (chunk === "VP8L" && bytes.byteLength >= 25 && bytes[20] === 0x2f) {
      const size = view.getUint32(21, true);
      return { mimeType: "image/webp", width: 1 + (size & 0x3fff), height: 1 + ((size >>> 14) & 0x3fff) };
    }
    return { mimeType: "image/webp", width: undefined, height: undefined };
  }

  return undefined;
}

export type ContentTypeSniff =
  | { ok: true; mime: string; extension: string }
  | { ok: false; code: "ATTACHMENT_TYPE_MISMATCH" | "ATTACHMENT_TYPE_UNSUPPORTED"; message: string };

/**
 * Decide what an uploaded file is, from its bytes.
 *
 * The declared type is a claim and this is the check that has to hold: a declared `image/png` whose
 * bytes are a zip is refused, and a refused candidate is never stored under the type the client
 * asked for. `text/html` is not in this set and cannot be reached here, which is what keeps the
 * content route from ever serving a document that a browser would execute.
 *
 * Text has no magic bytes, so the test is the honest one: it must decode as UTF-8 and must not carry
 * a NUL byte in its first kilobyte. A binary file that happens to pass that test would be treated as
 * text and inlined into a prompt, which is a wrong answer rather than an unsafe one.
 */
export function sniffContentType(bytes: Uint8Array, declaredMime: string): ContentTypeSniff {
  if (bytes.byteLength === 0) {
    return { ok: false, code: "ATTACHMENT_TYPE_UNSUPPORTED", message: "the file is empty" };
  }

  const declared = declaredMime.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  const image = detectImageFormat(bytes);
  if (image !== undefined) {
    if (declared !== "" && declared !== image.mimeType) {
      return {
        ok: false,
        code: "ATTACHMENT_TYPE_MISMATCH",
        message: `the file is a ${image.mimeType} but was declared as ${declared}`,
      };
    }
    return { ok: true, mime: image.mimeType, extension: image.mimeType === "image/jpeg" ? "jpg" : image.mimeType.split("/")[1] ?? "bin" };
  }

  if (hasPdfHeader(bytes)) {
    if (declared !== "" && declared !== "application/pdf") {
      return {
        ok: false,
        code: "ATTACHMENT_TYPE_MISMATCH",
        message: `the file is a pdf but was declared as ${declared}`,
      };
    }
    return { ok: true, mime: "application/pdf", extension: "pdf" };
  }

  if (hasWavHeader(bytes)) {
    if (declared !== "" && !WAV_MIMES.includes(declared)) {
      return {
        ok: false,
        code: "ATTACHMENT_TYPE_MISMATCH",
        message: `the file is a wav but was declared as ${declared}`,
      };
    }
    return { ok: true, mime: "audio/wav", extension: "wav" };
  }

  const video = sniffVideo(bytes);
  if (video !== undefined) {
    if (declared !== "" && declared !== video) {
      return { ok: false, code: "ATTACHMENT_TYPE_MISMATCH", message: `the file is a ${video} but was declared as ${declared}` };
    }
    return { ok: true, mime: video, extension: video === "video/mp4" ? "mp4" : "webm" };
  }

  if (looksLikeText(bytes)) {
    const textMime = declared === "" ? "text/plain" : declared;
    if (!TEXT_MIMES.includes(textMime)) {
      return {
        ok: false,
        code: "ATTACHMENT_TYPE_MISMATCH",
        message: `the file reads as text but was declared as ${declared}`,
      };
    }
    return { ok: true, mime: textMime, extension: extensionForText(textMime) };
  }

  return {
    ok: false,
    code: "ATTACHMENT_TYPE_UNSUPPORTED",
    message: declared === "" ? "the file is not an image, a pdf, a wav, an mp4 or webm video, or readable text" : `${declared} does not match the file's bytes`,
  };
}

/**
 * `sniffContentType` for a file a widget made, which may also be an export type: an office document is a zip holding a
 * Word document, and an SVG is text whose root is `<svg>`.
 */
export function sniffArtifactType(bytes: Uint8Array, declaredMime: string): ContentTypeSniff {
  const declared = declaredMime.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  if (declared === DOCX_MIME_TYPE) {
    const zip = bytes.byteLength > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
    // Entry names are stored in the clear, whatever each entry's bytes are compressed with.
    const names = zip ? Buffer.from(bytes) : undefined;
    return names?.includes("[Content_Types].xml") === true && names.includes("word/document.xml")
      ? { ok: true, mime: declared, extension: "docx" }
      : { ok: false, code: "ATTACHMENT_TYPE_MISMATCH", message: "the bytes are not a Word document" };
  }
  if (declared === "image/svg+xml") {
    return looksLikeText(bytes) && isStaticSvg(new TextDecoder().decode(bytes))
      ? { ok: true, mime: declared, extension: "svg" }
      : { ok: false, code: "ATTACHMENT_TYPE_MISMATCH", message: "the bytes are not an SVG drawing that runs and loads nothing" };
  }
  return sniffContentType(bytes, declaredMime);
}

const TEXT_MIMES: readonly string[] = ["text/plain", "text/markdown", "text/csv", "text/tab-separated-values", "application/json"];

function extensionForText(mime: string): string {
  if (mime === "text/markdown") return "md";
  if (mime === "text/csv") return "csv";
  if (mime === "text/tab-separated-values") return "tsv";
  if (mime === "application/json") return "json";
  return "txt";
}

/** The names systems give a WAV file. The node stores it as `audio/wav` whichever one was declared. */
const WAV_MIMES: readonly string[] = ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"];

/** A RIFF container whose form type is WAVE: the twelve bytes every WAV file starts with. */
function hasWavHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WAVE"
  );
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 5 && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-";
}

/**
 * Whether the bytes are plausibly text.
 *
 * Three conditions, all cheap, and the middle one is what stops a binary file from being treated as
 * text just because it happens to decode: no NUL anywhere in the first kilobyte, no control byte
 * other than tab, newline and carriage return, and the whole thing decodes as UTF-8. `TextDecoder`
 * with `fatal` is the platform doing the decoding rather than a hand-rolled table.
 *
 * A zip header (`PK\x03\x04`) is the case this exists for: it decodes as UTF-8 and carries no NUL,
 * so without the control-byte test it would be inlined into a prompt as text.
 */
function looksLikeText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 1024);
  for (const byte of head) {
    if (byte === 0) return false;
    const printable = byte === 0x09 || byte === 0x0a || byte === 0x0d || (byte >= 0x20 && byte !== 0x7f);
    if (!printable) return false;
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}
