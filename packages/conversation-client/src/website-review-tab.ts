import {
  nodeIdSchema, runIdSchema, sequenceSchema, taskSummaryCardSchema, websiteReviewSchema, websiteShotEditSchema,
} from "@clarkcant/contracts";
import { validWebsiteSelection, type WebsiteShot } from "./website-preview-shots.ts";

export interface WebsiteReviewTab {
  nodeId: string;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

const KEY = "cc.website-review-edits.v1";
const MAX_LENGTH = 16_384;
const MAX_ENTRIES = 8;
const MAX_SWAPS = 128;

// A public card is named by its run. Even a well-formed cached entry can only match a live card.
const entrySchema = websiteReviewSchema.pick({ taskId: true }).extend({
  nodeId: nodeIdSchema,
  cardId: runIdSchema,
  shots: taskSummaryCardSchema.shape.websiteShots.unwrap(),
  swaps: sequenceSchema.max(MAX_SWAPS),
  omit: websiteShotEditSchema.extract(["omit-first", "omit-second"]).optional(),
}).refine(({ shots, swaps, omit }) => {
  const remaining = Date.parse(shots[0].preview.expiresAt) - Date.now();
  return (swaps > 0 || !!omit) && validWebsiteSelection(shots) &&
    // The node sets expiry on its own clock and enforces it again on every authenticated read.
    shots[0].preview.conversationId === shots[1].preview.conversationId && remaining > 0;
});
type Entry = ReturnType<typeof entrySchema.parse>;

/** Read only. Creating a store can happen during a React render. */
export function readTabEdits({ storage }: WebsiteReviewTab): Entry[] {
  try {
    const raw = storage.getItem(KEY);
    if (!raw || raw.length > MAX_LENGTH) return [];
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) return [];
    return entries.flatMap((entry) => entrySchema.safeParse(entry).data ?? []);
  } catch {
    return [];
  }
}

/** A two-shot history is a sequence of swaps followed by at most one omission. */
export function saveTabEdit(tab: WebsiteReviewTab, taskId: string, cardId: string, history: readonly WebsiteShot[][]) {
  const shots = history[0]!;
  if (shots.length !== 2) return;
  const { storage, nodeId } = tab;
  const entries = readTabEdits(tab).filter((entry) => entry.nodeId !== nodeId ||
    entry.shots[0].preview.conversationId !== shots[0]!.preview.conversationId ||
    entry.taskId !== taskId || entry.cardId !== cardId);
  const last = history.at(-1)!;
  const omit = last.length === 2 ? undefined : last[0]?.slot === history.at(-2)?.[0]?.slot ? "omit-second" : "omit-first";
  const count = history.length - 1 - Number(!!omit);
  // Drop only complete pairs of swaps so even a long history restores the order on screen.
  const swaps = count <= MAX_SWAPS ? count : MAX_SWAPS - count % 2;
  const edit = entrySchema.safeParse({ nodeId, taskId, cardId, shots, swaps, omit }).data;
  if (edit) entries.push(edit);
  const raw = JSON.stringify(entries.slice(-MAX_ENTRIES));
  try {
    if (entries.length && raw.length <= MAX_LENGTH) storage.setItem(KEY, raw);
    else storage.removeItem(KEY);
  } catch {
    // A quota failure can leave the previous order in place, even after Undo.
    try { storage.removeItem(KEY); } catch { /* Private storage may be unavailable altogether. */ }
  }
}
