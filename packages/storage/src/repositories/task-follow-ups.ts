import { taskFollowUpRequestSchema, type Instant, type TaskFollowUpRequest, type TaskFollowUpState } from "@clarkcant/contracts";

import { type Database, allRows, oneRow, parseJson, transaction } from "../db.ts";

/**
 * Work that waits for another piece of work to succeed.
 *
 * A row stands for one start that has not happened yet, under the id its task will have. That id is what makes it
 * happen once: a task with it can be made one time only, whichever process does it and however often it is looked at.
 */
export interface TaskFollowUp {
  taskId: string;
  afterTaskId: string;
  nodeId: string;
  conversationId: string;
  state: TaskFollowUpState;
  /** Why it did not start when the first one ended. */
  reason?: string;
  request: TaskFollowUpRequest;
  createdAt: Instant;
  updatedAt: Instant;
}

/** How many starts may wait on one node: as many as the dispatcher's own queue takes. */
export const TASK_FOLLOW_UPS_MAX = 10;

interface Row {
  task_id: string;
  after_task_id: string;
  node_id: string;
  conversation_id: string;
  state: string;
  reason: string | null;
  request: string;
  created_at: string;
  updated_at: string;
}

/** A row whose request cannot be read is nothing that could be started, so it is left out rather than guessed at. */
function fromRow(row: Row): TaskFollowUp[] {
  let raw: unknown;
  try {
    raw = parseJson(row.request, "task_follow_ups.request");
  } catch {
    return [];
  }
  const request = taskFollowUpRequestSchema.safeParse(raw);
  return !request.success ? [] : [{
    taskId: row.task_id,
    afterTaskId: row.after_task_id,
    nodeId: row.node_id,
    conversationId: row.conversation_id,
    state: row.state as TaskFollowUpState,
    ...(row.reason === null ? {} : { reason: row.reason }),
    request: request.data,
    createdAt: row.created_at as Instant,
    updatedAt: row.updated_at as Instant,
  }];
}

const read = (db: Database, where: string, ...values: string[]): TaskFollowUp[] =>
  allRows<Row>(db, `SELECT * FROM task_follow_ups WHERE ${where} ORDER BY created_at, rowid`, ...values).flatMap(fromRow);

/**
 * Keep one start until the work it waits for has ended.
 *
 * `cycle`: that work itself waits, directly or through others, for this one, so neither would ever start. `full`: as
 * many wait already as a node keeps. `exists`: this same start is kept already, in whatever state it is now.
 */
export function addTaskFollowUp(
  db: Database, input: Pick<TaskFollowUp, "taskId" | "afterTaskId" | "nodeId" | "conversationId" | "request"> & { at: Instant },
): "added" | "cycle" | "full" | "exists" {
  return transaction(db, () => {
    if (oneRow(db, "SELECT 1 AS found FROM task_follow_ups WHERE task_id = ?", input.taskId) !== undefined) return "exists";
    const waits = oneRow(db, `
      WITH RECURSIVE before(task_id) AS (
        SELECT ? UNION SELECT after_task_id FROM task_follow_ups JOIN before USING (task_id)
      ) SELECT 1 AS found FROM before WHERE task_id = ?`, input.afterTaskId, input.taskId);
    if (waits !== undefined) return "cycle";
    const { open } = oneRow<{ open: number }>(
      db, "SELECT COUNT(*) AS open FROM task_follow_ups WHERE node_id = ? AND state = 'waiting'", input.nodeId,
    ) ?? { open: 0 };
    if (open >= TASK_FOLLOW_UPS_MAX) return "full";
    db.prepare(
      `INSERT INTO task_follow_ups (task_id, after_task_id, node_id, conversation_id, state, request, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?)`,
    ).run(
      input.taskId, input.afterTaskId, input.nodeId, input.conversationId,
      JSON.stringify(taskFollowUpRequestSchema.parse(input.request)), input.at, input.at,
    );
    return "added";
  });
}

export function taskFollowUp(db: Database, taskId: string): TaskFollowUp | undefined {
  return read(db, "task_id = ?", taskId)[0];
}

/** What waits or was held on this node, oldest first. */
export function openTaskFollowUps(db: Database, nodeId: string): TaskFollowUp[] {
  return read(db, "node_id = ? AND state IN ('waiting', 'held')", nodeId);
}

/** Take off everything that waits on this node, for a stop of all that is at work. What was held already waits for nothing. */
export function dropWaitingFollowUps(db: Database, nodeId: string, at: Instant): number {
  return Number(db.prepare(
    "UPDATE task_follow_ups SET state = 'dropped', updated_at = ? WHERE node_id = ? AND state = 'waiting'",
  ).run(at, nodeId).changes);
}

/** Move one that is still in `from`. False when it was not: something else decided about it first. */
export function moveTaskFollowUp(
  db: Database, taskId: string, from: readonly TaskFollowUpState[], to: TaskFollowUpState, at: Instant, reason?: string,
): boolean {
  return Number(db.prepare(
    `UPDATE task_follow_ups SET state = ?, reason = ?, updated_at = ? WHERE task_id = ? AND state IN (${from.map(() => "?").join(", ")})`,
  ).run(to, reason ?? null, at, taskId, ...from).changes) > 0;
}
