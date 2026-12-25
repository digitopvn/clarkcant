import type { SceneEdit, SceneItem, SceneItemId, ScenePoint, SceneSize } from "@clarkcant/contracts";

import type { SceneDispatch, TextStorage, VisibleScene } from "../workspace/index.ts";

/**
 * What this screen did to the canvas, so that it can be taken back and done again.
 *
 * Every step is plain data and is kept with the tab: a reload, or a page the browser put to sleep, must not be what makes
 * a removed note impossible to get back. A step is only taken back while what it left is still there. Where somebody has
 * changed the same thing since, it is their change that stays.
 */

type ItemId = SceneItemId;
type GroupId = NonNullable<SceneItem["groupId"]>;
interface Box {
  position?: ScenePoint;
  size?: SceneSize;
}
type Titles = Readonly<Record<string, string | null>>;
interface Member {
  itemId: ItemId;
  groupId: GroupId | null;
}

/** `at`: when it was done, or done again. It says whether this or a change inside a view was the newer. */
export type CanvasStep = StepTaken & { at?: string };

type StepTaken =
  /** `commandId`: the one command that arranged them all, which the node can take back exactly. */
  | { kind: "arranged"; placements: readonly { itemId: ItemId; from: Box; to: Box }[]; commandId?: string }
  /** `item`: as it was when it was last put there or taken off. */
  | { kind: "added"; itemId: ItemId; item?: SceneItem }
  | { kind: "removed"; items: readonly SceneItem[]; titles: Titles }
  | { kind: "grouped"; groupId: GroupId; members: readonly Member[]; titles: Titles }
  | { kind: "ungrouped"; members: readonly Member[]; titles: Titles }
  | { kind: "renamed"; of: "item" | "group"; id: string; from: string | null; to: string | null }
  | { kind: "pinned"; itemIds: readonly ItemId[]; pinned: boolean }
  | { kind: "wrote"; itemId: ItemId; from: string | null; to: string | null }
  | { kind: "selected"; from: readonly ItemId[]; to: readonly ItemId[] }
  /** Brought in front of, or sent behind, the things in `past`. */
  | { kind: "reordered"; itemId: ItemId; to: "front" | "back"; past: readonly ItemId[] }
  /** What one request did, in the order it was done. */
  | { kind: "several"; steps: readonly CanvasStep[] };

export interface CanvasHistoryDeps {
  storage: TextStorage;
  key: string;
  scene: () => VisibleScene | null;
  edit: (change: SceneEdit) => SceneDispatch;
  select: (itemIds: readonly ItemId[]) => void;
  changed: (can: { undoable: boolean; redoable: boolean }) => void;
  now?: () => Date;
}

/** `kept`: the change could not be sent now, so the step is still there for later. */
export type HistoryResult = "done" | "changed-since" | "kept" | "nothing";

const STEPS_MAX = 50;
const VERSION = 1;
interface Kept {
  version: typeof VERSION;
  sceneId: string;
  undos: CanvasStep[];
  redos: CanvasStep[];
  /** Where in `undos` the step is that the last sentence made. */
  asked?: number;
}

const sameBox = (item: SceneItem, box: Box): boolean =>
  (box.position === undefined || (item.position.x === box.position.x && item.position.y === box.position.y)) &&
  (box.size === undefined || (item.size.width === box.size.width && item.size.height === box.size.height));

/** Nobody has written in it since. Taking it away would take their words with it. */
const saysTheSame = (item: SceneItem, before: SceneItem): boolean => item.title === before.title && item.note === before.note;

export const titlesOf = (scene: VisibleScene | null): Titles => Object.fromEntries((scene?.groups ?? []).map((group) => [group.groupId, group.title]));

function readKept(storage: TextStorage, key: string): Kept | undefined {
  try {
    const kept = JSON.parse(storage.getItem(key) ?? "null") as Kept | null;
    return kept?.version === VERSION && [kept.undos, kept.redos].every(Array.isArray) ? kept : undefined;
  } catch {
    return undefined;
  }
}

export function createCanvasHistory(deps: CanvasHistoryDeps) {
  const { storage, key, scene } = deps;
  const kept = readKept(storage, key);
  let undos: readonly CanvasStep[] = kept?.undos ?? [];
  let redos: readonly CanvasStep[] = kept?.redos ?? [];
  let sceneId = kept?.sceneId;
  let asked = undos[kept?.asked ?? -1];
  /** Set when a change could not be sent at all, which says nothing about whether it still could be. */
  let unsent = false;
  /** Where steps go while they are all part of one request. */
  let together: CanvasStep[] | undefined;
  /** Counts every change to what can be taken back or done again. */
  let version = 0;
  const stamped = (step: CanvasStep): CanvasStep => ({ ...step, at: (deps.now ?? (() => new Date()))().toISOString() });

  const itemOf = (itemId: ItemId): SceneItem | undefined => scene()?.items.find((item) => item.itemId === itemId);
  const groupOf = (groupId: string) => scene()?.groups.find((group) => group.groupId === groupId);
  const send = (change: SceneEdit): SceneDispatch => {
    const sent = deps.edit(change);
    if (!sent.ok && sent.code !== "INVALID_EDIT") unsent = true;
    return sent;
  };

  function save(): void {
    try {
      if (undos.length === 0 && redos.length === 0) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify({ version: VERSION, sceneId: sceneId ?? "", undos: [...undos], redos: [...redos], ...(asked !== undefined && undos.includes(asked) && { asked: undos.indexOf(asked) }) } satisfies Kept));
    } catch {
      // Full or blocked: it can still be taken back for as long as the page is open.
    }
  }
  function keep(next: { undos?: readonly CanvasStep[]; redos?: readonly CanvasStep[] }): void {
    undos = (next.undos ?? undos).slice(-STEPS_MAX);
    redos = (next.redos ?? redos).slice(-STEPS_MAX);
    version += 1;
    save();
    deps.changed({ undoable: undos.length > 0, redoable: redos.length > 0 });
  }
  /** Steps of another scene name nothing on this one. */
  function here(): boolean {
    const current = scene()?.sceneId;
    if (current === undefined) return false;
    if (sceneId !== undefined && sceneId !== "" && sceneId !== current) keep({ undos: [], redos: [] });
    sceneId = current;
    return true;
  }

  /* ---------------------------------- on top or below ---------------------------------- */

  /** What the item would jump over on its way there, so what is in front of it or behind it now. */
  function past(itemId: ItemId, to: "front" | "back"): ItemId[] {
    const items = scene()?.items ?? [];
    const at = items.findIndex((item) => item.itemId === itemId);
    if (at === -1) return [];
    return (to === "front" ? items.slice(at + 1) : items.slice(0, at)).map((item) => item.itemId);
  }

  /**
   * One place at a time back to the other side of what it jumped over, so that everything else, including what has been
   * put there since, stays in its order. One of them that has gone over to the other side again since is somebody's newer
   * choice, and nothing is moved.
   */
  function restack({ itemId, to, past: jumped }: Extract<CanvasStep, { kind: "reordered" }>): boolean {
    const now = (): { at: number; others: number[] } => {
      const items = scene()?.items ?? [];
      return {
        at: items.findIndex((item) => item.itemId === itemId),
        others: jumped.map((other) => items.findIndex((item) => item.itemId === other)).filter((index) => index !== -1),
      };
    };
    const { at, others } = now();
    const still = (index: number): boolean => (to === "front" ? index < at : index > at);
    const item = itemOf(itemId);
    if (item === undefined || others.length === 0 || !others.every(still)) return false;
    for (let left = scene()?.items.length ?? 0; left > 0; left -= 1) {
      const { at: here, others: theirs } = now();
      if (to === "front" ? here < Math.min(...theirs) : here > Math.max(...theirs)) return true;
      if (!send({ type: "item.reorder", itemId: item.itemId, to: to === "front" ? "backward" : "forward" }).ok) return false;
    }
    return true;
  }

  /* ---------------------------------- putting back ---------------------------------- */

  /** In the group they were in; one that has gone since is made again under its name. */
  function groupAgain(groupId: GroupId, itemIds: ItemId[], titles: Titles): boolean {
    const title = titles[groupId];
    return send({ type: "item.group", groupId, itemIds, ...(groupOf(groupId) !== undefined || title == null ? {} : { title }) }).ok;
  }

  /** Each item back in the group it was in, or in none. */
  function regroup(members: readonly Member[], titles: Titles): boolean {
    const alone = members.filter((entry) => entry.groupId === null).map((entry) => entry.itemId);
    let done = alone.length > 0 && send({ type: "item.ungroup", itemIds: alone }).ok;
    for (const groupId of new Set(members.flatMap((entry) => entry.groupId ?? []))) {
      done = groupAgain(groupId, members.filter((entry) => entry.groupId === groupId).map((entry) => entry.itemId), titles) || done;
    }
    return done;
  }

  /** Each thing again under the id it had, so that a choice, "back", a coding agent and an older step still mean it. */
  function putBack(items: readonly SceneItem[], titles: Titles): boolean {
    const groups = new Map<GroupId, ItemId[]>();
    let done = false;
    const back: SceneItem[] = [];
    const lowest = Math.min(...items.map((item) => item.z));
    const above = (scene()?.items ?? []).filter((item) => item.z > lowest);
    // From the back to the front, so what lay on top of another does so again.
    for (const item of [...items].sort((a, b) => a.z - b.z)) {
      const { itemId } = item;
      const sent = send({
        type: "item.add",
        itemId,
        target: item.target,
        position: item.position,
        size: item.size,
        ...(item.title === null ? {} : { title: item.title }),
        ...(item.note === null ? {} : { note: item.note }),
        again: true,
      });
      if (!sent.ok) break;
      done = true;
      back.push(item);
      if (item.pinned) send({ type: "item.pin", itemId, pinned: true });
      if (item.groupId !== null) groups.set(item.groupId, [...(groups.get(item.groupId) ?? []), itemId]);
    }
    for (const [groupId, itemIds] of groups) groupAgain(groupId, itemIds, titles);
    // They come back on top. What lay above one of them goes above it again.
    if (done && above.length > 0) {
      for (const { itemId } of [...above, ...back].sort((a, b) => a.z - b.z)) send({ type: "item.reorder", itemId, to: "front" });
    }
    return done;
  }

  const membersIn = (members: readonly Member[], groupId: GroupId | null): Member[] =>
    members.flatMap((entry) => {
      const item = itemOf(entry.itemId);
      return item !== undefined && item.groupId === groupId ? [{ itemId: item.itemId, groupId: entry.groupId }] : [];
    });

  /** The items that are still where `at` says, sent to where `to` says. */
  function arrange(step: Extract<CanvasStep, { kind: "arranged" }>, at: "from" | "to", to: "from" | "to"): SceneDispatch | undefined {
    const placements = step.placements.flatMap((entry) => {
      const item = itemOf(entry.itemId);
      return item !== undefined && sameBox(item, entry[at]) ? [{ itemId: item.itemId, ...entry[to] }] : [];
    });
    const [only] = placements;
    if (only === undefined) return undefined;
    const { itemId, position, size } = only;
    if (step.placements.length > 1 || (position !== undefined && size !== undefined)) return send({ type: "layout.apply", placements });
    if (position !== undefined) return send({ type: "item.move", itemId, position });
    return size === undefined ? undefined : send({ type: "item.resize", itemId, size });
  }

  /** The step as it is to be done again, or nothing when what it left has been changed since. */
  function takeBack(step: CanvasStep): CanvasStep | undefined {
    switch (step.kind) {
      case "arranged": {
        const layout = scene()?.lastLayout;
        // One taken off and put back since is new to the node, which would leave it out.
        const asPlaced = ({ itemId, to }: (typeof step.placements)[number]): boolean => {
          const item = itemOf(itemId);
          return item === undefined || !sameBox(item, to) || item.fieldRevisions[to.position === undefined ? "size" : "position"] === layout?.revision;
        };
        const exact = layout != null && layout.commandId === step.commandId && step.placements.every(asPlaced);
        return (exact ? send({ type: "layout.undo", layoutCommandId: layout.commandId }) : arrange(step, "to", "from"))?.ok === true ? step : undefined;
      }
      case "added": {
        const item = itemOf(step.itemId);
        return item !== undefined && saysTheSame(item, step.item ?? item) && send({ type: "item.remove", itemId: item.itemId }).ok ? { ...step, item } : undefined;
      }
      case "removed":
        // One a newer edit from another screen kept is still there, and putting it back would make a second.
        return putBack(step.items.filter((item) => itemOf(item.itemId) === undefined), step.titles) ? step : undefined;
      case "grouped": {
        const members = membersIn(step.members, step.groupId);
        return members.length > 0 && regroup(members, step.titles) ? step : undefined;
      }
      case "ungrouped": {
        const members = membersIn(step.members, null);
        return members.length > 0 && regroup(members, step.titles) ? step : undefined;
      }
      case "renamed":
        return rename(step, step.to, step.from) ? step : undefined;
      case "pinned":
        return pin(step.itemIds, step.pinned, !step.pinned) ? step : undefined;
      case "wrote":
        return write(step.itemId, step.to, step.from) ? step : undefined;
      case "selected":
        deps.select(step.from);
        return step;
      case "reordered":
        return restack(step) ? step : undefined;
      case "several":
        return several([...step.steps].reverse(), takeBack, (steps) => steps.reverse());
    }
  }

  /** The step as it is to be taken back again, or nothing when that is no longer possible. */
  function doAgain(step: CanvasStep): CanvasStep | undefined {
    switch (step.kind) {
      case "arranged": {
        const sent = arrange(step, "from", "to");
        return sent?.ok === true ? { kind: step.kind, placements: step.placements, commandId: sent.commandId } : undefined;
      }
      case "added":
        return step.item !== undefined && itemOf(step.itemId) === undefined && putBack([step.item], {}) ? step : undefined;
      case "removed": {
        const items = step.items.flatMap((before) => {
          const item = itemOf(before.itemId);
          return item !== undefined && saysTheSame(item, before) ? [item] : [];
        });
        const titles = { ...step.titles, ...titlesOf(scene()) };
        const gone = items.filter((item) => send({ type: "item.remove", itemId: item.itemId }).ok);
        return gone.length === 0 ? undefined : { kind: step.kind, items: gone, titles };
      }
      case "grouped": {
        const itemIds = step.members.flatMap((entry) => {
          const item = itemOf(entry.itemId);
          return item !== undefined && item.groupId === entry.groupId ? [item.itemId] : [];
        });
        return itemIds.length > 0 && groupAgain(step.groupId, itemIds, step.titles) ? step : undefined;
      }
      case "ungrouped": {
        const itemIds = step.members.flatMap((entry) => (entry.groupId === null ? [] : membersIn([entry], entry.groupId))).map((entry) => entry.itemId);
        return itemIds.length > 0 && send({ type: "item.ungroup", itemIds }).ok ? step : undefined;
      }
      case "renamed":
        return rename(step, step.from, step.to) ? step : undefined;
      case "pinned":
        return pin(step.itemIds, !step.pinned, step.pinned) ? step : undefined;
      case "wrote":
        return write(step.itemId, step.from, step.to) ? step : undefined;
      case "selected":
        deps.select(step.to);
        return step;
      case "reordered": {
        const item = itemOf(step.itemId);
        const jumped = item === undefined ? [] : past(item.itemId, step.to);
        return item !== undefined && jumped.length > 0 && send({ type: "item.reorder", itemId: item.itemId, to: step.to }).ok ? { ...step, past: jumped } : undefined;
      }
      case "several":
        return several(step.steps, doAgain);
    }
  }

  /** Each of them in this order, or nothing when none could be. What somebody else has changed since is theirs and stays. */
  function several(steps: readonly CanvasStep[], act: (step: CanvasStep) => CanvasStep | undefined, asDone = (done: CanvasStep[]) => done): CanvasStep | undefined {
    const done = steps.flatMap((step) => act(step) ?? []);
    return done.length === 0 ? undefined : { kind: "several", steps: asDone(done) };
  }

  function rename({ of, id }: Extract<CanvasStep, { kind: "renamed" }>, from: string | null, to: string | null): boolean {
    // SAFETY: `of` says which kind of id was kept with the step.
    const item = of === "item" ? itemOf(id as ItemId) : undefined;
    const group = of === "group" ? groupOf(id) : undefined;
    if (item !== undefined) return item.title === from && send({ type: "item.rename", itemId: item.itemId, title: to }).ok;
    return group !== undefined && group.title === from && send({ type: "group.rename", groupId: group.groupId, title: to }).ok;
  }
  const pin = (itemIds: readonly ItemId[], from: boolean, to: boolean): boolean =>
    itemIds
      .map((itemId) => {
        const item = itemOf(itemId);
        return item?.pinned === from && send({ type: "item.pin", itemId: item.itemId, pinned: to }).ok;
      })
      .some(Boolean);
  function write(itemId: ItemId, from: string | null, to: string | null): boolean {
    const item = itemOf(itemId);
    return item !== undefined && item.note === from && send({ type: "note.edit", itemId: item.itemId, note: to }).ok;
  }

  /** The newest of `steps` that fits, carried out one way. One that is no longer possible is dropped, and a later try reaches the one before. */
  function go(read: () => readonly CanvasStep[], fits: (step: CanvasStep) => boolean, act: (step: CanvasStep) => CanvasStep | undefined, moved: (rest: readonly CanvasStep[], step: CanvasStep | undefined) => void): HistoryResult {
    if (!here()) return "kept";
    const steps = read();
    const step = steps.findLast(fits);
    if (step === undefined) return "nothing";
    unsent = false;
    const next = act(step);
    // Also when part of it went: the whole step stays, and doing it again skips what is already done.
    if (unsent) return "kept";
    moved(steps.filter((other) => other !== step), next);
    return next === undefined ? "changed-since" : "done";
  }
  const back = (fits: (step: CanvasStep) => boolean): HistoryResult =>
    go(() => undos, fits, takeBack, (rest, step) => keep({ undos: rest, ...(step === undefined ? {} : { redos: [...redos, step] }) }));

  return {
    past,
    can: () => ({ undoable: undos.length > 0, redoable: redos.length > 0 }),
    /** Something new was done, after which what had been taken back is not done again. */
    record(step: CanvasStep): void {
      here();
      const item = step.kind === "added" ? itemOf(step.itemId) : undefined;
      const whole = stamped(step.kind === "added" && item !== undefined ? { ...step, item } : step);
      if (together === undefined) keep({ undos: [...undos, whole], redos: [] });
      else together.push(whole);
    },
    /** Everything `act` does is one step, the one this returns: it was asked for at once and is taken back at once. */
    asOne(act: () => void): CanvasStep | undefined {
      // Already part of one request: its steps join that one.
      if (together !== undefined) {
        act();
        return undefined;
      }
      here();
      const steps: CanvasStep[] = (together = []);
      try {
        act();
      } finally {
        together = undefined;
      }
      const [first] = steps;
      if (first === undefined) return undefined;
      const step = steps.length === 1 ? first : stamped({ kind: "several", steps });
      keep({ undos: [...undos, step], redos: [] });
      return step;
    },
    /** The newest step that can be taken back. */
    latest: (): CanvasStep | undefined => undos.at(-1),
    /** Changes whenever what can be taken back or done again does. */
    version: (): number => version,
    /** The step the last sentence made: what "à nhầm, ảnh núi" takes back. Kept with the tab like the steps, so a reload in between loses nothing. */
    asked: (): CanvasStep | undefined => asked,
    setAsked(step: CanvasStep | undefined): void {
      asked = step;
      save();
    },
    /** One step taken back by itself, whatever was done after it. */
    undoStep: (step: CanvasStep): HistoryResult => back((other) => other === step),
    undo: (): HistoryResult => back(() => true),
    /** What was removed last, whatever was done after that. */
    undoRemoval: (): HistoryResult => back((step) => step.kind === "removed"),
    undoLayout: (): HistoryResult => back((step) => step.kind === "arranged"),
    redo: (): HistoryResult => go(() => redos, () => true, doAgain, (rest, step) => keep({ redos: rest, ...(step === undefined ? {} : { undos: [...undos, stamped(step)] }) })),
  };
}
