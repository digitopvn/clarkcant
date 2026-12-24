import { describe, expect, it } from "vitest";

import {
  EMPTY_SCENE,
  WORKSPACE_LIMITS,
  applySceneCommand,
  applySceneDelta,
  itemsInOrder,
  resolveSceneConflict,
  revisionMadeBy,
  sceneCommandSchema,
  sceneCursor,
  sceneSnapshotOf,
  sceneSnapshotSchema,
  sceneStateOf,
  type SceneCommand,
  type SceneCommandVerdict,
  type SceneEdit,
  type SceneState,
} from "../src/index.ts";

const AT = "2026-12-20T09:00:00.000Z" as never;
const desktop = "client_desktop" as never;
const tablet = "client_tablet" as never;

/** These rules read only the number in a cursor. Which history it is of, the node has settled before it asks them. */
const at = (revision: number, stamp = "0") => sceneCursor(revision, stamp.repeat(32));

let counter = 0;
function command(edit: SceneEdit, baseRevision: number, commandId = `cmd_${(counter += 1)}`): SceneCommand {
  return sceneCommandSchema.parse({ v: 1, commandId, base: at(baseRevision), ...edit });
}

/** Run edits in order, each against the newest revision unless it names another. */
function scene(...edits: SceneEdit[]): SceneState {
  let state = EMPTY_SCENE;
  for (const edit of edits) state = apply(state, edit).state;
  return state;
}

function apply(
  state: SceneState,
  edit: SceneEdit,
  options: { base?: number; clientId?: never; commandId?: string } = {},
): { state: SceneState; outcome: SceneCommandVerdict } {
  return applySceneCommand(state, command(edit, options.base ?? state.revision, options.commandId), {
    clientId: options.clientId ?? desktop,
    at: AT,
  });
}

const id = (name: string) => `sitem_${name}` as never;
const add = (name: string, extra: Partial<Extract<SceneEdit, { type: "item.add" }>> = {}): SceneEdit => ({
  type: "item.add",
  itemId: id(name),
  target: { kind: "note" },
  position: { x: 0, y: 0 },
  size: { width: 200, height: 100 },
  ...extra,
});
const rename = (name: string, title: string | null): SceneEdit => ({ type: "item.rename", itemId: id(name), title });

describe("edits made without seeing each other", () => {
  it("merges edits to different parts of one item, however old their base revision is", () => {
    const start = scene(add("a", { title: "Trip", note: "Book the train" }));
    const moved = apply(start, { type: "item.move", itemId: id("a"), position: { x: 40, y: 50 } });
    const resized = apply(moved.state, { type: "item.resize", itemId: id("a"), size: { width: 300, height: 90 } });
    const written = apply(resized.state, { type: "note.edit", itemId: id("a"), note: "Book the night train" }, { base: start.revision, clientId: tablet });

    expect(written.outcome).toMatchObject({ status: "applied", changed: true });
    expect(written.state.items.get("sitem_a")).toMatchObject({
      note: "Book the night train",
      position: { x: 40, y: 50 },
      size: { width: 300, height: 90 },
    });
    expect(written.state.conflicts.size).toBe(0);
  });

  it("keeps both titles when two screens rename one item, and goes on showing the first", () => {
    const start = scene(add("a", { title: "Trip" }));
    const first = apply(start, rename("a", "Trip to Huế"));
    const second = apply(first.state, rename("a", "Family trip"), { base: start.revision, clientId: tablet, commandId: "cmd_tablet" });

    expect(second.outcome).toMatchObject({ status: "conflict", conflictIds: ["sconf_tablet"] });
    expect(second.state.items.get("sitem_a")?.title).toBe("Trip to Huế");
    expect([...second.state.conflicts.values()]).toMatchObject([
      { field: "title", current: "Trip to Huế", drafts: [{ clientId: "client_tablet", value: "Family trip" }] },
    ]);
  });

  it("holds a stale edit to every part of an item instead of writing it", () => {
    const start = scene(add("a"), add("b"));
    const stale: [SceneEdit, SceneEdit][] = [
      [{ type: "item.move", itemId: id("a"), position: { x: 1, y: 1 } }, { type: "item.move", itemId: id("a"), position: { x: 2, y: 2 } }],
      [{ type: "item.resize", itemId: id("a"), size: { width: 10, height: 10 } }, { type: "item.resize", itemId: id("a"), size: { width: 20, height: 20 } }],
      [{ type: "item.reorder", itemId: id("a"), to: "front" }, { type: "item.reorder", itemId: id("a"), to: "back" }],
      [{ type: "item.group", itemIds: [id("a")], groupId: "sgrp_1" as never }, { type: "item.group", itemIds: [id("a")], groupId: "sgrp_2" as never }],
      [{ type: "note.edit", itemId: id("a"), note: "one" }, { type: "note.edit", itemId: id("a"), note: "two" }],
    ];
    for (const [newer, older] of stale) {
      const ahead = apply(start, newer);
      const held = apply(ahead.state, older, { base: start.revision, clientId: tablet });
      expect(held.outcome.status, older.type).toBe("conflict");
      const strip = (state: SceneState) => [...state.items.values()];
      expect(strip(held.state), older.type).toEqual(strip(ahead.state));
    }
  });

  it("does not call it a conflict when both screens wrote the same thing", () => {
    const start = scene(add("a"));
    const first = apply(start, rename("a", "Budget"));
    const second = apply(first.state, rename("a", "Budget"), { base: start.revision, clientId: tablet });
    expect(second.outcome).toMatchObject({ status: "applied", changed: false, revision: first.state.revision });
  });

  it("replaces a screen's older draft with its newer one and keeps the other screens' drafts", () => {
    const start = scene(add("a"));
    const ahead = apply(start, rename("a", "One")).state;
    const held = apply(ahead, rename("a", "Two"), { base: start.revision, clientId: tablet }).state;
    const phone = apply(held, rename("a", "Three"), { base: start.revision, clientId: "client_phone" as never }).state;
    const again = apply(phone, rename("a", "Two, again"), { base: start.revision, clientId: tablet }).state;
    const [conflict] = [...again.conflicts.values()];
    expect(conflict?.drafts.map((draft) => draft.value)).toEqual(["Three", "Two, again"]);
  });

  it("closes a conflict when a person who has seen the newer value writes a new one", () => {
    const start = scene(add("a"));
    const ahead = apply(start, rename("a", "One")).state;
    const held = apply(ahead, rename("a", "Two"), { base: start.revision, clientId: tablet }).state;
    const settled = apply(held, rename("a", "Both"), { clientId: tablet }).state;
    expect(settled.conflicts.size).toBe(0);
    expect(settled.items.get("sitem_a")?.title).toBe("Both");
  });

  it("lets a later command of the same request build on an earlier one", () => {
    const first = apply(EMPTY_SCENE, add("a"));
    const own = new Set([revisionMadeBy(first.outcome) ?? -1]);
    const moved = applySceneCommand(first.state, command({ type: "item.move", itemId: id("a"), position: { x: 9, y: 9 } }, 0), {
      clientId: desktop,
      at: AT,
      ownRevisions: own,
    });
    expect(moved.outcome).toMatchObject({ status: "applied", changed: true });
    // Without knowing that the same request made the item, the same command would be stale.
    const alone = apply(first.state, { type: "item.move", itemId: id("a"), position: { x: 9, y: 9 } }, { base: 0 });
    expect(alone.outcome.status).toBe("conflict");
  });

  it("keeps two conflicts apart when the ids of the commands that made them run into each other", () => {
    const start = scene(add("a"), add("b"), add("c"));
    const ahead = apply(start, rename("c", "Desktop")).state;
    const words = apply(ahead, rename("c", "Tablet"), { base: start.revision, clientId: tablet, commandId: "cmd_x-1" }).state;
    const both = (groupId: string): SceneEdit => ({ type: "item.group", itemIds: [id("a"), id("b")], groupId: groupId as never });
    const grouped = apply(words, both("sgrp_1")).state;
    const held = apply(grouped, both("sgrp_2"), { base: start.revision, clientId: tablet, commandId: "cmd_x" });
    expect([...held.state.conflicts.values()].map(({ field, subject }) => [field, subject.id])).toEqual([
      ["title", "sitem_c"], ["group", "sitem_a"], ["group", "sitem_b"],
    ]);
    expect(held.outcome).toMatchObject({ status: "conflict", conflictIds: ["sconf_x", "sconf_x-2"] });
  });

  it("takes an edit made on a scene this one never was as made knowing nothing: it asks where it differs", () => {
    const state = scene(add("a", { title: "Here" }));
    const ahead = apply(state, rename("a", "There"), { base: state.revision + 5, commandId: "cmd_ahead" });
    expect(ahead.outcome).toMatchObject({ status: "conflict", conflictIds: ["sconf_ahead"] });
    expect(ahead.state.items.get("sitem_a")?.title).toBe("Here");
    expect(ahead.state.conflicts.get("sconf_ahead")).toMatchObject({ drafts: [{ value: "There", baseRevision: 0 }] });
    expect(apply(state, rename("a", "Here"), { base: state.revision + 5 }).outcome).toMatchObject({ status: "applied", changed: false });

    // A number the scene does have is no better when the node says it is of another history.
    const later = command(rename("a", "There"), state.revision);
    expect(applySceneCommand(state, later, { clientId: tablet, at: AT }).outcome).toMatchObject({ status: "applied" });
    expect(applySceneCommand(state, later, { clientId: tablet, at: AT, base: 0 }).outcome).toMatchObject({ status: "conflict" });
  });
});

describe("resolving a conflict", () => {
  function conflicted() {
    const start = scene(add("a", { title: "Trip" }));
    const ahead = apply(start, rename("a", "Desktop")).state;
    const state = apply(ahead, rename("a", "Tablet"), { base: start.revision, clientId: tablet, commandId: "cmd_t" }).state;
    const conflict = state.conflicts.get("sconf_t");
    if (conflict === undefined) throw new Error("expected a conflict");
    return { state, conflict, base: start.revision };
  }
  const resolve = (state: SceneState, expectedRevision: number, choice: Parameters<typeof resolveSceneConflict>[1]["choice"]) =>
    resolveSceneConflict(state, { conflictId: "sconf_t", expectedRevision, choice, commandId: "cmd_r" }, { clientId: desktop, at: AT });

  it("applies the chosen draft, the current value or a third text", () => {
    const { state, conflict } = conflicted();
    const cases = [
      [{ use: "draft", commandId: "cmd_t" }, "Tablet"],
      [{ use: "current" }, "Desktop"],
      [{ use: "text", text: "Both of them" }, "Both of them"],
    ] as const;
    for (const [choice, title] of cases) {
      const result = resolve(state, conflict.revision, choice as never);
      if (!result.ok) throw new Error(result.code);
      expect(result.state.items.get("sitem_a")?.title).toBe(title);
      expect(result.state.conflicts.size).toBe(0);
      expect(result.state.revision).toBe(state.revision + 1);
    }
  });

  it("happens once", () => {
    const { state, conflict } = conflicted();
    const once = resolve(state, conflict.revision, { use: "current" });
    if (!once.ok) throw new Error(once.code);
    expect(resolve(once.state, conflict.revision, { use: "current" })).toMatchObject({ ok: false, code: "CONFLICT_ALREADY_RESOLVED" });
  });

  it("refuses a choice made from a conflict that has changed since", () => {
    const { state, conflict, base } = conflicted();
    const changed = apply(state, rename("a", "Phone"), { base, clientId: "client_phone" as never }).state;
    expect(resolve(changed, conflict.revision, { use: "current" })).toMatchObject({ ok: false, code: "CONFLICT_CHANGED" });
  });

  it("refuses a draft it does not hold, and text for a part that is not text", () => {
    const { state, conflict } = conflicted();
    expect(resolve(state, conflict.revision, { use: "draft", commandId: "cmd_other" as never })).toMatchObject({ ok: false, code: "CHOICE_NOT_POSSIBLE" });
    const start = scene(add("a"));
    const ahead = apply(start, { type: "item.move", itemId: id("a"), position: { x: 1, y: 1 } }).state;
    const held = apply(ahead, { type: "item.move", itemId: id("a"), position: { x: 2, y: 2 } }, { base: start.revision, clientId: tablet, commandId: "cmd_t" }).state;
    expect(resolve(held, held.revision, { use: "text", text: "left" })).toMatchObject({ ok: false, code: "CHOICE_NOT_POSSIBLE" });
    const chosen = resolve(held, held.revision, { use: "draft", commandId: "cmd_t" as never });
    expect(chosen.ok && chosen.state.items.get("sitem_a")?.position).toEqual({ x: 2, y: 2 });
  });
});

describe("taking an item away", () => {
  it("keeps words another screen wrote on it, and puts it back when they are chosen", () => {
    const start = scene(add("a", { title: "Trip", note: "old" }));
    const removed = apply(start, { type: "item.remove", itemId: id("a") }).state;
    expect(removed.items.size).toBe(0);
    const held = apply(removed, { type: "note.edit", itemId: id("a"), note: "new" }, { base: start.revision, clientId: tablet, commandId: "cmd_t" });
    expect([...held.state.conflicts.values()]).toMatchObject([{ field: "note", subject: { title: "Trip", removed: true }, drafts: [{ value: "new" }] }]);
    const back = resolveSceneConflict(
      held.state,
      { conflictId: "sconf_t", expectedRevision: held.state.revision, choice: { use: "draft", commandId: "cmd_t" as never }, commandId: "cmd_r" },
      { clientId: desktop, at: AT },
    );
    expect(back.ok && back.state.items.get("sitem_a")).toMatchObject({ title: "Trip", note: "new" });
  });

  it("asks before taking away words the person removing it had not seen", () => {
    const start = scene(add("a"));
    const written = apply(start, { type: "note.edit", itemId: id("a"), note: "important" }).state;
    const held = apply(written, { type: "item.remove", itemId: id("a") }, { base: start.revision, clientId: tablet });
    expect(held.outcome.status).toBe("conflict");
    expect(held.state.items.get("sitem_a")?.note).toBe("important");
    // Having been moved is not a reason to keep something nobody wants.
    const moved = apply(start, { type: "item.move", itemId: id("a"), position: { x: 5, y: 5 } }).state;
    expect(apply(moved, { type: "item.remove", itemId: id("a") }, { base: start.revision, clientId: tablet }).outcome).toMatchObject({ status: "applied", changed: true });
  });

  it("asks again when words were written after the question was shown", () => {
    const start = scene(add("a"));
    const written = apply(start, { type: "note.edit", itemId: id("a"), note: "important" }).state;
    const held = apply(written, { type: "item.remove", itemId: id("a") }, { base: start.revision, clientId: tablet, commandId: "cmd_t" }).state;
    const shown = held.conflicts.get("sconf_t")?.revision ?? -1;
    const longer = apply(held, { type: "note.edit", itemId: id("a"), note: "important, and longer" }).state;
    const remove = (expectedRevision: number) =>
      resolveSceneConflict(
        longer,
        { conflictId: "sconf_t", expectedRevision, choice: { use: "draft", commandId: "cmd_t" as never }, commandId: "cmd_r" },
        { clientId: tablet, at: AT },
      );
    expect(remove(shown)).toMatchObject({ ok: false, code: "CONFLICT_CHANGED" });
    const again = remove(longer.conflicts.get("sconf_t")?.revision ?? -1);
    expect(again.ok && again.state.items.size).toBe(0);
    // Where it was put is still not a reason to ask.
    const moved = apply(held, { type: "item.move", itemId: id("a"), position: { x: 5, y: 5 } }).state;
    expect(moved.conflicts.get("sconf_t")?.revision).toBe(shown);
  });

  it("leaves another screen's draft open when the person choosing to remove was not shown it", () => {
    const start = scene(add("a", { title: "Trip" }));
    const ahead = apply(start, rename("a", "Desktop")).state;
    const asked = apply(ahead, { type: "item.remove", itemId: id("a") }, { base: start.revision, clientId: tablet, commandId: "cmd_t" }).state;
    const phone = apply(asked, rename("a", "Phone"), { base: start.revision, clientId: "client_phone" as never }).state;
    const removed = resolveSceneConflict(
      phone,
      { conflictId: "sconf_t", expectedRevision: asked.revision, choice: { use: "draft", commandId: "cmd_t" as never }, commandId: "cmd_r" },
      { clientId: tablet, at: AT },
    );
    if (!removed.ok) throw new Error(removed.code);
    expect(removed.state.items.size).toBe(0);
    expect([...removed.state.conflicts.values()]).toMatchObject([{ field: "title", subject: { removed: true }, drafts: [{ value: "Phone" }] }]);
  });

  it("leaves another screen's draft open when the same request wrote on the item first", () => {
    const start = scene(add("a", { title: "Trip" }));
    const ahead = apply(start, rename("a", "Desktop")).state;
    const phone = apply(ahead, rename("a", "Phone"), { base: start.revision, clientId: "client_phone" as never }).state;
    const own = new Set<number>();
    const send = (state: SceneState, edit: SceneEdit) => {
      const result = applySceneCommand(state, command(edit, ahead.revision), { clientId: tablet, at: AT, ownRevisions: own });
      own.add(revisionMadeBy(result.outcome) ?? -1);
      return result.state;
    };
    const removed = send(send(phone, rename("a", "Tablet")), { type: "item.remove", itemId: id("a") });
    expect(removed.items.size).toBe(0);
    expect([...removed.conflicts.values()]).toMatchObject([{ field: "title", subject: { removed: true }, drafts: [{ value: "Phone" }] }]);
  });

  it("puts back what was taken off under the id it had, once, with the words somebody wrote meanwhile", () => {
    const start = scene(add("a", { title: "Trip", note: "Book the train" }), { type: "item.group", groupId: "sgrp_1" as never, itemIds: [id("a")], title: "Week" });
    const gone = apply(start, { type: "item.remove", itemId: id("a") }).state;
    const written = apply(gone, { type: "note.edit", itemId: id("a"), note: "Night train" }, { base: start.revision, clientId: tablet }).state;
    expect([...written.conflicts.values()]).toMatchObject([{ field: "note", subject: { removed: true } }]);

    const back = apply(written, add("a", { title: "Trip", note: "Book the train", again: true }));
    expect(back.outcome).toMatchObject({ status: "applied", changed: true });
    expect(back.state.items.get("sitem_a")).toMatchObject({ title: "Trip", note: "Book the train", groupId: null, pinned: false });
    expect(back.state.removedItems.size).toBe(0);
    expect([...back.state.conflicts.values()]).toMatchObject([{ field: "note", subject: { removed: false }, drafts: [{ value: "Night train" }] }]);
    const grouped = apply(back.state, { type: "item.group", groupId: "sgrp_1" as never, itemIds: [id("a")], title: "Week" });
    expect(grouped.state.groups.get("sgrp_1")).toMatchObject({ title: "Week" });

    expect(apply(back.state, add("a", { title: "Other", again: true })).outcome, "it is there already").toMatchObject({ status: "applied", changed: false });
    expect(apply(gone, add("a", { target: { kind: "widget", nodeId: "node_1", instanceId: "winst_other", conversationId: "conv_1" } as never, again: true })).outcome, "the id goes on meaning what it meant").toMatchObject({ status: "rejected", code: "ITEM_EXISTS" });
    expect(apply(EMPTY_SCENE, add("b", { again: true })).state.items.size, "a node that no longer remembers it takes it all the same").toBe(1);
  });

  it("answers a second removal as already done, and refuses to move or re-add what is gone", () => {
    const state = scene(add("a"), { type: "item.remove", itemId: id("a") });
    expect(apply(state, { type: "item.remove", itemId: id("a") }).outcome).toMatchObject({ status: "applied", changed: false });
    expect(apply(state, { type: "item.move", itemId: id("a"), position: { x: 1, y: 1 } }).outcome).toMatchObject({ code: "ITEM_REMOVED" });
    expect(apply(state, { type: "item.move", itemId: id("zz"), position: { x: 1, y: 1 } }).outcome).toMatchObject({ code: "ITEM_UNKNOWN" });
    expect(apply(state, add("a")).outcome).toMatchObject({ code: "ITEM_EXISTS" });
  });
});

describe("order and groups", () => {
  const order = (state: SceneState) => itemsInOrder(state).map((item) => item.itemId.slice("sitem_".length)).join("");

  it("moves an item one step or all the way", () => {
    const state = scene(add("a"), add("b"), add("c"));
    const to = (name: string, change: "front" | "back" | "forward" | "backward") =>
      order(apply(state, { type: "item.reorder", itemId: id(name), to: change }).state);
    expect(order(state)).toBe("abc");
    expect(to("a", "forward")).toBe("bac");
    expect(to("a", "front")).toBe("bca");
    expect(to("c", "backward")).toBe("acb");
    expect(to("c", "back")).toBe("cab");
    expect(apply(state, { type: "item.reorder", itemId: id("c"), to: "front" }).outcome).toMatchObject({ changed: false });
    expect(apply(state, { type: "item.reorder", itemId: id("a"), to: "backward" }).outcome).toMatchObject({ changed: false });
  });

  it("ends a group with its last item, and an item that left one can be put in another", () => {
    const group = "sgrp_plans" as never;
    const grouped = scene(add("a"), add("b"), { type: "item.group", groupId: group, itemIds: [id("a"), id("b")], title: "Plans" });
    expect(grouped.groups.get("sgrp_plans")?.title).toBe("Plans");
    const one = apply(grouped, { type: "item.ungroup", itemIds: [id("a")] }).state;
    expect(one.groups.size).toBe(1);
    const none = apply(one, { type: "item.remove", itemId: id("b") }).state;
    expect(none.groups.size).toBe(0);
    expect(none.removedGroups.get("sgrp_plans")).toBe(none.revision);
    expect(apply(none, { type: "group.rename", groupId: group, title: "x" }).outcome).toMatchObject({ code: "GROUP_UNKNOWN" });
  });

  it("holds the second of two names for a group", () => {
    const group = "sgrp_plans" as never;
    const start = scene(add("a"), { type: "item.group", groupId: group, itemIds: [id("a")] });
    const named = apply(start, { type: "group.rename", groupId: group, title: "Plans" }).state;
    const held = apply(named, { type: "group.rename", groupId: group, title: "Ideas" }, { base: start.revision, clientId: tablet, commandId: "cmd_t" }).state;
    const conflict = held.conflicts.get("sconf_t");
    expect(conflict).toMatchObject({ field: "title", subject: { kind: "group", id: "sgrp_plans" }, current: "Plans" });
    const result = resolveSceneConflict(
      held,
      { conflictId: "sconf_t", expectedRevision: conflict?.revision ?? -1, choice: { use: "draft", commandId: "cmd_t" as never }, commandId: "cmd_r" },
      { clientId: tablet, at: AT },
    );
    expect(result.ok && result.state.groups.get("sgrp_plans")?.title).toBe("Ideas");
  });
});

describe("a layout", () => {
  const layout = (...names: string[]): SceneEdit => ({
    type: "layout.apply",
    placements: names.map((name, index) => ({ itemId: id(name), position: { x: 100 * (index + 1), y: 0 } })),
  });
  const at = (state: SceneState, name: string) => state.items.get(`sitem_${name}`)?.position;

  it("steps around pinned items and items somebody has moved, and opens no conflict", () => {
    const start = scene(add("a"), add("b"), add("c"), { type: "item.pin", itemId: id("b"), pinned: true });
    const moved = apply(start, { type: "item.move", itemId: id("c"), position: { x: 7, y: 7 } }).state;
    const laid = apply(moved, layout("a", "b", "c"), { base: start.revision, clientId: tablet });
    expect(laid.outcome).toMatchObject({ status: "applied", changed: true, skippedItemIds: ["sitem_b", "sitem_c"] });
    expect([at(laid.state, "a"), at(laid.state, "b"), at(laid.state, "c")]).toEqual([{ x: 100, y: 0 }, { x: 0, y: 0 }, { x: 7, y: 7 }]);
    expect(laid.state.conflicts.size).toBe(0);
  });

  it("is undone once, leaving what was moved after it where it is", () => {
    const start = scene(add("a"), add("b"));
    const laid = apply(start, layout("a", "b"), { commandId: "cmd_layout" }).state;
    const moved = apply(laid, { type: "item.move", itemId: id("b"), position: { x: 5, y: 5 } }).state;
    const undo: SceneEdit = { type: "layout.undo", layoutCommandId: "cmd_layout" as never };
    const undone = apply(moved, undo);
    expect(undone.outcome).toMatchObject({ status: "applied", skippedItemIds: ["sitem_b"] });
    expect([at(undone.state, "a"), at(undone.state, "b")]).toEqual([{ x: 0, y: 0 }, { x: 5, y: 5 }]);
    expect(apply(undone.state, undo).outcome).toMatchObject({ status: "rejected", code: "LAYOUT_NOT_UNDOABLE" });
  });
});

describe("bounds", () => {
  it("refuses an item past the limit and leaves the scene as it was", () => {
    let state = EMPTY_SCENE;
    for (let index = 0; index < WORKSPACE_LIMITS.itemsPerScene; index += 1) state = apply(state, add(`n${index}`)).state;
    const refused = apply(state, add("one-more"));
    expect(refused.outcome).toMatchObject({ status: "rejected", code: "SCENE_FULL" });
    expect(refused.state).toBe(state);
  });

  it("refuses an addition older than the history the node keeps, because it may already have happened", () => {
    const state: SceneState = { ...scene(add("a")), revision: 90, retainedFrom: 50 };
    expect(apply(state, add("b"), { base: 49 }).outcome).toMatchObject({ code: "BASE_EXPIRED" });
    expect(apply(state, add("b"), { base: 50 }).outcome).toMatchObject({ status: "applied" });
  });

  it("refuses control characters and line breaks where they do not belong", () => {
    const parse = (edit: unknown) => sceneCommandSchema.safeParse({ v: 1, commandId: "cmd_x", base: at(0), ...(edit as object) }).success;
    expect(parse({ type: "item.rename", itemId: "sitem_a", title: "two\nlines" })).toBe(false);
    expect(parse({ type: "note.edit", itemId: "sitem_a", note: "two\nlines" })).toBe(true);
    expect(parse({ type: "note.edit", itemId: "sitem_a", note: "bell\u0007" })).toBe(false);
    expect(parse({ type: "item.move", itemId: "sitem_a", position: { x: Number.POSITIVE_INFINITY, y: 0 } })).toBe(false);
  });
});

describe("reading a scene", () => {
  it("survives being written out and read back, conflicts and layout included", () => {
    const start = scene(add("a", { title: "x" }), add("b"));
    const ahead = apply(start, rename("a", "y")).state;
    const held = apply(ahead, rename("a", "z"), { base: start.revision, clientId: tablet }).state;
    const laid = apply(held, { type: "layout.apply", placements: [{ itemId: id("b"), position: { x: 3, y: 3 } }] }).state;
    const snapshot = sceneSnapshotOf(laid, { sceneId: "scene_1" as never, workspaceId: "ws_1" as never, cursor: at(laid.revision) });
    const read = sceneSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)));
    expect(sceneSnapshotOf(sceneStateOf(read), snapshot)).toEqual(snapshot);
  });

  it("takes a delta from exactly where it is, ignores one it already has, and refuses any other", () => {
    const state = { ...scene(add("a")), cursor: at(1) };
    const delta = { v: 1, sceneId: "scene_1", retainedFrom: 0, items: [], removedItemIds: ["sitem_a"], groups: [], removedGroupIds: [], conflicts: [], closedConflictIds: [] };
    expect(applySceneDelta(state, { ...delta, from: at(0), revision: 1, cursor: at(1) } as never)).toBe(state);
    expect(applySceneDelta(state, { ...delta, from: at(2), revision: 3, cursor: at(3) } as never)).toBeUndefined();
    // The same number in another history.
    expect(applySceneDelta(state, { ...delta, from: at(1, "e"), revision: 2, cursor: at(2, "e") } as never)).toBeUndefined();
    expect(applySceneDelta(state, { ...delta, from: at(1), revision: 2, cursor: at(2) } as never)).toMatchObject({ revision: 2, cursor: at(2), items: new Map() });
  });
});
