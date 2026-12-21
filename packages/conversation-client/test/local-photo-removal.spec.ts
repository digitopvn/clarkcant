import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { fillMarkedArea, removalFitsHistory, removeMarkedObject, validRemoval, type PhotoRevision } from "../src/local-photo-removal.ts";
import { photoPixels, type PhotoRegion } from "../src/local-photo.ts";
import type { Pixels } from "../src/local-photo-png.ts";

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

async function adopt(image: Pixels, edit: PhotoRevision, region: PhotoRegion): Promise<PhotoRevision> {
  const id = crypto.randomUUID();
  const { patch, inputSha256, outputSha256 } = await removeMarkedObject({ id, source: image, adjustment: edit, region });
  return { id, brightness: 0, contrast: 0, fill: {
    provider: "local-edge-fill@1", originalSha256: digest(image.data), edit, region, revision: 1, inputSha256, outputSha256, patch,
  } };
}

describe("on-device object removal", () => {
  it("replays layered edits on the same sampled pixels as a full-resolution export", async () => {
    const image = { width: 2048, height: 4, data: new Uint8ClampedArray(2048 * 4 * 4).fill(60) };
    for (const x of [1, 2045]) image.data[(2048 + x) * 4] = 220;
    const first = await adopt(image, { brightness: 10, contrast: 0, id: "source" }, middle);
    const adjusted = { ...first, brightness: 20, region: { ...middle, x: 5 } };
    const second = await adopt(image, adjusted, { ...middle, x: 2045 });
    const preview = photoPixels(image, second, true);
    const full = photoPixels(image, second);
    expect(preview.data.length).toBe(1024 * 2 * 4);
    expect(digest(full.data)).toBe(second.fill!.outputSha256);
    expect(digest(photoPixels(image, adjusted).data)).toBe(second.fill!.inputSha256);
    for (const x of [1, 5, 2045]) {
      expect(preview.data[Math.floor(x / 2) * 4]).toBe(full.data[(2048 + x) * 4]);
      expect(full.data[(2048 + x) * 4]).toBe(x === 5 ? 137 : 86);
    }
  });

  it("limits the marked area and total patch storage including undo, redo and overlapping branches", async () => {
    const image = { width: 1025, height: 1025, data: new Uint8ClampedArray(1025 * 1025 * 4).fill(60) };
    const max = { x: 0, y: 0, width: 1024, height: 1024 };
    expect(validRemoval(image, max)).toBe(true);
    expect(validRemoval(image, { ...max, width: 1025 })).toBe(false);
    const start = { id: "original", brightness: 0, contrast: 0 };
    const first = await adopt(image, start, max);
    const branch = await adopt(image, first, max);
    const other = await adopt(image, start, max);
    // Shared histories have three distinct 4 MiB patches. A fourth fits, a fifth does not.
    const retained = [first, branch, { ...branch, brightness: 2 }, other];
    expect(removalFitsHistory(retained, max)).toBe(true);
    const last = await adopt(image, branch, max);
    expect(removalFitsHistory([last, other], middle)).toBe(false);
  });

  it("caps layer depth even for tiny patches", async () => {
    let edit: PhotoRevision = { id: "original", brightness: 0, contrast: 0 };
    for (let i = 0; i < 8; i++) {
      expect(removalFitsHistory([edit], middle)).toBe(true);
      edit = await adopt(source, edit, middle);
    }
    expect(removalFitsHistory([edit], middle)).toBe(false);
    expect(digest(photoPixels(source, edit).data)).toBe(edit.fill!.outputSha256);
  });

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
