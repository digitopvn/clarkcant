/// <reference lib="dom" />
import { createHash } from "node:crypto";

import { plainInlineHtml, readmeGalleryLines, type Digest } from "@clarkcant/contracts";
import { Marked } from "marked";
import { chromium, type Browser } from "playwright";

import { MAX_CAPTURE_BYTES } from "./capture.ts";
import { completePng } from "./inspect-captures.ts";

type Image = { path: string; digest: Digest; bytes: Uint8Array };
type Result =
  | { ok: true; widths: [390, 1280]; count: number }
  | { ok: false; reason: "invalid" | "placement" | "unavailable" | "stopped" };

const origin = "https://readme.invalid/";

/** Literal inline Markdown destinations in reading order. Never open the rendered HTML or any link.
 * The host still has to validate the address and obtain a grant for each document. */
export function readmeLinks(markdown: string): string[] {
  if (Buffer.byteLength(markdown) > 1024 * 1024) return [];
  const links: string[] = [];
  const parser = new Marked({
    gfm: true,
    renderer: {
      link({ raw, href }) {
        // Exclude reference definitions, auto-linked text and destinations rewritten by Markdown.
        if (raw.endsWith("](" + href + ")")) links.push(href);
        return "";
      },
    },
  });
  try {
    parser.parse(markdown, { async: false });
    return links;
  } catch {
    return [];
  }
}

// Only the proposed local images have a loader. No repository path is opened and no existing
// image, remote badge or link destination is contacted. Reject raw HTML that could change layout.
function render(markdown: string, files: ReadonlyMap<string, Buffer>) {
  const parser = new Marked({
    gfm: true,
    renderer: {
      html({ text }) {
        if (/^\s*<!--(?:(?!-->)[\s\S])*-->\s*$/.test(text) || plainInlineHtml(text.trim())) return "";
        throw new Error("Unsupported HTML in the README.");
      },
      image({ href }) {
        return files.has(href) ? `<img src="${href}" alt="">` : "";
      },
    },
  });
  const { lines, kinds } = readmeGalleryLines(markdown);
  const body = parser.parse(lines.filter((_, i) => kinds[i] !== "decoration").join(""), { async: false });
  return `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;font:16px/1.5 system-ui}main{max-width:900px;margin:auto;padding:4vw;overflow-wrap:anywhere}
    img{display:block;max-width:100%;height:auto}pre{overflow:auto}table{width:100%;table-layout:fixed}
  </style><main>${body}</main>`;
}

/** Verify the proposed Markdown with its exact selected bytes. No browsing or persistence grant is implied. */
export async function verifyReadmeImages(markdown: string, images: readonly Image[], signal: AbortSignal): Promise<Result> {
  if (signal.aborted) return { ok: false, reason: "stopped" };
  if (Buffer.byteLength(markdown) > 1024 * 1024 || !images.length || images.length > 8) return { ok: false, reason: "invalid" };
  const files = new Map<string, Buffer>();
  let total = 0;
  for (const image of images) {
    total += image.bytes.byteLength;
    if (total > MAX_CAPTURE_BYTES || image.bytes.byteLength < 45 || files.has(image.path) ||
      !/^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.png$/i.test(image.path)) return { ok: false, reason: "invalid" };
    const bytes = Buffer.from(image.bytes);
    if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` !== image.digest ||
      !completePng(bytes, bytes.readUInt32BE(16), bytes.readUInt32BE(20))) return { ok: false, reason: "invalid" };
    files.set(image.path, bytes);
  }

  let html: string;
  try {
    html = render(markdown, files);
  } catch {
    return { ok: false, reason: "placement" };
  }
  const widths: [390, 1280] = [390, 1280];
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  let browser: Browser | undefined;
  const close = () => { void browser?.close().catch(() => undefined); };
  stop.addEventListener("abort", close, { once: true });
  try {
    browser = await chromium.launch({ chromiumSandbox: true, timeout: 10_000 });
    stop.throwIfAborted();
    const page = await browser.newPage({ offline: true, javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false });
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url === origin && route.request().resourceType() === "document") {
        return route.fulfill({ contentType: "text/html", body: html, headers: {
          "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        } });
      }
      const bytes = url.startsWith(origin) && route.request().resourceType() === "image" && files.get(url.slice(origin.length));
      return bytes ? route.fulfill({ contentType: "image/png", body: bytes }) : route.abort();
    });
    await page.goto(origin);
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      const visible = await page.evaluate(async (paths) => {
        const images = Array.from(document.images);
        if (images.length !== paths.length) return false;
        try {
          await Promise.all(images.map((image) => image.decode()));
        } catch {
          return false;
        }
        return images.every((image, index) => {
          const box = image.getBoundingClientRect();
          return image.getAttribute("src") === paths[index] && image.naturalWidth > 0 && image.naturalHeight > 0 &&
            box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth;
        });
      }, [...files.keys()]);
      stop.throwIfAborted();
      if (!visible) return { ok: false, reason: "placement" };
    }
  } catch {
    return { ok: false, reason: signal.aborted ? "stopped" : "unavailable" };
  } finally {
    stop.removeEventListener("abort", close);
    await browser?.close().catch(() => undefined);
  }
  if (stop.aborted) return { ok: false, reason: signal.aborted ? "stopped" : "unavailable" };
  return { ok: true, widths, count: files.size };
}
