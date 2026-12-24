import { describe, expect, it } from "vitest";

import { detectImageFormat } from "../src/blobs.ts";
import { shownSizes } from "../src/image-edits/shown-size.ts";
import { rgbaPng } from "../src/test-support/fake-image-service.ts";
import { jpegHead, webpHead } from "../src/test-support/photo-heads.ts";

const size = (width: number, height: number) => ({ width, height });

describe("the size a picture is shown at", () => {
  it("is the file's own when it says nothing else", () => {
    expect(shownSizes(jpegHead(40, 30))).toEqual([size(40, 30)]);
    expect(shownSizes(rgbaPng(4, 3, new Uint8Array(48)))).toEqual([size(4, 3)]);
    for (const upright of [0, 1, 2, 3, 4, 9]) expect(shownSizes(jpegHead(40, 30, upright)), String(upright)).toEqual([size(40, 30)]);
  });

  it.each([5, 6, 7, 8])("may be turned on its side when a camera noted %i, in either byte order", (orientation) => {
    for (const little of [true, false]) expect(shownSizes(jpegHead(40, 30, orientation, little))).toEqual([size(40, 30), size(30, 40)]);
    expect(shownSizes(webpHead("extended", 40, 30, orientation))).toEqual([size(40, 30), size(30, 40)]);
  });

  it("is made smaller to fit exactly as the editor does", () => {
    expect(shownSizes(jpegHead(8064, 6048))).toEqual([size(4729, 3547)]);
    expect(shownSizes(jpegHead(10_000, 100))).toEqual([size(8192, 81)]);
    expect(shownSizes(jpegHead(8064, 6048, 6))).toEqual([size(4729, 3547), size(3547, 4729)]);
  });

  it("reads every way a WebP can start", () => {
    for (const kind of ["lossy", "lossless", "extended"] as const) {
      expect(detectImageFormat(webpHead(kind, 1200, 801)), kind).toEqual({ mimeType: "image/webp", ...size(1200, 801) });
      expect(shownSizes(webpHead(kind, 1200, 801)), kind).toEqual([size(1200, 801)]);
    }
    expect(shownSizes(webpHead("lossless", 16_384, 16_384))).toEqual([size(4096, 4096)]);
  });

  it("is unknown for a file that ends early or is no picture, and never reads past its end", () => {
    const whole = jpegHead(40, 30, 6);
    for (let length = 0; length < whole.length; length++) expect(() => shownSizes(whole.subarray(0, length))).not.toThrow();
    const web = webpHead("extended", 40, 30, 6);
    for (let length = 0; length < web.length; length++) expect(() => shownSizes(web.subarray(0, length))).not.toThrow();
    expect(shownSizes(Buffer.from("no picture at all"))).toEqual([]);
  });
});
