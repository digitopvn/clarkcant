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
    stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced", windowsHide: true,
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
export async function reviewProtectedCapture(page, artifact, { signal, language, output }) {
  if (output) await verifyDirectory(output);
  const browser = page.context().browser();
  if (!browser) throw new Error("The review browser is unavailable.");
  const rectangles = [];
  while (!signal.aborted && !page.isClosed()) {
    const mask = { sourceDigest: artifact.digest, space: "image-px", rectangles };
    const image = await inspectReviewPng(browser, rectangles.length ? { ...artifact, mask } : artifact, signal);
    if (!image?.ok || image.sourceDigest !== artifact.digest || signal.aborted) {
      throw new Error("The private image could not be verified.");
    }
    const canSave = !!output && rectangles.length > 0;
    const decision = await reviewFrame(page, {
      dataUrl: "data:" + image.contentType + ";base64," + Buffer.from(image.bytes).toString("base64"),
      width: image.width, height: image.height, digest: image.digest, maskCount: rectangles.length, canSave, saveAfterMask: !!output, language,
    });
    if (signal.aborted || page.isClosed() || decision.type === "cancel") return;
    if (decision.type === "mask" && rectangles.length < 128) rectangles.push(decision.rectangle);
    else if (decision.type === "undo" && rectangles.length) rectangles.pop();
    else if (decision.type === "save" && canSave && decision.digest === image.digest) {
      return saveReviewed(output, image, signal);
    } else return;
  }
}

async function localReview(artifact, options) {
  const browser = await chromium.launch({ headless: false, chromiumSandbox: true, timeout: 10_000 });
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
    return await reviewProtectedCapture(page, artifact, options);
  } finally {
    options.signal.removeEventListener("abort", stop);
    await browser.close();
  }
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
    const expectedAccount = (await terminal.question(vi
      ? "Tên tài khoản cần đối chiếu trên trang (không nhập mật khẩu) > "
      : "Expected account label on the page (never enter a password here) > ", { signal })).trim();
    const result = await captureProtectedDocument({
      signInUrl, documentUrl, accountSelector, signedOutSelector, expectedAccount,
      nodeId: "node_" + randomUUID(), signal, captureAllowed: values.capture,
      handback: async () => {
        const answer = await terminal.question(vi
          ? "Đăng nhập trong cửa sổ trình duyệt. Chỉ gõ XONG ở đây khi sẵn sàng trả quyền và chụp > "
          : "Complete sign-in in the browser. Type READY here only to hand back control and capture > ", { signal });
        return answer.trim() === (vi ? "XONG" : "READY");
      },
    });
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
