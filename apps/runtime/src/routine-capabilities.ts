/**
 * The installed capabilities a routine with no folder may call.
 *
 * Only a request/response tool of an active package's service that the model may see: a long-running job belongs to a
 * widget press, and a view-only tool belongs to its view. The same gate answers when the routine is set up and on every
 * call its worker makes, which then goes through `invokeCapability` like any other call.
 */
import { advanceEffect, type CapabilityRef, type EffectRecord } from "@clarkcant/contracts";
import { type ExecutionIntent, getCapability, markEffectUnknown, prepareEffect, type TaskServiceDeps } from "@clarkcant/core";
import { effectsForTask, transaction, upsertEffect } from "@clarkcant/storage";

import { type CapabilityInvokeDeps, type CapabilityInvokeOutcome, invokeCapability } from "./application/capability-invoke.ts";
import type { ServiceHost } from "./service-host.ts";

export function routineCapabilityProblem(host: ServiceHost | undefined, ref: string): string | undefined {
  const capability = ref as CapabilityRef;
  if (host?.serves(capability) === undefined) return `${ref} is not a capability of an installed package on this node`;
  if (host.visibleToModel?.(capability) === false) return `${ref} is only for its package's own view`;
  if (host.execution?.(capability)?.kind === "job") return `${ref} is a long-running job, which only a widget can start`;
  return undefined;
}

/** What the worker is told about each capability it may call: nothing beyond what the node's registry says. */
export function routineCapabilityBriefs(
  deps: CapabilityInvokeDeps,
  refs: readonly string[],
): { ok: true; capabilities: { ref: string; summary: string; inputSchema?: Record<string, unknown> }[] } | { ok: false; detail: string } {
  const capabilities: { ref: string; summary: string; inputSchema?: Record<string, unknown> }[] = [];
  for (const ref of refs) {
    const problem = routineCapabilityProblem(deps.serviceHost, ref);
    const descriptor = getCapability({ db: deps.db, nodeId: deps.nodeId }, ref as CapabilityRef, deps.nodeId);
    if (problem !== undefined || descriptor === undefined) return { ok: false, detail: problem ?? `${ref} is not registered on this node` };
    capabilities.push({
      ref,
      summary: descriptor.summary.slice(0, 500),
      ...(descriptor.inputSchema === undefined ? {} : { inputSchema: descriptor.inputSchema }),
    });
  }
  return { ok: true, capabilities };
}

export type RoutineCapabilityReply = { kind: "done" | "refused" | "unknown"; text: string };

export type RoutineCapabilityBroker = ((request: unknown) => Promise<RoutineCapabilityReply>) & { idle: () => Promise<void> };

/**
 * The host side of a routine worker's capability calls.
 *
 * Every call goes through `invokeCapability` with the routine's own effects as its intent, unattended: what the policy
 * would ask about is refused. A call that changes something is written to the task's effect ledger before it is sent,
 * and once one of them has an unknown outcome nothing further is sent, so it cannot be done twice.
 */
export function createRoutineCapabilityBroker(input: {
  capabilities: CapabilityInvokeDeps;
  ledger: TaskServiceDeps;
  taskId: string;
  runId: string;
  conversationId: string;
  allowed: readonly string[];
  intent: ExecutionIntent;
  /** Asked before each call: a stop, a budget or a lost lease ends what this run may send. */
  stopRequested: () => boolean;
}): RoutineCapabilityBroker {
  const running = new Set<Promise<unknown>>();

  async function answer(raw: unknown): Promise<RoutineCapabilityReply> {
    const request = (typeof raw === "object" && raw !== null ? raw : {}) as { ref?: unknown; args?: unknown };
    const ref = typeof request.ref === "string" ? request.ref : "";
    if (!input.allowed.includes(ref)) return { kind: "refused", text: "refused: this routine was not given that capability" };
    const problem = routineCapabilityProblem(input.capabilities.serviceHost, ref);
    if (problem !== undefined) return { kind: "refused", text: `refused: ${problem}` };
    const args = typeof request.args === "object" && request.args !== null && !Array.isArray(request.args)
      ? (request.args as Record<string, unknown>)
      : {};
    if (input.stopRequested()) return { kind: "refused", text: "refused: this task is stopping or has ended; nothing was run" };
    if (effectsForTask(input.ledger.db, input.taskId).some((effect) => effect.state === "unknown")) {
      return { kind: "refused", text: "not run: an earlier call of this task may or may not have taken effect; say so in the result" };
    }
    let effect: EffectRecord | undefined;
    let outcome: CapabilityInvokeOutcome | undefined;
    try {
      outcome = await invokeCapability(input.capabilities, {
        ref,
        args,
        source: "agent",
        origin: "automation",
        intent: input.intent,
        unattended: true,
        conversationId: input.conversationId,
        beforeSend: ({ effectCategory, description }) => {
          if (effectCategory === "read") return;
          effect = transaction(input.ledger.db, () => {
            const prepared = prepareEffect(input.ledger, {
              taskId: input.taskId,
              runId: input.runId,
              executorNodeId: input.ledger.nodeId,
              category: effectCategory,
              capabilityRef: ref as CapabilityRef,
              intent: description.slice(0, 2000),
              operationDigest: `sha256:task-capability:${input.runId}:${ref}`,
              externalSupportsDedup: false,
            });
            const submitted = advanceEffect(prepared, { to: "submitted", at: input.ledger.now() });
            if (!submitted.ok) throw new Error(submitted.message);
            upsertEffect(input.ledger.db, submitted.effect);
            return submitted.effect;
          });
        },
      });
    } finally {
      if (effect !== undefined) settle(effect, outcome);
    }
    if (outcome.kind === "done") return { kind: "done", text: outcome.output };
    if (outcome.kind === "refused") {
      return {
        kind: outcome.sent && outcome.code !== "SERVICE_TOOL_FAILED" ? "unknown" : "refused",
        text: `${outcome.message} (${outcome.code})`,
      };
    }
    return { kind: "refused", text: "refused: this call cannot be made from a routine; nothing further was run" };
  }

  /** The service's own answer settles the row; no answer leaves it unknown, which makes the task uncertain. */
  function settle(effect: EffectRecord, outcome: CapabilityInvokeOutcome | undefined): void {
    const at = input.ledger.now();
    if (outcome?.kind !== "done" && (outcome?.kind !== "refused" || (outcome.sent && outcome.code !== "SERVICE_TOOL_FAILED"))) {
      const reason = "the capability did not report whether the call took effect";
      if (markEffectUnknown(input.ledger, effect.effectId, reason).ok) return;
      const moved = advanceEffect(effect, { to: "unknown", at, reason });
      if (moved.ok) upsertEffect(input.ledger.db, moved.effect);
      return;
    }
    const moved = advanceEffect(
      effect,
      outcome.kind === "done"
        ? { to: "confirmed", at, evidence: "the capability's service answered" }
        : { to: "failed", at, evidence: outcome.message.slice(0, 500) },
    );
    if (moved.ok) upsertEffect(input.ledger.db, moved.effect);
  }

  const broker = (request: unknown): Promise<RoutineCapabilityReply> => {
    const reply = answer(request);
    running.add(reply);
    return reply.finally(() => running.delete(reply));
  };
  return Object.assign(broker, { idle: async () => { await Promise.allSettled([...running]); } });
}
