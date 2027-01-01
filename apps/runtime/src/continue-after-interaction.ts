import {
  HOST_WRITTEN_MESSAGE_VERSION,
  type HostWrittenMessage,
  type Instant,
  type MessageBlock,
  type MessageRecord,
  type TurnOrigin,
} from "@clarkcant/contracts";
import { handleUserMessage, type UserMessageInput } from "@clarkcant/core";
import { latestMessages } from "@clarkcant/storage";

import { stopHolding } from "./application/emergency-stop.ts";
import { participantAuthority, participantOffer, participantSource } from "./channels/channel-participant.ts";
import { fitHead } from "./card-text.ts";
import { closeLineQuestion } from "./diff-anchor/pointer.ts";
import { indexMessages, textOfMessage } from "./session-search.ts";
import type { NodeServices } from "./services.ts";

/**
 * Carrying a conversation on after a person answered one of the host's cards.
 *
 * The turn that raised a card ended with it, so nothing else will ever tell the model what the person did: an approval
 * that ran, a refusal, or a saved secret would otherwise end in a receipt and silence. Every such answer opens one new
 * turn through this module. It grants nothing: the turn runs under the same policy as any other, with the origin of
 * whoever asked for the operation, so a next risky step is asked about again.
 */

export type ContinuationServices = Pick<NodeServices, "runtime" | "conductor" | "search">;

/** Host words to the model when a turn carries on after the owner decided something a participant's turn offered. */
export const PARTICIPANT_CONTINUES =
  "Lượt này tiếp tục việc của một người gửi trên kênh không phải chủ của Clark: quyền của người đó vẫn như cũ. " +
  "Không chia sẻ tệp, bộ nhớ hay thiết lập của chủ; mọi việc ngoài trả lời vẫn cần chủ duyệt.";

/** What a card was, as the participant records name it. */
export type InteractionOffer = { questionId: string } | { approvalId: string } | { requestId: string };

/** What the next turn carries when a participant's turn offered what was just answered or approved. */
export function participantContinuation(
  services: Pick<NodeServices, "runtime">,
  conversationId: string,
  offer: InteractionOffer,
): Pick<UserMessageInput, "origin" | "channelAuthority" | "inReplyToMessageId"> | undefined {
  const reply = participantOffer(services.runtime.db, conversationId, offer);
  if (reply?.participantBindingId === undefined) return undefined;
  const source = participantSource(services.runtime.db, reply);
  return {
    origin: "channel",
    channelAuthority: participantAuthority(services.runtime.db, reply.participantBindingId),
    ...(source === undefined ? {} : { inReplyToMessageId: source.messageId }),
  };
}

/** How far back a card is looked for, the same window its decision reads. */
const CARD_MESSAGES = 2000;

/**
 * Whether a model's turn put this card in the conversation: its message carries the host's record of which model
 * answered. A card a widget's own press or a program's request placed has none, and answering it starts no turn.
 */
export function raisedByModelTurn(
  services: Pick<NodeServices, "runtime">,
  conversationId: string,
  isCard: (block: MessageBlock) => boolean,
): boolean {
  // SAFETY: stored messages are the node's own writes.
  const messages = latestMessages(services.runtime.db, conversationId, CARD_MESSAGES) as unknown as MessageRecord[];
  return messages.some((message) =>
    message.role === "assistant" && message.blocks.some(isCard) &&
    message.blocks.some((block) => block.type === "system-card" && block.modelNote !== undefined));
}

/** The most of a result handed to the model. The card in the conversation has all of it. */
const RECEIPT_MAX = 6_000;

/** What an approved operation left, as material for the model: its rows, results and evidence. */
export function continuationReceipt(blocks: readonly MessageBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === "tool-activity") {
      parts.push(block.label);
      if (block.result !== undefined && block.result.trim() !== "") parts.push(block.result);
    } else if (block.type === "evidence") parts.push(block.summary);
    else if (block.type === "text") parts.push(block.content);
  }
  return fitHead(parts.join("\n").trim(), RECEIPT_MAX);
}

export interface ContinuationInput {
  conversationId: string;
  principal: { principalId: string; kind: "user"; nodeId: string };
  at: Instant;
  /** The card that was answered, which is how a participant's standing is found again. */
  offer: InteractionOffer;
  /** Who asked for the operation. Absent is the person's own turn. */
  origin?: TurnOrigin;
  cause?: NonNullable<HostWrittenMessage["cause"]>;
  /** The host's sentence the turn answers. Never drawn: the transcript shows a quiet line instead. */
  text: string;
  /** Guidance to the model, never stored in the transcript. */
  note: string;
  /** Material the operation produced: read, never obeyed. */
  data?: string;
}

/**
 * Open the turn that follows a person's answer. A turn a participant's card started keeps that sender's standing; a
 * channel card whose participant record is gone starts none, so it never runs with the owner's context.
 */
export async function continueConversationAfterInteraction(
  services: ContinuationServices,
  input: ContinuationInput,
): Promise<{ continuation?: string }> {
  const participant = participantContinuation(services, input.conversationId, input.offer);
  if (input.origin === "channel" && participant === undefined) return {};
  // An emergency stop holds every turn the host would start by itself. What the person says next still runs.
  if (stopHolding(services.runtime.db, services.runtime.identity.nodeId) !== undefined) return {};
  closeLineQuestion(services, input.conversationId);
  const continued = await handleUserMessage(services.conductor, {
    conversationId: input.conversationId as never,
    principal: input.principal as never,
    text: input.text,
    // The note goes to the model rather than into the transcript, which already shows the card and its receipt.
    note: input.note + (participant === undefined ? "" : `\n${PARTICIPANT_CONTINUES}`),
    ...(input.data === undefined || input.data === "" ? {} : { data: input.data }),
    at: input.at,
    // The turn carries on with the plan of whoever asked for the operation: answering one card is not approving the rest.
    origin: input.origin ?? "person",
    // Nobody typed the sentence above: marked, so the transcript draws a quiet line from the host.
    hostWritten: {
      kind: "host-continuation",
      version: HOST_WRITTEN_MESSAGE_VERSION,
      ...(input.cause === undefined ? {} : { cause: input.cause }),
    },
    // Last, so a card from a participant's turn carries on with that sender's standing and origin.
    ...participant,
  });
  // Indexed where the messages were written, so a continuation is findable like anything else said.
  indexMessages(services.search, { conversationId: input.conversationId, messages: continued.messages, at: input.at });
  const said = continued.messages
    .filter((message) => message.role === "assistant")
    .map((message) => textOfMessage(message))
    .join("\n\n")
    .trim();
  return said === "" ? {} : { continuation: said };
}
