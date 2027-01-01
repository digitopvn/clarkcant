import { ARTIFACT_LIBRARY_LIMITS } from "@clarkcant/contracts";
import { normaliseIntentText } from "@clarkcant/core";

import { readBlobRange } from "../blobs.ts";

/**
 * What a library search reads inside things: the words a person or Clark put there, never the ids and settings around
 * them. Files that are not text (PDF, pictures, office files) are found by name only. Nothing read here is returned.
 */

const TEXT_TYPES = /^(text\/|application\/(json|xml|yaml|x-yaml|toml|javascript)$|[^;]*\+(json|xml)$)/;

/** The strings held anywhere inside a JSON value. */
function strings(value: unknown, into: string[]): void {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const entry of value) strings(entry, into);
  else if (typeof value === "object" && value !== null) for (const entry of Object.values(value)) strings(entry, into);
}

/** The strings under `props` and `textAlternative` in a widget or composition document: what it shows, not how. */
function shownStrings(value: unknown, into: string[]): void {
  if (Array.isArray(value)) for (const entry of value) shownStrings(entry, into);
  else if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === "props" || key === "textAlternative") strings(entry, into);
      else shownStrings(entry, into);
    }
  }
}

function parsed(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
}

export interface ContentSearch {
  /** Whether what a widget or saved tool shows holds the words. */
  shows: (documents: readonly unknown[]) => boolean;
  /** Whether a saved state holds the words. */
  saved: (document: string) => boolean;
  /** Whether a text file holds the words, within what one search may read. */
  file: (file: { mimeType: string; sizeBytes: number; blobPath: string }) => boolean;
  /** Whether the search has read all it may. Asked before a read from the store, so none is made past the limit. */
  spent: () => boolean;
  /** Whether any text was left unread because of its size. */
  readonly partial: boolean;
}

export function contentSearch(dataDir: string, needle: string): ContentSearch {
  let left = ARTIFACT_LIBRARY_LIMITS.searchTotalBytes;
  let partial = false;
  const holds = (found: readonly string[]): boolean => normaliseIntentText(found.join("\n")).includes(needle);

  return {
    spent: () => {
      if (left <= 0) partial = true;
      return left <= 0;
    },
    get partial() {
      return partial;
    },
    shows: (documents) => {
      const found: string[] = [];
      shownStrings(documents, found);
      left -= found.reduce((bytes, text) => bytes + Buffer.byteLength(text), 0);
      return holds(found);
    },
    saved: (document) => {
      const size = Buffer.byteLength(document);
      if (size > ARTIFACT_LIBRARY_LIMITS.searchFileBytes || size > left) {
        partial = true;
        return false;
      }
      left -= size;
      const read = parsed(document);
      if (read === undefined) return false;
      const found: string[] = [];
      strings(read.value, found);
      return holds(found);
    },
    file: ({ mimeType, sizeBytes, blobPath }) => {
      if (!TEXT_TYPES.test(mimeType)) return false;
      const length = Math.min(sizeBytes, ARTIFACT_LIBRARY_LIMITS.searchFileBytes, left);
      if (length < sizeBytes) partial = true;
      if (length <= 0) return false;
      let read: ReturnType<typeof readBlobRange>;
      try {
        read = readBlobRange({ dataDir, location: { blobPath }, offset: 0, length });
      } catch {
        return false;
      }
      if (!read.ok) return false;
      left -= read.bytes.byteLength;
      const text = new TextDecoder().decode(read.bytes);
      const json = mimeType.endsWith("json") ? parsed(text) : undefined;
      if (json === undefined) return holds([text]);
      const found: string[] = [];
      strings(json.value, found);
      return holds(found);
    },
  };
}
