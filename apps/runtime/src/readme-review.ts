import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  readmeReviewBindingSchema, readmeReviewResponseSchema, runRecordSchema, taskSummaryCardSchema,
  type ReadmeReviewBinding, type ReadmeReviewResponse,
} from "@clarkcant/contracts";
import { decideExecution, executionIntentOf, readExecutionPolicy } from "@clarkcant/core";
import { checkReadmeDiff, CONTROLLED_CODE_TASK, managedRepositoryId } from "@clarkcant/project-work";
import { effectsForTask, getProject, getTask, oneRow, parseJson } from "@clarkcant/storage";

import { ownerHostText } from "./host-text.ts";
import { ownedReadmeSourcePath } from "./readme-images-task.ts";
import { readmeRequest } from "./readme-images-tool.ts";
import type { NodeServices } from "./services.ts";

type ReviewServices = Pick<NodeServices, "runtime" | "conductor" | "projects">;

/** Only the local host's completed image draft can issue a review pointer. No Git I/O at settlement. */
function recordedDraft(services: ReviewServices, taskId: string, conversationId: string) {
  const { db, identity: { ownerPrincipalId, nodeId } } = services.runtime;
  const task = getTask(db, taskId);
  if (task?.state !== "succeeded" || task.executionNodeId !== nodeId || task.homeNodeId !== nodeId ||
    task.conversationId !== conversationId || task.origin?.kind !== "interactive" ||
    task.origin.principalId !== ownerPrincipalId || task.origin.turnOrigin !== "person") return;
  const request = task.origin.readmeImages;
  if (!request) return;
  const selection = readmeRequest(services.conductor, conversationId, request.messageId, ownerPrincipalId);
  if (selection?.taskId !== taskId || selection.selection !== request.selection || selection.count !== request.count) return;
  const [effect, other] = effectsForTask(db, taskId);
  if (!effect?.runId || other || effect.executorNodeId !== nodeId || effect.state !== "confirmed" ||
    effect.category !== "local-write" || effect.capabilityRef !== CONTROLLED_CODE_TASK.ref) return;
  const row = oneRow<{ document: string }>(db,
    "SELECT document FROM runs WHERE task_id = ? AND run_id = ? AND execution_node_id = ?", taskId, effect.runId, nodeId);
  if (!row) return;
  const parsed = runRecordSchema.safeParse(parseJson(row.document, "runs.document"));
  if (!parsed.success) return;
  const run = parsed.data;
  const [diff] = run.evidence;
  if (run.taskId !== taskId || run.runId !== effect.runId || run.executionNodeId !== nodeId || !run.endedAt ||
    run.evidence.length !== 1 || diff?.kind !== "file-diff" || diff.verdict !== "verified" || !diff.digest ||
    diff.ref !== `git-diff:v1:${request.repositoryId}:${request.head}:${request.head}`) return;
  const binding = readmeReviewBindingSchema.safeParse({
    version: 1, conversationId, runId: run.runId, taskRevision: run.taskRevision, digest: diff.digest,
  });
  if (!binding.success) return;
  return { task, request, run, binding: binding.data, endedAt: run.endedAt };
}

export function readmeTaskCard(services: ReviewServices, taskId: string, conversationId: string) {
  const draft = recordedDraft(services, taskId, conversationId);
  if (!draft) return;
  const { run, binding, endedAt } = draft;
  const copy = ownerHostText(services.runtime).tasks;
  const project = getProject(services.runtime.db, draft.request.projectId);
  const card = taskSummaryCardSchema.safeParse({
    type: "task-summary-card", owner: "host", taskId, cardId: run.runId,
    goal: project ? `${copy.draftTitle} · ${project.name}` : copy.draftTitle,
    summary: copy.draftSummary(draft.request.count),
    outcome: "succeeded", evidence: "verified", durationMs: Date.parse(endedAt) - Date.parse(run.startedAt),
    changes: [{ target: "README.md", kind: "modified" }], updatedAt: endedAt, readmeReview: binding,
  });
  return card.success ? card.data : undefined;
}

/** A fresh, private read each time. Neither patch text nor checkout paths enter the conversation. */
export async function reviewReadmeDraft(
  services: ReviewServices, taskId: string, binding: ReadmeReviewBinding,
): Promise<ReadmeReviewResponse> {
  const unavailable = { status: "unavailable" } as const;
  const { runtime, conductor, projects } = services;
  const host = { projects, dataDir: runtime.dataDir };
  try {
    const allowed = () => {
      const draft = recordedDraft(services, taskId, binding.conversationId);
      if (!draft || !isDeepStrictEqual(draft.binding, binding)) return;
      const decision = decideExecution({
        policy: readExecutionPolicy(conductor, runtime.identity.ownerPrincipalId),
        action: { kind: "effect", category: "read", operationDigest: binding.digest },
        intent: executionIntentOf(draft.task.origin),
      });
      if (decision.kind !== "execute") return;
      const repoPath = ownedReadmeSourcePath(host, draft.task, draft.request, "review");
      if (managedRepositoryId(taskId, repoPath) !== draft.request.repositoryId) return;
      return { ...draft, repoPath };
    };
    const draft = allowed();
    if (!draft) return unavailable;
    const { request, run, repoPath } = draft;
    const result = await checkReadmeDiff(run, {
      taskId, runId: binding.runId, taskRevision: binding.taskRevision,
      repoPath, worktreesDir: join(runtime.dataDir, "worktrees"),
    }, conductor.now);
    if (result.status === "unavailable") return unavailable;
    if (allowed()?.repoPath !== repoPath || result.recorded.digest !== binding.digest) return unavailable;
    if (result.status === "stale") return { status: "stale", digest: binding.digest };
    if (result.files.length !== request.count + 1) return unavailable;
    return readmeReviewResponseSchema.parse({
      status: "current", digest: binding.digest, baseSha: request.head,
      card: {
        type: "code-diff-card", owner: "host", cardId: run.runId, truncated: false,
        summary: ownerHostText(runtime).tasks.draftFiles, updatedAt: result.live.observedAt, files: result.files,
      },
    });
  } catch {
    // A revoked root, a missing checkout or an unreadable Git result must not reveal local details.
    return unavailable;
  }
}
