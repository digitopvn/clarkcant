import { isDeepStrictEqual } from "node:util";

import { taskSummaryCardSchema, type GitObservationBinding, type SelectedPatchRequest } from "@clarkcant/contracts";
import { getConversation, messageById, type Database } from "@clarkcant/storage";

type Draft = {
  taskId: string;
  messageId: string;
  request: SelectedPatchRequest;
  patch: string;
  expiresAt: number;
  timer: NodeJS.Timeout;
};

const reviews = new WeakMap<Database, Map<string, Draft>>();
const lifetime = 10 * 60_000;

/** Only a published review can retain its verified Git patch. Never persist the source in the card. */
export function retainReviewedPatch(
  db: Database, taskId: string, messageId: string, workId: string, request: SelectedPatchRequest, patch: string,
) {
  const items = reviews.get(db) ?? new Map<string, Draft>();
  if (items.has(workId) || Buffer.byteLength(patch) > 32 * 1024) return;
  reviews.set(db, items);
  for (const [key, item] of items) {
    if (items.size < 8) break;
    clearTimeout(item.timer);
    items.delete(key);
  }
  items.set(workId, {
    taskId, messageId, request, patch, expiresAt: Date.now() + lifetime,
    timer: setTimeout(() => items.delete(workId), lifetime).unref(),
  });
}

/** A work ID alone cannot recover a draft, even in a different run of the same conversation. */
export function reviewedPatch(
  db: Database, nodeId: string, taskId: string, binding: GitObservationBinding, workId: string, at = Date.now(),
) {
  const item = reviews.get(db)?.get(workId);
  if (!item || item.expiresAt <= at || item.taskId !== taskId ||
      !isDeepStrictEqual(item.request.binding, binding)) return;
  const { conversationId } = binding;
  if (getConversation(db, conversationId)?.homeNodeId !== nodeId) return;
  const message = messageById(db, conversationId, item.messageId);
  if (message?.authorNodeId !== nodeId || message.role !== "assistant" || message.conversationId !== conversationId ||
      message.messageId !== item.messageId || message.blocks.length !== 1) return;
  const card = taskSummaryCardSchema.safeParse(message.blocks[0]).data;
  if (card?.taskId !== taskId || card.cardId !== binding.runId || card.outcome !== "succeeded" ||
      !isDeepStrictEqual(card.gitObservations, [binding]) || card.patchReview?.workId !== workId ||
      card.patchReview.headSha !== item.request.headSha || card.patchReview.digest !== item.request.digest) return;
  return item;
}
