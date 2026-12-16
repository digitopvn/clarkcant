import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

import { digestSchema, nowInstant, observationSchema } from "@clarkcant/contracts";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { capturePng, MAX_CAPTURE_BYTES, readLayout, type BrowserCaptureArtifact } from "../src/capture.ts";
import { inspectCaptures } from "../src/inspect-captures.ts";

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
  await page.setContent(`<!doctype html><style>
    body { margin: 0; color: white; background: black }
    main { height: 200px; background: linear-gradient(35deg, navy, darkred); font: 13px/16px sans-serif }
    footer { height: 40px; width: 300px; background: white }
  </style><main>Text with thin edges · 123456789</main><footer></footer>`);
  await page.evaluate(async () => { await document.fonts.ready; });
  const session = await page.context().newCDPSession(page);
  const layout = await readLayout(session);
  const observation = observationSchema.parse({
    observationId: "obs_pixels", targetId: "tgt_pixels", leaseEpoch: 1, capturedAt: nowInstant(),
    viewport: layout.layout.viewport, elementRefs: [], containsSensitiveInput: false,
  });
  const capture = async (args: Record<string, unknown>) => {
    const result = await capturePng({
      page, session, args, observed: { ...layout, observation, version: "1" },
      origin: page.url(), stillCurrent: () => !page.isClosed(),
    });
    if (!result.ok) throw new Error(result.message);
    return result.artifact;
  };
  frame = await capture({ kind: "viewport" });
  blank = await capture({ kind: "rectangle", space: "viewport-css", x: 0, y: 200, width: 300, height: 40 });
  tiny = await capture({ kind: "rectangle", space: "viewport-css", x: 299, y: 200, width: 2, height: 1 });
  await page.close();
}, 60_000);

afterAll(async () => {
  await settled();
  await browser?.close();
}, 60_000);

function withBytes(bytes: Uint8Array): BrowserCaptureArtifact {
  const digest = digestSchema.parse(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
  return { ...frame, bytes, digest };
}

// Independently decode the delivered bytes and encode the pixels as canvas PNG for comparison.
function canvasPng(bytes: Uint8Array) {
  return decoder.evaluate(async (data) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    bitmap.close();
    return canvas.toDataURL("image/png").split(",")[1]!;
  }, Buffer.from(bytes).toString("base64"));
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
