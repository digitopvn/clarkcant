import type { Instant } from "@clarkcant/contracts";

import { type Database, allRows, inTransaction, oneRow, transaction } from "../db.ts";

/**
 * The accounts package services work on, connected by the host (`apps/runtime/src/package-connections.ts`).
 *
 * Two tables on purpose. `package_connections` is the status any surface may be shown: state, granted scopes, when it
 * was connected and why it is not usable. `package_connection_tokens` holds the access and refresh tokens, and only the
 * connection broker reads it: no route lists it, it is not the credential store a person sees in Settings, and deleting
 * a connection deletes its tokens with it.
 *
 * A package has one connection here. One that another source's package id connected over waits in
 * `package_kept_connections`, tokens and all, until that source is installed again.
 */

export type StoredConnectionState = "connected" | "partial" | "expired" | "revoked";

export interface StoredConnection {
  connectionRef: string;
  principalId: string;
  packageId: string;
  provider: string;
  /** A fingerprint of the declaration the account was connected under: where its tokens may go. */
  declarationDigest: string;
  state: StoredConnectionState;
  grantedScopes: string[];
  accessExpiresAt?: Instant;
  reason?: string;
  connectedAt: Instant;
  updatedAt: Instant;
  /** The source of the package it was connected for, as `package-ownership.ts` stores it; absent before that was kept. */
  source?: string;
}

interface ConnectionRow {
  connection_ref: string;
  principal_id: string;
  package_id: string;
  provider: string;
  declaration_digest: string;
  state: StoredConnectionState;
  granted_scopes: string;
  access_expires_at: string | null;
  reason: string | null;
  connected_at: string;
  updated_at: string;
  source: string | null;
}

function fromRow(row: ConnectionRow): StoredConnection {
  const scopes: unknown = JSON.parse(row.granted_scopes);
  return {
    connectionRef: row.connection_ref,
    principalId: row.principal_id,
    packageId: row.package_id,
    provider: row.provider,
    declarationDigest: row.declaration_digest,
    state: row.state,
    grantedScopes: Array.isArray(scopes) ? scopes.filter((scope): scope is string => typeof scope === "string") : [],
    ...(row.access_expires_at === null ? {} : { accessExpiresAt: row.access_expires_at as Instant }),
    ...(row.reason === null ? {} : { reason: row.reason }),
    connectedAt: row.connected_at as Instant,
    updatedAt: row.updated_at as Instant,
    ...(row.source === null ? {} : { source: row.source }),
  };
}

/** The connection one principal has for one package, if any. */
export function getPackageConnection(db: Database, principalId: string, packageId: string): StoredConnection | undefined {
  const row = oneRow<ConnectionRow>(
    db,
    "SELECT * FROM package_connections WHERE principal_id = ? AND package_id = ?",
    principalId,
    packageId,
  );
  return row === undefined ? undefined : fromRow(row);
}

/** Every connection a principal has, for listings. Status only. */
export function listPackageConnections(db: Database, principalId: string): StoredConnection[] {
  return allRows<ConnectionRow>(db, "SELECT * FROM package_connections WHERE principal_id = ? ORDER BY package_id", principalId).map(
    fromRow,
  );
}

/** Run `work` in the caller's transaction, or in one of its own. */
function together(db: Database, work: () => void): void {
  if (inTransaction(db)) work();
  else transaction(db, work);
}

/**
 * Record a connection that just completed, with its tokens, replacing whatever the package had: one account per
 * package, so a reconnect is a new connection and the old tokens go with the old row. A caller that must keep the one
 * replaced, because it is another source's, keeps it first (`keepPackageConnection`), in the same transaction.
 */
export function savePackageConnection(
  db: Database,
  input: Omit<StoredConnection, "updatedAt"> & { accessToken: string; refreshToken?: string },
): void {
  together(db, () => {
    db.prepare("DELETE FROM package_connections WHERE principal_id = ? AND package_id = ?").run(input.principalId, input.packageId);
    db.prepare(
      `INSERT INTO package_connections
         (connection_ref, principal_id, package_id, provider, declaration_digest, state, granted_scopes, access_expires_at, reason, connected_at, updated_at, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.connectionRef,
      input.principalId,
      input.packageId,
      input.provider,
      input.declarationDigest,
      input.state,
      JSON.stringify(input.grantedScopes),
      input.accessExpiresAt ?? null,
      input.reason ?? null,
      input.connectedAt,
      input.connectedAt,
      input.source ?? null,
    );
    writeTokens(db, input.connectionRef, input.accessToken, input.refreshToken);
  });
}

const CONNECTION_COLUMNS =
  "connection_ref, provider, declaration_digest, state, granted_scopes, access_expires_at, reason, connected_at, updated_at";

/** Set a package's connection aside, tokens included, for the source it belongs to. It stops being the connection. */
export function keepPackageConnection(
  db: Database,
  input: { principalId: string; packageId: string; source: string },
): void {
  together(db, () => {
    db.prepare(
      `INSERT OR REPLACE INTO package_kept_connections
         (principal_id, package_id, source, ${CONNECTION_COLUMNS}, access_token, refresh_token)
       SELECT principal_id, package_id, ?, ${CONNECTION_COLUMNS},
         (SELECT value FROM package_connection_tokens t WHERE t.connection_ref = c.connection_ref AND t.kind = 'access'),
         (SELECT value FROM package_connection_tokens t WHERE t.connection_ref = c.connection_ref AND t.kind = 'refresh')
       FROM package_connections c WHERE principal_id = ? AND package_id = ?`,
    ).run(input.source, input.principalId, input.packageId);
    db.prepare("DELETE FROM package_connections WHERE principal_id = ? AND package_id = ?").run(input.principalId, input.packageId);
  });
}

/** The sources a package has a connection kept for, the most recently connected first. Never the tokens. */
export function keptPackageConnectionSources(db: Database, principalId: string, packageId: string): string[] {
  return allRows<{ source: string }>(
    db,
    "SELECT source FROM package_kept_connections WHERE principal_id = ? AND package_id = ? ORDER BY connected_at DESC, rowid DESC",
    principalId,
    packageId,
  ).map((row) => row.source);
}

/** Make a kept connection the package's connection again. The caller has set aside or removed whatever was there. */
export function restoreKeptPackageConnection(
  db: Database,
  input: { principalId: string; packageId: string; source: string },
): void {
  together(db, () => {
    const key = [input.principalId, input.packageId, input.source] as const;
    db.prepare(
      `INSERT INTO package_connections (principal_id, package_id, source, ${CONNECTION_COLUMNS})
       SELECT principal_id, package_id, source, ${CONNECTION_COLUMNS} FROM package_kept_connections
       WHERE principal_id = ? AND package_id = ? AND source = ?`,
    ).run(...key);
    for (const kind of ["access", "refresh"] as const) {
      db.prepare(
        `INSERT INTO package_connection_tokens (connection_ref, kind, value)
         SELECT connection_ref, '${kind}', ${kind}_token FROM package_kept_connections
         WHERE principal_id = ? AND package_id = ? AND source = ? AND ${kind}_token IS NOT NULL`,
      ).run(...key);
    }
    deleteKeptPackageConnection(db, input);
  });
}

export function deleteKeptPackageConnection(
  db: Database,
  input: { principalId: string; packageId: string; source: string },
): void {
  db.prepare("DELETE FROM package_kept_connections WHERE principal_id = ? AND package_id = ? AND source = ?").run(
    input.principalId,
    input.packageId,
    input.source,
  );
}

function writeTokens(db: Database, connectionRef: string, accessToken: string, refreshToken: string | undefined): void {
  const put = db.prepare(
    `INSERT INTO package_connection_tokens (connection_ref, kind, value) VALUES (?, ?, ?)
     ON CONFLICT(connection_ref, kind) DO UPDATE SET value = excluded.value`,
  );
  put.run(connectionRef, "access", accessToken);
  if (refreshToken !== undefined) put.run(connectionRef, "refresh", refreshToken);
}

/**
 * Store a refreshed access token (and the rotated refresh token, when the provider rotated it).
 *
 * Only onto a connection that is still usable: a refresh that was in flight while the person revoked, reconnected or
 * uninstalled must not bring the old connection back. Answers whether the tokens were kept.
 */
export function refreshPackageConnectionTokens(
  db: Database,
  input: {
    connectionRef: string;
    accessToken: string;
    refreshToken?: string;
    accessExpiresAt?: Instant;
    grantedScopes: string[];
    state: StoredConnectionState;
    at: Instant;
  },
): boolean {
  return transaction(db, () => {
    const result = db
      .prepare(
        `UPDATE package_connections SET access_expires_at = ?, granted_scopes = ?, state = ?, reason = NULL, updated_at = ?
         WHERE connection_ref = ? AND state IN ('connected', 'partial')`,
      )
      .run(input.accessExpiresAt ?? null, JSON.stringify(input.grantedScopes), input.state, input.at, input.connectionRef);
    if (Number(result.changes) !== 1) return false;
    writeTokens(db, input.connectionRef, input.accessToken, input.refreshToken);
    return true;
  });
}

/**
 * Mark a connection expired or revoked. Its tokens are deleted in the same step, so nothing can be sent with them
 * after the state says they are gone.
 */
export function endPackageConnection(
  db: Database,
  input: { connectionRef: string; state: "expired" | "revoked"; reason: string; at: Instant },
): void {
  transaction(db, () => {
    db.prepare("UPDATE package_connections SET state = ?, reason = ?, updated_at = ? WHERE connection_ref = ?").run(
      input.state,
      input.reason,
      input.at,
      input.connectionRef,
    );
    db.prepare("DELETE FROM package_connection_tokens WHERE connection_ref = ?").run(input.connectionRef);
  });
}

/** Record which source a connection belongs to (`@clarkcant/core`'s `package-ownership.ts`). */
export function setPackageConnectionSource(db: Database, connectionRef: string, source: string): void {
  db.prepare("UPDATE package_connections SET source = ? WHERE connection_ref = ?").run(source, connectionRef);
}

/** Every connection of a package, whoever's. Status only. */
export function packageConnectionsOf(db: Database, packageId: string): StoredConnection[] {
  return allRows<ConnectionRow>(db, "SELECT * FROM package_connections WHERE package_id = ?", packageId).map(fromRow);
}

/** Forget a connection and its tokens: a disconnect, or the package being uninstalled. */
export function deletePackageConnection(db: Database, principalId: string, packageId: string): boolean {
  const result = db.prepare("DELETE FROM package_connections WHERE principal_id = ? AND package_id = ?").run(principalId, packageId);
  return Number(result.changes) > 0;
}

/** A connection's tokens. Read only by the node's connection broker. */
export function packageConnectionTokens(
  db: Database,
  connectionRef: string,
): { accessToken?: string; refreshToken?: string } {
  const rows = allRows<{ kind: "access" | "refresh"; value: string }>(
    db,
    "SELECT kind, value FROM package_connection_tokens WHERE connection_ref = ?",
    connectionRef,
  );
  const access = rows.find((row) => row.kind === "access")?.value;
  const refresh = rows.find((row) => row.kind === "refresh")?.value;
  return { ...(access === undefined ? {} : { accessToken: access }), ...(refresh === undefined ? {} : { refreshToken: refresh }) };
}
