import { beforeEach, describe, expect, it } from "vitest";

import type { RecallCandidate, SceneSnapshot, TurnSnapshot, TurnThing } from "@clarkcant/contracts";

import { groundSentence, targetsForClark, type Grounded, type GroundingDeps } from "../src/scene-grounding/ground.ts";
import { dropTargetQuestion, targetAsked } from "../src/scene-grounding/questions.ts";
import type { TurnEvidence } from "../src/scene-grounding/resolve.ts";

/** Which thing a sentence means is fixed by what was on the screen when it began, and checked against what is there now. */

const TALK = "conv_1";
interface Placed { id: string; title: string; x: number; y?: number; revision?: number; look?: RecallCandidate["look"] }
const PHOTOS: Placed[] = [
  { id: "sea", title: "Ảnh biển", x: 0 },
  { id: "hill", title: "Ảnh núi", x: 400 },
  { id: "plan", title: "Kế hoạch tháng 12", x: 800, look: "document" },
];

const thing = ({ id, title, x, y = 0, revision = 5 }: Placed): TurnThing => ({
  ref: `item:sitem_${id}`, kind: "item", label: title, itemId: `sitem_${id}` as never, revision, rect: { x, y, width: 300, height: 200 },
});
function seen(placed: readonly Placed[] = PHOTOS, more: Partial<TurnSnapshot> = {}, pressed: string[] = [], lost = false): TurnEvidence {
  return {
    snapshot: { v: 1, clientId: "page_1", surface: "canvas", sceneId: "scene_1" as never, sceneRevision: 5, settled: true, things: placed.map(thing), selection: [], focus: null, recent: [], pinned: [], ...more },
    pressed: pressed.map((ref) => ({ ref, label: ref })),
    lost,
  };
}

let now: Placed[];
let clock: number;
let widgets: Record<string, number>;
const deps = (locale: "vi" | "en" = "vi"): GroundingDeps => ({
  locale,
  now: clock,
  scene: { items: now.map(({ id, title, revision = 5 }) => ({ itemId: `sitem_${id}`, title, note: null, revision, fieldRevisions: { title: revision, note: 1, position: 99, size: 99, order: 1, group: 99, pinned: 1 }, target: { kind: "note" } })), groups: [] } as unknown as SceneSnapshot,
  candidates: now.map(({ id, title, look = "image" }) => ({ itemId: `sitem_${id}`, title, groupTitle: null, look, name: null, summary: null, conversationTitle: null, usedAt: "2026-12-01T00:00:00.000Z" })),
  widgetRevision: (id) => widgets[id],
  isCommand: (text) => /^dọn /.test(text),
});
const say = (text: string, evidence?: TurnEvidence, locale: "vi" | "en" = "vi"): Grounded => groundSentence(deps(locale), { conversationId: TALK, text, evidence });
const did = (grounded: Grounded): unknown => (grounded.kind === "intent" ? [grounded.intent.kind, grounded.intent.canvasItemIds ?? [grounded.intent.canvasItemId]] : grounded);
const reasons = (grounded: Grounded): string[] => (grounded.kind === "none" ? [] : grounded.marks.targets.map((target) => `${target.label}: ${target.why}`));

beforeEach(() => {
  dropTargetQuestion(TALK);
  now = [...PHOTOS];
  clock = 1_000;
  widgets = {};
});

describe("what a sentence points at", () => {
  it.each([
    ["Xóa cái bên trái", "canvas.remove", "sea"],
    ["delete the one on the right", "canvas.remove", "plan"],
    ["mở cái on the left", "canvas.focus", "sea"],
    ["Xoá giúp mình ảnh bên phải nhé", "canvas.remove", "hill"],
    ["delete the left photo please", "canvas.remove", "sea"],
  ])("%s is one typed action on one item", (text, kind, id) => {
    expect(did(say(text, seen()))).toEqual([kind, [`sitem_${id}`]]);
  });

  it("reads this, that and the one before from what was chosen, open and seen earlier", () => {
    const chosen = seen(PHOTOS, { selection: ["item:sitem_hill"], recent: ["item:sitem_plan", "item:sitem_sea"] });
    expect(did(say("Xóa cái này", chosen))).toEqual(["canvas.remove", ["sitem_hill"]]);
    expect(did(say("delete this one", chosen))).toEqual(["canvas.remove", ["sitem_hill"]]);
    expect(did(say("xóa cái lúc nãy", chosen))).toEqual(["canvas.remove", ["sitem_plan"]]);
    expect(did(say("delete the one before", chosen))).toEqual(["canvas.remove", ["sitem_plan"]]);
    expect(did(say("gom cái này với cái lúc nãy", chosen))).toEqual(["canvas.group", ["sitem_hill", "sitem_plan"]]);
  });

  it("ranks a name, a press, a pin, a selection and what is open, and says which decided", () => {
    const all = { pinned: ["item:sitem_plan"], selection: ["item:sitem_hill"], focus: "item:sitem_sea" };
    expect(reasons(say("xóa cái ảnh biển này", seen(PHOTOS, all, ["item:sitem_hill"])))).toEqual(["Ảnh biển: named"]);
    expect(reasons(say("xóa cái này", seen(PHOTOS, all, ["item:sitem_hill"])))).toEqual(["Ảnh núi: pressed"]);
    expect(reasons(say("xóa cái này", seen(PHOTOS, all)))).toEqual(["Kế hoạch tháng 12: pinned"]);
    expect(reasons(say("xóa cái này", seen(PHOTOS, { ...all, pinned: [] })))).toEqual(["Ảnh núi: selected"]);
    expect(reasons(say("xóa cái này", seen(PHOTOS, { focus: all.focus })))).toEqual(["Ảnh biển: open"]);
  });

  it("takes two presses for two things, in the order they were pressed", () => {
    const grounded = say("So sánh giá cái này với cái kia", seen(PHOTOS, { focus: "item:sitem_plan" }, ["item:sitem_hill", "item:sitem_sea"]));
    expect(grounded).toMatchObject({ kind: "data", request: null });
    expect(reasons(grounded)).toEqual(["Ảnh núi: pressed", "Ảnh biển: pressed"]);
    const [data] = grounded.kind === "data" ? [JSON.parse(targetsForClark(deps(), grounded))] : [];
    expect(data.pointedAt).toMatchObject([{ number: 1, name: "Ảnh núi", chosenBecause: "pressed", now: "there" }, { number: 2, name: "Ảnh biển" }]);
  });

  it("takes a press on a row for the row or for the whole thing, as it was said", () => {
    const row = "widget:winst_1/row:r2";
    const evidence = seen(PHOTOS, { things: [...PHOTOS.map(thing), { ...thing(PHOTOS[0]!), ref: row, kind: "row", label: "Tháng 2" }] }, [row]);
    widgets = { winst_1: 1 };
    expect(did(say("xóa cái này", evidence))).toEqual(["canvas.remove", ["sitem_sea"]]);
    expect(say("xóa dòng này", evidence)).toMatchObject({ kind: "data", targets: [{ ref: row, why: "pressed" }] });
    expect(say("xóa dòng này", seen(PHOTOS, {}, ["item:sitem_sea"]))).toEqual({ kind: "none" });
  });

  it("leaves a sentence alone when nothing on the screen can be what it means", () => {
    expect(say("cái này là gì?", seen())).toEqual({ kind: "none" });
    expect(say("dọn cái bên trái", seen())).toEqual({ kind: "none" });
    expect(say("xóa cái bên trái")).toEqual({ kind: "none" });
    expect(say("sửa dòng này", seen(PHOTOS, { selection: ["item:sitem_sea"] }))).toEqual({ kind: "none" });
    expect(say("quay lại ảnh hồi nãy", seen(PHOTOS, { recent: ["item:sitem_sea"] }))).toEqual({ kind: "none" });
  });
});

describe("a screen that changed while they spoke", () => {
  it("keeps the same thing after everything moved", () => {
    now = [{ ...PHOTOS[2]!, x: 0 }, { ...PHOTOS[1]!, x: 400 }, { ...PHOTOS[0]!, x: 800 }];
    expect(did(say("xóa cái bên trái", seen()))).toEqual(["canvas.remove", ["sitem_sea"]]);
  });

  it("asks once about one that is gone, never takes what stands in its place, and finishes with the answer", () => {
    now = [{ id: "new", title: "Ảnh hồ", x: 0 }, ...PHOTOS.slice(1)];
    const asked = say("xóa cái bên trái", seen());
    expect(asked).toMatchObject({ kind: "say", marks: { state: "gone", targets: [{ ref: "item:sitem_sea" }] } });
    expect(asked).toMatchObject({ say: expect.stringContaining("Ảnh biển") });
    expect(did(say("cái bên phải", seen(now)))).toEqual(["canvas.remove", ["sitem_plan"]]);
    // The same answer again finds no question and does nothing.
    expect(say("cái bên phải")).toEqual({ kind: "none" });
  });

  it("does nothing the second time a thing is gone", () => {
    now = PHOTOS.slice(1);
    say("xóa cái bên trái", seen());
    now = [];
    expect(say("cái ảnh núi này", seen(PHOTOS))).toMatchObject({ kind: "say", say: expect.stringContaining("chưa làm gì cả") });
    expect(targetAsked(TALK, clock)).toBe(false);
  });

  it("asks before touching one that says something else now, and a yes is enough", () => {
    now = [{ ...PHOTOS[0]!, title: "Hóa đơn", revision: 9 }, ...PHOTOS.slice(1)];
    expect(say("delete the one on the left", seen(), "en")).toMatchObject({ kind: "say", say: expect.stringContaining("changed while you were speaking") });
    expect(did(say("yes", undefined, "en"))).toEqual(["canvas.remove", ["sitem_sea"]]);
    say("delete the one on the left", seen(), "en");
    expect(say("no", undefined, "en")).toMatchObject({ kind: "say", say: "OK, I left everything as it is." });
    expect(say("yes", undefined, "en")).toEqual({ kind: "none" });
  });

  it("asks when it did not see the moment they began and the place may have been another thing's", () => {
    expect(say("xóa cái bên trái", seen(PHOTOS, { settled: false }))).toMatchObject({ kind: "say", marks: { state: "asking" } });
    expect(did(say("ừ đúng rồi", undefined))).toEqual(["canvas.remove", ["sitem_sea"]]);
  });

  it("notices a widget whose content moved on", () => {
    const table: TurnThing = { ref: "widget:wi_1", kind: "widget", label: "Bảng giá", itemId: null, revision: 3, rect: { x: 0, y: 0, width: 300, height: 200 } };
    const evidence = seen([], { surface: "chat", things: [table], selection: ["widget:wi_1"] });
    widgets = { wi_1: 3 };
    expect(say("tóm tắt cái này", evidence)).toMatchObject({ kind: "data" });
    widgets = { wi_1: 4 };
    expect(say("tóm tắt cái này", evidence)).toMatchObject({ kind: "say", marks: { state: "asking" } });
    widgets = {};
    dropTargetQuestion(TALK);
    expect(say("tóm tắt cái này", evidence)).toMatchObject({ kind: "say", marks: { state: "gone" } });
  });
});

describe("asking which", () => {
  const STACKED = [{ id: "sea", title: "Ảnh biển", x: 0 }, { id: "lake", title: "Ảnh hồ", x: 10, y: 300 }, { id: "plan", title: "Kế hoạch", x: 800 }];
  beforeEach(() => void (now = [...STACKED]));

  it("asks only for the choice that is missing and keeps the rest", () => {
    const asked = say("gom cái bên trái với cái bên phải", seen(STACKED));
    expect(asked).toMatchObject({ kind: "say", marks: { state: "asking" } });
    expect(reasons(asked)).toEqual(["Ảnh biển: place", "Ảnh hồ: place"]);
    expect(did(say("số 2"))).toEqual(["canvas.group", ["sitem_lake", "sitem_plan"]]);
  });

  it.each([["cái đầu tiên", "sea"], ["the last one", "lake"], ["ảnh hồ", "lake"], ["cái phía dưới", "lake"]])("takes “%s” for an answer", (answer, id) => {
    say("xóa cái bên trái", seen(STACKED));
    expect(did(say(answer, seen(STACKED)))).toEqual(["canvas.remove", [`sitem_${id}`]]);
  });

  it("takes a press for an answer", () => {
    say("xóa cái bên trái", seen(STACKED));
    expect(did(say("cái này", seen(STACKED, {}, ["item:sitem_lake"])))).toEqual(["canvas.remove", ["sitem_lake"]]);
  });

  it("breaks a tie by what was chosen", () => {
    expect(reasons(say("xóa cái bên trái", seen(STACKED, { selection: ["item:sitem_lake"] })))).toEqual(["Ảnh hồ: selected"]);
  });

  it("asks which when more was pressed than was named, or a press went missing", () => {
    expect(say("xóa cái này", seen(STACKED, {}, ["item:sitem_sea", "item:sitem_lake"]))).toMatchObject({ kind: "say", marks: { state: "asking", targets: [{ ref: "item:sitem_sea" }, { ref: "item:sitem_lake" }] } });
    dropTargetQuestion(TALK);
    expect(say("xóa cái này", seen(STACKED, { selection: ["item:sitem_plan"] }, [], true))).toMatchObject({ kind: "say", marks: { state: "asking" } });
  });

  it("lets another request through, and forgets the question", () => {
    say("xóa cái bên trái", seen(STACKED));
    expect(did(say("xóa cái bên phải", seen(STACKED)))).toEqual(["canvas.remove", ["sitem_plan"]]);
    say("xóa cái bên trái", seen(STACKED));
    expect(say("hôm nay trời thế nào", seen(STACKED))).toEqual({ kind: "none" });
    expect(say("số 2")).toEqual({ kind: "none" });
  });

  it("keeps a question for two minutes", () => {
    say("xóa cái bên trái", seen(STACKED));
    clock += 121_000;
    expect(say("số 2")).toEqual({ kind: "none" });
  });

  it("gives Clark the sentence with its answer when the sentence was not a canvas action", () => {
    say("viết chú thích cho cái bên trái", seen(STACKED));
    const grounded = say("số 1");
    expect(grounded).toMatchObject({ kind: "data", request: "viết chú thích cho cái bên trái", marks: { targets: [{ ref: "item:sitem_sea", why: "answered" }] } });
  });
});
