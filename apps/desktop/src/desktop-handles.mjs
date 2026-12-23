/**
 * What a handle stands for, kept in the main process.
 *
 * A handle is random, short-lived and means nothing outside this process. Behind it is a file's path, a piece of text or
 * a picture's bytes; in front of it is a description that never contains the path. A file is remembered together with
 * what it was — the same file on disk, its size, its modification time and, when it is small enough to read cheaply, a
 * digest — and a handle whose file is no longer that is refused rather than answered with whatever is there now.
 */

import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";

import { NoAnswer, createFileWait } from "./desktop-file-wait.mjs";

/** How long a handle lives. Long enough to say what to do with it, short enough that a forgotten one is gone. */
export const HANDLE_TTL_MS = 5 * 60_000;

/** Handles alive at once, and the bytes of text and pictures they may hold together. The oldest go first. */
export const MAX_HANDLES = 32;
export const MAX_HELD_BYTES = 128 * 1024 * 1024;

/** The largest file a handle may stand for: the node's own ceiling for one attachment. */
export const MAX_FILE_BYTES = 26_214_400;

/** Files up to this size are read once when they are pointed out, so a change that keeps size and time is noticed too. */
const DIGEST_UP_TO_BYTES = 8 * 1024 * 1024;

const MAX_TEXT_BYTES = 64 * 1024;

/**
 * Names that hold keys and passwords by convention. Selecting one is far more often an accident than a request. The
 * node's file search keeps the same list (`apps/runtime/src/secret-files.ts`), and a test holds the two together: this
 * file stays free of workspace imports.
 */
export const SENSITIVE_NAMES = new Set([".netrc", ".npmrc", ".pgpass", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "credentials", "credentials.json"]);
export const SENSITIVE_ENDINGS = [".pem", ".key", ".p12", ".pfx", ".kdb", ".kdbx", ".jks", ".keystore", ".ppk", ".agilekeychain", ".opvault"];

export function isSensitiveFileName(name) {
  const lower = name.toLowerCase();
  return SENSITIVE_NAMES.has(lower) || lower === ".env" || lower.startsWith(".env.") || SENSITIVE_ENDINGS.some((ending) => lower.endsWith(ending));
}

export const digestOf = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const revisionOf = (stat, digest) => `file:${stat.size}:${stat.mtimeNs}:${digest ?? "-"}`;

/** Codes the handle store answers with instead of throwing: a file system's message names the path. */
class Refused extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * Open a file without following a link in its last part and hand it over with what it is. The checks and the read go
 * through one open file, so the file cannot be exchanged between them.
 */
async function withFile(files, path, use) {
  let file;
  try {
    // Neither flag exists on Windows, where they are left out.
    file = await files.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (cause) {
    throw new Refused(cause?.code === "ENOENT" ? "SOURCE_CHANGED" : "READ_FAILED");
  }
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile()) throw new Refused("READ_FAILED");
    if (stat.size > BigInt(MAX_FILE_BYTES)) throw new Refused("TOO_LARGE");
    const read = async () => {
      // One byte more than it says it holds: a file that never ends is noticed instead of filling the memory.
      const bytes = Buffer.alloc(Number(stat.size) + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      // Written to while it was being read: neither the old content nor the new.
      const after = await file.stat({ bigint: true });
      if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || BigInt(length) !== stat.size) throw new Refused("SOURCE_CHANGED");
      return bytes.subarray(0, length);
    };
    return await use(stat, read);
  } catch (cause) {
    throw cause instanceof Refused ? cause : new Refused("READ_FAILED");
  } finally {
    await file.close().catch(() => undefined);
  }
}

/**
 * @param {{
 *   now?: () => number,
 *   ttlMs?: number,
 *   files?: { open: typeof open, realpath: typeof realpath },
 *   wait?: ReturnType<typeof createFileWait>,
 * }} [options]
 */
export function createDesktopHandles(options = {}) {
  const files = options.files ?? { open, realpath };
  const wait = options.wait ?? createFileWait();
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? HANDLE_TTL_MS;
  /** @type {Map<string, Record<string, any>>} */
  const entries = new Map();
  let sweep;

  const expired = (entry) => now() >= entry.observedAt + ttlMs;
  const discardExpired = () => {
    clearTimeout(sweep);
    for (const [handle, entry] of entries) if (expired(entry)) entries.delete(handle);
    const [oldest] = entries.values();
    if (oldest === undefined) return;
    sweep = setTimeout(discardExpired, Math.max(1_000, oldest.observedAt + ttlMs - now()));
    // The bytes must not outlive their handle, but waiting for that must not keep the app running.
    sweep.unref?.();
  };

  const remember = (entry) => {
    const handle = `dc_${randomBytes(16).toString("hex")}`;
    entries.set(handle, { ...entry, observedAt: now() });
    let held = 0;
    for (const kept of entries.values()) held += kept.bytes?.length ?? 0;
    for (const [oldest, kept] of entries) {
      if (oldest === handle || (entries.size <= MAX_HANDLES && held <= MAX_HELD_BYTES)) break;
      entries.delete(oldest);
      held -= kept.bytes?.length ?? 0;
    }
    discardExpired();
    return handle;
  };

  /** The entry behind a handle, or the reason there is none to use. */
  const find = (handle) => {
    const entry = typeof handle === "string" ? entries.get(handle) : undefined;
    if (entry === undefined) return { ok: false, refused: "HANDLE_UNKNOWN" };
    if (expired(entry)) {
      entries.delete(handle);
      return { ok: false, refused: "HANDLE_EXPIRED" };
    }
    return { ok: true, entry };
  };

  return {
    ttlMs,

    /**
     * Remember a file the person pointed out.
     *
     * @param {string} path
     * @param {Record<string, unknown>} source
     * @returns {Promise<{ ok: true, handle: string } | { ok: false, skipped: "not-a-file" | "sensitive" | "too-large" | "no-answer" }>}
     */
    async rememberFile(path, source) {
      if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) return { ok: false, skipped: "not-a-file" };
      const label = basename(path);
      if (isSensitiveFileName(label)) return { ok: false, skipped: "sensitive" };
      try {
        const seen = await wait.look(async () => {
          const real = await files.realpath(path);
          // A link with a harmless name still leads to what it leads to.
          if (isSensitiveFileName(basename(real))) return undefined;
          return withFile(files, real, async (stat, read) => ({
            path: real,
            identity: `${stat.dev}:${stat.ino}`,
            sizeBytes: Number(stat.size),
            revision: revisionOf(stat, stat.size <= BigInt(DIGEST_UP_TO_BYTES) ? digestOf(await read()) : undefined),
          }));
        });
        if (seen === undefined) return { ok: false, skipped: "sensitive" };
        return { ok: true, handle: remember({ kind: "file", label, source, ...seen }) };
      } catch (cause) {
        if (cause instanceof NoAnswer) return { ok: false, skipped: "no-answer" };
        return { ok: false, skipped: cause?.code === "TOO_LARGE" ? "too-large" : "not-a-file" };
      }
    },

    /**
     * Remember selected text. The label says where it is from and how long it is, never what it says.
     *
     * @param {string} text
     * @param {Record<string, unknown>} source
     * @returns {{ ok: true, handle: string } | { ok: false, skipped: "too-large" }}
     */
    rememberText(text, source) {
      const bytes = Buffer.from(text, "utf8");
      if (bytes.length > MAX_TEXT_BYTES) return { ok: false, skipped: "too-large" };
      const app = typeof source.app === "string" ? source.app.replace(/[/\\]/g, " ").trim() : "";
      const label = `${app === "" ? "Text" : app} (${[...text].length})`;
      return {
        ok: true,
        handle: remember({ kind: "text", bytes, label, source, mimeType: "text/plain", sizeBytes: bytes.length, revision: `text:${digestOf(bytes)}` }),
      };
    },

    /**
     * Remember a captured rectangle: its PNG bytes and where they came from.
     *
     * @param {Buffer} png
     * @param {{ width: number, height: number, digest: string }} region
     * @param {Record<string, unknown>} source
     * @param {string} [shotId] the waiting shot it was captured for
     */
    rememberRegion(png, region, source, shotId) {
      return remember({
        kind: "region", bytes: png, region, source, shotId, label: `${region.width} × ${region.height}`, mimeType: "image/png",
        sizeBytes: png.length, revision: `region:${region.digest}`,
      });
    },

    /** What a handle stands for, without its path or its content. */
    describe(handle) {
      const found = find(handle);
      if (!found.ok) return found;
      const { kind, label, source, mimeType, sizeBytes, revision, observedAt, region, shotId } = found.entry;
      return { ok: true, ref: { handle, kind, label, source, mimeType, sizeBytes, revision, observedAt, region, shotId } };
    },

    /**
     * The bytes behind a handle, if it is still what it was when it was handed out.
     *
     * @param {string} handle
     * @returns {Promise<{ ok: true, kind: string, label: string, mimeType: string | undefined, bytes: Buffer } | { ok: false, refused: string }>}
     */
    async read(handle) {
      const found = find(handle);
      if (!found.ok) return found;
      const { entry } = found;
      if (entry.kind !== "file") return { ok: true, kind: entry.kind, label: entry.label, mimeType: entry.mimeType, bytes: entry.bytes };
      try {
        const bytes = await wait.read(() => withFile(files, entry.path, async (stat, read) => {
          if (`${stat.dev}:${stat.ino}` !== entry.identity) throw new Refused("SOURCE_CHANGED");
          const content = await read();
          const hadDigest = !entry.revision.endsWith(":-");
          if (revisionOf(stat, hadDigest ? digestOf(content) : undefined) !== entry.revision) throw new Refused("SOURCE_CHANGED");
          return content;
        }));
        // The read can outlast the handle, or the person can take it back meanwhile.
        const still = find(handle);
        return still.ok ? { ok: true, kind: "file", label: entry.label, mimeType: entry.mimeType, bytes } : still;
      } catch (cause) {
        const refused = cause instanceof Refused ? cause.code : cause instanceof NoAnswer ? "SOURCE_SILENT" : "READ_FAILED";
        if (refused === "SOURCE_CHANGED") entries.delete(handle);
        return { ok: false, refused };
      }
    },

    /** The handles that are still good, oldest first. */
    live: () => [...entries].filter(([, entry]) => !expired(entry)).map(([handle]) => handle),
    /** Forget one handle. */
    discard: (handle) => entries.delete(handle),
    /** Forget every handle of the kinds a grant covered. @param {(kind: string) => boolean} covered */
    discardWhere(covered) {
      for (const [handle, entry] of entries) if (covered(entry.kind)) entries.delete(handle);
    },
    size: () => entries.size,
  };
}
