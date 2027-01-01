import { ISOLATION_QUESTION_DIGEST, advanceEffect, type Instant } from "@clarkcant/contracts";
import { applyTaskEvent } from "@clarkcant/core";
import {
  type Database,
  type WorkRunRecord,
  allRows,
  pruneWorkRuns,
  setWorkRunState,
  unfinishedWorkRuns,
  unsettledEffects,
  upsertEffect,
} from "@clarkcant/storage";

import { type HostText, hostText } from "./host-text.ts";
import { PEER_ANSWERS } from "./peer-answers.ts";
import { isSameProcess, signalTree } from "./process-tree.ts";

/**
 * What a boot does with the work an earlier process of this node left open.
 *
 * The person never sees a process list, so a restart is invisible to them unless the node says something — and the
 * only honest thing to say is in the conversation where the work was asked for. Every unfinished run is reported
 * there, once, and then:
 *
 *   - **A process that is still alive is stopped.** A command or task worker whose node crashed keeps running with
 *     nobody able to reach it. Its pid is only acted on when this is the same machine boot *and* the kernel's start
 *     time for that pid is the one recorded, so a pid the kernel has since given to somebody else is never touched.
 *   - **Effect-free background work is run again, once.** Only in Autonomous mode, only within a day, and only for a
 *     request that has not already been re-run: a background worker has no folders and read-only tools, so running it
 *     again cannot do anything twice. Every other case asks instead.
 *   - **Work the Durable backend owns is only ever continued by it.** Never re-run from the start, whether or not that
 *     backend is on now: off, the request is reported as unfinished.
 *   - **Work with effects is never re-run.** A task this node was executing moves to `uncertain` through the ordinary
 *     state machine, which is the state that says "reconcile before believing either outcome"; a command is reported
 *     with its result unverified, and an effect the ledger still shows as handed off is marked `unknown`.
 *   - **A task the person allowed that never started is started.** Its approval is spent and no run took a lease since,
 *     so nothing of it has happened yet; asking again, or calling it unknown, would both be wrong.
 *   - **Work that only waited is not called unknown.** A task written down as waiting that never held anything has
 *     done nothing: it ends as not run, and the person may ask for it again.
 */

/** How old an interrupted background request may be and still be re-run without asking. */
export const RERUN_WINDOW_MS = 24 * 60 * 60_000;
/** How many times one request is re-run after restarts. Once: a request that dies twice is not a restart's fault. */
export const MAX_RERUNS = 1;
/** How long ended rows are kept for a later boot to read. */
export const WORK_RUN_RETENTION_MS = 7 * 24 * 60 * 60_000;

const INTERRUPTED_TASK_STATES = ["dispatched", "running", "pause_requested", "cancel_requested", "verifying"] as const;

export interface WorkRecoveryDeps {
  db: Database;
  nodeId: string;
  /** This process; rows written under it are its own and are left alone. */
  nodeBootId: string;
  /** This boot of the machine, or undefined where it cannot be read — in which case no pid is ever acted on. */
  machineBootId: string | undefined;
  now: () => Instant;
  newId: (prefix: string) => string;
  /** The execution policy in force, read once for this recovery. */
  policyMode: () => "autonomous" | "guarded" | "ask";
  /** Write one host message into a conversation. */
  report: (conversationId: string, text: string) => void;
  /** The words those messages are written in, in the owner's interface language; Vietnamese when not given. */
  text?: HostText;
  /** What to say about one interrupted task when there is more to say than that it was interrupted. */
  interruptedText?: (taskId: string, goal: string) => string | undefined;
  /** Submit a background request again under its own work id. Answers whether it was accepted. */
  rerun: (run: WorkRunRecord & { conversationId: string; requestText: string }) => boolean;
  /** Whether the Durable backend recorded itself as this work's owner. Absent when it is not on. */
  durableOwns?: (workId: string) => boolean;
  /** Continue a background request the Durable backend owns, from its checkpoint. Answers whether it was accepted. */
  resumeDurable?: (run: WorkRunRecord & { conversationId: string; requestText: string }) => boolean;
  /** End a task that was only waiting for a place as not run, and say so. Answers whether it did. */
  notRun?: (taskId: string) => boolean;
  /**
   * Queue a task the person allowed that no run ever started. False when this node cannot queue it, which then ends it
   * as not run. Absent on a node with no dispatcher, where such a task is treated like any other it was executing.
   */
  resumeAllowed?: (task: AllowedTask) => boolean;
  /** A task moved to `uncertain`, for whoever else waits on it: the peer that handed it over, when one did. */
  onUncertain?: (taskId: string, message: string) => void;
  /**
   * Whether something else on this node already shows what became of a task and what can be done about it. Its state
   * moves like any other's; only the line in the conversation, which would say less and could be wrong soon, is left out.
   */
  shownElsewhere?: (taskId: string) => boolean;
  /** Seams for a test: whether a pid is still the recorded process, and how a group is signalled. */
  isSameProcess?: (pid: number, procStartTime: string) => boolean;
  signalGroup?: (pgid: number) => void;
}

/** A task whose approval was granted and whose run never began. */
export interface AllowedTask {
  taskId: string;
  state: "waiting_approval" | "dispatched" | "running";
  approvalId: string;
  operationDigest: string;
}

export interface WorkRecoveryReport {
  /** Tasks the person had allowed that never started, queued now. */
  resumed: number;
  interrupted: number;
  rerun: number;
  /** Leftover process groups that were proven to be ours and stopped. */
  reaped: number;
  /** Tasks moved to `uncertain` because the process executing them is gone. */
  uncertainTasks: number;
  /** Effects on this node still waiting to be reconciled, for the startup line. */
  unsettledEffects: number;
  pruned: number;
}

export function recoverUnfinishedWork(deps: WorkRecoveryDeps): WorkRecoveryReport {
  const at = deps.now();
  const sameProcess = deps.isSameProcess ?? ((pid, start) => isSameProcess(pid, start));
  const signalGroup = deps.signalGroup ?? ((pgid) => void signalTree(pgid, "SIGKILL"));
  const mode = deps.policyMode();
  const report: WorkRecoveryReport = {
    resumed: 0,
    interrupted: 0,
    rerun: 0,
    reaped: 0,
    uncertainTasks: 0,
    unsettledEffects: 0,
    pruned: 0,
  };

  // Read before anything below moves a task or queues one.
  const allowed = deps.resumeAllowed === undefined ? [] : allowedNeverStarted(deps, at);
  const toResume = new Set(allowed.map((task) => task.taskId));

  const waited = new Set<string>();
  for (const run of unfinishedWorkRuns(deps.db, deps.nodeId, deps.nodeBootId)) {
    // One row that cannot be read back or reported must not stop the rest, nor the task pass after it.
    try {
      const reaped = reapLeftover(run, deps.machineBootId, sameProcess, signalGroup);
      if (reaped) report.reaped += 1;
      if (run.kind === "background") {
        // Closed first: a re-run reuses the work id and opens the row again under this boot.
        setWorkRunState(deps.db, run.workId, "interrupted", at);
        report.interrupted += 1;
        if (run.conversationId !== undefined && recoverBackground(deps, run, run.conversationId, mode, at)) report.rerun += 1;
        continue;
      }
      // Said before the row is closed: a boot that fails between the two says it again rather than never.
      if (run.kind === "command" && run.conversationId !== undefined) {
        deps.report(run.conversationId, (deps.text ?? hostText()).tasks.commandInterrupted(run.title, reaped));
      }
      if (run.kind === "task" && run.state === "queued" && neverHeldAnything(deps.db, run) && !toResume.has(run.workId)) {
        waited.add(run.workId);
      }
      // A task's report comes from the task pass below, which is where its state actually changes.
      setWorkRunState(deps.db, run.workId, "interrupted", at);
      report.interrupted += 1;
    } catch {
      // Left open; the next boot tries again.
    }
  }

  report.uncertainTasks = interruptTasks(deps, at, waited, toResume);
  // After the tasks: the task pass is what tells the conversation, and it finds a task by its state, not its effects.
  markInterruptedEffectsUnknown(deps, at);
  report.unsettledEffects = unsettledEffects(deps.db, deps.nodeId).length;
  report.pruned = pruneWorkRuns(deps.db, new Date(Date.parse(at) - WORK_RUN_RETENTION_MS).toISOString() as Instant);
  // Last, so a run started here is never swept up by the passes above as one an earlier process left.
  for (const task of allowed) {
    try {
      if (deps.resumeAllowed?.(task) === true) report.resumed += 1;
      else deps.notRun?.(task.taskId);
    } catch {
      // Left as it is; the next boot finds it again.
    }
  }
  return report;
}

/** Re-run one interrupted background request when that is safe, or say it did not finish. Answers whether it re-ran. */
function recoverBackground(
  deps: WorkRecoveryDeps,
  run: WorkRunRecord,
  conversationId: string,
  mode: ReturnType<WorkRecoveryDeps["policyMode"]>,
  at: Instant,
): boolean {
  const say = (deps.text ?? hostText()).background;
  const queued = run.state === "queued";
  // One backend owns a run: what is recorded as Durable's never falls back to being run again from the start.
  if (run.backend === "pi-durable" || deps.durableOwns?.(run.workId) === true) {
    const resumed =
      mode === "autonomous" &&
      run.requestText !== undefined &&
      deps.resumeDurable?.({ ...run, conversationId, requestText: run.requestText }) === true;
    deps.report(conversationId, resumed ? say.rebootContinue(run.title, queued) : say.rebootLost(run.title, queued));
    return resumed;
  }
  const eligible =
    mode === "autonomous" &&
    !run.effectful &&
    run.attempt < MAX_RERUNS &&
    run.requestText !== undefined &&
    Date.parse(at) - Date.parse(run.startedAt) < RERUN_WINDOW_MS;
  if (eligible && deps.rerun({ ...run, conversationId, requestText: run.requestText as string })) {
    deps.report(conversationId, say.rebootRerun(run.title, queued));
    return true;
  }
  deps.report(conversationId, say.rebootLost(run.title, queued));
  return false;
}

/** Stop a leftover process group, but only one proven to be the process that was recorded. */
function reapLeftover(
  run: WorkRunRecord,
  machineBootId: string | undefined,
  sameProcess: (pid: number, procStartTime: string) => boolean,
  signalGroup: (pgid: number) => void,
): boolean {
  if (run.pid === undefined || run.pgid === undefined || run.procStartTime === undefined) return false;
  // Only a group the recorded process led: its start time proves the leader, not some other group's id.
  if (run.pgid !== run.pid) return false;
  if (machineBootId === undefined || run.machineBootId !== machineBootId) return false;
  if (!sameProcess(run.pid, run.procStartTime)) return false;
  try {
    signalGroup(run.pgid);
    return true;
  } catch {
    return false;
  }
}

/** Every run takes a lease before it does anything, so one that took none since it began to wait has not run. */
function neverHeldAnything(db: Database, run: WorkRunRecord): boolean {
  return allRows(db, "SELECT 1 FROM leases WHERE holder_task_id = ? AND acquired_at >= ? LIMIT 1", run.workId, run.startedAt).length === 0;
}

/**
 * Tasks with a granted approval and no run since the decision. Only a recent one: a yes given long ago is not acted on
 * out of the blue. A task still waiting on the isolation question is left to `releaseIsolationWaiters`, which holds it
 * until its capability is free.
 */
function allowedNeverStarted(deps: WorkRecoveryDeps, at: Instant): AllowedTask[] {
  return allRows<{ task_id: string; state: AllowedTask["state"]; approval_id: string; operation_digest: string }>(
    deps.db,
    `SELECT tasks.task_id AS task_id, tasks.state AS state, a.approval_id AS approval_id, a.operation_digest AS operation_digest
       FROM tasks JOIN approvals a ON a.task_id = tasks.task_id
       WHERE tasks.execution_node_id = ? AND tasks.state IN ('waiting_approval', 'dispatched', 'running')
         AND a.decision = 'granted' AND a.decided_at >= ?
         AND (substr(a.operation_digest, 1, 19) = 'sha256:task-effect:'
           OR (tasks.state <> 'waiting_approval' AND substr(a.operation_digest, 1, ?) = ?))
         AND NOT EXISTS (SELECT 1 FROM approvals later WHERE later.task_id = a.task_id AND later.rowid > a.rowid)
         AND NOT EXISTS (SELECT 1 FROM leases l WHERE l.holder_task_id = a.task_id AND l.acquired_at >= a.decided_at)`,
    deps.nodeId,
    new Date(Date.parse(at) - RERUN_WINDOW_MS).toISOString(),
    ISOLATION_QUESTION_DIGEST.length,
    ISOLATION_QUESTION_DIGEST,
  ).map((row) => ({
    taskId: row.task_id,
    state: row.state,
    approvalId: row.approval_id,
    operationDigest: row.operation_digest,
  }));
}

/**
 * Tasks this node was executing when it went away.
 *
 * The process that would have reported their outcome is gone, so whether their effect happened is not known: that is
 * `uncertain`, reached through the same events a live executor would use. Reported once per task in its conversation.
 */
function interruptTasks(
  deps: WorkRecoveryDeps,
  at: Instant,
  waited: ReadonlySet<string>,
  toResume: ReadonlySet<string>,
): number {
  const placeholders = INTERRUPTED_TASK_STATES.map(() => "?").join(",");
  const rows = allRows<{ task_id: string; conversation_id: string; state: string; goal: string }>(
    deps.db,
    `SELECT task_id, conversation_id, state, goal FROM tasks WHERE execution_node_id = ? AND state IN (${placeholders})`,
    deps.nodeId,
    ...INTERRUPTED_TASK_STATES,
  );
  const coordination = { db: deps.db, nodeId: deps.nodeId, now: () => at, newId: deps.newId };
  let moved = 0;
  for (const row of rows) {
    if (toResume.has(row.task_id)) continue;
    try {
      if (waited.has(row.task_id) && deps.notRun?.(row.task_id) === true) continue;
    } catch {
      // Not settled, so it is treated like any other whose end nobody saw.
    }
    const event = row.state === "dispatched" ? "dispatch.timed_out" : "effect.unknown";
    try {
      const applied = applyTaskEvent(coordination, row.task_id, event);
      if (!applied.ok) continue;
    } catch {
      continue;
    }
    moved += 1;
    try {
      deps.onUncertain?.(row.task_id, PEER_ANSWERS.restarted);
    } catch {
      // The task's state here says it; a peer that is not told still sees no answer rather than a wrong one.
    }
    if (deps.shownElsewhere?.(row.task_id) === true) continue;
    const goal = row.goal.slice(0, 120);
    reportSafely(deps, row.conversation_id, deps.interruptedText?.(row.task_id, goal) ?? (deps.text ?? hostText()).tasks.taskInterrupted(goal));
  }
  return moved;
}

/**
 * Effects this node handed off and never heard back about.
 *
 * The process that was waiting for the answer is gone, so nobody will ever report it: a `submitted` row left by an
 * earlier process is `unknown`, which is what the inbox reports and what keeps the same command from running again on
 * its own. Nothing is re-sent here. One row that cannot be moved does not stop the rest; the next boot tries it again.
 */
function markInterruptedEffectsUnknown(deps: WorkRecoveryDeps, at: Instant): void {
  for (const effect of unsettledEffects(deps.db, deps.nodeId)) {
    if (effect.state !== "submitted") continue;
    try {
      const moved = advanceEffect(effect, {
        to: "unknown",
        at,
        reason: "the node restarted while this was running, so its outcome was never observed",
      });
      if (moved.ok) upsertEffect(deps.db, moved.effect);
    } catch {
      // Left `submitted`; the next boot finds it again.
    }
  }
}

/** The task has already moved; a report that fails must not undo that or stop the next task. */
function reportSafely(deps: WorkRecoveryDeps, conversationId: string, text: string): void {
  try {
    deps.report(conversationId, text);
  } catch {
    // The task's state says it; the conversation line is the part that was lost.
  }
}
