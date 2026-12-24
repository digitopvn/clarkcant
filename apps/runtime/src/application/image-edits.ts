import { createHash } from "node:crypto";

import {
  IMAGE_EDIT_ALLOWANCE_PREFERENCE,
  type ImageEditDecision,
  type ImageEditReason,
  type ImageEditRequest,
  type ImageEditSetup,
  type ImageEditView,
  type Instant,
  imageEditAllowanceSchema,
  imageEditKeyConsumer,
  imageEditSecretName,
  insideRegion,
} from "@clarkcant/contracts";
import { decideExecution, readExecutionPolicy, readRegisteredPreference, recordEffectExecution } from "@clarkcant/core";
import {
  type ImageEditRecord,
  asJsonValue,
  blobStillReferenced,
  decideImageEdit,
  getAttachment,
  getEffect,
  getImageEdit,
  getSecretMetadata,
  insertImageEdit,
  listImageEdits,
  payloadDigest,
  providerRequestIdTaken,
  secretBackendFor,
  unsettledImageEdits,
  updateImageEdit,
} from "@clarkcant/storage";

import { readAttachmentBytes } from "../attachments.ts";
import { detectImageFormat, readBlob, removeBlob, writeBlob } from "../blobs.ts";
import { resolveUnknownEffectNotices } from "../effect-notices.ts";
import { createBflErase } from "../image-edits/bfl-erase.ts";
import type { ImageEditJob, ImageEditProvider, LookupOutcome, SubmitOutcome } from "../image-edits/provider.ts";
import { shownSizes } from "../image-edits/shown-size.ts";
import { createSecretBroker } from "../secret-broker.ts";
import type { NodeServices } from "../services.ts";
import { type OpenedActionEffect, openActionEffect, settleActionEffect, settleObservedEffect } from "./action-effects.ts";

/**
 * Photo edits an image service carries out, end to end.
 *
 * What this keeps true, whichever adapter does the work:
 *
 *   - **One submission per request.** The row and its effect are written before anything leaves, under an id the asking
 *     surface made. The same id again answers with what became of it. A node that stopped mid-request never sends it
 *     again when it starts: it asks the provider by the provider's own id, or says it cannot know.
 *   - **One exact input.** A request names the attached original and the edited version by digest, and both are checked
 *     here. The service only ever gets a PNG: for a picture of another kind that is a copy the asking page made of it, which
 *     has to be the size this very original is shown at, and the record says that it was a copy and of what. Nothing about the conversation — a task that finishes, a new message, whatever is on screen — is read when a
 *     result arrives, so nothing there can point it elsewhere.
 *   - **A result changes nothing.** It is kept beside the request until the person adopts or discards it. The original's
 *     bytes are only ever read.
 *   - **The owner allowed it once.** A send needs a key, the owner's allowance for this provider on the disclosure they
 *     read, and an execution policy that does not refuse it. While those stand there is no further question.
 *   - **A charge is not taken back.** Discarding, undoing or losing an answer never says that nothing was owed.
 */

export type ImageEditServices = Pick<NodeServices, "runtime" | "conductor" | "imageEditProvider" | "imageEditTiming">;

export interface ImageEditTiming {
  /** How long a submission's answer is waited for before its outcome is called unknown. */
  submitMs: number;
  /** How long one question about a request, with its download, may take. */
  lookupMs: number;
  /** How long a running request is asked about before the node stops and says it is still running. */
  giveUpMs: number;
  /** The first and the longest wait between two questions. */
  pollMs: readonly [number, number];
}

const TIMING: ImageEditTiming = { submitMs: 90_000, lookupMs: 60_000, giveUpMs: 5 * 60_000, pollMs: [500, 5_000] };
/** A provider can take a moment to know an id it just gave out. */
const NOT_FOUND_LIMIT = 3;
const CAPABILITY_REF = "clark.image-edit@1";
/** A paid request that also hands a picture to a company: a refusal of either kind of effect refuses it. */
const EFFECT_CATEGORIES = ["financial", "external-write"] as const;

export type ImageEditRefusal = { ok: false; status: 400 | 403 | 404 | 409; code: string; message: string };

function refuse(status: ImageEditRefusal["status"], code: string, message: string): ImageEditRefusal {
  return { ok: false, status, code, message };
}

const defaultProvider = createBflErase();

export function imageEditProviderOf(services: Pick<ImageEditServices, "imageEditProvider">): ImageEditProvider {
  return services.imageEditProvider ?? defaultProvider;
}

function timingOf(services: ImageEditServices): ImageEditTiming {
  return { ...TIMING, ...services.imageEditTiming };
}

function now(): Instant {
  return new Date().toISOString() as Instant;
}

function ownerOf(services: ImageEditServices): string {
  return services.runtime.identity.ownerPrincipalId;
}

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function keySaved(services: ImageEditServices, providerId: string): boolean {
  const { db } = services.runtime;
  const metadata = getSecretMetadata(db, ownerOf(services), imageEditSecretName(providerId));
  return metadata !== undefined && secretBackendFor(db, ownerOf(services), metadata.backend)?.has(metadata.backendRef) === true;
}

/** Runs a provider call with its key, which never leaves the callback, or says the key could not be used. */
async function withKey<T>(services: ImageEditServices, providerId: string, use: (key: string) => Promise<T>): Promise<T | undefined> {
  const used = createSecretBroker({ db: services.runtime.db, principalId: ownerOf(services), now }).withSecret(
    { name: imageEditSecretName(providerId), consumer: imageEditKeyConsumer(providerId), exposure: "http-header" },
    use,
  );
  return used.ok ? await used.result : undefined;
}

function policyFor(services: ImageEditServices, operationDigest: string) {
  const policy = readExecutionPolicy({ db: services.runtime.db, now }, ownerOf(services));
  const decisions = EFFECT_CATEGORIES.map((category) =>
    decideExecution({ policy, action: { kind: "effect", category, operationDigest }, intent: { kind: "interactive" } }));
  return { policy, denied: decisions.find((decision) => decision.kind === "deny") };
}

function isAllowed(services: ImageEditServices): boolean {
  const { id, boundary } = imageEditProviderOf(services).offer;
  const stored = readRegisteredPreference({ db: services.runtime.db, now }, { principalId: ownerOf(services), key: IMAGE_EDIT_ALLOWANCE_PREFERENCE });
  const allowance = imageEditAllowanceSchema.safeParse(stored?.value ?? null).data;
  return allowance?.provider === id && allowance.boundary === boundary;
}

/** What the host shows before anything is sent, and what still stands between the person and a send. */
export function imageEditSetup(services: ImageEditServices): ImageEditSetup {
  const { offer } = imageEditProviderOf(services);
  return {
    offer,
    keySaved: keySaved(services, offer.id),
    allowed: isAllowed(services),
    refused: policyFor(services, "image-edit").denied !== undefined,
  };
}

export function imageEditView(services: ImageEditServices, record: ImageEditRecord): ImageEditView {
  const { offer } = imageEditProviderOf(services);
  const { document } = record;
  const sameProvider = record.provider === offer.id;
  return {
    requestId: record.requestId,
    conversationId: record.conversationId as ImageEditView["conversationId"],
    provider: { id: record.provider, name: sameProvider ? offer.name : record.provider },
    state: record.state,
    decision: record.decision,
    source: document.source,
    inputDigest: record.inputDigest as ImageEditView["inputDigest"],
    region: document.region,
    ...(document.part === undefined ? {} : { part: document.part }),
    instruction: document.instruction,
    transformations: document.transformations,
    output: document.output,
    ...(record.providerRequestId === undefined ? {} : { providerRequestId: record.providerRequestId }),
    ...(record.result === undefined
      ? {}
      : { result: { digest: record.result.digest as ImageEditView["inputDigest"], sizeBytes: record.result.sizeBytes } }),
    ...(record.reason === undefined ? {} : { reason: record.reason }),
    charge: record.charge !== undefined
      ? { kind: "reported", ...record.charge }
      : { kind: record.state === "failed" && record.providerRequestId === undefined ? "none" : "possible" },
    canCheck: record.state === "unknown" && record.providerRequestId !== undefined && sameProvider,
    ...(document.retryOf === undefined ? {} : { retryOf: document.retryOf }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/** A request of the owner's, or nothing: another principal's id reads the same as one that does not exist. */
export function readImageEdit(services: ImageEditServices, requestId: string): ImageEditRecord | undefined {
  const record = getImageEdit(services.runtime.db, requestId);
  return record?.principalId === ownerOf(services) ? record : undefined;
}

export function readImageEdits(services: ImageEditServices, scope: { conversationId?: string; attachmentId?: string }): ImageEditView[] {
  return listImageEdits(services.runtime.db, { principalId: ownerOf(services), ...scope }).map((record) => imageEditView(services, record));
}

function decodePng(contentBase64: string): Uint8Array | undefined {
  const bytes = Buffer.from(contentBase64, "base64");
  // Buffer skips what it cannot decode; only text that encodes back to itself was base64 of exactly these bytes.
  return bytes.toString("base64") === contentBase64 ? bytes : undefined;
}

type CheckedRequest = { ok: true; job: ImageEditJob; filename: string } | ImageEditRefusal;

/** Every digest in the request, checked against the bytes it is about. */
function checkRequest(services: ImageEditServices, request: ImageEditRequest): CheckedRequest {
  const { runtime } = services;
  const { source, output, part, region } = request;
  const mismatch = (message: string) => refuse(409, "IMAGE_EDIT_SOURCE_MISMATCH", message);
  const attachment = getAttachment(runtime.db, source.attachmentId, ownerOf(services));
  if (attachment === undefined || attachment.conversationId !== request.conversationId) {
    return refuse(404, "ATTACHMENT_NOT_AVAILABLE", "that picture is not attached to this conversation");
  }
  if (attachment.sha256 !== source.digest) return mismatch("the picture named is not the one attached under that id");
  const original = readAttachmentBytes(runtime.dataDir, attachment);
  if (!original.ok) return mismatch("the attached original could not be read back as it was stored");
  const format = detectImageFormat(original.bytes);
  if (format?.mimeType !== (source.copy?.from ?? "image/png")) return mismatch("the attached original is another kind of picture than the request says");
  // A plain PNG is edited at its own size. What a browser had to read is copied at the size the browser shows.
  const sizes = source.copy === undefined ? [{ width: format.width ?? 0, height: format.height ?? 0 }] : shownSizes(original.bytes);
  const ofOriginal = (size: { width: number; height: number }): boolean => part === undefined
    ? size.width === output.width && size.height === output.height
    : insideRegion(part, { x: 0, y: 0, ...size });
  if (!sizes.some(ofOriginal)) return mismatch("the version sent is not the size of the attached original, or a part of it");
  const image = decodePng(request.input.contentBase64);
  const sentAs = image && detectImageFormat(image);
  if (image === undefined || sha256(image) !== request.input.digest || sentAs?.mimeType !== "image/png" ||
    sentAs.width !== output.width || sentAs.height !== output.height) {
    return mismatch("the edited version is not the PNG its digest and size describe");
  }
  const last = request.transformations.at(-1);
  if (last?.kind !== "adjust" || last.revisionId !== source.revisionId) {
    return mismatch("the steps do not end at the version that was sent");
  }
  // A version built on an earlier result must be built on one this node still holds, for this same picture.
  for (const step of request.transformations) {
    if (step.kind !== "provider-edit") continue;
    const earlier = readImageEdit(services, step.requestId);
    if (earlier?.attachmentId !== source.attachmentId || earlier.result === undefined) {
      return mismatch("the version was built on a result this node does not hold for this picture");
    }
  }
  return {
    ok: true,
    filename: attachment.filename,
    // The service knows only the picture it gets, so the marked area is counted from that picture's own corner.
    job: { image, region: part === undefined ? region : { ...region, x: region.x - part.x, y: region.y - part.y }, instruction: request.instruction, output },
  };
}

export type SubmitImageEditOutcome = { ok: true; edit: ImageEditView; created: boolean } | ImageEditRefusal;

/**
 * Send one edit, once.
 *
 * Everything that can refuse it is checked before the request is written down, and it is written down before it leaves.
 * Answers as soon as it is on record; the outcome is read with `readImageEdit`.
 */
export function submitImageEdit(services: ImageEditServices, request: ImageEditRequest): SubmitImageEditOutcome {
  const { db } = services.runtime;
  const provider = imageEditProviderOf(services);
  const { offer } = provider;
  const { input, ...named } = request;
  const requestDigest = payloadDigest(asJsonValue({ ...named, input: input.digest } as never));

  const existing = getImageEdit(db, request.requestId);
  if (existing !== undefined) {
    return existing.principalId === ownerOf(services) && existing.requestDigest === requestDigest
      ? { ok: true, edit: imageEditView(services, existing), created: false }
      : refuse(409, "IMAGE_EDIT_ID_REUSED", "that request id already stands for a different edit");
  }
  if (request.provider !== offer.id) {
    return refuse(409, "IMAGE_EDIT_PROVIDER_CHANGED", "this node now offers a different image service; read what it says before sending");
  }
  const checked = checkRequest(services, request);
  if (!checked.ok) return checked;
  if (request.output.width * request.output.height > offer.maxPixels) {
    return refuse(409, "IMAGE_EDIT_TOO_LARGE", `the service returns pictures of at most ${String(offer.maxPixels)} pixels, so this one would come back another size`);
  }

  const others = listImageEdits(db, { principalId: ownerOf(services), attachmentId: request.source.attachmentId });
  if (others.some((other) => other.decision === "open" && (other.state === "submitting" || other.state === "running"))) {
    return refuse(409, "IMAGE_EDIT_BUSY", "an edit of this picture is already being made");
  }
  const earlier = request.retryOf === undefined ? undefined : others.find((other) => other.requestId === request.retryOf);
  if (request.retryOf !== undefined) {
    // Once: another window can still show an edit that was already repeated here, and would pay for it a third time.
    const repeated = others.some((other) => other.document.retryOf === request.retryOf);
    if (earlier === undefined || repeated || (earlier.state !== "failed" && earlier.state !== "unknown")) {
      return refuse(409, "IMAGE_EDIT_RETRY_INVALID", "only an edit of this picture that failed or whose outcome is unknown can be sent again");
    }
  } else if (others.some((other) => other.decision === "open" && other.state === "unknown" && other.inputDigest === input.digest &&
    JSON.stringify(other.document.region) === JSON.stringify(request.region))) {
    return refuse(409, "IMAGE_EDIT_OUTCOME_UNKNOWN", "this same edit was sent before and its outcome is unknown; check it, or send it again on purpose");
  }

  if (!keySaved(services, offer.id)) return refuse(409, "IMAGE_EDIT_NO_KEY", `no key for ${offer.name} is saved on this node`);
  if (!isAllowed(services)) return refuse(409, "IMAGE_EDIT_NOT_ALLOWED", `sending photos to ${offer.company} has not been allowed on this node`);
  const { policy, denied } = policyFor(services, requestDigest);
  if (denied !== undefined) return refuse(403, "POLICY_REFUSED", denied.reason);

  const description = `Send ${request.source.copy === undefined ? "" : "a PNG copy of "}“${checked.filename}” to ${offer.name} (${offer.company}) to remove a marked object`;
  recordEffectExecution(
    { db, nodeId: services.runtime.identity.nodeId, now, newId: services.conductor.newId },
    {
      principalId: ownerOf(services),
      mode: policy.mode,
      decision: { kind: "execute", reason: "the owner allowed this image service and pressed to send this edit", audit: true },
      category: "financial",
      operationDigest: requestDigest,
      conversationId: request.conversationId,
      description,
      approvedBy: "person",
    },
  );
  const opened = openActionEffect(services, {
    conversationId: request.conversationId,
    principalId: ownerOf(services),
    capabilityRef: CAPABILITY_REF,
    args: { requestId: request.requestId, requestDigest },
    intent: description,
    effectCategory: "financial",
  });
  const at = now();
  const record: ImageEditRecord = {
    requestId: request.requestId,
    principalId: ownerOf(services),
    conversationId: request.conversationId,
    attachmentId: request.source.attachmentId,
    provider: offer.id,
    state: "submitting",
    decision: "open",
    requestDigest,
    inputDigest: input.digest,
    document: {
      source: { ...request.source, filename: checked.filename },
      region: request.region,
      ...(request.part === undefined ? {} : { part: request.part }),
      instruction: request.instruction,
      transformations: request.transformations,
      output: request.output,
      ...(request.retryOf === undefined ? {} : { retryOf: request.retryOf }),
    },
    effectId: opened.effect.effectId,
    createdAt: at,
    updatedAt: at,
  };
  try {
    insertImageEdit(db, record);
    // The repeated request answers for the earlier one from here, so the person is asked about one outcome, not two.
    if (earlier !== undefined) {
      decideImageEdit(db, { requestId: earlier.requestId, decision: "discarded", at });
      letGo(services, earlier);
    }
  } catch (cause) {
    settleActionEffect(services, opened, { kind: "not-sent", reason: "the request could not be kept" });
    throw cause;
  }
  track(services, record.requestId, send(services, provider, record, opened, checked.job));
  return { ok: true, edit: imageEditView(services, record), created: true };
}

/** The requests this process is waiting on, so a check never runs beside the wait it would repeat. */
const waiting = new WeakMap<object, Map<string, Promise<void>>>();

function waitingOn(services: ImageEditServices): Map<string, Promise<void>> {
  const known = waiting.get(services.runtime);
  if (known !== undefined) return known;
  const fresh = new Map<string, Promise<void>>();
  waiting.set(services.runtime, fresh);
  return fresh;
}

function track(services: ImageEditServices, requestId: string, work: Promise<void>): void {
  const map = waitingOn(services);
  const settled = work
    .catch((cause: unknown) => {
      // Never the request: it holds a picture.
      process.stderr.write(`image edit ${requestId}: ${cause instanceof Error ? cause.name : "failed"} while waiting for the service\n`);
      stranded(services, requestId);
    })
    .finally(() => { map.delete(requestId); });
  map.set(requestId, settled);
}

/**
 * This node failed while it waited, for example with no room to keep the picture. Nobody is waiting any more, so the edit
 * must not read as being worked on: with the service's id it can be asked about again, and the result is still there.
 */
function stranded(services: ImageEditServices, requestId: string): void {
  try {
    const record = getImageEdit(services.runtime.db, requestId);
    if (record?.state === "running") return losing(services, record, "lost-contact", "this node failed while it waited for the service");
    if (record?.state !== "submitting") return;
    updateImageEdit(services.runtime.db, { requestId, from: ["submitting"], state: "unknown", reason: "no-answer", at: now() });
  } catch {
    // The database is what failed. The row stays as it stands, which the next start looks into.
  }
}

/** Resolves when nothing is being waited for any more. For a node that is shutting down, and for tests. */
export async function imageEditsSettled(services: ImageEditServices): Promise<void> {
  await Promise.all(waitingOn(services).values());
}

async function send(
  services: ImageEditServices,
  provider: ImageEditProvider,
  record: ImageEditRecord,
  opened: OpenedActionEffect,
  job: ImageEditJob,
): Promise<void> {
  const { db } = services.runtime;
  const { requestId } = record;
  const outcome: SubmitOutcome | undefined = await withKey(services, record.provider, (key) =>
    provider.submit(job, { key, signal: AbortSignal.timeout(timingOf(services).submitMs) }));

  const unknown = (reason: ImageEditReason, detail: string): void => {
    updateImageEdit(db, { requestId, from: ["submitting"], state: "unknown", reason, at: now() });
    settleActionEffect(services, opened, { kind: "no-answer", stopped: false, reason: detail });
  };
  if (outcome === undefined || outcome.kind === "refused") {
    updateImageEdit(db, { requestId, from: ["submitting"], state: "failed", reason: outcome?.reason ?? "not-sent", at: now() });
    settleActionEffect(services, opened, { kind: "not-sent", reason: outcome?.detail ?? "the key was no longer available" });
    return;
  }
  if (outcome.kind === "unknown") return unknown("no-answer", outcome.detail);
  const { providerRequestId, pollUrl, charge } = outcome;
  if (providerRequestIdTaken(db, { provider: record.provider, providerRequestId, requestId })) {
    // Asking by this id would answer for the other request, whose picture is not this one.
    return unknown("id-reused", "the service answered with the id of an earlier request");
  }
  updateImageEdit(db, {
    requestId, from: ["submitting"], state: "running", providerRequestId, pollUrl, ...(charge === undefined ? {} : { charge }), at: now(),
  });
  await follow(services, provider, requestId);
}

/** Ask about an accepted request until it ends or the node has waited long enough. Never sends it. */
async function follow(services: ImageEditServices, provider: ImageEditProvider, requestId: string): Promise<void> {
  const timing = timingOf(services);
  const deadline = Date.now() + timing.giveUpMs;
  let wait = timing.pollMs[0];
  let missing = 0;
  for (;;) {
    const record = getImageEdit(services.runtime.db, requestId);
    if (record?.providerRequestId === undefined || record.pollUrl === undefined) return;
    const { providerRequestId, pollUrl } = record;
    const outcome: LookupOutcome | undefined = await withKey(services, record.provider, (key) =>
      provider.lookup({ providerRequestId, pollUrl }, { key, signal: AbortSignal.timeout(timing.lookupMs) }));
    missing = outcome?.kind === "not-found" ? missing + 1 : 0;
    if (outcome?.kind === "ready" || outcome?.kind === "failed") return finish(services, record, outcome);
    if (missing >= NOT_FOUND_LIMIT) return losing(services, record, "not-found", "the service no longer knows this request");
    if (outcome === undefined) return losing(services, record, "lost-contact", "the key was no longer available");
    if (Date.now() + wait >= deadline) {
      return outcome.kind === "unreachable"
        ? losing(services, record, "lost-contact", outcome.detail)
        : losing(services, record, "still-running", "the service was still working when the node stopped waiting");
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
    wait = Math.min(timing.pollMs[1], wait * 1.5);
  }
}

/** Stop waiting without an answer: the request keeps the provider's id, so it can be asked about again. */
function losing(services: ImageEditServices, record: ImageEditRecord, reason: ImageEditReason, detail: string): void {
  updateImageEdit(services.runtime.db, { requestId: record.requestId, from: ["running", "unknown"], state: "unknown", reason, at: now() });
  const effect = getEffect(services.runtime.db, record.effectId);
  if (effect?.state === "submitted") settleActionEffect(services, { taskId: effect.taskId, effect }, { kind: "no-answer", stopped: false, reason: detail });
}

/** The provider said how the request ended. Only a picture of the agreed size and type is a result. */
function finish(services: ImageEditServices, record: ImageEditRecord, outcome: Extract<LookupOutcome, { kind: "ready" | "failed" }>): void {
  const { db, dataDir } = services.runtime;
  const { requestId } = record;
  const charge = outcome.charge === undefined ? {} : { charge: outcome.charge };
  const from = ["running", "unknown"] as const;
  const fail = (reason: ImageEditReason): void => {
    updateImageEdit(db, { requestId, from, state: "failed", reason, ...charge, at: now() });
  };
  if (outcome.kind === "failed") {
    fail(outcome.reason);
  } else {
    const format = detectImageFormat(outcome.bytes);
    const { output } = record.document;
    if (format === undefined || format.mimeType !== output.mimeType) fail("unreadable-result");
    else if (format.width !== output.width || format.height !== output.height) fail("wrong-size");
    else if (getImageEdit(db, requestId)?.decision === "discarded") {
      // The person stopped waiting: the outcome is recorded, and bytes nobody asked for any more are not kept.
      updateImageEdit(db, { requestId, from, state: "ready", ...charge, at: now() });
    } else {
      const written = writeBlob({ dataDir, bytes: outcome.bytes, extension: "png" });
      updateImageEdit(db, {
        requestId, from, state: "ready", ...charge,
        result: { digest: written.digest, sizeBytes: outcome.bytes.byteLength, blobPath: written.blobPath },
        at: now(),
      });
    }
  }
  // The effect is the paid request, not whether its picture could be used: the provider carried it out or said it did not.
  const effect = getEffect(db, record.effectId);
  if (effect === undefined) return;
  const evidence = `${record.provider} request ${record.providerRequestId ?? ""}: ${outcome.kind === "ready" ? "finished" : outcome.detail}`;
  if (outcome.kind === "ready" && effect.state === "submitted") settleActionEffect(services, { taskId: effect.taskId, effect }, { kind: "answered", evidence });
  else settleObservedEffect(services, effect, { outcome: outcome.kind === "ready" ? "confirmed" : "failed", evidence, decidedBy: "image-edit-lookup" });
}

/** Ask the provider again what became of a request whose outcome is unknown. Never sends it. */
export function checkImageEdit(services: ImageEditServices, record: ImageEditRecord): { ok: true; edit: ImageEditView } | ImageEditRefusal {
  if (waitingOn(services).has(record.requestId)) return { ok: true, edit: imageEditView(services, record) };
  if (!imageEditView(services, record).canCheck) {
    return refuse(409, "IMAGE_EDIT_CANNOT_CHECK", "the service gave no id for this request, or its outcome is already known, so there is nothing to ask");
  }
  resume(services, record);
  return { ok: true, edit: imageEditView(services, readImageEdit(services, record.requestId) ?? record) };
}

function resume(services: ImageEditServices, record: ImageEditRecord): void {
  updateImageEdit(services.runtime.db, { requestId: record.requestId, from: ["unknown", "running"], state: "running", at: now() });
  track(services, record.requestId, follow(services, imageEditProviderOf(services), record.requestId));
}

/** The person is done with an edit, whatever became of it, so the inbox stops asking about it. The ledger keeps what it knows. */
function letGo(services: ImageEditServices, record: ImageEditRecord): void {
  const effect = getEffect(services.runtime.db, record.effectId);
  if (effect !== undefined) resolveUnknownEffectNotices(services, effect.taskId, now());
}

export type DecideImageEditOutcome = { ok: true; edit: ImageEditView } | ImageEditRefusal;

/**
 * Record what the person did with an outcome. Discarding a running edit stops the waiting on screen, not the service.
 * Only an adoption can be taken back to `open`: a discarded result is gone, and an exported one is already a file.
 */
export function decideOnImageEdit(
  services: ImageEditServices,
  record: ImageEditRecord,
  decision: ImageEditDecision,
): DecideImageEditOutcome {
  const { db, dataDir } = services.runtime;
  if (decision === "open" && record.decision !== "adopted" && record.decision !== "open") {
    return refuse(409, "IMAGE_EDIT_NOT_ADOPTED", "only an edit that is in use can be put back among the waiting results");
  }
  if (decision !== "discarded" && record.result === undefined) {
    return refuse(409, "IMAGE_EDIT_NO_RESULT", "there is no result to use");
  }
  const builtOn = decision === "discarded" && listImageEdits(db, { principalId: ownerOf(services), attachmentId: record.attachmentId, limit: 500 })
    .some((other) => other.decision !== "discarded" && other.document.transformations.some((step) => step.kind === "provider-edit" && step.requestId === record.requestId));
  if (builtOn) return refuse(409, "IMAGE_EDIT_IN_USE", "a later edit of this picture is built on this result");
  const released = decideImageEdit(db, { requestId: record.requestId, decision, at: now() });
  if (released.blobPath !== undefined && !blobStillReferenced(db, released.blobPath)) removeBlob({ dataDir, blobPath: released.blobPath });
  if (decision === "discarded") letGo(services, record);
  return { ok: true, edit: imageEditView(services, readImageEdit(services, record.requestId) ?? record) };
}

/** A result's bytes, checked against the digest they were kept under. */
export function readImageEditResult(services: ImageEditServices, record: ImageEditRecord): Uint8Array | undefined {
  if (record.result === undefined) return undefined;
  const blob = readBlob({ dataDir: services.runtime.dataDir, blobPath: record.result.blobPath });
  return blob.ok && sha256(blob.bytes) === record.result.digest ? blob.bytes : undefined;
}

/**
 * At start: look into every request the previous process left without an outcome, and send none of them.
 *
 * One the provider had answered for is asked about by the provider's id. One that was on its way when the node stopped
 * may or may not have arrived, and with no id there is nobody to ask, so it is unknown until the person decides.
 */
export function resumeImageEditsAtStart(services: ImageEditServices): { asked: number; unknown: number } {
  const provider = imageEditProviderOf(services);
  let asked = 0;
  let unknown = 0;
  for (const record of unsettledImageEdits(services.runtime.db)) {
    if (record.reason === "not-found") continue;
    if (record.providerRequestId !== undefined && record.provider === provider.offer.id && keySaved(services, record.provider)) {
      resume(services, record);
      asked += 1;
    } else if (record.state !== "unknown") {
      const reason = record.providerRequestId === undefined ? "interrupted" : "lost-contact";
      updateImageEdit(services.runtime.db, { requestId: record.requestId, from: [record.state], state: "unknown", reason, at: now() });
      unknown += 1;
    }
  }
  return { asked, unknown };
}
