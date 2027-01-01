import { IMPROVEMENT_EVIDENCE_REFS_MAX, type Instant } from "@clarkcant/contracts";

import { type Database, allRows } from "../db.ts";

/**
 * What the node's own records say about how work went, for the improvement observer.
 *
 * Read only, and nothing is copied anywhere: each answer is worked out from the rows that already exist, so deleting a
 * conversation removes its evidence with it. Only ids, states, times and names are selected — never a goal, a message, a
 * command, an added instruction, an output or an error. Counts cover every record since `since`; what is returned is
 * bounded to one tally per signal and subject, each with a few record ids.
 */

export type ImprovementEvidenceSignal =
  | "assistant-failed"
  | "assistant-needed-more"
  | "tool-failed"
  | "tool-outcome-unknown"
  | "approval-repeated"
  | "approval-refused"
  | "skill-failed";

/** How many of one subject's records there were, and how many of them showed the weakness. */
export interface ImprovementTally {
  signal: ImprovementEvidenceSignal;
  subjectId: string;
  subjectLabel: string;
  total: number;
  count: number;
  from: Instant;
  to: Instant;
  /** Newest first, only records that showed the weakness. */
  refs: string[];
}

interface Row {
  subject_id: string;
  label: string | null;
  ref: string;
  total: number;
  weak_count: number;
  first_at: string;
  last_at: string;
}

/**
 * `source` yields `subject_id, label, ref, at, weak` (0 or 1) for every record. A subject with no weak record can
 * support nothing, so it yields no row.
 */
function tallies(
  db: Database,
  signal: ImprovementEvidenceSignal,
  source: string,
  parameters: string[],
): ImprovementTally[] {
  const rows = allRows<Row>(
    db,
    `SELECT subject_id, label, ref, total, weak_count, first_at, last_at FROM (
       SELECT subject_id, label, ref, at, weak,
              COUNT(*) OVER subject AS total, SUM(weak) OVER subject AS weak_count,
              MIN(at) OVER subject AS first_at, MAX(at) OVER subject AS last_at,
              ROW_NUMBER() OVER (PARTITION BY subject_id, weak ORDER BY at DESC, ref) AS place
         FROM (${source})
       WINDOW subject AS (PARTITION BY subject_id))
      WHERE weak = 1 AND place <= ${String(IMPROVEMENT_EVIDENCE_REFS_MAX)}
      ORDER BY subject_id, place`,
    ...parameters,
  );
  const found = new Map<string, ImprovementTally>();
  for (const row of rows) {
    const known = found.get(row.subject_id);
    if (known !== undefined) {
      known.refs.push(row.ref);
      continue;
    }
    found.set(row.subject_id, {
      signal,
      subjectId: row.subject_id,
      subjectLabel: row.label === null || row.label === "" ? row.subject_id : row.label,
      total: Number(row.total),
      count: Number(row.weak_count),
      from: row.first_at as Instant,
      to: row.last_at as Instant,
      refs: [row.ref],
    });
  }
  return [...found.values()];
}

export function improvementEvidence(
  db: Database,
  input: { nodeId: string; principalId: string; since: Instant; at: Instant },
): ImprovementTally[] {
  // A stopped run was the person's choice and an unknown one proves nothing, so neither is counted.
  const runs = (weak: string): string =>
    `SELECT r.runtime_id AS subject_id, r.runtime_name AS label, r.run_id AS ref, r.ended_at AS at, ${weak} AS weak
       FROM coding_agent_runs r
      WHERE r.node_id = ? AND r.state IN ('succeeded', 'failed') AND r.ended_at >= ?`;

  /*
   * Every time the person was asked about a tool permission the card offered to remember, however it ended: approved,
   * refused, left to expire or withdrawn with its task. Only a question still open is not counted. A command's words may
   * hold a secret, so commands are left out, and so is a tool that already has a permission in force (read once, not once
   * per question).
   */
  const asked = (weak: string): string =>
    `SELECT json_extract(o.document, '$.subject.capabilityRef') AS subject_id, NULL AS label,
            a.approval_id AS ref, a.requested_at AS at, ${weak} AS weak
       FROM approvals a
       JOIN permission_grant_offers o ON o.approval_id = a.approval_id
      WHERE o.principal_id = ? AND json_extract(o.document, '$.subject.kind') = 'capability'
        AND a.requested_at >= ? AND (a.decision <> 'pending' OR a.expires_at <= ?)
        AND json_extract(o.document, '$.subject.capabilityRef') NOT IN (
              SELECT json_extract(document, '$.subject.capabilityRef') FROM permission_grants
               WHERE principal_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
                 AND json_extract(document, '$.subject.capabilityRef') IS NOT NULL)`;
  const askedWith = [input.principalId, input.since, input.at, input.principalId, input.at];

  return [
    ...tallies(db, "assistant-failed", runs("r.state = 'failed'"), [input.nodeId, input.since]),
    ...tallies(
      db,
      "assistant-needed-more",
      runs(`EXISTS (SELECT 1 FROM coding_agent_amendments a
                     WHERE a.run_id = r.run_id AND a.status IN ('accepted', 'unconfirmed'))`),
      [input.nodeId, input.since],
    ),
    // A tool is named by its own identifier: what a package says about itself is not a name.
    ...tallies(
      db,
      "tool-failed",
      `SELECT capability_ref AS subject_id, NULL AS label, job_id AS ref, ended_at AS at, status = 'failed' AS weak
         FROM jobs
        WHERE node_id = ? AND owner_principal_id = ? AND status IN ('completed', 'failed') AND ended_at >= ?`,
      [input.nodeId, input.principalId, input.since],
    ),
    // An effect somebody later decided still counts: the outcome was unknown when it happened.
    ...tallies(
      db,
      "tool-outcome-unknown",
      `SELECT capability_ref AS subject_id, NULL AS label, effect_id AS ref, prepared_at AS at,
              (state = 'unknown' OR resolution IS NOT NULL) AS weak
         FROM effects
        WHERE executor_node_id = ? AND state IN ('confirmed', 'failed', 'unknown') AND prepared_at >= ?`,
      [input.nodeId, input.since],
    ),
    ...tallies(db, "approval-repeated", asked("a.decision = 'granted'"), askedWith),
    // Only a "no" the person gave: a question left to expire says nothing about what they want.
    ...tallies(db, "approval-refused", asked("a.decision = 'denied'"), askedWith),
    // Uses of a revision on trial or in use, and whether the person said one went wrong. Named by the skill.
    ...tallies(
      db,
      "skill-failed",
      `SELECT s.skill_name AS subject_id, NULL AS label, o.ref AS ref, o.recorded_at AS at, o.failed = 1 AS weak
         FROM skill_outcomes o
         JOIN (SELECT canary_id AS subject_id, node_id, skill_name FROM skill_canaries
               UNION ALL SELECT generation_id, node_id, skill_name FROM skill_generations) s ON s.subject_id = o.subject_id
        WHERE s.node_id = ? AND o.recorded_at >= ?`,
      [input.nodeId, input.since],
    ),
  ];
}
