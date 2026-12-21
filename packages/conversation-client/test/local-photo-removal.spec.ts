import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { fillMarkedArea, removeMarkedObject, validRemoval } from "../src/local-photo-removal.ts";
import { photoPixels } from "../src/local-photo.ts";

const source = {
  width: 3, height: 3,
  data: new Uint8ClampedArray([
    10, 10, 10, 255, 20, 10, 10, 255, 30, 10, 10, 255,
    10, 20, 10, 255, 255, 0, 0, 255, 30, 20, 10, 255,
    10, 30, 10, 255, 20, 30, 10, 255, 30, 30, 10, 255,
  ]),
};
const middle = { x: 1, y: 1, width: 1, height: 1 };
const digest = (data: Uint8ClampedArray) => createHash("sha256").update(data).digest("hex");

describe("on-device object removal", () => {
  it("binds digests to the adjusted pixels and returns only the selected patch", async () => {
    const before = source.data.slice();
    const adjustment = { brightness: 20, contrast: 0 };
    const output = await removeMarkedObject({ id: "revision", source, adjustment, region: middle });
    const expected = photoPixels(source, adjustment);
    expect(output.id).toBe("revision");
    expect(output.inputSha256).toBe(digest(expected.data));
    expect([...output.patch]).toEqual([71, 71, 61, 255]);
    expected.data.set([71, 71, 61, 255], 16);
    expect(output.outputSha256).toBe(digest(expected.data));
    expect(source.data).toEqual(before);
  });

  it("uses only intact edges, including single rows and columns at the boundary", () => {
    expect([...fillMarkedArea(source, { ...middle, x: 0, y: 0 })]).toEqual([15, 15, 10, 255]);
    expect([...fillMarkedArea(source, { x: 0, y: 1, width: 3, height: 1 })]).toEqual([
      10, 20, 10, 255, 20, 20, 10, 255, 30, 20, 10, 255,
    ]);
    expect([...fillMarkedArea(source, { x: 1, y: 0, width: 1, height: 3 })]).toEqual([
      20, 10, 10, 255, 20, 20, 10, 255, 20, 30, 10, 255,
    ]);
  });

  it("ignores hidden colors outside a transparent boundary", () => {
    const data = source.data.slice();
    for (const offset of [4, 12, 20]) data.set([255, 0, 255, 0], offset);
    expect([...fillMarkedArea({ ...source, data }, middle)]).toEqual([20, 30, 10, 64]);
    data[31] = 0;
    expect([...fillMarkedArea({ ...source, data }, middle)]).toEqual([0, 0, 0, 0]);
  });

  it("refuses missing background, malformed source data and selections outside the photo", () => {
    expect(validRemoval({ ...source, data: source.data.slice(1) }, middle)).toBe(false);
    for (const invalid of [
      { x: 0, y: 0, width: 3, height: 3 }, { x: -1 }, { x: 1.5 }, { y: NaN },
      { x: 3 }, { width: 0 }, { width: 3 }, { height: Infinity }, { height: -1 },
    ]) {
      const region = { ...middle, ...invalid };
      expect(validRemoval(source, region)).toBe(false);
      expect(() => fillMarkedArea(source, region)).toThrow(RangeError);
    }
  });
});
