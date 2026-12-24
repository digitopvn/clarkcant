import type { AttachmentChip } from "./attachments.ts";

/**
 * The message being written, kept through a reload or a sign-in.
 *
 * Only for a browser signed in to a node: its session can end, or its connection drop, in the middle of a sentence. It
 * is kept in this tab's own storage and nowhere else, and holds the text and what each file is called. A file's bytes
 * are not kept, and neither is a path: no page can read the file again without the person picking it, and no node ever
 * could. One the node had already stored is asked for by its id; the others say that they have to be picked again.
 */
const KEY = "cc_draft";
const FILES_MAX = 50;

export interface SavedFile {
  filename: string;
  mime: string;
  sizeBytes: number;
  attachmentId?: string;
  /** Kept for every message, as the person asked. */
  pinned?: true;
}

export interface SavedDraft {
  /** Null for a message written before its conversation existed. */
  conversationId: string | null;
  text: string;
  files: SavedFile[];
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The tab's storage, or undefined in a browser that denies the page any. */
function tabStorage(): DraftStorage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

function readFile(value: unknown): SavedFile[] {
  if (typeof value !== "object" || value === null) return [];
  const { filename, mime, sizeBytes, attachmentId, pinned } = value as Record<string, unknown>;
  if (typeof filename !== "string" || filename === "" || typeof mime !== "string") return [];
  if (typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes) || sizeBytes < 0) return [];
  return [{
    filename,
    mime,
    sizeBytes,
    ...(typeof attachmentId === "string" && attachmentId !== "" ? { attachmentId } : {}),
    ...(pinned === true ? { pinned } : {}),
  }];
}

/** What was being written in this conversation, or undefined when it was another one, nothing, or not readable. */
export function readSavedDraft(conversationId: string | undefined, storage = tabStorage()): SavedDraft | undefined {
  try {
    const kept: unknown = JSON.parse(storage?.getItem(KEY) ?? "null");
    if (typeof kept !== "object" || kept === null) return undefined;
    const { conversationId: of, text, files } = kept as Record<string, unknown>;
    if (of !== (conversationId ?? null) || typeof text !== "string" || !Array.isArray(files)) return undefined;
    return { conversationId: of as string | null, text, files: files.slice(0, FILES_MAX).flatMap(readFile) };
  } catch {
    return undefined;
  }
}

/** Keep what is being written now; an empty composer keeps nothing. A file the node refused is not kept. */
export function saveDraft(
  input: { conversationId: string | undefined; text: string; chips: readonly AttachmentChip[] },
  storage = tabStorage(),
): void {
  const files = input.chips
    .filter((chip) => chip.state !== "failed")
    .map(({ filename, mime, sizeBytes, attachmentId, pinned }) => ({
      filename,
      mime,
      sizeBytes,
      ...(attachmentId === undefined ? {} : { attachmentId }),
      ...(pinned === true ? { pinned } : {}),
    }));
  try {
    if (input.text === "" && files.length === 0) storage?.removeItem(KEY);
    else storage?.setItem(KEY, JSON.stringify({ conversationId: input.conversationId ?? null, text: input.text, files } satisfies SavedDraft));
  } catch {
    // Storage that is full or denied costs the copy, never the message being written.
  }
}

/** The chips a reopened page starts with. One the node had stored is `checking` until the node says it still has it. */
export function rememberedChips(saved: SavedDraft | undefined): AttachmentChip[] {
  return (saved?.files ?? []).map(({ attachmentId, ...file }, index) => ({
    id: `kept_${String(index + 1)}`,
    ...file,
    state: attachmentId === undefined ? "again" : "checking",
    ...(attachmentId === undefined ? {} : { attachmentId }),
  }));
}
