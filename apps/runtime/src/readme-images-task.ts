import { isDeepStrictEqual } from "node:util";

import { advanceEffect, type AttachmentRef, type EffectRecord, type TaskRecord } from "@clarkcant/contracts";
import {
  decideExecution, executionIntentOf, markEffectUnknown, prepareEffect, readExecutionPolicy, type TaskServiceDeps,
} from "@clarkcant/core";
import {
  CONTROLLED_CODE_TASK, inspectionGit, inspectReadmeSource, planReadmeDraft, prepareReadmeDraft, readmeImagesPresent,
  STAY_OUT_OF_SUBMODULES, type ManagedWorktree, type ReadmeDraftPlan,
} from "@clarkcant/project-work";
import { effectsForTask, getTask, recordRun, transaction, upsertEffect } from "@clarkcant/storage";

import { attachmentBytesMatch } from "./attachments.ts";
import { verifyProject, verifyProjectLocation, type ProjectFinderDeps } from "./project-finder.ts";
import {
  currentReadmeSelection, mayReadDraft, ownsReadmeProject, readmeDestination, readmeRequest, readmesOf, type ImageRequest,
} from "./readme-images-tool.ts";
import { README_DRAFT_FAILURES } from "./readme-draft-failure.ts";
import { recordReadmeRecovery } from "./readme-recovery.ts";
import { readmeTexts } from "./readme-target.ts";
import { readSelectedImages } from "./selected-images.ts";
import { recordShotsAccepted } from "./shot-measurements.ts";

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

/** Each README of the request as it is in the person's own checkout, in the order of the request. */
export async function currentReadmeSource(host: ImageDraftHost, task: TaskRecord, request: ImageRequest, signal: AbortSignal) {
  // A local-write approval can outlive the owner's permission to read the source.
  if (task.origin?.kind !== "interactive" || !mayReadDraft(host.projects, task.origin.principalId, task.taskId)) {
    throw new Error("Reading the README source is no longer allowed.");
  }
  const path = ownedReadmeSourcePath(host, task, request, "write");
  const texts: string[] = [];
  for (const { file } of readmesOf(request)) {
    const source = await inspectReadmeSource(path, task.taskId, signal, file);
    if (source.repositoryId !== request.repositoryId || source.head !== request.head || source.branch !== request.branch) {
      throw new Error("The selected checkout changed.");
    }
    texts.push(source.text);
  }
  return texts;
}

/** One answer for the draft, its review, its preview and its Undo, from the stored request and the original READMEs. */
export function plannedReadmeDraft(
  request: ImageRequest, originals: readonly string[], images: readonly { ref: AttachmentRef; bytes: Uint8Array }[],
  earlier = false,
): ReadmeDraftPlan {
  const readmes = readmesOf(request);
  if (originals.length !== readmes.length) throw new Error("The original README is missing.");
  return planReadmeDraft(readmes.map((readme, index) => ({ ...readme, before: originals[index]! })),
    images.map(({ ref, bytes }) => ({ filename: ref.filename, digest: ref.sha256, bytes })), request.pictures, earlier);
}

export interface DraftGrant {
  task: TaskRecord; deps: TaskServiceDeps; principalId: string;
  leaseId: string; epoch: number; signal: AbortSignal; granted: boolean;
}

type DraftAdmission = DraftGrant & { request: ImageRequest };

export function mayWriteDraft(input: DraftAdmission, operationDigest: string): boolean {
  const { task, request, deps, principalId } = input;
  if (!mayReadDraft(deps, principalId, task.taskId)) return false;
  const selected = readmeRequest(deps, task.conversationId, request.messageId, principalId);
  return selected?.taskId === task.taskId && selected.selection === request.selection && selected.count === request.count &&
    currentReadmeSelection(deps, task.conversationId, principalId, selected.refs) &&
    readmeDestination(deps, selected.text, selected.count) === request.projectId &&
    hasDraftGrant(input, operationDigest);
}

export function hasDraftGrant(input: DraftGrant, operationDigest: string): boolean {
  const { task, signal, deps, principalId } = input;
  const { taskId } = task;
  const live = getTask(deps.db, taskId);
  const decision = decideExecution({
    policy: readExecutionPolicy(deps, principalId),
    action: { kind: "effect", category: "local-write", operationDigest },
    intent: executionIntentOf(task.origin),
  });
  return (decision.kind === "execute" || (decision.kind === "ask" && input.granted)) &&
    !signal.aborted && live?.state === "running" && live.revision === task.revision &&
    live.executionNodeId === deps.nodeId && Boolean(deps.db.prepare(
      "SELECT 1 FROM leases WHERE lease_id=? AND holder_task_id=? AND epoch=? AND released_at IS NULL AND expires_at>?",
    ).get(input.leaseId, taskId, input.epoch, deps.now()));
}

/** Only the host writes reviewed bytes. Neither a worker shell nor a model receives the checkout or the blob store. */
export async function runReadmeImages(input: DraftAdmission & { host: ImageDraftHost; tree: ManagedWorktree; runId: string }) {
  const { host, task, tree, request, signal, deps, principalId } = input;
  const { conversationId } = task;
  const startedAt = deps.now();
  const failure = (summary: string) => ({ kind: "file-diff" as const, summary, verified: false });
  const { changed } = README_DRAFT_FAILURES;
  if (tree.repositoryId !== request.repositoryId || tree.baseSha !== request.head || tree.reused ||
    await inspectionGit(["rev-parse", "--verify", "HEAD"], tree.path, signal) !== request.head ||
    await inspectionGit(["status", "--porcelain", STAY_OUT_OF_SUBMODULES], tree.path, signal)) return failure(changed);
  if (!mayReadDraft(deps, principalId, task.taskId)) return failure(changed);
  const selection = await readSelectedImages({
    db: deps.db, nodeId: deps.nodeId, dataDir: host.dataDir, principalId, conversationId, messageId: request.messageId, signal,
  });
  if (!selection.ok) return failure(selection.reason);
  const originals = await currentReadmeSource(host, task, request, signal);
  const readmes = readmesOf(request);
  // The person was told which images stay as they are. Anything else in the README now is a different request.
  for (const [index, { file, present, beside }] of readmes.entries()) {
    const shown = await readmeImagesPresent(tree.path, request.head, originals[index]!, selection.images.map(({ ref }) => ref), signal,
      request.placement ? file : undefined);
    if (shown.size !== (present?.length ?? 0) || present?.some((digest) => !shown.has(digest)) ||
      [...shown.values()][0] !== beside) return failure(changed);
  }
  let plan: ReadmeDraftPlan;
  try {
    plan = plannedReadmeDraft(request, originals, selection.images);
  } catch {
    // The README holds markup the host does not place pictures in. Nothing about the pictures or the project is wrong.
    return failure(README_DRAFT_FAILURES.layout);
  }
  const draft = await prepareReadmeDraft(tree, plan, signal);
  const normalized = (text: string) => text.replaceAll("\r\n", "\n");
  if (draft.documents.some(({ before, after }, index) => normalized(before) !== normalized(originals[index]!) ||
    normalized(after) !== normalized(plan.documents[index]!.after))) return failure(changed);
  // The gallery checks the very same Markdown and image bytes on disk after Git returns.
  // Check the proposed render first, while an unreadable or hidden image can still stop the entire edit.
  const { verifyReadmeImages } = await import("@clarkcant/browser-playwright");
  let widths: readonly number[] = [];
  let replaced = 0;
  for (const [index, { after }] of draft.documents.entries()) {
    const planned = plan.documents[index]!;
    const shots = planned.shots.map(({ link, digest, bytes }) => ({ path: link, digest, bytes }));
    const preview = await verifyReadmeImages(after, shots, signal);
    if (!preview.ok) return failure(preview.reason === "unavailable"
      ? README_DRAFT_FAILURES.preview : README_DRAFT_FAILURES.layout);
    widths = preview.widths;
    // A picture that shows a page again takes the line of the earlier one, so fewer lines are there than were added.
    const kept = new Set(after.split(/\r?\n/));
    replaced += originals[index]!.split(/\r?\n/).filter((line) => (line.startsWith("![") || line.startsWith("<img ")) && !kept.has(line)).length;
  }
  const drawn = new Set(plan.documents.flatMap(({ shots }) => shots.map(({ digest }) => digest)));
  const swapped = replaced ? `${replaced} of them in place of an earlier picture of the same page; the earlier files stay. ` : "";
  const summary = `Added ${drawn.size} selected images to ${readmeTexts("en").files(readmes.map(({ file }) => file))} in the isolated task checkout. ${swapped}` +
    `The offline preview verified them at ${widths.join(" and ")} px. The source checkout is unchanged.`;
  const outcome = await changeReadmeDraft(input, {
    draft, startedAt, summary, operation: "apply",
    authorized: (digest) => mayWriteDraft(input, digest),
    checkInputs: async () => {
      const allowed = await currentReadmeSource(host, task, request, signal);
      return isDeepStrictEqual(allowed, originals) && mayReadDraft(deps, principalId, task.taskId) &&
        attachmentBytesMatch(host.dataDir, selection.images.map(({ ref }) => ref), signal);
    },
  });
  if (outcome.verified) {
    recordShotsAccepted(deps, { conversationId: task.conversationId, taskId: task.taskId, runId: input.runId }, [...drawn]);
  }
  return outcome;
}

export async function changeReadmeDraft(input: DraftGrant & { runId: string }, change: {
  draft: Awaited<ReturnType<typeof prepareReadmeDraft>>;
  operation: "apply" | "undo";
  startedAt: ReturnType<TaskServiceDeps["now"]>;
  summary: string;
  checkInputs: () => Promise<boolean>;
  authorized: (digest: string) => boolean;
}) {
  const { task, deps, signal, runId } = input;
  const { taskId } = task;
  const { draft, startedAt, summary, operation, authorized } = change;
  const changed = README_DRAFT_FAILURES.unconfirmed;
  const failure = () => ({ kind: "file-diff" as const, summary: changed, verified: false });
  let opened: EffectRecord | undefined;
  const result = await draft.change(operation, async (effect) => {
    return await change.checkInputs() && authorized(effect.digest);
  }, signal, (effect) => {
    opened = transaction(deps.db, () => {
      if (effectsForTask(deps.db, taskId).length || !authorized(effect.digest)) return;
      const prepared = prepareEffect(deps, {
        taskId, runId, executorNodeId: deps.nodeId, category: "local-write", capabilityRef: CONTROLLED_CODE_TASK.ref,
        intent: task.goal, operationDigest: effect.digest, externalSupportsDedup: false,
      });
      const submitted = advanceEffect(prepared, { to: "submitted", at: deps.now() });
      if (!submitted.ok) throw new Error("The edit could not be recorded.");
      upsertEffect(deps.db, submitted.effect);
      if (operation === "apply") recordReadmeRecovery(deps.db, submitted.effect, draft);
      return submitted.effect;
    });
    return opened !== undefined;
  });
  if (!opened) return failure();
  const done = result === (operation === "apply" ? "applied" : "undone");
  const ending = result === "unknown" ? { to: "unknown" as const, reason: "Check the local README draft before retrying." }
    : done ? { to: "confirmed" as const, evidence: summary }
    : { to: "failed" as const, evidence: changed };
  // Reconciliation needs the task's effect.unknown event. If it is already uncertain, still settle the ledger row below.
  if (ending.to === "unknown" && markEffectUnknown(deps, opened.effectId, ending.reason).ok) return failure();
  const settled = advanceEffect(opened, { ...ending, at: deps.now() });
  if (!settled.ok) throw new Error("The edit could not be settled.");
  transaction(deps.db, () => {
    upsertEffect(deps.db, settled.effect);
    if (done) recordRun(deps.db, {
      runId, taskId, taskRevision: task.revision, executionNodeId: deps.nodeId,
      leaseEpoch: input.epoch, startedAt, endedAt: deps.now(), evidence: [draft.observation],
    });
  });
  if (!done) return failure();
  return { kind: "file-diff" as const, summary, verified: true };
}
