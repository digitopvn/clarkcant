import type { CodingAgentPosture, Instant } from "@clarkcant/contracts";

import { type Database, allRows, oneRow } from "../db.ts";

/**
 * One row for each run handed to a coding agent installed on this node, written before the agent is started.
 *
 * It is what outlives the process: which agent owns the run, how much it was let touch, which working copy it was given
 * and the agent's own session id, so a later run can hand that session back to the same agent and to no other. The
 * task and run records say what the work achieved; this says who was doing it.
 */
export type CodingAgentRunState = "starting" | "running" | "stop-requested" | "succeeded" | "failed" | "stopped" | "unknown";

export interface CodingAgentRunRecord {
  runId: string;
  taskId: string;
  nodeId: string;
  conversationId: string;
  runtimeId: string;
  runtimeName: string;
  runtimeVersion?: string;
  posture: CodingAgentPosture;
  /** The task whose working copy the run writes in: its own, or the earlier one it goes on from. */
  checkoutTaskId: string;
  /** The agent's own name for its session, once it said it. Never shown, and only ever given back to the same agent. */
  nativeSessionId?: string;
  state: CodingAgentRunState;
  startedAt: Instant;
  endedAt?: Instant;
}

interface Row {
  run_id: string;
  task_id: string;
  node_id: string;
  conversation_id: string;
  runtime_id: string;
  runtime_name: string;
  runtime_version: string | null;
  posture: string;
  checkout_task_id: string;
  native_session_id: string | null;
  state: string;
  started_at: string;
  ended_at: string | null;
}

function fromRow(row: Row): CodingAgentRunRecord {
  return {
    runId: row.run_id,
    taskId: row.task_id,
    nodeId: row.node_id,
    conversationId: row.conversation_id,
    runtimeId: row.runtime_id,
    runtimeName: row.runtime_name,
    ...(row.runtime_version === null ? {} : { runtimeVersion: row.runtime_version }),
    posture: row.posture as CodingAgentPosture,
    checkoutTaskId: row.checkout_task_id,
    ...(row.native_session_id === null ? {} : { nativeSessionId: row.native_session_id }),
    state: row.state as CodingAgentRunState,
    startedAt: row.started_at as Instant,
    ...(row.ended_at === null ? {} : { endedAt: row.ended_at as Instant }),
  };
}

/** Claim the working copy and write the run down. Throws when another run still has that working copy. */
export function openCodingAgentRun(db: Database, run: Omit<CodingAgentRunRecord, "state" | "endedAt">): void {
  db.prepare(
    `INSERT INTO coding_agent_runs (run_id, task_id, node_id, conversation_id, runtime_id, runtime_name, runtime_version,
       posture, checkout_task_id, native_session_id, state, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'starting', ?)`,
  ).run(
    run.runId, run.taskId, run.nodeId, run.conversationId, run.runtimeId, run.runtimeName, run.runtimeVersion ?? null,
    run.posture, run.checkoutTaskId, run.nativeSessionId ?? null, run.startedAt,
  );
}

/** Record what the agent said about a run that is still open. An ended run is never reopened. */
export function noteCodingAgentRun(
  db: Database, runId: string,
  note: { state?: "running" | "stop-requested"; nativeSessionId?: string; runtimeVersion?: string },
): void {
  db.prepare(
    `UPDATE coding_agent_runs SET state = COALESCE(?, state), native_session_id = COALESCE(?, native_session_id),
       runtime_version = COALESCE(?, runtime_version) WHERE run_id = ? AND ended_at IS NULL`,
  ).run(note.state ?? null, note.nativeSessionId ?? null, note.runtimeVersion ?? null, runId);
}

export function endCodingAgentRun(
  db: Database, runId: string, state: "succeeded" | "failed" | "stopped" | "unknown", at: Instant,
): void {
  db.prepare("UPDATE coding_agent_runs SET state = ?, ended_at = ? WHERE run_id = ? AND ended_at IS NULL").run(state, at, runId);
}

/** Runs an earlier process of this node left open. Their process is gone, so how they ended is not known. */
export function abandonCodingAgentRuns(db: Database, nodeId: string, at: Instant): number {
  return Number(db.prepare(
    "UPDATE coding_agent_runs SET state = 'unknown', ended_at = ? WHERE node_id = ? AND ended_at IS NULL",
  ).run(at, nodeId).changes);
}

export function codingAgentRun(db: Database, runId: string): CodingAgentRunRecord | undefined {
  const row = oneRow<Row>(db, "SELECT * FROM coding_agent_runs WHERE run_id = ?", runId);
  return row && fromRow(row);
}

/** The run a task was given to a coding agent in. A task has at most one that started. */
export function codingAgentRunForTask(db: Database, taskId: string): CodingAgentRunRecord | undefined {
  const row = oneRow<Row>(db, "SELECT * FROM coding_agent_runs WHERE task_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", taskId);
  return row && fromRow(row);
}

/** A conversation's coding agent runs, newest first. */
export function codingAgentRunsFor(db: Database, conversationId: string, limit = 12): CodingAgentRunRecord[] {
  return allRows<Row>(
    db, "SELECT * FROM coding_agent_runs WHERE conversation_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?", conversationId, limit,
  ).map(fromRow);
}

/** The last run that worked in this copy: the one it was made for, or one that went on from it. */
export function lastCodingAgentRunIn(db: Database, checkoutTaskId: string): CodingAgentRunRecord | undefined {
  const row = oneRow<Row>(
    db, "SELECT * FROM coding_agent_runs WHERE checkout_task_id = ? ORDER BY ended_at IS NULL DESC, started_at DESC, rowid DESC LIMIT 1", checkoutTaskId,
  );
  return row && fromRow(row);
}

/** The copies a conversation's agents worked in, by the task each was made for. */
export function codingAgentCopiesOf(db: Database, conversationId: string): string[] {
  return allRows<{ checkout_task_id: string }>(
    db, "SELECT DISTINCT checkout_task_id FROM coding_agent_runs WHERE conversation_id = ?", conversationId,
  ).map((row) => row.checkout_task_id);
}
