import { createHash } from "node:crypto";

import {
  CHANNEL_TEXT_MAX,
  type ChannelAdapter,
  type ChannelAddress,
  type ChannelDeliveryReceipt,
  type DeliveryTarget,
  type Instant,
  type PersistentIntent,
  redactSecrets,
} from "@clarkcant/contracts";
import { decideExecution, type PolicyDecision, readExecutionPolicy, requestApproval } from "@clarkcant/core";
import {
  claimChannelDeliveryReceipt,
  getChannelBinding,
  getChannelDeliveryReceipt,
  recentDeliveries,
  getExternalConnection,
  type EndedRunStatus,
  getPersistentIntent,
  listPersistentIntents,
  type UndeliveredRun,
  undeliveredRuns,
  updateChannelDeliveryReceipt,
} from "@clarkcant/storage";

import { effectOperationDigest } from "./application/action-effects.ts";
import { stopHolding } from "./application/emergency-stop.ts";
import { channelCapabilityRef, type ChannelHandOff, handOffChannelSend } from "./channels/channel-send.ts";
import { type DeliveryProblem, ownerHostText } from "./host-text.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";

/**
 * Telling the external channels a standing request names how one of its runs ended.
 *
 * The run's notice and conversation message are the canonical record, written by whoever ran it (an `inbox` target only
 * narrows which routine notices are written, see `inboxQuiet`); this only adds channel copies, so nothing is duplicated in the app. What it sends is one host-written line with the request's
 * summary — never the result, the goal or anything a tool read.
 *
 * It is a sweep over what is stored rather than a callback, so a node that stops anywhere does the rest after it starts:
 * one receipt per (run, status, channel) means nothing is sent twice. Only a send that certainly did not happen is tried
 * again, a few times; an unknown one never is. Only channels in the request's own envelope are ever considered, and each
 * send is a `communication` effect the execution policy decides; one it asks about is held on an approval card in the
 * request's conversation, and sent only when the person approves it there. A run that ended too long ago is not sent; the person is
 * told how many were not. One request writes to channels a bounded number of times an hour, however often it is signalled,
 * and the line names it by the label fixed when the channel was named.
 */

export type DeliveryServices = Pick<NodeServices, "runtime" | "conductor" | "search" | "channels">;

/** The most sends of one delivery, counting the first. */
export const DELIVERY_ATTEMPTS = 3;
/** How long after a failed attempt the next one may go, by the number of the attempt that failed. */
const RETRY_AFTER_MS = [60_000, 5 * 60_000];
/** A run that ended longer ago than this is old news and is not sent. */
const DELIVERY_WINDOW_MS = 24 * 60 * 60_000;
/**
 * The most channel messages one standing request may cause in the window, retries included. Whoever can signal it, a
 * webhook sender above all, decides how often it runs, not how often a channel is written to.
 */
export const DELIVERIES_PER_WINDOW = 10;
const RATE_WINDOW_MS = 60 * 60_000;
const RATE_REASON = "too many messages for this request in the last hour";
const STALE_REASON = "it ended more than 24 hours ago";
const SEND_TIMEOUT_MS = 30_000;
/** How long a held send may be approved. After that its result is old news and nothing is sent. */
const APPROVAL_TTL_MS = DELIVERY_WINDOW_MS;

type ChannelTarget = Extract<DeliveryTarget, { kind: "channel" }>;

/**
 * A send the policy asks about, as its approval card carries it: the exact words and where they go. The digest of this
 * document is what the person approves, so neither can change between the card and the send.
 */
export interface ChannelDeliveryPayload {
  kind: "channel-delivery";
  version: 1;
  receiptKey: string;
  intentId: string;
  bindingId: string;
  connectionRef: string;
  provider: string;
  text: string;
}

export function channelDeliveryDigest(payload: string): string {
  return `sha256:${createHash("sha256").update(payload).digest("hex")}`;
}

/** The payload of a held delivery, or undefined for any other card's payload. */
export function parseChannelDeliveryPayload(payload: string): ChannelDeliveryPayload | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const record = parsed as Record<string, unknown>;
  if (record["kind"] !== "channel-delivery" || record["version"] !== 1) return undefined;
  const fields = ["receiptKey", "intentId", "bindingId", "connectionRef", "provider", "text"] as const;
  return fields.every((field) => typeof record[field] === "string") ? (record as unknown as ChannelDeliveryPayload) : undefined;
}

/** Put the held send in front of the person on the host's approval card, in the request's conversation. */
function askToSend(
  services: DeliveryServices,
  input: { intent: PersistentIntent; payload: ChannelDeliveryPayload; now: () => Instant },
): void {
  const serialized = JSON.stringify(input.payload);
  const approval = requestApproval(
    { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: input.now, newId: services.conductor.newId },
    {
      operationDigest: channelDeliveryDigest(serialized),
      operationDescription: ownerHostText(services.runtime).delivery.approval(input.payload.provider, input.intent.summary).slice(0, 2000),
      effectCategory: "communication",
      ttlMs: APPROVAL_TTL_MS,
    },
  );
  appendHostReply(services, {
    conversationId: input.intent.conversationId,
    blocks: [
      {
        type: "approval-card",
        owner: "host",
        approvalId: approval.approvalId,
        operationDescription: approval.operationDescription,
        operationDigest: approval.operationDigest,
        payload: serialized,
        effectCategory: "communication",
        expiresAt: approval.expiresAt,
        decider: "user",
        decision: "pending",
      },
    ],
    at: input.now(),
  });
}

/** The statuses a target's outcomes ask to hear. `report` is a reminder, or a scheduled run that succeeded. */
function subscribed(intent: PersistentIntent, target: DeliveryTarget): EndedRunStatus[] {
  const statuses = new Set<EndedRunStatus>();
  for (const outcome of target.on) {
    if (outcome === "succeeded") statuses.add("succeeded");
    else if (outcome === "failed") statuses.add("failed").add("uncertain");
    else if (outcome === "needs-input") statuses.add("needs-input");
    else {
      statuses.add("reminded");
      if (intent.schedule !== undefined) statuses.add("succeeded");
    }
  }
  return [...statuses];
}

/**
 * Whether the owner asked for this routine news of a standing request to stay out of the inbox, and so out of the OS and
 * web notifications drawn from it. Only an `inbox` target narrows, and only success and reminders: a failure, an unknown
 * outcome and anything waiting for the person always reach the inbox. The conversation gets every result regardless.
 */
export function inboxQuiet(intent: PersistentIntent | undefined, status: "succeeded" | "reminded"): boolean {
  const targets = (intent?.envelope?.deliveryTargets ?? []).filter((target) => target.kind === "inbox");
  return intent !== undefined && targets.length > 0 && !targets.some((target) => subscribed(intent, target).includes(status));
}

/** Tell the person, once, that a channel copy did not reach the channel. */
function tellProblem(
  services: DeliveryServices,
  input: { intent: PersistentIntent; key: string; provider: string; problem: DeliveryProblem; at: Instant; count?: number },
): void {
  const words = ownerHostText(services.runtime).delivery;
  const text = words.problem(input.provider, input.intent.summary, input.problem, input.count ?? 1);
  try {
    appendHostReply(services, { conversationId: input.intent.conversationId, text, at: input.at });
  } catch (cause) {
    process.stderr.write(`delivery: could not write to the conversation (${cause instanceof Error ? cause.message : String(cause)})\n`);
  }
  tryRecordNodeNotice(services, {
    sourceKind: "automation",
    category: "alert",
    severity: "warning",
    title: words.problemTitle,
    body: text,
    conversationId: input.intent.conversationId,
    subject: {
      kind: "automation",
      intentId: input.intent.intentId,
      label: input.intent.summary,
      conversationId: input.intent.conversationId,
    },
    dedupKey: input.key,
    at: input.at,
  });
}

async function deliver(
  services: DeliveryServices,
  input: { intent: PersistentIntent; run: UndeliveredRun; target: ChannelTarget; now: () => Instant },
): Promise<{ provider: string; key: string } | undefined> {
  const { intent, run, target, now } = input;
  const db = services.runtime.db;
  const owner = services.runtime.identity.ownerPrincipalId;
  const binding = getChannelBinding(db, target.target);
  // Named by the envelope and still the owner's own: a binding moved to another connection is not what was named.
  if (binding === undefined || binding.connectionRef !== target.connectionId) return;
  const connection = getExternalConnection(db, target.connectionId);
  if (connection === undefined || connection.principalId !== owner) return;

  const base = `delivery:${run.runId}:${run.status}:${binding.bindingId}`;
  let attempt = 1;
  let key = base;
  let previous: ChannelDeliveryReceipt | undefined;
  for (;;) {
    const existing = getChannelDeliveryReceipt(db, key);
    if (existing === undefined) break;
    // Sent, being sent, unknown, held or refused: none of them is sent again.
    if (existing.state !== "failed" || attempt >= DELIVERY_ATTEMPTS) return;
    previous = existing;
    attempt += 1;
    key = `${base}:${String(attempt)}`;
  }
  const stale = Date.parse(now()) - Date.parse(run.endedAt) > DELIVERY_WINDOW_MS;
  const wait = RETRY_AFTER_MS[attempt - 2];
  if (!stale && previous !== undefined && Date.parse(now()) - Date.parse(previous.updatedAt) < (wait ?? 0)) return;
  // Read again before each send: a stop, or the request being paused, may have come since this pass began.
  if (stopHolding(db, services.runtime.identity.nodeId) !== undefined) return;
  if (getPersistentIntent(db, intent.intentId)?.state !== "active") return;
  const recent = recentDeliveries(db, {
    intentId: intent.intentId,
    since: new Date(Date.parse(now()) - RATE_WINDOW_MS).toISOString() as Instant,
    heldReason: RATE_REASON,
    uncounted: [STALE_REASON],
  });

  const at = now();
  const claimed = claimChannelDeliveryReceipt(db, {
    receiptId: services.conductor.newId("rcpt"),
    connectionRef: target.connectionId,
    bindingId: binding.bindingId,
    operation: "send",
    idempotencyKey: key,
    state: "pending",
    conversationId: intent.conversationId,
    createdAt: at,
    updatedAt: at,
  });
  if (!claimed.created) return;
  const settle = (change: Partial<ChannelDeliveryReceipt> & Pick<ChannelDeliveryReceipt, "state">): void => {
    updateChannelDeliveryReceipt(db, { ...claimed.receipt, ...change, updatedAt: now() });
  };
  const provider = connection.provider;
  if (stale) {
    settle({ state: "refused", reason: STALE_REASON });
    return { provider, key: base };
  }
  const tell = (problem: DeliveryProblem): void => tellProblem(services, { intent, key: base, provider, problem, at: now() });
  if (recent.counted >= DELIVERIES_PER_WINDOW) {
    // Dropped, not queued. Said for the first one only, until an hour passes with none held.
    settle({ state: "refused", reason: RATE_REASON });
    if (recent.held === 0) tell("rate");
    return;
  }
  const notSent = (reason: string): void => {
    settle({ state: "failed", reason: reason.slice(0, 1000) });
    if (attempt >= DELIVERY_ATTEMPTS) tell("not-sent");
  };

  const adapter = services.channels?.registry.get(provider);
  if (connection.state === "revoked" || binding.state !== "active" || adapter === undefined) {
    notSent(connection.state === "revoked" ? "the connection was revoked" : adapter === undefined ? "no adapter" : "the channel is paused");
    return;
  }

  const address = {
    connectionRef: target.connectionId,
    externalSpaceId: binding.externalSpaceId,
    ...(binding.externalThreadId === undefined ? {} : { externalThreadId: binding.externalThreadId }),
  };
  const policy = readExecutionPolicy({ db, now }, owner);
  const decision = decideExecution({
    policy,
    action: {
      kind: "effect",
      category: "communication",
      operationDigest: effectOperationDigest(channelCapabilityRef(provider, "send"), { address, idempotencyKey: key }),
    },
    intent: { kind: "persistent", allowedCategories: intent.envelope?.allowedEffects ?? [] },
  });
  const limit = Math.min(adapter.capabilities().maxTextLength ?? CHANNEL_TEXT_MAX, CHANNEL_TEXT_MAX);
  const text = ownerHostText(services.runtime)
    .delivery.message(run.status, redactSecrets(target.label ?? "").slice(0, 200))
    .slice(0, limit);
  if (decision.kind !== "execute") {
    settle({ state: decision.kind === "ask" ? "held" : "refused", reason: decision.reason.slice(0, 1000) });
    if (decision.kind !== "ask") {
      tell("policy");
      return;
    }
    askToSend(services, {
      intent,
      payload: {
        kind: "channel-delivery",
        version: 1,
        receiptKey: key,
        intentId: intent.intentId,
        bindingId: binding.bindingId,
        connectionRef: target.connectionId,
        provider,
        text,
      },
      now,
    });
    return;
  }

  const handed = await sendClaimed(services, {
    adapter,
    provider,
    address,
    text,
    key,
    receipt: claimed.receipt,
    conversationId: intent.conversationId,
    policyMode: policy.mode,
    decision,
    now,
  });
  if (handed.kind === "unknown") tell(handed.recorded ? "unknown" : "unknown-unrecorded");
  else if (handed.kind !== "sent" && attempt >= DELIVERY_ATTEMPTS) tell("not-sent");
  return undefined;
}

/** Hand one claimed send to the adapter through the effect ledger, and settle its receipt on the answer. */
async function sendClaimed(
  services: DeliveryServices,
  input: {
    adapter: ChannelAdapter;
    provider: string;
    address: ChannelAddress;
    text: string;
    key: string;
    receipt: ChannelDeliveryReceipt;
    conversationId: string;
    policyMode: Parameters<typeof handOffChannelSend>[1]["policyMode"];
    decision: Extract<PolicyDecision, { kind: "execute" }>;
    now: () => Instant;
  },
): Promise<ChannelHandOff> {
  const db = services.runtime.db;
  const { receipt, now, provider } = input;
  const settle = (change: Partial<ChannelDeliveryReceipt> & Pick<ChannelDeliveryReceipt, "state">): void => {
    updateChannelDeliveryReceipt(db, { ...receipt, ...change, updatedAt: now() });
  };
  const handed = await handOffChannelSend(services, {
    adapter: input.adapter,
    provider,
    address: input.address,
    content: { text: input.text, format: "plain" },
    idempotencyKey: input.key,
    conversationId: input.conversationId,
    policyMode: input.policyMode,
    decision: input.decision,
    origin: "automation",
    description: `automation result on ${provider}`,
    intent: `Send an automation result on ${provider}`,
    now,
    onOpened: (effectId) => updateChannelDeliveryReceipt(db, { ...receipt, effectId, updatedAt: now() }),
    timeoutMs: SEND_TIMEOUT_MS,
  });
  switch (handed.kind) {
    case "sent":
      settle({ state: "sent", effectId: handed.effectId, externalMessageId: handed.outcome.externalMessageId });
      break;
    case "not-recorded":
      settle({ state: "failed", reason: `the effect ledger could not record it: ${handed.reason}`.slice(0, 1000) });
      break;
    case "not-sent":
      settle({ state: "failed", reason: handed.reason.slice(0, 1000), effectId: handed.effectId });
      break;
    case "unknown":
      settle({ state: "unknown", effectId: handed.effectId, reason: handed.reason });
      break;
  }
  return handed;
}

export type HeldDeliveryOutcome = "sent" | "not-sent" | "unknown" | "no-longer-due";

/**
 * Send a held delivery the person approved. The caller has checked the decision; everything else is read again here,
 * because hours may have passed: a stop, a paused or removed request, a channel no longer named, paused or revoked, or
 * a rule that now refuses. Only a receipt still held is sent, so one approval never sends twice.
 */
export async function releaseHeldDelivery(
  services: DeliveryServices,
  input: { payload: ChannelDeliveryPayload; conversationId: string; now: () => Instant },
): Promise<HeldDeliveryOutcome> {
  const { payload, now } = input;
  const db = services.runtime.db;
  const owner = services.runtime.identity.ownerPrincipalId;
  const receipt = getChannelDeliveryReceipt(db, payload.receiptKey);
  if (receipt === undefined || receipt.state !== "held" || receipt.conversationId !== input.conversationId) return "no-longer-due";
  const drop = (reason: string): "no-longer-due" => {
    updateChannelDeliveryReceipt(db, { ...receipt, state: "refused", reason, updatedAt: now() });
    return "no-longer-due";
  };
  if (stopHolding(db, services.runtime.identity.nodeId) !== undefined) return drop("everything is stopped");
  const intent = getPersistentIntent(db, payload.intentId);
  if (intent === undefined || intent.principalId !== owner || intent.state !== "active") return drop("the request is no longer active");
  const named = (intent.envelope?.deliveryTargets ?? []).some(
    (target) => target.kind === "channel" && target.target === payload.bindingId && target.connectionId === payload.connectionRef,
  );
  const binding = getChannelBinding(db, payload.bindingId);
  const connection = getExternalConnection(db, payload.connectionRef);
  const adapter = connection === undefined ? undefined : services.channels?.registry.get(connection.provider);
  if (
    !named || binding === undefined || binding.state !== "active" || binding.connectionRef !== payload.connectionRef ||
    connection === undefined || connection.principalId !== owner || connection.state === "revoked" || adapter === undefined
  ) {
    return drop("the channel is no longer usable");
  }
  const address = {
    connectionRef: binding.connectionRef,
    externalSpaceId: binding.externalSpaceId,
    ...(binding.externalThreadId === undefined ? {} : { externalThreadId: binding.externalThreadId }),
  };
  const policy = readExecutionPolicy({ db, now }, owner);
  const decided = decideExecution({
    policy,
    action: {
      kind: "effect",
      category: "communication",
      operationDigest: effectOperationDigest(channelCapabilityRef(connection.provider, "send"), { address, idempotencyKey: payload.receiptKey }),
    },
    intent: { kind: "persistent", allowedCategories: intent.envelope?.allowedEffects ?? [] },
  });
  if (decided.kind === "deny") return drop(decided.reason.slice(0, 1000));
  const claimed: ChannelDeliveryReceipt = { ...receipt, state: "pending", updatedAt: now() };
  updateChannelDeliveryReceipt(db, claimed);
  const handed = await sendClaimed(services, {
    adapter,
    provider: connection.provider,
    address,
    text: payload.text,
    key: payload.receiptKey,
    receipt: claimed,
    conversationId: input.conversationId,
    policyMode: policy.mode,
    // The person's approval answers an "ask"; a refusal was returned above.
    decision: decided.kind === "execute" ? decided : { kind: "execute", reason: "approved by the owner", audit: true },
    now,
  });
  return handed.kind === "sent" ? "sent" : handed.kind === "unknown" ? "unknown" : "not-sent";
}

/** The person refused a held delivery: it is never sent. */
export function refuseHeldDelivery(services: DeliveryServices, input: { payload: ChannelDeliveryPayload; now: () => Instant }): void {
  const receipt = getChannelDeliveryReceipt(services.runtime.db, input.payload.receiptKey);
  if (receipt?.state !== "held") return;
  updateChannelDeliveryReceipt(services.runtime.db, { ...receipt, state: "refused", reason: "the owner refused it", updatedAt: input.now() });
}

/** Send what is due. Never throws: one delivery that fails does not hold back the others. */
export async function sweepDeliveries(services: DeliveryServices, now: () => Instant): Promise<void> {
  const db = services.runtime.db;
  if (stopHolding(db, services.runtime.identity.nodeId) !== undefined) return;
  for (const intent of listPersistentIntents(db, services.runtime.identity.ownerPrincipalId)) {
    if (intent.state !== "active") continue;
    const targets = (intent.envelope?.deliveryTargets ?? []).filter((target) => target.kind === "channel");
    if (targets.length === 0) continue;
    // A channel listed twice hears a status once: the receipt key names the channel, not the entry.
    for (const target of targets) {
      const missed: { provider: string; key: string }[] = [];
      const runs = undeliveredRuns(db, {
        intentId: intent.intentId,
        bindingId: target.target,
        statuses: subscribed(intent, target),
        attempts: DELIVERY_ATTEMPTS,
      });
      for (const run of runs) {
        try {
          const old = await deliver(services, { intent, run, target, now });
          if (old !== undefined) missed.push(old);
        } catch (cause) {
          process.stderr.write(`delivery: run ${run.runId} could not be sent (${cause instanceof Error ? cause.message : String(cause)})\n`);
        }
      }
      // One message for all of them: a node that was off for days does not say it once per run.
      const [first] = missed;
      if (first !== undefined) {
        tellProblem(services, { intent, provider: first.provider, key: `${first.key}:stale`, problem: "stale", at: now(), count: missed.length });
      }
    }
  }
}
