import { type Database, allRows, oneRow, transaction } from "../db.ts";
import type { CodingAgentRunRecord } from "./coding-agent-runs.ts";
import { codingAgentRun } from "./coding-agent-runs.ts";

/**
 * What coding agent runs reported as they went. The documents are written by the node, already redacted and bounded;
 * this keeps their order, so that an entry that changed is read again by a cursor that had passed it.
 */

export type CodingAgentEntryKind = "message" | "tool";

export interface CodingAgentEntryRecord {
  entryId: string;
  position: number;
  seq: number;
  kind: CodingAgentEntryKind;
  document: string;
}

export interface CodingAgentProgressRecord {
  /** The latest change of anything about the run's activity. */
  seq: number;
  /** Entries no longer kept. */
  dropped: number;
  plan?: string;
  changes?: string;
}

interface EntryRow {
  entry_id: string;
  position: number;
  seq: number;
  kind: CodingAgentEntryKind;
  document: string;
}

const fromRow = (row: EntryRow): CodingAgentEntryRecord => ({
  entryId: row.entry_id, position: Number(row.position), seq: Number(row.seq), kind: row.kind, document: row.document,
});

/** The next seq of this run, with its progress row made if it has none. Called inside a transaction. */
function nextSeq(db: Database, runId: string): number {
  db.prepare("INSERT OR IGNORE INTO coding_agent_progress (run_id) VALUES (?)").run(runId);
  db.prepare("UPDATE coding_agent_progress SET seq = seq + 1 WHERE run_id = ?").run(runId);
  return Number(oneRow<{ seq: number }>(db, "SELECT seq FROM coding_agent_progress WHERE run_id = ?", runId)?.seq ?? 1);
}

/**
 * Add an entry, or change the one with that id. The same document again changes nothing. Past `keep` entries the oldest
 * go, and are counted.
 */
export function saveCodingAgentEntry(
  db: Database, runId: string, entry: { entryId: string; kind: CodingAgentEntryKind; document: string }, keep: number,
): void {
  transaction(db, () => {
    const existing = oneRow<{ document: string }>(
      db, "SELECT document FROM coding_agent_activity WHERE run_id = ? AND entry_id = ?", runId, entry.entryId,
    );
    if (existing?.document === entry.document) return;
    const seq = nextSeq(db, runId);
    if (existing !== undefined) {
      db.prepare("UPDATE coding_agent_activity SET document = ?, seq = ? WHERE run_id = ? AND entry_id = ?")
        .run(entry.document, seq, runId, entry.entryId);
      return;
    }
    db.prepare("UPDATE coding_agent_progress SET position = position + 1 WHERE run_id = ?").run(runId);
    db.prepare(
      `INSERT INTO coding_agent_activity (run_id, entry_id, position, seq, kind, document)
       SELECT ?, ?, position, ?, ?, ? FROM coding_agent_progress WHERE run_id = ?`,
    ).run(runId, entry.entryId, seq, entry.kind, entry.document, runId);
    const dropped = Number(db.prepare(
      `DELETE FROM coding_agent_activity WHERE run_id = ? AND position <=
         (SELECT position - ? FROM coding_agent_progress WHERE run_id = ?)`,
    ).run(runId, keep, runId).changes);
    if (dropped > 0) db.prepare("UPDATE coding_agent_progress SET dropped = dropped + ? WHERE run_id = ?").run(dropped, runId);
  });
}

/** Keep the latest of one of the two things kept whole: the agent's plan, or the changed files. The same again changes nothing. */
export function saveCodingAgentSnapshot(db: Database, runId: string, part: "plan" | "changes", document: string): void {
  transaction(db, () => {
    const column = part === "plan" ? "plan" : "changes";
    const row = oneRow<{ kept: string | null }>(db, `SELECT ${column} AS kept FROM coding_agent_progress WHERE run_id = ?`, runId);
    if (row?.kept === document) return;
    nextSeq(db, runId);
    db.prepare(`UPDATE coding_agent_progress SET ${column} = ? WHERE run_id = ?`).run(document, runId);
  });
}

export function codingAgentProgress(db: Database, runId: string): CodingAgentProgressRecord {
  const row = oneRow<{ seq: number; dropped: number; plan: string | null; changes: string | null }>(
    db, "SELECT seq, dropped, plan, changes FROM coding_agent_progress WHERE run_id = ?", runId,
  );
  if (row === undefined) return { seq: 0, dropped: 0 };
  return {
    seq: Number(row.seq), dropped: Number(row.dropped),
    ...(row.plan === null ? {} : { plan: row.plan }), ...(row.changes === null ? {} : { changes: row.changes }),
  };
}

/** Entries that changed after `after`, in the order they changed. */
export function codingAgentEntriesAfter(db: Database, runId: string, after: number, limit: number): CodingAgentEntryRecord[] {
  return allRows<EntryRow>(
    db, "SELECT entry_id, position, seq, kind, document FROM coding_agent_activity WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?",
    runId, after, limit,
  ).map(fromRow);
}

/** The newest message, or the newest tool call whose document says it is still running. */
export function latestCodingAgentEntry(db: Database, runId: string, which: "message" | "running-tool"): CodingAgentEntryRecord | undefined {
  const row = oneRow<EntryRow>(
    db,
    `SELECT entry_id, position, seq, kind, document FROM coding_agent_activity WHERE run_id = ? AND kind = ?
       ${which === "running-tool" ? "AND json_extract(document, '$.status') = 'running'" : ""} ORDER BY position DESC LIMIT 1`,
    runId, which === "message" ? "message" : "tool",
  );
  return row && fromRow(row);
}

/** This node's runs: those still open first, newest first, then those that ended, latest first. */
export function recentCodingAgentRuns(
  db: Database, nodeId: string, filter: { conversationId?: string; limit: number },
): CodingAgentRunRecord[] {
  return allRows<{ run_id: string }>(
    db,
    `SELECT run_id FROM coding_agent_runs WHERE node_id = ? ${filter.conversationId === undefined ? "" : "AND conversation_id = ?"}
     ORDER BY ended_at IS NOT NULL, COALESCE(ended_at, started_at) DESC, rowid DESC LIMIT ?`,
    ...[nodeId, ...(filter.conversationId === undefined ? [] : [filter.conversationId]), filter.limit],
  ).flatMap(({ run_id }) => {
    const run = codingAgentRun(db, run_id);
    return run === undefined ? [] : [run];
  });
}
