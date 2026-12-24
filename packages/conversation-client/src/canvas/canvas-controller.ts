import {
  DEFAULT_SCENE_VIEW,
  WORKSPACE_LIMITS,
  recallSceneItems,
  type CanvasPlace,
  type SceneConflict,
  type SceneConflictChoice,
  type SceneEdit,
  type SceneItem,
  type SceneItemId,
  type ScenePoint,
  type SceneSize,
  type SceneTarget,
  type WorkspaceClientId,
} from "@clarkcant/contracts";

import type { MessageKey } from "../i18n/messages.ts";
import {
  createSceneStore,
  newSceneGroupId,
  newSceneItemId,
  webSceneDraftStorage,
  type SceneDispatch,
  type SceneResolutionResult,
  type SceneStore,
  type TextStorage,
  type VisibleScene,
  type WorkspaceApi,
} from "../workspace/index.ts";
import { COMPOSED } from "../saved-tools/newest-composed.ts";
import { LAYOUT_GAP, freePlace, tidyLayout } from "./auto-layout.ts";
import type { CanvasIntent } from "./canvas-intent.ts";
import { readVisits, withVisit, writeVisits } from "./canvas-recents.ts";
import { thingKey, type CanvasResult, type CanvasThing } from "./canvas-results.ts";
import { isBeside, readNotes, shownItems, writeNotes, type CanvasSheet, type CanvasSpace, type CanvasState } from "./canvas-state.ts";
import { boundsOf, clampZoom, fitCamera, rectOf, revealCamera, zoomAbout, type Camera } from "./geometry.ts";
import { groupBoxes } from "./group-boxes.ts";
import { firstWords, groupTitle, itemTitle, recallCandidates } from "./item-names.ts";
import { chooseLive } from "./live-budget.ts";
import { readingRuns } from "./reading-runs.ts";
import { inOrder, selectFromWords } from "./selection.ts";

const KEY = {
  open: "clarkcant.canvas.open",
  space: "clarkcant.canvas.space",
  notes: "clarkcant.canvas.notes",
  drafts: "clarkcant.canvas.drafts",
  visits: "clarkcant.canvas.visits",
  known: "clarkcant.canvas.known",
  off: "clarkcant.canvas.off",
  place: "clarkcant.canvas.place",
} as const;

/** Small enough to still be itself, on any item. */
export const SMALLEST_ITEM: SceneSize = { width: 180, height: 96 };
const NOTE_SIZE: SceneSize = { width: 280, height: 200 };
const CARD_SIZE: SceneSize = { width: 320, height: 160 };
/** How large something is put down when where it came from says nothing about its size. */
const SIZES: Readonly<Record<CanvasThing["kind"], SceneSize>> = {
  widget: { width: 480, height: 360 },
  artifact: { width: 320, height: 240 },
  task: CARD_SIZE,
  "background-work": CARD_SIZE,
  conversation: CARD_SIZE,
};
const UNDO_MAX = 50;
/** Room kept free above a fitted view, where the toolbar floats. */
const FIT_MARGIN = 40;
/** The tools over the top edge and the zoom over the bottom one (`.cc-canvas-bar`, `.cc-canvas-foot`), with their distance to it. */
const COVERED = { top: 60, bottom: 52 } as const;

export interface CanvasControllerDeps {
  api: WorkspaceApi;
  clientId: WorkspaceClientId;
  /** This tab's storage: whether the canvas is open, and words still being written. */
  tab: TextStorage;
  /** This device's storage: changes not yet sent, what was in front of the person lately, and where the canvas opens. */
  device: TextStorage;
  /** The words of the person's language now; it can change while the canvas is open. */
  text: () => (key: MessageKey) => string;
  /** The newest result of the conversation on screen, for "put this on the canvas". */
  latestResult: () => CanvasResult | undefined;
  /** The item whose widget the keyboard is in now. */
  held?: () => string | undefined;
  /** Whether chat and canvas share this screen until the person says otherwise, where there is room for both. */
  sideBySide?: boolean;
  now?: () => Date;
}

type Undo = { kind: "layout" | "edit" | "selection"; run: () => boolean };

const fill = (sentence: string, values: Readonly<Record<string, string | number>>): string =>
  sentence.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));

const samePoint = (a: ScenePoint, b: ScenePoint): boolean => a.x === b.x && a.y === b.y;
const sameSize = (a: SceneSize, b: SceneSize): boolean => a.width === b.width && a.height === b.height;
const within = (value: number, least: number, most: number): number => Math.round(Math.min(most, Math.max(least, value)));
const placeAt = (point: ScenePoint): ScenePoint => ({ x: within(point.x, -1_000_000, 1_000_000), y: within(point.y, -1_000_000, 1_000_000) });
const sizeAt = (size: SceneSize): SceneSize => ({
  width: within(size.width, SMALLEST_ITEM.width, 20_000),
  height: within(size.height, SMALLEST_ITEM.height, 20_000),
});
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((entry) => b.has(entry));

/**
 * What the canvas does, whichever way it was asked: a drag, a key, a button in the list, a typed line or a spoken one.
 *
 * It holds what one screen knows (where it looks, what it chose, what it can undo) beside the scene the node keeps, and
 * it draws nothing. Every change to the scene is one edit, sent when a gesture ends, and every one of them can be taken
 * back here for as long as nobody else has changed the same thing since.
 */
export function createCanvasController(deps: CanvasControllerDeps) {
  const { api, tab, device } = deps;
  const now = deps.now ?? (() => new Date());
  const t = (key: MessageKey): string => deps.text()(key);
  const listeners = new Set<() => void>();

  let store: SceneStore | undefined;
  let undos: Undo[] = [];
  /** The step the last typed action made, until the next one: what "à nhầm, ảnh núi" takes back. */
  let lastAsked: Undo | undefined;
  let looked = false;
  let describing = false;
  let describeAgain = false;
  let describedIds = "";
  let closed = false;
  const kept = Number(read(device, KEY.known) ?? 0);
  let state: CanvasState = {
    // What the node last said, so a canvas that is off is not offered for a moment on every load.
    offered: read(device, KEY.off) !== "true",
    open: false,
    place: (read(device, KEY.place) ?? (deps.sideBySide === true ? "beside" : "instead")) === "beside" ? "beside" : "instead",
    roomy: false,
    inChat: new Set(),
    space: read(tab, KEY.space) === "list" ? "list" : "map",
    tool: "move",
    area: { width: 0, height: 0 },
    store: undefined,
    contents: new Map(),
    live: new Set(),
    visits: readVisits(device, KEY.visits),
    cursor: undefined,
    numbered: false,
    sheet: undefined,
    notes: readNotes(tab, KEY.notes),
    renaming: undefined,
    glides: 0,
    attention: undefined,
    said: undefined,
    undoable: false,
    known: Number.isSafeInteger(kept) && kept > 0 ? kept : 0,
  };
  /** The items the person went to, oldest first. Starts as what this screen remembers, so going back works after a reload. */
  let trail = state.visits.map((visit) => visit.itemId).reverse();

  function read(storage: TextStorage, key: string): string | null {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }
  function write(storage: TextStorage, key: string, value: string | undefined): void {
    try {
      if (value === undefined) storage.removeItem(key);
      else storage.setItem(key, value);
    } catch {
      // Full or blocked: it only has to be remembered while the page is open.
    }
  }

  /* ---------------------------------- state ---------------------------------- */

  function liveIn(next: CanvasState): ReadonlySet<string> {
    const { scene, view } = next.store ?? {};
    // Before the first look the camera is not where it is about to be, and what started on the way would go on running there.
    if (!next.open || !scene || view === undefined || !looked) return next.live.size === 0 ? next.live : new Set();
    const candidates = shownItems(scene.items, view.collapsedGroupIds).filter(
      (item) => item.target.kind === "widget" && next.contents.get(item.itemId)?.state === "ready" && !(isBeside(next) && next.inChat.has(item.target.instanceId)),
    );
    const chosen = chooseLive({
      // A list draws no widget of its own; what was running goes on, so changing the view and back does not restart it.
      items: (next.space === "list" ? candidates.filter((item) => next.live.has(item.itemId) || item.itemId === view.focusItemId) : candidates).map(
        (item) => ({ itemId: item.itemId, rect: rectOf(item) }),
      ),
      camera: { ...view.camera, zoom: view.zoom },
      area: next.area,
      focusItemId: view.focusItemId,
      selection: view.selection,
      recent: next.visits.map((visit) => visit.itemId),
      running: next.live,
      held: deps.held?.(),
    });
    return sameSet(chosen, next.live) ? next.live : chosen;
  }

  function set(patch: Partial<CanvasState>): void {
    const next = { ...state, ...patch };
    // With the chat out of sight there is nothing it could be showing.
    if (next.inChat.size > 0 && !isBeside(next)) next.inChat = new Set();
    state = { ...next, live: liveIn(next) };
    for (const listener of [...listeners]) listener();
  }

  const scene = (): VisibleScene | null => state.store?.scene ?? null;
  const itemOf = (itemId: string | null | undefined): SceneItem | undefined => scene()?.items.find((item) => item.itemId === itemId);
  const named = (item: SceneItem): string => itemTitle(item, state.contents.get(item.itemId), t);
  const camera = (): Camera => ({ ...(state.store?.view ?? DEFAULT_SCENE_VIEW).camera, zoom: (state.store?.view ?? DEFAULT_SCENE_VIEW).zoom });
  const shown = (): SceneItem[] => shownItems(scene()?.items ?? [], state.store?.view.collapsedGroupIds ?? []);
  const order = (): string[] => readingRuns(shown(), scene()?.groups ?? []).flatMap((run) => run.items.map((item) => item.itemId));
  const chosenItems = (itemIds: readonly string[]): SceneItem[] => {
    const wanted = new Set(itemIds);
    return (scene()?.items ?? []).filter((item) => wanted.has(item.itemId));
  };

  function say(key: MessageKey, values: Readonly<Record<string, string | number>> = {}, undoable = false, failed = false): string {
    const text = fill(t(key), values);
    set({ said: { text, count: (state.said?.count ?? 0) + 1, undoable, failed } });
    return text;
  }

  function onScene(): void {
    if (store === undefined || closed) return;
    const next = store.getState();
    const held = next.scene?.items ?? [];
    const patch: Partial<CanvasState> = { store: next };
    if (next.scene !== null && held.length !== state.known) {
      patch.known = held.length;
      write(device, KEY.known, String(held.length));
    }
    set(patch);
    firstLook();
    // The field of a note that is gone is gone too, so nothing else would keep the words being written in it.
    if (next.status === "live" && next.unsent === 0) for (const itemId of [...state.notes.keys()]) if (itemOf(itemId) === undefined) keepNote(itemId);
    const ids = held.map((item) => item.itemId).sort().join(" ");
    if (next.status === "live" && next.unsent === 0 && next.scene !== null && ids !== describedIds) void describe();
  }

  function ensureStore(): SceneStore {
    if (store !== undefined) return store;
    store = createSceneStore({
      api,
      clientId: deps.clientId,
      drafts: webSceneDraftStorage(device, KEY.drafts),
      now,
    });
    store.subscribe(onScene);
    state = { ...state, store: store.getState() };
    return store;
  }

  /** What each item is showing now. A node that cannot say leaves the names and states already known. */
  async function describe(): Promise<void> {
    const sceneId = scene()?.sceneId;
    if (sceneId === undefined || closed) return;
    if (describing) {
      describeAgain = true;
      return;
    }
    describing = true;
    const ids = (scene()?.items ?? []).map((item) => item.itemId).sort().join(" ");
    try {
      const answer = await api.contents(sceneId);
      if (closed) return;
      describedIds = ids;
      const next = new Map(
        answer.items.map((entry) => {
          // The entry already held when it says the same, so an item nothing happened to is not drawn again.
          const held = state.contents.get(entry.itemId);
          return [entry.itemId as string, JSON.stringify(held) === JSON.stringify(entry) && held !== undefined ? held : entry];
        }),
      );
      if (next.size !== state.contents.size || [...next].some(([itemId, entry]) => state.contents.get(itemId) !== entry)) set({ contents: next });
    } catch {
      // Asked again with the next reading of the scene.
    } finally {
      describing = false;
      if (describeAgain) {
        describeAgain = false;
        void describe();
      }
    }
  }

  /** The scene, read from the node now, or a sentence saying it could not be. */
  async function ready(): Promise<VisibleScene> {
    await ensureStore().flush();
    if (scene() === null) await store?.refresh();
    const read = scene();
    if (read === null) throw new Error(t(state.store?.status === "refused" ? "canvas.problem.refused" : "canvas.problem.away"));
    if (state.contents.size === 0 && read.items.length > 0) await describe();
    return read;
  }

  /* ---------------------------------- looking ---------------------------------- */

  function look(next: Camera, { glide = true }: { glide?: boolean } = {}): void {
    store?.setView({ camera: { x: next.x, y: next.y }, zoom: clampZoom(next.zoom) });
    if (glide) set({ glides: state.glides + 1 });
  }

  function cameraOnAll(itemIds?: readonly string[]): Camera {
    const all = itemIds === undefined ? shown() : chosenItems(itemIds);
    const boxes = itemIds === undefined ? groupBoxes(scene()?.items ?? [], scene()?.groups ?? [], state.store?.view.collapsedGroupIds ?? []) : [];
    const bounds = boundsOf([...all.map(rectOf), ...boxes.map((box) => box.rect)]);
    if (bounds === undefined || state.area.width === 0) return bounds === undefined ? { x: 0, y: 0, zoom: 1 } : { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, zoom: 1 };
    return fitCamera(bounds, state.area, { margin: Math.min(FIT_MARGIN, state.area.width / 20), covered: COVERED });
  }

  /**
   * A canvas this screen has not looked around in yet is shown whole, once both what is on it and how big the screen is
   * are known, in whichever order they come. After that the view is the person's.
   */
  function firstLook(): void {
    const view = store?.getState().view;
    if (looked || view === undefined || state.area.width === 0 || store?.getState().status !== "live") return;
    looked = true;
    const untouched = view.camera.x === 0 && view.camera.y === 0 && view.zoom === 1 && view.focusItemId === null;
    if (untouched && (scene()?.items.length ?? 0) > 0) look(cameraOnAll(), { glide: false });
    else set({});
  }

  function reveal(itemId: string): void {
    const item = itemOf(itemId);
    if (item === undefined || state.area.width === 0) return;
    const from = camera();
    const next = revealCamera(rectOf(item), from, state.area, undefined, COVERED);
    if (next !== from) look(next);
  }

  function visit(itemId: string): void {
    const visits = withVisit(state.visits, itemId, now().toISOString());
    writeVisits(device, KEY.visits, visits);
    if (trail.at(-1) !== itemId) trail = [...trail, itemId].slice(-100);
    set({ visits, cursor: itemId });
  }

  /** Show one item on its own. The camera stays, so leaving it goes back to the same place. */
  function focus(itemId: string): boolean {
    const item = itemOf(itemId);
    if (item === undefined || store === undefined) return false;
    const collapsed = store.getState().view.collapsedGroupIds;
    store.setView({
      focusItemId: item.itemId,
      ...(item.groupId !== null && collapsed.includes(item.groupId) ? { collapsedGroupIds: collapsed.filter((groupId) => groupId !== item.groupId) } : {}),
    });
    set({ sheet: undefined });
    if (item.target.kind === "widget") bringBack(item.target.instanceId);
    visit(itemId);
    return true;
  }

  function leaveFocus(): void {
    const itemId = state.store?.view.focusItemId ?? null;
    if (itemId === null) return;
    store?.setView({ focusItemId: null });
    if (state.space === "map") reveal(itemId);
    askFocus(itemId);
  }

  function askFocus(id: string, kind: "item" | "group" = "item", { write = false }: { write?: boolean } = {}): void {
    set({ ...(kind === "item" ? { cursor: id } : {}), attention: { kind, id, count: (state.attention?.count ?? 0) + 1, write } });
  }

  /** To the item before this one, as the person went to them. */
  function back(): SceneItem | undefined {
    const current = state.store?.view.focusItemId ?? null;
    let rest = trail;
    while (rest.length > 0 && (rest.at(-1) === current || itemOf(rest.at(-1)) === undefined)) rest = rest.slice(0, -1);
    const itemId = rest.at(-1);
    if (itemId === undefined) return undefined;
    trail = rest;
    focus(itemId);
    return itemOf(itemId);
  }

  /* ---------------------------------- undo ---------------------------------- */

  /**
   * What was removed and put back has a new id. Older steps still name the old one, and undoing them has to reach the
   * thing it is now.
   */
  const renewed = new Map<string, string>();
  function nowId<T extends string>(id: T): T {
    let now: string = id;
    for (let next = renewed.get(now); next !== undefined; next = renewed.get(now)) now = next;
    return now as T;
  }

  function canUndo(entry: Undo): void {
    undos = [...undos, entry].slice(-UNDO_MAX);
    if (!state.undoable) set({ undoable: true });
  }

  function takeBack(which: (entry: Undo) => boolean): Undo | undefined {
    const at = undos.findLastIndex(which);
    const entry = undos[at];
    if (entry === undefined) return undefined;
    undos = undos.filter((other) => other !== entry);
    set({ undoable: undos.length > 0 });
    return entry;
  }

  function undo(): boolean {
    const entry = takeBack(() => true);
    if (entry === undefined) {
      say("canvas.said.nothingToUndo");
      return false;
    }
    const done = entry.run();
    say(done ? "canvas.said.undone" : "canvas.said.changedSince");
    return done;
  }

  function undoLayout(): boolean {
    const entry = takeBack((other) => other.kind === "layout");
    const done = entry === undefined ? store?.undoLayout().ok === true : entry.run();
    if (done) say("canvas.said.layoutUndone");
    return done;
  }

  /** Send an edit. A refusal here is one the person can act on, so it is said; the node's own come back in the review. */
  function edit(change: SceneEdit, options?: { baseRevision?: number }): SceneDispatch {
    const sent = store?.dispatch(change, options) ?? { ok: false as const, code: "NOT_READY" as const, message: "" };
    if (!sent.ok) say(sent.code === "QUEUE_FULL" ? "canvas.said.queueFull" : sent.code === "NOT_READY" ? "canvas.said.notReady" : "canvas.said.refused");
    return sent;
  }

  /* ---------------------------------- arranging ---------------------------------- */

  /** Items a drag or an arrow key may move: a pinned one stays until it is unpinned. */
  const movable = (itemIds: readonly string[]): SceneItem[] => chosenItems(itemIds).filter((item) => !item.pinned);

  function place(placements: readonly { item: SceneItem; position?: ScenePoint; size?: SceneSize }[], said: MessageKey): boolean {
    const changes = placements.flatMap(({ item, position, size }) => {
      const at = position === undefined ? undefined : placeAt(position);
      const as = size === undefined ? undefined : sizeAt(size);
      const moves = at !== undefined && !samePoint(at, item.position);
      const resizes = as !== undefined && !sameSize(as, item.size);
      return moves || resizes ? [{ item, ...(moves ? { position: at } : {}), ...(resizes ? { size: as } : {}) }] : [];
    });
    const [only] = changes;
    if (only === undefined) return false;
    if (changes.length === 1 && (only.position === undefined || only.size === undefined)) {
      const { item, position, size } = only;
      const forth: SceneEdit = position !== undefined ? { type: "item.move", itemId: item.itemId, position } : { type: "item.resize", itemId: item.itemId, size: size ?? item.size };
      if (!edit(forth).ok) return false;
      canUndo({
        kind: "layout",
        run: () => {
          const itemId = nowId(item.itemId);
          const current = itemOf(itemId);
          // Moved by somebody since: putting it back would undo their work, not this one's.
          if (current === undefined || (position !== undefined && !samePoint(current.position, position)) || (size !== undefined && !sameSize(current.size, size))) return false;
          return edit(position !== undefined ? { type: "item.move", itemId, position: item.position } : { type: "item.resize", itemId, size: item.size }).ok;
        },
      });
    } else {
      const sent = edit({
        type: "layout.apply",
        placements: changes.map(({ item, position, size }) => ({
          itemId: item.itemId,
          ...(position === undefined ? {} : { position }),
          ...(size === undefined ? {} : { size }),
        })),
      });
      if (!sent.ok) return false;
      canUndo({
        kind: "layout",
        run: () => {
          const same = changes.every(({ item }) => nowId(item.itemId) === item.itemId);
          if (same && scene()?.lastLayout?.commandId === sent.commandId) return edit({ type: "layout.undo", layoutCommandId: scene()!.lastLayout!.commandId }).ok;
          const back = changes.flatMap(({ item, position }) => {
            const current = itemOf(nowId(item.itemId));
            return position !== undefined && current !== undefined && samePoint(current.position, position) ? [{ itemId: current.itemId, position: item.position }] : [];
          });
          return back.length > 0 && edit({ type: "layout.apply", placements: back }).ok;
        },
      });
    }
    say(said, { count: changes.length, title: named(only.item) }, true);
    return true;
  }

  function move(itemIds: readonly string[], dx: number, dy: number): boolean {
    const items = movable(itemIds);
    if (items.length === 0) {
      if (itemIds.length > 0) say("canvas.said.pinnedStays");
      return false;
    }
    return place(
      items.map((item) => ({ item, position: { x: item.position.x + dx, y: item.position.y + dy } })),
      items.length === 1 ? "canvas.said.moved" : "canvas.said.movedMany",
    );
  }

  function resize(itemId: string, size: SceneSize): boolean {
    const [item] = movable([itemId]);
    if (item === undefined) {
      say("canvas.said.pinnedStays");
      return false;
    }
    return place([{ item, size }], "canvas.said.resized");
  }

  /** The one before or after it among those it is with: its group's, or the others in none. */
  function neighbour(itemId: string, by: -1 | 1): SceneItem | undefined {
    const groupId = itemOf(itemId)?.groupId;
    const beside = order().filter((id) => itemOf(id)?.groupId === groupId);
    const at = beside.indexOf(itemId);
    return at === -1 ? undefined : itemOf(beside[at + by]);
  }

  /** One place earlier or later in the order the list reads in: the two trade places, each centred where the other was. */
  function swap(itemId: string, by: -1 | 1): boolean {
    const [item, other] = [itemOf(itemId), neighbour(itemId, by)];
    if (item === undefined || other === undefined) return false;
    if (item.pinned || other.pinned) {
      say("canvas.said.pinnedStays");
      return false;
    }
    const centred = (moved: SceneItem, on: SceneItem): ScenePoint => ({
      x: on.position.x + (on.size.width - moved.size.width) / 2,
      y: on.position.y + (on.size.height - moved.size.height) / 2,
    });
    const names = { title: named(item), other: named(other) };
    if (!place([{ item, position: centred(item, other) }, { item: other, position: centred(other, item) }], "canvas.said.arranged")) return false;
    say(by === -1 ? "canvas.said.before" : "canvas.said.after", names, true);
    return true;
  }

  function arrange(): boolean {
    const current = scene();
    if (current === null) return false;
    const { width, height } = state.area;
    const spots = tidyLayout(shown(), current.groups, height === 0 ? 1.6 : Math.min(2.4, Math.max(0.6, width / height)));
    const moved = place(
      spots.flatMap(({ itemId, position }) => {
        const item = itemOf(itemId);
        return item === undefined ? [] : [{ item, position }];
      }),
      "canvas.said.arranged",
    );
    if (!moved) say("canvas.said.alreadyTidy");
    look(cameraOnAll());
    return moved;
  }

  /* ---------------------------------- items ---------------------------------- */

  function add(target: SceneTarget, size: SceneSize, extra: { title?: string; note?: string } = {}, near: ScenePoint = camera()): SceneItemId | undefined {
    const current = scene();
    if (current === null) return undefined;
    if (current.items.length >= WORKSPACE_LIMITS.itemsPerScene) {
      say("canvas.said.full", { count: WORKSPACE_LIMITS.itemsPerScene });
      return undefined;
    }
    const itemId = newSceneItemId();
    const as = sizeAt(size);
    const spot = placeAt(freePlace(as, near, current.items));
    if (!edit({ type: "item.add", itemId, target, position: spot, size: as, ...extra }).ok) return undefined;
    canUndo({ kind: "edit", run: () => itemOf(nowId(itemId)) !== undefined && edit({ type: "item.remove", itemId: nowId(itemId) }).ok });
    visit(itemId);
    reveal(itemId);
    return itemId;
  }

  const homeNode = () => state.store?.workspace?.homeNodeId;

  /** Put something on the canvas, or go to it when it is there already: nothing is on it twice by accident. */
  function addResult({ thing, size, title }: CanvasResult): SceneItem | undefined {
    if (state.store?.view.focusItemId != null) store?.setView({ focusItemId: null });
    const key = thingKey(thing);
    const there = scene()?.items.find((item) => thingKey(item.target) === key);
    if (thing.kind === "widget") bringBack(thing.instanceId);
    if (there !== undefined) {
      visit(there.itemId);
      reveal(there.itemId);
      say("canvas.said.alreadyThere", { title: named(there) });
      return there;
    }
    const nodeId = homeNode();
    if (nodeId === undefined) return undefined;
    const itemId = add(
      // SAFETY: the ids are the node's own, read from its answers; the edit is checked against the contract as it leaves.
      { ...thing, nodeId } as SceneTarget,
      size ?? SIZES[thing.kind],
      title === undefined ? {} : { title },
    );
    if (itemId === undefined) return undefined;
    say("canvas.said.added", {}, true);
    return itemOf(itemId);
  }

  /** The newest result of the conversation, asked for from the canvas itself. */
  function addLatest(): void {
    const result = deps.latestResult();
    if (result === undefined) {
      say("canvas.problem.noResult");
      return;
    }
    const item = addResult(result);
    if (item !== undefined) askFocus(item.itemId);
  }

  /** A note to write in now: in front of the person, or right beside the item it is about and named after it. */
  function addNote(about?: string): void {
    const item = itemOf(about);
    const itemId =
      item === undefined
        ? add({ kind: "note" }, NOTE_SIZE)
        : add(
            { kind: "note" },
            NOTE_SIZE,
            { title: fill(t("canvas.note.about"), { title: firstWords(named(item)) }) },
            { x: item.position.x + item.size.width + LAYOUT_GAP + NOTE_SIZE.width / 2, y: item.position.y + NOTE_SIZE.height / 2 },
          );
    if (itemId === undefined) return;
    // A list has no place to write in, so there the note opens on its own.
    if (state.space === "list") focus(itemId);
    askFocus(itemId, "item", { write: true });
  }

  function addConversation(conversationId: string): void {
    const item = addResult({ thing: { kind: "conversation", conversationId } });
    if (item !== undefined) askFocus(item.itemId);
  }

  /* ---------------------------------- beside the chat ---------------------------------- */

  function setPlace(place: CanvasPlace): void {
    write(device, KEY.place, place);
    if (state.place !== place) set({ place });
  }

  /** The chat shows this widget now, so the canvas beside it makes way. Its item stays where it is. */
  function showInChat(instanceId: string): void {
    if (!isBeside(state) || state.inChat.has(instanceId)) return;
    const shownAlone = itemOf(state.store?.view.focusItemId)?.target;
    if (shownAlone?.kind === "widget" && shownAlone.instanceId === instanceId) store?.setView({ focusItemId: null });
    set({ inChat: new Set(state.inChat).add(instanceId), ...(state.said?.failed === true ? { said: undefined } : {}) });
  }

  function bringBack(instanceId: string): void {
    if (state.inChat.has(instanceId)) set({ inChat: new Set([...state.inChat].filter((other) => other !== instanceId)) });
  }

  /** Put things back as they were, under new ids: the scene never uses the id of a removed item again. */
  function restore(removed: readonly SceneItem[], titles: ReadonlyMap<string, string | null>): boolean {
    const groups = new Map<string, SceneItemId[]>();
    let done = false;
    for (const item of removed) {
      const itemId = newSceneItemId();
      const sent = edit({
        type: "item.add",
        itemId,
        target: item.target,
        position: item.position,
        size: item.size,
        ...(item.title === null ? {} : { title: item.title }),
        ...(item.note === null ? {} : { note: item.note }),
      });
      if (!sent.ok) return done;
      done = true;
      renewed.set(item.itemId, itemId);
      if (item.pinned) edit({ type: "item.pin", itemId, pinned: true });
      if (item.groupId !== null) groups.set(item.groupId, [...(groups.get(item.groupId) ?? []), itemId]);
    }
    for (const [groupId, itemIds] of groups) groupAgain(groupId, itemIds, titles);
    // They were in front of the person before they were removed, and "back" still leads to them.
    trail = trail.map(nowId);
    set({ visits: state.visits.map((visit) => ({ ...visit, itemId: nowId(visit.itemId) })) });
    return done;
  }

  /** In the group they were in; one that has gone since is made again under its name. */
  function groupAgain(groupId: string, itemIds: SceneItemId[], titles: ReadonlyMap<string, string | null>): boolean {
    const still = scene()?.groups.find((entry) => entry.groupId === nowId(groupId))?.groupId;
    const title = titles.get(groupId);
    const next = still ?? newSceneGroupId();
    const done = edit({ type: "item.group", groupId: next, itemIds, ...(still !== undefined || title == null ? {} : { title }) }).ok;
    if (done && still === undefined) renewed.set(nowId(groupId), next);
    return done;
  }

  function remove(itemIds: readonly string[]): boolean {
    const items = chosenItems(itemIds);
    const [first] = items;
    if (first === undefined) return false;
    const titles = new Map((scene()?.groups ?? []).map((group) => [group.groupId as string, group.title]));
    const before = order();
    const gone = new Set(items.map((item) => item.itemId as string));
    // Words still being written go with the note, and come back with it.
    const written = items.map((item) => {
      const draft = state.notes.get(item.itemId);
      return draft === undefined ? item : { ...item, note: draft.text.trim() === "" ? null : draft.text };
    });
    const title = named(first);
    for (const item of items) if (!edit({ type: "item.remove", itemId: item.itemId }).ok) return false;
    dropNotes([...gone]);
    // One a newer edit from another screen kept is still there, and putting it back would make a second.
    canUndo({ kind: "edit", run: () => restore(written.filter((item) => itemOf(item.itemId) === undefined), titles) });
    const last = Math.max(...items.map((item) => before.indexOf(item.itemId)));
    const next = before.slice(last + 1).find((id) => !gone.has(id)) ?? before.slice(0, last).reverse().find((id) => !gone.has(id));
    if (next === undefined) set({ cursor: undefined });
    else askFocus(next);
    say(items.length === 1 ? "canvas.said.removed" : "canvas.said.removedMany", { count: items.length, title }, true);
    return true;
  }

  function group(itemIds: readonly string[], { rename = true }: { rename?: boolean } = {}): boolean {
    const items = chosenItems(itemIds);
    if (items.length === 0) return false;
    const groupId = newSceneGroupId();
    const before = items.map((item) => ({ itemId: item.itemId, groupId: item.groupId }));
    const titles = new Map((scene()?.groups ?? []).map((entry) => [entry.groupId as string, entry.title]));
    if (!edit({ type: "item.group", groupId, itemIds: items.map((item) => item.itemId) }).ok) return false;
    canUndo({
      kind: "edit",
      run: () => {
        const members = before.map((entry) => ({ ...entry, itemId: nowId(entry.itemId) })).filter((entry) => itemOf(entry.itemId)?.groupId === nowId(groupId));
        return members.length > 0 && regroup(members, titles);
      },
    });
    say("canvas.said.grouped", { count: items.length }, true);
    if (rename) set({ renaming: { kind: "group", id: groupId } });
    return true;
  }

  /** Each item back in the group it was in, or in none. */
  function regroup(members: readonly { itemId: SceneItemId; groupId: SceneItem["groupId"] }[], titles: ReadonlyMap<string, string | null>): boolean {
    const alone = members.filter((entry) => entry.groupId === null).map((entry) => entry.itemId);
    let done = alone.length > 0 && edit({ type: "item.ungroup", itemIds: alone }).ok;
    for (const groupId of new Set(members.flatMap((entry) => entry.groupId ?? []))) {
      const itemIds = members.filter((entry) => entry.groupId === groupId).map((entry) => entry.itemId);
      done = groupAgain(groupId, itemIds, titles) || done;
    }
    return done;
  }

  function ungroup(itemIds: readonly string[]): boolean {
    const items = chosenItems(itemIds).filter((item) => item.groupId !== null);
    if (items.length === 0) return false;
    const before = items.map((item) => ({ itemId: item.itemId, groupId: item.groupId }));
    const titles = new Map((scene()?.groups ?? []).map((entry) => [entry.groupId as string, entry.title]));
    if (!edit({ type: "item.ungroup", itemIds: items.map((item) => item.itemId) }).ok) return false;
    canUndo({ kind: "edit", run: () => regroup(before.map((entry) => ({ ...entry, itemId: nowId(entry.itemId) })).filter((entry) => itemOf(entry.itemId)?.groupId === null), titles) });
    say("canvas.said.ungrouped", { count: items.length }, true);
    return true;
  }

  /** `typed` is `undefined` when the name stays. `byKey`: the keyboard goes back to what was named. */
  function rename(kind: "item" | "group", id: string, typed: string | undefined, byKey = false): void {
    set({ renaming: undefined });
    if (byKey) askFocus(id, kind);
    if (typed === undefined) return;
    const title = typed.trim().slice(0, 200) || null;
    const item = kind === "item" ? itemOf(id) : undefined;
    const held = kind === "group" ? scene()?.groups.find((entry) => entry.groupId === id) : undefined;
    const before = item?.title ?? held?.title ?? null;
    if ((item === undefined && held === undefined) || before === title) return;
    const change = (to: string | null): SceneEdit | undefined =>
      item !== undefined ? { type: "item.rename", itemId: nowId(item.itemId), title: to } : held !== undefined ? { type: "group.rename", groupId: nowId(held.groupId), title: to } : undefined;
    const forth = change(title);
    if (forth === undefined || !edit(forth).ok) return;
    canUndo({
      kind: "edit",
      run: () => {
        const current = kind === "item" ? itemOf(nowId(id))?.title : scene()?.groups.find((entry) => entry.groupId === nowId(id))?.title;
        const undone = change(before);
        return current === title && undone !== undefined && edit(undone).ok;
      },
    });
    say("canvas.said.renamed", {}, true);
  }

  function pin(itemIds: readonly string[], pinned: boolean): void {
    const items = chosenItems(itemIds).filter((item) => item.pinned !== pinned);
    const [first] = items;
    if (first === undefined) return;
    for (const item of items) edit({ type: "item.pin", itemId: item.itemId, pinned });
    canUndo({ kind: "edit", run: () => items.map((item) => itemOf(nowId(item.itemId))?.pinned === pinned && edit({ type: "item.pin", itemId: nowId(item.itemId), pinned: !pinned }).ok).some(Boolean) });
    say(pinned ? "canvas.said.pinned" : "canvas.said.unpinned", { title: named(first) }, true);
  }

  function raise(itemId: string, to: "front" | "back"): void {
    const item = itemOf(itemId);
    if (item === undefined || (scene()?.items.at(to === "front" ? -1 : 0))?.itemId === itemId) return;
    edit({ type: "item.reorder", itemId: item.itemId, to });
  }

  /* ---------------------------------- choosing ---------------------------------- */

  /** `bulk`: chosen many at once, by a lasso or by words, so a slip can be taken back like any other change. */
  function select(itemIds: readonly string[], { bulk = false }: { bulk?: boolean } = {}): void {
    const before = state.store?.view.selection ?? [];
    const next = inOrder(order(), itemIds) as SceneItemId[];
    if (before.length === next.length && before.every((id) => next.includes(id))) return;
    store?.setView({ selection: next });
    if (bulk) canUndo({ kind: "selection", run: () => (store?.setView({ selection: before.map(nowId) }), true) });
    if (next.length > 1 || bulk) say("canvas.said.selected", { count: next.length }, bulk && next.length > 0);
  }

  function collapse(groupIds: readonly string[], folded: boolean): void {
    const known = scene()?.groups ?? [];
    const asked = known.filter((entry) => groupIds.includes(entry.groupId));
    const current = store?.getState().view.collapsedGroupIds ?? [];
    const rest = current.filter((groupId) => !groupIds.includes(groupId));
    store?.setView({ collapsedGroupIds: folded ? [...rest, ...asked.map((entry) => entry.groupId)] : rest });
    const [first] = asked;
    if (first !== undefined) say(folded ? "canvas.said.folded" : "canvas.said.unfolded", { title: groupTitle(first, t), count: asked.length });
  }

  /** Fold every group but those the person is on: with something chosen, focused or lately used in it. */
  function foldInactive(): void {
    const held = scene();
    if (held === null) return;
    const busy = new Set([...(state.store?.view.selection ?? []), state.store?.view.focusItemId, state.cursor, ...state.visits.slice(0, 3).map((entry) => entry.itemId)]);
    const active = new Set(held.items.filter((item) => busy.has(item.itemId)).map((item) => item.groupId));
    const idle = held.groups.filter((entry) => !active.has(entry.groupId)).map((entry) => entry.groupId);
    if (idle.length === 0) say("canvas.said.nothingToFold");
    else collapse(idle, true);
  }

  const candidates = () =>
    recallCandidates(scene()?.items ?? [], scene()?.groups ?? [], state.contents, new Map(state.visits.map((entry) => [entry.itemId, entry.at])));

  /** What a description fits, best first; without one, what was open here lately and then the rest, newest first. */
  function search(query: string): SceneItem[] {
    const items = new Map((scene()?.items ?? []).map((item) => [item.itemId as string, item]));
    if (query.trim() === "") {
      return candidates()
        .sort((a, b) => b.usedAt.localeCompare(a.usedAt))
        .flatMap((entry) => items.get(entry.itemId) ?? []);
    }
    return recallSceneItems(query, candidates(), state.store?.view.focusItemId).flatMap((match) => items.get(match.itemId) ?? []);
  }

  /* ---------------------------------- notes ---------------------------------- */

  function dropNotes(itemIds: readonly string[]): void {
    if (!itemIds.some((itemId) => state.notes.has(itemId))) return;
    const notes = new Map([...state.notes].filter(([itemId]) => !itemIds.includes(itemId)));
    writeNotes(tab, KEY.notes, notes);
    set({ notes });
  }

  function writeNote(itemId: string, text: string): void {
    const baseRevision = state.notes.get(itemId)?.baseRevision ?? scene()?.revision;
    if (baseRevision === undefined) return;
    // A pasted control character would have the whole note refused; line breaks and tabs are words here.
    const words = text.replace(/\r\n?/g, "\n").replace(/[^\P{Cc}\n\t]/gu, "");
    const notes = new Map(state.notes).set(itemId, { text: words.slice(0, WORKSPACE_LIMITS.noteMaxChars), baseRevision });
    writeNotes(tab, KEY.notes, notes);
    set({ notes });
    // Said while there is still something to do about it: the rest is only where it was copied from.
    const full = t("canvas.said.noteFull");
    if (words.length > WORKSPACE_LIMITS.noteMaxChars && state.said?.text !== full) say("canvas.said.noteFull");
  }

  /** The words as they are now become the note's. Based on the scene they were started from, so a newer edit is met, not lost. */
  function keepNote(itemId: string): void {
    const draft = state.notes.get(itemId);
    if (draft === undefined || scene() === null) return;
    const item = itemOf(itemId);
    const note = draft.text.trim() === "" ? null : draft.text;
    if (item === undefined) {
      // Removed on another screen meanwhile. The node keeps the words beside the removal, for the person to look at.
      // SAFETY: the id came from an item of this scene; the edit is checked against the contract as it leaves.
      if (note === null || edit({ type: "note.edit", itemId: itemId as SceneItemId, note }, { baseRevision: draft.baseRevision }).ok) dropNotes([itemId]);
      return;
    }
    const before = item.note;
    if (note !== before) {
      if (!edit({ type: "note.edit", itemId: item.itemId, note }, { baseRevision: draft.baseRevision }).ok) return;
      canUndo({ kind: "edit", run: () => itemOf(nowId(itemId))?.note === note && edit({ type: "note.edit", itemId: nowId(item.itemId), note: before }).ok });
    }
    dropNotes([itemId]);
  }

  /** Every note being written, kept as it is: the page or the canvas is about to go. */
  function keepNotes(): void {
    for (const itemId of [...state.notes.keys()]) keepNote(itemId);
  }

  /* ---------------------------------- open, close, and what is asked in words ---------------------------------- */

  /** What the person chose in Settings. Turned off while it is open it closes, with everything on it kept. */
  function setOffered(offered: boolean): void {
    write(device, KEY.off, offered ? undefined : "true");
    if (state.offered === offered) return;
    if (!offered) close();
    set({ offered });
  }

  function open(): void {
    if (state.open || !state.offered) return;
    ensureStore();
    write(tab, KEY.open, "true");
    set({ open: true, sheet: undefined, renaming: undefined, said: undefined });
    void store?.refresh();
  }

  function close(): void {
    if (!state.open) return;
    keepNotes();
    write(tab, KEY.open, undefined);
    set({ open: false, sheet: undefined, renaming: undefined, said: undefined, attention: undefined });
  }

  /**
   * One of the canvas's typed actions, whichever way it was asked for. Resolves with what happened when that is more than
   * the action's own name says; rejects with a sentence when nothing did.
   */
  async function run(intent: CanvasIntent): Promise<string | void> {
    if (!state.offered) throw new Error(t("canvas.problem.off"));
    if (intent.canvasPlace !== undefined) setPlace(intent.canvasPlace);
    open();
    if (intent.kind === "canvas.open") return intent.canvasPlace === "beside" && !state.roomy ? t("canvas.said.narrow") : undefined;
    // Read before anything is waited for: a reply that lands meanwhile must not change what "this" was.
    const result = intent.kind === "canvas.add" ? deps.latestResult() : undefined;
    await ready();
    const nothing = (key: MessageKey): never => {
      throw new Error(t(key));
    };
    const spoken = lastAsked;
    lastAsked = undefined;
    // The person meant something else than what they had just asked for, so that goes back before this is done.
    if (intent.canvasInstead === true && spoken !== undefined) takeBack((entry) => entry === spoken)?.run();
    const held = new Set(undos);
    try {
      return done(intent, result, nothing);
    } finally {
      const latest = undos.at(-1);
      if (latest !== undefined && !held.has(latest)) lastAsked = latest;
    }
  }

  function done(intent: CanvasIntent, result: CanvasResult | undefined, nothing: (key: MessageKey) => never): string | void {
    switch (intent.kind) {
      case "canvas.add": {
        if (result === undefined) return nothing("canvas.problem.noResult");
        const item = addResult(result);
        return item === undefined ? nothing("canvas.problem.notAdded") : state.said?.text;
      }
      case "canvas.focus": {
        const item =
          itemOf(intent.canvasItemId) ??
          (intent.canvasQuery === undefined ? (itemOf(state.store?.view.selection[0] ?? state.cursor) ?? search("")[0]) : search(intent.canvasQuery)[0]);
        if (item === undefined) return nothing(intent.canvasQuery === undefined ? "canvas.problem.empty" : "canvas.problem.notFound");
        focus(item.itemId);
        return say("canvas.said.focused", { title: named(item) });
      }
      case "canvas.remove": {
        // Ids the node has just checked. One this screen does not hold yet is not quietly left out.
        const asked = intent.canvasItemIds ?? [];
        if (asked.length === 0 || asked.some((itemId) => itemOf(itemId) === undefined)) return nothing("canvas.problem.notFound");
        if (!remove(asked)) return nothing("canvas.problem.notFound");
        return state.said?.text;
      }
      case "canvas.select": {
        const chosen = intent.canvasItemIds !== undefined ? intent.canvasItemIds.filter((itemId) => itemOf(itemId) !== undefined) : selectFromWords(intent.canvasQuery ?? "", order(), candidates());
        if (chosen === undefined || chosen.length === 0) return nothing("canvas.problem.notFound");
        if (state.store?.view.focusItemId != null) store?.setView({ focusItemId: null });
        select(chosen, { bulk: true });
        if (state.space === "map") look(cameraOnAll(shown().map((item) => item.itemId)));
        return state.said?.text;
      }
      case "canvas.overview":
        overview();
        return;
      case "canvas.arrange":
        if (scene()?.items.length === 0) return nothing("canvas.problem.empty");
        store?.setView({ focusItemId: null });
        arrange();
        return state.said?.text;
      case "canvas.group": {
        const selection = intent.canvasItemIds ?? state.store?.view.selection ?? [];
        if (selection.length === 0 || !group(selection, { rename: false })) return nothing("canvas.problem.nothingChosen");
        return state.said?.text;
      }
      case "canvas.undo":
        if (!undo()) throw new Error(state.said?.text ?? t("canvas.said.nothingToUndo"));
        return state.said?.text;
      case "canvas.undo-layout":
        if (!undoLayout()) return nothing("canvas.problem.noLayout");
        return state.said?.text;
      case "canvas.back": {
        const item = back();
        return item === undefined ? nothing("canvas.problem.noEarlier") : say("canvas.said.focused", { title: named(item) });
      }
    }
  }

  /** Something in the conversation, put on the canvas and shown there: what the button beside it does. */
  async function put(result: CanvasResult): Promise<void> {
    if (!state.offered) return;
    open();
    try {
      await ready();
    } catch {
      // The canvas is open and says itself why it has nothing to show.
      return;
    }
    const item = addResult(result);
    if (item !== undefined) askFocus(item.itemId);
  }

  function overview(): void {
    store?.setView({ focusItemId: null });
    set({ space: "map" });
    look(cameraOnAll());
  }

  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getState: (): CanvasState => state,

    /** Whether this tab had the canvas open when it was last here. */
    wasOpen: (): boolean => read(tab, KEY.open) === "true",
    open,
    close,
    run,
    put,
    setOffered,
    setPlace,
    setRoomy: (roomy: boolean): void => {
      if (state.roomy !== roomy) set({ roomy });
    },
    showInChat,
    /** The chat did not take this over, so it goes on here and the canvas says so. */
    notMoved: (item: SceneItem): void => void say("canvas.problem.notMoved", { title: named(item) }, false, true),
    bringBack,
    beside: (): boolean => isBeside(state),
    /** To a widget of the chat's that is on the canvas already. */
    goTo(instanceId: string): void {
      const item = scene()?.items.find((entry) => entry.target.kind === "widget" && entry.target.instanceId === instanceId);
      if (item === undefined) return;
      bringBack(instanceId);
      reveal(item.itemId);
      askFocus(item.itemId);
    },
    refresh: (): void => void store?.refresh(),
    /** Look once, without opening it, whether another of the person's screens put something on it. */
    glance(): void {
      if (state.offered && !state.open && state.known === 0) void ensureStore().refresh();
    },
    describe: (): void => void describe(),
    setArea(area: SceneSize): void {
      if (sameSize(area, state.area)) return;
      set({ area });
      firstLook();
    },
    setSpace(space: CanvasSpace): void {
      write(tab, KEY.space, space);
      set({ space });
    },
    setTool: (tool: CanvasState["tool"]): void => set({ tool }),
    setSheet: (sheet: CanvasSheet | undefined): void => set({ sheet }),
    setNumbered: (numbered: boolean): void => {
      if (state.numbered !== numbered) set({ numbered });
    },
    startRenaming: (renaming: CanvasState["renaming"]): void => set({ renaming }),
    quiet: (): void => set({ said: undefined }),

    camera,
    order,
    named,
    look,
    zoomBy(factor: number, at?: ScenePoint): void {
      const { area } = state;
      look(zoomAbout(camera(), camera().zoom * factor, at ?? { x: area.width / 2, y: area.height / 2 }, area));
    },
    overview,
    reveal,
    focus,
    leaveFocus,
    back: (): boolean => back() !== undefined,
    askFocus,
    setCursor: (cursor: string): void => {
      if (state.cursor !== cursor) set({ cursor });
    },
    /** The person used this item's widget. It counts as the latest thing they had, and it keeps running. */
    used: (itemId: string): void => {
      if (state.visits[0]?.itemId !== itemId) visit(itemId);
    },

    move,
    resize,
    swap,
    neighbour,
    raise,
    arrange,
    undo,
    undoLayout,
    addResult,
    addLatest,
    addNote,
    addConversation,
    remove,
    group,
    ungroup,
    rename,
    pin,
    select,
    collapse,
    foldInactive,
    search,

    writeNote,
    keepNote,
    keepNotes,

    resolve(shownConflict: SceneConflict, choice: SceneConflictChoice): Promise<SceneResolutionResult> {
      return store?.resolve(shownConflict, choice) ?? Promise.resolve({ ok: false, code: "OFFLINE", message: "" });
    },
    retry: (commandId: string): boolean => store?.retry(commandId).ok === true,
    dismiss: (commandId: string): void => store?.dismiss(commandId),

    /** Whether the canvas itself draws this widget now. One with live content of its own is not drawn but shared (`LiveSlot`). */
    draws: (instanceId: string): boolean =>
      state.open &&
      (scene()?.items ?? []).some(
        (item) => item.target.kind === "widget" && item.target.instanceId === instanceId && state.live.has(item.itemId) && state.contents.get(item.itemId)?.live === false,
      ),

    /** The widgets of one conversation that are running here. The same array until that changes. */
    widgetsOf: widgetsOf(),
    /** Whether an item shows this, as far as this screen has seen. */
    holds: (thing: CanvasThing): boolean => {
      const key = thingKey(thing);
      return (scene()?.items ?? []).some((item) => thingKey(item.target) === key);
    },
    /** The widget shown on its own now, which is what a spoken action is about. */
    presents(conversationId: string | undefined): string | undefined {
      const target = state.open ? itemOf(state.store?.view.focusItemId)?.target : undefined;
      return target?.kind === "widget" && target.conversationId === conversationId ? target.instanceId : undefined;
    },
    /** The mini-app shown on its own, or the only thing chosen when that is one: what the person means by "this". */
    miniApp(): string | undefined {
      const { focusItemId = null, selection = [] } = state.store?.view ?? {};
      const item = itemOf(focusItemId ?? (selection.length === 1 ? selection[0] : undefined));
      const composed = item !== undefined && state.contents.get(item.itemId)?.definitionId === COMPOSED;
      return state.open && composed && item.target.kind === "widget" ? item.target.instanceId : undefined;
    },
    dispose(): void {
      closed = true;
      store?.close();
      listeners.clear();
    },
  };

  function widgetsOf(): (conversationId: string | undefined) => readonly string[] {
    let held: { key: string; ids: readonly string[] } = { key: "", ids: [] };
    return (conversationId) => {
      const ids = (scene()?.items ?? []).flatMap((item) =>
        item.target.kind === "widget" && item.target.conversationId === conversationId && state.live.has(item.itemId) ? [item.target.instanceId as string] : [],
      );
      const key = [...new Set(ids)].sort().join(" ");
      if (key !== held.key) held = { key, ids: key === "" ? [] : key.split(" ") };
      return held.ids;
    };
  }
}

export type CanvasController = ReturnType<typeof createCanvasController>;
