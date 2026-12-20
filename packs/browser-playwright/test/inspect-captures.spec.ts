import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { crc32 } from "node:zlib";

import { digestSchema, nowInstant, observationSchema } from "@clarkcant/contracts";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, vi } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { capturePng, MAX_CAPTURE_BYTES, readLayout, type BrowserCaptureArtifact } from "../src/capture.ts";
import { inspectCaptures, inspectReviewPng, type BrowserCaptureMask } from "../src/inspect-captures.ts";
import { captureFontScript, captureFontStyle } from "./capture-fixture-font.ts";

const { it, settled } = trackedTests(60_000);
let browser: Browser;
let decoder: Page;
let frame: BrowserCaptureArtifact;
let blank: BrowserCaptureArtifact;
let tiny: BrowserCaptureArtifact;

beforeAll(async () => {
  browser = await chromium.launch();
  decoder = await browser.newPage({ offline: true });
  const page = await browser.newPage({ offline: true, viewport: { width: 600, height: 240 } });
  await page.setContent(`<!doctype html>${captureFontScript}<style>
    body { margin: 0; color: white; background: black }
    main { height: 200px; background: linear-gradient(35deg, navy, darkred); ${captureFontStyle} }
    footer { height: 40px; width: 300px; background: white }
  </style><main>Text with thin edges · 123456789</main><footer></footer>`);
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (![...document.fonts].some((font) => font.family === "Fixture" && font.status === "loaded")) {
      throw new Error("The screenshot fixture font did not load");
    }
  });
  frame = await capture(page, { kind: "viewport" });
  blank = await capture(page, { kind: "rectangle", space: "viewport-css", x: 0, y: 200, width: 300, height: 40 });
  tiny = await capture(page, { kind: "rectangle", space: "viewport-css", x: 299, y: 200, width: 2, height: 1 });
  await page.close();
}, 60_000);

async function capture(page: Page, args: Record<string, unknown>) {
  const session = await page.context().newCDPSession(page);
  const layout = await readLayout(session);
  const observation = observationSchema.parse({
    observationId: "obs_pixels", targetId: "tgt_pixels", leaseEpoch: 1, capturedAt: nowInstant(),
    viewport: layout.layout.viewport, elementRefs: [], containsSensitiveInput: false,
  });
  const result = await capturePng({
    page, session, args, observed: { ...layout, observation, version: "1" },
    origin: page.url(), stillCurrent: () => !page.isClosed(),
  });
  if (!result.ok) throw new Error(result.message);
  return result.artifact;
}

afterAll(async () => {
  await settled();
  await browser?.close();
}, 60_000);

function withBytes(bytes: Uint8Array): BrowserCaptureArtifact {
  const digest = digestSchema.parse(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
  return { ...frame, bytes, digest };
}

// Independently decode the delivered bytes and encode the pixels as canvas PNG for comparison.
function canvasPng(bytes: Uint8Array, black: [number, number, number, number][] = []) {
  return decoder.evaluate(async ({ data, black }) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    for (const rect of black) context.fillRect(...rect);
    return canvas.toDataURL("image/png").split(",")[1]!;
  }, { data: Buffer.from(bytes).toString("base64"), black });
}

it("rejects uniform frames and identical pixels across PNG encodings, preserving order and exact text edges", async () => {
  const expected = await canvasPng(frame.bytes);
  const encoded = withBytes(Buffer.from(expected, "base64"));
  expect(encoded.digest).not.toBe(frame.digest);
  const [first, empty, duplicate, small, repeated] = await inspectCaptures([frame, blank, encoded, tiny, frame]);
  expect(empty).toEqual({ ok: false, sourceDigest: blank.digest, reason: "blank" });
  expect(duplicate).toEqual({ ok: false, sourceDigest: encoded.digest, reason: "duplicate" });
  expect(repeated).toEqual({ ok: false, sourceDigest: frame.digest, reason: "duplicate" });
  if (!first?.ok || !small?.ok) throw new Error("expected two distinct useful images");
  expect(first).toMatchObject({ contentType: "image/webp", sourceDigest: frame.digest, width: 600, height: 240 });
  expect(first.bytes.byteLength).toBeLessThan(frame.bytes.byteLength);
  expect(first.digest).toBe(withBytes(first.bytes).digest);
  expect(await canvasPng(first.bytes)).toBe(expected);
  expect(small).toMatchObject({ contentType: "image/png", sourceDigest: tiny.digest, digest: tiny.digest });
  expect(small.bytes).toEqual(tiny.bytes);
  expect(small.bytes).not.toBe(tiny.bytes);
});

it("does not start a decoder after Stop", async () => {
  const launch = vi.spyOn(chromium, "launch");
  try {
    const results = await inspectCaptures([frame], AbortSignal.abort());
    expect(launch).not.toHaveBeenCalled();
    expect(results).toEqual([{ ok: false, sourceDigest: frame.digest, reason: "unavailable" }]);
  } finally {
    launch.mockRestore();
  }
});

for (const phase of ["launch", "decoding", "close"]) {
  it(`closes the real decoder and discards the entire batch on Stop during ${phase}`, async () => {
    // Observe the real launch promise so the test can check the browser has disconnected before the call settles.
    const launch = vi.spyOn(chromium, "launch");
    const controller = new AbortController();
    const images = [frame, tiny];
    let started: Browser | undefined;
    try {
      const pending = inspectCaptures(images, controller.signal);
      if (phase === "launch") controller.abort();
      const opening = launch.mock.results[0];
      if (opening?.type !== "return") throw new Error("The decoder did not start.");
      started = await opening.value;
      if (phase === "decoding") {
        started.once("context", (context) => context.once("page", (page) =>
          page.once("domcontentloaded", () => controller.abort())));
      }
      if (phase === "close") started.once("disconnected", () => controller.abort());
      const results = await pending;
      expect(controller.signal.aborted).toBe(true);
      expect(started.isConnected()).toBe(false);
      expect(getEventListeners(controller.signal, "abort")).toEqual([]);
      expect(results.some((result) => result.ok || "bytes" in result)).toBe(false);
      expect(results).toEqual(images.map(({ digest }) => ({ ok: false, sourceDigest: digest, reason: "unavailable" })));
    } finally {
      launch.mockRestore();
      await started?.close();
    }
  });
}

it("refuses mismatched, corrupt and oversized captures without exposing their data or losing later frames", async () => {
  const badCrc = Buffer.from(frame.bytes);
  badCrc.writeUInt32BE(0, badCrc.length - 4);
  // A valid chunk checksum alone does not prove the compressed stream is decodable.
  const corrupt = Buffer.from(frame.bytes);
  const idat = corrupt.indexOf("IDAT");
  const end = idat + 4 + corrupt.readUInt32BE(idat - 4);
  corrupt.fill(0, idat + 4, end);
  corrupt.writeUInt32BE(crc32(corrupt.subarray(idat, end)), end);
  const invalid = [
    { ...frame, digest: blank.digest },
    { ...frame, width: frame.width - 1 },
    { ...frame, height: 8193 },
    { ...frame, bytes: new Uint8Array(MAX_CAPTURE_BYTES + 1) },
    withBytes(frame.bytes.subarray(0, -12)),
    withBytes(badCrc),
    withBytes(corrupt),
    withBytes(await decoder.screenshot({ type: "jpeg" })),
  ];
  const results = await inspectCaptures([...invalid, frame]);
  expect(results.slice(0, -1)).toEqual(invalid.map(({ digest }) => ({ ok: false, sourceDigest: digest, reason: "invalid" })));
  expect(results.at(-1)).toMatchObject({ ok: true, sourceDigest: frame.digest });
  expect(await inspectCaptures([])).toEqual([]);
});

it("returns only the masked pixels in a fresh PNG for a small crop at fractional device scale", async () => {
  const page = await browser.newPage({ offline: true, deviceScaleFactor: 1.25, viewport: { width: 100, height: 60 } });
  await page.setContent("<!doctype html><style>html { background: linear-gradient(35deg, navy, darkred) }</style>");
  const crop = await capture(page, { kind: "rectangle", space: "viewport-css", x: 27, y: 11, width: 8, height: 8 });
  await page.close();
  expect(crop.provenance.viewport.scale).toBe(1.25);
  const mask: BrowserCaptureMask = {
    sourceDigest: crop.digest, space: "image-px",
    rectangles: [
      { x: 0.25, y: 0.75, width: 1.25, height: 0.5 },
      { x: 6.75, y: 2.5, width: 1.25, height: 5.5 },
    ],
  };
  const expected = await canvasPng(crop.bytes, [[0, 0, 2, 2], [6, 2, 2, 6]]);
  const [result] = await inspectCaptures([{ ...crop, mask }]);
  if (!result?.ok) throw new Error("expected a masked crop");
  expect(result).toMatchObject({ contentType: "image/png", sourceDigest: crop.digest, width: 8, height: 8 });
  expect(result.bytes.byteLength).toBeGreaterThan(crop.bytes.byteLength);
  expect(result.digest).toBe(withBytes(result.bytes).digest);
  expect(await canvasPng(result.bytes)).toBe(expected);
  expect(withBytes(crop.bytes).digest).toBe(crop.digest);
});

it("returns the reviewed mask as a PNG for a PNG-only attachment even if WebP would be smaller", async () => {
  const mask: BrowserCaptureMask = {
    sourceDigest: frame.digest, space: "image-px", rectangles: [{ x: 0, y: 0, width: 300, height: 24 }],
  };
  const original = browser.contexts();
  const image = await inspectReviewPng(browser, { ...frame, mask }, AbortSignal.timeout(10_000));
  expect(browser.contexts()).toEqual(original);
  if (!image?.ok) throw new Error("expected a masked image");
  expect(image.contentType).toBe("image/png");
  expect(image.digest).not.toBe(frame.digest);
  expect(image.digest).toBe(withBytes(image.bytes).digest);
  expect(await canvasPng(image.bytes)).toBe(await canvasPng(frame.bytes, [[0, 0, 300, 24]]));
});

it("binds a review crop to its exact source and rejects stale, malformed or uniform selections", async () => {
  const signal = AbortSignal.timeout(15_000);
  const rectangle = { x: 18, y: 23, width: 374, height: 153 };
  const crop = { sourceDigest: frame.digest, space: "image-px" as const, rectangle };
  const image = await inspectReviewPng(browser, frame, signal, crop);
  if (!image?.ok) throw new Error("Expected a verified crop.");
  expect(image).toMatchObject({ sourceDigest: frame.digest, width: 374, height: 153, contentType: "image/png" });
  expect(image.digest).toBe(withBytes(image.bytes).digest);
  expect(image.digest).not.toBe(frame.digest);
  const invalid = [
    { ...crop, sourceDigest: blank.digest },
    ...[{ x: -1 }, { x: 1.5 }, { width: 0 }, { height: NaN }, { y: Infinity }, { width: 583 }, { height: 218 },
      { x: 0, y: 0, width: frame.width, height: frame.height }].map((change) =>
      ({ ...crop, rectangle: { ...rectangle, ...change } })),
  ];
  for (const attempt of invalid) {
    expect(await inspectReviewPng(browser, frame, signal, attempt)).toEqual({
      ok: false, sourceDigest: frame.digest, reason: "invalid",
    });
  }
  expect(await inspectReviewPng(browser, frame, signal, {
    ...crop, rectangle: { x: 0, y: 200, width: 300, height: 40 },
  })).toEqual({ ok: false, sourceDigest: frame.digest, reason: "blank" });
});

it("compares and optimizes the masked image and refuses uniform input or output", async () => {
  const rectangles = [{ x: 0, y: 0, width: 300, height: 24 }];
  const masked = (image: BrowserCaptureArtifact, boxes = rectangles) => ({
    ...image, mask: { sourceDigest: image.digest, space: "image-px", rectangles: boxes } satisfies BrowserCaptureMask,
  });
  const expected = await canvasPng(frame.bytes, [[0, 0, 300, 24]]);
  const changed = withBytes(Buffer.from(await canvasPng(frame.bytes, [[0, 0, 80, 10]]), "base64"));
  const pending = inspectCaptures([
    frame, masked(frame), masked(changed), masked(blank), masked(frame, [{ x: 0, y: 0, width: 600, height: 240 }]),
  ]);
  // Editing the shot list while the first image decodes must not change the requested masks.
  rectangles.length = 0;
  const [original, result, duplicate, empty, covered] = await pending;
  expect(original?.ok).toBe(true);
  if (!result?.ok) throw new Error("expected a masked frame");
  expect(result).toMatchObject({ contentType: "image/webp", sourceDigest: frame.digest, width: 600, height: 240 });
  expect(result.bytes.byteLength).toBeLessThan(Buffer.from(expected, "base64").length);
  expect(result.digest).toBe(withBytes(result.bytes).digest);
  expect(await canvasPng(result.bytes)).toBe(expected);
  expect(duplicate).toEqual({ ok: false, sourceDigest: changed.digest, reason: "duplicate" });
  expect(empty).toEqual({ ok: false, sourceDigest: blank.digest, reason: "blank" });
  expect(covered).toEqual({ ok: false, sourceDigest: frame.digest, reason: "blank" });
});

it("rejects stale, empty or malformed masks in full without returning the original bytes", async () => {
  const box = { x: 2, y: 3, width: 7, height: 6 };
  const valid: BrowserCaptureMask = { sourceDigest: frame.digest, space: "image-px", rectangles: [box] };
  const invalid = [
    undefined, null, { ...valid, sourceDigest: blank.digest }, { ...valid, space: "viewport-css" },
    { ...valid, rectangles: [] }, { ...valid, rectangles: Array.from({ length: 129 }, () => box) },
    ...[
      { x: -0.01 }, { y: -1 }, { width: 0 }, { height: -1 }, { x: NaN }, { y: Infinity },
      { x: 594 }, { y: 234.1 }, { width: "5" }, { height: undefined },
    ].map((bad) => ({ ...valid, rectangles: [box, { ...box, ...bad }] })),
  ];
  const results = await inspectCaptures(invalid.map((mask) => ({ ...frame, mask: mask as BrowserCaptureMask })));
  expect(results).toEqual(invalid.map(() => ({ ok: false, sourceDigest: frame.digest, reason: "invalid" })));
});
