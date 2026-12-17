import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";

import { editedPhotoName, photoPixels, readLocalPhoto } from "../src/local-photo.ts";

const neutral = { brightness: 0, contrast: 0 };

describe("adjusting original RGBA pixels", () => {
  const source = {
    width: 2, height: 2,
    data: new Uint8ClampedArray([
      0, 64, 128, 255, 192, 220, 255, 127,
      40, 80, 90, 0, 64, 128, 192, 128,
    ]),
  };

  it("applies contrast around mid-grey before brightness, clamps channels and preserves alpha", () => {
    const original = source.data.slice();
    const edit = { brightness: 20, contrast: 100 };
    const adjusted = photoPixels(source, edit);
    expect([...adjusted.data]).toEqual([
      0, 52, 180, 255, 255, 255, 255, 127,
      40, 80, 90, 0, 52, 180, 255, 128,
    ]);
    expect(photoPixels(source, edit)).toEqual(adjusted);
    expect(source.data).toEqual(original);
    expect(photoPixels(source, neutral).data).not.toBe(source.data);
    expect(photoPixels(source, neutral)).toEqual(source);
    expect([...photoPixels(source, { brightness: -20, contrast: -100 }).data.slice(0, 4)]).toEqual([77, 77, 77, 255]);
  });

  it("edits only the selected rectangle including its last row and column", () => {
    const region = { x: 1, y: 0, width: 1, height: 2 };
    const adjusted = photoPixels(source, { ...neutral, brightness: -100, region });
    expect([...adjusted.data]).toEqual([
      0, 64, 128, 255, 0, 0, 0, 127,
      40, 80, 90, 0, 0, 0, 0, 128,
    ]);
  });

  it("rejects fractional, empty and out-of-bounds edits without widening them", () => {
    for (const value of [-101, 101, NaN, Infinity, 2.2]) {
      expect(() => photoPixels(source, { ...neutral, brightness: value })).toThrow(RangeError);
      expect(() => photoPixels(source, { ...neutral, contrast: value })).toThrow(RangeError);
    }
    for (const invalid of [
      { x: -1 }, { y: -1 }, { x: 0.5 }, { y: NaN }, { width: 0 }, { height: -1 },
      { width: 3 }, { y: 1, height: 2 }, { width: Infinity }, { height: 1.2 },
    ]) {
      const region = { x: 0, y: 0, width: 1, height: 1, ...invalid };
      expect(() => photoPixels(source, { ...neutral, region })).toThrow(RangeError);
    }
  });

  it("uses original coordinates for the bounded preview and keeps every pixel on export", () => {
    const wide = { width: 2048, height: 2, data: new Uint8ClampedArray(2048 * 2 * 4).fill(40) };
    const edit = { brightness: 20, contrast: 0, region: { x: 1023, y: 1, width: 4, height: 1 } };
    const preview = photoPixels(wide, edit, true);
    const full = photoPixels(wide, edit);
    expect(preview).toMatchObject({ width: 1024, height: 1 });
    expect(full).toMatchObject({ width: 2048, height: 2 });
    expect([...preview.data.slice(510 * 4, 514 * 4)]).toEqual([
      40, 40, 40, 40, 91, 91, 91, 40, 91, 91, 91, 40, 40, 40, 40, 40,
    ]);
    for (let x = 0; x < preview.width; x++) {
      const offset = (wide.width + x * 2 + 1) * 4;
      expect(preview.data[x * 4]).toBe(full.data[offset]);
    }
    expect(photoPixels(source, neutral, true)).toEqual(source);
  });
});

// A complete one-pixel PNG. Recompute checksums when changing structural fields so those checks stand alone.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const still = (bytes: Uint8Array) => new Blob([new Uint8Array(bytes)], { type: "image/png" });
const read = (blob: Blob) => readLocalPhoto(blob, new AbortController().signal);

describe("validating a still PNG before browser decoding", () => {
  it("rejects mismatched types, oversized files and excessive dimensions", async () => {
    await expect(read(new Blob([png], { type: "image/jpeg" }))).rejects.toThrow("type or size");
    await expect(read(still(new Uint8Array(8 * 1024 * 1024 + 1)))).rejects.toThrow("type or size");
    for (const [width, height] of [[8193, 1], [1, 8193], [4096, 4097], [0, 1]] as const) {
      const bytes = Buffer.from(png);
      bytes.writeUInt32BE(width, 16);
      bytes.writeUInt32BE(height, 20);
      bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29);
      await expect(read(still(bytes))).rejects.toThrow("still PNG");
    }
  });

  it("rejects broken checksums, truncated chunks, missing pixels and data after IEND", async () => {
    const corrupt = Buffer.from(png);
    corrupt[41] = 0;
    for (const bytes of [
      png.subarray(1), corrupt, png.subarray(0, -1), png.subarray(0, -12),
      Buffer.concat([png.subarray(0, 33), png.subarray(-12)]), Buffer.concat([png, png]),
    ]) {
      await expect(read(still(bytes))).rejects.toThrow("still PNG");
    }
  });

  it("refuses invalid color depth, missing palettes and nonstandard compression or interlacing", async () => {
    for (const [offset, value] of [[24, 4], [25, 3], [26, 1], [27, 1], [28, 2]] as const) {
      const bytes = Buffer.from(png);
      bytes[offset] = value;
      bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29);
      await expect(read(still(bytes))).rejects.toThrow("still PNG");
    }
  });

  it("refuses animation chunks even with a valid checksum", async () => {
    const control = Buffer.alloc(20);
    control.writeUInt32BE(8);
    control.write("acTL", 4);
    control.writeUInt32BE(2, 8);
    control.writeUInt32BE(crc32(control.subarray(4, 16)), 16);
    const animated = Buffer.concat([png.subarray(0, 33), control, png.subarray(33)]);
    await expect(read(still(animated))).rejects.toThrow("still PNG");
  });

  it("stops an in-flight read before handing pixels to the browser", async () => {
    const controller = new AbortController();
    const pending = readLocalPhoto(still(png), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

it("suggests a distinct, bounded PNG copy without a path or control characters", () => {
  expect(editedPhotoName("Ảnh nhà.PNG")).toBe("Ảnh nhà-edited.png");
  expect(editedPhotoName("..\\private/a:*?\u202e.png")).toBe("a-edited.png");
  expect(editedPhotoName("")).toBe("photo-edited.png");
  expect(editedPhotoName("x-edited.png")).toBe("x-edited-edited.png");
  const long = "a".repeat(60) + "-edited.png";
  expect(editedPhotoName(long)).not.toBe(long);
  expect(Buffer.byteLength(editedPhotoName("𠮷".repeat(100) + ".png"))).toBeLessThanOrEqual(255);
});
