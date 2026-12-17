import { isDeepStrictEqual } from "node:util";

import type { WorkerRunUsage } from "@clarkcant/app-worker";
import type { RunRecord } from "@clarkcant/contracts";
import type { TaskServiceDeps } from "@clarkcant/core";
import { allRows, appendEvent, parseJson, type Database } from "@clarkcant/storage";

const COUNTS = ["turns", "tokens", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;

/** A malformed detail must not discard a valid budget total. Never copy arbitrary worker output. */
export function parseWorkerUsage(value: unknown, maxTokens?: number): WorkerRunUsage {
  const usage: WorkerRunUsage = { turns: 0 };
  if (value === null || typeof value !== "object") return usage;
  const report = value as Record<string, unknown>;
  for (const name of COUNTS) {
    const count = report[name];
    if (typeof count !== "number") continue;
    if (Number.isSafeInteger(count) && count >= 0) usage[name] = count;
    else if (name === "tokens" && maxTokens !== undefined && count > maxTokens) {
      // Discarding an unsafe number above the ceiling would let over-budget work through.
      throw new Error("the worker reported an invalid token total above its token budget");
    }
  }
  const estimate = report.estimatedCostUsd;
  if (typeof estimate === "number" && Number.isFinite(estimate) && estimate > 0) usage.estimatedCostUsd = estimate;
  return usage;
}

/** Only a measured spend belongs on the task. The turn count alone does not tell us what the model used. */
function measurement(run: RunRecord, value: unknown) {
  const usage = parseWorkerUsage(value);
  if (!usage.tokens && !usage.estimatedCostUsd) return;
  const { runId, taskId, taskRevision, executionNodeId, leaseEpoch } = run;
  return { usage, document: { version: 1, runId, taskId, taskRevision, executionNodeId, leaseEpoch, ...usage } };
}

export function recordWorkerUsage(
  deps: TaskServiceDeps, conversationId: string, run: RunRecord, usage: WorkerRunUsage | undefined,
): void {
  const measured = measurement(run, usage);
  if (!measured || run.executionNodeId !== deps.nodeId) return;
  try {
    appendEvent(deps.db, {
      eventId: deps.newId("evt"), stream: "task", kind: "worker.usage", nodeId: deps.nodeId,
      conversationId, taskId: run.taskId, runId: run.runId, occurredAt: deps.now(), document: measured.document,
    });
  } catch {
    // Missing accounting leaves the estimate unavailable. It cannot change how the task settles.
  }
}

/** A comparison can outlive the worker. Never borrow a measurement from another run of the same task. */
export function readWorkerUsage(db: Database, conversationId: string, run: RunRecord): WorkerRunUsage | undefined {
  try {
    const [row, other] = allRows<{ document: string }>(db,
      `SELECT document FROM events WHERE stream = 'task' AND kind = 'worker.usage' AND source_node_id = ?
       AND conversation_id = ? AND task_id = ? AND run_id = ? LIMIT 2`,
      run.executionNodeId, conversationId, run.taskId, run.runId);
    if (!row || other) return;
    const document = parseJson<unknown>(row.document, "events.document");
    const measured = measurement(run, document);
    if (measured && isDeepStrictEqual(measured.document, document)) return measured.usage;
  } catch {
    // An unreadable event does not hide a verified diff.
  }
  return;
}
