/// <reference lib="dom" />
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

import { digestSchema, type Digest } from "@clarkcant/contracts";
import { chromium, type Browser } from "playwright";

import { fitsCaptureSize, MAX_CAPTURE_BYTES, type BrowserCaptureArtifact } from "./capture.ts";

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

// Check bounds before decoding. A browser may display a partial PNG or only the first frame of an animation.
function completePng(bytes: Buffer, width: number, height: number): boolean {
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

async function offlineDecoder(browser: Browser) {
  const page = await browser.newPage({ offline: true, serviceWorkers: "block", acceptDownloads: false });
  // Web Crypto needs a secure context. Fulfil this empty document locally, with no connection to a site.
  const blank = "https://capture.invalid/";
  await page.route("**/*", (route) => route.request().url() === blank
    ? route.fulfill({ contentType: "text/html", body: "" })
    : route.abort());
  await page.goto(blank);
  return { page, seen: await page.evaluateHandle(() => new Set<string>()) };
}

// Runs only in the disposable decoder. The source site never sees the image or the comparison.
async function inspectPixels({ png, width, height, seen }: {
  png: string; width: number; height: number; seen: Set<string>;
}) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return { reason: "unavailable" } as const;
  const read = async (blob: Blob) => {
    const bitmap = await createImageBitmap(blob);
    try {
      if (bitmap.width !== width || bitmap.height !== height) return;
      context.globalCompositeOperation = "copy";
      context.drawImage(bitmap, 0, 0);
      return new Uint32Array(context.getImageData(0, 0, width, height).data.buffer);
    } finally {
      bitmap.close();
    }
  };
  const binary = atob(png);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const source = new Blob([bytes], { type: "image/png" });
  const pixels = await read(source).catch(() => undefined);
  if (!pixels) return { reason: "invalid" } as const;
  if (pixels.every((pixel) => pixel === pixels[0])) return { reason: "blank" } as const;
  const hash = await crypto.subtle.digest("SHA-256", pixels);
  const fingerprint = `${width}x${height}:${new Uint8Array(hash).join(",")}`;
  if (seen.has(fingerprint)) return { reason: "duplicate" } as const;
  seen.add(fingerprint);

  // Preserve even fine text edges. A smaller encoding is useful only when it round-trips pixel for pixel.
  const encode = async () => {
    const webp = await canvas.convertToBlob({ type: "image/webp", quality: 1 });
    if (webp.type !== "image/webp" || webp.size >= source.size) return;
    const decoded = await read(webp);
    if (!decoded || !pixels.every((pixel, index) => pixel === decoded[index])) return;
    const reader = new FileReader();
    return new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result).slice("data:image/webp;base64,".length));
      reader.onerror = reject;
      reader.readAsDataURL(webp);
    });
  };
  return { webp: await encode().catch(() => undefined) };
}

/**
 * Inspect private frames in memory, in order. This checks pixels only. It cannot recognize a login page,
 * redact private content, or authorize retention, publication or model transfer.
 */
export async function inspectCaptures(artifacts: readonly BrowserCaptureArtifact[]): Promise<BrowserCaptureInspection[]> {
  const results: BrowserCaptureInspection[] = [];
  let browser: Browser | undefined;
  let decoder: Awaited<ReturnType<typeof offlineDecoder>> | undefined;
  try {
    for (const { bytes, width, height, digest: sourceDigest, contentType } of artifacts) {
      if (contentType !== "image/png" || !(bytes instanceof Uint8Array) || bytes.byteLength > MAX_CAPTURE_BYTES) {
        results.push({ ok: false, sourceDigest, reason: "invalid" });
        continue;
      }
      const original = Buffer.from(bytes);
      if (digest(original) !== sourceDigest || !completePng(original, width, height)) {
        results.push({ ok: false, sourceDigest, reason: "invalid" });
        continue;
      }
      browser ??= await chromium.launch();
      decoder ??= await offlineDecoder(browser);
      const result = await decoder.page.evaluate(inspectPixels, {
        png: original.toString("base64"), width, height, seen: decoder.seen,
      });
      if ("reason" in result) {
        results.push({ ok: false, sourceDigest, reason: result.reason });
      } else {
        const output = result.webp ? Buffer.from(result.webp, "base64") : original;
        results.push({
          ok: true, sourceDigest, width, height, bytes: output,
          contentType: result.webp ? "image/webp" : "image/png",
          digest: result.webp ? digest(output) : sourceDigest,
        });
      }
    }
  } catch {
    // Browser diagnostics can include data from the frame. Only return a static reason to the caller.
    for (const { digest: sourceDigest } of artifacts.slice(results.length)) {
      results.push({ ok: false, sourceDigest, reason: "unavailable" });
    }
  } finally {
    await browser?.close();
  }
  return results;
}
