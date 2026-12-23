import type { Instant, TaskRecord } from "@clarkcant/contracts";
import { type Database, oneRow } from "@clarkcant/storage";

import { isCodingAgentTask } from "./coding-agents/task-scope.ts";
import { isSymbolEditTask } from "./symbol-edit-scope.ts";

/**
 * Whose turn it is when tasks need the same capability.
 *
 * A capability is lent to one run at a time (a lease), so a task that comes second waits in the dispatcher's queue until
 * the run ahead of it has ended and tidied up. Work done on a checkout of its own takes a lease on that checkout
 * instead, so it never waits here.
 */

/** What a queued run asks for, and what became of its waiting. */
export interface TurnRequest {
  taskId: string;
  capabilityRef: string;
  executionNodeId: string;
}

/** The capability a run has to itself while it goes, as one comparable name; nothing for work on its own checkout. */
export function exclusiveCapability(task: TaskRecord | undefined, job: TurnRequest): string | undefined {
  if (task === undefined || isCodingAgentTask(task) || isSymbolEditTask(task)) return undefined;
  return `${job.executionNodeId}\n${job.capabilityRef}`;
}

/** Until when a lease on the capability still stands, whoever took it: a node that went down leaves its own behind. */
export function capabilityHeldUntil(db: Database, job: TurnRequest, at: Instant): string | undefined {
  return oneRow<{ expires_at: string }>(
    db,
    `SELECT expires_at FROM leases
       WHERE resource_node_id = ? AND resource_id = ? AND resource_kind = 'capability' AND released_at IS NULL AND expires_at > ? LIMIT 1`,
    job.executionNodeId,
    job.capabilityRef,
    at,
  )?.expires_at;
}
