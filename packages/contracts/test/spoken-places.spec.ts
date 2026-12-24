import { describe, expect, it } from "vitest";

import { choosePlaces, foldRecallText, readPlaces } from "../src/index.ts";

const places = (words: string) => readPlaces(foldRecallText(words));
const thirty = Array.from({ length: 30 }, (_, index) => index + 1);

describe("numbers as people say them", () => {
  it("reads one, several and a run, in either language and mixed", () => {
    expect(places("số 3")).toEqual([3]);
    expect(places("2 với 7")).toEqual([2, 7]);
    expect(places("số hai và số bảy")).toEqual([2, 7]);
    expect(places("three to five")).toEqual([3, 4, 5]);
    expect(places("số 5 tới 3")).toEqual([5, 4, 3]);
    expect(places("number hai to bốn")).toEqual([2, 3, 4]);
  });

  it("reads numbers past ten as one number and not as several", () => {
    expect(places("mười hai")).toEqual([12]);
    expect(places("mười lăm đến mười tám")).toEqual([15, 16, 17, 18]);
    expect(places("hai mươi mốt")).toEqual([21]);
    expect(places("hai mươi tư")).toEqual([24]);
    expect(places("ba mươi")).toEqual([30]);
    expect(places("twenty three and eleven")).toEqual([23, 11]);
    expect(places("hai ba bốn")).toEqual([2, 3, 4]);
  });

  it("is nothing as soon as another word is among them", () => {
    expect(places("số 2 của tháng trước")).toBeUndefined();
    expect(places("đến 5")).toBeUndefined();
    expect(places("1 đến 900")).toBeUndefined();
    expect(places("")).toBeUndefined();
  });

  it("is a length of time and not two numbers", () => {
    for (const text of ["hai năm", "2 năm", "mười năm", "hai mươi năm", "năm năm"]) expect(places(text), text).toBeUndefined();
    expect(places("số hai và năm")).toEqual([2, 5]);
    expect(places("ba bốn năm")).toEqual([3, 4, 5]);
    expect(places("số năm")).toEqual([5]);
  });
});

describe("choosing exactly the numbers that were said", () => {
  it("takes a run without its exception, and everything but one", () => {
    expect(choosePlaces("từ 3 tới 8 trừ số 6", thirty)).toEqual({ ok: true, places: [3, 4, 5, 7, 8] });
    expect(choosePlaces("3 to 8 except 6", thirty)).toEqual({ ok: true, places: [3, 4, 5, 7, 8] });
    expect(choosePlaces("tất cả trừ 1 và 2", [1, 2, 3, 4])).toEqual({ ok: true, places: [3, 4] });
    expect(choosePlaces("all of them", [1, 2])).toMatchObject({ ok: false, why: "not-numbers" });
    expect(choosePlaces("everything", [1, 2])).toEqual({ ok: true, places: [1, 2] });
  });

  it.each([
    ["all but four", [1, 2, 3, 5, 6, 7, 8]],
    ["all but number four", [1, 2, 3, 5, 6, 7, 8]],
    ["everything but four and seven", [1, 2, 3, 5, 6, 8]],
    ["all of them except 4", [1, 2, 3, 5, 6, 7, 8]],
    ["tất cả mấy cái này trừ số 4", [1, 2, 3, 5, 6, 7, 8]],
    ["mọi thứ trừ 4", [1, 2, 3, 5, 6, 7, 8]],
    ["mọi mục ngoại trừ bốn với năm", [1, 2, 3, 6, 7, 8]],
    ["ba, năm đến bảy, trừ số sáu", [3, 5, 7]],
    ["từ ba đến tám mà không có số sáu", [3, 4, 5, 7, 8]],
    ["từ 3 đến 8 không tính số 6", [3, 4, 5, 7, 8]],
    ["three to eight but not six", [3, 4, 5, 7, 8]],
    ["three to eight and skip six", [3, 4, 5, 7, 8]],
    ["every one except seven", [1, 2, 3, 4, 5, 6, 8]],
    ["tất cả chỉ trừ số một", [2, 3, 4, 5, 6, 7, 8]],
  ])("leaves out what follows any word for leaving out: “%s”", (text, left) => {
    expect(choosePlaces(text, [1, 2, 3, 4, 5, 6, 7, 8])).toEqual({ ok: true, places: left });
  });

  it.each([
    ["the first three", [1, 2, 3]],
    ["first 3", [1, 2, 3]],
    ["ba cái đầu tiên", [1, 2, 3]],
    ["hai mục đầu", [1, 2]],
    ["the last two", [7, 8]],
    ["3 cái cuối cùng", [6, 7, 8]],
    ["the last one", [8]],
    ["cái cuối cùng", [8]],
    ["cái đầu tiên", [1]],
    ["từ 6 trở đi", [6, 7, 8]],
    ["từ số sáu đến hết", [6, 7, 8]],
    ["6 to the end", [6, 7, 8]],
    ["from six on", [6, 7, 8]],
    ["up to three", [1, 2, 3]],
    ["từ đầu đến 3", [1, 2, 3]],
    ["từ 5 trở đi trừ cái cuối cùng", [5, 6, 7]],
    ["the first three except two", [1, 3]],
  ])("counts from an end of what is there: “%s”", (text, left) => {
    expect(choosePlaces(text, [1, 2, 3, 4, 5, 6, 7, 8])).toEqual({ ok: true, places: left });
  });

  it("hears the short way of saying twenty one and thirty five", () => {
    for (const [text, place] of [["số hai mốt", 21], ["hai tư", 24], ["số hai lăm", 25], ["hai nhăm", 25], ["hai hai", 22]] as const) expect(choosePlaces(text, thirty), text).toEqual({ ok: true, places: [place] });
    expect(choosePlaces("hai mốt đến hai tư", thirty)).toEqual({ ok: true, places: [21, 22, 23, 24] });
    expect(choosePlaces("từ hai đến bốn", thirty)).toEqual({ ok: true, places: [2, 3, 4] });
  });

  it("is how many, and not which, when things are counted", () => {
    for (const text of ["hai mục", "5 cái", "3 items", "mười hai cái"]) expect(choosePlaces(text, thirty), text).toEqual({ ok: false, why: "not-numbers" });
    for (const text of ["mục hai", "cái số 5", "item 3"]) expect(choosePlaces(text, thirty).ok, text).toBe(true);
  });

  it("does not count from an end when a place is asked for", () => {
    for (const text of ["số 5 đâu", "số 5 ở đâu", "5 cái đâu", "the first photo", "ba ảnh đầu"]) expect(choosePlaces(text, thirty), text).toEqual({ ok: false, why: "not-numbers" });
  });

  it("refuses a number that is not there instead of taking the part that fits", () => {
    expect(choosePlaces("28 đến 32", thirty)).toEqual({ ok: false, why: "unknown", places: [31, 32] });
    expect(choosePlaces("1 đến 4", [1, 2, 4])).toEqual({ ok: false, why: "unknown", places: [3] });
    expect(choosePlaces("1 đến 4 trừ 9", [1, 2, 3, 4])).toEqual({ ok: false, why: "unknown", places: [9] });
  });

  it("refuses the same number said twice", () => {
    expect(choosePlaces("2, 5 và 2", thirty)).toEqual({ ok: false, why: "repeated", places: [2] });
    expect(choosePlaces("3 đến 6 và 5", thirty)).toEqual({ ok: false, why: "repeated", places: [5] });
  });

  it("says so when it is not about numbers", () => {
    expect(choosePlaces("cái ảnh", thirty)).toEqual({ ok: false, why: "not-numbers" });
    expect(choosePlaces("2 trừ cái ảnh", thirty)).toEqual({ ok: false, why: "not-numbers" });
  });
});
