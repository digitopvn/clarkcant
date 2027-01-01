import type { Instant } from "@clarkcant/contracts";

import { type Database, allRows } from "../db.ts";

/**
 * What a person added to a coding agent's work while it ran.
 *
 * `accepted`: the agent confirmed it. `unconfirmed`: it was handed over and nothing says whether it arrived.
 * `refused` and `secret` never reached the agent, and their words are not kept.
 */
export type CodingAgentAmendmentStatus = "accepted" | "unconfirmed" | "refused" | "secret";

/** Write one down before it is handed over, so that one whose answer never comes is still known. Answers its number. */
export function addCodingAgentAmendment(db: Database, runId: string, words: string, at: Instant): number {
  return Number(db.prepare(
    "INSERT INTO coding_agent_amendments (run_id, words, status, at) VALUES (?, ?, 'unconfirmed', ?)",
  ).run(runId, words, at).lastInsertRowid);
}

export function settleCodingAgentAmendment(db: Database, seq: number, status: CodingAgentAmendmentStatus): void {
  db.prepare(
    "UPDATE coding_agent_amendments SET status = ?, words = CASE WHEN ? IN ('refused', 'secret') THEN NULL ELSE words END WHERE seq = ?",
  ).run(status, status, seq);
}

/** One that was held back as a secret: that it happened, and nothing of what it said. */
export function noteSecretCodingAgentAmendment(db: Database, runId: string, at: Instant): void {
  db.prepare("INSERT INTO coding_agent_amendments (run_id, words, status, at) VALUES (?, NULL, 'secret', ?)").run(runId, at);
}

export interface CodingAgentAmendment {
  runId: string;
  status: CodingAgentAmendmentStatus;
  words?: string;
}

/**
 * What was added to the work in one working copy, oldest first, up to and including the run that is asked about. A later
 * run in that copy, another conversation's and another node's are not part of it.
 */
export function codingAgentAmendmentsUpTo(
  db: Database, run: { runId: string; checkoutTaskId: string; conversationId: string; nodeId: string },
): CodingAgentAmendment[] {
  return allRows<{ run_id: string; status: CodingAgentAmendmentStatus; words: string | null }>(
    db,
    `SELECT a.run_id, a.status, a.words FROM coding_agent_amendments a JOIN coding_agent_runs r ON r.run_id = a.run_id
     WHERE r.checkout_task_id = ? AND r.conversation_id = ? AND r.node_id = ?
       AND r.rowid <= (SELECT rowid FROM coding_agent_runs WHERE run_id = ?)
     ORDER BY a.seq`,
    run.checkoutTaskId, run.conversationId, run.nodeId, run.runId,
  ).map(({ run_id, status, words }) => ({ runId: run_id, status, ...(words === null ? {} : { words }) }));
}
