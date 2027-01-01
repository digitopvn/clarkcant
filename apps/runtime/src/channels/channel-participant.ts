import type { ExternalMessageLink, MessageRecord } from "@clarkcant/contracts";
import type { ChannelTurnAuthority } from "@clarkcant/core";
import {
  type Database,
  externalLinksForMessage,
  getChannelBinding,
  messageById,
  participantBindingOfInstance,
  participantReplies,
  questionAskedAgainAs,
} from "@clarkcant/storage";

/**
 * What a turn for someone who is not the owner leaves on screen, and whose standing acting on it carries.
 *
 * A participant's reply may hold a question, an approval card or a button, and only the owner can answer, approve or
 * press them. Doing so is not the owner asking for whatever follows: the sender chose the words. So the turn that
 * follows is that sender's turn again, on the same binding, with the grants the binding holds now — none when the binding
 * is gone or paused, which holds every call for the owner.
 */

/** The reply from a participant's turn that offered a question or an approval card, if it was one. */
export function participantOffer(
  db: Database,
  conversationId: string,
  offer: { questionId: string } | { approvalId: string } | { requestId: string },
): MessageRecord | undefined {
  const replies = participantReplies(db, conversationId);
  if ("approvalId" in offer) {
    return replies.find((message) =>
      message.blocks.some((block) => block.type === "approval-card" && block.approvalId === offer.approvalId));
  }
  if ("requestId" in offer) {
    return replies.find((message) =>
      message.blocks.some((block) => block.type === "credential-card" && block.requestId === offer.requestId));
  }
  // A question asked again is a new card with the same words, so it is still the sender's.
  const seen = new Set<string>();
  for (let id: string | undefined = offer.questionId; id !== undefined && !seen.has(id); id = questionAskedAgainAs(db, conversationId, id)) {
    seen.add(id);
    const asked = id;
    const found = replies.find((message) => message.blocks.some((block) => block.type === "question-card" && block.questionId === asked));
    if (found !== undefined) return found;
  }
  return undefined;
}

export function participantAuthority(db: Database, bindingId: string): ChannelTurnAuthority {
  const binding = getChannelBinding(db, bindingId);
  return { standing: "participant", bindingId, grants: binding?.state === "active" ? binding.grantRefs : [] };
}

/** The authority a button carries, when a participant's turn drew the widget it is on. */
export function participantAuthorityOfInstance(db: Database, instanceId: string): ChannelTurnAuthority | undefined {
  const bindingId = participantBindingOfInstance(db, instanceId);
  return bindingId === undefined ? undefined : participantAuthority(db, bindingId);
}

/** How many continuations back the message that came from the channel is looked for. */
const CHAIN_MAX = 16;

/**
 * The channel message a participant's reply goes back to: the one its turn answered, or — for a turn that carried on
 * after the owner decided something — the one that started the chain.
 */
export function participantSource(
  db: Database,
  reply: MessageRecord,
): Pick<ExternalMessageLink, "messageId" | "connectionRef" | "externalSpaceId" | "externalThreadId" | "externalMessageId"> | undefined {
  let id = reply.inReplyToMessageId;
  for (let step = 0; step < CHAIN_MAX && id !== undefined; step += 1) {
    const asked = messageById(db, reply.conversationId, id);
    if (asked === undefined) return undefined;
    const inbound = externalLinksForMessage(db, id).filter((link) => link.direction === "inbound").at(-1);
    if (inbound !== undefined) {
      const { connectionRef, externalSpaceId, externalThreadId, externalMessageId } = inbound;
      return { messageId: id, connectionRef, externalSpaceId, externalMessageId, ...(externalThreadId === undefined ? {} : { externalThreadId }) };
    }
    id = asked.inReplyToMessageId;
  }
  return undefined;
}

/**
 * What a participant's call to a conversation tool may not carry, or undefined when the call is fine. These tools need
 * no grant, so their arguments are checked here:
 *
 * - a form is sent back as an ordinary message of whoever fills it in, so its labels would be the sender's words said
 *   with the owner's standing;
 * - a button may only ask Clark: pressing it then carries the sender's standing, while a direct call would not;
 * - a view may draw only the rows the call passes, never a dataset this node keeps: what a view says is sent back to
 *   the sender.
 */
export function participantArgumentRefusal(
  tool: string,
  params: Record<string, unknown>,
  statedNames: readonly string[],
): string | undefined {
  if (tool === "ask_user" && Array.isArray(params.fields) && params.fields.length > 0) {
    return "Not run: the sender is not this node's owner, so no form can be shown for them. Ask in your reply or with an ask_user question.";
  }
  if (tool !== "show_view") return undefined;
  const stated = new Set(statedNames);
  let problem: string | undefined;
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "datasetRef" && item !== undefined && !(typeof item === "string" && stated.has(item))) {
        problem = "Not shown: the sender is not this node's owner, so a view can draw only the rows passed in data.";
      }
      if (key === "action" && typeof item === "object" && item !== null && (item as { kind?: unknown }).kind !== "agent") {
        problem = 'Not shown: the sender is not this node\'s owner, so a button may only be {"kind":"agent"}.';
      }
      walk(item);
    }
  };
  walk(params.props);
  return problem;
}
