import type { Instant, TaskRecord } from "@clarkcant/contracts";
import { resumeCapabilityWaiters, type ResumedTask } from "@clarkcant/core";

import { stopHolding } from "./application/emergency-stop.ts";
import { reportDelegatedOutcome, reportDelegatedStatus } from "./delegation.ts";
import { ownerHostText } from "./host-text.ts";
import { workOf } from "./machine-names.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";

/**
 * The tasks waiting on a capability, run now that it is usable, each told once.
 *
 * Called when this node's capabilities change: after the project-work pack finishes loading, which is what a task
 * parked in the first minute after a start is waiting for. The sentence goes to the task's own conversation before the
 * run starts, so the person reads that it is going ahead before they read how it went. A task a paired node handed over
 * is said to that node too, so its owner hears it runs now.
 */
export function resumeTasksWaitingOnCapability(
  services: Pick<NodeServices, "runtime" | "conductor" | "search" | "peerDelivery">,
  input: { now?: () => Instant; asked?: string | undefined } = {},
): ResumedTask[] {
  const now = input.now ?? ((): Instant => new Date().toISOString() as Instant);
  const { runtime, conductor } = services;
  // Under an emergency stop parked work stays parked: run now it would only be refused and end as failed.
  if (stopHolding(runtime.db, runtime.identity.nodeId) !== undefined) return [];
  let toPeers = false;
  const skipped: TaskRecord[] = [];
  const resumed = resumeCapabilityWaiters(conductor, (task) => {
    try {
      appendHostReply(services, {
        conversationId: task.conversationId,
        text: ownerHostText(runtime).tasks.capabilityReady(workOf(runtime.db, task.taskId)),
        at: now(),
      });
    } catch (cause) {
      // A conversation that cannot be written to does not hold back the task it asked for.
      process.stderr.write(
        `could not tell conversation ${task.conversationId} that task ${task.taskId} resumed (${cause instanceof Error ? cause.message : String(cause)})\n`,
      );
    }
    // Nothing for a task no peer handed over.
    const told = reportDelegatedStatus(
      { db: runtime.db, identity: runtime.identity, now, newId: conductor.newId },
      { taskId: task.taskId, state: "running", message: "what the task was waiting for is ready", capabilityRef: task.capabilityRef },
    );
    toPeers ||= told;
  }, { asked: input.asked, onSkip: (task) => skipped.push(task) });
  for (const task of skipped) {
    // Nothing for a task no peer handed over.
    const told = reportDelegatedOutcome(
      { db: runtime.db, identity: runtime.identity, now, newId: conductor.newId },
      { taskId: task.taskId, outcome: "cancelled", message: "it waited more than a day for something to run it, so it was closed without running", ran: false },
    );
    toPeers ||= told;
  }
  const [first] = skipped;
  if (first !== undefined) {
    const words = ownerHostText(runtime).tasks;
    tryRecordNodeNotice(services, {
      sourceKind: "worker",
      category: "message",
      severity: "info",
      title: words.skippedWaitingTitle,
      body: words.skippedWaiting(skipped.length, workOf(runtime.db, first.taskId)),
      conversationId: first.conversationId,
      subject: { kind: "conversation", conversationId: first.conversationId },
      dedupKey: `tasks:${first.taskId}:skipped`,
      at: now(),
    });
  }
  if (toPeers) services.peerDelivery?.kick();
  return resumed;
}
