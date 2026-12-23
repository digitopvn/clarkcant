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

async function localFrame(page: Page, width = 1280, height = 720) {
  await page.setContent("<style>body{background:white}header{background:blue;height:44px}</style><header></header>");
  const bytes = await page.screenshot({ clip: { x: 0, y: 0, width, height }, scale: "css" });
  return { width, height, bytes, digest: hash(bytes), contentType: "image/png" };
}

async function enterArea(page: Page, rectangle: { x: number; y: number; width: number; height: number }) {
  for (const [field, value] of Object.entries(rectangle)) {
    await page.locator("#" + field).fill(String(value));
  }
}

async function addMask(page: Page) {
  await enterArea(page, { x: 50, y: 44, width: 120, height: 48 });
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
    const page = await browser.newPage({ offline: true, serviceWorkers: "block", viewport: { width: 1280, height: 720 } });
    page.setDefaultTimeout(8_000);
    let requests = 0;
    page.on("request", () => { requests += 1; });
    const frame = await localFrame(page);
    await page.setViewportSize({ width: 900, height: 720 });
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

it("uses source pixels for a reverse drag at fractional scale and saves only the approved crop and mask", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cc-private-crop-"));
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await browser.newPage({ offline: true, deviceScaleFactor: 1.5, viewport: { width: 1280, height: 720 } });
    page.setDefaultTimeout(8_000);
    const signal = AbortSignal.timeout(30_000);
    const output = await grantOutputDirectory(dir);
    await expect(reviewProtectedCapture(page, await localFrame(page, 320, 160), { signal, language: "en", output }))
      .rejects.toThrow("The private image could not be verified.");
    const frame = await localFrame(page);
    await page.setViewportSize({ width: 930, height: 706 });
    const review = reviewProtectedCapture(page, frame, { signal, language: "en", output });
    const preview = page.locator("#preview");
    await page.getByRole("button", { name: "Crop", exact: true }).click();
    const box = await preview.boundingBox();
    if (!box) throw new Error("No preview.");
    const left = Math.round(box.x + box.width / 4), top = Math.round(box.y + box.height / 32);
    const right = Math.round(box.x + box.width * 3 / 4), bottom = Math.round(box.y + box.height / 2);
    await page.mouse.move(right, bottom);
    await page.mouse.down();
    await page.mouse.move(left, top);
    await page.mouse.up();
    const x = Math.floor((left - box.x) * 1280 / box.width), y = Math.floor((top - box.y) * 720 / box.height);
    const width = Math.ceil((right - box.x) * 1280 / box.width) - x;
    const height = Math.ceil((bottom - box.y) * 720 / box.height) - y;
    for (const [id, value] of Object.entries({ x, y, width, height })) {
      expect(await page.locator("#" + id).inputValue()).toBe(String(value));
    }
    await page.getByRole("button", { name: "Apply crop" }).press("Enter");
    await page.getByRole("button", { name: "Undo crop" }).waitFor();
    expect(await page.locator("#size").textContent()).toContain(`${width} × ${height} px`);
    expect(await page.locator("#size").textContent()).toContain(`x ${x}, y ${y}`);
    expect(await page.locator("#save, #crop").count()).toBe(0);
    await addMask(page);
    await page.locator("#save:enabled").waitFor();
    expect(await page.locator("#crop").count()).toBe(0);
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await page.locator("#save:disabled").waitFor();
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await page.locator("#save:enabled").waitFor();
    await session.detach();
    await page.locator("#save").click();
    const saved = await review;
    if (!saved) throw new Error("No reviewed crop was saved.");
    const bytes = await readFile(join(dir, saved.name));
    expect(saved).toMatchObject({ width, height, digest: hash(bytes) });
    const exact = await page.evaluate(async ({ original, result, x, y, width, height }) => {
      const read = (data: string) => createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
      const source = await read(original), output = await read(result);
      const ctx = new OffscreenCanvas(width, height).getContext("2d")!;
      ctx.drawImage(source, -x, -y);
      ctx.fillRect(50, 44, 120, 48);
      const expected = ctx.getImageData(0, 0, width, height).data;
      ctx.drawImage(output, 0, 0);
      return output.width === width && output.height === height &&
        ctx.getImageData(0, 0, width, height).data.every((channel, i) => channel === expected[i]);
    }, { original: frame.bytes.toString("base64"), result: bytes.toString("base64"), x, y, width, height });
    expect(exact).toBe(true);
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 40_000);

it("returns to manual crop instructions after clearing a suggested sidebar crop", async () => {
  const browser = await chromium.launch({ chromiumSandbox: true });
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: "block" });
    page.setDefaultTimeout(8_000);
    const { bytes, digest, width, height } = await localFrame(page);
    for (const [language, suggested, manual] of [
      ["vi", "Kiểm tra khung gợi ý", "Kéo hoặc nhập tọa độ từ góc trên bên trái của ảnh gốc"],
      ["en", "Check the suggested crop", "Drag or enter coordinates from the top left of the source image"],
    ] as const) {
      const decision = reviewFrame(page, {
        dataUrl: "data:image/png;base64," + bytes.toString("base64"), digest, width, height,
        action: "share", destination: "Local review", language, maskCount: 0, preferWithoutSidebar: true,
        withoutSidebar: { x: 240, y: 0, width: 1040, height: 720 },
      });
      await page.locator("#selection").waitFor();
      const instructions = page.locator("#instructions");
      expect(await instructions.textContent()).toContain(suggested);
      await page.locator("#clear").press("Enter");
      expect(await page.locator("#selection").isVisible()).toBe(false);
      expect(await page.locator("#apply").isDisabled()).toBe(true);
      expect.soft(await instructions.textContent()).toContain(manual);
      const rectangle = { x: 20, y: 10, width: 420, height: 200 };
      await enterArea(page, rectangle);
      await page.locator("#apply").press("Enter");
      expect(await decision).toEqual({ type: "crop", digest, rectangle });
    }
  } finally {
    await browser.close();
  }
});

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
    // A redundant edit must preserve the accepted mask until the person actively returns to it.
    const before = await page.locator("#preview").evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
    await addMask(page);
    await page.getByText(/made no change/).waitFor();
    expect(await share.isDisabled()).toBe(true);
    const keep = page.getByRole("button", { name: "Keep previous image" });
    await keep.evaluate((button) => (button as HTMLButtonElement).click());
    expect(await share.isDisabled()).toBe(true);
    await keep.press("Enter");
    await keep.waitFor({ state: "detached" });
    await page.locator("#share:enabled").waitFor();
    expect(await page.locator("#preview").evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())).toBe(before);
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

    const canceled = reviewDashboardCapture(page, frame, { signal, language: "vi", destination, preferWithoutSidebar: true });
    await page.getByText(/Ứng dụng có quyền truy cập/).waitFor();
    expect(await page.locator("#instructions").textContent()).toContain("Chưa xác định được thanh bên");
    expect(await page.locator("#sidebar, #share, #save").count()).toBe(0);
    expect(await page.locator("#selection").isVisible()).toBe(false);
    const crop = page.getByRole("button", { name: "Cắt ảnh", exact: true });
    await crop.press("Enter");
    const apply = page.getByRole("button", { name: "Áp dụng cắt ảnh" });
    await enterArea(page, { x: 100, y: 110, width: 1181, height: 200 });
    expect(await apply.isDisabled()).toBe(true);
    await page.locator("#width").fill("120.5");
    expect(await apply.isDisabled()).toBe(true);
    await page.locator("#width").fill("120");
    await apply.press("Enter");
    await page.getByText(/Hãy chọn vùng khác có chi tiết/).waitFor();
    expect(await page.locator("#share").count()).toBe(0);
    await crop.press("Enter");
    await enterArea(page, { x: 20, y: 10, width: 420, height: 200 });
    await apply.press("Enter");
    await page.getByRole("button", { name: "Hoàn tác cắt ảnh" }).waitFor();
    expect(await page.locator("#share").count()).toBe(0);
    await addMask(page);
    await page.getByRole("button", { name: "Chia sẻ bản xem trước với cuộc trò chuyện này" }).waitFor();
    await page.keyboard.press("Escape");
    expect(await canceled).toBeUndefined();
    expect(requests).toBe(0);
  } finally {
    await browser.close();
  }
}, 40_000);
