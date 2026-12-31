import {
  CHANNEL_TEXT_MAX,
  type ChannelBinding,
  type ChannelDeliveryReceipt,
  type ChannelReplyRoute,
  type Instant,
  type MessageRecord,
} from "@clarkcant/contracts";
import { channelReplyText, decideChannelReply, readExecutionPolicy, splitChannelText } from "@clarkcant/core";
import {
  claimChannelDeliveryReceipt,
  getExternalConnection,
  recordExternalMessageLink,
  updateChannelDeliveryReceipt,
} from "@clarkcant/storage";

import { effectOperationDigest } from "../application/action-effects.ts";
import { type ChannelNotSentCause, ownerHostText } from "../host-text.ts";
import { appendHostReply } from "../routes/conversations.ts";
import type { NodeServices } from "../services.ts";
import type { ChannelAdapterRegistry } from "./channel-adapter-registry.ts";
import { channelCapabilityRef, handOffChannelSend } from "./channel-send.ts";

/**
 * Clark's reply, carried back to the route the message came in on.
 *
 * The turn wrote an ordinary message and knows nothing about where it goes; this sends it. Each piece is one
 * `communication` effect through the same path every outbound effect takes:
 *
 *   1. a receipt claimed under the piece's idempotency key — a second attempt finds it and sends nothing;
 *   2. the execution policy (`decideChannelReply`): a reply on the bound route is the conversation itself, unless the
 *      owner refused or asked to be asked about communication;
 *   3. an audit entry, and the effect written as handed off before the adapter is called (`openActionEffect`);
 *   4. settled on what the adapter answered: sent, not sent, or — on anything it cannot promise — unknown. An unknown
 *      send is never retried; the effect ledger asks the person whether it arrived, the same as any other — and when
 *      the ledger could not record it, the conversation says so instead of promising a question that will not come.
 *
 * A reply that is not sent stays in the conversation, and the conversation names what stopped it: the connection, the
 * missing connector, the owner's policy, the provider, or the ledger.
 */

export interface ChannelReplyDeps {
  services: Pick<NodeServices, "runtime" | "conductor" | "search">;
  registry: ChannelAdapterRegistry;
  now: () => Instant;
}

function firstWords(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

export async function deliverChannelReply(
  deps: ChannelReplyDeps,
  input: { route: ChannelReplyRoute; binding: ChannelBinding; message: MessageRecord },
): Promise<ChannelDeliveryReceipt[]> {
  const { services } = deps;
  const db = services.runtime.db;
  const text = channelReplyText(input.message.blocks);
  if (text === "") return [];
  const connection = getExternalConnection(db, input.route.address.connectionRef);
  const adapter = connection === undefined ? undefined : deps.registry.get(connection.provider);
  const provider = connection?.provider ?? input.binding.provider;
  const words = ownerHostText(services.runtime).channels;
  const ownerPrincipalId = services.runtime.identity.ownerPrincipalId;

  const capabilities = adapter?.capabilities();
  const limit = Math.min(capabilities?.maxTextLength ?? CHANNEL_TEXT_MAX, CHANNEL_TEXT_MAX);
  const format = capabilities?.richText === true ? "markdown" : "plain";
  const pieces = splitChannelText(text, limit);
  const receipts: ChannelDeliveryReceipt[] = [];

  for (const [index, piece] of pieces.entries()) {
    const at = deps.now();
    const idempotencyKey = `reply:${input.message.messageId}:${String(index)}`;
    const claimed = claimChannelDeliveryReceipt(db, {
      receiptId: services.conductor.newId("rcpt"),
      connectionRef: input.route.address.connectionRef,
      bindingId: input.binding.bindingId,
      operation: "send",
      idempotencyKey,
      state: "pending",
      conversationId: input.message.conversationId,
      messageId: input.message.messageId,
      createdAt: at,
      updatedAt: at,
    });
    // Already handled by an earlier attempt: whatever became of it stands, and nothing is sent twice.
    if (!claimed.created) {
      receipts.push(claimed.receipt);
      if (claimed.receipt.state !== "sent") break;
      continue;
    }
    const settle = (change: Partial<ChannelDeliveryReceipt> & Pick<ChannelDeliveryReceipt, "state">): ChannelDeliveryReceipt => {
      const next = { ...claimed.receipt, ...change, updatedAt: deps.now() };
      updateChannelDeliveryReceipt(db, next);
      receipts.push(next);
      return next;
    };

    if (connection === undefined || adapter === undefined || connection.state === "revoked") {
      const cause: ChannelNotSentCause =
        connection === undefined ? { kind: "connection-gone" } : connection.state === "revoked" ? { kind: "revoked" } : { kind: "no-adapter" };
      const reason =
        cause.kind === "connection-gone"
          ? "the channel connection is gone"
          : cause.kind === "revoked"
            ? "the channel connection was revoked"
            : `this node has no ${provider} adapter`;
      settle({ state: "failed", reason });
      appendHostReply(services, { conversationId: input.message.conversationId, text: words.replyNotSent(provider, cause), at: deps.now() });
      break;
    }

    // Only the first piece answers the message; the rest follow it in the same place.
    const { replyToExternalMessageId: _answered, ...unanswering } = input.route.address;
    const address = index === 0 ? input.route.address : unanswering;
    const operationDigest = effectOperationDigest(channelCapabilityRef(provider, "send"), { address, idempotencyKey });
    const policy = readExecutionPolicy({ db, now: deps.now }, ownerPrincipalId);
    const decision = decideChannelReply(policy, operationDigest);
    if (decision.kind !== "execute") {
      settle({ state: decision.kind === "ask" ? "held" : "refused", reason: decision.reason });
      appendHostReply(services, {
        conversationId: input.message.conversationId,
        text: words.replyNotSent(provider, { kind: "policy" }),
        at: deps.now(),
      });
      break;
    }

    const handed = await handOffChannelSend(services, {
      adapter,
      provider,
      address,
      content: { text: piece, format },
      idempotencyKey,
      conversationId: input.message.conversationId,
      policyMode: policy.mode,
      decision,
      origin: "channel",
      description: `reply on ${provider}`,
      intent: `Reply on ${provider}: “${firstWords(piece)}”`,
      now: deps.now,
      onOpened: (effectId) => updateChannelDeliveryReceipt(db, { ...claimed.receipt, effectId, updatedAt: deps.now() }),
    });
    if (handed.kind === "sent") {
      const { outcome } = handed;
      recordExternalMessageLink(db, {
        connectionRef: connection.connectionRef,
        provider,
        externalSpaceId: address.externalSpaceId,
        ...((outcome.externalThreadId ?? address.externalThreadId) === undefined
          ? {}
          : { externalThreadId: outcome.externalThreadId ?? address.externalThreadId }),
        externalMessageId: outcome.externalMessageId,
        conversationId: input.message.conversationId,
        messageId: input.message.messageId,
        direction: "outbound",
        createdAt: deps.now(),
      });
      settle({ state: "sent", effectId: handed.effectId, externalMessageId: outcome.externalMessageId });
      continue;
    }
    let notice: string;
    if (handed.kind === "not-recorded") {
      // A send the ledger cannot hold is not made, and the conversation says so.
      settle({ state: "failed", reason: `the effect ledger could not record it: ${handed.reason}`.slice(0, 1000) });
      notice = words.replyNotSent(provider, { kind: "ledger" });
    } else if (handed.kind === "not-sent") {
      settle({ state: "failed", effectId: handed.effectId, reason: handed.reason });
      notice = words.replyNotSent(provider, { kind: "provider" });
    } else {
      settle({ state: "unknown", effectId: handed.effectId, reason: handed.reason });
      notice = words.replyUnknown(provider, handed.recorded);
    }
    appendHostReply(services, { conversationId: input.message.conversationId, text: notice, at: deps.now() });
    break;
  }
  return receipts;
}
