import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  gitObservationBindingSchema, gitObservationResponseSchema, runRecordSchema, taskSummaryCardSchema,
  selectedPatchResponseSchema, type ChangesSinceReview, type SelectedPatchRequest, type SelectedPatchResponse,
  type GitObservationBinding, type GitObservationResponse, type RunRecord, type TaskRecord,
} from "@clarkcant/contracts";
import { decideExecution, executionIntentOf, readExecutionPolicy } from "@clarkcant/core";
import { checkSelectedFileDiff, checkWholeDiff, compareReviewedPatches, managedRepositoryId } from "@clarkcant/project-work";
import { allRows, codingAgentRunForTask, getTask, parseJson } from "@clarkcant/storage";

import { codingAgentOf, validCodingAgentTask } from "./coding-agents/task-scope.ts";
import { ownerHostText } from "./host-text.ts";
import { ownsReadmeProject } from "./readme-images-tool.ts";
import { readableDraftRepository } from "./readme-review.ts";
import { reviewedPatch } from "./reviewed-patches.ts";
import type { NodeServices } from "./services.ts";
import { validSymbolEdit } from "./symbol-edit-scope.ts";
import { readTaskDiff } from "./task-dispatch.ts";
import { readWorkerUsage } from "./worker-usage.ts";

type Services = Pick<NodeServices, "runtime" | "conductor" | "projects">;

/** What the card and the patch contract carry. A larger patch is read where it is, in the run's own checkout. */
const PATCH_BYTES = 32 * 1024;

/** Only the local dispatcher records Git evidence for a bound project task. No Git commands at settlement. */
function recordedRun({ runtime, conductor, projects }: Services, task: TaskRecord, conversationId: string) {
  const { nodeId } = conductor;
  const edit = task.origin?.kind === "interactive" && task.origin.symbolEdit;
  const agent = codingAgentOf(task);
  if ((task.origin?.kind !== "persistent" && task.origin?.kind !== "interactive") ||
      (task.origin.kind === "interactive" && !(agent
        ? !agent.review && validCodingAgentTask(conductor, projects, runtime.identity.ownerPrincipalId, task)
        : edit && validSymbolEdit(conductor, projects, runtime.identity.ownerPrincipalId, task))) ||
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
  const pinned = agent?.head ?? (edit ? edit.head : undefined);
  if (!bindings.length || (pinned && (bindings.length !== 1 || bindings[0]?.baseSha !== pinned))) return;
  return { bindings, record: run, endedAt: run.endedAt };
}

export function gitObservationCard(services: Services, task: TaskRecord, conversationId: string) {
  const run = recordedRun(services, task, conversationId);
  if (!run) return;
  const copy = ownerHostText(services.runtime).tasks;
  const usage = readWorkerUsage(services.runtime.db, conversationId, run.record);
  const agent = codingAgentOf(task) && codingAgentRunForTask(services.runtime.db, task.taskId)?.runtimeName;
  const summary = usage ? `${copy.gitSummary} ${copy.gitWorkerUsage(usage.tokens, usage.estimatedCostUsd, agent)}` : copy.gitSummary;
  return taskSummaryCardSchema.safeParse({
    type: "task-summary-card", owner: "host", taskId: task.taskId, cardId: run.record.runId,
    goal: copy.gitTitle, summary, changes: [], gitObservations: run.bindings,
    outcome: task.state, evidence: task.state === "succeeded" ? "verified" : "not-verified",
    durationMs: Date.parse(run.endedAt) - Date.parse(run.record.startedAt), updatedAt: run.endedAt,
  }).data;
}

interface AuthorizedRepository {
  repoPath: string;
  /** The run whose patch may be opened. With a `file`, only that file; without one, everything the run changed. */
  selected?: { file?: string; run: RunRecord };
  /** The task whose checkout the run worked in, when that is an earlier one. */
  checkoutTaskId?: string;
}

function authorizedRepository(services: Services, taskId: string, binding: GitObservationBinding): AuthorizedRepository | undefined {
  const { runtime, projects, conductor } = services;
  const task = getTask(runtime.db, taskId);
  const agent = task && codingAgentOf(task);
  if (task?.origin?.kind === "interactive" && !task.origin.symbolEdit && !agent) {
    const repoPath = readableDraftRepository(services, taskId, binding);
    return repoPath ? { repoPath } : undefined;
  }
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
          managedRepositoryId(agent?.continues?.checkoutTaskId ?? taskId, resource.path) === binding.repositoryId) {
        const edit = task.origin?.kind === "interactive" ? task.origin.symbolEdit : undefined;
        return {
          repoPath: resource.path,
          ...((edit || agent) && task.state === "succeeded" ? { selected: { ...(edit && { file: edit.path }), run: run.record } } : {}),
          ...(agent?.continues && { checkoutTaskId: agent.continues.checkoutTaskId }),
        };
      }
    } catch {
      // A different repository from the same run may no longer be present.
    }
  }
  return;
}

/** A comparison is a point-in-time read. It never grants review, approval or permission to merge. */
export async function checkGitObservation(
  services: Services, taskId: string, binding: GitObservationBinding, includeSelectedPatch = false, canBringIn?: () => boolean,
): Promise<GitObservationResponse> {
  const unavailable = { status: "unavailable" } as const;
  try {
    const repo = authorizedRepository(services, taskId, binding);
    if (!repo) return unavailable;
    const { repoPath } = repo;
    const result = await readTaskDiff({
      conductor: services.conductor, ownedRoots: () => services.projects.roots(),
      worktreesDir: () => join(services.runtime.dataDir, "worktrees"),
    }, { taskId, runId: binding.runId, taskRevision: binding.taskRevision, repoPath });
    const authorized = isDeepStrictEqual(authorizedRepository(services, taskId, binding), repo);
    if (result.status === "unavailable") {
      // Only what the person can act on here is told apart: another repository that has appeared inside the copy.
      return authorized && result.unreadable?.why === "repository" ? { ...unavailable, why: "repository" } : unavailable;
    }
    if (result.recorded.digest !== binding.digest || !authorized) return unavailable;
    const prefix = `git-diff:v1:${binding.repositoryId}:${binding.baseSha}:`;
    if (!result.live.ref?.startsWith(prefix)) return unavailable;
    return gitObservationResponseSchema.parse({
      status: result.status, headSha: result.live.ref.slice(prefix.length),
      digest: result.live.digest, observedAt: result.live.observedAt,
      ...(includeSelectedPatch && repo.selected ? { canPreviewPatch: true } : {}),
      ...(repo.selected && canBringIn?.() === true ? { canBringIn: true } : {}),
    });
  } catch {
    return unavailable;
  }
}

/**
 * The patch of one exact revision of a coding agent's run, for another agent to read. The same checks as opening it,
 * with room for a larger one: it goes to a reviewer, not into a card.
 */
export async function readAgentPatch(
  services: Services, taskId: string, request: Pick<SelectedPatchRequest, "binding" | "headSha" | "digest">, maxBytes: number,
  signal?: AbortSignal,
): Promise<{ status: "available"; patch: string; observedAt: string } | { status: "changed" | "unavailable" }> {
  const { binding, headSha, digest } = request;
  try {
    const repo = authorizedRepository(services, taskId, binding);
    if (!repo?.selected || repo.selected.file !== undefined) return { status: "unavailable" };
    const result = await checkWholeDiff(repo.selected.run, {
      taskId, runId: binding.runId, taskRevision: binding.taskRevision, repoPath: repo.repoPath,
      worktreesDir: join(services.runtime.dataDir, "worktrees"), headSha, digest, maxBytes,
      ...(repo.checkoutTaskId && { checkoutTaskId: repo.checkoutTaskId }),
    }, services.conductor.now, signal);
    if (result.status !== "available") return result;
    if (!isDeepStrictEqual(authorizedRepository(services, taskId, binding), repo)) return { status: "unavailable" };
    return { status: "available", patch: result.patch, observedAt: result.live.observedAt };
  } catch {
    return { status: "unavailable" };
  }
}

/** The changes a coding agent's run recorded, as every later question about that run names them. */
export function agentRunBinding(services: Services, taskId: string): GitObservationBinding | undefined {
  const task = getTask(services.runtime.db, taskId);
  return task && codingAgentOf(task) ? recordedRun(services, task, task.conversationId)?.bindings[0] : undefined;
}

/** Open only the revision the person just compared. No patch in history, logs or model context. */
export async function previewSelectedPatch(
  services: Services, taskId: string, request: SelectedPatchRequest,
  { signal, sinceReview }: { signal?: AbortSignal; sinceReview?: string | undefined } = {},
): Promise<SelectedPatchResponse> {
  const unavailable = { status: "unavailable" } as const;
  const { binding, headSha, digest } = request;
  try {
    const repo = authorizedRepository(services, taskId, binding);
    if (!repo?.selected) return unavailable;
    const { run, file } = repo.selected;
    const deadline = AbortSignal.timeout(26_000);
    const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const revision = {
      taskId, runId: binding.runId, taskRevision: binding.taskRevision,
      repoPath: repo.repoPath, worktreesDir: join(services.runtime.dataDir, "worktrees"), headSha, digest,
    };
    const read = () => file === undefined
      ? checkWholeDiff(run, { ...revision, maxBytes: PATCH_BYTES, ...(repo.checkoutTaskId && { checkoutTaskId: repo.checkoutTaskId }) },
          services.conductor.now, lifetime)
      : checkSelectedFileDiff(run, { ...revision, selectedFile: file, allowClean: sinceReview !== undefined },
          services.conductor.now, lifetime);
    const refused = (answer: { status: "changed" } | { status: "unavailable"; unreadable?: { why: "repository" | "staged" | "too-large" | "not-text" } }) =>
      answer.status === "changed" || answer.unreadable === undefined ? { status: answer.status } : { status: answer.status, why: answer.unreadable.why };
    const authorized = () => !lifetime.aborted && isDeepStrictEqual(authorizedRepository(services, taskId, binding), repo);
    let result = await read();
    if (!authorized()) return unavailable;
    if (result.status === "changed" || result.status === "unavailable") return refused(result);

    let comparison: ChangesSinceReview | undefined;
    if (sinceReview !== undefined) {
      const find = () => reviewedPatch(services.runtime.db, services.conductor.nodeId, taskId, binding, sinceReview);
      const draft = find();
      comparison = unavailable;
      if (draft) {
        const current = result.status === "clean" ? { sha256: result.sha256 } : result.patch;
        const delta = await compareReviewedPatches(repo.repoPath, draft.patch, current,
          AbortSignal.any([lifetime, AbortSignal.timeout(5_000)]));
        // A Git read can outlive either the permission or the revision it was meant to describe.
        if (!authorized()) return unavailable;
        result = await read();
        if (!authorized()) return unavailable;
        if (result.status === "changed" || result.status === "unavailable") return refused(result);
        if (delta.status !== "unavailable" && find() === draft) {
          comparison = { ...delta, workId: sinceReview, headSha: draft.request.headSha, digest: draft.request.digest };
        }
      }
    }
    if (result.recorded.digest !== binding.digest || result.live.digest !== digest ||
        result.live.ref !== `git-diff:v1:${binding.repositoryId}:${binding.baseSha}:${headSha}`) return unavailable;
    if (result.status === "clean") {
      if (comparison?.status !== "available") return unavailable;
      return selectedPatchResponseSchema.parse({
        status: "restored", headSha, digest, observedAt: result.live.observedAt, sinceReview: comparison,
      });
    }
    return selectedPatchResponseSchema.parse({
      status: "available", headSha, digest, observedAt: result.live.observedAt, patch: result.patch,
      ...(comparison && { sinceReview: comparison }),
    });
  } catch {
    // Git errors, including paths and file fragments, stay inside the host.
    return unavailable;
  }
}
