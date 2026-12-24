import { crc32, deflateSync, inflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

import { canOpenPhoto } from "../src/LocalPhotoEditor.tsx";
import { cropPhoto, editedPhotoName, exportPhoto, photoPixels, readLocalPhoto, shownPart, squareOf } from "../src/local-photo.ts";
import { decodePhotoPng, ManagedPngError } from "../src/local-photo-png.ts";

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

  it("takes color out down to the gray that looks as bright, and adds to it, only where it was asked for", () => {
    const one = { width: 2, height: 1, data: new Uint8ClampedArray([200, 100, 50, 128, 90, 90, 90, 255]) };
    expect([...photoPixels(one, { ...neutral, saturation: -100 }).data]).toEqual([118, 118, 118, 128, 90, 90, 90, 255]);
    expect([...photoPixels(one, { ...neutral, saturation: 50 }).data]).toEqual([241, 91, 16, 128, 90, 90, 90, 255]);
    expect([...photoPixels(one, { ...neutral, saturation: -100, region: { x: 1, y: 0, width: 1, height: 1 } }).data]).toEqual([...one.data]);
    expect(photoPixels(one, { ...neutral, saturation: 0 })).toEqual(photoPixels(one, neutral));
  });

  it("draws one part of a version exactly as the whole has it, at the size of that part", () => {
    const wide = { width: 6, height: 4, data: Uint8ClampedArray.from({ length: 96 }, (_, at) => at % 4 === 3 ? 255 : at * 2) };
    const patch = new Uint8ClampedArray(16).fill(200);
    const edit = {
      brightness: 10, contrast: 0, region: { x: 2, y: 1, width: 3, height: 2 },
      fill: { originalSha256: "", revision: 0, edit: { id: "", ...neutral }, region: { x: 3, y: 1, width: 2, height: 2 }, provider: "local-edge-fill@1", inputSha256: "", outputSha256: "", patch } as const,
    };
    const view = { x: 1, y: 0, width: 4, height: 4 };
    const whole = photoPixels(wide, edit);
    const part = photoPixels(wide, edit, false, view);
    expect(part).toMatchObject({ width: 4, height: 4 });
    for (let row = 0; row < 4; row++) {
      expect([...part.data.slice(row * 16, row * 16 + 16)]).toEqual([...whole.data.slice((row * 6 + 1) * 4, (row * 6 + 5) * 4)]);
    }
    expect(cropPhoto(wide, edit, view)).toEqual(part);
    expect(() => photoPixels(wide, edit, false, { x: 3, y: 0, width: 4, height: 4 })).toThrow(RangeError);
  });

  it("cuts the largest square around the middle, or around what was marked without leaving the picture", () => {
    const whole = { x: 0, y: 0, width: 300, height: 200 };
    expect(squareOf(whole)).toEqual({ x: 50, y: 0, width: 200, height: 200 });
    expect(squareOf(whole, { x: 260, y: 10, width: 30, height: 30 })).toEqual({ x: 100, y: 0, width: 200, height: 200 });
    expect(squareOf(whole, { x: 0, y: 10, width: 20, height: 30 })).toEqual({ x: 0, y: 0, width: 200, height: 200 });
    expect(squareOf({ x: 10, y: 20, width: 40, height: 90 }, { x: 10, y: 40, width: 40, height: 10 })).toEqual({ x: 10, y: 25, width: 40, height: 40 });
    expect(shownPart({ x: 0, y: 0, width: 100, height: 100 }, { x: 50, y: 20, width: 200, height: 200 })).toEqual({ x: 50, y: 20, width: 50, height: 80 });
    expect(shownPart({ x: 0, y: 0, width: 50, height: 50 }, { x: 50, y: 0, width: 200, height: 200 })).toBeUndefined();
  });

  it("rejects fractional, empty and out-of-bounds edits without widening them", () => {
    for (const value of [-101, 101, NaN, Infinity, 2.2]) {
      expect(() => photoPixels(source, { ...neutral, brightness: value })).toThrow(RangeError);
      expect(() => photoPixels(source, { ...neutral, contrast: value })).toThrow(RangeError);
      expect(() => photoPixels(source, { ...neutral, saturation: value })).toThrow(RangeError);
    }
    for (const invalid of [
      { x: -1 }, { y: -1 }, { x: 0.5 }, { y: NaN }, { width: 0 }, { height: -1 },
      { width: 3 }, { y: 1, height: 2 }, { width: Infinity }, { height: 1.2 },
    ]) {
      const region = { x: 0, y: 0, width: 1, height: 1, ...invalid };
      expect(() => photoPixels(source, { ...neutral, region })).toThrow(RangeError);
    }
  });

  it("cuts one area out at full size, with the change that was made in it, and leaves the original alone", () => {
    const before = source.data.slice();
    const region = { x: 1, y: 0, width: 1, height: 2 };
    expect(cropPhoto(source, neutral, region)).toEqual({ width: 1, height: 2, data: new Uint8ClampedArray([192, 220, 255, 127, 64, 128, 192, 128]) });
    const lit = cropPhoto(source, { brightness: 20, contrast: 0, region }, region);
    expect([...lit.data]).toEqual([243, 255, 255, 127, 115, 179, 243, 128]);
    expect(source.data).toEqual(before);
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

describe("validating a still PNG before decoding", () => {
  it("rejects mismatched types, oversized files and excessive dimensions", async () => {
    await expect(read(new Blob([png], { type: "image/jpeg" }))).rejects.toThrow("type or size");
    await expect(read(still(new Uint8Array(25 * 1024 * 1024 + 1)))).rejects.toThrow("type or size");
    const sized = (width: number, height: number) => {
      const bytes = Buffer.from(png);
      bytes.writeUInt32BE(width, 16);
      bytes.writeUInt32BE(height, 20);
      bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29);
      return read(still(bytes));
    };
    for (const [width, height] of [[0, 1], [1, 0], [8192, 8193]] as const) await expect(sized(width, height)).rejects.not.toBeInstanceOf(ManagedPngError);
    // Larger than an edit holds, and not more than a browser can make smaller, as it does with a JPEG.
    for (const [width, height] of [[8193, 1], [1, 8193], [4096, 4097]] as const) await expect(sized(width, height)).rejects.toBeInstanceOf(ManagedPngError);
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

  it("refuses missing palettes and nonstandard depths, compression or interlacing, and leaves the other standard ones to the browser", async () => {
    const changed = (offset: number, value: number) => {
      const bytes = Buffer.from(png);
      bytes[offset] = value;
      bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29);
      return read(still(bytes));
    };
    for (const [offset, value] of [[24, 3], [25, 3], [26, 1], [27, 1], [28, 2]] as const) {
      await expect(changed(offset, value)).rejects.not.toBeInstanceOf(ManagedPngError);
    }
    for (const [offset, value] of [[24, 4], [24, 16], [28, 1]] as const) await expect(changed(offset, value)).rejects.toBeInstanceOf(ManagedPngError);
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

  it("leaves a complete picture with a color profile or a camera's notes to the browser, and nothing else", async () => {
    const noted = (kind: string) => Buffer.concat([png.subarray(0, 33), chunk(kind, Buffer.from("4d4d002a00000008000000000000", "hex")), png.subarray(33)]);
    for (const kind of ["eXIf", "iCCP"]) await expect(read(still(noted(kind)))).rejects.toBeInstanceOf(ManagedPngError);
    const control = chunk("acTL", Buffer.from("0000000200000000", "hex"));
    const moving = Buffer.concat([noted("eXIf").subarray(0, -12), control, png.subarray(-12)]);
    for (const broken of [noted("eXIf").subarray(0, -12), moving]) await expect(read(still(broken))).rejects.not.toBeInstanceOf(ManagedPngError);
  });

  it("stops an in-flight read before handing pixels to the browser", async () => {
    const controller = new AbortController();
    const pending = readLocalPhoto(still(png), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

// Construct and inspect real scanlines with Node's independent zlib implementation.
// A canvas readback on either side could erase the very RGB bytes under test.
function chunk(kind: string, data: Uint8Array) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(kind, 4);
  bytes.set(data, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function makePng(width: number, height: number, color: number, rows: number[] | Uint8Array, extra: Buffer[] = []) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, color], 8);
  const compressed = deflateSync(Buffer.from(rows));
  return new Uint8Array(Buffer.concat([
    png.subarray(0, 8), chunk("IHDR", header), ...extra, chunk("IDAT", compressed.subarray(0, 2)),
    chunk("IDAT", compressed.subarray(2)), png.subarray(-12),
  ])).buffer;
}

describe("a camera's photo as a file of its own", () => {
  /** No pixel is like the one before it, as in a photo's grain, so a PNG hardly makes it smaller. */
  const grain = (width: number, height: number, alpha: number) => {
    const data = new Uint8ClampedArray(width * height * 4);
    let seed = 7;
    for (let at = 0; at < data.length; at += 1) {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      data[at] = at % 4 === 3 ? alpha : seed >>> 24;
    }
    return { width, height, data };
  };
  afterEach(() => void vi.unstubAllGlobals());

  it("is a JPEG where a PNG would be larger than a file may be, and never where parts of it can be seen through", async () => {
    const context = { putImageData: vi.fn() };
    vi.stubGlobal("ImageData", vi.fn());
    vi.stubGlobal("OffscreenCanvas", class {
      getContext = () => context;
      convertToBlob = async ({ type }: { type: string }) => new Blob(["photo"], { type });
    });
    expect((await exportPhoto(grain(600, 400, 255))).type).toBe("image/png");
    expect(context.putImageData).not.toHaveBeenCalled();
    expect((await exportPhoto(grain(3600, 2700, 255))).type).toBe("image/jpeg");
    expect(context.putImageData).toHaveBeenCalledOnce();
    await expect(exportPhoto(grain(3600, 2700, 254))).rejects.toThrow("export limit");
  }, 60_000);
});

const decode = (buffer: ArrayBuffer) => decodePhotoPng(buffer, new AbortController().signal);

describe("straight-alpha PNG editing", () => {
  it("preserves hidden RGB and nearly transparent colors in the actual exported scanline", async () => {
    const original = [64, 128, 192, 1, 72, 123, 222, 0, 13, 203, 222, 123, 40, 30, 245, 255];
    const image = await decode(makePng(4, 1, 6, [0, ...original], [
      chunk("sRGB", Uint8Array.of(0)), chunk("gAMA", Uint8Array.of(0, 0, 177, 143)),
    ]));
    expect([...image.data]).toEqual(original);
    const adjusted = photoPixels(image, { brightness: 20, contrast: 0, region: { x: 2, y: 0, width: 2, height: 1 } });
    const copy = await exportPhoto(adjusted);
    expect(copy.type).toBe("image/png");
    const bytes = Buffer.from(await copy.arrayBuffer());
    expect(bytes.subarray(0, 8)).toEqual(png.subarray(0, 8));
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20), bytes[24], bytes[25]]).toEqual([4, 1, 8, 6]);
    const parts: Buffer[] = [];
    for (let start = 8; start < bytes.length;) {
      const end = start + 8 + bytes.readUInt32BE(start);
      expect(crc32(bytes.subarray(start + 4, end))).toBe(bytes.readUInt32BE(end));
      if (bytes.toString("ascii", start + 4, start + 8) === "IDAT") parts.push(bytes.subarray(start + 8, end));
      start = end + 4;
    }
    expect([...inflateSync(Buffer.concat(parts))]).toEqual([
      0, 64, 128, 192, 1, 72, 123, 222, 0, 64, 254, 255, 123, 91, 81, 255, 255,
    ]);
    expect([...image.data]).toEqual(original);
    expect(await decode(await copy.arrayBuffer())).toEqual(adjusted);
  });

  it("reverses all five filters, including modulo wrap and the Paeth corner predictor", async () => {
    const image = await decode(makePng(3, 5, 0, [
      0, 20, 100, 50, 1, 30, 196, 90, 2, 10, 50, 200, 3, 110, 40, 216, 4, 5, 50, 110,
    ]));
    const gray = [20, 100, 50, 30, 226, 60, 40, 20, 4, 130, 115, 19, 135, 165, 225];
    expect([...image.data]).toEqual(gray.flatMap((v) => [v, v, v, 255]));
  });

  it("expands grayscale, RGB and indexed transparency without discarding color", async () => {
    const grayAlpha = await decode(makePng(1, 1, 4, [0, 99, 1]));
    expect([...grayAlpha.data]).toEqual([99, 99, 99, 1]);
    const gray = await decode(makePng(1, 1, 0, [0, 99], [chunk("tRNS", Uint8Array.of(0, 99))]));
    expect([...gray.data]).toEqual([99, 99, 99, 0]);
    const rgb = await decode(makePng(2, 1, 2, [1, 64, 80, 96, 1, 2, 3], [
      chunk("tRNS", Uint8Array.of(0, 64, 0, 80, 0, 96)),
    ]));
    expect([...rgb.data]).toEqual([64, 80, 96, 0, 65, 82, 99, 255]);
    const palette = [chunk("PLTE", Uint8Array.of(8, 10, 12, 14, 16, 18)), chunk("tRNS", Uint8Array.of(0))];
    const indexed = await decode(makePng(2, 1, 3, [0, 0, 1], palette));
    expect([...indexed.data]).toEqual([8, 10, 12, 0, 14, 16, 18, 255]);
    await expect(decode(makePng(1, 1, 3, [0, 2], palette))).rejects.toThrow("still PNG");
  });

  it("refuses unsupported profiles, orientation and alpha encodings", async () => {
    for (const kind of ["iCCP", "eXIf", "cICP", "gAMA", "cHRM", "tRNS"]) {
      await expect(decode(makePng(1, 1, 6, [0, 1, 2, 3, 4], [
        chunk(kind, Uint8Array.of(0, 1, 0, 0)),
      ]))).rejects.toThrow("still PNG");
    }
  });

  it("bounds inflation to the declared rows and refuses truncated data or unknown filters", async () => {
    for (const rows of [new Uint8Array(1024 * 1024), [0, 1, 2, 3], [5, 1, 2, 3, 4]]) {
      await expect(decode(makePng(1, 1, 6, rows))).rejects.toThrow("still PNG");
    }
    const controller = new AbortController();
    const pending = decodePhotoPng(makePng(1, 1, 6, [0, 1, 2, 3, 4]), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

it("opens a photo or a screenshot that is stored or still waiting here, and no file whose bytes are not", () => {
  const localImage = still(png);
  const chip = { id: "chip_1", filename: "a.png", mime: "image/png", sizeBytes: 1, localImage };
  expect(canOpenPhoto({ ...chip, state: "local" })).toBe(true);
  expect(canOpenPhoto({ ...chip, state: "ready", attachmentId: "att_1", mime: "image/jpeg" })).toBe(true);
  for (const other of [
    { ...chip, state: "checking" as const }, { ...chip, state: "local" as const, mime: "image/gif" }, { ...chip, state: "local" as const, localImage: undefined },
  ]) expect(canOpenPhoto(other)).toBe(false);
});

it("suggests a distinct, bounded PNG copy without a path or control characters", () => {
  expect(editedPhotoName("Ảnh nhà.PNG")).toBe("Ảnh nhà-edited.png");
  expect(editedPhotoName("..\\private/a:*?\u202e.png")).toBe("a-edited.png");
  expect(editedPhotoName("")).toBe("photo-edited.png");
  expect(editedPhotoName("x-edited.png")).toBe("x-edited-edited.png");
  expect(editedPhotoName("Màn hình.jpg", "crop")).toBe("Màn hình-crop.png");
  expect(editedPhotoName("Màn hình.jpg", "crop", "image/jpeg")).toBe("Màn hình-crop.jpg");
  const long = "a".repeat(60) + "-edited.png";
  expect(editedPhotoName(long)).not.toBe(long);
  expect(Buffer.byteLength(editedPhotoName("𠮷".repeat(100) + ".png"))).toBeLessThanOrEqual(255);
});
