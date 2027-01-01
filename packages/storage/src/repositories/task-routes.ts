import type {
  DataClass,
  DelegatedInput,
  DelegationRouting,
  EffectCategory,
  Instant,
  RouteCost,
  RouteDecision,
  TaskEffectCounts,
  TaskResource,
  TaskState,
} from "@clarkcant/contracts";

import { type Database, allRows, oneRow, parseJson, toJson } from "../db.ts";

/* ------------------------------------------------------------------ *
 * Task routes: which node a task was placed on, why, and what that node last said
 * ------------------------------------------------------------------ */

/** What the home recorded: what was asked, what was decided, and exactly what was approved to leave with it. */
export interface HomeRouteDocument {
  decision: RouteDecision;
  request: {
    goal: string;
    resources: TaskResource[];
    allowedCategories: EffectCategory[];
    /** The node the person named, by id. */
    namedNodeId?: string;
    keepHere: boolean;
    maxArtifactBytes?: number;
    /** The most the person said it may cost, or agreed to when they were asked. Absent is what running it here costs. */
    acceptedCost?: RouteCost;
    /** The person picked these exact files themselves, or agreed to send them when they were asked. */
    filesApproved: boolean;
  };
  /** The most sensitive class anything sent with it carries. */
  dataClass: DataClass;
  /** The files sent along, each the revision approved. */
  inputs: DelegatedInput[];
  /** How long this node serves those files to the executor. */
  inputsUntil?: Instant;
  /** What the person was asked to approve before anything left, when they had to be. */
  termsDigest?: string;
  sceneItemId?: string;
}

/** What the executor keeps of the hand-over: the terms it was chosen on and the files that came with it. */
export interface ExecutorRouteDocument {
  routing: DelegationRouting;
}

/** The last thing the other node said about the task. */
export interface TaskLastKnown {
  state: TaskState;
  ran?: boolean;
  effects?: TaskEffectCounts;
  /** Local order of observations. A request in flight can see that another answer overtook it, regardless of clocks. */
  observation?: number;
  /** A worker stopped after starting, but the result envelope carried no final count of its external effects. */
  checkEffects?: true;
  /** When it said so, by its own clock. */
  saidAt?: Instant;
}

interface TaskRouteCommon {
  taskId: string;
  /** The other node, or this one for a task that stayed here. */
  nodeId: string;
  grantId?: string;
  lastKnown?: TaskLastKnown;
  lastKnownAt?: Instant;
  /** Since when the other node is known not to answer about it. Absent while it answers, or was never asked. */
  silentSince?: Instant;
  createdAt: Instant;
  updatedAt: Instant;
}
export type HomeTaskRoute = TaskRouteCommon & { role: "home"; document: HomeRouteDocument };
export type ExecutorTaskRoute = TaskRouteCommon & { role: "executor"; document: ExecutorRouteDocument };
export type TaskRoute = HomeTaskRoute | ExecutorTaskRoute;

interface TaskRouteRow {
  task_id: string;
  role: "home" | "executor";
  node_id: string;
  grant_id: string | null;
  document: string;
  last_known: string | null;
  last_known_at: string | null;
  silent_since: string | null;
  created_at: string;
  updated_at: string;
}

function fromRow(row: TaskRouteRow): TaskRoute {
  const common: TaskRouteCommon = {
    taskId: row.task_id,
    nodeId: row.node_id,
    ...(row.grant_id === null ? {} : { grantId: row.grant_id }),
    ...(row.last_known === null ? {} : { lastKnown: parseJson<TaskLastKnown>(row.last_known, "task_routes.last_known") }),
    ...(row.last_known_at === null ? {} : { lastKnownAt: row.last_known_at as Instant }),
    ...(row.silent_since === null ? {} : { silentSince: row.silent_since as Instant }),
    createdAt: row.created_at as Instant,
    updatedAt: row.updated_at as Instant,
  };
  return row.role === "home"
    ? { ...common, role: "home", document: parseJson<HomeRouteDocument>(row.document, "task_routes.document") }
    : { ...common, role: "executor", document: parseJson<ExecutorRouteDocument>(row.document, "task_routes.document") };
}

/** Write where a task was placed, replacing what was decided before while keeping what the other node said since. */
export function putTaskRoute(
  db: Database,
  input: { taskId: string; nodeId: string; grantId?: string; at: Instant } & (
    | { role: "home"; document: HomeRouteDocument }
    | { role: "executor"; document: ExecutorRouteDocument }
  ),
): void {
  db.prepare(
    `INSERT INTO task_routes (task_id, role, node_id, grant_id, document, last_known, last_known_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)
     ON CONFLICT(task_id) DO UPDATE SET
       role = excluded.role, node_id = excluded.node_id, grant_id = excluded.grant_id,
       document = excluded.document, updated_at = excluded.updated_at`,
  ).run(input.taskId, input.role, input.nodeId, input.grantId ?? null, toJson(input.document), input.at, input.at);
}

export function getTaskRoute(db: Database, taskId: string): TaskRoute | undefined {
  const row = oneRow<TaskRouteRow>(db, "SELECT * FROM task_routes WHERE task_id = ?", taskId);
  return row === undefined ? undefined : fromRow(row);
}

/** How many requests a node said it sent out, whatever became of them. */
const sentOut = (effects: TaskEffectCounts | undefined): number => (effects === undefined ? 0 : effects.submitted + effects.confirmed + effects.unknown);

/**
 * Keep the last thing the other node said about a task, and when. `saidAt` is when it said so by its own clock, which is
 * what tells a newer word from an older one: two machines' clocks rarely agree. `at` is that moment as near as this node
 * knows it, and is what is shown.
 *
 * Never moves back: a message that was queued before a newer answer and arrives after it says nothing new, except that
 * something was sent out, which is never missed. A direct answer may supersede the observation it was asked about
 * even if the other machine set its clock back. It cannot erase a report received while the question was in flight.
 * Answers whether any of it was kept.
 */
export function recordTaskLastKnown(db: Database, input: {
  taskId: string; known: TaskLastKnown; saidAt: Instant; at: Instant; asked?: true; afterObservation?: number;
}): boolean {
  const route = getTaskRoute(db, input.taskId);
  if (route === undefined) return false;
  const { lastKnown: before, lastKnownAt: beforeAt } = route;
  const observation = before?.observation ?? 0;
  const overtaken = input.afterObservation !== undefined && input.afterObservation !== observation;
  // A queued report may predate a direct answer even if its timestamp is later. Only a current check can
  // establish that a request did not go through or clear a stopped worker's outstanding effect check.
  const currentCheck = input.asked && input.afterObservation === observation;
  if (!currentCheck && input.known.effects !== undefined && sentOut(input.known.effects) < sentOut(before?.effects)) return false;
  let known: TaskLastKnown = { ...(before?.effects === undefined ? {} : { effects: before.effects }), ...input.known, saidAt: input.saidAt };
  const stopped = known.state === "cancelled" && known.ran !== undefined;
  if ((before?.checkEffects && (!currentCheck || !input.known.effects)) || (stopped && known.ran && !input.known.effects)) known.checkEffects = true;
  const older = !input.asked && !stopped && before?.saidAt !== undefined && Date.parse(input.saidAt) < Date.parse(before.saidAt);
  if (before && (overtaken || older)) {
    if (input.known.effects === undefined || sentOut(input.known.effects) <= sentOut(before.effects)) return false;
    known = { ...before, ran: true, effects: input.known.effects };
  }
  known.observation = observation + 1;
  const at = beforeAt !== undefined && Date.parse(beforeAt) > Date.parse(input.at) ? beforeAt : input.at;
  db.prepare("UPDATE task_routes SET last_known = ?, last_known_at = ?, updated_at = ? WHERE task_id = ?").run(toJson(known), at, at, input.taskId);
  return true;
}

/**
 * Note that the other node does not answer about a task, or answers again. Answers whether that changed, so a person
 * is told once when it goes silent and once when it is back, whatever restarts in between.
 */
export function markTaskSilence(db: Database, input: { taskId: string; silent: boolean; at: Instant }): boolean {
  const result = input.silent
    ? db
        .prepare("UPDATE task_routes SET silent_since = ?, updated_at = ? WHERE task_id = ? AND silent_since IS NULL")
        .run(input.at, input.at, input.taskId)
    : db.prepare("UPDATE task_routes SET silent_since = NULL, updated_at = ? WHERE task_id = ? AND silent_since IS NOT NULL").run(input.at, input.taskId);
  return Number(result.changes) > 0;
}

/** Tasks another node handed here with files, still waiting for those files, oldest first. */
export function listExecutorTasksAwaitingInputs(db: Database): string[] {
  return allRows<{ task_id: string }>(
    db,
    `SELECT r.task_id FROM task_routes r JOIN tasks t ON t.task_id = r.task_id
      WHERE r.role = 'executor' AND t.state = 'queued' AND json_extract(r.document, '$.routing.inputs') IS NOT NULL
      ORDER BY r.created_at, r.rowid`,
  ).map((row) => row.task_id);
}

/** A worker can finish before a request it sent has been reconciled. */
export function awaitingTaskEffects(known: TaskLastKnown | undefined): boolean {
  return known?.checkEffects === true || (known?.effects !== undefined && known.effects.submitted + known.effects.unknown > 0);
}

/** Every task placed elsewhere that is still open, optionally including ended runs with unresolved effects. */
export function listOpenHandOvers(db: Database, hereNodeId: string, options: { includeUnsettledEffects?: boolean } = {}): HomeTaskRoute[] {
  return allRows<TaskRouteRow>(
    db,
    `SELECT r.* FROM task_routes r JOIN tasks t ON t.task_id = r.task_id
      WHERE r.role = 'home' AND r.node_id <> ? AND (t.state NOT IN ('succeeded','failed','cancelled')
        OR (? AND (json_extract(r.last_known, '$.checkEffects') = 1
          OR json_extract(r.last_known, '$.effects.submitted') > 0 OR json_extract(r.last_known, '$.effects.unknown') > 0)))
      ORDER BY r.created_at DESC, r.rowid DESC`,
    hereNodeId,
    options.includeUnsettledEffects ? 1 : 0,
  ).map(fromRow).filter((route): route is HomeTaskRoute => route.role === "home");
}

/** Tasks this node placed on another one, newest first; `nodeId` narrows to one node. */
export function listHomeTaskRoutes(db: Database, options: { nodeId?: string; limit?: number } = {}): HomeTaskRoute[] {
  const limit = options.limit ?? 200;
  const rows =
    options.nodeId === undefined
      ? allRows<TaskRouteRow>(db, "SELECT * FROM task_routes WHERE role = 'home' ORDER BY created_at DESC, rowid DESC LIMIT ?", limit)
      : allRows<TaskRouteRow>(
          db,
          "SELECT * FROM task_routes WHERE role = 'home' AND node_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
          options.nodeId,
          limit,
        );
  return rows.map(fromRow).filter((route): route is HomeTaskRoute => route.role === "home");
}
