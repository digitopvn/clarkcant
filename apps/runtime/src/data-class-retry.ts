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
  if (services.turnControl?.running().includes(input.conversationId) === true) {
    return refused("TURN_RUNNING", "an answer is being written in this conversation; try again when it ends");
  }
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
  const now = await services.conductor.dataClassRecovery?.({ dataClass: offer.dataClass, blocked: "" });
  if (now?.provider !== input.model.provider || now.id !== input.model.id) {
    return refused("RETRY_MODEL_CHANGED", "your model settings changed, so that model is no longer offered; open AI & Routing");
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
    origin: "person",
  });
  indexMessages(services.search, {
    conversationId: input.conversationId,
    messages: answered.messages,
    at: answered.messages.at(-1)?.createdAt ?? original.createdAt,
  });
  return { ok: true };
}
