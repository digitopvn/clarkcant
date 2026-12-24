import { appIntentSchema, describeAppIntent, isPersonOnlyAppIntent, TRAY_INTENT_KINDS, voiceTraySchema } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { matchAppIntent, slashCommandAppIntent } from "../src/index.ts";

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

describe("/tray", () => {
  const typed = (argument: string, trayItems?: number) => slashCommandAppIntent({ command: "tray", argument }, "en", { trayItems });

  it.each([
    ["attach", { kind: "tray.attach" }],
    ["remove 2", { kind: "tray.remove", trayPosition: 2, trayThing: "item" }],
    ["bỏ 2", { kind: "tray.remove", trayPosition: 2, trayThing: "item" }],
    ["remove last", { kind: "tray.remove", trayPosition: -1, trayThing: "item" }],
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
  });

  it("tells a voice session a count and attachment ids, and never a name or a path", () => {
    const frame = { type: "tray", version: 1, items: 4 };
    expect(voiceTraySchema.safeParse(frame).success).toBe(true);
    expect(voiceTraySchema.safeParse({ ...frame, items: 100 }).success).toBe(false);
    expect(voiceTraySchema.safeParse({ ...frame, names: ["shot.png"] }).success).toBe(false);
  });
});
