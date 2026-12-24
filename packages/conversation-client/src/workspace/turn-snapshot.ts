import { TURN_SCENE_LIMITS, TURN_SCENE_VERSION, turnSnapshotSchema, turnThingRefSchema, type TurnLens, type TurnSnapshot, type TurnThing } from "@clarkcant/contracts";

import type { CanvasState } from "../canvas/canvas-state.ts";
import { visibleBounds, type SemanticBounds } from "../canvas/semantic-bounds.ts";

/**
 * What is on this screen now, and what was on it a moment ago.
 *
 * A sentence is about the screen as it was when the person began it, and the node learns when that was only afterwards.
 * So while the microphone is on, the page remembers what it showed for a few seconds: names, ids and places, never a
 * picture. Nothing is kept once the microphone is off, and nothing leaves the page until a sentence asks for it.
 */

/** Long enough for a slow recognizer, and no longer. */
const KEPT_MS = 20_000;
/** With no moment to go by, what is there now is only what was there if it has stood this long. */
const STILL_MS = 3_000;

export interface ScreenFacts {
  clientId: string;
  surface: TurnSnapshot["surface"];
  sceneId: string | null;
  sceneRevision: number | null;
  things: readonly SemanticBounds[];
  selection: readonly string[];
  focus: string | null;
  recent: readonly string[];
  pinned: readonly string[];
  /** The numbers that are up. */
  lens?: TurnLens | undefined;
}

const isRef = (ref: string): boolean => turnThingRefSchema.safeParse(ref).success;
const WHOLE = new Set(["item", "group", "widget", "artifact"]);

/** A screen as it is sent. A crowded one keeps its things, and what has a number, and leaves out rows of them. */
export function snapshotOf(facts: ScreenFacts): TurnSnapshot | null {
  const { things, selection, focus, recent, pinned, lens, ...where } = facts;
  const numbered = new Set(lens?.entries.map((entry) => entry.ref as string));
  const named = things.filter(({ ref }) => isRef(ref));
  const first = ({ ref, kind }: SemanticBounds): number => (numbered.has(ref) ? 0 : WHOLE.has(kind) ? 1 : 2);
  const kept = new Set([...named].sort((a, b) => first(a) - first(b)).slice(0, TURN_SCENE_LIMITS.things));
  const parsed = turnSnapshotSchema.safeParse({
    v: TURN_SCENE_VERSION,
    ...where,
    settled: true,
    things: named.filter((thing) => kept.has(thing)).map(({ ref, kind, label, itemId, revision, rect }) => ({
      ref,
      kind,
      label: label.slice(0, TURN_SCENE_LIMITS.labelChars),
      itemId,
      revision,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
    }) satisfies Record<keyof TurnThing, unknown>),
    selection: selection.filter(isRef).slice(0, TURN_SCENE_LIMITS.chosen),
    focus: focus !== null && isRef(focus) ? focus : null,
    recent: recent.filter(isRef).slice(0, TURN_SCENE_LIMITS.recent),
    pinned: pinned.filter(isRef).slice(0, TURN_SCENE_LIMITS.recent),
    ...(lens && { lens }),
  });
  return parsed.success ? parsed.data : null;
}

/** Where the canvas is drawn now: its list, or the space, which also holds an item opened from the list. A phone has its own list. */
export function canvasRoot(state: Pick<CanvasState, "space" | "store">): Element | null {
  const phone = document.querySelector("[data-phone-work]");
  if (phone !== null) return phone;
  const list = state.space === "list" && (state.store?.view.focusItemId ?? null) === null;
  return document.querySelector(list ? "[data-canvas-list]" : "[data-canvas-stage]");
}

/** The conversation as it is looked at: what has been said, and below it the widgets that are opened. */
export const chatRoot = (scroller: Element | null): Element | null => scroller?.closest(".cc-body") ?? scroller;

export interface ScreenSources {
  clientId: string;
  /** The canvas as it stands, or `undefined` while it is closed. */
  canvas: CanvasState | undefined;
  /** The conversation (`chatRoot`), which is what is looked at without the canvas. */
  chat: Element | null;
  /** The widget open on its own in the conversation. */
  shownInstanceId: string | undefined;
  /** Files on the message that is being written, by their stored ids. */
  attachmentIds: readonly string[];
  /** The numbers that are up, and what was chosen by them. */
  numbered?: { lens: TurnLens; chosen: readonly string[]; parts: readonly SemanticBounds[] } | undefined;
}

export function readScreen({ clientId, canvas, chat, shownInstanceId, attachmentIds, numbered }: ScreenSources): TurnSnapshot | null {
  const root = canvas === undefined ? chat : canvasRoot(canvas);
  const view = canvas?.store?.view;
  const scene = canvas?.store?.scene;
  const shown = shownInstanceId === undefined ? null : `widget:${shownInstanceId}`;
  const items = (ids: readonly string[]): string[] => ids.map((id) => `item:${id}`);
  return snapshotOf({
    clientId,
    surface: canvas === undefined ? "chat" : "canvas",
    sceneId: scene?.sceneId ?? null,
    sceneRevision: scene?.revision ?? null,
    things: root === null ? [] : [...visibleBounds(root), ...(numbered?.parts ?? [])],
    // What was chosen by number is what "these" means while the numbers are up.
    selection: numbered !== undefined && numbered.chosen.length > 0 ? numbered.chosen : items(view?.selection ?? []),
    focus: view?.focusItemId === null || view?.focusItemId === undefined ? shown : `item:${view.focusItemId}`,
    recent: items((canvas?.visits ?? []).map((visit) => visit.itemId)),
    pinned: attachmentIds.map((id) => `attachment:${id}`),
    lens: numbered?.lens,
  });
}

export interface ScreenMemory {
  /** What was seen at `at`. `since` is when it became so, when something on the page said that it changed. */
  add: (snapshot: TurnSnapshot, at: number, since?: number) => void;
  /** The screen at a moment, or the newest one when nobody knows the moment. */
  at: (time: number | null) => TurnSnapshot | null;
  clear: () => void;
}

export function createScreenMemory(): ScreenMemory {
  let seen: { from: number; until: number; key: string; snapshot: TurnSnapshot }[] = [];
  return {
    add(snapshot, at, since = at) {
      const last = seen.at(-1);
      const key = JSON.stringify(snapshot);
      if (last?.key === key) {
        last.until = at;
        return;
      }
      // Whoever said that it changed at `since` also says that until then nothing had.
      if (last !== undefined && since < at) last.until = Math.max(last.until, since);
      seen.push({ from: Math.max(since, last?.until ?? since), until: at, key, snapshot });
      seen = seen.filter((entry) => at - entry.until <= KEPT_MS);
    },
    at(time) {
      const last = seen.at(-1);
      if (last === undefined) return null;
      if (time === null) return { ...last.snapshot, settled: last.until - last.from >= STILL_MS };
      const index = seen.findLastIndex((entry) => entry.from <= time);
      const entry = seen[index];
      if (entry === undefined) return { ...(seen[0] ?? last).snapshot, settled: false };
      // Between two looks that differ, nobody saw which of them the person was looking at.
      return { ...entry.snapshot, settled: time <= entry.until || index === seen.length - 1 };
    },
    clear() {
      seen = [];
    },
  };
}
