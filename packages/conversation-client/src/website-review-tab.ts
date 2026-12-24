import { MAX_WEBSITE_SHOTS, nodeIdSchema, runIdSchema, websiteReviewSchema, websiteShotSlotSchema } from "@clarkcant/contracts";

import { websitePreviewSchema } from "./website-preview-bytes.ts";
import { validWebsiteSelection, type ShotHistory, type WebsiteShot } from "./website-preview-shots.ts";

export interface WebsiteReviewTab {
  nodeId: string;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

const KEY = "cc.website-review-edits.v2";
const MAX_LENGTH = 16_384;
const MAX_ENTRIES = 8;
const MAX_STEPS = 32;

const stepSchema = websiteShotSlotSchema.array().min(1).max(MAX_WEBSITE_SHOTS).refine((slots) => new Set(slots).size === slots.length);
// A public card is named by its run. Even a well-formed cached entry can only match a live card. A dashboard picture is
// never written here, not even that there is one: only its place among the others.
const entrySchema = websiteReviewSchema.pick({ taskId: true }).extend({
  nodeId: nodeIdSchema,
  cardId: runIdSchema,
  /** The card's public pictures, in the order the first step has them. */
  previews: websitePreviewSchema.array().min(1).max(MAX_WEBSITE_SHOTS - 1),
  history: stepSchema.array().min(2).max(MAX_STEPS),
}).refine(({ previews, history }) => {
  const [whole, ...later] = history;
  // The node sets expiry on its own clock and enforces it again on every authenticated read.
  return whole!.filter((slot) => slot !== "dashboard").length === previews.length && Date.parse(previews[0]!.expiresAt) > Date.now() &&
    previews.every(({ conversationId }) => conversationId === previews[0]!.conversationId) &&
    later.every((step) => step.every((slot) => whole!.includes(slot)));
}).transform(({ previews, history, ...entry }) => ({
  ...entry, history,
  shots: history[0]!.filter((slot) => slot !== "dashboard").map((slot, index): WebsiteShot => ({ slot, preview: previews[index]! })),
})).refine(({ shots }) => validWebsiteSelection(shots));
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

/** The order on screen always survives. Of a long history, the oldest steps are the ones Undo loses. */
export function saveTabEdit(tab: WebsiteReviewTab, taskId: string, cardId: string, shots: readonly WebsiteShot[], history: ShotHistory) {
  const { storage, nodeId } = tab;
  const stored = (entry: Pick<Entry, "nodeId" | "taskId" | "cardId" | "shots" | "history">) => ({
    nodeId: entry.nodeId, taskId: entry.taskId, cardId: entry.cardId, previews: entry.shots.map(({ preview }) => preview), history: entry.history,
  });
  const entries = readTabEdits(tab).filter((entry) => entry.nodeId !== nodeId ||
    entry.shots[0]!.preview.conversationId !== shots[0]!.preview.conversationId ||
    entry.taskId !== taskId || entry.cardId !== cardId).map(stored);
  const steps = history.length > MAX_STEPS ? [history[0]!, ...history.slice(1 - MAX_STEPS)] : history;
  const edit = entrySchema.safeParse({ nodeId, taskId, cardId, previews: shots.map(({ preview }) => preview), history: steps }).data;
  if (edit) entries.push(stored(edit));
  const raw = JSON.stringify(entries.slice(-MAX_ENTRIES));
  try {
    if (entries.length && raw.length <= MAX_LENGTH) storage.setItem(KEY, raw);
    else storage.removeItem(KEY);
  } catch {
    // A quota failure can leave the previous order in place, even after Undo.
    try { storage.removeItem(KEY); } catch { /* Private storage may be unavailable altogether. */ }
  }
}
