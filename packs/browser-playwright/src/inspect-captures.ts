/// <reference lib="dom" />
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

import { digestSchema, type Digest } from "@clarkcant/contracts";
import { chromium, type Browser, type BrowserContext } from "playwright";

import { fitsCaptureSize, MAX_CAPTURE_BYTES, type BrowserCaptureArtifact } from "./capture.ts";

type Rectangle = BrowserCaptureArtifact["provenance"]["bounds"];

/** Host-selected areas relative to the top left of this exact image, after cropping. */
export interface BrowserCaptureMask {
  sourceDigest: Digest;
  space: "image-px";
  rectangles: readonly Rectangle[];
}

// Uploaded PNGs share the offline decoder without claiming to be browser observations.
type InspectionInput = Pick<BrowserCaptureArtifact, "bytes" | "width" | "height" | "digest" | "contentType"> & {
  mask?: BrowserCaptureMask;
};

export type BrowserCaptureInspection =
  | {
      ok: true;
      sourceDigest: Digest;
      contentType: "image/png" | "image/webp";
      bytes: Uint8Array;
      width: number;
      height: number;
      digest: Digest;
    }
  | { ok: false; sourceDigest: Digest; reason: "invalid" | "blank" | "duplicate" | "unavailable" };

function digest(bytes: Uint8Array): Digest {
  return digestSchema.parse(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
}

// Only omission means unmasked. Snapshot the validated edges before handing work to the browser.
function maskRectangles(input: InspectionInput): Rectangle[] | undefined {
  if (!("mask" in input)) return [];
  const mask = input.mask;
  if (
    !mask || mask.sourceDigest !== input.digest || mask.space !== "image-px" ||
    !Array.isArray(mask.rectangles) || mask.rectangles.length === 0 || mask.rectangles.length > 128
  ) return;
  const rectangles: Rectangle[] = [];
  for (const rect of mask.rectangles) {
    if (!rect) return;
    const { x, y, width, height } = rect;
    if (
      ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
      x + width <= x || y + height <= y || x + width > input.width || y + height > input.height
    ) return;
    const left = Math.floor(x);
    const top = Math.floor(y);
    rectangles.push({ x: left, y: top, width: Math.ceil(x + width) - left, height: Math.ceil(y + height) - top });
  }
  return rectangles;
}

// Check bounds before decoding. A browser may display a partial PNG or only the first frame of an animation.
export function completePng(bytes: Buffer, width: number, height: number): boolean {
  if (
    !fitsCaptureSize(width, height) || bytes.length < 45 ||
    bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
    bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height
  ) return false;
  let hasData = false;
  for (let start = 8; start + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(start);
    const end = start + 8 + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(start + 4, end)) !== bytes.readUInt32BE(end)) return false;
    const kind = bytes.toString("latin1", start + 4, start + 8);
    if (kind === "acTL" || (kind === "IHDR" && start !== 8)) return false;
    if (kind === "IDAT") hasData = true;
    if (kind === "IEND") return hasData && size === 0 && end + 4 === bytes.length;
    start = end + 4;
  }
  return false;
}

async function offlineDecoder(context: BrowserContext) {
  const page = await context.newPage();
  // Web Crypto needs a secure context. Fulfil this empty document locally, with no connection to a site.
  const blank = "https://capture.invalid/";
  await page.route("**/*", (route) => route.request().url() === blank
    ? route.fulfill({ contentType: "text/html", body: "" })
    : route.abort());
  await page.goto(blank);
  return { page, seen: await page.evaluateHandle(() => new Set<string>()) };
}

// Runs only in the disposable decoder. The source site never sees the image or the comparison.
async function inspectPixels({ png, width: sourceWidth, height: sourceHeight, rectangles, maxBytes, seen, pngOnly, label, crop }: {
  png: string; width: number; height: number; rectangles: Rectangle[]; maxBytes: number; seen: Set<string>; pngOnly: boolean;
  label: Rectangle | undefined; crop: Rectangle | undefined;
}) {
  const width = crop?.width ?? sourceWidth, height = crop?.height ?? sourceHeight;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return { reason: "unavailable" } as const;
  const snapshot = () => new Uint32Array(context.getImageData(0, 0, width, height).data.buffer);
  const read = async (blob: Blob, region?: Rectangle) => {
    const bitmap = await createImageBitmap(blob);
    try {
      if (bitmap.width !== (region ? sourceWidth : width) || bitmap.height !== (region ? sourceHeight : height)) return;
      context.globalCompositeOperation = "copy";
      // Translate by whole pixels. The canvas clips the source without resampling its edges.
      context.drawImage(bitmap, -(region?.x ?? 0), -(region?.y ?? 0));
      return snapshot();
    } finally {
      bitmap.close();
    }
  };
  const binary = atob(png);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const source = new Blob([bytes], { type: "image/png" });
  let pixels = await read(source, crop).catch(() => undefined);
  if (!pixels) return { reason: "invalid" } as const;
  const uniform = (data: Uint32Array) => data.every((pixel) => pixel === data[0]);
  if (uniform(pixels)) return { reason: "blank" } as const;
  if (label) {
    // A valid DOM label can be painted in its background color. Check inside its text
    // rectangle before adding any mask, excluding fractional edges and adjacent pixels.
    const x = Math.ceil(label.x), y = Math.ceil(label.y);
    const right = Math.floor(label.x + label.width), bottom = Math.floor(label.y + label.height);
    if (!(x >= 0 && y >= 0 && right > x && bottom > y && right <= width && bottom <= height) ||
      uniform(new Uint32Array(context.getImageData(x, y, right - x, bottom - y).data.buffer))) {
      return { reason: "invalid" } as const;
    }
  }
  if (rectangles.length) {
    const before = pixels;
    context.globalCompositeOperation = "source-over";
    context.fillStyle = "#000";
    for (const box of rectangles) context.fillRect(box.x, box.y, box.width, box.height);
    pixels = snapshot();
    if (uniform(pixels)) return { reason: "blank" } as const;
    if (pngOnly && pixels.every((pixel, index) => pixel === before[index])) return { reason: "invalid" } as const;
  }
  const hash = await crypto.subtle.digest("SHA-256", pixels);
  const fingerprint = `${width}x${height}:${new Uint8Array(hash).join(",")}`;
  if (seen.has(fingerprint)) return { reason: "duplicate" } as const;

  // Save the masked PNG before testing WebP. Decoding a candidate overwrites the canvas.
  const fallback = crop || rectangles.length ? await canvas.convertToBlob({ type: "image/png" }) : source;
  if (pngOnly && fallback !== source) {
    const decoded = await read(fallback);
    if (!decoded || !pixels.every((pixel, index) => pixel === decoded[index])) return { reason: "invalid" } as const;
  }
  // Preserve even fine text edges. A smaller encoding is useful only when it round-trips pixel for pixel.
  const optimize = async () => {
    const webp = await canvas.convertToBlob({ type: "image/webp", quality: 1 });
    if (webp.type !== "image/webp" || webp.size >= fallback.size || webp.size > maxBytes) return;
    const decoded = await read(webp);
    if (!decoded || !pixels.every((pixel, index) => pixel === decoded[index])) return;
    return webp;
  };
  const webp = pngOnly ? undefined : await optimize().catch(() => undefined);
  const output = webp ?? fallback;
  if (!output.size || output.size > maxBytes) return { reason: "invalid" } as const;
  const contentType: "image/webp" | "image/png" = webp ? "image/webp" : "image/png";
  const encoded = output === source ? undefined : await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(`data:${contentType};base64,`.length));
    reader.onerror = reject;
    reader.readAsDataURL(output);
  });
  seen.add(fingerprint);
  return { contentType, encoded };
}

/**
 * Inspect private frames in memory, in order. Only the trusted host supplies masks. This cannot find
 * sensitive content or authorize retention, publication or model transfer. A stopped batch returns
 * no pixels, including frames that finished decoding before Stop.
 */
export async function inspectCaptures(
  artifacts: readonly InspectionInput[], signal?: AbortSignal,
): Promise<BrowserCaptureInspection[]> {
  return inspectBatch(artifacts, signal);
}

// A mask edit gets a fresh offline context inside the separate review browser. Never reuse the
// signed-in browser, decoder state or the previous edit's duplicate set. Attachments require PNG.
export async function inspectReviewPng(
  browser: Browser, artifact: InspectionInput, signal: AbortSignal,
  crop?: { sourceDigest: Digest; space: "image-px"; rectangle: Rectangle },
): Promise<BrowserCaptureInspection | undefined> {
  let region: Rectangle | undefined;
  if (crop !== undefined) {
    const invalid = { ok: false, sourceDigest: artifact.digest, reason: "invalid" } as const;
    if (!crop?.rectangle || crop.space !== "image-px" || crop.sourceDigest !== artifact.digest || "mask" in artifact) return invalid;
    const { x, y, width, height } = crop.rectangle;
    if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 2 || height < 2 ||
      x + width > artifact.width || y + height > artifact.height ||
      (width === artifact.width && height === artifact.height)) return invalid;
    region = { x, y, width, height };
  }
  const [image] = await inspectBatch([artifact], signal, { browser, region });
  return image;
}

// The signed-in driver supplies only bounds and an in-memory frame. Start an independent
// offline decoder and replace only the pixels and digest in the driver's original receipt.
export async function maskProtectedPng(artifact: BrowserCaptureArtifact, region: { line: Rectangle; mask: Rectangle; extraMasks?: Rectangle[] }, signal: AbortSignal) {
  const { line, mask: bounds } = region;
  if (!line || !bounds || !(line.x >= bounds.x && line.y >= bounds.y &&
    line.x + line.width <= bounds.x + bounds.width && line.y + line.height <= bounds.y + bounds.height)) return;
  const mask: BrowserCaptureMask = { sourceDigest: artifact.digest, space: "image-px", rectangles: [bounds, ...(region.extraMasks ?? [])] };
  const [image] = await inspectBatch([{ ...artifact, mask }], signal, { label: line });
  if (signal.aborted || !image?.ok || image.sourceDigest !== artifact.digest || image.digest === artifact.digest ||
    image.contentType !== "image/png" || image.width !== artifact.width || image.height !== artifact.height ||
    !completePng(Buffer.from(image.bytes), image.width, image.height)) return;
  return { ...artifact, bytes: image.bytes, digest: image.digest };
}

async function inspectBatch(
  artifacts: readonly InspectionInput[], signal?: AbortSignal, review?: { browser: Browser; region: Rectangle | undefined } | { label: Rectangle },
): Promise<BrowserCaptureInspection[]> {
  const reviewBrowser = review && "browser" in review ? review.browser : undefined;
  const crop = review && "region" in review ? review.region : undefined;
  const label = review && "label" in review ? review.label : undefined;
  const results: BrowserCaptureInspection[] = [];
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let decoder: Awaited<ReturnType<typeof offlineDecoder>> | undefined;
  let closing: Promise<void> | undefined;
  const close = () => { closing ??= (browser ?? context)?.close().catch(() => undefined); };
  signal?.addEventListener("abort", close, { once: true });
  try {
    signal?.throwIfAborted();
    // A later frame's mask must not disappear while an earlier frame is still being decoded.
    const inputs = artifacts.map((artifact) => {
      const { bytes, width, height, digest: sourceDigest, contentType } = artifact;
      return { bytes, width, height, sourceDigest, contentType, rectangles: maskRectangles(artifact) };
    });
    for (const { bytes, width, height, sourceDigest, contentType, rectangles } of inputs) {
      if (!rectangles || contentType !== "image/png" || !(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CAPTURE_BYTES) {
        results.push({ ok: false, sourceDigest, reason: "invalid" });
        continue;
      }
      const original = Buffer.from(bytes);
      if (digest(original) !== sourceDigest || !completePng(original, width, height)) {
        results.push({ ok: false, sourceDigest, reason: "invalid" });
        continue;
      }
      // Playwright does not accept a launch signal. Wait for this bounded start so finally owns any
      // browser that arrives after Stop, before a page can be opened in it.
      if (!reviewBrowser) browser ??= await chromium.launch({ chromiumSandbox: true, timeout: 10_000 });
      signal?.throwIfAborted();
      const host = reviewBrowser ?? browser;
      if (!host) throw new Error("No decoder available.");
      context ??= await host.newContext({ offline: true, serviceWorkers: "block", acceptDownloads: false });
      signal?.throwIfAborted();
      decoder ??= await offlineDecoder(context);
      signal?.throwIfAborted();
      const result = await decoder.page.evaluate(inspectPixels, {
        png: original.toString("base64"), width, height, rectangles, maxBytes: MAX_CAPTURE_BYTES, seen: decoder.seen,
        pngOnly: !!review, label, crop,
      });
      signal?.throwIfAborted();
      if ("reason" in result) {
        results.push({ ok: false, sourceDigest, reason: result.reason });
      } else if ((crop || rectangles.length) && !result.encoded) {
        results.push({ ok: false, sourceDigest, reason: "unavailable" });
      } else {
        const output = result.encoded ? Buffer.from(result.encoded, "base64") : original;
        results.push({
          ok: true, sourceDigest, width: crop?.width ?? width, height: crop?.height ?? height, bytes: output,
          contentType: result.contentType,
          digest: result.encoded ? digest(output) : sourceDigest,
        });
      }
    }
  } catch {
    // Browser diagnostics can include data from the frame. Only return a static reason to the caller.
    for (const { digest: sourceDigest } of artifacts.slice(results.length)) {
      results.push({ ok: false, sourceDigest, reason: "unavailable" });
    }
  } finally {
    signal?.removeEventListener("abort", close);
    close();
    await closing;
  }
  if (signal?.aborted || browser?.isConnected() || (context && reviewBrowser?.contexts().includes(context))) {
    return artifacts.map(({ digest: sourceDigest }) => ({ ok: false, sourceDigest, reason: "unavailable" }));
  }
  return results;
}
