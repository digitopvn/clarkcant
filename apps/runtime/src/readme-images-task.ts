import { advanceEffect, type EffectRecord, type TaskRecord } from "@clarkcant/contracts";
import {
  decideExecution, executionIntentOf, prepareEffect, readExecutionPolicy, type TaskServiceDeps,
} from "@clarkcant/core";
import {
  CONTROLLED_CODE_TASK, captureManagedDiff, inspectReadmeSource, planReadmeImages, prepareReadmeGallery,
  type ManagedWorktree,
} from "@clarkcant/project-work";
import { effectsForTask, getTask, recordRun, transaction, upsertEffect } from "@clarkcant/storage";

import { attachmentBytesMatch } from "./attachments.ts";
import { verifyProject, type ProjectFinderDeps } from "./project-finder.ts";
import { ownsReadmeProject, readmeRequest, type ImageRequest } from "./readme-images-tool.ts";
import { readSelectedImages } from "./selected-images.ts";

export interface ImageDraftHost {
  projects: ProjectFinderDeps;
  dataDir: string;
}

export async function currentReadmeSource(host: ImageDraftHost, task: TaskRecord, request: ImageRequest, signal: AbortSignal) {
  const resource = task.resources?.[0];
  const checked = verifyProject(host.projects, request.projectId);
  if (task.resources?.length !== 1 || resource?.kind !== "repository" || !checked.ok ||
    checked.project.path !== resource.path || !ownsReadmeProject(host.projects, resource.path)) {
    throw new Error("The repository is unavailable.");
  }
  const source = await inspectReadmeSource(resource.path, task.taskId, signal);
  if (source.repositoryId !== request.repositoryId || source.head !== request.head || source.branch !== request.branch) {
    throw new Error("The selected checkout changed.");
  }
  return source;
}

/** Only the host writes reviewed bytes. Neither a worker shell nor a model receives the checkout or the blob store. */
export async function runReadmeImages(input: {
  host: ImageDraftHost; task: TaskRecord; request: ImageRequest; deps: TaskServiceDeps; tree: ManagedWorktree;
  principalId: string; runId: string; leaseId: string; epoch: number; signal: AbortSignal; granted: boolean;
}) {
  const { host, task, tree, request, signal, deps, principalId, runId } = input;
  const { taskId, conversationId } = task;
  const startedAt = deps.now();
  const failure = (summary: string) => ({ kind: "file-diff" as const, summary, verified: false });
  const changed = "Check the selected files and repository again. No draft edit was confirmed.";
  const current = () => {
    const live = getTask(deps.db, taskId);
    const selected = readmeRequest(deps, conversationId, request.messageId, principalId);
    return !signal.aborted && live?.state === "running" && live.revision === task.revision &&
      live.executionNodeId === deps.nodeId && selected?.taskId === taskId && selected.selection === request.selection &&
      selected.count === request.count && Boolean(deps.db.prepare(
        "SELECT 1 FROM leases WHERE lease_id=? AND holder_task_id=? AND epoch=? AND released_at IS NULL AND expires_at>?",
      ).get(input.leaseId, taskId, input.epoch, deps.now()));
  };
  if (tree.repositoryId !== request.repositoryId || tree.baseSha !== request.head || tree.reused || !current()) return failure(changed);
  const selection = await readSelectedImages({
    db: deps.db, nodeId: deps.nodeId, dataDir: host.dataDir, principalId, conversationId, messageId: request.messageId, signal,
  });
  if (!selection.ok) return failure(selection.reason);
  const source = await currentReadmeSource(host, task, request, signal);
  const plan = planReadmeImages(source.text, selection.images.map(({ ref, bytes }) =>
    ({ filename: ref.filename, digest: ref.sha256, bytes })));
  const draft = await prepareReadmeGallery(tree, plan.heading, plan.images, signal);
  if (draft.before !== source.text || draft.after !== plan.after) return failure(changed);
  let opened: EffectRecord | undefined;
  const result = await draft.change("apply", async (effect) => {
    const allowed = await currentReadmeSource(host, task, request, signal);
    if (allowed.text !== draft.before ||
      !await attachmentBytesMatch(host.dataDir, selection.images.map(({ ref }) => ref), signal)) return false;
    const decision = decideExecution({
      policy: readExecutionPolicy(deps, principalId),
      action: { kind: "effect", category: "local-write", operationDigest: effect.digest },
      intent: executionIntentOf(task.origin),
    });
    if (decision.kind === "deny" || (decision.kind === "ask" && !input.granted) || !current()) return false;
    return transaction(deps.db, () => {
      if (effectsForTask(deps.db, taskId).length) return false;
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
  }, signal);
  if (!opened) return failure(changed);
  const summary = `Added ${request.count} selected images to README.md in the isolated task checkout. The source checkout is unchanged.`;
  const ending = result === "unknown" ? { to: "unknown" as const, reason: "Check the local README draft before retrying." }
    : result === "applied" ? { to: "confirmed" as const, evidence: summary }
    : { to: "failed" as const, evidence: "The draft was not applied." };
  const settled = advanceEffect(opened, { ...ending, at: deps.now() });
  if (!settled.ok) throw new Error("The edit could not be settled.");
  upsertEffect(deps.db, settled.effect);
  if (result !== "applied") return failure(changed);
  const observation = await captureManagedDiff(tree, deps.now, signal);
  recordRun(deps.db, {
    runId, taskId, taskRevision: task.revision, executionNodeId: deps.nodeId,
    leaseEpoch: input.epoch, startedAt, endedAt: deps.now(), evidence: [observation],
  });
  if (observation.verdict !== "verified" || !observation.digest || !current()) {
    return failure("The draft was written. Review its files because the current diff could not be verified.");
  }
  return { kind: "file-diff" as const, summary, verified: true };
}
