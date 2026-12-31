import type { ChannelAdapter, ChannelAddress, ChannelContent, ChannelSendOutcome, Instant } from "@clarkcant/contracts";
import { type PolicyDecision, recordEffectExecution } from "@clarkcant/core";

import { type OpenedActionEffect, effectOperationDigest, openActionEffect, settleActionEffect } from "../application/action-effects.ts";
import type { NodeServices } from "../services.ts";

/**
 * One outbound channel send, through the effect ledger: audited, written as handed off before the adapter is called,
 * then settled on what the adapter answered. A reply and a delivery of standing work both send this way, after their
 * own receipt and policy decision.
 */

/** The capability an outbound channel operation is recorded under in the effect ledger. */
export function channelCapabilityRef(provider: string, operation: "send"): string {
  return `channel.${provider}.${operation}`;
}

export type ChannelHandOff =
  /** The ledger could not hold the send, so it was not made. */
  | { kind: "not-recorded"; reason: string }
  | { kind: "sent"; effectId: string; outcome: Extract<ChannelSendOutcome, { status: "sent" }> }
  | { kind: "not-sent"; effectId: string; reason: string }
  /** No answer to trust. Never sent again; `recorded` is whether the ledger will ask the person about it. */
  | { kind: "unknown"; effectId: string; reason: string; recorded: boolean };

export async function handOffChannelSend(
  services: Pick<NodeServices, "runtime" | "conductor">,
  input: {
    adapter: ChannelAdapter;
    provider: string;
    address: ChannelAddress;
    content: ChannelContent;
    idempotencyKey: string;
    conversationId: string;
    policyMode: Parameters<typeof recordEffectExecution>[1]["mode"];
    decision: Extract<PolicyDecision, { kind: "execute" }>;
    origin: NonNullable<Parameters<typeof recordEffectExecution>[1]["origin"]>;
    /** What the audit entry calls it. */
    description: string;
    /** What the effect ledger asks the person about when the outcome is unknown. */
    intent: string;
    now: () => Instant;
    /** Called once the ledger holds the effect and before the adapter is called. */
    onOpened: (effectId: string) => void;
    /** Give up waiting for an answer after this long; the send is then unknown. */
    timeoutMs?: number;
  },
): Promise<ChannelHandOff> {
  const { address, idempotencyKey } = input;
  const principalId = services.runtime.identity.ownerPrincipalId;
  const capabilityRef = channelCapabilityRef(input.provider, "send");
  const args = { address, idempotencyKey };

  recordEffectExecution(
    { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: input.now, newId: services.conductor.newId },
    {
      principalId,
      mode: input.policyMode,
      decision: input.decision,
      category: "communication",
      operationDigest: effectOperationDigest(capabilityRef, args),
      conversationId: input.conversationId,
      description: input.description,
      origin: input.origin,
    },
  );
  let opened: OpenedActionEffect;
  try {
    opened = openActionEffect(services, {
      conversationId: input.conversationId,
      principalId,
      capabilityRef,
      args,
      intent: input.intent,
      effectCategory: "communication",
    });
  } catch (cause) {
    return { kind: "not-recorded", reason: cause instanceof Error ? cause.message : String(cause) };
  }
  const effectId = opened.effect.effectId;
  input.onOpened(effectId);

  let outcome: ChannelSendOutcome | undefined;
  let failure: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sending = input.adapter.send(address, input.content, { idempotencyKey });
    outcome = await (input.timeoutMs === undefined
      ? sending
      : Promise.race([
          sending,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("it did not answer in time")), input.timeoutMs);
            timer.unref();
          }),
        ]));
  } catch (cause) {
    failure = cause instanceof Error ? cause.message : String(cause);
  } finally {
    clearTimeout(timer);
  }
  if (outcome?.status === "sent") {
    settleActionEffect(services, opened, { kind: "answered", evidence: `${input.provider} accepted it` });
    return { kind: "sent", effectId, outcome };
  }
  if (outcome?.status === "not-sent") {
    settleActionEffect(services, opened, { kind: "not-sent", reason: outcome.reason });
    return { kind: "not-sent", effectId, reason: outcome.reason.slice(0, 1000) };
  }
  const reason = `no answer from ${input.provider}: ${failure ?? "the adapter returned nothing"}`.slice(0, 1000);
  // Whether the ledger holds it as unknown decides what the person is told: only a recorded one is asked about.
  const { recorded } = settleActionEffect(services, opened, { kind: "no-answer", stopped: false, reason });
  return { kind: "unknown", effectId, reason, recorded };
}
