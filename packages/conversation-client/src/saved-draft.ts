import type { AttachmentChip } from "./attachments.ts";

/**
 * The message being written, kept through a reload, a sign-in or a restart of the desktop app.
 *
 * Two places, for two kinds of screen. A browser signed in to a node can lose its session or its connection in the middle
 * of a sentence; its one draft is kept in the tab's own storage. The desktop window ends its tab whenever the app exits,
 * so it keeps a draft in the storage of its own profile, one per home and conversation, and a draft is only read back on
 * the home and conversation it was written in.
 *
 * Either way it holds the text and what each file is called. A file's bytes are not kept, and neither is a path: no page
 * can read the file again without the person picking it, and no node ever could. One the node had already stored is asked
 * for by its id; the others say that they have to be picked again.
 */
const KEY = "cc_draft";
/** Under `cc_`, so that letting go of everything this browser kept takes these too (`forgetEverythingKept`). */
const DEVICE_PREFIX = "cc_draft_at:";
const DEVICE_DRAFTS_MAX = 50;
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

/** Where one draft is kept: which storage, and under which name. */
export interface DraftSlot {
  storage: DraftStorage | undefined;
  key: string;
}

/** The one draft of a signed-in browser's tab. */
export const tabDraftSlot = (): DraftSlot => ({ storage: tabStorage(), key: KEY });

/** The draft the desktop keeps for this conversation on this home. Without a conversation it is the start screen's. */
export function deviceDraftSlot(homeId: string, conversationId: string | undefined, storage = profileStorage()): DraftSlot {
  return { storage, key: `${DEVICE_PREFIX}${encodeURIComponent(homeId)}:${encodeURIComponent(conversationId ?? "")}` };
}

/** The profile's storage, which outlives the app; undefined where the page is denied any. */
function profileStorage(): (DraftStorage & Partial<Pick<Storage, "key" | "length">>) | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** Keep no more than the newest drafts, so that conversations nobody returns to do not fill the profile. */
function dropOldest(storage: DraftStorage & Partial<Pick<Storage, "key" | "length">>): void {
  if (storage.length === undefined || storage.key === undefined) return;
  const kept: { key: string; savedAt: number }[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(DEVICE_PREFIX) !== true) continue;
    let savedAt = 0;
    try {
      savedAt = Number((JSON.parse(storage.getItem(key) ?? "null") as { savedAt?: unknown } | null)?.savedAt) || 0;
    } catch {
      // Unreadable: the oldest there is.
    }
    kept.push({ key, savedAt });
  }
  kept.sort((a, b) => b.savedAt - a.savedAt);
  for (const { key } of kept.slice(DEVICE_DRAFTS_MAX)) storage.removeItem(key);
}

export function forgetDraft({ storage, key }: DraftSlot): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Blocked, so nothing was kept either.
  }
}

/** A deleted conversation keeps no draft: neither the profile's, on whichever home, nor the tab's. */
export function forgetConversationDraft(
  conversationId: string,
  profile = profileStorage(),
  tab = tabStorage(),
): void {
  try {
    const suffix = `:${encodeURIComponent(conversationId)}`;
    const keys = Array.from({ length: profile?.length ?? 0 }, (_, index) => profile?.key?.(index));
    for (const key of keys) {
      if (key?.startsWith(DEVICE_PREFIX) === true && key.endsWith(suffix)) profile?.removeItem(key);
    }
    if (readSavedDraft(conversationId, tab) !== undefined) tab?.removeItem(KEY);
  } catch {
    // Blocked, so nothing was kept either.
  }
}

/** What was being written in this conversation, or undefined when it was another one, nothing, or not readable. */
export function readSavedDraft(conversationId: string | undefined, storage = tabStorage(), key = KEY): SavedDraft | undefined {
  try {
    const kept: unknown = JSON.parse(storage?.getItem(key) ?? "null");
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
  key = KEY,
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
    if (input.text === "" && files.length === 0) storage?.removeItem(key);
    else {
      const draft: SavedDraft = { conversationId: input.conversationId ?? null, text: input.text, files };
      const stamped = key.startsWith(DEVICE_PREFIX);
      storage?.setItem(key, JSON.stringify(stamped ? { ...draft, savedAt: Date.now() } : draft));
      if (stamped && storage !== undefined) dropOldest(storage);
    }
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
