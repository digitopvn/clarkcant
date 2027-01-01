import type { Instant } from "@clarkcant/contracts";

import { type Database, allRows } from "../db.ts";

/**
 * The yeses a person gave that outlast one question (`reach-expansion.ts`): for a task, or standing.
 *
 * The document is the runtime's own record of what was shown; this table only keeps it, lists it and marks it taken
 * back. A revoked row stays, so what was once allowed can still be read.
 */
export interface StoredReachConsent {
  consentId: string;
  summary: string;
  document: string;
  grantedAt: Instant;
}

export function insertReachConsent(db: Database, input: StoredReachConsent & { nodeId: string }): void {
  db.prepare("INSERT INTO reach_consents (consent_id, node_id, summary, document, granted_at) VALUES (?, ?, ?, ?, ?)").run(
    input.consentId,
    input.nodeId,
    input.summary,
    input.document,
    input.grantedAt,
  );
}

/** Every consent not taken back, newest first. */
export function listReachConsents(db: Database, nodeId: string): StoredReachConsent[] {
  return allRows<{ consent_id: string; summary: string; document: string; granted_at: Instant }>(
    db,
    `SELECT consent_id, summary, document, granted_at FROM reach_consents
      WHERE node_id = ? AND revoked_at IS NULL ORDER BY granted_at DESC, rowid DESC`,
    nodeId,
  ).map((row) => ({ consentId: row.consent_id, summary: row.summary, document: row.document, grantedAt: row.granted_at }));
}

/** Take a consent back, answering whether there was one still standing. */
export function revokeReachConsent(db: Database, input: { nodeId: string; consentId: string; at: Instant }): boolean {
  const result = db
    .prepare("UPDATE reach_consents SET revoked_at = ? WHERE consent_id = ? AND node_id = ? AND revoked_at IS NULL")
    .run(input.at, input.consentId, input.nodeId);
  return Number(result.changes) > 0;
}
