import { beforeEach, describe, expect, it } from "vitest";

import type { RecallCandidate, SceneSnapshot, TurnSnapshot, TurnThing } from "@clarkcant/contracts";

import { groundSentence, targetsForClark, type Grounded, type GroundingDeps } from "../src/scene-grounding/ground.ts";
import { asksForNothing } from "../src/scene-grounding/remarks.ts";
import { dropTargetQuestion, keepDone, takeDone, targetAsked } from "../src/scene-grounding/questions.ts";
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
  takeDone(TALK, 0);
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

  it("asks about a lost row press but accepts a keyboard selection when no press was lost", () => {
    const row = "widget:winst_1/row:r1";
    const second = "widget:winst_1/row:r2";
    const table = { things: [row, second].map((ref, index) => ({ ...thing(PHOTOS[0]!), ref, kind: "row", label: `Tháng ${String(index + 1)}` })), selection: [row] };
    widgets = { winst_1: 1 };
    expect(say("xóa dòng này", seen(PHOTOS, table))).toMatchObject({ kind: "data", targets: [{ ref: row, why: "selected" }] });
    expect(say("xóa dòng này", seen(PHOTOS, table, [], true))).toMatchObject({ kind: "say", marks: { state: "asking", targets: [{ ref: row }, { ref: second }] } });
    expect(say("số 2")).toMatchObject({ kind: "data", request: "xóa dòng này", targets: [{ ref: second, why: "answered" }] });
  });

  it("leaves a sentence alone when nothing on the screen can be what it means", () => {
    expect(say("cái này là gì?", seen())).toEqual({ kind: "none" });
    expect(say("dọn cái bên trái", seen())).toEqual({ kind: "none" });
    expect(say("xóa cái bên trái")).toEqual({ kind: "none" });
    expect(say("sửa dòng này", seen(PHOTOS, { selection: ["item:sitem_sea"] }))).toEqual({ kind: "none" });
    expect(say("quay lại ảnh hồi nãy", seen(PHOTOS, { recent: ["item:sitem_sea"] }))).toEqual({ kind: "none" });
  });
});

describe("a thing that is said another way", () => {
  /** Two rows of three. */
  const GRID: Placed[] = [
    { id: "sea", title: "Ảnh biển", x: 0 }, { id: "hill", title: "Ảnh núi", x: 400 }, { id: "budget", title: "Ngân sách quý 4", x: 800, look: "table" },
    { id: "price", title: "Bảng giá", x: 0, y: 400, look: "table" }, { id: "shop", title: "Kế hoạch mở quán", x: 400, y: 400, look: "note" }, { id: "bug", title: "Sửa lỗi đăng nhập", x: 800, y: 400, look: "task" },
  ];
  const chosen = (...ids: string[]): TurnEvidence => seen(GRID, { selection: ids.map((id) => `item:sitem_${id}`) });
  beforeEach(() => void (now = [...GRID]));

  it.each([
    ["xóa ảnh biển", ["sea"]], ["xoa anh nui giup minh voi", ["hill"]], ["ảnh biển xóa đi", ["sea"]], ["bỏ bảng giá khỏi canvas", ["price"]], ["delete ngân sách", ["budget"]], ["xóa kế hoạch mở quán", ["shop"]], ["xóa ảnh biển và bảng giá", ["sea", "price"]],
    ["xóa ảnh biển, à không, ảnh núi", ["hill"]], ["xóa tất cả ảnh", ["sea", "hill"]], ["xóa cái ở góc trên bên phải", ["budget"]], ["delete the bottom left one", ["price"]], ["xóa cái bên phải ảnh biển", ["hill"]], ["xóa cái ngay dưới ảnh núi", ["shop"]],
    ["delete the one to the left of ngân sách", ["hill"]],
  ])("“%s” takes away exactly that", (text, ids) => {
    expect(did(say(text, seen(GRID)))).toEqual(["canvas.remove", ids.map((id) => `sitem_${id}`)]);
  });

  it("finds by its name what is out of sight, and calls it by that name", () => {
    const grounded = say("xóa bảng giá", seen(GRID.slice(0, 3)));
    expect(did(grounded)).toEqual(["canvas.remove", ["sitem_price"]]);
    expect(reasons(grounded)).toEqual(["Bảng giá: named"]);
  });

  it.each([
    "xóa tháng 12", "xóa lỗi", "gỡ lỗi đăng nhập", "xóa trong bảng giá", "xóa cột giá trong bảng giá", "bỏ ảnh biển vào thư mục mới", "bỏ qua ảnh biển", "xóa bảng lương", "đừng xóa ảnh biển", "xóa ảnh biển rồi gửi cho Nam", "xóa nó đi", "mở bảng", "nhóm kế hoạch",
  ])("does nothing by itself about “%s”", (text) => {
    expect(say(text, seen(GRID))).toEqual({ kind: "none" });
  });

  it.each(["bỏ ngân sách", "bỏ bảng giá đi", "bỏ kế hoạch mở quán"])("leaves “%s” to Clark, since it is as often about the thing itself", (text) => {
    expect(say(text, seen(GRID))).toEqual({ kind: "none" });
  });

  it("does not take a second request for a second thing", () => {
    expect(say("delete this and open bảng giá", chosen("hill"))).toMatchObject({ kind: "data", targets: [{ ref: "item:sitem_hill" }] });
  });

  it("does not take what it is not called for it because it is the only one of its kind", () => {
    expect(did(say("xóa việc nghỉ này", chosen("sea")))).toMatchObject({ kind: "say", marks: { state: "asking", targets: [{ label: "Sửa lỗi đăng nhập" }] } });
  });

  it("reads “it”, “both” and “the other one” from what is chosen, and never takes the chosen one for the other", () => {
    expect(did(say("xóa nó đi", chosen("hill")))).toEqual(["canvas.remove", ["sitem_hill"]]);
    expect(did(say("xóa cả hai", chosen("hill", "sea")))).toEqual(["canvas.remove", ["sitem_hill", "sitem_sea"]]);
    expect(did(say("gom cái này với cái kia", chosen("hill", "sea")))).toEqual(["canvas.group", ["sitem_hill", "sitem_sea"]]);
    expect(did(say("xóa cái kia", seen(GRID.slice(0, 2), { selection: ["item:sitem_hill"] })))).toEqual(["canvas.remove", ["sitem_sea"]]);
    expect(did(say("delete the other photo", chosen("hill")))).toEqual(["canvas.remove", ["sitem_sea"]]);
    expect(say("xóa cái kia", chosen("hill"))).toMatchObject({ kind: "say", marks: { state: "asking" } });
    expect(did(say("xóa cái kia", seen(GRID, { selection: ["item:sitem_hill"] }, ["item:sitem_price"])))).toEqual(["canvas.remove", ["sitem_price"]]);
    expect(did(say("xóa mấy cái còn lại", chosen("hill", "sea", "budget")))).toEqual(["canvas.remove", ["sitem_price", "sitem_shop", "sitem_bug"]]);
  });

  it("counts along one row or one column, and asks when they stand in both", () => {
    expect(did(say("xóa cái thứ hai", seen(GRID.slice(0, 3))))).toEqual(["canvas.remove", ["sitem_hill"]]);
    expect(did(say("open the last photo in the row", seen(GRID.slice(0, 3))))).toEqual({ kind: "none" });
    expect(did(say("xoá ảnh cuối cùng", seen(GRID)))).toEqual(["canvas.remove", ["sitem_hill"]]);
    expect(say("mở cái thứ hai", seen(GRID))).toMatchObject({ kind: "say", marks: { state: "asking", targets: { length: 6 } } });
    expect(say("xóa cái thứ chín", seen(GRID.slice(0, 3)))).toMatchObject({ kind: "say", marks: { state: "asking" } });
  });

  it("tells sizes apart only where a person would", () => {
    const wide = seen(GRID);
    const things = wide.snapshot.things.map((entry) => (entry.ref === "item:sitem_shop" ? { ...entry, rect: { ...entry.rect, width: 380, height: 300 } } : entry));
    expect(did(say("xóa cái to nhất", seen(GRID, { things })))).toEqual(["canvas.remove", ["sitem_shop"]]);
    expect(say("xóa cái nhỏ nhất", seen(GRID, { things }))).toMatchObject({ kind: "say", marks: { state: "asking" } });
  });

  it("asks which one when it is told by its colour, which nobody here has looked at", () => {
    expect(say("xóa cái màu đỏ", seen(GRID))).toMatchObject({ kind: "say", marks: { state: "asking" } });
  });

  it("leaves everything alone when the request is taken back in the same breath, and does not ask which one", () => {
    for (const text of ["xóa cái bên trái, à mà thôi", "xóa ảnh biển, thôi khỏi", "xóa cái này, thôi đừng xóa"]) expect(say(text, chosen("hill")), text).toEqual({ kind: "say", say: "Được, tui giữ nguyên mọi thứ.", marks: { state: "none", targets: [] } });
    expect(say("delete the left one, never mind", seen(GRID), "en")).toMatchObject({ say: "OK, I left everything as it is." });
    expect(say("đừng xóa cái bên trái", seen(GRID)), "nothing to choose between").toEqual({ kind: "none" });
  });

  it("does not act by name while the person is in the conversation", () => {
    expect(say("xóa ảnh biển", seen(GRID, { surface: "chat" }))).toEqual({ kind: "none" });
  });
});

describe("what is said right after something was done", () => {
  const TWO = [{ id: "sea", title: "Ảnh biển", x: 0 }, { id: "hill", title: "Ảnh núi", x: 400 }, { id: "plan", title: "Kế hoạch tháng 12", x: 800, look: "document" as const }];
  const after = (removed: string): TurnEvidence => {
    now = TWO.filter(({ id }) => id !== removed);
    return seen(now);
  };

  it.each(["Hoàn tác", "hoan tac di", "Hoàn tác giúp mình nhé", "à nhầm", "đừng xóa", "thôi đừng xóa cái đó", "mở lại cái mình vừa xóa", "mở lại cái tui vừa xóa", "hoàn tác cái tui vừa xoá", "khôi phục cái vừa xóa", "undo", "undo that please", "put it back", "never mind"])("“%s” takes it back", (text) => {
    expect(did(say("xóa ảnh biển", seen(TWO)))).toEqual(["canvas.remove", ["sitem_sea"]]);
    // Words that name the removed thing ask for it, whatever was done since. The rest take back the latest step, which it is.
    const removal = /vừa xóa/.test(text) ? { canvasRemoval: true } : {};
    expect(say(text, after("sea"))).toEqual({ kind: "intent", intent: { kind: "canvas.undo", ...removal }, marks: { state: "none", targets: [] } });
  });

  it.each([
    ["à không, cái bên phải", "sitem_plan"], ["nhầm, ảnh núi", "sitem_hill"], ["ý tôi là ảnh núi", "sitem_hill"], ["không phải, ảnh núi cơ mà", "sitem_hill"], ["no, the right one", "sitem_plan"], ["I mean the one on the right", "sitem_plan"], ["không, xóa ảnh núi", "sitem_hill"],
  ])("“%s” takes it back and does what was meant", (text, id) => {
    say("xóa ảnh biển", seen(TWO));
    expect(say(text, after("sea"))).toMatchObject({ kind: "intent", intent: { kind: "canvas.remove", canvasItemIds: [id], canvasInstead: true } });
  });

  it.each(["không phải cái bên trái, cái bên phải", "khong phai cai ben trai, cai ben phai", "không phải ảnh núi, kế hoạch tháng 12"])("“%s” leaves alone what it says was not meant", (text) => {
    say("xóa ảnh biển", seen(TWO));
    expect(say(text, after("sea"))).toMatchObject({ kind: "intent", intent: { kind: "canvas.remove", canvasItemIds: ["sitem_plan"], canvasInstead: true } });
  });

  it("keeps in mind through a question that the last thing is to be taken back", () => {
    say("xóa kế hoạch tháng 12", seen(TWO));
    expect(say("à nhầm, ảnh", after("plan"))).toMatchObject({ kind: "say", marks: { state: "asking", targets: { length: 2 } } });
    expect(say("số 2", seen(now))).toMatchObject({ kind: "intent", intent: { kind: "canvas.remove", canvasItemIds: ["sitem_hill"], canvasInstead: true } });
  });

  it("goes elsewhere without taking anything back when nothing was changed", () => {
    say("mở ảnh biển", seen(TWO));
    expect(say("à nhầm, ảnh núi", seen(TWO))).toEqual({ kind: "intent", intent: { kind: "canvas.focus", canvasItemId: "sitem_hill" }, marks: expect.anything() });
  });

  it.each(["không", "thôi", "ok", "cảm ơn", "đừng xóa ảnh núi", "không xóa ảnh núi", "không phải ảnh núi"])("“%s” takes nothing back", (text) => {
    say("xóa ảnh biển", seen(TWO));
    expect(say(text, after("sea"))).toEqual({ kind: "none" });
  });

  it("is about what was done on the screen it is said at, and not on another one in the same conversation", () => {
    const elsewhere = (): TurnEvidence => ({ ...after("sea"), snapshot: { ...after("sea").snapshot, clientId: "page_2" } });
    for (const text of ["à nhầm", "đừng xóa", "à không, cái bên phải", "nhầm, ảnh núi"]) {
      now = [...TWO];
      say("xóa ảnh biển", seen(TWO));
      expect(say(text, elsewhere()).kind, text).not.toBe("intent");
    }
  });

  it("tells a second screen that the change was made on the other one, and still takes it back where it was made", () => {
    for (const surface of ["chat", "canvas"] as const) {
      now = [...TWO];
      say("xóa ảnh biển", seen(TWO));
      const second = after("sea");
      expect(say("à nhầm", { ...second, snapshot: { ...second.snapshot, clientId: "page_2", surface } }), surface).toMatchObject({ kind: "say", say: expect.stringContaining("màn hình kia") });
      expect(say("à nhầm", after("sea")), surface).toMatchObject({ kind: "intent", intent: { kind: "canvas.undo" } });
    }
  });

  it("tells a second screen the same about what Clark itself changed on the other one", () => {
    keepDone(TALK, { verb: "change", clientId: "page_1" }, clock);
    const second = seen(TWO);
    expect(say("à nhầm", { ...second, snapshot: { ...second.snapshot, clientId: "page_2" } })).toMatchObject({ kind: "say", say: expect.stringContaining("màn hình kia") });
    expect(say("à nhầm", seen(TWO))).toMatchObject({ kind: "intent", intent: { kind: "canvas.undo" } });
  });

  it("asks for the last removal, and not for the last change, when what was removed is wanted back", () => {
    say("xóa ảnh biển", seen(TWO));
    expect(say("lấy lại mục vừa xoá", after("sea"))).toMatchObject({ kind: "intent", intent: { kind: "canvas.undo", canvasRemoval: true } });
  });

  it("is about what was just done only in the very next sentence, and for two minutes", () => {
    say("xóa ảnh biển", seen(TWO));
    say("hôm nay trời thế nào", after("sea"));
    expect(say("à nhầm", seen(now))).toEqual({ kind: "none" });
    now = [...TWO];
    say("xóa ảnh biển", seen(TWO));
    clock += 121_000;
    expect(say("à nhầm", after("sea"))).toEqual({ kind: "none" });
    expect(did(say("hoàn tác", after("sea"))), "said outright it is the canvas's own undo, however late").toEqual(["canvas.undo", [undefined]]);
  });
});

describe("a file on the message", () => {
  const attached = (count: number, more: Partial<TurnSnapshot> = {}): TurnEvidence => seen(PHOTOS, { pinned: Array.from({ length: count }, (_, at) => `attachment:att_${String(at)}`), ...more });

  it.each(["Xem ảnh này giúp tôi", "Mở ảnh này", "show me this photo", "tóm tắt cái này"])("is what “%s” is about, whatever pictures are on the canvas", (text) => {
    for (const evidence of [attached(1), attached(1, { selection: ["item:sitem_plan"] }), attached(1, { things: [thing(PHOTOS[0]!)] })]) {
      expect(say(text, evidence)).toMatchObject({ kind: "data", targets: [{ ref: "attachment:att_0", why: "pinned" }] });
    }
  });

  it("needs no choosing between when there are several, since all of them are on the message", () => {
    expect(say("tóm tắt cái này", attached(2))).toMatchObject({ kind: "data", targets: [{ ref: "attachment:att_0" }, { ref: "attachment:att_1" }] });
  });

  it("gives way to a name that fits and to what was pressed", () => {
    expect(did(say("xóa cái ảnh biển này", attached(1)))).toEqual(["canvas.remove", ["sitem_sea"]]);
    expect(did(say("xóa ảnh này", seen(PHOTOS, { pinned: ["attachment:att_0"] }, ["item:sitem_hill"])))).toEqual(["canvas.remove", ["sitem_hill"]]);
  });
});

describe("a remark about what is on the screen", () => {
  it.each([
    "Cái này khó thật", "Cái này hay thật", "cái này đẹp quá nhỉ", "Tôi thích cái này", "cái này làm tôi nhớ Đà Lạt", "cai nay kho that", "số 3 khó thật", "mấy cái này chạy chậm ghê", "cái này không đẹp lắm",
    "this is really hard", "Wow, this one looks great", "I like this one", "that reminds me of home",
    "chạy chậm ghê", "print quality of this one is great", "in this one the colours are lovely", "cái này in đẹp thật",
  ])("asks for nothing: “%s”", (text) => {
    expect(asksForNothing(text)).toBe(true);
  });

  it.each([
    "so sánh cái này với cái kia", "tóm tắt cái này", "cái này là gì?", "cái này là gì", "cái này dịch sang tiếng Anh", "cái này cần sửa lại", "cái này đúng không", "sửa giúp tôi cái này", "cái này dài quá, rút gọn đi", "hãy xem cái này", "viết chú thích cho cái bên trái",
    "cai nay dich sang tieng Anh", "what is this", "is this one right", "make this shorter", "can you check this one", "this should be blue", "this one is too long, summarize it", "xóa cái này",
    "Làm lại cái này", "lam lai cai nay", "in cái này", "in cái này ra giấy", "print this", "email this to Nam", "ok, print this one", "redo this", "chạy lại cái này", "gọi cho người này",
  ])("asks for something: “%s”", (text) => {
    expect(asksForNothing(text)).toBe(false);
  });
});

describe("talk in the conversation", () => {
  it("is not about a widget that only happens to be in view", () => {
    const table: TurnThing = { ref: "widget:wi_1", kind: "widget", label: "Bảng giá", itemId: null, revision: 3, rect: { x: 0, y: 0, width: 300, height: 200 } };
    widgets = { wi_1: 3 };
    for (const text of ["Bỏ cái đó đi", "show me that", "xem cái này đi"]) {
      expect(say(text, seen([], { surface: "chat", things: [table] })), text).toEqual({ kind: "none" });
      expect(say(text, seen([], { surface: "chat", things: [table], selection: ["widget:wi_1"] })), text).toMatchObject({ kind: "data", targets: [{ ref: "widget:wi_1" }] });
    }
    expect(say("xóa cái này", seen())).toMatchObject({ kind: "say", marks: { state: "asking" } });
  });
});

describe("a screen that changed while they spoke", () => {
  const numbered = (id: string, pressed: string[] = []): TurnEvidence => seen(PHOTOS, {
    lens: { lensId: `lens_${id.padStart(10, "0")}`, undoable: false, chosen: [], entries: [{ number: 1, ref: `item:sitem_${id}`, stands: true }] },
  }, pressed);
  const reassigned = (): TurnEvidence => ({ ...numbered("sea"), alternatives: [numbered("hill")] });

  it("retains the verb when a number changed owners and takes a named answer only once", () => {
    expect(say("xóa số 1", reassigned())).toMatchObject({ kind: "say", marks: { state: "asking" } });
    expect(targetAsked(TALK, clock)).toBe(true);
    expect(did(say("Ảnh biển", numbered("hill")))).toEqual(["canvas.remove", ["sitem_sea"]]);
    expect(targetAsked(TALK, clock)).toBe(false);
    expect(say("Ảnh biển", numbered("hill"))).toEqual({ kind: "none" });
  });

  it("accepts a fresh press on either possible numbered target", () => {
    say("xóa số 1", reassigned());
    expect(did(say("cái này", numbered("hill", ["item:sitem_hill"])))).toEqual(["canvas.remove", ["sitem_hill"]]);
  });

  it.each(["số 1", "xóa số 1", "ảnh số 1"])("does not silently reuse a reassigned number in “%s”", (answer) => {
    say("xóa số 1", reassigned());
    expect(say(answer, numbered("hill")).kind).toBe("say");
    expect(did(say("Ảnh biển", seen()))).toEqual(["canvas.remove", ["sitem_sea"]]);
  });

  it("checks the numbered item's live revision again before accepting its name", () => {
    say("xóa số 1", reassigned());
    now = [{ ...PHOTOS[0]!, revision: 9 }, ...PHOTOS.slice(1)];
    expect(say("Ảnh biển", numbered("hill"))).toMatchObject({ kind: "say", say: expect.stringContaining("vừa thay đổi") });
    expect(did(say("đúng"))).toEqual(["canvas.remove", ["sitem_sea"]]);
    expect(say("đúng")).toEqual({ kind: "none" });
  });

  it("never substitutes another item when the named answer vanished", () => {
    say("xóa số 1", reassigned());
    now = PHOTOS.slice(1);
    expect(say("Ảnh biển", numbered("hill"))).toMatchObject({ kind: "say", marks: { state: "gone" } });
    expect(targetAsked(TALK, clock)).toBe(false);
  });

  it("checks the later snapshot when that was the only one showing the named item", () => {
    const turn = reassigned();
    turn.snapshot.things = [thing(PHOTOS[0]!)];
    say("xóa số 1", turn);
    now = [PHOTOS[0]!, { ...PHOTOS[1]!, revision: 9 }];
    expect(say("Ảnh núi", numbered("hill"))).toMatchObject({ kind: "say", say: expect.stringContaining("vừa thay đổi") });
  });

  it("keeps both numbered starts when the first screen had no numbers", () => {
    const sea = numbered("sea");
    sea.snapshot.things = [thing(PHOTOS[0]!)];
    const hill = numbered("hill");
    hill.snapshot.things = [thing(PHOTOS[1]!)];
    const turn = { ...seen([]), alternatives: [sea, hill] };
    expect(say("xóa số 1", turn)).toMatchObject({ kind: "say", marks: { state: "asking" } });
    expect(targetAsked(TALK, clock)).toBe(true);
    now = [PHOTOS[0]!, { ...PHOTOS[1]!, revision: 9 }];
    expect(say("Ảnh núi", numbered("hill"))).toMatchObject({ kind: "say", say: expect.stringContaining("vừa thay đổi") });
    expect(did(say("đúng"))).toEqual(["canvas.remove", ["sitem_hill"]]);
    expect(targetAsked(TALK, clock)).toBe(false);
  });

  it("keeps asking for a name if the first screen had no numbers and the user repeats the number", () => {
    say("xóa số 1", { ...seen([]), alternatives: [numbered("sea"), numbered("hill")] });
    expect(say("số 1", numbered("hill"))).toMatchObject({ kind: "say", marks: { state: "asking" } });
    expect(did(say("Ảnh núi", numbered("hill")))).toEqual(["canvas.remove", ["sitem_hill"]]);
    expect(say("Ảnh núi", numbered("hill"))).toEqual({ kind: "none" });
  });

  it("checks every numbered start for a changed revision of the same candidate", () => {
    const fresh = numbered("hill");
    now = [PHOTOS[0]!, { ...PHOTOS[1]!, revision: 9 }];
    fresh.snapshot.things = now.map(thing);
    say("xóa số 1", { ...fresh, alternatives: [numbered("sea"), numbered("hill")] });
    expect(say("Ảnh núi", fresh)).toMatchObject({ kind: "say", say: expect.stringContaining("vừa thay đổi") });
  });

  it("does not carry a numbered removal to another screen", () => {
    say("xóa số 1", reassigned());
    expect(say("Ảnh biển", seen(PHOTOS, { clientId: "page_2" }))).toMatchObject({ kind: "say", marks: { state: "none" } });
    expect(targetAsked(TALK, clock)).toBe(false);
  });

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
    expect(say("delete the one on the left", seen(), "en")).toMatchObject({ kind: "say", say: expect.stringContaining("has just changed") });
    expect(did(say("yes", undefined, "en"))).toEqual(["canvas.remove", ["sitem_sea"]]);
    say("xóa cái bên trái", seen());
    expect(did(say("Đúng"))).toEqual(["canvas.remove", ["sitem_sea"]]);
    // Without their marks these would be a yes.
    for (const no of ["Dạ đừng ạ", "Dừng ạ", "Đừng vậy", "Vâng, đừng", "Dừng rồi"]) {
      say("xóa cái bên trái", seen());
      expect(say(no), no).toMatchObject({ kind: "say", say: expect.not.stringContaining("?") });
    }
    say("xóa cái bên trái", seen());
    expect(say("Đúng à?"), "asks back").toEqual({ kind: "none" });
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

  it.each([
    ["bỏ số 2", "lake"], ["xóa số 2 nhé", "lake"], ["số 2 nhé", "lake"], ["bỏ ảnh hồ", "lake"], ["ừ, cái ảnh hồ ấy", "lake"], ["ý tôi là ảnh biển", "sea"], ["chọn số 2", "lake"], ["the second one please", "lake"],
    ["à, ảnh hồ ạ", "lake"], ["cái ảnh hồ nọ", "lake"],
  ])("takes “%s”, said as people answer, for exactly that one", (answer, id) => {
    say("xóa cái bên trái", seen(STACKED));
    expect(did(say(answer, seen(STACKED)))).toEqual(["canvas.remove", [`sitem_${id}`]]);
  });

  it.each([
    "đừng xóa ảnh hồ", "không phải ảnh hồ", "Gửi ảnh hồ cho Nam nhé", "mở ảnh hồ", "ảnh hồ chụp ở đâu vậy?", "đổi tên ảnh hồ", "don't delete ảnh hồ", "để sau nhé",
    "no, ảnh hồ", "ảnh hồ, no", "no, cái này", "ảnh hồ à?", "ảnh hồ?", "số 2?", "the second one?", "number 2?",
  ])("does not take “%s” for an answer, though it names one of them", (text) => {
    say("xóa cái bên trái", seen(STACKED));
    expect(did(say(text, seen(STACKED)))).not.toEqual(["canvas.remove", expect.anything()]);
    expect(targetAsked(TALK, clock), "and the question is over").toBe(false);
  });

  it("does not finish an old request because something was pressed or pointed at while asking about it", () => {
    say("xóa cái bên trái", seen(STACKED));
    expect(say("Ảnh này chụp ở đâu vậy?", seen(STACKED, {}, ["item:sitem_lake"]))).toMatchObject({ kind: "data", request: null, targets: [{ ref: "item:sitem_lake", why: "pressed" }] });
    say("xóa cái bên trái", seen(STACKED));
    expect(say("cái phía dưới là ảnh chụp ở đâu?", seen(STACKED))).toMatchObject({ kind: "data", request: null });
  });

  it.each([["ảnh số 2", "lake"], ["xóa ảnh số 2 nhé", "lake"], ["tấm ảnh thứ hai", "lake"], ["photo number 2", "lake"], ["the second photo please", "lake"], ["ảnh số 1", "sea"]])("takes “%s”, a kind of thing with its number, for that one", (answer, id) => {
    say("xóa cái bên trái", seen(STACKED));
    expect(did(say(answer, seen(STACKED)))).toEqual(["canvas.remove", [`sitem_${id}`]]);
  });

  it("does not take a kind and a number that do not go together, or that name another one, for an answer", () => {
    now = [STACKED[0]!, { id: "lake", title: "Kế hoạch", x: 10, y: 300, look: "document" }];
    say("xóa cái bên trái", seen(now));
    expect(say("ảnh số 2", seen(now)), "number two is no picture").toEqual({ kind: "none" });
    now = [{ ...STACKED[0]!, title: "Ảnh số 2" }, { ...STACKED[1]!, title: "Ảnh số 1" }];
    say("xóa cái bên trái", seen(now));
    expect(did(say("ảnh số 2", seen(now))), "that is what it is called").toEqual(["canvas.remove", ["sitem_sea"]]);
    say("xóa cái bên trái", seen(STACKED));
    expect(did(say("ảnh số 2 chụp ở đâu", seen(STACKED)))).not.toEqual(["canvas.remove", expect.anything()]);
    say("xóa cái bên trái", seen(STACKED));
    expect(did(say("hai năm", seen(STACKED)))).not.toEqual(["canvas.remove", expect.anything()]);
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
