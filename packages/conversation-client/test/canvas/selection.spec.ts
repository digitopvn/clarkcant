import { describe, expect, it } from "vitest";

import type { RecallCandidate } from "@clarkcant/contracts";

import { canvasKey, canvasShortcut, type CanvasKeyPress } from "../../src/canvas/canvas-keys.ts";
import { readVisits, withVisit, writeVisits } from "../../src/canvas/canvas-recents.ts";
import { artifactThing, readReply, resultIn, thingKey } from "../../src/canvas/canvas-results.ts";
import { isBeside, storageOr } from "../../src/canvas/canvas-state.ts";
import { inOrder, selectFromWords, selectLasso, selectRange, toggleSelected } from "../../src/canvas/selection.ts";

const order = ["a", "b", "c", "d", "e", "f"];
const named = (itemId: string, title: string): RecallCandidate => ({
  itemId, title, look: "note", name: null, summary: null, conversationTitle: null, groupTitle: null, usedAt: "2026-12-01T09:00:00.000Z",
});

describe("choosing several things", () => {
  it("takes a run in reading order whichever end came first, and survives an end that is gone", () => {
    expect(selectRange(order, "b", "d")).toEqual(["b", "c", "d"]);
    expect(selectRange(order, "d", "b")).toEqual(["b", "c", "d"]);
    expect(selectRange(order, "gone", "c")).toEqual(["c"]);
    expect(selectRange(order, "c", "gone")).toEqual(["c"]);
    expect(selectRange(order, "gone", "gone too")).toEqual([]);
  });

  it("adds and takes away one, and forgets what no longer exists", () => {
    expect(toggleSelected(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleSelected(["a", "b"], "a")).toEqual(["b"]);
    expect(inOrder(order, ["f", "gone", "a"])).toEqual(["a", "f"]);
  });

  it("takes what a lasso touches from any corner, with what was chosen before", () => {
    const targets = order.map((id, index) => ({ id, rect: { x: index * 100, y: 0, width: 80, height: 80 } }));
    expect(selectLasso(targets, { x: 290, y: 90 }, { x: 90, y: -10 })).toEqual(["b", "c"]);
    expect(selectLasso(targets, { x: 90, y: -10 }, { x: 290, y: 90 }, ["f", "folded"])).toEqual(["b", "c", "f", "folded"]);
    expect(selectLasso(targets, { x: 81, y: 10 }, { x: 99, y: 20 })).toEqual([]);
  });
});

describe("choosing in words", () => {
  const items = [named("a", "Ngân sách tháng 12"), named("b", "Ảnh Đà Lạt"), named("c", "Budget draft"), named("d", "Việc cần làm"), named("e", "Shopping"), named("f", "Reading list")];
  const say = (words: string) => selectFromWords(words, order, items);

  it("reads places, ranges and exceptions in either language", () => {
    expect(say("2 đến 5")).toEqual(["b", "c", "d", "e"]);
    expect(say("số 2 tới 5 trừ 3")).toEqual(["b", "d", "e"]);
    expect(say("1, 3 và 6")).toEqual(["a", "c", "f"]);
    expect(say("two to four except three")).toEqual(["b", "d"]);
    expect(say("hai tới bốn")).toEqual(["b", "c", "d"]);
    expect(say("tất cả")).toEqual(order);
    expect(say("everything except 1")).toEqual(["b", "c", "d", "e", "f"]);
  });

  it("counts from an end, and leaves out by any word for it", () => {
    expect(say("the first three")).toEqual(["a", "b", "c"]);
    expect(say("hai cái cuối")).toEqual(["e", "f"]);
    expect(say("all but four")).toEqual(["a", "b", "c", "e", "f"]);
    expect(say("từ 4 trở đi")).toEqual(["d", "e", "f"]);
  });

  it("chooses nothing when one of the numbers is not there, instead of the part that is", () => {
    expect(say("4 đến 9")).toBeUndefined();
    expect(say("số 2 và số 12")).toBeUndefined();
    expect(say("tất cả trừ 9")).toBeUndefined();
  });

  it("chooses nothing rather than everything when an exception names nothing there", () => {
    expect(say("tất cả trừ con khủng long")).toBeUndefined();
    expect(say("9 đến 12")).toBeUndefined();
    expect(say("con khủng long")).toBeUndefined();
  });
});

describe("keys", () => {
  const press = (key: string, more: Partial<CanvasKeyPress> = {}): CanvasKeyPress => ({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...more });

  it("opens the canvas and moves it beside the chat from anywhere, on layouts that hide the sign too", () => {
    expect(canvasShortcut(press("\\", { ctrlKey: true }))).toBe("toggle");
    expect(canvasShortcut({ ...press("ư", { metaKey: true }), code: "Backslash" })).toBe("toggle");
    expect(canvasShortcut(press("|", { ctrlKey: true, shiftKey: true }))).toBe("beside");
    expect(canvasShortcut(press("\\"))).toBeUndefined();
    expect(canvasShortcut(press("\\", { ctrlKey: true, altKey: true }))).toBeUndefined();
  });

  it("belong to the widget they are pressed in, all but Escape", () => {
    for (const key of ["ArrowLeft", "Delete", "/", " ", "g"]) expect([key, canvasKey(press(key), "content", "map")]).toEqual([key, undefined]);
    expect(canvasKey(press("Escape"), "content", "map")).toEqual({ do: "leave" });
  });

  it("do everything to an item that a drag does", () => {
    expect(canvasKey(press("ArrowRight"), "item", "map")).toEqual({ do: "step", to: "right" });
    expect(canvasKey(press("ArrowRight", { shiftKey: true }), "item", "map")).toEqual({ do: "nudge", dx: 24, dy: 0 });
    expect(canvasKey(press("ArrowDown", { shiftKey: true, ctrlKey: true }), "item", "map")).toEqual({ do: "grow", dx: 0, dy: 24 });
    expect(canvasKey(press("ArrowDown", { shiftKey: true }), "item", "list")).toEqual({ do: "swap", by: 1 });
    expect(canvasKey(press(" ", { shiftKey: true }), "item", "map")).toEqual({ do: "range" });
    expect(canvasKey(press("Delete"), "stage", "map")).toBeUndefined();
    expect(canvasKey(press("z", { ctrlKey: true }), "item", "map")).toEqual({ do: "undo" });
    for (const again of [press("Z", { ctrlKey: true, shiftKey: true }), press("z", { metaKey: true, shiftKey: true }), press("y", { ctrlKey: true })]) expect(canvasKey(again, "stage", "list")).toEqual({ do: "redo" });
    expect(canvasKey(press("y", { metaKey: true }), "stage", "map")).toBeUndefined();
  });

  it("leaves the browser its own", () => {
    for (const key of ["f", "l", "t", "r", "w"]) expect([key, canvasKey(press(key, { ctrlKey: true }), "item", "map")]).toEqual([key, undefined]);
  });
});

describe("what a message has to put on the canvas", () => {
  const message = (...blocks: Record<string, unknown>[]) => ({ messageId: "m", role: "assistant", blocks }) as never;
  const file = { type: "artifact", artifactId: "art_1", digest: "sha256:aa", label: "Báo cáo.pdf" };

  it("is its newest widget or file, and nothing when it is only words", () => {
    const widget = { type: "widget", snapshot: { instanceId: "wi_1" } };
    expect(resultIn(message(file, widget), "conv_1")).toEqual({ thing: { kind: "widget", instanceId: "wi_1", conversationId: "conv_1" } });
    expect(resultIn(message(widget, file), "conv_1")).toEqual({ thing: { kind: "artifact", artifactId: "art_1", revision: "sha256:aa" }, title: "Báo cáo.pdf" });
    expect(resultIn(message({ type: "text", content: "Xong." }), "conv_1")).toBeUndefined();
  });

  it("does not count a reply that was still being written when the canvas opened as one that was read", () => {
    const said = (messageId: string, role: "user" | "assistant") => ({ messageId, role, blocks: [] }) as never;
    const talk = [said("m1", "user"), said("m2", "assistant"), said("m3", "user"), said("m4", "assistant")];
    expect(readReply(talk, false)).toBe("m4");
    expect(readReply(talk, true)).toBe("m2");
    expect(readReply(talk.slice(0, 3), true)).toBe("m2");
    expect(readReply([], true)).toBeUndefined();
  });

  it("does not offer a file that does not say which bytes it is", () => {
    expect(artifactThing({ ...file, digest: undefined })).toBeUndefined();
    expect(thingKey({ kind: "artifact", artifactId: "art_1", revision: "sha256:aa" })).toBe(thingKey({ kind: "artifact", artifactId: "art_1", revision: "sha256:bb" }));
  });
});

describe("what this screen remembers", () => {
  it("keeps visits newest first and once each, and reads nothing from damaged storage", () => {
    const storage = storageOr(() => undefined);
    const visits = withVisit(withVisit(withVisit([], "a", "2026-12-01T09:00:00.000Z"), "b", "2026-12-01T09:01:00.000Z"), "a", "2026-12-01T09:02:00.000Z");
    expect(visits.map((visit) => visit.itemId)).toEqual(["a", "b"]);
    writeVisits(storage, "k", visits);
    expect(readVisits(storage, "k")).toEqual(visits);
    storage.setItem("k", '[{"itemId":3},{"itemId":"c","at":"never"},null]');
    expect(readVisits(storage, "k")).toEqual([]);
    storage.setItem("k", "{");
    expect(readVisits(storage, "k")).toEqual([]);
  });

  it("is beside the chat only while open and only where both fit", () => {
    expect(isBeside({ open: true, place: "beside", roomy: true })).toBe(true);
    expect(isBeside({ open: true, place: "beside", roomy: false })).toBe(false);
    expect(isBeside({ open: false, place: "beside", roomy: true })).toBe(false);
  });
});
