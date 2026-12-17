/// <reference lib="dom" />
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, type Page } from "@playwright/test";
import { expect, it } from "vitest";

import { grantOutputDirectory, reviewProtectedCapture } from "../probe-protected-view.mjs";

const hash = (bytes: Uint8Array) => "sha256:" + createHash("sha256").update(bytes).digest("hex");

async function localFrame(page: Page) {
  await page.setContent("<style>body{background:white}header{background:blue;height:44px}</style><header></header>");
  const bytes = await page.screenshot({ clip: { x: 0, y: 0, width: 320, height: 160 } });
  return { width: 320, height: 160, bytes, digest: hash(bytes), contentType: "image/png" };
}

async function addMask(page: Page) {
  for (const [field, value] of Object.entries({ x: 50, y: 44, width: 120, height: 48 })) {
    await page.locator("#" + field).fill(String(value));
  }
  await page.locator("#apply").press("Enter");
  await page.locator("#undo:enabled").waitFor();
}

it("requires a storage grant and a fresh decision on the masked PNG, preserving undo and discard", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cc-private-review-"));
  let browser;
  try {
    browser = await chromium.launch({ chromiumSandbox: true });
    const page = await browser.newPage({ offline: true, serviceWorkers: "block", viewport: { width: 900, height: 720 } });
    // A review step can launch an isolated image decoder before the next control appears.
    page.setDefaultTimeout(15_000);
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
