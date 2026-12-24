import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  readmeGalleryResponseSchema, readmeReviewBindingSchema, readmeReviewResponseSchema, runRecordSchema, taskSummaryCardSchema,
  attachmentRefSchema, isTerminal, nodeIdSchema, principalIdSchema, taskIdSchema,
  type AttachmentRef, type GitObservationBinding, type Instant, type ReadmeGalleryResponse, type ReadmeReviewBinding, type ReadmeReviewResponse, type ReadmeUndoResponse,
} from "@clarkcant/contracts";
import {
  advanceResolving, applyTaskEvent, createTask, decideExecution, executionIntentOf, readExecutionPolicy, type TaskServiceDeps,
} from "@clarkcant/core";
import { checkReadmeDiff, CONTROLLED_CODE_TASK, managedRepositoryId } from "@clarkcant/project-work";
import { effectsForTask, getProject, getTask, oneRow, parseJson } from "@clarkcant/storage";

import { attachmentBytesMatch, readAttachmentBytes } from "./attachments.ts";
import { ownerHostText, ownerLocale } from "./host-text.ts";
import { readmeDraftFailureOf } from "./readme-draft-failure.ts";
import { currentReadmeSource, ownedReadmeSourcePath, plannedReadmeDraft } from "./readme-images-task.ts";
import { currentReadmeSelection, readmeImagesToAdd, readmeRequest, readmesOf, type ImageRequest } from "./readme-images-tool.ts";
import { readReadmeRecovery } from "./readme-recovery.ts";
import { readmeTexts } from "./readme-target.ts";
import type { NodeServices } from "./services.ts";
import { taskSettledText, type TaskSettledReason } from "./task-settled-text.ts";

type ReviewServices = Pick<NodeServices, "runtime" | "conductor" | "projects">;

/** Only the local host's completed image draft can issue a review pointer. No Git I/O at settlement. */
export function recordedDraft(deps: TaskServiceDeps, ownerPrincipalId: string, taskId: string, conversationId: string) {
  const { db, nodeId } = deps;
  const task = getTask(db, taskId);
  if (task?.state !== "succeeded" || task.executionNodeId !== nodeId || task.homeNodeId !== nodeId ||
    task.conversationId !== conversationId || task.origin?.kind !== "interactive" ||
    task.origin.principalId !== ownerPrincipalId || task.origin.turnOrigin !== "person") return;
  const request = task.origin.readmeImages;
  if (!request || task.origin.readmeUndo) return;
  const selection = readmeRequest(deps, conversationId, request.messageId, ownerPrincipalId);
  if (selection?.taskId !== taskId || selection.selection !== request.selection || selection.count !== request.count) return;
  const proof = verifiedReadmeRun(deps, taskId, request);
  if (!proof) return;
  const { run, effect, digest, endedAt } = proof;
  const binding = readmeReviewBindingSchema.safeParse({
    version: 1, conversationId, runId: run.runId, taskRevision: run.taskRevision, digest,
  });
  if (!binding.success) return;
  return { task, request, refs: selection.refs, run, binding: binding.data, endedAt, effect };
}

export function verifiedReadmeRun(
  { db, nodeId }: TaskServiceDeps, taskId: string, request: { repositoryId: string; head: string },
) {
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
  return { run, effect, digest: diff.digest, endedAt: run.endedAt };
}

function draftObservation(draft: NonNullable<ReturnType<typeof recordedDraft>>) {
  return {
    ...draft.binding, repositoryId: draft.request.repositoryId, baseSha: draft.request.head,
    headSha: draft.request.head, observedAt: draft.run.evidence[0]!.observedAt,
  };
}

export function readmeTaskCard(services: ReviewServices, taskId: string, conversationId: string) {
  const draft = recordedDraft(services.conductor, services.runtime.identity.ownerPrincipalId, taskId, conversationId);
  if (!draft) return;
  const { run, binding, endedAt, request } = draft;
  const copy = ownerHostText(services.runtime).tasks;
  const kept = request.count - readmeImagesToAdd(request, draft.refs).length;
  const card = taskSummaryCardSchema.safeParse({
    type: "task-summary-card", owner: "host", taskId, cardId: run.runId,
    goal: draftTitleOf(services, request),
    summary: copy.draftSummary(request.count - kept) + (kept ? " " + copy.draftKept(kept) : ""),
    outcome: "succeeded", evidence: "verified", durationMs: Date.parse(endedAt) - Date.parse(run.startedAt),
    changes: readmesOf(request).map(({ file }) => ({ target: file, kind: "modified" })), updatedAt: endedAt, readmeReview: binding,
  });
  return card.success ? card.data : undefined;
}

/** The host's sentences about a draft that changes anything but README.md alone. Those have their own words. */
export function otherReadmes(services: Pick<ReviewServices, "runtime">, request: ImageRequest) {
  const files = readmesOf(request).map(({ file }) => file);
  return isDeepStrictEqual(files, ["README.md"]) ? undefined : readmeTexts(ownerLocale(services.runtime), files);
}

/** The title of a draft's card, with its project: a person may have asked for two. */
function draftTitleOf(services: ReviewServices, request: ImageRequest): string {
  const title = otherReadmes(services, request)?.title ?? ownerHostText(services.runtime).tasks.draftTitle;
  const project = getProject(services.runtime.db, request.projectId);
  return project ? `${title} · ${project.name}` : title;
}

/** What a finished Undo of a README draft says it put back. */
export function readmeUndoneText(services: Pick<ReviewServices, "runtime">, taskId: string): string {
  const origin = getTask(services.runtime.db, taskId)?.origin;
  const request = origin?.kind === "interactive" ? origin.readmeImages : undefined;
  return (request && otherReadmes(services, request)?.undone) ?? ownerHostText(services.runtime).tasks.draftUndone;
}

/**
 * The card of a README draft that did not come to be, on the path a finished one takes.
 *
 * A finished draft is a card, so it is drawn wherever the person is, the Orb included. A failure told only as a line in
 * the chat would leave a person who asked by voice with "queued" as the last thing they heard of it.
 */
export function readmeFailedCard(services: ReviewServices, input: {
  taskId: string; conversationId: string; outcome: "failed" | "cancelled" | "uncertain"; message: string; reason?: TaskSettledReason; at: Instant;
}) {
  const { taskId, conversationId, outcome, at } = input;
  const task = getTask(services.runtime.db, taskId);
  if (task?.conversationId !== conversationId || task.origin?.kind !== "interactive" || !task.origin.readmeImages || task.origin.readmeUndo) return;
  const language = ownerLocale(services.runtime);
  const copy = ownerHostText(services.runtime).tasks;
  const known = outcome === "uncertain" ? "unconfirmed" : readmeDraftFailureOf(input.reason);
  // A reason with words of its own is written to follow a colon. Here it stands alone.
  const own = taskSettledText(input, language).trim();
  const { why, next } = known === undefined
    ? { why: own.charAt(0).toLocaleUpperCase(language) + own.slice(1) + (/[.!?]$/u.test(own) ? "" : "."), next: copy.draftAgain }
    : copy.draftFailed[known];
  const card = taskSummaryCardSchema.safeParse({
    type: "task-summary-card", owner: "host", taskId, cardId: services.conductor.newId("card"),
    goal: draftTitleOf(services, task.origin.readmeImages),
    summary: (otherReadmes(services, task.origin.readmeImages)?.notMade ?? copy.draftNotMade)(why, next),
    outcome: outcome === "uncertain" ? "not-verified" : outcome, evidence: "not-verified",
    durationMs: Math.max(0, Date.parse(at) - Date.parse(task.createdAt)), changes: [], updatedAt: at,
  });
  return card.success ? card.data : undefined;
}

export function draftLocationMessageId(taskId: string) {
  return "msg_" + createHash("sha256").update("readme-location:1:" + taskId).digest("hex");
}

export function readmeUndoId(taskId: string) {
  return taskIdSchema.parse("task_" + createHash("sha256").update("readme-undo:1:" + taskId).digest("hex"));
}

function reference(taskId: string, { runId, taskRevision, digest }: ReadmeReviewBinding) {
  return { version: 1 as const, taskId: taskIdSchema.parse(taskId), runId, taskRevision, digest };
}

// A second click or a lost response observes the same operation, even after its checkout is gone.
function previousUndo(services: ReviewServices, taskId: string, binding: ReadmeReviewBinding): ReadmeUndoResponse | undefined {
  const { db, identity: { nodeId, ownerPrincipalId } } = services.runtime;
  const undo = getTask(db, readmeUndoId(taskId));
  if (!undo) return;
  const unavailable = { status: "unavailable" } as const;
  if (undo.origin?.kind !== "interactive" || undo.origin.principalId !== ownerPrincipalId ||
    undo.origin.turnOrigin !== "person" || undo.homeNodeId !== nodeId || undo.executionNodeId !== nodeId ||
    undo.conversationId !== binding.conversationId || !isDeepStrictEqual(undo.origin.readmeUndo, reference(taskId, binding))) return unavailable;
  const [effect, other] = effectsForTask(db, undo.taskId);
  if (other || effect?.state === "unknown" || undo.state === "uncertain") return unavailable;
  if (!isTerminal(undo.state)) return { status: "undoing", digest: binding.digest };
  if (undo.state === "succeeded" && effect?.state === "confirmed" && effect.executorNodeId === nodeId &&
    effect.category === "local-write" && effect.capabilityRef === CONTROLLED_CODE_TASK.ref) {
    return { status: "undone", digest: binding.digest };
  }
  return unavailable;
}

function readableDraft({ runtime, conductor, projects }: ReviewServices, taskId: string, binding: ReadmeReviewBinding) {
  const draft = recordedDraft(conductor, runtime.identity.ownerPrincipalId, taskId, binding.conversationId);
  if (!draft || !isDeepStrictEqual(draft.binding, binding)) return;
  const decision = decideExecution({
    policy: readExecutionPolicy(conductor, runtime.identity.ownerPrincipalId),
    action: { kind: "effect", category: "read", operationDigest: binding.digest },
    intent: executionIntentOf(draft.task.origin),
  });
  if (decision.kind !== "execute") return;
  const repoPath = ownedReadmeSourcePath({ projects, dataDir: runtime.dataDir }, draft.task, draft.request, "review");
  if (managedRepositoryId(taskId, repoPath) !== draft.request.repositoryId) return;
  return { ...draft, repoPath };
}

/** Follow the original draft's policy and provenance even when only comparing hashes. */
export function readableDraftRepository(services: ReviewServices, taskId: string, binding: GitObservationBinding) {
  const { version, conversationId, runId, taskRevision, digest } = binding;
  const reference = { version, conversationId, runId, taskRevision, digest };
  const draft = readableDraft(services, taskId, reference);
  if (!draft || !isDeepStrictEqual(draftObservation(draft), binding) || previousUndo(services, taskId, reference)) return;
  return draft.repoPath;
}

/** How many files a draft writes beside its READMEs, and the pictures of the repository it only shows. */
function placedPictures(request: ImageRequest, refs: readonly AttachmentRef[] = []) {
  const kept = request.pictures?.flatMap((picture) => picture.kept ? [picture.path] : []) ?? [];
  return { kept, added: readmeImagesToAdd(request, refs).length - kept.length };
}

/** A fresh, private read each time. Neither patch text nor checkout paths enter the conversation. */
export async function reviewReadmeDraft(
  services: ReviewServices, taskId: string, binding: ReadmeReviewBinding, includeGitObservation = false,
): Promise<ReadmeReviewResponse> {
  const unavailable = { status: "unavailable" } as const;
  const { runtime, conductor, projects } = services;
  const host = { projects, dataDir: runtime.dataDir };
  try {
    const draft = readableDraft(services, taskId, binding);
    if (!draft) return unavailable;
    const pending = previousUndo(services, taskId, binding);
    if (pending && pending.status !== "unavailable") return pending;
    const { request, refs, run, repoPath } = draft;
    // The checkout can still be inspected when the original branch has moved or the owner has local edits.
    const checkpoint = readReadmeRecovery(runtime.db, taskId);
    const [result, sourceReady] = await Promise.all([
      checkReadmeDiff(run, {
        taskId, runId: binding.runId, taskRevision: binding.taskRevision,
        repoPath, worktreesDir: join(runtime.dataDir, "worktrees"),
      }, conductor.now, { readmes: readmesOf(request).map(({ file }) => file), kept: placedPictures(request).kept }),
      !pending && checkpoint?.effectId === draft.effect.effectId &&
        currentReadmeSource(host, draft.task, request, AbortSignal.timeout(10_000)).then(() => true, () => false),
    ]);
    if (result.status === "unavailable" || result.recorded.digest !== binding.digest) return unavailable;
    const sameDraft = () => {
      const current = readableDraft(services, taskId, binding);
      return current?.repoPath === repoPath && isDeepStrictEqual(current.request, request) && isDeepStrictEqual(current.refs, refs);
    };
    if (!sameDraft()) return unavailable;
    // Git can outlast the source lookup. Check the original bytes last, then recheck the
    // binding and grants before offering the single Undo, even if the checkout still matches.
    const hasImages = () => currentReadmeSelection(conductor, binding.conversationId, runtime.identity.ownerPrincipalId, refs);
    let eligible = false;
    if (result.status === "current" && sourceReady && hasImages()) {
      eligible = await attachmentBytesMatch(runtime.dataDir, refs, AbortSignal.timeout(10_000));
      if (!sameDraft()) return unavailable;
    }
    const settled = previousUndo(services, taskId, binding);
    if (settled && settled.status !== "unavailable") return settled;
    if (result.status === "stale") {
      // Keep the persisted card and the default response readable by older clients with strict decoders.
      return { status: "stale", digest: binding.digest,
        ...(includeGitObservation && !settled ? { gitObservation: draftObservation(draft) } : {}) };
    }
    if (result.files.length !== placedPictures(request, refs).added + readmesOf(request).length) return unavailable;
    const recovery = eligible && !settled && hasImages() ? readReadmeRecovery(runtime.db, taskId) : undefined;
    return readmeReviewResponseSchema.parse({
      status: "current", digest: binding.digest, baseSha: request.head,
      ...(recovery && isDeepStrictEqual(recovery, checkpoint) ? { undoAvailable: true } : {}),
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

/** Project only the host's original PNGs. A path in the Markdown is never an instruction to read a file. */
export async function previewReadmeDraft(
  services: ReviewServices, taskId: string, binding: ReadmeReviewBinding,
): Promise<ReadmeGalleryResponse> {
  const unavailable = { version: 1, status: "unavailable" } as const;
  const { db, dataDir, identity: { ownerPrincipalId: principalId } } = services.runtime;
  const { conversationId } = binding;
  try {
    const review = await reviewReadmeDraft(services, taskId, binding);
    if (review.status !== "current" || previousUndo(services, taskId, binding)) return unavailable;
    const draft = readableDraft(services, taskId, binding);
    const checkpoint = readReadmeRecovery(db, taskId);
    if (!draft || !checkpoint || checkpoint.effectId !== draft.effect.effectId) return unavailable;

    const { refs } = draft;
    if (!currentReadmeSelection(services.conductor, conversationId, principalId, refs)) return unavailable;
    // Apply already decoded these PNGs. Verify the exact bytes again and rebuild the same placement,
    // even if the original repository has since moved to another branch.
    const images: Parameters<typeof plannedReadmeDraft>[2][number][] = [];
    for (const ref of refs) {
      if (ref.kind !== "image" || ref.mime !== "image/png" || !attachmentRefSchema.safeParse(ref).success) return unavailable;
      const blob = readAttachmentBytes(dataDir, ref);
      if (!blob.ok) return unavailable;
      images.push({ ref, bytes: blob.bytes });
    }
    const files = review.card.files;
    // A draft made before more gallery names were known may use another folder. The reviewed files say which.
    const plan = [false, true].flatMap((earlier) => {
      try {
        return plannedReadmeDraft(draft.request, [checkpoint.before, ...checkpoint.rest ?? []], images, earlier);
      } catch {
        return [];
      }
    }).find((candidate) => isDeepStrictEqual(
      files.slice(candidate.documents.length).map(({ path }) => path), candidate.images.map(({ path }) => path)));
    if (!plan) return unavailable;
    const shown = new Map<string, Extract<ReadmeGalleryResponse, { status: "current" }>["images"][number]>();
    for (const [index, { file, shots }] of plan.documents.entries()) {
      const readme = files[index];
      const added = new Set(readme?.hunks.flatMap(({ lines }) => lines.filter((line) => line.kind === "add").map((line) => line.text)));
      if (readme?.path !== file || shots.some(({ line }) => !added.has(line))) return unavailable;
      for (const { path, alt, digest } of shots) {
        const { attachmentId, sha256, sizeBytes } = refs.find((ref) => ref.sha256 === digest)!;
        // The same picture in a second README has its own description there. The first one is enough to look at it.
        if (!shown.has(path)) shown.set(path, { path, alt, attachmentId, sha256, sizeBytes });
      }
    }
    return readmeGalleryResponseSchema.parse({ version: 1, status: "current", digest: review.digest, images: [...shown.values()] });
  } catch {
    return unavailable;
  }
}

/** A person can request one reversal. The dispatcher obtains its own lease and policy decision. */
export async function undoReadmeDraft(
  services: ReviewServices & Pick<NodeServices, "taskDispatch">, taskId: string, binding: ReadmeReviewBinding,
): Promise<ReadmeUndoResponse> {
  const unavailable = { status: "unavailable" } as const;
  const { conductor, taskDispatch, runtime: { identity: { ownerPrincipalId, nodeId } } } = services;
  try {
    const review = await reviewReadmeDraft(services, taskId, binding);
    if (review.status !== "current") return review;
    if (!review.undoAvailable || !taskDispatch) return unavailable;
    const prior = previousUndo(services, taskId, binding);
    if (prior) return prior;
    const draft = recordedDraft(conductor, ownerPrincipalId, taskId, binding.conversationId);
    if (!draft || !isDeepStrictEqual(draft.binding, binding) || !draft.task.resources ||
      !currentReadmeSelection(conductor, binding.conversationId, ownerPrincipalId, draft.refs)) return unavailable;
    const project = getProject(conductor.db, draft.request.projectId);
    if (!project) return unavailable;
    const id = readmeUndoId(taskId);
    createTask(conductor, {
      taskId: id, conversationId: binding.conversationId,
      goal: (otherReadmes(services, draft.request)?.undoGoal ?? ownerHostText(services.runtime).tasks.undoDraftGoal)(
        project.name, readmeImagesToAdd(draft.request, draft.refs).length),
      principal: { kind: "user", principalId: principalIdSchema.parse(ownerPrincipalId), nodeId: nodeIdSchema.parse(nodeId) },
      resources: draft.task.resources,
      origin: { kind: "interactive", principalId: ownerPrincipalId, turnOrigin: "person", readmeUndo: reference(taskId, binding) },
    });
    if (!applyTaskEvent(conductor, id, "resolve.start").ok ||
      !advanceResolving(conductor, id, { kind: "ready", executionNodeId: nodeId }).ok ||
      !applyTaskEvent(conductor, id, "dispatch.acknowledged").ok ||
      !taskDispatch.dispatch({ taskId: id, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: nodeId })) return unavailable;
    return { status: "undoing", digest: binding.digest };
  } catch {
    return unavailable;
  }
}
