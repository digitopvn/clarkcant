import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  CODE_SYMBOL_KIND, CODING_AGENT_INPUTS_MAX, RESOURCE_REFERENCE_LIMITS, instantSchema, sameReference, useOfReference, workspaceClientIdSchema, conversationIdSchema,
  type AttachmentRef, type Instant, type ResourceReference, type ResourceRefusalCode,
} from "@clarkcant/contracts";
import type { PointedThing } from "@clarkcant/core";
import { getArtifact, getAttachment } from "@clarkcant/storage";

import { extensionForMimeType } from "../artifact-transfer.ts";
import { attachmentRefsForMessage, readAttachmentBytes } from "../attachments.ts";
import { blobPathForDigest, readBlob } from "../blobs.ts";
import { plainName } from "../delegated-inputs.ts";
import type { Runtime } from "../node.ts";
import { referenceLabel, type ResourceNow } from "../resource-readers.ts";
import { resourceReferencesOf } from "../resource-references.ts";
import { lookThroughText } from "../text-pieces.ts";
import type { CodingAgentWork } from "./task-scope.ts";

/**
 * What a person hands a coding agent along with their words: a file, a piece of text they selected, a picture, a function
 * they pointed at in their editor.
 *
 * It travels as references, never as places on this machine. A call may only take from what the person attached or
 * pointed at in the message being answered. Each reference is resolved when the work is asked for, so a refusal is an
 * answer, and again right before the agent starts, because a queue or an approval can come between.
 *
 * The agent then finds copies in a folder of this run's own inside its working copy: the one place it can read under
 * every setting and inside whatever the system holds it to, so nothing is opened up for it. The host takes that folder
 * away before it reads what the agent changed.
 */

export type AgentInput = NonNullable<CodingAgentWork["inputs"]>[number];
/** Why one thing could not be handed over. The first eight are the reference's own. */
export type InputProblem = ResourceRefusalCode | "SECRET" | "TOO_LARGE" | "NOT_PLACED";
export interface InputRefusal {
  label: string;
  why: InputProblem;
}

type NodeRuntime = Pick<Runtime, "db" | "identity" | "dataDir">;

/** The kinds this node can turn into a file for an agent to read. */
const READABLE = new Set(["attachment", "artifact", CODE_SYMBOL_KIND]);
/** The message itself is where an attachment was pointed at; it does not say which screen it was written on. */
const FROM_MESSAGE = workspaceClientIdSchema.parse("client_message");

const asInput = ({ handle, nodeId, revision, kind, label }: ResourceReference): AgentInput => ({ handle, nodeId, revision, kind, label });

export type ChosenInputs =
  | { ok: true; inputs: AgentInput[]; left: string[] }
  | { ok: false; refusal: InputRefusal }
  /** The call named something the person did not attach or point at in this message, or too much at once. */
  | { ok: false; refusal?: undefined; why: string };

/**
 * The references one call hands over, each allowed right now.
 *
 * `wanted` is what the call asked for, by the id of an attachment or the handle of a reference. Left out, it is all the
 * person's message carries that an agent can read; `left` names what else they pointed at.
 */
export function chooseInputs(runtime: NodeRuntime, input: {
  conversationId: string;
  messageId: string;
  principalId: string;
  /** What the turn bound besides attachments: references issued by this node, as they are, and names without one. */
  pointedAt: readonly PointedThing[];
  wanted: unknown;
  at: Instant;
}): ChosenInputs {
  const { conversationId, messageId, principalId, wanted, at } = input;
  const pointedAt = input.pointedAt.filter((one) => "handle" in one);
  const attached = attachmentRefsForMessage({ db: runtime.db, conversationId, messageId });
  const offered: (AttachmentRef | ResourceReference)[] = [
    ...attached, ...pointedAt.filter((one, index) => pointedAt.findIndex((other) => sameReference(one, other)) === index),
  ];
  const idOf = (one: AttachmentRef | ResourceReference): string => ("handle" in one ? one.handle : one.attachmentId);
  let chosen = offered;
  if (wanted !== undefined) {
    if (!Array.isArray(wanted)) return { ok: false, why: "inputs is a list of ids from this message." };
    chosen = [];
    for (const id of new Set<unknown>(wanted)) {
      const one = offered.find((candidate) => idOf(candidate) === id);
      if (one === undefined) {
        return { ok: false, why: "The person did not attach or point at one of those inputs in this message. Hand over only what they did, or ask them to attach it." };
      }
      chosen.push(one);
    }
  }
  const left = wanted === undefined ? input.pointedAt.flatMap((one) => ("handle" in one ? [] : [one.label])) : [];
  const inputs: AgentInput[] = [];
  for (const one of chosen) {
    const reference = "handle" in one ? one : attachmentReference(runtime, { attachment: one, conversationId, principalId, at });
    if (!("handle" in reference)) return { ok: false, refusal: reference };
    if (wanted === undefined && !READABLE.has(reference.kind)) {
      left.push(reference.label);
      continue;
    }
    const allowed = lookUp(runtime, principalId, reference, at);
    if ("why" in allowed) return { ok: false, refusal: allowed };
    inputs.push(asInput(reference));
  }
  if (inputs.length > CODING_AGENT_INPUTS_MAX) {
    return { ok: false, why: `One request can hand over ${String(CODING_AGENT_INPUTS_MAX)} things at most. Ask the person which matter.` };
  }
  return { ok: true, inputs, left };
}

/** An attachment of the person's message, as a reference to exactly the file they attached. */
function attachmentReference(runtime: NodeRuntime, input: {
  attachment: AttachmentRef; conversationId: string; principalId: string; at: Instant;
}): ResourceReference | InputRefusal {
  const { attachment, conversationId, principalId, at } = input;
  const label = referenceLabel(attachment.filename, "file");
  const issued = resourceReferencesOf(runtime).issue({
    principalId, at,
    request: {
      v: 1, clientId: FROM_MESSAGE, kind: "attachment", resourceId: attachment.attachmentId, revision: attachment.sha256, label,
      source: { surface: "chat", conversationId: conversationIdSchema.parse(conversationId) }, operations: ["read"],
      // Work can wait for a place or for the person's yes. What it hands over must not run out before that does.
      ttlMs: RESOURCE_REFERENCE_LIMITS.maxTtlMs,
    },
  });
  if (issued.ok) return issued.reference;
  return { label, why: issued.code === "RESOURCE_NOT_FOUND" ? "REFERENCE_GONE" : issued.code };
}

/** One reference as it stands now. Asked again at every use; the answer is never kept. */
function lookUp(runtime: NodeRuntime, principalId: string, input: AgentInput, at: Instant): { resourceId: string; copy?: ResourceNow["copy"] | undefined } | InputRefusal {
  const { label, kind } = input;
  const found = resourceReferencesOf(runtime).resolve({ principalId, use: useOfReference(input, "read"), at });
  if (!found.ok) return { label, why: found.code };
  if (found.reference.kind !== kind || !READABLE.has(kind)) return { label, why: "REFERENCE_KIND_UNSUPPORTED" };
  return found.now.sensitivity === "secret" ? { label, why: "SECRET" } : { resourceId: found.resourceId, copy: found.now.copy };
}

/** The first of these that may not be handed over now, and why. */
export function refusedInput(runtime: NodeRuntime, principalId: string, inputs: readonly AgentInput[], at: string): InputRefusal | undefined {
  for (const input of inputs) {
    const found = lookUp(runtime, principalId, input, instantSchema.parse(at));
    if ("why" in found) return found;
  }
  return undefined;
}

export interface ReadInput {
  label: string;
  /** What it is called in the agent's folder. */
  name: string;
  bytes: Uint8Array;
}

/** The bytes behind each reference, looked up at this moment and exactly the revision the person meant. */
export function readInputs(
  runtime: NodeRuntime, principalId: string, inputs: readonly AgentInput[], at: string,
): { ok: true; files: ReadInput[] } | { ok: false; refusal: InputRefusal } {
  const files: ReadInput[] = [];
  for (const [index, input] of inputs.entries()) {
    const { label } = input;
    const found = lookUp(runtime, principalId, input, instantSchema.parse(at));
    if ("why" in found) return { ok: false, refusal: found };
    // Code is where it was written, and what was just read there is exactly what was pointed at.
    const bytes = found.copy ? { name: found.copy.name, content: Buffer.from(found.copy.text) } : bytesOf(runtime, principalId, input, found.resourceId);
    if (bytes === undefined) return { ok: false, refusal: { label, why: "REFERENCE_GONE" } };
    files.push({ label, name: plainName(bytes.name, index), bytes: bytes.content });
  }
  return { ok: true, files };
}

/**
 * Why a file may not be handed over for what is in it, or undefined when nothing speaks against it.
 *
 * All of its text is read, and a text longer than can be read is refused. A picture or another file that is not text is
 * judged by its name alone. Ends early when `signal` does, and then says nothing about the file.
 */
export async function contentRefusal(
  { label, bytes }: ReadInput, mayBeSent: (text: string) => boolean, signal: AbortSignal,
): Promise<Extract<InputProblem, "SECRET" | "TOO_LARGE"> | undefined> {
  if (!mayBeSent(label)) return "SECRET";
  let held = false;
  const looked = await lookThroughText(bytes, (piece) => !(held = !mayBeSent(piece)), signal);
  return looked === "too-large" ? "TOO_LARGE" : held ? "SECRET" : undefined;
}

function bytesOf(
  { db, dataDir }: NodeRuntime, principalId: string, { kind, label, revision }: AgentInput, resourceId: string,
): { name: string; content: Uint8Array } | undefined {
  if (kind === "attachment") {
    const record = getAttachment(db, resourceId, principalId);
    const read = record && readAttachmentBytes(dataDir, record);
    return read?.ok === true && record !== undefined ? { name: record.filename, content: read.bytes } : undefined;
  }
  const made = getArtifact(db, resourceId);
  const blobPath = made && blobPathForDigest({ dataDir, digest: revision });
  const read = blobPath === undefined ? undefined : readBlob({ dataDir, blobPath });
  if (made === undefined || read?.ok !== true || `sha256:${createHash("sha256").update(read.bytes).digest("hex")}` !== revision) return undefined;
  const extension = extensionForMimeType(made.mimeType);
  return { name: label.toLowerCase().endsWith(`.${extension}`) || extension === "bin" ? label : `${label}.${extension}`, content: read.bytes };
}

const FOLDER = /^\.clark-inputs-[0-9a-f]{8}$/u;

/** The folder one run's inputs are in, named from the agent's own. */
export const inputsFolder = (runId: string): string => `.clark-inputs-${createHash("sha256").update(runId).digest("hex").slice(0, 8)}`;

/** Whether a path inside a copy is in such a folder: what was handed over is not work the agent did. */
export const isInInputsFolder = (path: string): boolean => FOLDER.test(path.split("/", 1)[0] ?? "");

export interface PlacedInputs {
  /** Take them away again. Answers whether nothing of them is left. */
  remove(): boolean;
}

/** Copy what was handed over into that folder of the agent's working copy. Throws when it cannot, and then leaves nothing. */
export function placeInputs(checkout: string, folder: string, files: readonly ReadInput[]): PlacedInputs {
  const path = join(checkout, folder);
  // Refuses to use one that is there already, and never writes through a link.
  mkdirSync(path, { mode: 0o700 });
  try {
    // Git passes over it, so an agent that commits its work commits none of this.
    writeFileSync(join(path, ".gitignore"), "*\n", { mode: 0o600, flag: "wx" });
    for (const file of files) writeFileSync(join(path, file.name), file.bytes, { mode: 0o600, flag: "wx" });
  } catch (cause) {
    takeAway(path);
    throw cause;
  }
  return { remove: () => takeAway(path) };
}

/** Remove what an interrupted run left in a working copy nobody works in now. */
export function removeLeftInputs(checkout: string): void {
  try {
    for (const name of readdirSync(checkout)) if (FOLDER.test(name)) takeAway(join(checkout, name));
  } catch {
    // The copy has gone, and what was in it with it.
  }
}

/** Never follows a link: an agent could have put one where the folder was. */
function takeAway(path: string): boolean {
  for (const again of [false, true]) {
    try {
      if (again && lstatSync(path).isDirectory()) chmodSync(path, 0o700);
      rmSync(path, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      // Looked at below.
    }
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return true;
  }
  return false;
}
