import { nowInstant } from "@clarkcant/contracts";
import { type CoordinationDeps, clearEmergencyStop, emergencyStopActive, requestEmergencyStop } from "@clarkcant/core";
import { appendAuditEvent, dropWaitingFollowUps } from "@clarkcant/storage";
import type { Database } from "@clarkcant/storage";

import { stopDashboardReview } from "../dashboard-review.ts";
import { closeAllLineQuestions } from "../diff-anchor/pointer.ts";
import { publishNodeEvent } from "../node-events.ts";
import type { NodeServices } from "../services.ts";
import { stopRunningCommands } from "../run-command.ts";
import { nodeWork } from "../work-supervisor.ts";
import { cancelAllActionRuns } from "./action-runs.ts";
import { stopSkillEvaluations } from "../skill-revisions.ts";

/**
 * The emergency stop.
 *
 * It kills rather than asks, because the point of a stop is that it works on something that is not listening. The
 * order is the order of reach: a child process is the one thing that outlives this node's turn, then the turns
 * themselves, then the background workers nobody is awaiting.
 *
 * A flow rather than parsing, which is why it lives here: it reaches into three different owners of running work
 * and writes the audit row itself. The route only turns the report into a status.
 */
export interface EmergencyStopDeps {
  db: Database;
  ownerPrincipalId: string;
  nodeId: string;
  newId: (prefix: string) => string;
  /** Absent on a node with no turns to control, which is a report of zero rather than an error. */
  turnControl?:
    | {
        running(): string[];
        interrupt(conversationId: string): boolean;
        stopBackgroundSessions?: (reason?: "stop" | "shutdown") => Promise<number>;
      }
    | undefined;
  /** Absent on a fixture node, which spawns no workers to kill. */
  taskDispatch?: { stopAll(): number } | undefined;
  /** The terminals opened in the conversation. A shell is running work too, and a stop that left it running would not be one. */
  terminals?: { stopAll(): number } | undefined;
  /**
   * Installed packages' services. A person's stop kills them and starts them again from scratch, so whatever a service
   * was doing stops while its capabilities come back; a shutdown only stops them.
   */
  services?: { stopAll(options?: { restart?: boolean }): Promise<number> } | undefined;
  /** The background check of what the owner said. Stopping it leaves the notes as they are; the setting stays as it was. */
  memoryLearning?: { stop(): boolean } | undefined;
  /** The background lane. Defaults to the node's supervisor; a test passes its own. */
  work?: { cancelBackground(reason?: "stopped" | "shutdown"): number; cancelKind?(kind: "job"): number };
  /**
   * Why everything is being stopped. A person's stop is `stopped`, and each background run says so in its conversation;
   * a shutdown is `shutdown`, which leaves the report of what was interrupted to the next boot.
   */
  reason?: "stop" | "shutdown";
}

export interface EmergencyStopReport {
  commands: number;
  turns: number;
  background: number;
  jobs: number;
  tasks: number;
  terminals: number;
  services: number;
  actions: number;
}

/** The stop over everything this node runs, said to every open page. The route and a typed sentence both end here. */
export async function emergencyStopNode(
  services: Pick<NodeServices, "runtime" | "conductor" | "turnControl" | "taskDispatch" | "terminals" | "serviceHost" | "memoryLearning">,
): Promise<EmergencyStopReport> {
  const { runtime } = services;
  closeAllLineQuestions(services);
  const report = await performEmergencyStop({
    db: runtime.db,
    ownerPrincipalId: runtime.identity.ownerPrincipalId,
    nodeId: runtime.identity.nodeId,
    newId: services.conductor.newId,
    turnControl: services.turnControl,
    taskDispatch: services.taskDispatch,
    terminals: services.terminals,
    services: services.serviceHost,
    memoryLearning: services.memoryLearning,
  });
  publishNodeEvent(services, "emergency-stop.changed");
  return report;
}

/** Why new automations and tasks are refused, and since when, or nothing while no stop holds them. */
export function stopHolding(db: Database, nodeId: string): { requestedAt: string } | undefined {
  const state = emergencyStopActive(latchDeps(db, nodeId));
  return state.active ? { requestedAt: state.requestedAt } : undefined;
}

/**
 * Lets new work start again, as the person said. It starts nothing: what the stop ended stays ended. Reports whether
 * a stop was holding.
 */
export function resumeAfterEmergencyStop(deps: { db: Database; ownerPrincipalId: string; nodeId: string; newId: (prefix: string) => string }): boolean {
  if (stopHolding(deps.db, deps.nodeId) === undefined) return false;
  clearEmergencyStop(latchDeps(deps.db, deps.nodeId));
  appendAuditEvent(deps.db, {
    auditId: deps.newId("audit"),
    principalId: deps.ownerPrincipalId,
    nodeId: deps.nodeId,
    kind: "stop",
    summary: "new work allowed again after an emergency stop",
    outcome: "done",
    at: nowInstant(),
  });
  return true;
}

/** The latch reads and writes one row of its own; nothing it does draws an id. */
function latchDeps(db: Database, nodeId: string): CoordinationDeps {
  return { db, nodeId, now: nowInstant, newId: (prefix) => prefix };
}

export async function performEmergencyStop(deps: EmergencyStopDeps): Promise<EmergencyStopReport> {
  const shutdown = deps.reason === "shutdown";
  // Latched before anything is killed, so a timer or signal that lands meanwhile starts nothing. A node going down is
  // not a person saying stop, and must come back able to work.
  if (!shutdown) requestEmergencyStop(latchDeps(deps.db, deps.nodeId), { scope: "all", reason: "emergency stop" });
  const reviews = stopDashboardReview(deps.db, shutdown);
  const commands = stopRunningCommands();
  // The supervisor first: it owns the queue, and a queued request left behind would start the moment a place freed.
  let background = (deps.work ?? nodeWork()).cancelBackground(shutdown ? "shutdown" : "stopped");
  if (deps.memoryLearning?.stop()) background += 1;
  background += stopSkillEvaluations(deps.db);
  const jobs = (deps.work ?? nodeWork()).cancelKind?.("job") ?? 0;
  const control = deps.turnControl;
  let turns = 0;
  if (control !== undefined) {
    for (const runningIn of control.running()) {
      if (control.interrupt(runningIn)) turns += 1;
    }
  }
  // A supervisor signal removes the worker from the backstop synchronously. Dispatch every
  // other stop before waiting for any remaining provider cancellation to drain.
  const remaining = control?.stopBackgroundSessions?.(deps.reason);
  // Dispatched task workers are their own child processes, outside `stopRunningCommands`'s registry
  // (which only tracks the guarded-command path) and outside the turn control (which only tracks model
  // turns). A stop that reached everything else and left a worker running would not be an emergency stop.
  // What waits for one of them goes first, or the end of that one would be asked about. A node that goes down keeps it.
  const waiting = shutdown ? 0 : dropWaitingFollowUps(deps.db, deps.nodeId, nowInstant());
  const tasks = (deps.taskDispatch?.stopAll() ?? 0) + reviews + waiting;
  const terminals = deps.terminals?.stopAll() ?? 0;
  // Before the services go down: a widget's call withdrawn first is reported as stopped, with its effect unknown, rather
  // than as a service that vanished mid-call.
  const actions = cancelAllActionRuns();
  const [services, additional] = await Promise.all([
    deps.services?.stopAll({ restart: !shutdown }).catch(() => 0) ?? 0,
    remaining ?? 0,
  ]);
  background += additional;

  const stopped = commands + turns + background + jobs + tasks + terminals + services + actions;
  if (stopped > 0) {
    // Written down whether or not anybody was watching: a stop is the event most likely to need explaining later.
    appendAuditEvent(deps.db, {
      auditId: deps.newId("audit"),
      principalId: deps.ownerPrincipalId,
      nodeId: deps.nodeId,
      kind: "stop",
      summary: `${shutdown ? "tắt Clark" : "dừng khẩn cấp"}: ${commands} lệnh, ${turns} lượt, ${background} việc nền, ${jobs} việc của gói, ${tasks} việc được giao, ${terminals} cửa sổ lệnh, ${services} dịch vụ${actions > 0 ? `, ${String(actions)} thao tác trong cuộc trò chuyện` : ""}`,
      outcome: "stopped",
      at: nowInstant(),
    });
  }
  return { commands, turns, background, jobs, tasks, terminals, services, actions };
}
