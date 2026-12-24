import type { CanvasPlace, SceneItem, SceneItemContents, SceneSize } from "@clarkcant/contracts";

import type { SceneStoreState, TextStorage } from "../workspace/index.ts";
import type { CanvasVisit } from "./canvas-recents.ts";

/** What a person is writing in a note and has not finished: kept with the scene it was started from. */
export interface NoteDraft {
  text: string;
  baseRevision: number;
}

export type CanvasSpace = "map" | "list";
export type CanvasSheet = "search" | "review";

export interface CanvasState {
  /** Whether the person has the canvas on (`experience.canvas`). Off, nothing opens it and nothing offers to. */
  offered: boolean;
  open: boolean;
  /** Where the person wants it: beside the chat, or in its place. */
  place: CanvasPlace;
  /** Whether the window has room for both. Without it the canvas takes the chat's place, whatever was asked. */
  roomy: boolean;
  /** Widgets that are on the canvas and that the chat beside it is showing just now: each is drawn in one place only. */
  inChat: ReadonlySet<string>;
  /** The canvas laid out in space, or the same items one under another. */
  space: CanvasSpace;
  /** What dragging the empty canvas does: move it, or choose what is dragged over. */
  tool: "move" | "select";
  /** The size of the part of the window the canvas is drawn in. */
  area: SceneSize;
  /** `undefined` until the canvas is opened for the first time on this page. */
  store: SceneStoreState | undefined;
  contents: ReadonlyMap<string, SceneItemContents>;
  /** The items whose widget is running (`chooseLive`). */
  live: ReadonlySet<string>;
  visits: readonly CanvasVisit[];
  /** The item the arrow keys start from, and the one Tab goes to. */
  cursor: string | undefined;
  /** Whether each item shows its place in reading order, for choosing by number. */
  numbered: boolean;
  sheet: CanvasSheet | undefined;
  notes: ReadonlyMap<string, NoteDraft>;
  /** The name being changed, right where it is written. */
  renaming: { kind: "item" | "group"; id: string } | undefined;
  /** Counts moves of the camera made by a command, which are drawn as a movement; a gesture is followed as it is. */
  glides: number;
  /** What should take keyboard focus, because the person's own key press or click led there. `write`: its words do. */
  attention: { kind: "item" | "group"; id: string; count: number; write: boolean } | undefined;
  /** The last thing the canvas said it did. `undoable` when the press that takes it back is offered beside it. */
  said: { text: string; count: number; undoable: boolean; /** Something asked for did not happen; it stays until the next thing is said. */ failed: boolean } | undefined;
  /** Whether there is something of this screen's to undo. */
  undoable: boolean;
  /** Whether something that was taken back can be done again. */
  redoable: boolean;
  /** How many items the canvas held when this screen last saw it, known before it is opened. */
  known: number;
}

/** Whether the canvas and the chat are on screen together. */
export const isBeside = (state: Pick<CanvasState, "open" | "place" | "roomy">): boolean => state.open && state.place === "beside" && state.roomy;

/** Items drawn on their own: everything but the members of a folded group, whose pinned ones stay where they are. */
export function shownItems(items: readonly SceneItem[], collapsed: readonly string[]): SceneItem[] {
  if (collapsed.length === 0) return [...items];
  const folded = new Set(collapsed);
  return items.filter((item) => item.groupId === null || item.pinned || !folded.has(item.groupId));
}

/** A browser's storage, or one that forgets when the page goes, for a browser that refuses access to its own. */
export function storageOr(read: () => TextStorage | undefined): TextStorage {
  try {
    const storage = read();
    if (storage !== undefined) return storage;
  } catch {
    // Blocked: see above.
  }
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
}

export function readNotes(storage: TextStorage, key: string): Map<string, NoteDraft> {
  try {
    const raw = JSON.parse(storage.getItem(key) ?? "{}") as Record<string, { text?: unknown; baseRevision?: unknown }>;
    return new Map(
      Object.entries(raw).flatMap(([itemId, draft]) =>
        typeof draft.text === "string" && Number.isSafeInteger(draft.baseRevision)
          ? [[itemId, { text: draft.text, baseRevision: draft.baseRevision as number }] as const]
          : [],
      ),
    );
  } catch {
    return new Map();
  }
}

export function writeNotes(storage: TextStorage, key: string, notes: ReadonlyMap<string, NoteDraft>): void {
  try {
    if (notes.size === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(Object.fromEntries(notes)));
  } catch {
    // Full or blocked: the words are still on the page.
  }
}
