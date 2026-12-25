import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

import {
  type DataClass,
  type DelegatedInput,
  type Instant,
  type MeshInput,
  type RouteRejectionCode,
  type TaskRecord,
  type TaskResource,
  DELEGATED_ARTIFACT_MAX_BYTES,
  DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES,
  dataClassOfText,
  dataClassRank,
  dataClassSchema,
  maxDataClass,
  mimeTypePermitted,
} from "@clarkcant/contracts";
import {
  type Database,
  type TaskArtifactState,
  getArtifact,
  getAttachment,
  getBrokerArtifact,
  getGrant,
  getPeer,
  getPeerAllowance,
  getTask,
  getTaskRoute,
  listExecutorTasksAwaitingInputs,
  listTaskArtifacts,
  receivedTaskArtifactById,
  settleReceivedTaskArtifact,
  tasksOfferingToPeer,
  upsertArtifact,
} from "@clarkcant/storage";

import { extensionForMimeType, fetchArtifactFromPeer } from "./artifact-transfer.ts";
import { blobPathForDigest, readBlob } from "./blobs.ts";
import { RECEIVABLE_MIME_PREFIXES } from "./delegated-artifacts.ts";
import type { MeshTexts } from "./mesh-texts.ts";
import type { NodeIdentity } from "./node.ts";
import { outboundPeerToken } from "./peers.ts";
import type { PlacedInputs } from "./task-dispatch.ts";
import type { InputProblem } from "./task-settled-text.ts";
import { lookThroughText } from "./text-pieces.ts";

/**
 * The files sent along with a task handed to a paired node.
 *
 * On the node the person is at, a file is named by its digest, so what is sent is the revision they chose and nothing
 * that replaced it since. Its bytes are read back and hashed, and its text is looked at, before anything is promised.
 * That node stays the file's source: it offers the file to one node, for one task, for a limited time, and stops
 * serving it the moment the grant the task went under is withdrawn.
 *
 * On the node that runs the task, the files are fetched after the hand-over is acknowledged. The task starts only when
 * every one of them is there and is, byte for byte, the one that was approved; if one is not, the task never runs and
 * the answer says why. What was taken in stays marked with the node it came from.
 */

/** Pictures sent along for a README. The work is read by its own words, whoever wrote them down. */
const forReadme = (goal: string, files: readonly { mimeType: string }[]): boolean =>
  /readme/iu.test(goal) && files.some(({ mimeType }) => mimeType.startsWith("image/"));

/**
 * What a task that brings pictures for a README works on: a checkout of its own, never the person's folder.
 *
 * A README drafted by this node itself is previewed at two widths and can be taken back once. Neither exists for one a
 * worker writes in a handed-over task, so that work stops at a draft nothing has applied. It takes less than a folder it
 * may change allows, so no one is asked for more; a folder Git does not keep has no such checkout, and the task says so.
 */
export function readmeDraftResources(goal: string, files: readonly { mimeType: string }[], resources: readonly TaskResource[]): TaskResource[] {
  if (!forReadme(goal, files)) return [...resources];
  return resources.map((resource) => (resource.kind === "folder" && resource.access === "write" ? { kind: "repository", path: resource.path } : resource));
}

/** Whether what this task made is such a draft. */
export function madeReadmeDraft(db: Database, task: TaskRecord): boolean {
  const route = getTaskRoute(db, task.taskId);
  const files = (route?.role === "executor" ? route.document.routing.inputs : route?.document.inputs) ?? [];
  return forReadme(task.goal, files) && task.resources?.some(({ kind }) => kind === "repository") === true;
}

/** How long the sending node serves a task's files: long enough for a node that sleeps for a night to fetch them. */
export const INPUTS_LIFETIME_MS = 24 * 60 * 60_000;

/* ------------------------------------------------------------------ *
 * The node the person is at
 * ------------------------------------------------------------------ */

interface HeldFile {
  name: string;
  digest: string;
  sizeBytes: number;
  mimeType: string;
  classification: DataClass;
}

/** A file this conversation holds: one attached to it, one made in it, or one a task of it brought back. */
function heldFile(deps: { db: Database; ownerPrincipalId: string }, conversationId: string, fileId: string): HeldFile | undefined {
  const attached = getAttachment(deps.db, fileId, deps.ownerPrincipalId);
  if (attached !== undefined) {
    if (attached.conversationId !== conversationId) return undefined;
    return { name: attached.filename, digest: attached.sha256, sizeBytes: attached.sizeBytes, mimeType: attached.mime, classification: "internal" };
  }
  const made = getBrokerArtifact(deps.db, fileId);
  if (made !== undefined) {
    // A file still being written has no revision to approve.
    if (made.conversationId !== conversationId || made.ownerPrincipalId !== deps.ownerPrincipalId || made.digest === undefined) return undefined;
    return { name: made.name, digest: made.digest, sizeBytes: made.sizeBytes, mimeType: made.mimeType, classification: "internal" };
  }
  const received = receivedTaskArtifactById(deps.db, fileId);
  if (received === undefined || getTask(deps.db, received.taskId)?.conversationId !== conversationId) return undefined;
  const classified = dataClassSchema.safeParse(getArtifact(deps.db, fileId)?.classification);
  return {
    name: received.name,
    digest: received.digest,
    sizeBytes: received.sizeBytes,
    mimeType: received.mimeType,
    // A class this node cannot read is taken as one that may not leave.
    classification: classified.success ? classified.data : "secret",
  };
}

/** The digest of a file of this conversation as it is now, which is the revision a question about it names. */
export function heldRevision(deps: { db: Database; ownerPrincipalId: string }, conversationId: string, fileId: string): string | undefined {
  return heldFile(deps, conversationId, fileId)?.digest;
}

export type ApprovedInputs =
  | { ok: true; inputs: DelegatedInput[]; dataClass: DataClass }
  | { ok: false; code: Extract<RouteRejectionCode, "ARTIFACT_CHANGED" | "DATA_CLASS" | "ONWARD_ROUTING">; message: string };

/**
 * The files a person chose to send, each checked to still be exactly the revision they chose and no more sensitive than
 * may leave this machine. Nothing is sent, and nothing is written. All of a file's text is read, with pauses, so what the
 * caller knew about the task before this has to be asked again after it.
 */
export async function approvedInputs(
  deps: { db: Database; dataDir: string; ownerPrincipalId: string; say: MeshTexts },
  conversationId: string,
  wanted: readonly MeshInput[],
): Promise<ApprovedInputs> {
  const inputs: DelegatedInput[] = [];
  let total = 0;
  for (const one of wanted) {
    const received = receivedTaskArtifactById(deps.db, one.artifactId);
    if (received !== undefined && getTask(deps.db, received.taskId)?.origin?.kind === "delegated") {
      // Another node sent this one here for a task of its own. It was approved for this machine, not for a third.
      return { ok: false, code: "ONWARD_ROUTING", message: deps.say.fileOnward(received.name) };
    }
    const file = heldFile(deps, conversationId, one.artifactId);
    if (file === undefined) return { ok: false, code: "ARTIFACT_CHANGED", message: deps.say.fileUnknown(one.artifactId) };
    const { name } = file;
    if (file.digest !== one.digest) return { ok: false, code: "ARTIFACT_CHANGED", message: deps.say.fileChanged(name) };
    if (!mimeTypePermitted(file.mimeType, RECEIVABLE_MIME_PREFIXES)) return { ok: false, code: "DATA_CLASS", message: deps.say.fileType(name) };
    total += file.sizeBytes;
    if (file.sizeBytes > DELEGATED_ARTIFACT_MAX_BYTES || total > DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES) {
      return { ok: false, code: "ARTIFACT_CHANGED", message: deps.say.fileTooLarge(name) };
    }
    const blobPath = blobPathForDigest({ dataDir: deps.dataDir, digest: file.digest });
    const blob = blobPath === undefined ? undefined : readBlob({ dataDir: deps.dataDir, blobPath });
    if (blob?.ok !== true || sha256(blob.bytes) !== file.digest || blob.bytes.byteLength !== file.sizeBytes) {
      return { ok: false, code: "ARTIFACT_CHANGED", message: deps.say.fileChanged(name) };
    }
    const content = await classOfContent(name, blob.bytes);
    if (content === undefined) return { ok: false, code: "DATA_CLASS", message: deps.say.fileUnchecked(name) };
    if (content === "secret") return { ok: false, code: "DATA_CLASS", message: deps.say.fileSecret(name) };
    const classification = maxDataClass([file.classification, content]);
    // What a paired node may be given at most, whatever its owner allows: a grant never names more.
    if (dataClassRank(classification) > dataClassRank("internal")) return { ok: false, code: "DATA_CLASS", message: deps.say.fileClass(name) };
    inputs.push({
      artifactId: one.artifactId,
      digest: file.digest,
      name: name.slice(0, 200),
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      classification,
      ...(one.placeIn === undefined ? {} : { placeIn: one.placeIn }),
    });
  }
  return { ok: true, inputs, dataClass: maxDataClass(inputs.map((input) => input.classification)) };
}

const sha256 = (bytes: Uint8Array): string => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/**
 * How sensitive a file is by its own text, all of it, or undefined when it is longer than can be read. A picture or
 * another binary file says nothing by its bytes. A name goes along with the file, so a key in it counts as well.
 */
async function classOfContent(name: string, bytes: Uint8Array): Promise<DataClass | undefined> {
  let found: DataClass = dataClassOfText(name) === "secret" ? "secret" : "public";
  const looked = await lookThroughText(bytes, (piece) => {
    found = maxDataClass([found, dataClassOfText(piece)]);
    return found !== "secret";
  });
  return looked === "too-large" ? undefined : found;
}

export type ServeDecision = { ok: true } | { ok: false; status: 403 | 404 | 410; code: string; message: string };

/**
 * Whether a peer may fetch the bytes of a digest from this node now.
 *
 * Asked at each transfer, not when the file was offered, so withdrawing what a task went under stops the next file even
 * though the offer was made. A file sent along with a task follows the grant it was approved under and the time it was
 * offered for; one a task here wrote follows what this node's owner allows that peer. A digest never offered to that
 * peer is not told apart from one this node does not hold.
 */
export function mayServe(db: Database, peerNodeId: string, digest: string, at: Instant): ServeDecision {
  let refused: ServeDecision = { ok: false, status: 404, code: "ARTIFACT_NOT_FOUND", message: "this node holds no artifact with that digest" };
  const now = Date.parse(at);
  for (const taskId of tasksOfferingToPeer(db, peerNodeId, digest)) {
    const route = getTaskRoute(db, taskId);
    const sent = route?.role === "home";
    const grant = sent ? (route.grantId === undefined ? undefined : getGrant(db, route.grantId)) : getPeerAllowance(db, peerNodeId)?.grant;
    const revoked = sent ? grant?.revokedAt !== undefined : getPeerAllowance(db, peerNodeId)?.revokedAt !== undefined;
    if (grant === undefined || revoked || (sent && grant.receiverNodeId !== peerNodeId)) {
      refused = { ok: false, status: 403, code: "GRANT_REVOKED", message: "what that file was offered under was withdrawn, so it is no longer served" };
      continue;
    }
    const until = sent ? route.document.inputsUntil : undefined;
    if (now >= Date.parse(grant.expiresAt) || (until !== undefined && now >= Date.parse(until))) {
      refused = { ok: false, status: 410, code: "GRANT_EXPIRED", message: "the time that file was offered for has run out" };
      continue;
    }
    return { ok: true };
  }
  return refused;
}

/* ------------------------------------------------------------------ *
 * The node that runs the task
 * ------------------------------------------------------------------ */

export interface InputIntakeDeps {
  db: Database;
  identity: Pick<NodeIdentity, "nodeId" | "localToken">;
  dataDir: string;
  now: () => Instant;
  newId: (prefix: string) => string;
  /** Every file is here as it was approved: run the task. */
  start: (taskId: string) => void;
  /** A file is not coming, or is not the one approved: the task does not run, and the node that sent it is told why. */
  fail: (taskId: string, failure: { code: RouteRejectionCode; message: string; file: string }) => void;
  fetchImpl?: typeof fetch;
}

/** Tasks whose files are being fetched, so two deliveries of one hand-over fetch them once. */
const collecting = new Set<string>();

/**
 * Fetch what a task waits for, and start it when it is all here.
 *
 * Safe to call again at any time: a file already here is not fetched twice, a task no longer waiting is left alone, and
 * a node that did not answer is asked again on the next call until the files are no longer offered.
 */
export async function collectInputs(deps: InputIntakeDeps, taskId: string): Promise<void> {
  const key = `${deps.identity.nodeId}:${taskId}`;
  if (collecting.has(key)) return;
  collecting.add(key);
  try {
    const route = getTaskRoute(deps.db, taskId);
    if (route?.role !== "executor") return;
    const { inputs, inputsUntil } = route.document.routing;
    const waiting = (): boolean => deps.db.isOpen && getTask(deps.db, taskId)?.state === "queued";
    if (inputs === undefined || inputsUntil === undefined || !waiting()) return;
    for (const file of listTaskArtifacts(deps.db, taskId, "received")) {
      if (file.state !== "accepted") continue;
      const failed = (code: RouteRejectionCode, message: string): void => {
        settleReceivedTaskArtifact(deps.db, { taskId, peerArtifactId: file.peerArtifactId, at: deps.now(), state: "failed", reason: message.slice(0, 500) });
        deps.fail(taskId, { code, message: `${file.name}: ${message}`, file: file.name });
      };
      const peer = getPeer(deps.db, file.peerNodeId);
      if (peer === undefined || peer.trustedAt === null || peer.revokedAt !== null) {
        failed("NODE_UNKNOWN", "the node that sent it is no longer paired with this one");
        return;
      }
      if (Date.parse(deps.now()) >= Date.parse(inputsUntil)) {
        failed("UNREACHABLE", "it did not arrive before the time it was offered for ran out");
        return;
      }
      const fetched = await fetchArtifactFromPeer({
        dataDir: deps.dataDir,
        endpoint: peer.endpoint,
        token: outboundPeerToken(deps.identity.localToken, file.peerNodeId),
        digest: file.digest,
        extension: extensionForMimeType(file.mimeType),
        maxBytes: file.sizeBytes,
        ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
      });
      // Stopped while the bytes were on their way: nothing more is taken in for it.
      if (!waiting()) return;
      if (!fetched.ok) {
        // Not answering is not an answer: the task goes on waiting, and the next pass asks again.
        if (fetched.code === "UNREACHABLE") return;
        const code: RouteRejectionCode =
          fetched.code !== "REFUSED" ? "ARTIFACT_CHANGED" : fetched.status === 403 ? "GRANT_REVOKED" : fetched.status === 410 ? "GRANT_EXPIRED" : "ARTIFACT_CHANGED";
        failed(code, fetched.message);
        return;
      }
      if (fetched.bytes !== file.sizeBytes) {
        failed("ARTIFACT_CHANGED", `it arrived as ${String(fetched.bytes)} bytes and was approved as ${String(file.sizeBytes)}`);
        return;
      }
      const at = deps.now();
      const artifactId = deps.newId("art");
      upsertArtifact(deps.db, {
        artifactId,
        digest: file.digest,
        sizeBytes: fetched.bytes,
        mimeType: file.mimeType,
        classification: inputs.find((input) => input.artifactId === file.peerArtifactId)?.classification ?? "internal",
        // The node that sent it stays its source; this is a copy.
        originNodeId: file.peerNodeId,
        blobPath: fetched.blobPath,
        createdAt: at,
      });
      settleReceivedTaskArtifact(deps.db, { taskId, peerArtifactId: file.peerArtifactId, at, state: "received", artifactId });
    }
    const states = listTaskArtifacts(deps.db, taskId, "received").map((file): TaskArtifactState => file.state);
    if (states.length === inputs.length && states.every((state) => state === "received") && waiting()) deps.start(taskId);
  } catch (cause) {
    process.stderr.write(`inputs: could not take in the files of task ${taskId} (${cause instanceof Error ? cause.message : String(cause)})\n`);
  } finally {
    collecting.delete(key);
  }
}

/** Go on with every task still waiting for its files: after a restart, and after each pass over the paired nodes. */
export function resumeInputs(deps: InputIntakeDeps): number {
  const waiting = listExecutorTasksAwaitingInputs(deps.db);
  for (const taskId of waiting) void collectInputs(deps, taskId);
  return waiting.length;
}

/** A disk counts the bytes of a name and Vietnamese letters take three, so both are held. What kind of file it is stays. */
function shortName(name: string): string {
  const fits = (one: string): boolean => one.length <= 100 && Buffer.byteLength(one) <= 200;
  if (fits(name)) return name;
  const extension = extname(name).length <= 10 ? extname(name) : "";
  const stem = [...name.slice(0, name.length - extension.length)];
  while (!fits(stem.join("") + extension)) stem.pop();
  return stem.join("") + extension;
}

/** A file's own name on this disk: the last part of the name it came with, kept plain. */
export function plainName(name: string, index: number): string {
  const cleaned = basename(name.replaceAll("\\", "/")).replace(/[^\p{L}\p{N}._ -]+/gu, "_").replace(/^[.\s]+/u, "");
  return `${String(index + 1)}-${cleaned === "" ? `file${extname(name).slice(0, 10)}` : shortName(cleaned)}`;
}

/**
 * Put a task's files where its worker finds them: each one read back and checked once more, copied into a folder of the
 * task's own to be read, and those meant for the project copied there too.
 *
 * In a checkout made for the task a file replaces what was there, which the checkout's own history keeps. In a folder
 * of the person's nothing is replaced: a file already there with other contents stops the task before it starts. A file
 * already there with these contents is left as it is, so running the same task again changes nothing.
 */
export function placeInputs(
  deps: { db: Database; dataDir: string },
  input: { taskId: string; writable: readonly string[]; checkouts: readonly string[] },
): PlacedInputs | undefined {
  const route = getTaskRoute(deps.db, input.taskId);
  // A task that stayed on the node it was asked for on finds its files here already; one handed over waited for them.
  const wanted = route?.role === "executor" ? route.document.routing.inputs : route?.document.inputs;
  if (route === undefined || wanted === undefined || wanted.length === 0) return undefined;
  const folder = join(deps.dataDir, "task-inputs", input.taskId);
  const release = (): void => {
    try {
      rmSync(folder, { recursive: true, force: true });
    } catch {
      // Copies of files this node also holds; the next run of the task writes over them.
    }
  };
  const refuse = (detail: string, problem?: { why: InputProblem; file: string }): PlacedInputs => {
    release();
    return { ok: false, detail, ...problem };
  };
  try {
    const held = listTaskArtifacts(deps.db, input.taskId, "received");
    const placements: { from: string; to: string; bytes: Uint8Array }[] = [];
    const lines: string[] = [];
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    for (const [index, file] of wanted.entries()) {
      const arrived = route.role === "home" || held.some((one) => one.peerArtifactId === file.artifactId && one.state === "received");
      const blobPath = arrived ? blobPathForDigest({ dataDir: deps.dataDir, digest: file.digest }) : undefined;
      const blob = blobPath === undefined ? undefined : readBlob({ dataDir: deps.dataDir, blobPath });
      if (blob?.ok !== true || sha256(blob.bytes) !== file.digest) return refuse(`${file.name} is not here as it was approved`, { why: "not-here", file: file.name });
      const copy = join(folder, plainName(file.name, index));
      writeFileSync(copy, blob.bytes, { mode: 0o600 });
      if (file.placeIn === undefined) {
        lines.push(`- ${copy}`);
        continue;
      }
      const root = input.writable[0];
      if (root === undefined) return refuse(`${file.name} is meant for a folder this task may not change`, { why: "no-folder", file: file.name });
      const target = targetInside(root, file.placeIn);
      if (target === undefined) return refuse(`${file.placeIn} leads outside the folder this task may change`, { why: "outside", file: file.placeIn });
      const existing = existsSync(target) ? lstatSync(target) : undefined;
      if (existing !== undefined && !existing.isFile()) return refuse(`${file.placeIn} is not a file`, { why: "not-a-file", file: file.placeIn });
      const same = existing !== undefined && sha256(readFileSync(target)) === file.digest;
      if (existing !== undefined && !same && !input.checkouts.includes(root)) {
        return refuse(`${file.placeIn} already holds something else, and nothing there is replaced`, { why: "occupied", file: file.placeIn });
      }
      if (!same) placements.push({ from: copy, to: target, bytes: blob.bytes });
      lines.push(`- ${target}`);
    }
    // Every file was looked at before the first is written, so a refusal leaves the project as it was.
    for (const placement of placements) {
      mkdirSync(dirname(placement.to), { recursive: true });
      copyFileSync(placement.from, placement.to);
    }
    return { ok: true, read: [folder], note: `Files sent with this task, already in place:\n${lines.join("\n")}`, release };
  } catch (cause) {
    return refuse(cause instanceof Error ? cause.message : String(cause));
  }
}

/** Where a relative path lands under a root, or nothing when a link on the way would take it out of there. */
function targetInside(root: string, placeIn: string): string | undefined {
  const base = realpathSync(root);
  const target = resolve(base, placeIn);
  let nearest = dirname(target);
  while (!existsSync(nearest)) nearest = dirname(nearest);
  const inside = relative(base, realpathSync(nearest));
  if (inside === ".." || inside.startsWith(`..${sep}`)) return undefined;
  return target;
}
