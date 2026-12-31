import {
  CHANNEL_TEXT_MAX,
  type ChannelDeliveryReceipt,
  type DeliveryOutcome,
  type DeliveryTarget,
  type Instant,
  type IntentRun,
  type PersistentIntent,
  redactSecrets,
} from "@clarkcant/contracts";
import { decideExecution, readExecutionPolicy } from "@clarkcant/core";
import {
  claimChannelDeliveryReceipt,
  getChannelBinding,
  getChannelDeliveryReceipt,
  getExternalConnection,
  getTask,
  listPersistentIntents,
  recentIntentRuns,
  updateChannelDeliveryReceipt,
} from "@clarkcant/storage";

import { effectOperationDigest } from "./application/action-effects.ts";
import { stopHolding } from "./application/emergency-stop.ts";
import { channelCapabilityRef, handOffChannelSend } from "./channels/channel-send.ts";
import { type DeliveredStatus, type DeliveryProblem, ownerHostText } from "./host-text.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";

/**
 * Telling the external channels a standing request names how one of its runs ended.
 *
 * The run's notice and conversation message are the canonical record and are written where they always were; this only
 * adds channel copies, so nothing is duplicated in the app. What it sends is one host-written line with the request's
 * summary — never the result, the goal or anything a tool read.
 *
 * It is a sweep over what is stored rather than a callback, so a node that stops anywhere does the rest after it starts:
 * one receipt per (run, status, channel) means nothing is sent twice. Only a send that certainly did not happen is tried
 * again, a few times; an unknown one never is. Only channels in the request's own envelope are ever considered, and each
 * send is a `communication` effect the execution policy decides.
 */

export type DeliveryServices = Pick<NodeServices, "runtime" | "conductor" | "search" | "channels">;

/** The most sends of one delivery, counting the first. */
export const DELIVERY_ATTEMPTS = 3;
/** How long after a failed attempt the next one may go, by the number of the attempt that failed. */
const RETRY_AFTER_MS = [60_000, 5 * 60_000];
/** A run that ended longer ago than this is old news and is not sent. */
const DELIVERY_WINDOW_MS = 24 * 60 * 60_000;
const SEND_TIMEOUT_MS = 30_000;
const RUNS_PER_INTENT = 20;

type ChannelTarget = Extract<DeliveryTarget, { kind: "channel" }>;

/** What there is to tell about a run now, and which outcomes a target subscribes to in order to hear it. */
function runStatus(
  services: DeliveryServices,
  intent: PersistentIntent,
  run: IntentRun,
): { status: DeliveredStatus; outcomes: readonly DeliveryOutcome[]; at: Instant } | undefined {
  if (run.state === "reminded") return { status: "reminded", outcomes: ["report"], at: run.updatedAt };
  if (run.state === "failed") return { status: "failed", outcomes: ["failed"], at: run.updatedAt };
  if (run.state !== "started") return undefined;
  const task = getTask(services.runtime.db, run.taskId);
  if (task === undefined) return undefined;
  const at = task.updatedAt;
  switch (task.state) {
    case "succeeded":
      return { status: "succeeded", outcomes: intent.schedule === undefined ? ["succeeded"] : ["succeeded", "report"], at };
    case "failed":
      return { status: "failed", outcomes: ["failed"], at };
    case "uncertain":
      return { status: "uncertain", outcomes: ["failed"], at };
    case "waiting_approval":
    case "waiting_input":
      return { status: "needs-input", outcomes: ["needs-input"], at };
    default:
      return undefined;
  }
}

/** Tell the person, once, that a channel copy did not reach the channel. */
function tellProblem(
  services: DeliveryServices,
  input: { intent: PersistentIntent; key: string; provider: string; problem: DeliveryProblem; at: Instant },
): void {
  const words = ownerHostText(services.runtime).delivery;
  const text = words.problem(input.provider, input.intent.summary, input.problem);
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
  input: { intent: PersistentIntent; run: IntentRun; status: DeliveredStatus; target: ChannelTarget; now: () => Instant },
): Promise<void> {
  const { intent, target, now } = input;
  const db = services.runtime.db;
  const owner = services.runtime.identity.ownerPrincipalId;
  const binding = getChannelBinding(db, target.target);
  // Named by the envelope and still the owner's own: a binding moved to another connection is not what was named.
  if (binding === undefined || binding.connectionRef !== target.connectionId) return;
  const connection = getExternalConnection(db, target.connectionId);
  if (connection === undefined || connection.principalId !== owner) return;

  const base = `delivery:${input.run.runId}:${input.status}:${binding.bindingId}`;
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
  const wait = RETRY_AFTER_MS[attempt - 2];
  if (previous !== undefined && Date.parse(now()) - Date.parse(previous.updatedAt) < (wait ?? 0)) return;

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
  const tell = (problem: DeliveryProblem): void => tellProblem(services, { intent, key: base, provider, problem, at: now() });
  const notSent = (reason: string, effectId?: string): void => {
    settle({ state: "failed", reason: reason.slice(0, 1000), ...(effectId === undefined ? {} : { effectId }) });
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
  if (decision.kind !== "execute") {
    settle({ state: decision.kind === "ask" ? "held" : "refused", reason: decision.reason.slice(0, 1000) });
    tell("policy");
    return;
  }

  const limit = Math.min(adapter.capabilities().maxTextLength ?? CHANNEL_TEXT_MAX, CHANNEL_TEXT_MAX);
  const text = ownerHostText(services.runtime).delivery.message(input.status, redactSecrets(intent.summary).slice(0, 200));
  const handed = await handOffChannelSend(services, {
    adapter,
    provider,
    address,
    content: { text: text.slice(0, limit), format: "plain" },
    idempotencyKey: key,
    conversationId: intent.conversationId,
    policyMode: policy.mode,
    decision,
    origin: "automation",
    description: `automation result on ${provider}`,
    intent: `Send an automation result on ${provider}`,
    now,
    onOpened: (effectId) => updateChannelDeliveryReceipt(db, { ...claimed.receipt, effectId, updatedAt: now() }),
    timeoutMs: SEND_TIMEOUT_MS,
  });
  switch (handed.kind) {
    case "sent":
      settle({ state: "sent", effectId: handed.effectId, externalMessageId: handed.outcome.externalMessageId });
      return;
    case "not-recorded":
      notSent(`the effect ledger could not record it: ${handed.reason}`);
      return;
    case "not-sent":
      notSent(handed.reason, handed.effectId);
      return;
    case "unknown":
      settle({ state: "unknown", effectId: handed.effectId, reason: handed.reason });
      tell(handed.recorded ? "unknown" : "unknown-unrecorded");
      return;
  }
}

/** Send what is due. Never throws: one delivery that fails does not hold back the others. */
export async function sweepDeliveries(services: DeliveryServices, now: () => Instant): Promise<void> {
  const db = services.runtime.db;
  if (stopHolding(db, services.runtime.identity.nodeId) !== undefined) return;
  for (const intent of listPersistentIntents(db, services.runtime.identity.ownerPrincipalId)) {
    if (intent.state !== "active") continue;
    const targets = (intent.envelope?.deliveryTargets ?? []).filter((target) => target.kind === "channel");
    if (targets.length === 0) continue;
    for (const run of recentIntentRuns(db, intent.intentId, RUNS_PER_INTENT)) {
      const ended = runStatus(services, intent, run);
      if (ended === undefined || Date.parse(now()) - Date.parse(ended.at) > DELIVERY_WINDOW_MS) continue;
      // A channel listed twice hears a status once: the receipt key names the channel, not the entry.
      for (const target of targets) {
        if (!target.on.some((outcome) => ended.outcomes.includes(outcome))) continue;
        try {
          await deliver(services, { intent, run, status: ended.status, target, now });
        } catch (cause) {
          process.stderr.write(`delivery: run ${run.runId} could not be sent (${cause instanceof Error ? cause.message : String(cause)})\n`);
        }
      }
    }
  }
}
