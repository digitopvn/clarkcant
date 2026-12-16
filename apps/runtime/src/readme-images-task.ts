import { advanceEffect, type EffectRecord, type TaskRecord } from "@clarkcant/contracts";
import {
  decideExecution, executionIntentOf, prepareEffect, readExecutionPolicy, type TaskServiceDeps,
} from "@clarkcant/core";
import {
  CONTROLLED_CODE_TASK, inspectionGit, inspectReadmeSource, planReadmeImages, prepareReadmeGallery,
  type ManagedWorktree,
} from "@clarkcant/project-work";
import { effectsForTask, getTask, recordRun, transaction, upsertEffect } from "@clarkcant/storage";

import { attachmentBytesMatch } from "./attachments.ts";
import { verifyProject, verifyProjectLocation, type ProjectFinderDeps } from "./project-finder.ts";
import { ownsReadmeProject, readmeRequest, type ImageRequest } from "./readme-images-tool.ts";
import { readSelectedImages } from "./selected-images.ts";

export interface ImageDraftHost {
  projects: ProjectFinderDeps;
  dataDir: string;
}

export function ownedReadmeSourcePath(host: ImageDraftHost, task: TaskRecord, request: ImageRequest, access: "review" | "write") {
  const resource = task.resources?.[0];
  const verify = access === "review" ? verifyProjectLocation : verifyProject;
  const checked = verify(host.projects, request.projectId);
  if (task.resources?.length !== 1 || resource?.kind !== "repository" || !checked.ok ||
    checked.project.path !== resource.path || !ownsReadmeProject(host.projects, resource.path)) {
    throw new Error("The repository is unavailable.");
  }
  return resource.path;
}

export async function currentReadmeSource(host: ImageDraftHost, task: TaskRecord, request: ImageRequest, signal: AbortSignal) {
  const path = ownedReadmeSourcePath(host, task, request, "write");
  const source = await inspectReadmeSource(path, task.taskId, signal);
  if (source.repositoryId !== request.repositoryId || source.head !== request.head || source.branch !== request.branch) {
    throw new Error("The selected checkout changed.");
  }
  return source;
}

interface DraftAdmission {
  task: TaskRecord; request: ImageRequest; deps: TaskServiceDeps; principalId: string;
  leaseId: string; epoch: number; signal: AbortSignal; granted: boolean;
}

export function mayWriteDraft(input: DraftAdmission, operationDigest: string): boolean {
  const { task, request, signal, deps, principalId } = input;
  const { taskId, conversationId } = task;
  const live = getTask(deps.db, taskId);
  const selected = readmeRequest(deps, conversationId, request.messageId, principalId);
  const decision = decideExecution({
    policy: readExecutionPolicy(deps, principalId),
    action: { kind: "effect", category: "local-write", operationDigest },
    intent: executionIntentOf(task.origin),
  });
  return (decision.kind === "execute" || (decision.kind === "ask" && input.granted)) &&
    !signal.aborted && live?.state === "running" && live.revision === task.revision &&
    live.executionNodeId === deps.nodeId && selected?.taskId === taskId && selected.selection === request.selection &&
    selected.count === request.count && Boolean(deps.db.prepare(
      "SELECT 1 FROM leases WHERE lease_id=? AND holder_task_id=? AND epoch=? AND released_at IS NULL AND expires_at>?",
    ).get(input.leaseId, taskId, input.epoch, deps.now()));
}

/** Only the host writes reviewed bytes. Neither a worker shell nor a model receives the checkout or the blob store. */
export async function runReadmeImages(input: DraftAdmission & { host: ImageDraftHost; tree: ManagedWorktree; runId: string }) {
  const { host, task, tree, request, signal, deps, principalId, runId } = input;
  const { taskId, conversationId } = task;
  const startedAt = deps.now();
  const failure = (summary: string) => ({ kind: "file-diff" as const, summary, verified: false });
  const changed = "Check the selected files and repository again. No draft edit was confirmed.";
  if (tree.repositoryId !== request.repositoryId || tree.baseSha !== request.head || tree.reused ||
    await inspectionGit(["rev-parse", "--verify", "HEAD"], tree.path, signal) !== request.head ||
    await inspectionGit(["status", "--porcelain"], tree.path, signal)) return failure(changed);
  const selection = await readSelectedImages({
    db: deps.db, nodeId: deps.nodeId, dataDir: host.dataDir, principalId, conversationId, messageId: request.messageId, signal,
  });
  if (!selection.ok) return failure(selection.reason);
  const source = await currentReadmeSource(host, task, request, signal);
  const plan = planReadmeImages(source.text, selection.images.map(({ ref, bytes }) =>
    ({ filename: ref.filename, digest: ref.sha256, bytes })));
  const draft = await prepareReadmeGallery(tree, plan.heading, plan.images, signal);
  const normalized = (text: string) => text.replaceAll("\r\n", "\n");
  if (normalized(draft.before) !== normalized(source.text) || normalized(draft.after) !== normalized(plan.after)) return failure(changed);
  // The gallery checks the very same Markdown and image bytes on disk after Git returns.
  // Check the proposed render first, while an unreadable or hidden image can still stop the entire edit.
  const { verifyReadmeImages } = await import("@clarkcant/browser-playwright");
  const preview = await verifyReadmeImages(draft.after, plan.images, signal);
  if (!preview.ok) return failure(preview.reason === "unavailable"
    ? "Chromium could not open the offline README preview. No edit was applied."
    : "The selected images could not be verified in this README layout. No edit was applied.");
  let opened: EffectRecord | undefined;
  const result = await draft.change("apply", async (effect) => {
    const allowed = await currentReadmeSource(host, task, request, signal);
    return allowed.text === source.text && await attachmentBytesMatch(host.dataDir, selection.images.map(({ ref }) => ref), signal) &&
      mayWriteDraft(input, effect.digest);
  }, signal, (effect) => {
    return transaction(deps.db, () => {
      if (effectsForTask(deps.db, taskId).length || !mayWriteDraft(input, effect.digest)) return false;
      const prepared = prepareEffect(deps, {
        taskId, runId, executorNodeId: deps.nodeId, category: "local-write", capabilityRef: CONTROLLED_CODE_TASK.ref,
        intent: task.goal, operationDigest: effect.digest, externalSupportsDedup: false,
      });
      const submitted = advanceEffect(prepared, { to: "submitted", at: deps.now() });
      if (!submitted.ok) throw new Error("The edit could not be recorded.");
      upsertEffect(deps.db, submitted.effect);
      opened = submitted.effect;
      return true;
    });
  });
  if (!opened) return failure(changed);
  const summary = `Added ${preview.count} selected images to README.md in the isolated task checkout. ` +
    `The offline preview verified them at ${preview.widths.join(" and ")} px. The source checkout is unchanged.`;
  const ending = result === "unknown" ? { to: "unknown" as const, reason: "Check the local README draft before retrying." }
    : result === "applied" ? { to: "confirmed" as const, evidence: summary }
    : { to: "failed" as const, evidence: "The draft was not applied." };
  const settled = advanceEffect(opened, { ...ending, at: deps.now() });
  if (!settled.ok) throw new Error("The edit could not be settled.");
  transaction(deps.db, () => {
    upsertEffect(deps.db, settled.effect);
    if (result === "applied") recordRun(deps.db, {
      runId, taskId, taskRevision: task.revision, executionNodeId: deps.nodeId,
      leaseEpoch: input.epoch, startedAt, endedAt: deps.now(), evidence: [draft.observation],
    });
  });
  if (result !== "applied") return failure(changed);
  return { kind: "file-diff" as const, summary, verified: true };
}
