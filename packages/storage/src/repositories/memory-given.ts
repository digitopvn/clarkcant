import { type Database, allRows, oneRow, transaction } from "../db.ts";
import { deleteEmbedding } from "./embeddings.ts";

/* ------------------------------------------------------------------ *
 * Which notes a model session was given
 * ------------------------------------------------------------------ */

/** A note as a session was given it. `text` is absent when the note was already gone by the time that was noted. */
export interface GivenNote {
  memoryId: string;
  text?: string | undefined;
}

/**
 * Note which notes a session is given. Only their ids are kept.
 *
 * A note that is gone or reads otherwise by now is outdated at once: it was removed between being read and being noted,
 * when there was no row yet for the removal to mark.
 */
export function recordMemoryGiven(db: Database, sessionId: string, notes: readonly GivenNote[]): void {
  const insert = db.prepare(
    `INSERT INTO memory_given(session_id, memory_id, outdated)
     VALUES (?, ?, NOT EXISTS (SELECT 1 FROM memory_records WHERE memory_id = ? AND text = ?))
     ON CONFLICT(session_id, memory_id) DO UPDATE SET outdated = MAX(outdated, excluded.outdated)`,
  );
  for (const note of notes) insert.run(sessionId, note.memoryId, note.memoryId, note.text ?? null);
}

/** Every session that was given one of these notes holds words the owner took away. Part of the caller's transaction. */
export function outdateMemoryGiven(db: Database, memoryIds: Iterable<string>): void {
  const update = db.prepare("UPDATE memory_given SET outdated = 1 WHERE memory_id = ?");
  for (const memoryId of memoryIds) update.run(memoryId);
}

export function holdsOutdatedMemory(db: Database, sessionId: string): boolean {
  return oneRow(db, "SELECT 1 FROM memory_given WHERE session_id = ? AND outdated = 1 LIMIT 1", sessionId) !== undefined;
}

export function sessionsWithOutdatedMemory(db: Database): string[] {
  return allRows<{ session_id: string }>(db, "SELECT DISTINCT session_id FROM memory_given WHERE outdated = 1").map((row) => row.session_id);
}

/** Drop everything the node keeps about a session whose file is gone: its row, its searchable entries and its notes. */
export function deleteSessionTraces(db: Database, sessionId: string): void {
  // An entry's reference is the session and an offset (`<session>:<offset>`), compared exactly rather than as a pattern.
  const entries = "source = 'session_entry' AND substr(ref, 1, length(?)) = ?";
  const prefix = `${sessionId}:`;
  transaction(db, () => {
    for (const { vec_rowid: rowid } of allRows<{ vec_rowid: number }>(db, `SELECT vec_rowid FROM history_embeddings_meta WHERE ${entries}`, prefix, prefix)) {
      try {
        deleteEmbedding(db, rowid);
      } catch {
        // The vector table needs an extension this node may be running without. Nothing reads a vector with no row below.
      }
    }
    db.prepare(`DELETE FROM history_embeddings_meta WHERE ${entries}`).run(prefix, prefix);
    db.prepare(`DELETE FROM history_fts WHERE ${entries}`).run(prefix, prefix);
    db.prepare("DELETE FROM session_files WHERE session_id = ?").run(sessionId);
    db.prepare("DELETE FROM memory_given WHERE session_id = ?").run(sessionId);
  });
}

/** Drop the record of sessions that left no file. Only while no session is running: a new one has its file noted first. */
export function pruneMemoryGiven(db: Database): void {
  db.prepare("DELETE FROM memory_given WHERE session_id NOT IN (SELECT session_id FROM session_files)").run();
}
