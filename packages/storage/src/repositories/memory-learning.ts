import type { MessageRecord } from "@clarkcant/contracts";

import { type Database, allRows, inTransaction, oneRow, parseJson } from "../db.ts";
import { type MemoryRecordInput, type MemoryRow, insertMemoryRecord, toMemoryRecord } from "./memory.ts";
import { deleteMemoryRevisions } from "./memory-revisions.ts";

/* ------------------------------------------------------------------ *
 * Keeping what the owner says
 *
 * Earlier versions of the notes, the background checks that made them,
 * and the digests of what the owner removed. A check writes its result
 * in one transaction: a process that ends halfway leaves the notes, the
 * version and the reading position exactly as they were.
 * ------------------------------------------------------------------ */

/** Where the notes stand, and how far the owner's own messages have been read. */
export interface MemoryState {
  /** Moves with every write to the notes, counted by the table itself. */
  changeCount: number;
  version: number;
  readAt: string;
  readId: string;
}

export function memoryState(db: Database, principalId: string): MemoryState {
  const row = oneRow<{ change_count: number; version: number; read_at: string; read_id: string }>(
    db,
    "SELECT change_count, version, read_at, read_id FROM memory_state WHERE principal_id = ?",
    principalId,
  );
  return row === undefined
    ? { changeCount: 0, version: 0, readAt: "", readId: "" }
    : { changeCount: Number(row.change_count), version: Number(row.version), readAt: row.read_at, readId: row.read_id };
}

/** Say that something a running check relies on has moved, when the notes themselves did not. */
export function touchMemoryState(db: Database, principalId: string): void {
  db.prepare(`INSERT INTO memory_state(principal_id, change_count) VALUES (?, 1)
    ON CONFLICT(principal_id) DO UPDATE SET change_count = change_count + 1`).run(principalId);
}

/** Messages up to this one are never read again. It only moves forward. */
export function setMemoryReadPosition(db: Database, principalId: string, at: string, messageId: string): void {
  db.prepare(`INSERT INTO memory_state(principal_id, read_at, read_id) VALUES (?, ?, ?)
    ON CONFLICT(principal_id) DO UPDATE SET read_at = excluded.read_at, read_id = excluded.read_id
      WHERE (excluded.read_at, excluded.read_id) > (memory_state.read_at, memory_state.read_id)`).run(principalId, at, messageId);
}

/** Whether something was said while keeping what the owner says was paused. The spans are read once, for many questions. */
export function saidWhilePaused(db: Database, principalId: string): (at: string) => boolean {
  const pauses = allRows<{ from_at: string; to_at: string | null }>(db, "SELECT from_at, to_at FROM memory_pauses WHERE principal_id = ?", principalId);
  return (at) => pauses.some((pause) => pause.from_at <= at && (pause.to_at === null || at < pause.to_at));
}

/** The people's messages after a position, oldest first. The caller decides which of them are the owner's own words. */
export function userMessagesAfter(db: Database, position: { at: string; messageId: string }, limit: number): MessageRecord[] {
  return allRows<{ document: string }>(
    db,
    `SELECT document FROM messages
      WHERE role = 'user' AND (created_at, message_id) > (?, ?)
      ORDER BY created_at ASC, message_id ASC LIMIT ?`,
    position.at,
    position.messageId,
    limit,
  ).map((row) => parseJson<MessageRecord>(row.document, "messages.document"));
}

/** The newest of the people's messages, in every conversation, whether or not they were read. */
export function latestUserMessages(db: Database, limit: number): MessageRecord[] {
  return allRows<{ document: string }>(
    db, "SELECT document FROM messages WHERE role = 'user' ORDER BY created_at DESC, message_id DESC LIMIT ?", limit,
  ).map((row) => parseJson<MessageRecord>(row.document, "messages.document"));
}

/** What people said next in the same conversation, nearest first. */
export function userMessagesFollowing(db: Database, message: Pick<MessageRecord, "conversationId" | "messageId">, limit: number): MessageRecord[] {
  return allRows<{ document: string }>(
    db,
    `SELECT document FROM messages WHERE conversation_id = $conversation AND role = 'user'
        AND sequence > (SELECT sequence FROM messages WHERE conversation_id = $conversation AND message_id = $message)
      ORDER BY sequence ASC LIMIT $limit`,
    { $conversation: message.conversationId, $message: message.messageId, $limit: limit },
  ).map((row) => parseJson<MessageRecord>(row.document, "messages.document"));
}

/* ---- Versions ---------------------------------------------------- */

export interface MemoryVersionRow {
  version: number;
  at: string;
  cause: string;
  notes: number;
}

/** Write the notes as they are now under the next version number, and drop the oldest past `keep`. */
export function saveMemoryVersion(db: Database, principalId: string, input: { cause: string; at: string; keep: number }): number {
  if (!inTransaction(db)) throw new Error("a memory version is written with the change it records");
  const version = memoryState(db, principalId).version + 1;
  db.prepare(`INSERT INTO memory_state(principal_id, version) VALUES (?, ?)
    ON CONFLICT(principal_id) DO UPDATE SET version = excluded.version`).run(principalId, version);
  db.prepare("INSERT INTO memory_versions(principal_id, version, cause, created_at) VALUES (?, ?, ?, ?)")
    .run(principalId, version, input.cause, input.at);
  db.prepare(`INSERT INTO memory_version_notes
      (principal_id, version, memory_id, conversation_id, source_message_id, kind, scope, text, created_at,
       origin, edited_at, said_at, project_id, project_name)
    SELECT principal_id, ?, memory_id, conversation_id, source_message_id, kind, scope, text, created_at,
       origin, edited_at, said_at, project_id, project_name
      FROM memory_records WHERE principal_id = ?`).run(version, principalId);
  db.prepare("DELETE FROM memory_versions WHERE principal_id = ? AND version <= ?").run(principalId, version - input.keep);
  // What a note used to say is kept for as long as something can still lead back to it.
  db.prepare(`DELETE FROM memory_revisions WHERE principal_id = $principal
      AND item_id NOT IN (SELECT memory_id FROM memory_records WHERE principal_id = $principal)
      AND item_id NOT IN (SELECT memory_id FROM memory_version_notes WHERE principal_id = $principal)
      AND item_id NOT IN (SELECT name_id FROM learned_names WHERE principal_id = $principal)`).run({ $principal: principalId });
  return version;
}

export function listMemoryVersions(db: Database, principalId: string): MemoryVersionRow[] {
  return allRows<{ version: number; created_at: string; cause: string; notes: number }>(
    db,
    `SELECT v.version, v.created_at, v.cause,
        (SELECT COUNT(*) FROM memory_version_notes n WHERE n.principal_id = v.principal_id AND n.version = v.version) AS notes
       FROM memory_versions v WHERE v.principal_id = ? ORDER BY v.version DESC`,
    principalId,
  ).map((row) => ({ version: Number(row.version), at: row.created_at, cause: row.cause, notes: Number(row.notes) }));
}

/** The notes one version holds, or nothing when there is no such version. */
export function memoryVersionNotes(db: Database, principalId: string, version: number): MemoryRecordInput[] | undefined {
  if (oneRow(db, "SELECT 1 FROM memory_versions WHERE principal_id = ? AND version = ?", principalId, version) === undefined) return undefined;
  return allRows<MemoryRow>(
    db,
    "SELECT * FROM memory_version_notes WHERE principal_id = ? AND version = ? ORDER BY created_at DESC, memory_id DESC",
    principalId,
    version,
  ).map(toMemoryRecord);
}

/** A removed note leaves every earlier version too, and everything it ever said: gone, not one step back. */
export function removeFromMemoryVersions(db: Database, principalId: string, memoryId: string): void {
  db.prepare("DELETE FROM memory_version_notes WHERE principal_id = ? AND memory_id = ?").run(principalId, memoryId);
  deleteMemoryRevisions(db, principalId, memoryId);
}

/** Notes an earlier version holds that are not among the notes now. */
export function onlyInMemoryVersions(db: Database, principalId: string): { memoryId: string; text: string }[] {
  return allRows<{ memory_id: string; text: string }>(
    db,
    `SELECT DISTINCT memory_id, text FROM memory_version_notes WHERE principal_id = ?
        AND memory_id NOT IN (SELECT memory_id FROM memory_records)`,
    principalId,
  ).map((row) => ({ memoryId: row.memory_id, text: row.text }));
}

/** Every distinct note any version still holds, for finding what else a forgotten project appears in. */
export function versionedMemoryNotes(db: Database, principalId: string): MemoryRecordInput[] {
  return allRows<MemoryRow>(
    db,
    "SELECT * FROM memory_version_notes WHERE principal_id = ? ORDER BY version DESC",
    principalId,
  ).map(toMemoryRecord);
}

/** Make the notes exactly this set. The caller owns the transaction and has already decided what may be in it. */
export function replaceMemoryRecords(db: Database, principalId: string, notes: readonly MemoryRecordInput[], at: string): void {
  if (!inTransaction(db)) throw new Error("the notes are replaced all at once or not at all");
  db.prepare("DELETE FROM memory_records WHERE principal_id = ?").run(principalId);
  for (const note of notes) insertMemoryRecord(db, { ...note, principalId }, { cause: "restored", at });
}

/* ---- Checks ------------------------------------------------------ */

/** Checks remembered, with what each one cost. */
const PASSES_KEPT = 500;

export interface MemoryPassRow {
  passId: string;
  state: string;
  startedAt: string;
  endedAt?: string;
  sentences: number;
  kept: number;
  replaced: number;
  version?: number;
  model?: string;
  tokens: number;
  costUsd?: number;
  leftOut: { reason: string; text?: string }[];
}

/** Open one check. `false` when one is already running: the partial unique index decides, not the caller. */
export function startMemoryPass(db: Database, input: { passId: string; principalId: string; at: string; sentences: number }): boolean {
  return Number(db.prepare(`INSERT INTO memory_passes(pass_id, principal_id, state, started_at, sentences)
    VALUES (?, ?, 'running', ?, ?) ON CONFLICT DO NOTHING`).run(input.passId, input.principalId, input.at, input.sentences).changes) === 1;
}

/** What the model's reading cost, written the moment it is known, so a check that is then dropped still counts it. */
export function recordMemoryPassCost(db: Database, passId: string, cost: { model: string; tokens: number; costUsd?: number }): void {
  db.prepare("UPDATE memory_passes SET model = ?, tokens = ?, cost_usd = ? WHERE pass_id = ?")
    .run(cost.model, cost.tokens, cost.costUsd ?? null, passId);
}

export function endMemoryPass(
  db: Database,
  input: {
    passId: string;
    principalId: string;
    state: string;
    at: string;
    kept?: number;
    replaced?: number;
    version?: number;
    leftOut?: readonly { reason: string; text?: string; conversationId?: string }[];
  },
): void {
  const leftOut = input.leftOut ?? [];
  db.prepare(`UPDATE memory_passes SET state = ?, ended_at = ?, kept = ?, replaced = ?, left_out = ?, version = ?
    WHERE pass_id = ? AND state = 'running'`)
    .run(input.state, input.at, input.kept ?? 0, input.replaced ?? 0, leftOut.length, input.version ?? null, input.passId);
  const insert = db.prepare("INSERT OR REPLACE INTO memory_left_out(pass_id, position, principal_id, reason, text, conversation_id) VALUES (?, ?, ?, ?, ?, ?)");
  leftOut.forEach((entry, position) => insert.run(input.passId, position, input.principalId, entry.reason, entry.text ?? null, entry.conversationId ?? null));
  // Only the latest check is ever shown, and only today's cost is ever counted. The rest is somebody's words kept for nothing.
  db.prepare(`DELETE FROM memory_left_out WHERE principal_id = ? AND pass_id <> ?`).run(input.principalId, input.passId);
  db.prepare(`DELETE FROM memory_passes WHERE principal_id = ? AND rowid NOT IN
    (SELECT rowid FROM memory_passes WHERE principal_id = ? ORDER BY rowid DESC LIMIT ?)`).run(input.principalId, input.principalId, PASSES_KEPT);
}

/** Checks the previous process left open: they switched nothing, because the switch and the end are one transaction. */
export function closeInterruptedMemoryPasses(db: Database, principalId: string, at: string): number {
  return Number(db.prepare("UPDATE memory_passes SET state = 'stopped', ended_at = ? WHERE principal_id = ? AND state = 'running'")
    .run(at, principalId).changes);
}

/** The check that began last, by the order they were written: a clock set back does not make an older one the latest. */
export function latestMemoryPass(db: Database, principalId: string): MemoryPassRow | undefined {
  const row = oneRow<{
    pass_id: string; state: string; started_at: string; ended_at: string | null; sentences: number; kept: number; replaced: number;
    version: number | null; model: string | null; tokens: number; cost_usd: number | null;
  }>(db, "SELECT * FROM memory_passes WHERE principal_id = ? ORDER BY rowid DESC LIMIT 1", principalId);
  if (row === undefined) return undefined;
  const leftOut = allRows<{ reason: string; text: string | null }>(
    db, "SELECT reason, text FROM memory_left_out WHERE pass_id = ? ORDER BY position", row.pass_id,
  );
  return {
    passId: row.pass_id,
    state: row.state,
    startedAt: row.started_at,
    ...(row.ended_at === null ? {} : { endedAt: row.ended_at }),
    sentences: Number(row.sentences),
    kept: Number(row.kept),
    replaced: Number(row.replaced),
    ...(row.version === null ? {} : { version: Number(row.version) }),
    ...(row.model === null ? {} : { model: row.model }),
    tokens: Number(row.tokens),
    ...(row.cost_usd === null ? {} : { costUsd: Number(row.cost_usd) }),
    leftOut: leftOut.map((entry) => ({ reason: entry.reason, ...(entry.text === null ? {} : { text: entry.text }) })),
  };
}

/** How the latest checks ended, newest first. */
export function recentMemoryPassStates(db: Database, principalId: string, limit: number): string[] {
  return allRows<{ state: string }>(
    db, "SELECT state FROM memory_passes WHERE principal_id = ? ORDER BY rowid DESC LIMIT ?", principalId, limit,
  ).map((row) => row.state);
}

/** What the checks since an instant have cost, whatever became of them. */
export function memorySpentSince(db: Database, principalId: string, since: string): { tokens: number; costUsd: number } {
  const row = oneRow<{ tokens: number; cost: number }>(
    db,
    "SELECT COALESCE(SUM(tokens), 0) AS tokens, COALESCE(SUM(cost_usd), 0) AS cost FROM memory_passes WHERE principal_id = ? AND started_at >= ?",
    principalId,
    since,
  );
  return { tokens: Number(row?.tokens ?? 0), costUsd: Number(row?.cost ?? 0) };
}

/** Words an earlier check showed as left out go when the owner removes the same thing. */
export function forgetLeftOutText(db: Database, principalId: string, matches: (text: string) => boolean): void {
  const rows = allRows<{ pass_id: string; position: number; text: string }>(
    db, "SELECT pass_id, position, text FROM memory_left_out WHERE principal_id = ? AND text IS NOT NULL", principalId,
  );
  const clear = db.prepare("UPDATE memory_left_out SET text = NULL WHERE pass_id = ? AND position = ?");
  for (const row of rows) if (matches(row.text)) clear.run(row.pass_id, row.position);
}

/* ---- What the owner removed --------------------------------------- */

/** Remember that these were removed. `item` is the one digest that stands for the thing itself when it is counted. */
export function markForgotten(db: Database, principalId: string, digests: Iterable<string>, at: string, item?: string): void {
  const insert = db.prepare(`INSERT INTO memory_forgotten(principal_id, digest, forgotten_at, counted) VALUES (?, ?, ?, ?)
    ON CONFLICT(principal_id, digest) DO UPDATE SET forgotten_at = excluded.forgotten_at, counted = MAX(counted, excluded.counted)`);
  for (const digest of new Set([...digests, ...(item === undefined ? [] : [item])])) insert.run(principalId, digest, at, digest === item ? 1 : 0);
}

/** How many things the owner took away and has not brought back, and when they last did. Never which. */
export function forgottenCount(db: Database, principalId: string): { count: number; lastAt?: string } {
  const row = oneRow<{ count: number; last_at: string | null }>(
    db, "SELECT COUNT(*) AS count, MAX(forgotten_at) AS last_at FROM memory_forgotten WHERE principal_id = ? AND counted = 1", principalId,
  );
  return { count: Number(row?.count ?? 0), ...(row?.last_at ? { lastAt: row.last_at } : {}) };
}

/** When this was removed, or nothing when it never was. */
export function forgottenAt(db: Database, principalId: string, digest: string): string | undefined {
  return oneRow<{ forgotten_at: string }>(
    db, "SELECT forgotten_at FROM memory_forgotten WHERE principal_id = ? AND digest = ?", principalId, digest,
  )?.forgotten_at;
}

/** Only the owner's own later direction takes a removal back. */
/** Whether a note was removed at or after this instant. */
export function forgottenSince(db: Database, principalId: string, at: string): boolean {
  return oneRow(
    db, "SELECT 1 AS found FROM memory_forgotten WHERE principal_id = ? AND counted = 1 AND forgotten_at >= ? LIMIT 1", principalId, at,
  ) !== undefined;
}

export function clearForgotten(db: Database, principalId: string, digest: string): void {
  db.prepare("DELETE FROM memory_forgotten WHERE principal_id = ? AND digest = ?").run(principalId, digest);
}
