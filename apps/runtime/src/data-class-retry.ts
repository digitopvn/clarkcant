import { type MessageRecord, referenceBlockSchema, type ReferenceBlock } from "@clarkcant/contracts";
import { handleUserMessage, type UserMessageInput } from "@clarkcant/core";
import { latestMessages } from "@clarkcant/storage";

import { indexMessages } from "./session-search.ts";
import type { NodeServices } from "./services.ts";

/**
 * "Switch to this model for this turn and retry", on the card of a message that was not sent for its data class.
 *
 * The press sends the person's own message again, with what it carried, answered by one model of their pool that may
 * receive that class. Their choice of model is not changed, the send boundary checks the new model like any other, and
 * only a model the node itself offered on that card — and would still offer — is accepted.
 */

export type RetryOnModelResult = { ok: true } | { ok: false; status: number; code: string; message: string };

const refused = (code: string, message: string): RetryOnModelResult => ({ ok: false, status: 409, code, message });

/** How far back the message and its card are looked for. A card further back than this is history. */
const RECENT_MESSAGES = 200;

/** Conversations with a retry under way, per node: claimed before anything is awaited, so two presses send once. */
const retrying = new WeakMap<object, Set<string>>();

export async function retryMessageOnModel(
  services: Pick<NodeServices, "runtime" | "conductor" | "search" | "turnControl">,
  input: {
    conversationId: string;
    messageId: string;
    model: { provider: string; id: string };
    principal: { principalId: string; kind: "user"; nodeId: string };
    surface: Pick<UserMessageInput, "surface" | "origin">;
  },
): Promise<RetryOnModelResult> {
  const claimed = retrying.get(services.runtime) ?? new Set<string>();
  retrying.set(services.runtime, claimed);
  if (claimed.has(input.conversationId) || services.turnControl?.running().includes(input.conversationId) === true) {
    return refused("TURN_RUNNING", "an answer is being written in this conversation; try again when it ends");
  }
  claimed.add(input.conversationId);
  try {
    return await sendAgain(services, input);
  } finally {
    claimed.delete(input.conversationId);
  }
}

async function sendAgain(
  services: Pick<NodeServices, "runtime" | "conductor" | "search">,
  input: Parameters<typeof retryMessageOnModel>[1],
): Promise<RetryOnModelResult> {
  // SAFETY: stored messages are the node's own writes.
  const messages = latestMessages(services.runtime.db, input.conversationId, RECENT_MESSAGES) as unknown as MessageRecord[];
  const at = messages.findIndex((message) => message.messageId === input.messageId);
  const original = messages[at];
  if (original === undefined || original.role !== "user") {
    return { ok: false, status: 404, code: "RESOURCE_NOT_FOUND", message: "that message is not in this conversation" };
  }
  if (original.hostWritten !== undefined || original.inReplyToMessageId !== undefined || (original.origin ?? "person") !== "person") {
    return refused("RETRY_NOT_OFFERED", "only your own message can be sent again");
  }
  const later = messages.slice(at + 1);
  // Also what stops a second press: the retry is itself a later message.
  if (later.some((message) => message.role === "user" && message.hostWritten === undefined)) {
    return refused("RETRY_SUPERSEDED", "a newer message was sent since; nothing was sent again");
  }
  const offer = later.flatMap((message) => message.blocks).flatMap((block) =>
    block.type === "system-card" && block.recovery?.messageId === input.messageId ? [block.recovery] : []).at(-1);
  if (offer?.model?.provider !== input.model.provider || offer.model.id !== input.model.id) {
    return refused("RETRY_NOT_OFFERED", "that model was not offered for this message");
  }
  const now = await services.conductor.dataClassRecovery?.({ dataClass: offer.dataClass, blocked: offer.blocked ?? "" });
  if (now?.provider !== input.model.provider || now.id !== input.model.id) {
    return refused("RETRY_MODEL_CHANGED", "your model settings changed, so that model is no longer offered; open AI & Routing");
  }
  // The person may have said something else while the offer was looked up.
  const newest = latestMessages(services.runtime.db, input.conversationId, RECENT_MESSAGES) as unknown as MessageRecord[];
  if (newest.slice(newest.findIndex((message) => message.messageId === input.messageId) + 1)
    .some((message) => message.role === "user" && message.hostWritten === undefined)) {
    return refused("RETRY_SUPERSEDED", "a newer message was sent since; nothing was sent again");
  }
  const references = original.blocks.flatMap((block): ReferenceBlock[] => {
    const parsed = referenceBlockSchema.safeParse(block);
    return parsed.success ? [parsed.data] : [];
  });
  const answered = await handleUserMessage(services.conductor, {
    conversationId: input.conversationId as never,
    principal: input.principal as never,
    text: original.blocks.flatMap((block) => (block.type === "text" ? [block.content] : [])).join("\n\n"),
    attachmentRefs: original.blocks.flatMap((block) => (block.type === "attachment" ? [block.attachment] : [])),
    referenceBlocks: references,
    turnModel: input.model,
    ...input.surface,
  });
  indexMessages(services.search, {
    conversationId: input.conversationId,
    messages: answered.messages,
    at: answered.messages.at(-1)?.createdAt ?? original.createdAt,
  });
  return { ok: true };
}
