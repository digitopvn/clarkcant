/**
 * The diff the person has open and the line of it they pointed at, one for each conversation.
 *
 * Held in memory and gone after ten minutes, with the process, or when the diff is closed. Nothing a page sends is kept
 * as said: the node reads the patch of the named revision itself, through the same checks as opening it, and keeps the
 * line it finds there.
 */
import {
  DIFF_ANCHOR_LIMITS, findPatchLine, patchLinePlace, readPatch,
  type AnchoredDiffLine, type DiffAnchorHeard, type DiffAnchorRequest, type DiffAnchorResponse, type DiffAnchorState,
  type PatchFile, type PatchLine, type SelectedPatchRequest,
} from "@clarkcant/contracts";
import type { Database } from "@clarkcant/storage";

import { previewSelectedPatch } from "../git-observation.ts";
import type { NodeServices } from "../services.ts";

export type PointerHost = Pick<NodeServices, "runtime" | "conductor" | "projects">;

export interface HeldPointer {
  taskId: string;
  revision: SelectedPatchRequest;
  line?: AnchoredDiffLine;
  /** A request about the line that waits for the person's yes. */
  pending?: { sentence: string; until: number };
  heard?: DiffAnchorHeard;
  until: number;
}

const POINTER_MS = 10 * 60_000;
const HELD_MAX = 100;

const shelves = new WeakMap<Database, Map<string, HeldPointer>>();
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
  shelf(services.runtime.db).delete(conversationId);
}

export function pointerState(services: Pick<PointerHost, "runtime">, conversationId: string): DiffAnchorState {
  const held = heldPointer(services, conversationId);
  let heard = held?.heard;
  // "Asking" only while an answer would still be taken for one.
  if (heard?.state === "asking") {
    if (held?.pending === undefined) heard = undefined;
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
  const read = await readRevision(services, taskId, revision);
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
