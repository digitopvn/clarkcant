import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  gitObservationBindingSchema, gitObservationResponseSchema, runRecordSchema, taskSummaryCardSchema,
  type GitObservationBinding, type GitObservationResponse, type TaskRecord,
} from "@clarkcant/contracts";
import { decideExecution, executionIntentOf, readExecutionPolicy } from "@clarkcant/core";
import { managedRepositoryId } from "@clarkcant/project-work";
import { allRows, getTask, parseJson } from "@clarkcant/storage";

import { ownerHostText } from "./host-text.ts";
import { ownsReadmeProject } from "./readme-images-tool.ts";
import { readableDraftRepository } from "./readme-review.ts";
import type { NodeServices } from "./services.ts";
import { validSymbolEdit } from "./symbol-edit-scope.ts";
import { readTaskDiff } from "./task-dispatch.ts";
import { readWorkerUsage } from "./worker-usage.ts";

type Services = Pick<NodeServices, "runtime" | "conductor" | "projects">;

/** Only the local dispatcher records Git evidence for a bound project task. No Git commands at settlement. */
function recordedRun({ runtime, conductor, projects }: Services, task: TaskRecord, conversationId: string) {
  const { nodeId } = conductor;
  const edit = task.origin?.kind === "interactive" && task.origin.symbolEdit;
  if ((task.origin?.kind !== "persistent" && task.origin?.kind !== "interactive") ||
      (task.origin.kind === "interactive" && (!edit || !validSymbolEdit(conductor, projects, runtime.identity.ownerPrincipalId, task))) ||
      task.origin.principalId !== runtime.identity.ownerPrincipalId ||
      task.homeNodeId !== nodeId || task.executionNodeId !== nodeId || task.conversationId !== conversationId ||
      (task.state !== "succeeded" && task.state !== "failed") ||
      !task.resources?.some((resource) => resource.kind === "repository")) return;
  const [row, other] = allRows<{ document: string; run_id: string; task_revision: number }>(runtime.db,
    "SELECT document, run_id, task_revision FROM runs WHERE task_id = ? AND execution_node_id = ? ORDER BY task_revision DESC LIMIT 2",
    task.taskId, nodeId);
  if (!row || row.task_revision === other?.task_revision) return;
  let document: unknown;
  try {
    document = parseJson(row.document, "runs.document");
  } catch {
    // A damaged record cannot support a comparison. Preserve the plain task result.
    return;
  }
  const parsed = runRecordSchema.safeParse(document);
  if (!parsed.success) return;
  const run = parsed.data;
  if (run.taskId !== task.taskId || run.runId !== row.run_id || run.taskRevision !== row.task_revision ||
      run.executionNodeId !== nodeId || !run.endedAt) return;
  const bindings: GitObservationBinding[] = [];
  for (const entry of run.evidence) {
    if (entry.kind !== "file-diff" || entry.verdict !== "verified") continue;
    const parts = entry.ref?.split(":");
    if (parts?.length !== 5 || parts[0] !== "git-diff" || parts[1] !== "v1") return;
    const binding = gitObservationBindingSchema.safeParse({
      version: 1, conversationId, runId: run.runId, taskRevision: run.taskRevision,
      repositoryId: parts[2], baseSha: parts[3], headSha: parts[4], digest: entry.digest, observedAt: entry.observedAt,
    });
    if (!binding.success || bindings.some((b) => b.repositoryId === binding.data.repositoryId)) return;
    bindings.push(binding.data);
  }
  if (!bindings.length || (edit && (bindings.length !== 1 || bindings[0]?.baseSha !== edit.head))) return;
  return { bindings, record: run, endedAt: run.endedAt };
}

export function gitObservationCard(services: Services, task: TaskRecord, conversationId: string) {
  const run = recordedRun(services, task, conversationId);
  if (!run) return;
  const copy = ownerHostText(services.runtime).tasks;
  const usage = readWorkerUsage(services.runtime.db, conversationId, run.record);
  const summary = usage ? `${copy.gitSummary} ${copy.gitWorkerUsage(usage.tokens, usage.estimatedCostUsd)}` : copy.gitSummary;
  return taskSummaryCardSchema.safeParse({
    type: "task-summary-card", owner: "host", taskId: task.taskId, cardId: run.record.runId,
    goal: copy.gitTitle, summary, changes: [], gitObservations: run.bindings,
    outcome: task.state, evidence: task.state === "succeeded" ? "verified" : "not-verified",
    durationMs: Date.parse(run.endedAt) - Date.parse(run.record.startedAt), updatedAt: run.endedAt,
  }).data;
}

function authorizedRepository(services: Services, taskId: string, binding: GitObservationBinding) {
  const { runtime, projects, conductor } = services;
  const task = getTask(runtime.db, taskId);
  if (task?.origin?.kind === "interactive" && !task.origin.symbolEdit) return readableDraftRepository(services, taskId, binding);
  const run = task && recordedRun(services, task, binding.conversationId);
  if (!task || !run?.bindings.some((item) => isDeepStrictEqual(binding, item))) return;
  const decision = decideExecution({
    policy: readExecutionPolicy(conductor, runtime.identity.ownerPrincipalId),
    action: { kind: "effect", category: "read", operationDigest: binding.digest },
    intent: executionIntentOf(task.origin),
  });
  if (decision.kind !== "execute") return;
  for (const resource of task.resources ?? []) {
    if (resource.kind !== "repository") continue;
    try {
      if (ownsReadmeProject(projects, resource.path) &&
          managedRepositoryId(taskId, resource.path) === binding.repositoryId) return resource.path;
    } catch {
      // A different repository from the same run may no longer be present.
    }
  }
  return;
}

/** A comparison is a point-in-time read. It never grants review, approval or permission to merge. */
export async function checkGitObservation(
  services: Services, taskId: string, binding: GitObservationBinding,
): Promise<GitObservationResponse> {
  const unavailable = { status: "unavailable" } as const;
  try {
    const repoPath = authorizedRepository(services, taskId, binding);
    if (!repoPath) return unavailable;
    const result = await readTaskDiff({
      conductor: services.conductor, ownedRoots: () => services.projects.roots(),
      worktreesDir: () => join(services.runtime.dataDir, "worktrees"),
    }, { taskId, runId: binding.runId, taskRevision: binding.taskRevision, repoPath });
    if (result.status === "unavailable" || result.recorded.digest !== binding.digest ||
        authorizedRepository(services, taskId, binding) !== repoPath) return unavailable;
    const prefix = `git-diff:v1:${binding.repositoryId}:${binding.baseSha}:`;
    if (!result.live.ref?.startsWith(prefix)) return unavailable;
    return gitObservationResponseSchema.parse({
      status: result.status, headSha: result.live.ref.slice(prefix.length),
      digest: result.live.digest, observedAt: result.live.observedAt,
    });
  } catch {
    return unavailable;
  }
}
