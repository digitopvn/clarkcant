/**
 * What a note's or a form's draft held as its page left, kept in this browser until the node is seen to have it.
 *
 * The write a page makes as it goes is best effort. It may be larger than a browser lets outlive a page, it may arrive
 * before the write that was already on its way and be refused for that, and an ordinary write in flight is cut off. So
 * the words are also set down here, at once, and taken up again when the widget is next drawn. Signing this browser out
 * removes them with everything else under `cc_` (`forgetEverythingKept`), and one never taken up goes after a week.
 */

/** A draft as its page left it. */
export interface LeftDraft {
  /** What was on screen; absent when it had just been discarded or sent. */
  draft?: Record<string, unknown> | undefined;
  baseRevision?: number | undefined;
  /** The node's change count as this page last heard it. */
  version: number;
  /** What the write still unanswered carried, which moves that count by one if it arrives. */
  sent?: { draft?: Record<string, unknown> | undefined } | undefined;
}

export type LeftDraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "cc_left:";
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const keyOf = (conversationId: string, instanceId: string): string => `${PREFIX}${conversationId}:${instanceId}`;

const isDraft = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function keepLeftDraft(storage: LeftDraftStorage, conversationId: string, instanceId: string, left: LeftDraft, now = Date.now()): void {
  try {
    storage.setItem(keyOf(conversationId, instanceId), JSON.stringify({ ...left, leftAt: now }));
  } catch {
    // Storage that is full or denied costs the copy; the leaving write is still made.
  }
}

export function dropLeftDraft(storage: LeftDraftStorage, conversationId: string, instanceId: string): void {
  try {
    storage.removeItem(keyOf(conversationId, instanceId));
  } catch {
    // Blocked, so nothing was kept either.
  }
}

function readEntry(storage: LeftDraftStorage, key: string, now: number): LeftDraft | undefined {
  try {
    const raw: unknown = JSON.parse(storage.getItem(key) ?? "null");
    if (!isDraft(raw)) return undefined;
    const { draft, baseRevision, version, sent, leftAt } = raw;
    if (typeof version !== "number" || typeof leftAt !== "number" || !(now - leftAt < KEEP_MS)) {
      storage.removeItem(key);
      return undefined;
    }
    return {
      version,
      ...(isDraft(draft) ? { draft } : {}),
      ...(typeof baseRevision === "number" ? { baseRevision } : {}),
      ...(isDraft(sent) ? { sent: isDraft(sent.draft) ? { draft: sent.draft } : {} } : {}),
    };
  } catch {
    return undefined;
  }
}

export function readLeftDraft(storage: LeftDraftStorage, conversationId: string, instanceId: string, now = Date.now()): LeftDraft | undefined {
  return readEntry(storage, keyOf(conversationId, instanceId), now);
}

/** Remove what no widget came back for, so typed words do not stay in the browser for good. */
export function sweepLeftDrafts(storage: LeftDraftStorage, now = Date.now()): void {
  try {
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) if (key?.startsWith(PREFIX) === true) readEntry(storage, key, now);
  } catch {
    // Blocked, so nothing was kept either.
  }
}

/** This browser's storage, or undefined where the page is denied any. It outlives the tab, which closing ends. */
export function deviceStorage(): LeftDraftStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
