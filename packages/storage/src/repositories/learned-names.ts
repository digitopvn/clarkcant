import { type Database, allRows, oneRow } from "../db.ts";
import { type MemoryRevisionCause, appendMemoryRevision, deleteMemoryRevisions } from "./memory-revisions.ts";

/* ------------------------------------------------------------------ *
 * Names the owner corrected
 *
 * A heard spelling and the one project it means. The spelling of a turn
 * whose project was not found is kept apart and only for a short while,
 * so a correction can be bound to what was really heard rather than to
 * the text a normalizer or a model had already changed.
 * ------------------------------------------------------------------ */

export interface HeardName {
  messageId: string;
  principalId: string;
  conversationId: string;
  heard: string;
  revision: number;
  at: string;
  expiresAt: string;
}

export function insertHeardName(db: Database, row: HeardName): void {
  db.prepare(`INSERT OR REPLACE INTO heard_names(message_id, principal_id, conversation_id, heard, revision, heard_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(row.messageId, row.principalId, row.conversationId, row.heard, row.revision, row.at, row.expiresAt);
}

/** The newest spelling a conversation still holds. An expired one is not there, whether or not it was swept yet. */
export function latestHeardName(db: Database, principalId: string, conversationId: string, now: string): HeardName | undefined {
  const row = oneRow<{ message_id: string; heard: string; revision: number; heard_at: string; expires_at: string }>(
    db,
    `SELECT message_id, heard, revision, heard_at, expires_at FROM heard_names
      WHERE conversation_id = ? AND principal_id = ? AND expires_at > ? ORDER BY heard_at DESC, rowid DESC LIMIT 1`,
    conversationId,
    principalId,
    now,
  );
  return row && {
    messageId: row.message_id, principalId, conversationId, heard: row.heard,
    revision: Number(row.revision), at: row.heard_at, expiresAt: row.expires_at,
  };
}

export function deleteHeardNames(db: Database, conversationId: string): void {
  db.prepare("DELETE FROM heard_names WHERE conversation_id = ?").run(conversationId);
}

export interface LearnedNameRow {
  nameId: string;
  principalId: string;
  heard: string;
  heardKey: string;
  projectId: string;
  projectName: string;
  repositoryId: string;
  scope: string;
  conversationId: string;
  state: string;
  origin: string;
  sourceMessageId?: string;
  sourceRevision?: number;
  at: string;
  editedAt?: string;
  expiresAt?: string;
}

interface Row {
  name_id: string; principal_id: string; heard: string; heard_key: string; project_id: string; project_name: string;
  repository_id: string; scope: string; conversation_id: string; state: string; origin: string; source_message_id: string | null;
  source_revision: number | null; created_at: string; edited_at: string | null; expires_at: string | null;
}

function toLearnedName(row: Row): LearnedNameRow {
  return {
    nameId: row.name_id,
    principalId: row.principal_id,
    heard: row.heard,
    heardKey: row.heard_key,
    projectId: row.project_id,
    projectName: row.project_name,
    repositoryId: row.repository_id,
    scope: row.scope,
    conversationId: row.conversation_id,
    state: row.state,
    origin: row.origin,
    ...(row.source_message_id === null ? {} : { sourceMessageId: row.source_message_id }),
    ...(row.source_revision === null ? {} : { sourceRevision: Number(row.source_revision) }),
    at: row.created_at,
    ...(row.edited_at === null ? {} : { editedAt: row.edited_at }),
    ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
  };
}

/** Write one name. How a kept one reads is its latest version; an offer nobody answered was never one. */
export function insertLearnedName(
  db: Database, name: LearnedNameRow, change: { cause: MemoryRevisionCause; at: string } = { cause: "changed", at: name.at },
): void {
  db.prepare(`INSERT INTO learned_names
      (name_id, principal_id, heard, heard_key, project_id, project_name, repository_id, scope, conversation_id, state, origin,
       source_message_id, source_revision, created_at, edited_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    name.nameId, name.principalId, name.heard, name.heardKey, name.projectId, name.projectName, name.repositoryId, name.scope,
    name.conversationId, name.state, name.origin, name.sourceMessageId ?? null, name.sourceRevision ?? null, name.at,
    name.editedAt ?? null, name.expiresAt ?? null,
  );
  if (name.state === "kept") appendMemoryRevision(db, {
    principalId: name.principalId, itemId: name.nameId, cause: change.cause, at: change.at, conversationId: name.conversationId,
    scope: name.scope, text: name.heard, was: name,
  });
}

export function getLearnedName(db: Database, principalId: string, nameId: string, now: string): LearnedNameRow | undefined {
  const row = oneRow<Row>(
    db, "SELECT * FROM learned_names WHERE name_id = ? AND principal_id = ? AND (expires_at IS NULL OR expires_at > ?)", nameId, principalId, now,
  );
  return row && toLearnedName(row);
}

export function listLearnedNames(db: Database, principalId: string, now: string): LearnedNameRow[] {
  return allRows<Row>(
    db,
    `SELECT * FROM learned_names WHERE principal_id = ? AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY created_at DESC, name_id DESC LIMIT 500`,
    principalId,
    now,
  ).map(toLearnedName);
}

/**
 * The spellings that count in one conversation only. This is asked for every sentence that is said or typed, so it is
 * read by the conversation: names kept for the whole device and those of other conversations are never looked at. The
 * plus keeps the principal, whom every name has, from being taken as the way in.
 */
export function learnedNamesOf(db: Database, principalId: string, conversationId: string, now: string): LearnedNameRow[] {
  return allRows<Row>(
    db,
    `SELECT * FROM learned_names
      WHERE conversation_id = ? AND +principal_id = ? AND scope = 'conversation' AND (expires_at IS NULL OR expires_at > ?)`,
    conversationId,
    principalId,
    now,
  ).map(toLearnedName);
}

/** Remove one name and everything it has been. `keepHistory` is for the caller that writes it again at once. */
export function deleteLearnedName(db: Database, principalId: string, nameId: string, keepHistory = false): boolean {
  if (!keepHistory) deleteMemoryRevisions(db, principalId, nameId);
  return Number(db.prepare("DELETE FROM learned_names WHERE name_id = ? AND principal_id = ?").run(nameId, principalId).changes) > 0;
}

/** Heard spellings past their time, and offers nobody answered. */
export function sweepExpiredNames(db: Database, now: string): number {
  return Number(db.prepare("DELETE FROM heard_names WHERE expires_at <= ?").run(now).changes) +
    Number(db.prepare("DELETE FROM learned_names WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now).changes);
}
