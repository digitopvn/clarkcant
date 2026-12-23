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

/**
 * Keep the last thing the other node said about a task, and when. Never moves back: a message that was queued before a
 * newer answer and arrives after it says nothing new. What it said before about effects outside it stands until it says
 * otherwise. Answers whether it was kept.
 */
export function recordTaskLastKnown(db: Database, input: { taskId: string; known: TaskLastKnown; at: Instant }): boolean {
  const before = getTaskRoute(db, input.taskId)?.lastKnown;
  const known: TaskLastKnown = { ...(before?.effects === undefined ? {} : { effects: before.effects }), ...input.known };
  const result = db
    .prepare(
      `UPDATE task_routes SET last_known = ?, last_known_at = ?, updated_at = ?
        WHERE task_id = ? AND (last_known_at IS NULL OR last_known_at <= ?)`,
    )
    .run(toJson(known), input.at, input.at, input.taskId, input.at);
  return Number(result.changes) > 0;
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
