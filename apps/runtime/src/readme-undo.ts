import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { decideExecution, executionIntentOf, readExecutionPolicy } from "@clarkcant/core";
import {
  managedBaseSha, managedBranchFor, managedWorktreePath, resumeReadmeDraft,
} from "@clarkcant/project-work";

import { attachmentBytesMatch } from "./attachments.ts";
import {
  changeReadmeDraft, currentReadmeSource, hasDraftGrant, ownedReadmeSourcePath, plannedReadmeDraft, type DraftGrant, type ImageDraftHost,
} from "./readme-images-task.ts";
import { currentReadmeSelection, readmesOf } from "./readme-images-tool.ts";
import { readReadmeRecovery } from "./readme-recovery.ts";
import { readmeUndoId, recordedDraft } from "./readme-review.ts";
import { readmeTexts } from "./readme-target.ts";
import { readSelectedImages } from "./selected-images.ts";

/** Resolve only the original host's checkout. An Undo never creates a checkout or launches a worker. */
export async function runReadmeUndo(input: DraftGrant & { host: ImageDraftHost; runId: string }) {
  const { host, deps, task, signal, principalId } = input;
  const startedAt = deps.now();
  const undo = task.origin?.kind === "interactive" ? task.origin.readmeUndo : undefined;
  if (!undo || task.taskId !== readmeUndoId(undo.taskId)) throw new Error("Invalid Undo request.");
  const { taskId } = undo;
  const { conversationId } = task;
  const validate = () => {
    const draft = recordedDraft(deps, principalId, taskId, conversationId);
    if (!draft || !isDeepStrictEqual(draft.task.resources, task.resources) || draft.binding.runId !== undo.runId ||
      draft.binding.taskRevision !== undo.taskRevision || draft.binding.digest !== undo.digest) return;
    const read = decideExecution({
      policy: readExecutionPolicy(deps, principalId), intent: executionIntentOf(task.origin),
      action: { kind: "effect", category: "read", operationDigest: undo.digest },
    });
    if (read.kind !== "execute") return;
    const repoPath = ownedReadmeSourcePath(host, draft.task, draft.request, "write");
    const checkpoint = readReadmeRecovery(deps.db, taskId);
    if (!checkpoint || checkpoint.effectId !== draft.effect.effectId ||
      !currentReadmeSelection(deps, conversationId, principalId, draft.refs)) return;
    return { draft, repoPath, checkpoint };
  };
  const original = validate();
  if (!original) throw new Error("The original draft is no longer available.");
  const { repoPath, checkpoint, draft: { task: sourceTask, request, run } } = original;
  const root = join(host.dataDir, "worktrees");
  const baseSha = await managedBaseSha(root, taskId, repoPath);
  if (baseSha !== request.head) throw new Error("The original checkout has changed.");
  const tree = {
    taskId, repoPath, repositoryId: request.repositoryId, baseSha, reused: true,
    path: managedWorktreePath(root, taskId, repoPath), branch: managedBranchFor(taskId),
  };
  const selection = await readSelectedImages({
    db: deps.db, nodeId: deps.nodeId, dataDir: host.dataDir, principalId, conversationId, messageId: request.messageId, signal,
  });
  if (!selection.ok) throw new Error("The selected images are unavailable.");
  const source = await currentReadmeSource(host, sourceTask, request, signal);
  const resume = async (earlier: boolean) => {
    const plan = plannedReadmeDraft(request, source, selection.images, earlier);
    return resumeReadmeDraft(tree, plan, [checkpoint.before, ...checkpoint.rest ?? []], checkpoint.recoveryDigest, signal);
  };
  // The saved digest accepts only the placement the draft was really made with.
  const draft = await resume(false).catch(() => resume(true));
  if (await draft.reconcile(signal) !== "applied" || draft.observation.digest !== undo.digest ||
    draft.observation.ref !== run.evidence[0]?.ref) throw new Error("The draft has changed since review.");
  return changeReadmeDraft(input, {
    draft, startedAt, operation: "undo",
    summary: `Restored ${readmeTexts("en").files(readmesOf(request).map(({ file }) => file))} and removed the added images in the separate checkout. The source checkout is unchanged.`,
    authorized: (digest) => {
      const current = validate();
      return current?.repoPath === repoPath && isDeepStrictEqual(current.checkpoint, checkpoint) &&
        isDeepStrictEqual(current.draft.request, request) && hasDraftGrant(input, digest);
    },
    checkInputs: async () => {
      const current = await currentReadmeSource(host, sourceTask, request, signal);
      return isDeepStrictEqual(current, source) && attachmentBytesMatch(host.dataDir, selection.images.map(({ ref }) => ref), signal);
    },
  });
}
