#!/usr/bin/env node
// Owner-only local probe. No node gateway, model, saved browser profile or website-provided instructions.
import { createHash, randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { chromium } from "@playwright/test";
import { captureProtectedDocument } from "../packs/browser-playwright/src/driver.ts";
import { inspectReviewPng } from "../packs/browser-playwright/src/inspect-captures.ts";
import { suggestedDashboardCrop } from "../packs/browser-playwright/src/protected-process.ts";
import { reviewFrame } from "./protected-view-review.mjs";

export async function grantOutputDirectory(directory) {
  const path = await realpath(directory);
  const info = await stat(path, { bigint: true });
  if (!info.isDirectory()) throw new Error("Choose an existing directory.");
  return { path, dev: info.dev, ino: info.ino };
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

async function verifyDirectory(output) {
  const current = await grantOutputDirectory(output.path);
  if (current.path !== output.path || !sameFile(current, output)) throw new Error("The output directory changed.");
}

// Only a complete, synced revision can become the reviewed PNG. A hard link cannot overwrite an existing name.
async function saveReviewed(output, image, signal) {
  await verifyDirectory(output);
  if (image.contentType !== "image/png") return;
  const bytes = Buffer.from(image.bytes);
  if ("sha256:" + createHash("sha256").update(bytes).digest("hex") !== image.digest) return;
  signal.throwIfAborted();
  // The writer sees only the approved revision, with no inherited provider or debug configuration.
  const writer = fork(new URL("./save-reviewed-png.mjs", import.meta.url), [], {
    cwd: output.path, env: { SystemRoot: process.env.SystemRoot, NODE_V8_COVERAGE: "" }, execArgv: [],
    stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced",
  });
  const name = await new Promise((resolve, reject) => {
    let committed = false;
    let saved;
    writer.on("message", (message) => {
      if (!committed && message === "staged" && writer.connected) {
        committed = !signal.aborted;
        writer.send(committed ? "commit" : "cancel");
      } else if (committed && typeof message === "string" && /^reviewed-[a-f0-9-]{36}\.png$/.test(message)) {
        saved = message;
      }
    });
    writer.once("error", reject);
    writer.once("close", (code) => {
      if (code === 0 && !committed && signal.aborted) resolve(undefined);
      else if (code === 0 && saved) resolve(saved);
      else reject(new Error("Unable to confirm the save. Check the original directory before retrying."));
    });
    writer.send({ grant: output, digest: image.digest, bytes });
  });
  if (name) return { name, digest: image.digest, width: image.width, height: image.height };
}

/** Render only decoded pixels in a separate offline page. Never run review code on the signed-in origin. */
async function reviewImage(page, artifact, { signal, language, preferWithoutSidebar = false }, action, destination) {
  const browser = page.context().browser();
  if (!browser) throw new Error("The review browser is unavailable.");
  if (artifact.width !== 1280 || artifact.height !== 720 || "mask" in artifact) {
    throw new Error("The private image could not be verified.");
  }
  // This is the driver's account-masked frame. Undo can never reach the signed-in page.
  const original = await inspectReviewPng(browser, artifact, signal);
  if (!original?.ok || original.digest !== artifact.digest || original.sourceDigest !== artifact.digest) {
    throw new Error("The private image could not be verified.");
  }
  const withoutSidebar = suggestedDashboardCrop(artifact);
  let suggestOnOpen = action === "share" && preferWithoutSidebar === true;
  let base = original, image = original, crop, rectangles = [], rejected = false;
  while (!signal.aborted && !page.isClosed()) {
    const decision = await reviewFrame(page, {
      dataUrl: "data:" + image.contentType + ";base64," + Buffer.from(image.bytes).toString("base64"),
      width: image.width, height: image.height, digest: image.digest, maskCount: rectangles.length,
      language, action, destination, crop, rejected,
      withoutSidebar: image === original ? withoutSidebar : undefined,
      preferWithoutSidebar: suggestOnOpen,
    });
    // Returning to the original after Undo or a rejected edit must respect the owner's choice.
    suggestOnOpen = false;
    if (signal.aborted || page.isClosed() || decision.type === "cancel" || decision.digest !== image.digest) return;
    if (action && decision.type === action && rectangles.length && !rejected) {
      return { image, maskCount: rectangles.length };
    }
    if (rejected && decision.type === "keep") {
      // Re-render the same verified revision. A separate, newly armed decision is still required.
      rejected = false;
      continue;
    }
    rejected = false;
    if (decision.type === "undo" && !rectangles.length && crop) {
      crop = undefined;
      image = base = original;
      continue;
    }
    const cropping = decision.type === "crop" && !crop && !rectangles.length;
    let next = rectangles;
    if (decision.type === "mask" && rectangles.length < 128) next = [...rectangles, decision.rectangle];
    else if (decision.type === "undo" && rectangles.length) next = rectangles.slice(0, -1);
    else if (!cropping) return;
    const source = { sourceDigest: base.digest, space: "image-px" };
    const edited = cropping
      ? await inspectReviewPng(browser, base, signal, { ...source, rectangle: decision.rectangle })
      : next.length ? await inspectReviewPng(browser, { ...base, mask: { ...source, rectangles: next } }, signal) : base;
    if (signal.aborted || page.isClosed()) return;
    if (!edited || (edited !== base && edited.sourceDigest !== base.digest) || edited.reason === "unavailable") {
      throw new Error("The private image could not be verified.");
    }
    if (!edited.ok || edited.digest === image.digest) {
      rejected = true;
      continue;
    }
    if (cropping) {
      crop = decision.rectangle;
      base = edited;
    }
    image = edited;
    rectangles = next;
  }
}

export async function reviewProtectedCapture(page, artifact, { signal, language, output }) {
  if (output) await verifyDirectory(output);
  const reviewed = await reviewImage(page, artifact, { signal, language }, output ? "save" : undefined);
  if (reviewed && output) return saveReviewed(output, reviewed.image, signal);
}

// The dashboard path has no directory grant. Only the exact revision approved for this destination can leave.
export async function reviewDashboardCapture(page, artifact, { signal, language, destination, preferWithoutSidebar = false }) {
  if (!destination) return;
  const reviewed = await reviewImage(page, artifact, { signal, language, preferWithoutSidebar }, "share", destination);
  if (!reviewed || signal.aborted) return;
  const { bytes, contentType, digest, width, height } = reviewed.image;
  if (contentType !== "image/png") return;
  return { digest, width, height, maskCount: reviewed.maskCount, png: Buffer.from(bytes).toString("base64") };
}

export async function localReview(artifact, options) {
  if (options.destination && options.output) throw new Error("Choose one review action.");
  options.signal.throwIfAborted();
  // The dashboard helper must finish cleanup and send its refusal before exiting on Ctrl+C.
  const browser = await chromium.launch({
    headless: false, chromiumSandbox: true, timeout: 10_000, handleSIGINT: !options.destination,
  });
  const stop = () => { void browser.close().catch(() => undefined); };
  options.signal.addEventListener("abort", stop, { once: true });
  try {
    options.signal.throwIfAborted();
    const context = await browser.newContext({
      offline: true, serviceWorkers: "block", acceptDownloads: false, viewport: null,
    });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    context.on("page", stop);
    return options.destination ? await reviewDashboardCapture(page, artifact, options)
      : await reviewProtectedCapture(page, artifact, options);
  } finally {
    options.signal.removeEventListener("abort", stop);
    await browser.close();
  }
}

/** Ask for the displayed label before sign-in. Only the owner types it, and only the protected driver needs it. */
export async function promptProtectedCapture(terminal, vi, scope, authorize) {
  const { signal } = scope;
  const expectedAccount = (await terminal.question(vi
    ? "Tên tài khoản cần đối chiếu trên trang (không nhập mật khẩu) > "
    : "Expected account label on the page (never enter a password here) > ", { signal })).trim();
  return captureProtectedDocument({
    ...scope, expectedAccount,
    handback: async () => {
      const answer = await terminal.question(vi
        ? "Đăng nhập trong cửa sổ trình duyệt. Chỉ gõ XONG ở đây khi sẵn sàng trả quyền và chụp > "
        : "Complete sign-in in the browser. Type READY here only to hand back control and capture > ", { signal });
      return answer.trim() === (vi ? "XONG" : "READY") && !signal.aborted && await authorize();
    },
  });
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      observe: { type: "boolean" }, capture: { type: "boolean" }, vi: { type: "boolean" },
      "save-in": { type: "string" },
    },
  });
  const vi = values.vi === true;
  if (!process.stdin.isTTY || !process.stdout.isTTY || positionals.length !== 4 || !values.observe || !values.capture ||
    process.env.DEBUG || process.env.PWDEBUG || process.env.NODE_DEBUG) {
    console.error("node tools/probe-protected-view.mjs <sign-in-url> <read-only-url> <account-selector> <signed-out-selector> --observe --capture [--save-in <directory>] [--vi]");
    process.exitCode = 2;
    return;
  }
  const [signInUrl, documentUrl, accountSelector, signedOutSelector] = positionals;
  const output = values["save-in"] ? await grantOutputDirectory(values["save-in"]) : undefined;
  const controller = new globalThis.AbortController();
  const signal = globalThis.AbortSignal.any([controller.signal, globalThis.AbortSignal.timeout(5 * 60_000)]);
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  const terminal = createInterface({ input: process.stdin, output: process.stdout, historySize: 0 });
  terminal.on("SIGINT", stop);
  try {
    if (output) {
      console.log(vi ? "Che dữ liệu riêng tư trước khi chọn lưu vào thư mục" : "Mask private details before choosing to save in", output.path);
    } else {
      console.log(vi ? "Chỉ xem trên máy này. Không lưu ảnh." : "Local review only. No image will be saved.");
    }
    const result = await promptProtectedCapture(terminal, vi, {
      signInUrl, documentUrl, accountSelector, signedOutSelector,
      nodeId: "node_" + randomUUID(), signal, captureAllowed: values.capture,
    }, () => true);
    if (!result.ok || signal.aborted) {
      console.error(vi ? "Chưa xác minh được phiên hoặc đã dừng. Không lưu ảnh." :
        "Session unverified or canceled. No image was saved.");
      process.exitCode = 1;
      return;
    }
    const saved = await localReview(result.artifact, { signal, language: vi ? "vi" : "en", output });
    console.log(saved ? JSON.stringify(saved) : vi ? "Đã bỏ ảnh." : "Image discarded.");
  } finally {
    terminal.close();
    process.removeListener("SIGINT", stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch {
    // Never print browser diagnostics, account identifiers, form contents or screenshot data.
    console.error(process.argv.includes("--vi")
      ? "Phiên đã dừng. Hãy kiểm tra cửa sổ trình duyệt và thư mục lưu trên máy trước khi thử lại."
      : "Session stopped. Check the local browser and output directory before retrying.");
    process.exitCode = 1;
  }
}
