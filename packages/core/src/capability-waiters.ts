import type { CapabilityRef, TaskRecord } from "@clarkcant/contracts";
import { getTask, listTasksWaitingOnCapability, pendingIntentRuns } from "@clarkcant/storage";

import { canRunHere, parkedTooLong, waiterRunner } from "./automation.ts";
import type { ConductorDeps } from "./conductor.ts";
import { advanceResolving, applyTaskEvent, cancelTask, type TaskServiceDeps } from "./task-service.ts";

export interface ResumedTask {
  taskId: string;
  conversationId: string;
  capabilityRef: string;
  executionNodeId: string;
}

/**
 * The person has just said yes to what a parked task was waiting for, so its wait counts from now.
 *
 * Written on the task itself, before anything is installed: installing can start a service that resumes waiters before
 * the answer's own follow-up runs, and every path to running it reads this same time. For a routine it is the newest
 * parked run that is marked, since that is the only one of its runs that is ever run.
 */
export function askedAgain(deps: TaskServiceDeps, taskId: string): void {
  let task = getTask(deps.db, taskId);
  if (task?.origin?.kind === "persistent") {
    const intentId = task.origin.intentId;
    const newest = pendingIntentRuns(deps.db)
      .filter((run) => run.intentId === intentId && getTask(deps.db, run.taskId)?.state === "waiting_capability")
      .at(-1);
    task = newest === undefined ? task : getTask(deps.db, newest.taskId);
  }
  const capabilityRef = task?.waitingCapabilityRef as CapabilityRef | undefined;
  if (task?.state !== "waiting_capability" || capabilityRef === undefined) return;
  // Parked again by the ordinary moves, in one synchronous step.
  applyTaskEvent(deps, task.taskId, "capability.ready");
  applyTaskEvent(deps, task.taskId, "resolve.start");
  advanceResolving(deps, task.taskId, { kind: "needs-capability", capabilityRef });
}

/**
 * Tasks parked on a capability that has since become usable, taken back and run.
 *
 * A task a person asked for parks when nothing on the node can do it yet; most often the project-work pack is still
 * loading after the node started. Nothing else would ever move it again, so once a capability becomes usable this
 * takes each task waiting on it through resolution and dispatch the way the conductor does, and hands it to the same
 * runner.
 *
 * Once per task, however often it is called: a task leaves `waiting_capability` in the same synchronous step that
 * hands it over, so a second call, or a later boot, does not find it waiting. An automation's own task is left to the
 * automation service, which resumes its runs on its tick. A task a paired node handed over goes ahead here too, but
 * only on this node's own capability: it runs here or not at all.
 *
 * `onResume` is called before the runner starts, so what it says reaches the conversation ahead of the run's report.
 * A task that has been parked for more than a day is closed instead of run, and handed to `onSkip` (`askedAgain`
 * restarts that wait).
 *
 * A node with no runner moves nothing: a task dispatched to nobody would sit there claiming to run.
 */
export function resumeCapabilityWaiters(
  deps: ConductorDeps,
  onResume?: (task: ResumedTask) => void,
  onSkip?: (task: TaskRecord) => void,
): ResumedTask[] {
  const runTask = deps.runTask;
  if (runTask === undefined) return [];
  const resumed: ResumedTask[] = [];
  for (const task of listTasksWaitingOnCapability(deps.db, deps.nodeId)) {
    if (task.origin?.kind === "persistent") continue;
    if (task.waitingCapabilityRef === undefined) continue;
    const capabilityRef = task.waitingCapabilityRef as CapabilityRef;
    const chosen =
      task.origin?.kind === "delegated"
        ? canRunHere(deps, capabilityRef)
          ? { executionNodeId: deps.nodeId }
          : undefined
        : waiterRunner(deps, task, capabilityRef);
    if (chosen === undefined) continue;
    if (parkedTooLong(task, deps.now())) {
      if (cancelTask(deps, task.taskId).ok) onSkip?.(task);
      continue;
    }
    if (!applyTaskEvent(deps, task.taskId, "capability.ready").ok) continue;
    if (!applyTaskEvent(deps, task.taskId, "resolve.start").ok) continue;
    if (!advanceResolving(deps, task.taskId, { kind: "ready", executionNodeId: chosen.executionNodeId }).ok) continue;
    if (!applyTaskEvent(deps, task.taskId, "dispatch.acknowledged").ok) continue;
    const entry: ResumedTask = {
      taskId: task.taskId,
      conversationId: task.conversationId,
      capabilityRef,
      executionNodeId: chosen.executionNodeId,
    };
    onResume?.(entry);
    runTask({ taskId: entry.taskId, capabilityRef, executionNodeId: entry.executionNodeId });
    resumed.push(entry);
  }
  return resumed;
}
