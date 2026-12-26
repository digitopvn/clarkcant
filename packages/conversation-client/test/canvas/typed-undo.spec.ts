import { describe, expect, it } from "vitest";

import { GatewayError } from "../../src/api.ts";
import { storageOr } from "../../src/canvas/canvas-state.ts";
import { createTypedUndo } from "../../src/canvas/typed-undo.ts";
import { createViewChanges } from "../../src/canvas/view-changes.ts";
import { VIEW_CONVERSATION, VIEW_INSTANCE, fakeView } from "./fake-view-node.ts";

/** A screen with one view, and a canvas of which only the order of its newest step matters here. The view is not drawn. */
function screen() {
  const tab = storageOr(() => undefined);
  const changes = createViewChanges(() => tab);
  const view = fakeView(() => changes);
  const canvas = { order: undefined as number | undefined, version: 0, redoable: false, views: [] as { conversationId: string; instanceId: string }[] };
  const typed = createTypedUndo({
    changes,
    node: view.node,
    canvas: { latestOrder: () => canvas.order, redoable: () => canvas.redoable, version: () => canvas.version, views: () => canvas.views },
    sendsMs: 0,
  });
  /** Something done on the canvas itself, now. */
  const onCanvas = () => {
    canvas.order = changes.next();
    canvas.version += 1;
  };
  return { tab, changes, view, typed, canvas, onCanvas };
}
const moved = () => new GatewayError(409, "REVISION_MISMATCH", "the instance moved on");

describe("an undo asked for in words", () => {
  it("takes back the change made in a view after the canvas's last step, through the node", async () => {
    const { view, typed, onCanvas } = screen();
    onCanvas();
    view.byHand(7);
    expect(await typed.undo()).toMatchObject({ ok: true, summary: { kind: "set", table: "scenes", row: "s2" } });
    expect(view.lengthOfSecondScene()).toBe(10);
    expect(view.invoked).toEqual(["data.undo"]);
  });

  it("leaves it to the canvas when the canvas's own step came after", async () => {
    const { view, typed, onCanvas } = screen();
    view.byHand(7);
    onCanvas();
    expect(await typed.undo()).toBeUndefined();
    expect(view.invoked).toEqual([]);
  });

  it("counts a change Clark made as the newest, though the node's clock is far behind this one", async () => {
    const { view, typed, onCanvas } = screen();
    await view.node.read([]);
    onCanvas();
    view.byClark(7);
    expect(await typed.undo()).toMatchObject({ ok: true });
    expect(view.lengthOfSecondScene()).toBe(10);
  });

  it("does not take what was already in a view for newer than what was just done on the canvas", async () => {
    const { view, typed, onCanvas } = screen();
    view.byClark(7);
    onCanvas();
    expect(await typed.undo()).toBeUndefined();
    expect(view.lengthOfSecondScene()).toBe(7);
  });

  it("takes back what was in a view before this tab did anything only where the person is looking", async () => {
    const { view, typed, canvas } = screen();
    view.byClark(7);
    await view.node.read([]);
    view.leave();
    expect(await typed.undo()).toBeUndefined();
    canvas.views = [{ conversationId: VIEW_CONVERSATION, instanceId: VIEW_INSTANCE }];
    expect(await typed.undo()).toMatchObject({ ok: true });
  });

  it("leaves a change made by hand in another conversation alone unless its view is on the canvas", async () => {
    const { view, typed, canvas } = screen();
    view.byHand(7);
    view.leave();
    expect(await typed.undo()).toBeUndefined();
    expect(view.lengthOfSecondScene()).toBe(7);
    canvas.views = [{ conversationId: VIEW_CONVERSATION, instanceId: VIEW_INSTANCE }];
    expect(await typed.undo()).toMatchObject({ ok: true });
    expect(view.lengthOfSecondScene()).toBe(10);
  });

  it("only redoes an edit elsewhere if both the view and its conversation are still on the canvas", async () => {
    const { view, typed, canvas } = screen();
    view.byHand(7);
    await typed.undo();
    view.leave();
    expect(await typed.redo()).toBeUndefined();
    canvas.views = [{ conversationId: "conv_other", instanceId: VIEW_INSTANCE }];
    expect(await typed.redo()).toBeUndefined();
    expect(view.invoked).toEqual(["data.undo"]);
    expect(view.lengthOfSecondScene()).toBe(10);
    canvas.views = [{ conversationId: VIEW_CONVERSATION, instanceId: VIEW_INSTANCE }];
    expect(await typed.redo()).toMatchObject({ ok: true });
    expect(view.lengthOfSecondScene()).toBe(7);
  });

  it("rechecks the screen after the node sends the current view", async () => {
    const { view, typed } = screen();
    view.byHand(7);
    await typed.undo();
    const redo = typed.redo();
    view.leave();
    expect(await redo).toMatchObject({ ok: false });
    expect(view.invoked).toEqual(["data.undo"]);
    expect(view.lengthOfSecondScene()).toBe(10);
  });

  it("keeps the place of a change when a read sent before it arrives after it", async () => {
    const { view, changes, typed, onCanvas } = screen();
    await view.node.read([]);
    const before = view.read();
    view.byHand(7);
    onCanvas();
    changes.observe(VIEW_CONVERSATION, [before]);
    expect(await typed.undo()).toBeUndefined();
    expect(view.lengthOfSecondScene()).toBe(7);
  });

  it("keeps the newest change however much older history is read after it", async () => {
    const { view, changes } = screen();
    view.byClark(9);
    const history = view.read();
    const mine = view.byHand(7);
    changes.observe(VIEW_CONVERSATION, Array.from({ length: 150 }, (_, index) => ({ ...history, instanceId: `winst_older_${String(index)}` })));
    expect(changes.latest()?.step).toBe(mine);
  });

  it("forgets a change that was taken back by a press in the view", async () => {
    const { view, typed } = screen();
    await view.node.read([]);
    view.byHand(7);
    view.pressUndo();
    expect(await typed.undo()).toBeUndefined();
    expect(view.invoked).toEqual([]);
  });

  it("tries once more when something else of the view moved, and does not say a refusal is done", async () => {
    const { view, typed } = screen();
    view.byHand(7);
    view.fail(moved());
    expect(await typed.undo()).toMatchObject({ ok: true });
    view.byHand(8);
    view.fail(moved(), moved());
    expect(await typed.undo()).toEqual({ ok: false, why: "composition.undo.refused" });
    expect(view.lengthOfSecondScene()).toBe(8);
    // Still theirs to take back.
    expect(await typed.undo()).toMatchObject({ ok: true });
    expect(view.lengthOfSecondScene()).toBe(10);
  });

  it("says it cannot tell when no answer came", async () => {
    const { view, typed } = screen();
    view.byHand(7);
    view.fail(new TypeError("fetch failed"));
    expect(await typed.undo()).toEqual({ ok: false, why: "composition.undo.unconfirmed" });
  });

  it("says a change the node never got was not saved, and takes nothing else back in its place", async () => {
    const { view, changes, typed } = screen();
    view.byHand(7);
    changes.began(VIEW_CONVERSATION, VIEW_INSTANCE, "data.edit", { gesture: "lost" })("unreachable");
    expect(await typed.undo()).toEqual({ ok: false, why: "composition.undo.neverSaved" });
    expect(view.invoked).toEqual([]);
    // Asked again, they mean the one before it.
    expect(await typed.undo()).toMatchObject({ ok: true });
  });

  it("drops a change the node refused", async () => {
    const { view, changes, typed, onCanvas } = screen();
    await view.node.read([]);
    onCanvas();
    changes.began(VIEW_CONVERSATION, VIEW_INSTANCE, "data.edit", { gesture: "refused" })("refused");
    expect(await typed.undo()).toBeUndefined();
  });

  it("says a change still on its way is not taken back yet, also after the page was reloaded", async () => {
    const { tab, view, changes, typed } = screen();
    view.byHand(7);
    changes.began(VIEW_CONVERSATION, VIEW_INSTANCE, "data.edit", { gesture: "on-its-way" });
    expect(await typed.undo()).toEqual({ ok: false, why: "composition.undo.stillSaving" });
    // The page that sent it is gone, so no answer will be heard for it.
    const after = createViewChanges(() => tab);
    expect(after.latest()).toMatchObject({ step: "on-its-way", unsure: true });
  });

  it("does again the canvas's own first, when the canvas took something back after the view", async () => {
    const { view, typed, canvas } = screen();
    view.byHand(7);
    await typed.undo();
    canvas.redoable = true;
    canvas.version += 1;
    expect(await typed.redo()).toBeUndefined();
    canvas.redoable = false;
    canvas.version += 1;
    expect(await typed.redo()).toMatchObject({ ok: true });
    expect(view.invoked).toEqual(["data.undo", "data.redo"]);
  });

  it("does again what it took back, which is then the newest change once more", async () => {
    const { view, typed, onCanvas } = screen();
    view.byHand(7);
    await typed.undo();
    expect(await typed.redo()).toMatchObject({ ok: true });
    expect(view.lengthOfSecondScene()).toBe(7);
    expect(await typed.redo()).toBeUndefined();
    expect(await typed.undo()).toMatchObject({ ok: true });
    onCanvas();
    expect(await typed.undo()).toBeUndefined();
  });
});
