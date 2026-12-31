import type { Instant } from "@clarkcant/contracts";

import { type Database, allRows } from "../db.ts";

/**
 * What the node's own records say about how work went, for the improvement observer.
 *
 * Read only, and nothing is copied anywhere: each answer is worked out from the rows that already exist, so deleting a
 * conversation removes its evidence with it. Only ids, states, times and names are selected — never a goal, a message, a
 * command, an added instruction, an output or an error. Each source is bounded to its newest rows.
 */

export const IMPROVEMENT_ROWS_PER_SOURCE = 500;

export interface ImprovementEvidenceRow {
  signal: "assistant-failed" | "assistant-needed-more" | "tool-failed" | "tool-outcome-unknown" | "approval-repeated";
  subjectId: string;
  subjectLabel: string;
  ref: string;
  at: Instant;
  weak: boolean;
}

interface Row {
  subject_id: string;
  label: string | null;
  ref: string;
  at: string;
  weak: number;
  also_weak?: number;
}

export function improvementEvidence(
  db: Database,
  input: { nodeId: string; principalId: string; since: Instant; at: Instant },
): ImprovementEvidenceRow[] {
  const found: ImprovementEvidenceRow[] = [];
  const add = (signal: ImprovementEvidenceRow["signal"], row: Row, weak: number): void => {
    found.push({
      signal,
      subjectId: row.subject_id,
      subjectLabel: row.label === null || row.label === "" ? row.subject_id : row.label,
      ref: row.ref,
      at: row.at as Instant,
      weak: weak === 1,
    });
  };

  // A stopped run was the person's choice and an unknown one proves nothing, so neither is counted.
  for (const row of allRows<Row>(
    db,
    `SELECT r.runtime_id AS subject_id, r.runtime_name AS label, r.run_id AS ref, r.ended_at AS at,
            r.state = 'failed' AS weak,
            EXISTS (SELECT 1 FROM coding_agent_amendments a
                     WHERE a.run_id = r.run_id AND a.status IN ('accepted', 'unconfirmed')) AS also_weak
       FROM coding_agent_runs r
      WHERE r.node_id = ? AND r.state IN ('succeeded', 'failed') AND r.ended_at >= ?
      ORDER BY r.ended_at DESC LIMIT ?`,
    input.nodeId,
    input.since,
    IMPROVEMENT_ROWS_PER_SOURCE,
  )) {
    add("assistant-failed", row, Number(row.weak));
    add("assistant-needed-more", row, Number(row.also_weak));
  }

  for (const row of allRows<Row>(
    db,
    `SELECT j.capability_ref AS subject_id, c.summary AS label, j.job_id AS ref, j.ended_at AS at,
            j.status = 'failed' AS weak
       FROM jobs j
       LEFT JOIN capabilities c ON c.capability_ref = j.capability_ref AND c.execution_node_id = j.node_id
      WHERE j.node_id = ? AND j.owner_principal_id = ? AND j.status IN ('completed', 'failed') AND j.ended_at >= ?
      ORDER BY j.ended_at DESC LIMIT ?`,
    input.nodeId,
    input.principalId,
    input.since,
    IMPROVEMENT_ROWS_PER_SOURCE,
  )) {
    add("tool-failed", row, Number(row.weak));
  }

  // An effect somebody later decided still counts: the outcome was unknown when it happened.
  for (const row of allRows<Row>(
    db,
    `SELECT e.capability_ref AS subject_id, c.summary AS label, e.effect_id AS ref, e.prepared_at AS at,
            (e.state = 'unknown' OR e.resolution IS NOT NULL) AS weak
       FROM effects e
       LEFT JOIN capabilities c ON c.capability_ref = e.capability_ref AND c.execution_node_id = e.executor_node_id
      WHERE e.executor_node_id = ? AND e.state IN ('confirmed', 'failed', 'unknown') AND e.prepared_at >= ?
      ORDER BY e.prepared_at DESC LIMIT ?`,
    input.nodeId,
    input.since,
    IMPROVEMENT_ROWS_PER_SOURCE,
  )) {
    add("tool-outcome-unknown", row, Number(row.weak));
  }

  /*
   * Only tool permissions the card offered to remember: a command's words may hold a secret, so commands are left out.
   * A tool that already has a permission in force is left out too, since there is nothing left to suggest.
   */
  for (const row of allRows<Row>(
    db,
    `SELECT json_extract(o.document, '$.subject.capabilityRef') AS subject_id, c.summary AS label,
            a.approval_id AS ref, a.decided_at AS at, a.decision = 'granted' AS weak
       FROM approvals a
       JOIN permission_grant_offers o ON o.approval_id = a.approval_id
       LEFT JOIN capabilities c
         ON c.capability_ref = json_extract(o.document, '$.subject.capabilityRef') AND c.execution_node_id = ?
      WHERE o.principal_id = ? AND json_extract(o.document, '$.subject.kind') = 'capability'
        AND a.decision IN ('granted', 'denied') AND a.decided_at >= ?
        AND NOT EXISTS (
          SELECT 1 FROM permission_grants g
           WHERE g.principal_id = o.principal_id AND g.revoked_at IS NULL
             AND (g.expires_at IS NULL OR g.expires_at > ?)
             AND json_extract(g.document, '$.subject.capabilityRef') = json_extract(o.document, '$.subject.capabilityRef'))
      ORDER BY a.decided_at DESC LIMIT ?`,
    input.nodeId,
    input.principalId,
    input.since,
    input.at,
    IMPROVEMENT_ROWS_PER_SOURCE,
  )) {
    add("approval-repeated", row, Number(row.weak));
  }

  return found;
}
