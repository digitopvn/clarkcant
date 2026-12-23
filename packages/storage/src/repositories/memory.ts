import { type Database, allRows, inTransaction, oneRow } from "../db.ts";
import { type MemoryRevisionCause, appendMemoryRevision } from "./memory-revisions.ts";

/* ------------------------------------------------------------------ *
 * Memory
 *
 * One row is a sentence the agent chose to keep, and the conversation
 * it was learned in. Deletion is real, because the Memory tab promises
 * that what somebody removes is gone rather than hidden.
 * ------------------------------------------------------------------ */

export interface MemoryRecordInput {
  memoryId: string;
  principalId: string;
  conversationId: string;
  sourceMessageId?: string;
  kind: string;
  scope: string;
  text: string;
  at: string;
  /** Who put it there: `asked` when absent, which is what every note was before the others existed. */
  origin?: string;
  editedAt?: string;
  /** When the owner said the words. */
  saidAt?: string;
  projectId?: string;
  projectName?: string;
}

/**
 * Write one note, and how it reads now as its latest version.
 *
 * A note that takes the place of another keeps its id, so what it said before stays behind it. `change` says why it reads
 * differently from then; the first writing of a note needs no reason.
 */
export function insertMemoryRecord(
  db: Database,
  record: MemoryRecordInput,
  change: { cause: MemoryRevisionCause; at: string } = { cause: "replaced", at: record.at },
): void {
  db.prepare(
    `INSERT INTO memory_records
       (memory_id, principal_id, conversation_id, source_message_id, kind, scope, text, created_at,
        origin, edited_at, said_at, project_id, project_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.memoryId,
    record.principalId,
    record.conversationId,
    record.sourceMessageId ?? null,
    record.kind,
    record.scope,
    record.text,
    record.at,
    record.origin ?? "asked",
    record.editedAt ?? null,
    record.saidAt ?? null,
    record.projectId ?? null,
    record.projectName ?? null,
  );
  appendNoteRevision(db, record, change);
}

function appendNoteRevision(db: Database, record: MemoryRecordInput, { cause, at }: { cause: MemoryRevisionCause; at: string }): void {
  appendMemoryRevision(db, {
    principalId: record.principalId, itemId: record.memoryId, cause, at, conversationId: record.conversationId, scope: record.scope,
    text: record.text, was: record,
  });
}

export interface MemoryRow extends Record<string, unknown> {
  memory_id: string;
  conversation_id: string;
  source_message_id: string | null;
  kind: string;
  scope: string;
  text: string;
  created_at: string;
  origin: string;
  edited_at: string | null;
  said_at: string | null;
  project_id: string | null;
  project_name: string | null;
}

export function toMemoryRecord(row: MemoryRow): MemoryRecordInput & { memoryId: string } {
  return {
    memoryId: String(row.memory_id),
    principalId: "",
    conversationId: String(row.conversation_id),
    ...(row.source_message_id === null ? {} : { sourceMessageId: String(row.source_message_id) }),
    kind: String(row.kind),
    scope: String(row.scope),
    text: String(row.text),
    at: String(row.created_at),
    origin: String(row.origin),
    ...(row.edited_at === null ? {} : { editedAt: String(row.edited_at) }),
    ...(row.said_at === null ? {} : { saidAt: String(row.said_at) }),
    ...(row.project_id === null ? {} : { projectId: String(row.project_id) }),
    ...(row.project_name === null ? {} : { projectName: String(row.project_name) }),
  };
}

/** Newest first, because the newest thing remembered is the one most likely to be relevant. */
export function listMemoryRecords(
  db: Database,
  query: { principalId: string; kind?: string; scope?: string },
): MemoryRecordInput[] {
  const clauses = ["principal_id = ?"];
  const values: unknown[] = [query.principalId];
  if (query.kind !== undefined) {
    clauses.push("kind = ?");
    values.push(query.kind);
  }
  if (query.scope !== undefined) {
    clauses.push("scope = ?");
    values.push(query.scope);
  }
  const rows = allRows<MemoryRow>(
    db,
    `SELECT * FROM memory_records WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, memory_id DESC`,
    ...values,
  );
  return rows.map(toMemoryRecord);
}

export function getMemoryRecord(db: Database, memoryId: string): MemoryRecordInput | undefined {
  const row = oneRow<MemoryRow>(db, "SELECT * FROM memory_records WHERE memory_id = ?", memoryId);
  return row === undefined ? undefined : toMemoryRecord(row);
}

/**
 * Change a note in place, and keep how it read as its earlier version. The owner is part of the condition, as it is for
 * a removal. The caller owns the transaction: the note and its history are one change.
 */
export function updateMemoryRecord(
  db: Database,
  principalId: string,
  memoryId: string,
  next: MemoryRecordInput,
  change: { cause: MemoryRevisionCause; at: string },
): boolean {
  if (!inTransaction(db)) throw new Error("a note is changed together with its history");
  const previous = getMemoryRecord(db, memoryId);
  if (previous === undefined || !deleteMemoryRecord(db, principalId, memoryId)) return false;
  // A note from before versions were kept has none yet: how it read until now is its first.
  appendNoteRevision(db, { ...previous, principalId }, { cause: "kept", at: previous.at });
  insertMemoryRecord(db, { ...next, principalId, memoryId }, change);
  return true;
}

/**
 * Remove one record, and say whether anything was removed.
 *
 * The principal is part of the condition rather than checked afterwards: a delete that first reads the row and
 * then decides cannot be the thing that enforces ownership.
 */
export function deleteMemoryRecord(db: Database, principalId: string, memoryId: string): boolean {
  const result = db
    .prepare("DELETE FROM memory_records WHERE memory_id = ? AND principal_id = ?")
    .run(memoryId, principalId);
  return Number(result.changes) > 0;
}

/**
 * What goes into the brief for one turn.
 *
 * What the person asked for or wrote comes before what a background check kept: the brief is capped, and a busy week of
 * kept sentences must not push out something they said to remember.
 *
 * Node-scoped records and the ones learned in this conversation, never another conversation's: a decision taken
 * somewhere else is not context for what is being decided here.
 */
export function memoryRecordsForBrief(
  db: Database,
  principalId: string,
  conversationId: string,
  limit: number,
): MemoryRecordInput[] {
  const rows = allRows<MemoryRow>(
    db,
    `SELECT * FROM memory_records
      WHERE principal_id = ? AND (scope = 'node' OR conversation_id = ?)
      ORDER BY (origin = 'learned' AND edited_at IS NULL) ASC, created_at DESC, memory_id DESC
      LIMIT ?`,
    principalId,
    conversationId,
    limit,
  );
  return rows.map(toMemoryRecord);
}

/**
 * How many records would go into a brief, counted rather than guessed.
 *
 * The brief is capped, and the cap has to say how much was left out. Fetching one row past the cap would let it
 * say "at least one more", which is weaker than the truth and would drift as memory grows.
 */
export function countMemoryRecordsForBrief(db: Database, principalId: string, conversationId: string): number {
  const row = oneRow<{ total: number }>(
    db,
    `SELECT COUNT(*) AS total FROM memory_records
      WHERE principal_id = ? AND (scope = 'node' OR conversation_id = ?)`,
    principalId,
    conversationId,
  );
  return Number(row?.total ?? 0);
}
