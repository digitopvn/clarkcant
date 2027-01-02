import { waiterRunner } from "@clarkcant/core";
import { redactSecrets, type CapabilityRef } from "@clarkcant/contracts";
import { listTasksWaitingOnCapability } from "@clarkcant/storage";

import { packageInstallDepsOf } from "./application/package-install.ts";
import { resumeTasksWaitingOnCapability } from "./capability-waiters.ts";
import { askAboutGap } from "./gap-question.ts";
import { oneLine } from "./read-inbox-tool.ts";
import type { NodeServices } from "./services.ts";

/**
 * A background task parked on a capability a listed package would provide raises the same gap question the model's
 * tool does, and runs once the answer makes the capability usable (`capability-gap-resume.ts`).
 *
 * A task a paired node handed over is left out: a remote request does not put an install question to the owner.
 */
export type ParkedTaskServices = Pick<NodeServices, "runtime" | "conductor" | "search" | "peerDelivery"> &
  Partial<Pick<NodeServices, "serviceHost" | "browserTokens">>;

const running = new WeakSet<object>();
/** Tasks whose last try failed, and when each may be tried again. Forgotten on restart, which is one more try. */
const held = new WeakMap<object, Map<string, { failures: number; nextAt: number }>>();
const MAX_BACKOFF_MS = 6 * 60 * 60_000;

export async function raiseGapsForParkedTasks(services: ParkedTaskServices, now: () => number = Date.now): Promise<void> {
  // One pass at a time, so a slow install is not asked about twice.
  if (running.has(services.runtime)) return;
  running.add(services.runtime);
  try {
    const { db, identity } = services.runtime;
    const failing = held.get(services.runtime) ?? new Map<string, { failures: number; nextAt: number }>();
    held.set(services.runtime, failing);
    const later = (taskId: string, why: string): void => {
      const failures = (failing.get(taskId)?.failures ?? 0) + 1;
      failing.set(taskId, { failures, nextAt: now() + Math.min(60_000 * 2 ** (failures - 1), MAX_BACKOFF_MS) });
      process.stderr.write(`capability gap: task ${taskId} is tried again later (${redactSecrets(why).slice(0, 200)})\n`);
    };
    for (const task of listTasksWaitingOnCapability(db, identity.nodeId)) {
      const capabilityRef = task.waitingCapabilityRef;
      if (capabilityRef === undefined || task.origin?.kind === "delegated") continue;
      // One task's trouble does not keep the others from their question.
      try {
        // Usable since it parked, most often a package service that finished starting: nothing to ask, so it runs.
        if (waiterRunner(services.conductor, task, capabilityRef as CapabilityRef) !== undefined) {
          resumeTasksWaitingOnCapability(services);
          continue;
        }
        if ((failing.get(task.taskId)?.nextAt ?? 0) > now()) continue;
        const outcome = await askAboutGap(packageInstallDepsOf(services), {
          conversationId: task.conversationId,
          goal: oneLine(redactSecrets(task.goal), 300).trim(),
          task: { taskId: task.taskId, capabilityRef },
        });
        if (outcome.kind === "failed") {
          later(task.taskId, outcome.code);
          continue;
        }
        failing.delete(task.taskId);
        // A yes given earlier covered it, so the task may go at once.
        if (outcome.kind === "installed") {
          await services.serviceHost?.reconcile();
          resumeTasksWaitingOnCapability(services);
        }
      } catch (cause) {
        later(task.taskId, cause instanceof Error ? cause.message : String(cause));
      }
    }
  } finally {
    running.delete(services.runtime);
  }
}

/** Look for parked tasks on an interval, unref'd like the node's other sweeps. */
export function startParkedTaskGapSweep(services: ParkedTaskServices, intervalMs = 60_000): { stop: () => void } {
  const timer = setInterval(() => {
    void raiseGapsForParkedTasks(services).catch((cause: unknown) => {
      process.stderr.write(`capability gap: could not look at parked tasks: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    });
  }, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
