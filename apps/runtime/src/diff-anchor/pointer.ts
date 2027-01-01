/**
 * The diff the person has open and the line of it they pointed at, one for each conversation.
 *
 * Held in memory and gone ten minutes after the open sheet last asked about it, with the process, or when the diff is
 * closed. Nothing a page sends is kept
 * as said: the node reads the patch of the named revision itself, through the same checks as opening it, and keeps the
 * line it finds there.
 */
import {
  DIFF_ANCHOR_LIMITS, findPatchLine, patchLinePlace, readPatch,
  type AnchoredDiffLine, type DiffAnchorHeard, type DiffAnchorRequest, type DiffAnchorResponse, type DiffAnchorState,
  type PatchFile, type PatchLine, type SelectedPatchRequest,
} from "@clarkcant/contracts";
import { latestMessages, type Database } from "@clarkcant/storage";

import { previewSelectedPatch } from "../git-observation.ts";
import type { NodeServices } from "../services.ts";

export type PointerHost = Pick<NodeServices, "runtime" | "conductor" | "projects">;

export interface HeldPointer {
  taskId: string;
  revision: SelectedPatchRequest;
  line?: AnchoredDiffLine;
  /** A request about the line that waits for the person's yes, and what was said back to ask for it. */
  pending?: { sentence: string; said: string; until: number };
  heard?: DiffAnchorHeard;
  until: number;
}

const POINTER_MS = 10 * 60_000;
const HELD_MAX = 100;

const shelves = new WeakMap<Database, Map<string, HeldPointer>>();
/** How many presses and closes each conversation has seen. */
const presses = new WeakMap<Database, Map<string, number>>();

/** Count one more, and say later whether it is still the latest: a slower read that began before it holds nothing. */
function press(db: Database, conversationId: string): () => boolean {
  let counts = presses.get(db);
  if (counts === undefined) presses.set(db, (counts = new Map()));
  const mine = (counts.get(conversationId) ?? 0) + 1;
  counts.set(conversationId, mine);
  return () => counts.get(conversationId) === mine;
}
function shelf(db: Database): Map<string, HeldPointer> {
  let found = shelves.get(db);
  if (found === undefined) shelves.set(db, (found = new Map()));
  return found;
}

export function heldPointer(services: Pick<PointerHost, "runtime">, conversationId: string, now = Date.now()): HeldPointer | undefined {
  const held = shelf(services.runtime.db).get(conversationId);
  return held !== undefined && held.until > now ? held : undefined;
}

export function dropPointer(services: Pick<PointerHost, "runtime">, conversationId: string): void {
  press(services.runtime.db, conversationId);
  shelf(services.runtime.db).delete(conversationId);
}

/**
 * Whether the read-back is still the last thing in the conversation. What was written after it, by whoever and however,
 * may ask something else, so a yes said then is not this question's.
 */
export function isStillAsked(services: Pick<PointerHost, "runtime">, conversationId: string, pending: { said: string }): boolean {
  const [last] = latestMessages(services.runtime.db, conversationId, 1);
  const block = last?.role === "assistant" ? last.blocks[0] : undefined;
  return block?.type === "text" && block.content === pending.said;
}

/**
 * The read-back a conversation was last asked with. It outlives the question: the sheet's No, closing the sheet, another
 * press or a Stop end the wait without writing anything, so the read-back can still be the last thing on the screen.
 */
const readBacks = new WeakMap<Database, Map<string, string>>();

export function noteReadBack(services: Pick<PointerHost, "runtime">, conversationId: string, said: string): void {
  let found = readBacks.get(services.runtime.db);
  if (found === undefined) readBacks.set(services.runtime.db, (found = new Map()));
  found.set(conversationId, said);
}

export function forgetReadBack(services: Pick<PointerHost, "runtime">, conversationId: string): void {
  readBacks.get(services.runtime.db)?.delete(conversationId);
}

/** Whether a read-back whose question is over is still the last thing in the conversation, so a yes would be to it. */
export function readBackStands(services: Pick<PointerHost, "runtime">, conversationId: string): boolean {
  const said = readBacks.get(services.runtime.db)?.get(conversationId);
  return said !== undefined && isStillAsked(services, conversationId, { said });
}

function endQuestion(held: HeldPointer): void {
  if (held.pending === undefined) return;
  delete held.pending;
  delete held.heard;
}

/**
 * Ends the wait for a yes where the last message does not show that it ended: a Stop, and a command or a card answer
 * that may write nothing.
 */
export function closeLineQuestion(services: Pick<PointerHost, "runtime">, conversationId: string): void {
  const held = heldPointer(services, conversationId);
  if (held !== undefined) endQuestion(held);
}

/** The emergency stop ends every conversation's wait. */
export function closeAllLineQuestions(services: Pick<PointerHost, "runtime">): void {
  for (const held of shelf(services.runtime.db).values()) endQuestion(held);
}

export function pointerState(services: Pick<PointerHost, "runtime">, conversationId: string): DiffAnchorState {
  const held = heldPointer(services, conversationId);
  // Only the open sheet asks, so "this line" keeps its line for as long as the sheet is on the screen.
  if (held !== undefined) held.until = Date.now() + POINTER_MS;
  let heard = held?.heard;
  // "Asking" only while an answer would still be taken for one.
  if (heard?.state === "asking") {
    if (held?.pending === undefined || !isStillAsked(services, conversationId, held.pending)) heard = undefined;
    else if (held.pending.until <= Date.now()) heard = { ...heard, state: "expired" };
  }
  return { ...(held?.line && { line: held.line }), ...(heard && { heard }) };
}

/** The line as it is kept and shown: the node's own words for it, bounded. */
export function anchoredLine(lineId: string, path: string, line: PatchLine): AnchoredDiffLine {
  return { lineId, path, ...patchLinePlace(line), kind: line.kind, text: line.text.slice(0, DIFF_ANCHOR_LIMITS.textChars) };
}

export type ReadRevision = { status: "available"; files: PatchFile[] } | { status: "changed" | "unavailable" };

/** The patch of exactly this revision, read now with the person's own access to it. */
export async function readRevision(services: PointerHost, taskId: string, revision: SelectedPatchRequest): Promise<ReadRevision> {
  const answer = await previewSelectedPatch(services, taskId, revision);
  if (answer.status === "available") return { status: "available", files: readPatch(answer.patch) };
  return { status: answer.status === "changed" ? "changed" : "unavailable" };
}

/**
 * Hold what the person has open, and the line they point at when they name one. A line that cannot be anchored drops
 * what was held before, so "this line" never falls back to one pointed at earlier.
 */
export async function pointAtLine(services: PointerHost, conversationId: string, request: DiffAnchorRequest): Promise<DiffAnchorResponse> {
  const { taskId, lineId, ...revision } = request;
  const latest = press(services.runtime.db, conversationId);
  const read = await readRevision(services, taskId, revision);
  // A later press, or closing the sheet, has the last word: nothing is kept for this one.
  if (!latest()) return { status: "watching" };
  if (read.status !== "available") {
    dropPointer(services, conversationId);
    return { status: read.status };
  }
  const found = lineId === undefined ? undefined : findPatchLine(read.files, revision.digest, lineId);
  if (lineId !== undefined && found === undefined) {
    dropPointer(services, conversationId);
    return { status: "no-line" };
  }
  const line = found === undefined ? undefined : anchoredLine(lineId as string, found.file.path, found.line);
  const held: HeldPointer = { taskId, revision, ...(line && { line }), until: Date.now() + POINTER_MS };
  const all = shelf(services.runtime.db);
  all.delete(conversationId);
  all.set(conversationId, held);
  for (const [id, other] of all) if (other.until <= Date.now() || all.size > HELD_MAX) all.delete(id);
  return line === undefined ? { status: "watching" } : { status: "anchored", line };
}
