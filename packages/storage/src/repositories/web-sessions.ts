import type { Instant, WebSessionEnd } from "@clarkcant/contracts";

import { type Database, allRows, oneRow } from "../db.ts";

/**
 * Browsers signed in to this node, and the single-use codes that let one in.
 *
 * Every secret arrives here already hashed: this module has no parameter that could take a code or a cookie value, so
 * it cannot store one by mistake.
 */

export interface StoredWebSession {
  sessionId: string;
  principalId: string;
  workspaceId: string;
  label: string;
  createdAt: Instant;
  lastSeenAt: Instant;
  expiresAt: Instant;
  endedAt: Instant | undefined;
  endedReason: WebSessionEnd | undefined;
}

interface SessionRow {
  session_id: string;
  principal_id: string;
  workspace_id: string;
  label: string;
  created_at: Instant;
  last_seen_at: Instant;
  expires_at: Instant;
  ended_at: Instant | null;
  ended_reason: WebSessionEnd | null;
}

const read = (row: SessionRow): StoredWebSession => ({
  sessionId: row.session_id,
  principalId: row.principal_id,
  workspaceId: row.workspace_id,
  label: row.label,
  createdAt: row.created_at,
  lastSeenAt: row.last_seen_at,
  expiresAt: row.expires_at,
  endedAt: row.ended_at ?? undefined,
  endedReason: row.ended_reason ?? undefined,
});

const COLUMNS = "session_id, principal_id, workspace_id, label, created_at, last_seen_at, expires_at, ended_at, ended_reason";

export function insertSignInCode(
  db: Database,
  input: { codeHash: string; principalId: string; workspaceId: string; label?: string; at: Instant; expiresAt: Instant },
): void {
  // A code nobody used is dropped a day after it stopped working; until then a late attempt can be told why.
  db.prepare("DELETE FROM web_sign_in_codes WHERE expires_at < ?").run(new Date(Date.parse(input.at) - 86_400_000).toISOString());
  db.prepare(
    `INSERT INTO web_sign_in_codes (code_hash, principal_id, workspace_id, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(input.codeHash, input.principalId, input.workspaceId, input.label ?? null, input.at, input.expiresAt);
}

export type SignInCodeUse =
  | { ok: true; principalId: string; workspaceId: string; label: string | undefined }
  | { ok: false; reason: "unknown" | "used" | "expired" };

/**
 * Spend a code. The update names the unused, unexpired row, so of two browsers trading one code only the first
 * changes a row, whatever order their requests are handled in.
 */
export function spendSignInCode(db: Database, codeHash: string, at: Instant): SignInCodeUse {
  const spent = db
    .prepare("UPDATE web_sign_in_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?")
    .run(at, codeHash, at);
  const row = oneRow<{ principal_id: string; workspace_id: string; label: string | null; used_at: string | null }>(
    db,
    "SELECT principal_id, workspace_id, label, used_at FROM web_sign_in_codes WHERE code_hash = ?",
    codeHash,
  );
  if (row === undefined) return { ok: false, reason: "unknown" };
  if (Number(spent.changes) === 0) return { ok: false, reason: row.used_at === null ? "expired" : "used" };
  return { ok: true, principalId: row.principal_id, workspaceId: row.workspace_id, label: row.label ?? undefined };
}

/** What became of a code, for whoever made it. Asking spends nothing. */
export function signInCodeState(db: Database, codeHash: string, at: Instant): "waiting" | "used" | "expired" | undefined {
  const row = oneRow<{ expires_at: string; used_at: string | null }>(db, "SELECT expires_at, used_at FROM web_sign_in_codes WHERE code_hash = ?", codeHash);
  if (row === undefined) return undefined;
  if (row.used_at !== null) return "used";
  return at >= row.expires_at ? "expired" : "waiting";
}

/** Take back a code nobody used. One that was used stays, so the answer to a second attempt stays true. */
export function withdrawSignInCode(db: Database, codeHash: string): boolean {
  return Number(db.prepare("DELETE FROM web_sign_in_codes WHERE code_hash = ? AND used_at IS NULL").run(codeHash).changes) > 0;
}

export function insertWebSession(
  db: Database,
  input: {
    sessionId: string;
    secretHash: string;
    principalId: string;
    workspaceId: string;
    label: string;
    at: Instant;
    expiresAt: Instant;
  },
): void {
  // An ended session is remembered long enough to explain itself to a browser that returns, then forgotten.
  db.prepare("DELETE FROM web_sessions WHERE ended_at IS NOT NULL AND ended_at < ?").run(
    new Date(Date.parse(input.at) - 30 * 86_400_000).toISOString(),
  );
  db.prepare(
    `INSERT INTO web_sessions (session_id, secret_hash, principal_id, workspace_id, label, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(input.sessionId, input.secretHash, input.principalId, input.workspaceId, input.label, input.at, input.at, input.expiresAt);
}

export function webSessionBySecretHash(db: Database, secretHash: string): StoredWebSession | undefined {
  const row = oneRow<SessionRow>(db, `SELECT ${COLUMNS} FROM web_sessions WHERE secret_hash = ?`, secretHash);
  return row === undefined ? undefined : read(row);
}

export function webSessionById(db: Database, sessionId: string): StoredWebSession | undefined {
  const row = oneRow<SessionRow>(db, `SELECT ${COLUMNS} FROM web_sessions WHERE session_id = ?`, sessionId);
  return row === undefined ? undefined : read(row);
}

/** Sessions nobody has ended, most recently used first. Expiry is the caller's to apply: it depends on the clock. */
export function openWebSessions(db: Database, principalId: string): StoredWebSession[] {
  return allRows<SessionRow>(
    db,
    `SELECT ${COLUMNS} FROM web_sessions WHERE principal_id = ? AND ended_at IS NULL ORDER BY last_seen_at DESC, rowid DESC`,
    principalId,
  ).map(read);
}

export function touchWebSession(db: Database, sessionId: string, at: Instant): void {
  db.prepare("UPDATE web_sessions SET last_seen_at = ? WHERE session_id = ? AND ended_at IS NULL").run(at, sessionId);
}

/** End one session, answering whether it was still open. The first reason stays. */
export function endWebSession(
  db: Database,
  input: { sessionId: string; principalId: string; reason: Exclude<WebSessionEnd, "none">; at: Instant },
): boolean {
  const result = db
    .prepare("UPDATE web_sessions SET ended_at = ?, ended_reason = ? WHERE session_id = ? AND principal_id = ? AND ended_at IS NULL")
    .run(input.at, input.reason, input.sessionId, input.principalId);
  return Number(result.changes) > 0;
}

/** The seal this database was last kept with, or `undefined` for one that never had a browser let in. */
export function webSessionSeal(db: Database, principalId: string): string | undefined {
  return oneRow<{ seal: string }>(db, "SELECT seal FROM web_session_seals WHERE principal_id = ?", principalId)?.seal;
}

export function keepWebSessionSeal(db: Database, principalId: string, seal: string): void {
  db.prepare(
    "INSERT INTO web_session_seals (principal_id, seal) VALUES (?, ?) ON CONFLICT (principal_id) DO UPDATE SET seal = excluded.seal",
  ).run(principalId, seal);
}
