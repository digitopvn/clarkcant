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
