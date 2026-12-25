import { appIntentSchema, describeAppIntent, isPersonOnlyAppIntent, TRAY_INTENT_KINDS, voiceTraySchema, websiteShotEditIntent } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { matchAppIntent, slashCommandAppIntent } from "../src/index.ts";
import { matchTrayIntent } from "../src/tray-intents.ts";

const read = (text: string, trayItems?: number) => matchAppIntent(text, { trayItems });
const intentOf = (text: string, trayItems?: number) => {
  const match = read(text, trayItems);
  return match?.kind === "intent" ? match.intent : undefined;
};

describe("short words about the context tray", () => {
  it.each([
    ["bỏ ảnh thứ hai", { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }],
    ["Bỏ tấm thứ 2 đi.", { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }],
    ["xoá mục số 3", { kind: "tray.remove", trayPosition: 3, trayThing: "item" }],
    ["bỏ ảnh cuối cùng nhé", { kind: "tray.remove", trayPosition: -1, trayThing: "picture" }],
    ["remove the second picture", { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }],
    ["drop the last one", { kind: "tray.remove", trayPosition: -1, trayThing: "item" }],
    ["take the third image out", { kind: "tray.remove", trayPosition: 3, trayThing: "picture" }],
    ["take out the 3rd screenshot please", { kind: "tray.remove", trayPosition: 3, trayThing: "picture" }],
    ["xoá hết", { kind: "tray.clear" }],
    ["Bỏ mấy ảnh này", { kind: "tray.clear" }],
    ["clear all", { kind: "tray.clear" }],
    ["ghim ảnh đầu tiên", { kind: "tray.pin", trayPosition: 1, trayThing: "picture" }],
    ["pin these", { kind: "tray.pin" }],
    ["bỏ ghim ảnh thứ nhất", { kind: "tray.unpin", trayPosition: 1, trayThing: "picture" }],
    ["đính kèm hết", { kind: "tray.attach" }],
    ["attach the first item", { kind: "tray.attach", trayPosition: 1, trayThing: "item" }],
  ])("reads %j while the tray holds four things", (text, intent) => {
    expect(intentOf(text, 4)).toEqual(intent);
    expect(appIntentSchema.safeParse(intent).success).toBe(true);
  });

  it.each([
    ["bỏ ảnh 2", { kind: "tray.remove", trayPosition: 2, trayThing: "picture", trayNumbered: true }],
    ["bỏ ảnh số 2", { kind: "tray.remove", trayPosition: 2, trayThing: "picture", trayNumbered: true }],
    ["bỏ ảnh hai", { kind: "tray.remove", trayPosition: 2, trayThing: "picture", trayNumbered: true }],
    ["remove picture 2", { kind: "tray.remove", trayPosition: 2, trayThing: "picture", trayNumbered: true }],
    ["pin photo number three", { kind: "tray.pin", trayPosition: 3, trayThing: "picture", trayNumbered: true }],
    ["bỏ ảnh thứ 2", { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }],
    ["remove the 2nd picture", { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }],
    ["bỏ mục 2", { kind: "tray.remove", trayPosition: 2, trayThing: "item" }],
    ["ghim mục 2", { kind: "tray.pin", trayPosition: 2, trayThing: "item" }],
    ["bỏ ghim mục 2", { kind: "tray.unpin", trayPosition: 2, trayThing: "item" }],
    ["đính kèm mục 2", { kind: "tray.attach", trayPosition: 2, trayThing: "item" }],
    ["remove item 2", { kind: "tray.remove", trayPosition: 2, trayThing: "item" }],
    ["pin item 2", { kind: "tray.pin", trayPosition: 2, trayThing: "item" }],
    ["unpin item 2", { kind: "tray.unpin", trayPosition: 2, trayThing: "item" }],
    ["attach item 2", { kind: "tray.attach", trayPosition: 2, trayThing: "item" }],
  ])("tells the number on a thing from its place among the pictures in %j", (text, intent) => {
    expect(intentOf(text, 4)).toEqual(intent);
    expect(appIntentSchema.safeParse(intent).success).toBe(true);
  });

  it("reads back a number as a number and a place as a place", () => {
    const said = (intent: object, locale: "vi" | "en") => describeAppIntent(intent as never, locale);
    const numbered = { kind: "tray.remove", trayPosition: 2, trayThing: "picture", trayNumbered: true };
    const counted = { kind: "tray.remove", trayPosition: 2, trayThing: "picture" };
    expect(said(numbered, "vi")).toContain("bỏ ảnh 2 khỏi khay");
    expect(said(counted, "vi")).toContain("bỏ ảnh thứ 2 khỏi khay");
    expect(said(numbered, "en")).toContain("Taking picture 2 out");
    expect(said(counted, "en")).toContain("Taking the 2nd picture out");
    expect(said({ kind: "tray.remove", trayPosition: 2, trayThing: "item" }, "vi")).toContain("bỏ mục 2 khỏi khay");
    expect(said({ kind: "tray.remove", trayPosition: 3, trayThing: "item" }, "en")).toContain("Taking item 3 out");
  });

  it("leaves the same words to Clark when the page has nothing in its tray, or says nothing about one", () => {
    for (const text of ["bỏ ảnh thứ hai", "xoá hết", "remove the second picture", "clear all", "ghim ảnh đầu tiên", "đính kèm hết"]) {
      expect(intentOf(text, 0), text).toBeUndefined();
      expect(read(text, 0), text).toEqual(read(text));
    }
  });

  it("never takes a request about the files for a command about the tray", () => {
    for (const text of [
      "Thêm mấy ảnh này vào README",
      "Add these pictures to the README",
      "bỏ mấy ảnh này vào README",
      "xoá nền ảnh thứ hai",
      "remove the background from the second picture",
      "bỏ hai",
      "bỏ ảnh thứ hai rồi thêm phần còn lại vào README",
      "ghim ghi chú này lên đầu trang",
      "attach a budget table to the report",
    ]) {
      expect(read(text, 4), text).toEqual(read(text));
      expect(intentOf(text, 4)?.kind ?? "none", text).not.toMatch(/^tray\./);
    }
  });

  it.each([
    "bỏ dấu đi", "gõ dấu", "xoá dấu", "bỏ đầu", "bỏ cưới", "bỏ anh Hai", "Xoá anh Năm", "bỏ ảnh sau", "bỏ hình nam", "bỏ hình nấm", "go first", "Go last",
    "keep the first one", "Keep everything", "giữ lại tất cả", "bỏ ảnh thứ hai trong README",
  ])("leaves %j to Clark, which only sounds like one once its marks are gone or names nothing in the tray", (text) => {
    expect(intentOf(text, 6)?.kind ?? "none").not.toMatch(/^tray\./);
    expect(read(text, 6)).toEqual(read(text));
  });

  it.each([
    ["bo anh thu hai", { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }],
    ["bỏ ảnh sau cùng", { kind: "tray.remove", trayPosition: -1, trayThing: "picture" }],
    ["bỏ ảnh thứ sáu", { kind: "tray.remove", trayPosition: 6, trayThing: "picture" }],
    ["gỡ ảnh cuối", { kind: "tray.remove", trayPosition: -1, trayThing: "picture" }],
    ["xóa hết", { kind: "tray.clear" }],
    ["bỏ toàn bộ", { kind: "tray.clear" }],
    ["Clark ơi, bỏ ảnh thứ hai giúp tôi", { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }],
    ["Clark, remove the second picture please", { kind: "tray.remove", trayPosition: 2, trayThing: "picture" }],
    ["keep the second one in the tray", { kind: "tray.pin", trayPosition: 2, trayThing: "item" }],
    ["giữ lại ảnh đầu tiên trong khay", { kind: "tray.pin", trayPosition: 1, trayThing: "picture" }],
  ])("still reads %j", (text, intent) => {
    expect(intentOf(text, 6)).toEqual(intent);
  });

  it("answers for a place the tray does not have, and for an empty tray it was named in, instead of guessing", () => {
    expect(read("bỏ ảnh thứ năm", 4)).toEqual({ kind: "refused", say: "Trong khay có 4 mục nên tôi chưa đổi gì." });
    expect(matchAppIntent("remove item 3", { trayItems: 1, locale: "en" })).toEqual({
      kind: "refused",
      say: "The tray holds 1 thing, so nothing was changed.",
    });
    expect(read("dọn khay", 0)).toEqual({ kind: "refused", say: "Trong khay chưa có gì." });
    expect(matchAppIntent("take the first picture out of the tray", { trayItems: 0, locale: "en" })).toEqual({
      kind: "refused",
      say: "There is nothing in the tray.",
    });
  });
});

describe("the same words with a preview of website pictures open", () => {
  it("are about the preview until they name the tray", () => {
    expect(websiteShotEditIntent("bỏ ảnh 2", 3)).toEqual({ omit: 2 });
    for (const text of ["bỏ ảnh 2 khỏi khay", "remove picture 2 from the tray"]) {
      expect(websiteShotEditIntent(text, 3), text).toBeUndefined();
      expect(intentOf(text, 3), text).toMatchObject({ kind: "tray.remove", trayPosition: 2, trayThing: "picture" });
    }
    expect(websiteShotEditIntent("bỏ ảnh 1 và 2 khỏi khay", 3)).toBeUndefined();
    expect(intentOf("bỏ ảnh 1 và 2 khỏi khay", 3)).toMatchObject({ kind: "tray.remove" });
  });
});

describe("several things out of the tray at once", () => {
  const out = (trayPositions: number[], trayThing: string, more: object = {}) => ({ kind: "tray.remove", trayPositions, trayThing, ...more });
  const byNumber = { trayNumbered: true };

  it.each([
    ["bỏ ảnh 2 và 3", out([2, 3], "picture", byNumber)],
    ["Clark ơi, bỏ ảnh 2, 3 và 5 giúp mình với ạ", out([2, 3, 5], "picture", byNumber)],
    ["bỏ ảnh hai và ba", out([2, 3], "picture", byNumber)],
    ["bỏ ảnh số hai với ảnh số bốn đi", out([2, 4], "picture", byNumber)],
    ["bo anh 2 va 3", out([2, 3], "picture", byNumber)],
    ["xoá mục 1, 3", out([1, 3], "item")],
    ["gỡ mục 2 đến 4", out([2, 3, 4], "item")],
    ["gỡ ảnh 2, 3 và 4 ra", out([2, 3, 4], "picture", byNumber)],
    ["bỏ bớt ảnh 2 và 3 ra đi", out([2, 3], "picture", byNumber)],
    ["bỏ ảnh 2-4", out([2, 3, 4], "picture", byNumber)],
    ["bỏ tấm thứ hai và thứ ba", out([2, 3], "picture")],
    ["bỏ hai ảnh cuối", out([-1, -2], "picture")],
    ["bỏ bớt 2 tấm cuối cùng đi", out([-1, -2], "picture")],
    ["bỏ 3 cái đầu", out([1, 2, 3], "item")],
    ["bỏ ảnh đầu và ảnh cuối", out([1, -1], "picture")],
    ["lấy ảnh 2 và 3 ra", out([2, 3], "picture", byNumber)],
    ["bỏ ảnh 2 và 3 khỏi khay", out([2, 3], "picture", byNumber)],
    ["remove pictures 2 and 3", out([2, 3], "picture", byNumber)],
    ["remove images two, three, and five please", out([2, 3, 5], "picture", byNumber)],
    ["remove the last two pictures", out([-1, -2], "picture")],
    ["drop the last two", out([-1, -2], "item")],
    ["take the first 3 screenshots out", out([1, 2, 3], "picture")],
    ["take the second and third pictures out of the tray", out([2, 3], "picture")],
    ["get rid of the first and the last one", out([1, -1], "item")],
    ["delete items 2 to 4", out([2, 3, 4], "item")],
  ])("reads %j", (text, intent) => {
    expect(intentOf(text, 6)).toEqual(intent);
    expect(appIntentSchema.safeParse(intent).success).toBe(true);
  });

  it.each([
    ["bỏ hết trừ ảnh đầu", out([1], "picture", { trayExcept: "item" })],
    ["xoá tất cả ngoại trừ tấm cuối ra", out([-1], "picture", { trayExcept: "item" })],
    ["bỏ hết trừ ảnh 2 và 3 nhé", out([2, 3], "picture", { trayExcept: "item", ...byNumber })],
    ["bỏ tất cả ảnh trừ ảnh đầu", out([1], "picture", { trayExcept: "picture" })],
    ["giữ ảnh đầu, bỏ hết còn lại", out([1], "picture", { trayExcept: "item" })],
    ["chỉ giữ lại hai ảnh đầu trong khay", out([1, 2], "picture", { trayExcept: "item" })],
    ["remove everything except the first picture", out([1], "picture", { trayExcept: "item" })],
    ["remove all but the last two", out([-1, -2], "item", { trayExcept: "item" })],
    ["remove all the pictures except pictures 1 and 3", out([1, 3], "picture", { trayExcept: "picture", ...byNumber })],
    ["keep the first one and remove the rest", out([1], "item", { trayExcept: "item" })],
  ])("reads what stays in %j", (text, intent) => {
    expect(intentOf(text, 6)).toEqual(intent);
    expect(appIntentSchema.safeParse(intent).success).toBe(true);
  });

  it.each([
    "bỏ 2 và 3", "bỏ thứ hai và thứ ba", "bỏ đầu và cuối", "bỏ hai ảnh", "remove three pictures", "remove 2 and 3", "bỏ ảnh 2 và 3 rồi thêm phần còn lại vào README", "bỏ ảnh 2 và mục 3",
    "bỏ ảnh 2.5", "bỏ ảnh 4 đến 2", "bỏ hết trừ hai cái", "remove all but two", "remove everything except the logo", "bỏ ảnh anh Hai và anh Ba", "ghim ảnh 2 và 3", "chỉ giữ ảnh đầu", "bỏ ảnh 0 và 1",
  ])("leaves %j to Clark, as it does not say which things in the tray", (text) => {
    expect(intentOf(text, 6)?.kind ?? "none").not.toMatch(/^tray\./);
    expect(read(text, 6)).toEqual(read(text));
  });

  it("says one thing as the one place it is, whatever way it was said", () => {
    expect(intentOf("bỏ 1 ảnh cuối", 4)).toEqual({ kind: "tray.remove", trayPosition: -1, trayThing: "picture" });
    expect(intentOf("bỏ ảnh 2 và 2", 4)).toEqual({ kind: "tray.remove", trayPosition: 2, trayThing: "picture", trayNumbered: true });
  });

  it("takes nothing out when one of the numbers is not there, or when the one thing is what stays", () => {
    const nothing = { kind: "refused", say: "Trong khay có 4 mục nên tôi chưa đổi gì." };
    for (const text of ["bỏ ảnh 2 và 9", "bỏ 5 ảnh cuối", "bỏ hết trừ ảnh 7"]) expect(read(text, 4), text).toEqual(nothing);
    expect(read("bỏ hết trừ ảnh đầu", 1)).toEqual({ kind: "refused", say: "Trong khay có 1 mục nên tôi chưa đổi gì." });
  });

  it("is said back as the person said it", () => {
    const said = (intent: object, locale: "vi" | "en") => describeAppIntent(intent as never, locale);
    expect(said(out([2, 3], "picture", byNumber), "vi")).toContain("bỏ ảnh 2 và 3 khỏi khay");
    expect(said(out([2, 3, 4], "item"), "en")).toContain("Taking items 2 to 4 out");
    expect(said(out([-1, -2], "picture"), "vi")).toContain("bỏ 2 ảnh cuối khỏi khay");
    expect(said(out([-1, -2], "picture"), "en")).toContain("Taking the last 2 pictures out");
    expect(said(out([1, 2], "picture"), "en")).toContain("the first 2 pictures");
    expect(said(out([2, -1], "picture"), "en")).toContain("the 2nd picture and the last picture");
    expect(said(out([-2], "picture", { trayExcept: "item" }), "vi")).toContain("trừ ảnh thứ 2 từ cuối lên");
    expect(said(out([1], "picture", { trayExcept: "item" }), "vi")).toContain("bỏ hết khỏi khay, trừ ảnh đầu tiên");
    expect(said(out([1], "picture", { trayExcept: "picture" }), "en")).toContain("Taking every picture out of the tray except the first picture");
  });
});

describe("/tray", () => {
  const typed = (argument: string, trayItems?: number) => slashCommandAppIntent({ command: "tray", argument }, "en", { trayItems });

  it.each([
    ["attach", { kind: "tray.attach" }],
    ["remove 2", { kind: "tray.remove", trayPosition: 2, trayThing: "item" }],
    ["bỏ 2", { kind: "tray.remove", trayPosition: 2, trayThing: "item" }],
    ["remove last", { kind: "tray.remove", trayPosition: -1, trayThing: "item" }],
    ["remove 2 3", { kind: "tray.remove", trayPositions: [2, 3], trayThing: "item" }],
    ["bỏ 1, 3", { kind: "tray.remove", trayPositions: [1, 3], trayThing: "item" }],
    ["remove 2-4", { kind: "tray.remove", trayPositions: [2, 3, 4], trayThing: "item" }],
    ["remove last two", { kind: "tray.remove", trayPositions: [-1, -2], trayThing: "item" }],
    ["clear", { kind: "tray.clear" }],
    ["pin 1", { kind: "tray.pin", trayPosition: 1, trayThing: "item" }],
    ["unpin", { kind: "tray.unpin" }],
  ])("reads /tray %s", (argument, intent) => {
    expect(typed(argument, 4)).toEqual({ kind: "intent", intent });
  });

  it("says what can follow it for anything else, and takes nothing out for a bare remove", () => {
    for (const argument of ["", "remove", "clear 2", "remove 0", "remove 100", "shuffle"]) {
      expect(typed(argument, 4), argument).toMatchObject({ kind: "refused", say: expect.stringContaining("/tray remove 2") });
    }
    expect(typed("remove 9", 4)).toEqual({ kind: "refused", say: "The tray holds 4 things, so nothing was changed." });
  });
});

describe("what a tray command may carry", () => {
  it("is the person's alone, and always says which thing it takes out", () => {
    for (const kind of TRAY_INTENT_KINDS) expect(isPersonOnlyAppIntent(kind), kind).toBe(true);
    expect(appIntentSchema.safeParse({ kind: "tray.remove" }).success).toBe(false);
    expect(appIntentSchema.safeParse({ kind: "tray.clear", trayPosition: 1 }).success).toBe(false);
    expect(appIntentSchema.safeParse({ kind: "tray.pin", trayThing: "picture" }).success).toBe(false);
    expect(appIntentSchema.safeParse({ kind: "nav.home", trayPosition: 1 }).success).toBe(false);
    expect(appIntentSchema.safeParse({ kind: "tray.pin", trayNumbered: true }).success).toBe(false);
    for (const several of [
      { kind: "tray.pin", trayPositions: [1, 2] }, { kind: "tray.clear", trayPositions: [1, 2] }, { kind: "tray.remove", trayPositions: [2] }, { kind: "tray.remove", trayPositions: [2, 2] },
      { kind: "tray.remove", trayPosition: 1, trayPositions: [1, 2] }, { kind: "tray.remove", trayPosition: 1, trayExcept: "item" }, { kind: "tray.remove", trayPositions: [0, 1] }, { kind: "nav.home", trayExcept: "item" },
    ]) expect(appIntentSchema.safeParse(several).success, JSON.stringify(several)).toBe(false);
  });

  it("tells a voice session a count and attachment ids, and never a name or a path", () => {
    const frame = { type: "tray", version: 1, items: 4 };
    expect(voiceTraySchema.safeParse(frame).success).toBe(true);
    expect(voiceTraySchema.safeParse({ ...frame, items: 100 }).success).toBe(false);
    expect(voiceTraySchema.safeParse({ ...frame, names: ["shot.png"] }).success).toBe(false);
  });
});

describe("a word that only folds onto one of the tray's", () => {
  it("reads \"lẫn\" as \"and\", and not \"lần\", a time", () => {
    expect(matchTrayIntent("bỏ ảnh 2 lần 3", 6, "vi")).toBeUndefined();
    expect(matchTrayIntent("bỏ ảnh 2 lẫn 3", 6, "vi")).toMatchObject({ intent: { trayPositions: [2, 3] } });
  });
});
