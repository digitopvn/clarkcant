import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SemanticBounds } from "../src/canvas/semantic-bounds.ts";
import { MESSAGES_VI, type MessageKey } from "../src/i18n/messages.ts";
import type { LensArea } from "../src/lens/lens-areas.ts";
import { createLens, type Lens, type LensIntent } from "../src/lens/lens-controller.ts";
import { lensThings, type LensItem } from "../src/lens/lens-numbering.ts";

/** Numbers on what is on the screen: how they are given, what takes one away, and what choosing by them does. */

const at = (y = 0): SemanticBounds["rect"] => ({ x: 0, y, width: 200, height: 40 });
const item = (id: string, y = 0): SemanticBounds => ({ ref: `item:sitem_${id}`, kind: "item", id: `sitem_${id}`, itemId: `sitem_${id}`, revision: 90, label: `${id}, Ghi chú, Đang chọn`, space: "viewport", rect: at(y), clipped: false });
const row = (widget: string, id: string, itemId: string | null = null): SemanticBounds => ({ ref: `widget:${widget}/row:${id}`, kind: "row", id, itemId, revision: 1, label: `Dòng ${id}`, space: "viewport", rect: at(), clipped: false });
const widget = (id: string, itemId: string | null = null): SemanticBounds => ({ ref: `widget:${id}`, kind: "widget", id, itemId, revision: 1, label: `Widget ${id}`, space: "viewport", rect: at(), clipped: false });

let bounds: SemanticBounds[];
let order: string[];
let known: Record<string, LensItem>;
let plain: number;
let work: boolean;
let areas: Record<string, LensArea>;
let lens: Lens;
const said = (id: string): LensItem => ({ title: "Ảnh quán", revision: 1, changedAt: null, ...known[`sitem_${id}`] });
const standing = (): number[] => (lens.getState().view?.entries ?? []).filter((entry) => entry.stands).map((entry) => entry.number);
const refOf = (number: number): string | undefined => lens.getState().view?.entries.find((entry) => entry.number === number)?.ref;
const choose = (...lensNumbers: number[]): string => lens.run({ kind: "lens.choose", lensId: lens.getState().view?.lensId, lensNumbers } as LensIntent);

beforeEach(() => {
  vi.useFakeTimers();
  order = Array.from({ length: 30 }, (_, index) => `sitem_${String(index + 1)}`);
  bounds = order.map((id, index) => item(id.slice(6), index * 10));
  known = {};
  plain = 0;
  work = false;
  areas = {};
  lens = createLens({ t: () => (key: MessageKey) => MESSAGES_VI[key], locale: () => "vi", read: () => {
    const screen = lensThings(bounds, order, (id) => said(id.slice(6)));
    return { ...screen, things: screen.things.map((thing) => ({ ...thing, area: areas[thing.ref] })), plain, work };
  } });
});
afterEach(() => {
  lens.close();
  vi.useRealTimers();
});

describe("which number a thing gets", () => {
  it("goes by the order things are read in and not where the page drew them, thirty with the same name too", () => {
    bounds = [...bounds].reverse();
    lens.run({ kind: "lens.open" });
    expect(standing()).toHaveLength(30);
    expect([1, 2, 30].map(refOf)).toEqual(["item:sitem_1", "item:sitem_2", "item:sitem_30"]);
    expect(lens.getState().view?.entries[0]?.label, "its name, not its state").toBe("Ảnh quán");
  });

  it("starts with what is inside widgets, then the things themselves, and gives nothing two numbers", () => {
    bounds = [item("2"), widget("menu", "sitem_2"), row("menu", "b", "sitem_2"), item("1"), widget("shifts", "sitem_1"), row("shifts", "a", "sitem_1")];
    lens.run({ kind: "lens.open" });
    expect([1, 2, 3, 4].map(refOf)).toEqual(["widget:shifts/row:a", "widget:menu/row:b", "item:sitem_1", "item:sitem_2"]);
    expect(standing()).toHaveLength(4);
  });

  it("numbers only whole things when there are more parts than numbers, and says so", () => {
    bounds = [widget("menu"), ...Array.from({ length: 120 }, (_, index) => row("menu", String(index)))];
    expect(lens.run({ kind: "lens.open" })).toContain("chỉ đánh số các mục chính");
    expect(standing()).toEqual([1]);
    expect(refOf(1)).toBe("widget:menu");
  });

  it("says what it cannot see into instead of guessing", () => {
    plain = 2;
    expect(lens.run({ kind: "lens.open" })).toContain("Có 2 vùng không có cấu trúc");
    lens.close();
    bounds = [];
    expect(() => lens.run({ kind: "lens.open" })).toThrow("không có cấu trúc để đọc");
    plain = 0;
    expect(() => lens.run({ kind: "lens.open" })).toThrow("chưa có gì để đánh số");
  });

  it("does not call a list of work empty, and says what on it would get a number", () => {
    bounds = [];
    work = true;
    expect(() => lens.run({ kind: "lens.open" })).toThrow("Công việc và câu hỏi trong danh sách này không đánh số được");
    bounds = [item("1")];
    expect(lens.run({ kind: "lens.open" })).toContain("Đã đánh số 1 mục");
  });
});

describe("a number is only ever the thing it was given to", () => {
  beforeEach(() => void lens.run({ kind: "lens.open" }));

  it("follows a thing that moved, and a new thing in its place gets no number", () => {
    bounds = [item("new", 0), ...bounds.map((entry) => ({ ...entry, revision: 200, rect: at(entry.rect.y + 500) }))];
    order = ["sitem_new", ...order];
    vi.advanceTimersByTime(300);
    expect(standing()).toHaveLength(30);
    expect(refOf(1)).toBe("item:sitem_1");
    expect(lens.getState().view?.entries[0]?.rect.y).toBe(500);
  });

  it.each([
    ["scrolled out of sight", () => void (bounds = bounds.filter((entry) => entry.id !== "sitem_4"))],
    ["renamed", () => void (known["sitem_4"] = { title: "Tên khác", revision: 2, changedAt: null })],
  ])("one that was %s does not count, and the others stay who they were", (_, change) => {
    change();
    vi.advanceTimersByTime(300);
    expect(standing()).toEqual([...Array(30).keys()].map((index) => index + 1).filter((number) => number !== 4));
    expect(() => choose(3, 4)).toThrow("Số 4 không còn chỉ đúng mục lúc đầu nữa nên tôi chưa chọn gì. Đang có số 1 đến 3 và 5 đến 30.");
    expect(lens.getState().view?.chosen, "nothing of it was carried out").toEqual([]);
    expect(refOf(5)).toBe("item:sitem_5");
  });

  it("is checked as it is used, not only now and then", () => {
    bounds = bounds.filter((entry) => entry.id !== "sitem_4");
    expect(() => choose(4)).toThrow("Số 4 không còn");
  });

  it("comes back with the same thing, unchanged, and not with a changed one", () => {
    const all = bounds;
    known["sitem_2"] = { title: "Ảnh", revision: 1, changedAt: "2026-12-01T00:00:00Z" };
    bounds = [item("9")];
    vi.advanceTimersByTime(300);
    expect(standing()).toEqual([9]);
    bounds = all;
    known["sitem_3"] = { title: "Khác", revision: 5, changedAt: null };
    vi.advanceTimersByTime(300);
    expect(standing()).toHaveLength(29);
    expect(standing()).not.toContain(3);
  });

  it("tells whoever cannot see it that a number has gone, once, and only when the screen has come to rest", () => {
    const heard: string[] = [];
    lens.subscribe(() => heard.at(-1) !== lens.getState().said && heard.push(lens.getState().said));
    // A scroll takes them away a few at a time, and one of them is back before it ends.
    const all = bounds;
    for (const left of [[4], [4, 5], [4, 5, 6], [4, 5]]) {
      bounds = all.filter((entry) => !left.includes(Number(entry.id.slice(6))));
      vi.advanceTimersByTime(300);
    }
    vi.advanceTimersByTime(2_000);
    const gone = heard.filter((said) => said.includes("không còn"));
    expect(gone).toEqual(["Số 4 và 5 không còn trên màn hình như lúc đầu nên tôi đã cất đi. Các số khác vẫn giữ nguyên."]);

    bounds = all;
    vi.advanceTimersByTime(2_000);
    bounds = all.filter((entry) => ![4, 7].includes(Number(entry.id.slice(6))));
    vi.advanceTimersByTime(2_000);
    expect(heard.filter((said) => said.includes("không còn")).slice(1), "four was told already").toEqual([expect.stringMatching(/^Số 7 không còn/)]);
  });

  it("does not tell twice what a refused choice has just said", () => {
    bounds = bounds.filter((entry) => entry.id !== "sitem_4");
    expect(() => choose(4)).toThrow("Số 4 không còn");
    vi.advanceTimersByTime(2_000);
    expect(lens.getState().said).not.toContain("Số 4");
  });

  it("waits while one thing is opened on its own, and is the same number once the rest is back", () => {
    bounds = bounds.slice(0, 5);
    lens.run({ kind: "lens.open" });
    choose(2, 4);
    const all = bounds;
    bounds = [all[1]!];
    vi.advanceTimersByTime(200);
    expect(standing()).toEqual([2]);
    expect(lens.forTurn()).toMatchObject({ chosen: ["item:sitem_2"], lens: { chosen: [2] } });
    expect(() => choose(4)).toThrow("Số 4");
    bounds = all;
    vi.advanceTimersByTime(200);
    expect(standing()).toEqual([1, 2, 3, 4, 5]);
    expect([2, 4].map(refOf)).toEqual(["item:sitem_2", "item:sitem_4"]);
  });

  it("is what it was after the page has caught up again, and gone where the thing changed meanwhile", () => {
    bounds = bounds.slice(0, 3);
    lens.run({ kind: "lens.open" });
    // While the page was cut off, one thing was changed and another put in front of them all.
    bounds = [item("new", -10), ...bounds];
    order = ["sitem_new", ...order];
    known = { sitem_2: { title: "Ảnh quán mới", revision: 7, changedAt: null } };
    vi.advanceTimersByTime(200);
    expect(standing()).toEqual([1, 3]);
    expect([1, 3].map(refOf)).toEqual(["item:sitem_1", "item:sitem_3"]);
    expect(() => choose(2)).toThrow("Số 2");
  });

  it("numbers of an earlier set are refused, even when the same number is up again", () => {
    const { lensId } = lens.getState().view ?? {};
    lens.run({ kind: "lens.open" });
    expect(() => lens.run({ kind: "lens.choose", lensId, lensNumbers: [1] } as LensIntent)).toThrow("Các số đó không còn trên màn hình nữa");
    lens.close();
    expect(() => lens.run({ kind: "lens.choose", lensId, lensNumbers: [1] } as LensIntent)).toThrow("không còn trên màn hình");
  });

  it("goes away with the last thing it was on, and says how to get new ones", () => {
    bounds = [item("other")];
    vi.advanceTimersByTime(300);
    expect(lens.getState()).toMatchObject({ view: undefined, said: expect.stringContaining("“đánh số lên”") });
  });

  it("is put away when nobody uses it", () => {
    vi.advanceTimersByTime(100_000);
    lens.touch();
    vi.advanceTimersByTime(100_000);
    expect(lens.getState().view).toBeDefined();
    vi.advanceTimersByTime(30_000);
    expect(lens.getState().view).toBeUndefined();
  });
});

describe("choosing", () => {
  beforeEach(() => void lens.run({ kind: "lens.open" }));

  it("refines, goes back step by step, and says each time what is chosen", () => {
    expect(choose(3, 4, 5, 7, 8)).toBe("Đã chọn 5 mục: số 3 đến 5, 7 và 8.");
    expect(choose(3, 4, 5, 7, 8, 9)).toContain("6 mục");
    choose();
    expect(lens.run({ kind: "lens.undo" })).toContain("6 mục");
    expect(lens.run({ kind: "lens.undo" })).toContain("5 mục");
    expect(lens.run({ kind: "lens.undo" })).toBe("Không còn chọn mục nào.");
    expect(lens.getState().view?.undoable).toBe(false);
    expect(() => lens.run({ kind: "lens.undo" })).toThrow("Không có lựa chọn nào trước đó");
  });

  it("does not bring back something that has gone when going back", () => {
    choose(4, 5);
    choose(1);
    bounds = bounds.filter((entry) => entry.id !== "sitem_4");
    expect(lens.run({ kind: "lens.undo" })).toBe("Đã chọn 1 mục: số 5.");
  });

  it("tells a sentence which numbers are up, which still count and what 'these' would be", () => {
    choose(4, 5);
    bounds = bounds.filter((entry) => entry.id !== "sitem_4");
    const turn = lens.forTurn();
    expect(turn).toMatchObject({ chosen: ["item:sitem_5"], lens: { chosen: [5], undoable: true } });
    expect(turn?.lens.entries).toHaveLength(30);
    expect(turn?.lens.entries[3]).toEqual({ number: 4, ref: "item:sitem_4", stands: false });
    lens.run({ kind: "lens.close" });
    expect(lens.forTurn()).toBeUndefined();
  });
});

describe("a grid over something with no parts of its own", () => {
  const picture = (over: Partial<LensArea> = {}): LensArea => ({ rect: { x: 100, y: 50, width: 640, height: 360 }, seen: { x: 100, y: 50, width: 640, height: 360 }, of: { width: 1280, height: 720 }, source: "img_front", name: "", ...over });
  const divide = (...lensNumbers: number[]): string => lens.run({ kind: "lens.divide", ...(lensNumbers.length === 0 ? {} : { lensId: lens.getState().view?.lensId, lensNumbers }) } as LensIntent);
  const REF = "item:sitem_5";
  beforeEach(() => {
    areas = { [REF]: picture(), "item:sitem_6": picture({ rect: { x: 0, y: 0, width: 60, height: 60 }, seen: { x: 0, y: 0, width: 60, height: 60 } }) };
    lens.run({ kind: "lens.open" });
  });

  it("is offered for the one picture that is chosen, and for nothing else", () => {
    expect(choose(5)).toBe("Đã chọn 1 mục: số 5. Bạn nói “chia ô” nếu chỉ muốn một phần của nó.");
    expect(lens.canDivide()).toBe(true);
    for (const others of [[4], [5, 7], []]) {
      expect(choose(...others)).not.toContain("chia ô");
      expect(lens.canDivide()).toBe(false);
    }
    expect(() => divide()).toThrow("Bạn chọn đúng một mục");
    expect(() => divide(4)).toThrow("Số 4 không có hình");
    expect(() => divide(6)).toThrow("Số 6 đang hiện quá nhỏ để chia ô");
    expect(standing(), "nothing changed by what was refused").toHaveLength(30);
  });

  it("numbers nine squares, each a place in the picture's own pixels, and a second number narrows it down once more", () => {
    choose(5);
    expect(divide()).toContain("Đã chia Ảnh quán thành 9 ô");
    expect(standing()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(refOf(5)).toBe(`${REF}/region:427,240,426,240@1280x720`);
    expect(lens.getState().view?.entries[4]).toMatchObject({ label: "chính giữa, Ảnh quán", itemId: "sitem_5", revision: 1, kind: "region" });
    expect(lens.forTurn()?.chosen, "until a square is chosen, this is still the picture").toEqual([REF]);

    expect(choose(5)).toContain("Đã chọn ô 5, chính giữa, Ảnh quán. Trong ô này lại có 9 ô nhỏ hơn");
    expect(refOf(1)).toBe(`${REF}/region:427,240,142,80@1280x720`);
    expect(lens.getState().view?.entries[0]?.label).toBe("góc trên bên trái, ô 5 của Ảnh quán");
    expect(lens.forTurn(), "the square is chosen already, for whoever stops here").toMatchObject({ chosen: [`${REF}/region:427,240,426,240@1280x720`], lens: { chosen: [], undoable: true } });
    expect(lens.forTurn()?.parts.map(({ ref }) => ref)).toContain(`${REF}/region:427,240,426,240@1280x720`);

    expect(choose(9)).toBe("Đã chọn ô 9, góc dưới bên phải, ô 5 của Ảnh quán.");
    expect(lens.forTurn()).toMatchObject({ chosen: [`${REF}/region:711,400,142,80@1280x720`], lens: { chosen: [9] } });
    expect(() => divide()).toThrow("Các ô đang hiện rồi");
  });

  it("goes back one step at a time, to the same numbers on the same things", () => {
    const { lensId } = lens.getState().view ?? {};
    divide(5);
    choose(5);
    choose(9);
    lens.run({ kind: "lens.undo" });
    expect(lens.getState().view).toMatchObject({ chosen: [], grid: { within: 5 } });
    lens.run({ kind: "lens.undo" });
    expect(lens.getState().view?.grid?.within).toBeUndefined();
    expect(lens.run({ kind: "lens.undo" })).toContain("số 5");
    expect(lens.getState().view).toMatchObject({ lensId, chosen: [5] });
    expect(lens.getState().view?.grid).toBeUndefined();
    expect(refOf(30)).toBe("item:sitem_30");
  });

  it("follows the picture as it moves or is drawn larger, and stays the same place in it", () => {
    divide(5);
    const before = refOf(5);
    areas[REF] = picture({ rect: { x: 0, y: 0, width: 1280, height: 720 }, seen: { x: 0, y: 0, width: 1280, height: 720 } });
    vi.advanceTimersByTime(300);
    expect(refOf(5)).toBe(before);
    const rect = lens.getState().view?.entries[4]?.rect;
    expect([rect?.x, rect?.y, rect?.width, rect?.height].map((value) => Math.round(value ?? 0))).toEqual([427, 240, 426, 240]);
  });

  it("covers only what can be seen, and a square that is scrolled away stops counting", () => {
    areas[REF] = picture({ seen: { x: 100, y: 50, width: 640, height: 180 } });
    divide(5);
    expect(refOf(9)).toBe(`${REF}/region:853,240,427,120@1280x720`);
    areas[REF] = picture({ seen: { x: 100, y: 110, width: 640, height: 180 } });
    vi.advanceTimersByTime(300);
    expect(standing()).toEqual([4, 5, 6, 7, 8, 9]);
    expect(() => choose(2)).toThrow("Số 2 không còn chỉ đúng");
  });

  it.each([
    ["changed", () => void (known["sitem_5"] = { title: "Ảnh khác", revision: 2, changedAt: null })],
    ["gives way to another one of the same size, scrolled into view in the same thing", () => void (areas[REF] = picture({ source: "img_yard" }))],
    ["is another size",() => void (areas[REF] = picture({ of: { width: 640, height: 640 } }))],
    ["went", () => void (bounds = bounds.filter((entry) => entry.id !== "sitem_5"))],
  ])("goes when the picture %s, and no square is chosen in its place", (_, change) => {
    divide(5);
    const { lensId } = lens.getState().view ?? {};
    change();
    expect(() => lens.run({ kind: "lens.choose", lensId, lensNumbers: [5] } as LensIntent)).toThrow("không còn trên màn hình");
    expect(lens.getState().view).toBeUndefined();
  });

  it("says which picture it is over, since a thing can show several", () => {
    areas[REF] = picture({ source: "img_bar", name: "Quầy bar" });
    expect(divide(5)).toContain("Đã chia Quầy bar, Ảnh quán thành 9 ô");
    choose(5);
    expect(lens.getState().view?.entries[0]?.label).toBe("góc trên bên trái, ô 5 của Quầy bar, Ảnh quán");
    expect(lens.forTurn()?.parts.at(-1)?.label).toBe("ô 5 của Quầy bar, Ảnh quán");
  });

  it("is one set of numbers at a time: what was said of the things is not taken for a square", () => {
    const { lensId } = lens.getState().view ?? {};
    divide(5);
    expect(() => lens.run({ kind: "lens.choose", lensId, lensNumbers: [5] } as LensIntent)).toThrow("không còn trên màn hình");
    vi.advanceTimersByTime(130_000);
    expect(lens.getState().view, "and nobody using it puts it away like any other").toBeUndefined();
  });

  it("stops where the squares would be too small for their numbers", () => {
    areas[REF] = picture({ rect: { x: 0, y: 0, width: 160, height: 90 }, seen: { x: 0, y: 0, width: 160, height: 90 } });
    divide(5);
    expect(choose(5)).toBe("Đã chọn ô 5, chính giữa, Ảnh quán.");
    expect(lens.forTurn()?.chosen).toEqual([`${REF}/region:427,240,426,240@1280x720`]);
  });
});
