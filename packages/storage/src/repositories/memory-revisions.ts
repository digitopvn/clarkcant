import { type Database, allRows, oneRow, parseJson, toJson } from "../db.ts";

/* ------------------------------------------------------------------ *
 * What one note or one corrected name has been
 *
 * Each change adds a row; none is ever rewritten, which the table itself
 * refuses. Going back adds a row as well, so nothing the owner did is
 * lost by undoing it. Only removing the thing takes its rows, all at once.
 * ------------------------------------------------------------------ */

/** How many wordings of one thing stay available. */
export const MEMORY_REVISIONS_KEPT = 20;

export type MemoryRevisionCause = "kept" | "changed" | "replaced" | "restored";

export interface MemoryRevisionRow<T> {
  revision: number;
  cause: MemoryRevisionCause;
  at: string;
  scope: string;
  text: string;
  /** The whole record as it was, for putting it back. */
  was: T;
}

export interface MemoryRevisionInput<T> {
  principalId: string;
  itemId: string;
  cause: MemoryRevisionCause;
  at: string;
  conversationId: string;
  scope: string;
  text: string;
  was: T;
}

/** Add how a thing reads now. Nothing is added when it already reads that way: the same words are not a new version. */
export function appendMemoryRevision<T>(db: Database, input: MemoryRevisionInput<T>): void {
  const { principalId, itemId } = input;
  const last = oneRow<{ revision: number; text: string; scope: string }>(
    db,
    "SELECT revision, text, scope FROM memory_revisions WHERE principal_id = ? AND item_id = ? ORDER BY revision DESC LIMIT 1",
    principalId,
    itemId,
  );
  if (last !== undefined && last.text === input.text && last.scope === input.scope) return;
  const revision = Number(last?.revision ?? 0) + 1;
  db.prepare(`INSERT INTO memory_revisions(principal_id, item_id, revision, cause, recorded_at, conversation_id, scope, text, document)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(principalId, itemId, revision, last === undefined ? "kept" : input.cause, input.at, input.conversationId, input.scope, input.text, toJson(input.was));
  db.prepare("DELETE FROM memory_revisions WHERE principal_id = ? AND item_id = ? AND revision <= ?")
    .run(principalId, itemId, revision - MEMORY_REVISIONS_KEPT);
}

/** Every version of one thing that is still kept, newest first. The first is how it reads now. */
export function listMemoryRevisions<T>(db: Database, principalId: string, itemId: string): MemoryRevisionRow<T>[] {
  return allRows<{ revision: number; cause: string; recorded_at: string; scope: string; text: string; document: string }>(
    db,
    `SELECT revision, cause, recorded_at, scope, text, document FROM memory_revisions
      WHERE principal_id = ? AND item_id = ? ORDER BY revision DESC`,
    principalId,
    itemId,
  ).map((row) => ({
    revision: Number(row.revision),
    cause: row.cause as MemoryRevisionCause,
    at: row.recorded_at,
    scope: row.scope,
    text: row.text,
    was: parseJson<T>(row.document, "memory_revisions.document"),
  }));
}

/** How many earlier versions each thing has, for the ones that have any. */
export function countEarlierRevisions(db: Database, principalId: string): Map<string, number> {
  return new Map(allRows<{ item_id: string; earlier: number }>(
    db,
    "SELECT item_id, COUNT(*) - 1 AS earlier FROM memory_revisions WHERE principal_id = ? GROUP BY item_id HAVING COUNT(*) > 1",
    principalId,
  ).map((row) => [row.item_id, Number(row.earlier)]));
}

/** Take away everything a thing has been. */
export function deleteMemoryRevisions(db: Database, principalId: string, itemId: string): void {
  db.prepare("DELETE FROM memory_revisions WHERE principal_id = ? AND item_id = ?").run(principalId, itemId);
}

/** Take away the versions of anything that match, wherever they are, and say what they were. */
export function takeMemoryRevisions<T>(db: Database, principalId: string, matches: (was: T) => boolean): T[] {
  const remove = db.prepare("DELETE FROM memory_revisions WHERE rowid = ?");
  return allRows<{ rowid: number; document: string }>(
    db, "SELECT rowid, document FROM memory_revisions WHERE principal_id = ?", principalId,
  ).flatMap((row) => {
    const was = parseJson<T>(row.document, "memory_revisions.document");
    if (!matches(was)) return [];
    remove.run(Number(row.rowid));
    return [was];
  });
}
