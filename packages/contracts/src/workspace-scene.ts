import type { Instant, SceneConflictId, SceneGroupId, SceneItemId, WorkspaceClientId } from "./primitives.ts";
import {
  WORKSPACE_LIMITS,
  revisionOfCursor,
  sceneConflictIdFor,
  type SceneCommand,
  type SceneCommandOutcome,
  type SceneConflict,
  type SceneConflictChoice,
  type SceneConflictField,
  type SceneCursor,
  type SceneDelta,
  type SceneGroup,
  type SceneItem,
  type SceneItemField,
  type SceneLayout,
  type SceneOrderChange,
  type SceneRejectionCode,
  type SceneResolutionCode,
  type SceneSnapshot,
  type SceneTarget,
} from "./workspace.ts";

/**
 * How a scene changes, as pure functions.
 *
 * The node runs them to decide, and a client runs them to show an edit before the node has answered. One copy, so what
 * a person sees while offline is what the node will do with it, conflicts included.
 *
 * The rules:
 *
 * - Every command that changes something moves the scene to the next revision, and everything it touched carries that
 *   revision. Each part of an item (its title, its position…) also remembers the revision that last changed it.
 * - An edit to a part is stale when that part changed after the revision the person was looking at. Edits to different
 *   parts therefore never meet, however long apart they were made.
 * - A stale edit never replaces the newer value. It is kept beside it as a draft in a conflict, which is closed once,
 *   by a person's choice against the conflict's own revision. An edit that says what is already so is not a conflict.
 * - A layout is not something a person wrote, so where it is stale it steps aside instead of opening conflicts.
 *
 * A state is never changed in place: each function answers with a new one and leaves the one it was given alone.
 */

/** A scene in the form the rules work on. A node also loads what was taken off it; a client has no need to. */
export interface SceneState {
  readonly revision: number;
  readonly retainedFrom: number;
  readonly items: ReadonlyMap<string, SceneItem>;
  readonly groups: ReadonlyMap<string, SceneGroup>;
  /** Open conflicts. */
  readonly conflicts: ReadonlyMap<string, SceneConflict>;
  readonly lastLayout: SceneLayout | null;
  /** The revision `lastLayout` last changed at. */
  readonly lastLayoutRevision: number;
  /** Items no longer on the scene, by id, with the revision that took them off. */
  readonly removedItems: ReadonlyMap<string, RemovedSceneItem>;
  readonly removedGroups: ReadonlyMap<string, number>;
  readonly closedConflicts: ReadonlyMap<string, ClosedSceneConflict>;
}

export interface RemovedSceneItem {
  readonly item: SceneItem;
  readonly revision: number;
}

export interface ClosedSceneConflict {
  readonly conflict: SceneConflict;
  readonly revision: number;
}

export const EMPTY_SCENE: SceneState = Object.freeze({
  revision: 0,
  retainedFrom: 0,
  items: new Map(),
  groups: new Map(),
  conflicts: new Map(),
  lastLayout: null,
  lastLayoutRevision: 0,
  removedItems: new Map(),
  removedGroups: new Map(),
  closedConflicts: new Map(),
});

/** A scene as the node has it, and so with a place in the node's history. A prediction has none. */
export interface ConfirmedScene extends SceneState {
  readonly cursor: SceneCursor;
}

export interface SceneTargetRefusal {
  code: "TARGET_UNKNOWN" | "TARGET_NODE_UNKNOWN";
  message: string;
}

export interface SceneEditContext {
  clientId: WorkspaceClientId;
  at: Instant;
  /**
   * Revisions made by earlier commands of the same request. The client wrote the later command knowing about them, so
   * they never make it stale: an item can be added and then moved in one request.
   */
  ownRevisions?: ReadonlySet<number>;
  /**
   * The revision of this scene that the command's base amounts to, when that is not simply the number in it. A node that
   * does not have the base in its history says 0: whoever made the edit has seen none of what is here.
   */
  base?: number;
  /** Whether the thing an added item names is there. Asked only on the node, which is the one that can know. */
  checkTarget?: (target: SceneTarget) => SceneTargetRefusal | undefined;
}

type WithoutCursor<T> = T extends unknown ? Omit<T, "cursor"> : never;
/** What the rules decide about a command. Its cursor exists once a node has written it down. */
export type SceneCommandVerdict = WithoutCursor<SceneCommandOutcome>;

/** The revision a command made, or `undefined` when it made none. */
export function revisionMadeBy(outcome: SceneCommandVerdict): number | undefined {
  if (outcome.status === "rejected") return undefined;
  return outcome.status === "conflict" || outcome.changed ? outcome.revision : undefined;
}

/* ------------------------------------------------------------------ *
 * The working copy one command edits
 * ------------------------------------------------------------------ */

class Refusal extends Error {
  readonly code: SceneRejectionCode | SceneResolutionCode;
  constructor(code: SceneRejectionCode | SceneResolutionCode, message: string) {
    super(message);
    this.code = code;
  }
}

interface Work {
  /** The revision everything this command touches will carry. */
  readonly next: number;
  readonly base: number;
  readonly commandId: string;
  readonly clientId: WorkspaceClientId;
  readonly at: Instant;
  readonly own: ReadonlySet<number>;
  readonly items: Map<string, SceneItem>;
  readonly groups: Map<string, SceneGroup>;
  readonly conflicts: Map<string, SceneConflict>;
  readonly removedItems: Map<string, RemovedSceneItem>;
  readonly removedGroups: Map<string, number>;
  readonly closedConflicts: Map<string, ClosedSceneConflict>;
  lastLayout: SceneLayout | null;
  lastLayoutRevision: number;
  changed: boolean;
  readonly heldIn: Set<SceneConflictId>;
  readonly skipped: Set<SceneItemId>;
}

interface WorkInput {
  base: number;
  commandId: string;
  clientId: WorkspaceClientId;
  at: Instant;
  own?: ReadonlySet<number> | undefined;
}

function begin(state: SceneState, input: WorkInput): Work {
  return {
    next: state.revision + 1,
    base: input.base,
    commandId: input.commandId,
    clientId: input.clientId,
    at: input.at,
    own: input.own ?? new Set(),
    items: new Map(state.items),
    groups: new Map(state.groups),
    conflicts: new Map(state.conflicts),
    removedItems: new Map(state.removedItems),
    removedGroups: new Map(state.removedGroups),
    closedConflicts: new Map(state.closedConflicts),
    lastLayout: state.lastLayout,
    lastLayoutRevision: state.lastLayoutRevision,
    changed: false,
    heldIn: new Set(),
    skipped: new Set(),
  };
}

function finish(state: SceneState, work: Work): SceneState {
  if (!work.changed) return state;
  return {
    revision: work.next,
    retainedFrom: state.retainedFrom,
    items: work.items,
    groups: work.groups,
    conflicts: work.conflicts,
    lastLayout: work.lastLayout,
    lastLayoutRevision: work.lastLayoutRevision,
    removedItems: work.removedItems,
    removedGroups: work.removedGroups,
    closedConflicts: work.closedConflicts,
  };
}

function isStale(work: Work, revision: number): boolean {
  return revision > work.base && revision !== work.next && !work.own.has(revision);
}

/* ------------------------------------------------------------------ *
 * The parts of an item
 * ------------------------------------------------------------------ */

type GroupDraft = { groupId: SceneGroupId; title: string | null } | null;

/** Whether two values of a part are the same. Points, sizes and group drafts are compared by what they hold. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** Whether a draft already says what the scene holds, so there is nothing left to choose. */
function draftMatches(field: SceneConflictField, draft: unknown, current: unknown): boolean {
  // An order draft is a direction and a removal draft is a wish; neither is a value the scene can come to hold.
  if (field === "order" || field === "removed") return false;
  if (field === "group") return ((draft as GroupDraft)?.groupId ?? null) === current;
  return sameValue(draft, current);
}

const PROPERTY_OF = {
  title: "title",
  note: "note",
  position: "position",
  size: "size",
  order: "z",
  group: "groupId",
  pinned: "pinned",
} as const satisfies Record<SceneItemField, keyof SceneItem>;

/** The parts that say somebody wants the item: a removal made without having seen one of them asks first. */
const REASONS_TO_KEEP = ["title", "note", "pinned"] as const satisfies readonly SceneItemField[];

function writeItem(work: Work, item: SceneItem, field: SceneItemField, value: unknown): void {
  const written: SceneItem = {
    ...item,
    [PROPERTY_OF[field]]: value,
    revision: work.next,
    fieldRevisions: { ...item.fieldRevisions, [field]: work.next },
    updatedAt: work.at,
  };
  work.items.set(item.itemId, written);
  work.changed = true;
  // A removal already waiting for a choice would take this away too, so it is no longer the question anybody was shown.
  const removal = REASONS_TO_KEEP.some((reason) => reason === field) ? openConflict(work, "item", item.itemId, "removed") : undefined;
  if (removal !== undefined) putConflict(work, { ...removal, subject: itemSubject(written, false) });
}

function freshFieldRevisions(revision: number): SceneItem["fieldRevisions"] {
  return { title: revision, note: revision, position: revision, size: revision, order: revision, group: revision, pinned: revision };
}

/* ------------------------------------------------------------------ *
 * Conflicts
 * ------------------------------------------------------------------ */

type Subject = SceneConflict["subject"];
type Draft = SceneConflict["drafts"][number];
/** A conflict whose value types are not yet tied to its field. Every caller takes both from the same command. */
type LooseConflict = Omit<SceneConflict, "revision" | "field" | "subject" | "current" | "drafts"> & {
  field: SceneConflictField;
  subject: Subject;
  current: unknown;
  drafts: readonly unknown[];
};

const itemSubject = (item: SceneItem, removed: boolean): Subject => ({ kind: "item", id: item.itemId, title: item.title, removed });

function conflictsAbout(work: Work, kind: Subject["kind"], id: string): SceneConflict[] {
  return [...work.conflicts.values()].filter((conflict) => conflict.subject.kind === kind && conflict.subject.id === id);
}

function openConflict(work: Work, kind: Subject["kind"], id: string, field: SceneConflictField): SceneConflict | undefined {
  return conflictsAbout(work, kind, id).find((conflict) => conflict.field === field);
}

function putConflict(work: Work, conflict: LooseConflict): void {
  work.conflicts.set(conflict.conflictId, { ...conflict, revision: work.next } as SceneConflict);
  work.changed = true;
}

function closeConflict(work: Work, conflict: SceneConflict): void {
  work.conflicts.delete(conflict.conflictId);
  work.closedConflicts.set(conflict.conflictId, { conflict, revision: work.next });
  work.changed = true;
}

/** Keep a stale edit beside the value it met. */
function hold(work: Work, subject: Subject, field: SceneConflictField, current: unknown, value: unknown): void {
  const existing = openConflict(work, subject.kind, subject.id, field);
  const draft = { commandId: work.commandId, clientId: work.clientId, value, baseRevision: work.base, at: work.at };
  if (existing === undefined) {
    if (work.conflicts.size >= WORKSPACE_LIMITS.openConflictsPerScene) {
      throw new Refusal("CONFLICTS_FULL", "this scene has too many open conflicts; resolve some first");
    }
    // `cmd_a` holding its second part and `cmd_a-1` holding its first would otherwise give two conflicts one id.
    let ordinal = work.heldIn.size;
    let conflictId = sceneConflictIdFor(work.commandId, ordinal);
    while (work.conflicts.has(conflictId)) conflictId = sceneConflictIdFor(work.commandId, (ordinal += 1));
    putConflict(work, { conflictId, field, subject, current, drafts: [draft], openedAt: work.at });
    work.heldIn.add(conflictId);
    return;
  }
  const others = (existing.drafts as readonly Draft[]).filter((entry) => entry.clientId !== work.clientId);
  if (others.length >= WORKSPACE_LIMITS.draftsPerConflict) {
    throw new Refusal("CONFLICTS_FULL", "too many screens already hold a draft of this; resolve the conflict first");
  }
  putConflict(work, { ...existing, subject, current, drafts: [...others, draft] });
  work.heldIn.add(existing.conflictId);
}

/**
 * An edit went through on a part that has an open conflict. The client's own older draft is superseded by it, and a
 * draft that says what the scene now holds has nothing left to ask; when none remain the conflict is over.
 */
function settle(work: Work, kind: Subject["kind"], id: string, field: SceneConflictField, current: unknown): void {
  const conflict = openConflict(work, kind, id, field);
  if (conflict === undefined) return;
  const drafts = (conflict.drafts as readonly Draft[]).filter(
    (draft) => draft.clientId !== work.clientId && !draftMatches(field, draft.value, current),
  );
  if (drafts.length === 0) closeConflict(work, conflict);
  else if (drafts.length !== conflict.drafts.length || !sameValue(conflict.current, current)) {
    putConflict(work, { ...conflict, current, drafts });
  }
}

/* ------------------------------------------------------------------ *
 * Items
 * ------------------------------------------------------------------ */

function liveItem(work: Work, itemId: string): SceneItem {
  const item = work.items.get(itemId);
  if (item !== undefined) return item;
  if (work.removedItems.has(itemId)) throw new Refusal("ITEM_REMOVED", "that item was taken off the scene");
  throw new Refusal("ITEM_UNKNOWN", "there is no such item on this scene");
}

/** Change one part of an item, or hold the edit when that part has moved on. */
function editItem(work: Work, item: SceneItem, field: Exclude<SceneItemField, "order" | "group">, value: unknown): void {
  const current = item[field];
  const already = sameValue(current, value);
  if (isStale(work, item.fieldRevisions[field])) {
    if (!already) hold(work, itemSubject(item, false), field, current, value);
    return;
  }
  if (!already) writeItem(work, item, field, value);
  settle(work, "item", item.itemId, field, value);
}

/** Change what a person wrote. On an item somebody else has taken away the words are kept, not lost with it. */
function editText(work: Work, itemId: string, field: "title" | "note", value: string | null): void {
  const removed = work.items.has(itemId) ? undefined : work.removedItems.get(itemId);
  if (removed !== undefined && isStale(work, removed.revision) && removed.item[field] !== value) {
    hold(work, itemSubject(removed.item, true), field, removed.item[field], value);
    return;
  }
  editItem(work, liveItem(work, itemId), field, value);
}

function topOrder(work: Work): number {
  let top = 0;
  for (const item of work.items.values()) top = Math.max(top, item.z);
  return top + 1;
}

/** Where an item lands when its order changes, and the neighbour that trades places with it. */
function reordered(work: Work, item: SceneItem, to: SceneOrderChange): { z: number; swap?: SceneItem } {
  const others = [...work.items.values()].filter((other) => other.itemId !== item.itemId);
  const above = others.filter((other) => other.z > item.z).sort((a, b) => a.z - b.z);
  const below = others.filter((other) => other.z < item.z).sort((a, b) => b.z - a.z);
  if (to === "front") return { z: (above.at(-1)?.z ?? item.z - 1) + 1 };
  if (to === "back") return { z: (below.at(-1)?.z ?? item.z + 1) - 1 };
  const swap = (to === "forward" ? above : below)[0];
  return swap === undefined ? { z: item.z } : { z: swap.z, swap };
}

function moveInOrder(work: Work, item: SceneItem, to: SceneOrderChange): void {
  const { z, swap } = reordered(work, item, to);
  if (z !== item.z) {
    writeItem(work, item, "order", z);
    // The neighbour gives way. Nobody chose its order, so an edit to it made meanwhile is not stale.
    if (swap !== undefined) work.items.set(swap.itemId, { ...swap, z: item.z, revision: work.next, updatedAt: work.at });
  }
  settle(work, "item", item.itemId, "order", z);
}

function putInGroup(work: Work, item: SceneItem, group: GroupDraft): void {
  if (group !== null && !work.groups.has(group.groupId)) {
    if (work.groups.size >= WORKSPACE_LIMITS.groupsPerScene) {
      throw new Refusal("SCENE_FULL", "this scene holds as many groups as it can");
    }
    work.groups.set(group.groupId, { groupId: group.groupId, title: group.title, revision: work.next, titleRevision: work.next });
    work.removedGroups.delete(group.groupId);
  }
  writeItem(work, item, "group", group?.groupId ?? null);
  settle(work, "item", item.itemId, "group", group?.groupId ?? null);
}

/** A group with nothing in it is gone, and so is any question about what to call it. */
function dropEmptyGroups(work: Work): void {
  const used = new Set<string | null>([...work.items.values()].map((item) => item.groupId));
  for (const groupId of [...work.groups.keys()]) {
    if (used.has(groupId)) continue;
    work.groups.delete(groupId);
    work.removedGroups.set(groupId, work.next);
    for (const conflict of conflictsAbout(work, "group", groupId)) closeConflict(work, conflict);
    work.changed = true;
  }
}

function removeItem(work: Work, item: SceneItem): void {
  work.items.delete(item.itemId);
  work.removedItems.set(item.itemId, { item, revision: work.next });
  work.changed = true;
  for (const conflict of conflictsAbout(work, "item", item.itemId)) {
    // Words somebody wrote outlive the item, unless the person removing it had already seen them. An earlier command of
    // the same request may have moved the conflict to its own revision, which says nothing about another screen's draft.
    const words = conflict.field === "title" || conflict.field === "note";
    const others = conflict.revision > work.base && conflict.drafts.some((draft) => draft.clientId !== work.clientId);
    if (words && (others || isStale(work, conflict.revision))) putConflict(work, { ...conflict, subject: itemSubject(item, true) });
    else closeConflict(work, conflict);
  }
  dropEmptyGroups(work);
}

/** Put an item back as it was, on top, because somebody chose what they had written on it. */
function restoreItem(work: Work, item: SceneItem): SceneItem {
  if (work.items.size >= WORKSPACE_LIMITS.itemsPerScene) {
    throw new Refusal("SCENE_FULL", "this scene holds as many items as it can");
  }
  const restored: SceneItem = {
    ...item,
    z: topOrder(work),
    groupId: item.groupId !== null && work.groups.has(item.groupId) ? item.groupId : null,
    revision: work.next,
    fieldRevisions: freshFieldRevisions(work.next),
    updatedAt: work.at,
  };
  work.removedItems.delete(item.itemId);
  work.items.set(item.itemId, restored);
  work.changed = true;
  reattach(work, restored);
  return restored;
}

/** What waited beside an item that was gone is about one that is here again. */
function reattach(work: Work, item: SceneItem): void {
  for (const conflict of conflictsAbout(work, "item", item.itemId)) putConflict(work, { ...conflict, subject: itemSubject(item, false) });
}

/* ------------------------------------------------------------------ *
 * Commands
 * ------------------------------------------------------------------ */

function addItem(
  state: SceneState,
  work: Work,
  command: Extract<SceneCommand, { type: "item.add" }>,
  checkTarget: SceneEditContext["checkTarget"],
): void {
  const again = command.again === true;
  // Back already is what was asked for.
  if (again && work.items.has(command.itemId)) return;
  const taken = work.removedItems.get(command.itemId);
  // The id goes on meaning what it meant, so it cannot come back as something else.
  if (again && taken !== undefined && !sameValue(taken.item.target, command.target)) {
    throw new Refusal("ITEM_EXISTS", "an item by that id was something else");
  }
  if (!again && (work.items.has(command.itemId) || work.removedItems.has(command.itemId))) {
    throw new Refusal("ITEM_EXISTS", "an item by that id is, or was, on this scene");
  }
  // By the number in the base, whatever history it is from: past this point a repeat of it would still be on record.
  if (revisionOfCursor(command.base) < state.retainedFrom) {
    throw new Refusal("BASE_EXPIRED", "this addition is older than the changes this node keeps; add it again");
  }
  if (work.items.size >= WORKSPACE_LIMITS.itemsPerScene) {
    throw new Refusal("SCENE_FULL", "this scene holds as many items as it can");
  }
  const refusal = checkTarget?.(command.target);
  if (refusal !== undefined) throw new Refusal(refusal.code, refusal.message);
  const item: SceneItem = {
    itemId: command.itemId,
    target: command.target,
    title: command.title ?? null,
    note: command.note ?? null,
    position: command.position,
    size: command.size,
    z: topOrder(work),
    groupId: null,
    pinned: false,
    revision: work.next,
    fieldRevisions: freshFieldRevisions(work.next),
    createdAt: work.removedItems.get(command.itemId)?.item.createdAt ?? work.at,
    updatedAt: work.at,
  };
  work.removedItems.delete(item.itemId);
  work.items.set(item.itemId, item);
  work.changed = true;
  reattach(work, item);
}

/** Put items in a group, or out of any when `group` is `null`. Each one that somebody has regrouped since is held. */
function regroup(work: Work, itemIds: readonly SceneItemId[], group: GroupDraft): void {
  const wanted = group?.groupId ?? null;
  for (const itemId of new Set(itemIds)) {
    const item = work.items.get(itemId);
    if (item === undefined) work.skipped.add(itemId);
    else if (item.groupId === wanted) continue;
    else if (isStale(work, item.fieldRevisions.group)) hold(work, itemSubject(item, false), "group", item.groupId, group);
    else putInGroup(work, item, group);
  }
  dropEmptyGroups(work);
}

function renameGroup(work: Work, group: SceneGroup, title: string | null): void {
  if (isStale(work, group.titleRevision)) {
    if (group.title !== title) {
      hold(work, { kind: "group", id: group.groupId, title: group.title, removed: false }, "title", group.title, title);
    }
    return;
  }
  if (group.title !== title) {
    work.groups.set(group.groupId, { ...group, title, revision: work.next, titleRevision: work.next });
    work.changed = true;
  }
  settle(work, "group", group.groupId, "title", title);
}

type Placement = Extract<SceneCommand, { type: "layout.apply" }>["placements"][number];
const GEOMETRY = ["position", "size"] as const;

/** Put items where a layout wants them. `mayMove` decides, for each part of each item, whether the layout still can. */
function place(
  work: Work,
  placements: readonly Placement[],
  mayMove: (item: SceneItem, field: (typeof GEOMETRY)[number]) => boolean,
): Placement[] {
  const before = new Map<string, Placement>();
  for (const placement of placements) {
    for (const field of GEOMETRY) {
      const value = placement[field];
      if (value === undefined) continue;
      const item = work.items.get(placement.itemId);
      if (item === undefined || item.pinned || !mayMove(item, field)) {
        work.skipped.add(placement.itemId);
        continue;
      }
      if (sameValue(item[field], value)) continue;
      // The first value met is the one before the layout, however often the layout names the item.
      before.set(item.itemId, { [field]: item[field], ...before.get(item.itemId), itemId: item.itemId });
      writeItem(work, item, field, value);
      settle(work, "item", item.itemId, field, value);
    }
  }
  return [...before.values()];
}

function run(state: SceneState, work: Work, command: SceneCommand, context: SceneEditContext): void {
  switch (command.type) {
    case "item.add":
      return addItem(state, work, command, context.checkTarget);
    case "item.move":
      return editItem(work, liveItem(work, command.itemId), "position", command.position);
    case "item.resize":
      return editItem(work, liveItem(work, command.itemId), "size", command.size);
    case "item.pin":
      return editItem(work, liveItem(work, command.itemId), "pinned", command.pinned);
    case "item.rename":
      return editText(work, command.itemId, "title", command.title);
    case "note.edit":
      return editText(work, command.itemId, "note", command.note);
    case "item.reorder": {
      const item = liveItem(work, command.itemId);
      if (isStale(work, item.fieldRevisions.order)) return hold(work, itemSubject(item, false), "order", item.z, command.to);
      return moveInOrder(work, item, command.to);
    }
    case "item.remove": {
      const item = work.items.get(command.itemId);
      // Already gone is what was asked for.
      if (item === undefined) return;
      if (REASONS_TO_KEEP.some((reason) => isStale(work, item.fieldRevisions[reason]))) {
        return hold(work, itemSubject(item, false), "removed", false, true);
      }
      return removeItem(work, item);
    }
    case "item.group": {
      const title = work.groups.get(command.groupId)?.title ?? command.title ?? null;
      return regroup(work, command.itemIds, { groupId: command.groupId, title });
    }
    case "item.ungroup":
      return regroup(work, command.itemIds, null);
    case "group.rename": {
      const group = work.groups.get(command.groupId);
      if (group === undefined) throw new Refusal("GROUP_UNKNOWN", "there is no such group on this scene");
      return renameGroup(work, group, command.title);
    }
    case "layout.apply": {
      const restores = place(work, command.placements, (item, field) => !isStale(work, item.fieldRevisions[field]));
      if (restores.length === 0) return;
      work.lastLayout = { commandId: command.commandId, clientId: work.clientId, revision: work.next, at: work.at, restores };
      work.lastLayoutRevision = work.next;
      return;
    }
    case "layout.undo": {
      const layout = work.lastLayout;
      if (layout === null || layout.commandId !== command.layoutCommandId) {
        throw new Refusal("LAYOUT_NOT_UNDOABLE", "only the last layout can be undone, once");
      }
      place(work, layout.restores, (item, field) => item.fieldRevisions[field] === layout.revision);
      work.lastLayout = null;
      work.lastLayoutRevision = work.next;
      work.changed = true;
      return;
    }
  }
}

/** Apply one command. A refusal answers with the state it was given, untouched. */
export function applySceneCommand(
  state: SceneState,
  command: SceneCommand,
  context: SceneEditContext,
): { state: SceneState; outcome: SceneCommandVerdict } {
  const { commandId } = command;
  const named = revisionOfCursor(command.base);
  const work = begin(state, {
    // A revision this scene has not reached is one of another history, and says nothing about this one.
    base: context.base ?? (named > state.revision ? 0 : named),
    commandId,
    clientId: context.clientId,
    at: context.at,
    own: context.ownRevisions,
  });
  try {
    run(state, work, command, context);
  } catch (cause) {
    if (!(cause instanceof Refusal)) throw cause;
    const code = cause.code as SceneRejectionCode;
    return { state, outcome: { commandId, status: "rejected", revision: state.revision, code, message: cause.message } };
  }
  const after = finish(state, work);
  const { revision } = after;
  const skippedItemIds = [...work.skipped];
  return {
    state: after,
    outcome:
      work.heldIn.size > 0
        ? { commandId, status: "conflict", revision, conflictIds: [...work.heldIn], skippedItemIds }
        : { commandId, status: "applied", revision, changed: work.changed, skippedItemIds },
  };
}

/* ------------------------------------------------------------------ *
 * Resolving a conflict
 * ------------------------------------------------------------------ */

export type SceneResolution =
  | { ok: true; state: SceneState }
  | { ok: false; code: SceneResolutionCode; message: string };

/**
 * Close a conflict with a person's choice.
 *
 * Once, and only against the conflict the person was shown: a draft or a newer value that arrived meanwhile refuses the
 * choice instead of being decided unseen. It writes to the scene and nowhere else.
 */
export function resolveSceneConflict(
  state: SceneState,
  request: { conflictId: string; expectedRevision: number; choice: SceneConflictChoice; commandId: string },
  context: Pick<SceneEditContext, "clientId" | "at">,
): SceneResolution {
  const conflict = state.conflicts.get(request.conflictId);
  if (conflict === undefined) {
    return state.closedConflicts.has(request.conflictId)
      ? { ok: false, code: "CONFLICT_ALREADY_RESOLVED", message: "somebody already resolved this conflict" }
      : { ok: false, code: "CONFLICT_UNKNOWN", message: "there is no such conflict on this scene" };
  }
  if (conflict.revision !== request.expectedRevision) {
    return { ok: false, code: "CONFLICT_CHANGED", message: "this conflict changed since it was shown; look at it again" };
  }
  // What the person chose from is not stale: the conflict's own revision has just been checked. Nothing newer was seen.
  const work = begin(state, { base: conflict.revision, commandId: request.commandId, clientId: context.clientId, at: context.at });
  try {
    closeConflict(work, conflict);
    if (request.choice.use !== "current") writeChoice(work, conflict, chosenValue(conflict, request.choice));
    dropEmptyGroups(work);
  } catch (cause) {
    if (!(cause instanceof Refusal)) throw cause;
    return { ok: false, code: cause.code as SceneResolutionCode, message: cause.message };
  }
  return { ok: true, state: finish(state, work) };
}

function chosenValue(conflict: SceneConflict, choice: Exclude<SceneConflictChoice, { use: "current" }>): unknown {
  if (choice.use === "draft") {
    const draft = (conflict.drafts as readonly Draft[]).find((entry) => entry.commandId === choice.commandId);
    if (draft === undefined) throw new Refusal("CHOICE_NOT_POSSIBLE", "that draft is not part of this conflict");
    return draft.value;
  }
  const oneLine = choice.text.length <= WORKSPACE_LIMITS.titleMaxChars && !/[\n\t]/.test(choice.text);
  if (conflict.field === "note" || (conflict.field === "title" && oneLine)) return choice.text;
  throw new Refusal("CHOICE_NOT_POSSIBLE", "that text cannot settle this conflict");
}

function writeChoice(work: Work, conflict: SceneConflict, value: unknown): void {
  const { subject, field } = conflict;
  if (subject.kind === "group") {
    const group = work.groups.get(subject.id);
    // An open conflict about a group means the group is there: it closes with the group.
    if (group !== undefined) {
      work.groups.set(group.groupId, { ...group, title: value as string | null, revision: work.next, titleRevision: work.next });
    }
    return;
  }
  const removed = work.items.has(subject.id) ? undefined : work.removedItems.get(subject.id);
  const item = removed === undefined ? work.items.get(subject.id) : restoreItem(work, removed.item);
  if (item === undefined) throw new Refusal("CHOICE_NOT_POSSIBLE", "that item is gone; keep what the scene holds");
  if (field === "removed") removeItem(work, item);
  else if (field === "order") moveInOrder(work, item, value as SceneOrderChange);
  else if (field === "group") putInGroup(work, item, value as GroupDraft);
  else writeItem(work, item, field, value);
}

/* ------------------------------------------------------------------ *
 * Snapshots and deltas
 * ------------------------------------------------------------------ */

/** Nearest last, so drawing the list in order draws the scene. */
export function itemsInOrder(state: Pick<SceneState, "items">): SceneItem[] {
  return [...state.items.values()].sort((a, b) => a.z - b.z || (a.itemId < b.itemId ? -1 : 1));
}

export function sceneSnapshotOf(state: SceneState, at: Pick<SceneSnapshot, "sceneId" | "workspaceId" | "cursor">): SceneSnapshot {
  return {
    v: 1,
    sceneId: at.sceneId,
    workspaceId: at.workspaceId,
    revision: state.revision,
    cursor: at.cursor,
    retainedFrom: state.retainedFrom,
    items: itemsInOrder(state),
    groups: [...state.groups.values()],
    conflicts: [...state.conflicts.values()],
    lastLayout: state.lastLayout,
  };
}

export function sceneStateOf(snapshot: SceneSnapshot): ConfirmedScene {
  return {
    ...EMPTY_SCENE,
    revision: snapshot.revision,
    cursor: snapshot.cursor,
    retainedFrom: snapshot.retainedFrom,
    items: new Map(snapshot.items.map((item) => [item.itemId, item])),
    groups: new Map(snapshot.groups.map((group) => [group.groupId, group])),
    conflicts: new Map(snapshot.conflicts.map((conflict) => [conflict.conflictId, conflict])),
    lastLayout: snapshot.lastLayout,
    lastLayoutRevision: snapshot.revision,
  };
}

/**
 * Bring a scene up to date. A delta that ends where the scene is holds nothing new. One that starts anywhere else cannot
 * be used and answers `undefined`: whether two cursors are of one history is not for a client to say.
 */
export function applySceneDelta(state: ConfirmedScene, delta: SceneDelta): ConfirmedScene | undefined {
  if (delta.cursor === state.cursor) return state;
  if (delta.from !== state.cursor) return undefined;
  const items = new Map(state.items);
  const groups = new Map(state.groups);
  const conflicts = new Map(state.conflicts);
  for (const itemId of delta.removedItemIds) items.delete(itemId);
  for (const groupId of delta.removedGroupIds) groups.delete(groupId);
  for (const conflictId of delta.closedConflictIds) conflicts.delete(conflictId);
  for (const item of delta.items) items.set(item.itemId, item);
  for (const group of delta.groups) groups.set(group.groupId, group);
  for (const conflict of delta.conflicts) conflicts.set(conflict.conflictId, conflict);
  return {
    ...state,
    revision: delta.revision,
    cursor: delta.cursor,
    retainedFrom: delta.retainedFrom,
    items,
    groups,
    conflicts,
    ...(delta.lastLayout === undefined ? {} : { lastLayout: delta.lastLayout, lastLayoutRevision: delta.revision }),
  };
}
