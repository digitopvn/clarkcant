import type { Instant, ResourceReference } from "@clarkcant/contracts";

import { type Database, allRows, oneRow, parseJson, toJson } from "../db.ts";

/**
 * References a person chose to keep.
 *
 * Only those. A reference nobody kept never reaches the disk. A kept one is still not permission: whoever uses it is
 * checked against the resource as it is then.
 */
export interface KeptResourceReference {
  reference: ResourceReference;
  ownerPrincipalId: string;
  /** The resource's own id on this node, which the reference itself does not say. */
  resourceId: string;
  conversationId: string | undefined;
  revokedAt: Instant | undefined;
}

interface KeptRow {
  owner_principal_id: string;
  resource_id: string;
  conversation_id: string | null;
  document: string;
  revoked_at: string | null;
}

function fromRow(row: KeptRow): KeptResourceReference {
  return {
    reference: parseJson<ResourceReference>(row.document, "kept_resource_references.document"),
    ownerPrincipalId: row.owner_principal_id,
    resourceId: row.resource_id,
    conversationId: row.conversation_id ?? undefined,
    revokedAt: row.revoked_at === null ? undefined : (row.revoked_at as Instant),
  };
}

const COLUMNS = "owner_principal_id, resource_id, conversation_id, document, revoked_at";

/** Keeping one that is already kept changes nothing, and never brings a revoked one back. */
export function keepResourceReference(db: Database, input: Omit<KeptResourceReference, "revokedAt"> & { at: Instant }): void {
  db.prepare(
    `INSERT INTO kept_resource_references (handle, owner_principal_id, resource_id, conversation_id, document, kept_at)
     VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(handle) DO NOTHING`,
  ).run(input.reference.handle, input.ownerPrincipalId, input.resourceId, input.conversationId ?? null, toJson(input.reference), input.at);
}

export function getKeptResourceReference(db: Database, handle: string): KeptResourceReference | undefined {
  const row = oneRow<KeptRow>(db, `SELECT ${COLUMNS} FROM kept_resource_references WHERE handle = ?`, handle);
  return row === undefined ? undefined : fromRow(row);
}

/** Newest first, without the revoked ones. */
export function listKeptResourceReferences(db: Database, ownerPrincipalId: string, limit = 200): KeptResourceReference[] {
  return allRows<KeptRow>(
    db,
    `SELECT ${COLUMNS} FROM kept_resource_references WHERE owner_principal_id = ? AND revoked_at IS NULL ORDER BY kept_at DESC, rowid DESC LIMIT ?`,
    ownerPrincipalId,
    limit,
  ).map(fromRow);
}

/** The row stays, so presenting the reference later says it was revoked rather than that it never was. */
export function revokeKeptResourceReference(db: Database, handle: string, at: Instant): boolean {
  return Number(
    db.prepare("UPDATE kept_resource_references SET revoked_at = ? WHERE handle = ? AND revoked_at IS NULL").run(at, handle).changes,
  ) > 0;
}
