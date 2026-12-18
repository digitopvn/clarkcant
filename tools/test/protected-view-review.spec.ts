/// <reference lib="dom" />
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Page } from "@playwright/test";
import { expect, it } from "vitest";

import { grantOutputDirectory, reviewDashboardCapture, reviewProtectedCapture } from "../probe-protected-view.mjs";
import { reviewFrame } from "../protected-view-review.mjs";

const hash = (bytes: Uint8Array) => "sha256:" + createHash("sha256").update(bytes).digest("hex");

async function localFrame(page: Page, width = 320, height = 160) {
  await page.setContent("<style>body{background:white}header{background:blue;height:44px}</style><header></header>");
  const bytes = await page.screenshot({ clip: { x: 0, y: 0, width, height } });
  return { width, height, bytes, digest: hash(bytes), contentType: "image/png" };
}

async function addMask(page: Page) {
  for (const [field, value] of Object.entries({ x: 50, y: 44, width: 120, height: 48 })) {
    await page.locator("#" + field).fill(String(value));
  }
  await page.locator("#apply").press("Enter");
  await page.locator("#undo:enabled").waitFor();
}

it.each(["edit", "cancel"])("discards a staged PNG on %s before publication", async (operation) => {
  const bytes = await readFile(new URL("../../apps/desktop/assets/icon.png", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "cc-private-stage-"));
  const grant = await grantOutputDirectory(dir);
  const child = fork(new URL("../save-reviewed-png.mjs", import.meta.url), [], {
    cwd: dir, env: { SystemRoot: process.env.SystemRoot, NODE_V8_COVERAGE: "" }, execArgv: [],
    stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced",
  });
  const exited = once(child, "exit");
  try {
    const staged = once(child, "message");
    child.send({ grant, bytes, digest: hash(bytes) });
    expect((await staged)[0]).toBe("staged");
    const files = await readdir(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.partial$/);
    if (operation === "edit") {
      const changed = Buffer.from(bytes);
      changed[0] = changed[0]! ^ 1;
      await writeFile(join(dir, files[0]!), changed);
    }
    child.send(operation === "cancel" ? "cancel" : "commit");
    expect((await exited)[0]).toBe(operation === "cancel" ? 0 : 1);
    expect(await readdir(dir)).toEqual([]);
  } finally {
    if (child.connected) child.disconnect();
    await exited;
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

it("requires a storage grant and a fresh decision on the masked PNG, preserving undo and discard", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cc-private-review-"));
  let browser;
  try {
    browser = await chromium.launch({ chromiumSandbox: true });
    const page = await browser.newPage({ offline: true, serviceWorkers: "block", viewport: { width: 900, height: 720 } });
    page.setDefaultTimeout(8_000);
    let requests = 0;
    page.on("request", () => { requests += 1; });
    const frame = await localFrame(page);
    const signal = AbortSignal.timeout(30_000);
    const discard = reviewProtectedCapture(page, frame, { signal, language: "en", output: undefined });
    await Promise.race([
      page.locator("#preview").waitFor(),
      discard.then(() => { throw new Error("Preview was discarded before the first mask."); }),
    ]);
    await addMask(page);
    expect(await page.locator("#save").count()).toBe(0);
    await page.keyboard.press("Escape");
    expect(await discard).toBeUndefined();

    const chosen = join(dir, "selected");
    await mkdir(chosen);
    const stale = await grantOutputDirectory(chosen);
    await rename(chosen, join(dir, "before-login"));
    await mkdir(chosen);
    await expect(reviewProtectedCapture(page, frame, { signal, language: "vi", output: stale }))
      .rejects.toThrow("The output directory changed.");
    expect(await readdir(chosen)).toEqual([]);

    const output = await grantOutputDirectory(chosen);
    const review = reviewProtectedCapture(page, frame, { signal, language: "vi", output });
    await page.getByText("Che thông tin riêng tư trước khi lưu.").waitFor();
    expect(await page.locator("#save").count()).toBe(0);
    await addMask(page);
    await page.locator("#undo").press("Enter");
    await page.getByText("Che thông tin riêng tư trước khi lưu.").waitFor();
    expect(await readdir(chosen)).toEqual([]);
    await addMask(page);
    await page.locator("#save:enabled").waitFor();
    await page.locator("#x").fill("1");
    expect(await page.locator("#save").isDisabled()).toBe(true);
    await page.locator("#clear").click();
    const pixels = await page.locator("#preview").evaluate((canvas) => {
      const ctx = (canvas as HTMLCanvasElement).getContext("2d")!;
      return [Array.from(ctx.getImageData(64, 66, 1, 1).data), Array.from(ctx.getImageData(32, 32, 1, 1).data)];
    });
    expect(pixels).toEqual([[0, 0, 0, 255], [0, 0, 255, 255]]);
    await page.getByRole("button", { name: "Lưu ảnh" }).press("Enter");
    const saved = await review;
    if (!saved) throw new Error("No reviewed image was saved.");
    expect(saved.name).toMatch(/^reviewed-[a-f0-9-]+\.png$/);
    expect(await readdir(chosen)).toEqual([saved.name]);
    expect(hash(await readFile(join(chosen, saved.name)))).toBe(saved.digest);
    expect(saved.digest).not.toBe(frame.digest);
    expect(requests).toBe(0);
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 40_000);

it("releases only the final masked PNG after a trusted share for the displayed conversation", async () => {
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: "block", viewport: { width: 1280, height: 720 } });
    page.setDefaultTimeout(8_000);
    let requests = 0;
    page.on("request", () => { requests += 1; });
    const frame = await localFrame(page, 1280, 720);
    const destination = "Project Sổ tay\nConversation conv_42 · Task task_24 · Node node_local";
    const signal = AbortSignal.timeout(30_000);
    const action = "Share preview with this conversation";
    const share = page.getByRole("button", { name: action });
    const review = reviewDashboardCapture(page, frame, { signal, language: "en", destination });
    await page.locator("#preview").waitFor();
    expect(await page.locator("#destination").textContent()).toBe(destination);
    expect(await page.locator("#warning").textContent()).toMatch(/Apps with access.*stores the image.*model/);
    expect(await share.count()).toBe(0);
    await addMask(page);
    expect(await page.locator("#save").count()).toBe(0);
    await page.locator("#undo").press("Enter");
    await page.getByText("1280 × 720 px  ·  0 masks added by you", { exact: true }).waitFor();
    expect(await page.locator("#instructions").textContent()).toContain("The account label is covered.");
    expect(await share.count()).toBe(0);

    await addMask(page);
    await page.locator("#share:enabled").waitFor();
    await share.evaluate((button) => (button as HTMLButtonElement).click());
    await page.locator("#x").fill("1");
    expect(await share.isDisabled()).toBe(true);
    await page.locator("#clear").click();
    const visible = await page.locator("#preview").evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
    await share.press("Enter");
    const released = await review;
    if (!released) throw new Error("The reviewed frame was discarded.");
    expect(Object.keys(released).sort()).toEqual(["digest", "height", "maskCount", "png", "width"]);
    expect(released).toMatchObject({ width: 1280, height: 720, maskCount: 1 });
    expect(released.digest).toBe(hash(Buffer.from(released.png, "base64")));
    expect(released.digest).not.toBe(frame.digest);
    const verified = await page.evaluate(async ({ png, visible }) => {
      const image = new Image();
      image.src = "data:image/png;base64," + png;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      return canvas.toDataURL() === visible && Array.from(ctx.getImageData(64, 66, 1, 1).data).join() === "0,0,0,255";
    }, { png: released.png, visible });
    expect(verified).toBe(true);
    expect(await reviewFrame(page, {
      dataUrl: "data:image/png;base64," + released.png, digest: frame.digest, width: 1280, height: 720,
      maskCount: 1, action: "share", destination, language: "en",
    })).toEqual({ type: "cancel" });

    const canceled = reviewDashboardCapture(page, frame, { signal, language: "vi", destination });
    await page.getByText(/Ứng dụng có quyền truy cập/).waitFor();
    await addMask(page);
    await page.getByRole("button", { name: "Chia sẻ bản xem trước với cuộc trò chuyện này" }).waitFor();
    await page.keyboard.press("Escape");
    expect(await canceled).toBeUndefined();
    expect(requests).toBe(0);
  } finally {
    await browser.close();
  }
}, 40_000);
