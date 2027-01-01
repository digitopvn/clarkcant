/**
 * What a note's or a form's draft held as its page left, kept in this browser until the node is seen to have it.
 *
 * The write a page makes as it goes is best effort. It may be larger than a browser lets outlive a page, it may arrive
 * before the write that was already on its way and be refused for that, and an ordinary write in flight is cut off. So
 * the words are also set down here, at once, and taken up again when the widget is next drawn. Signing this browser out
 * removes them with everything else under `cc_` (`forgetEverythingKept`), and one never taken up goes after a week.
 *
 * Each page keeps its own copy, so one window cannot remove or replace what another one left.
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
  /** The person was being asked to choose between these words and another window's, and had not. */
  asked?: true | undefined;
}

export type LeftDraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "cc_left:";
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const widgetPrefix = (conversationId: string, instanceId: string): string => `${PREFIX}${conversationId}:${instanceId}:`;

const isDraft = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

let era = 0;
/** Moves when this browser stops being let in: words typed before then are not set down again by a page still open. */
export const leftDraftsEra = (): number => era;
export function stopKeepingLeftDrafts(): void {
  era += 1;
}

export function keepLeftDraft(
  storage: LeftDraftStorage,
  conversationId: string,
  instanceId: string,
  page: string,
  left: LeftDraft,
  now = Date.now(),
): boolean {
  try {
    storage.setItem(`${widgetPrefix(conversationId, instanceId)}${page}`, JSON.stringify({ ...left, leftAt: now }));
    return true;
  } catch {
    // Storage that is full or denied costs the copy; the leaving write is still made.
    return false;
  }
}

export function dropLeftDraft(storage: LeftDraftStorage, conversationId: string, instanceId: string, page: string): void {
  try {
    storage.removeItem(`${widgetPrefix(conversationId, instanceId)}${page}`);
  } catch {
    // Blocked, so nothing was kept either.
  }
}

/** One copy, or undefined after removing one that is too old or cannot be read. */
function readEntry(storage: LeftDraftStorage, key: string, now: number): (LeftDraft & { leftAt: number }) | undefined {
  try {
    const raw: unknown = JSON.parse(storage.getItem(key) ?? "null");
    if (isDraft(raw)) {
      const { draft, baseRevision, version, sent, asked, leftAt } = raw;
      if (typeof version === "number" && typeof leftAt === "number" && now - leftAt < KEEP_MS) {
        return {
          version,
          leftAt,
          ...(isDraft(draft) ? { draft } : {}),
          ...(typeof baseRevision === "number" ? { baseRevision } : {}),
          ...(isDraft(sent) ? { sent: isDraft(sent.draft) ? { draft: sent.draft } : {} } : {}),
          ...(asked === true ? { asked } : {}),
        };
      }
    }
  } catch {
    // Not one this app wrote whole: removed below.
  }
  try {
    storage.removeItem(key);
  } catch {
    // Blocked, so nothing was kept either.
  }
  return undefined;
}

function keysUnder(storage: LeftDraftStorage, prefix: string): string[] {
  try {
    return Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key) => key?.startsWith(prefix) === true) as string[];
  } catch {
    return [];
  }
}

/** The copy of this widget's draft that was left last, and the page that left it. */
export function readLeftDraft(
  storage: LeftDraftStorage,
  conversationId: string,
  instanceId: string,
  now = Date.now(),
): { left: LeftDraft; page: string } | undefined {
  const prefix = widgetPrefix(conversationId, instanceId);
  let newest: { left: LeftDraft & { leftAt: number }; page: string } | undefined;
  for (const key of keysUnder(storage, prefix)) {
    const left = readEntry(storage, key, now);
    if (left !== undefined && (newest === undefined || left.leftAt > newest.left.leftAt)) newest = { left, page: key.slice(prefix.length) };
  }
  return newest;
}

/** This browser's storage, or undefined where the page is denied any. It outlives the tab, which closing ends. */
export function deviceStorage(): LeftDraftStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** Remove what no widget came back for, so typed words do not stay in the browser for good. */
export function sweepLeftDrafts(storage = deviceStorage(), now = Date.now()): void {
  if (storage === undefined) return;
  for (const key of keysUnder(storage, PREFIX)) readEntry(storage, key, now);
}
