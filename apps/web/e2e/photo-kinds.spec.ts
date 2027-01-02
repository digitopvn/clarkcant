import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { rgbaPng } from "../../runtime/src/test-support/fake-image-service.ts";

/** The kinds of picture people really have: a camera's JPEG on its side, a WebP saved from a page, and a phone's own format. */

const PORT = process.env.CC_E2E_NODE_PORT;
if (!PORT) throw new Error("Run the photo kinds journey through playwright.config.ts");

async function open(page: Page): Promise<void> {
  const { localToken } = JSON.parse(readFileSync(join(process.cwd(), ".data", "e2e", "identity.json"), "utf8")) as { localToken: string };
  await page.goto(`/?token=${localToken}&gateway=${encodeURIComponent(`http://127.0.0.1:${PORT}`)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

/** 600 by 400, red on its left half and blue on its right. */
async function halves(page: Page, mime: string): Promise<Buffer> {
  const encoded = await page.evaluate((type) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 600, height: 400 });
    const context = canvas.getContext("2d")!;
    for (const [at, color] of ["rgb(150, 40, 30)", "rgb(30, 60, 150)"].entries()) {
      context.fillStyle = color;
      context.fillRect(at * 300, 0, 300, 400);
    }
    return canvas.toDataURL(type, 0.95).split(",")[1]!;
  }, mime);
  return Buffer.from(encoded, "base64");
}

/** The same JPEG with the note a camera held on its side writes: turn it a quarter to the right to see it upright. */
function onItsSide(jpeg: Buffer): Buffer {
  const tiff = Buffer.from("49492a00080000000100120103000100000006000000000000000000", "hex");
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

async function attach(page: Page, name: string, mimeType: string, buffer: Buffer): Promise<void> {
  await page.locator("[data-attachment-input]").setInputFiles({ name, mimeType, buffer });
  await expect(page.locator(`[data-attachment-chip="${name}"]`)).toHaveAttribute("data-attachment-state", "ready");
}

async function type(page: Page, text: string): Promise<void> {
  await page.locator("[data-composer]").fill(text);
  await page.locator("[data-composer]").press("Enter");
}

const colorAt = (page: Page, x: number, y: number): Promise<number[]> => page.locator("[data-photo-preview]").evaluate(
  (canvas: HTMLCanvasElement, at) => [...canvas.getContext("2d")!.getImageData(Math.floor(at.x * canvas.width), Math.floor(at.y * canvas.height), 1, 1).data], { x, y },
);

test("a camera's photo is edited from a typed command, the right way up, and an image service can be set up for it too", async ({ page }) => {
  await open(page);
  const original = onItsSide(await halves(page, "image/jpeg"));
  await attach(page, "IMG_2041.jpg", "image/jpeg", original);
  await type(page, "Làm ảnh này sáng hơn một chút");

  const editor = page.locator("[data-photo-editor]");
  await expect(editor.locator("[data-photo-brightness]")).toHaveValue("5");
  await expect(editor).toContainText("400 × 600");
  await expect(page.locator('[data-role="user"]')).toHaveCount(0);
  // Upright, what was the left half is on top.
  const [top, bottom] = [await colorAt(page, 0.5, 0.1), await colorAt(page, 0.5, 0.9)];
  expect(top[0]!).toBeGreaterThan(top[2]!);
  expect(bottom[2]!).toBeGreaterThan(bottom[0]!);

  await editor.locator("[data-photo-remove]").click();
  await expect(editor.locator('[data-photo-service="no-key"]')).toContainText("Black Forest Labs");
  await editor.locator("[data-photo-cancel-mark]").click();
  // A computer from before copies does not say that it takes one. Nothing it would refuse is offered.
  await page.route("**/image-edits/provider*", async (route) => {
    const { copies: _copies, ...setup } = await (await route.fetch()).json() as Record<string, unknown>;
    await route.fulfill({ json: { ...setup, keySaved: true, allowed: true } });
  });
  await editor.locator("[data-photo-remove]").click();
  await expect(editor.locator('[data-photo-service="copy-first"]')).toContainText("Xuất bản sao PNG");
  await expect(editor.locator("[data-photo-service-send], [data-photo-service-allow]")).toHaveCount(0);
  await editor.locator("[data-photo-cancel-mark]").click();
  const [download] = await Promise.all([page.waitForEvent("download"), editor.locator("[data-photo-export]").click()]);
  expect(download.suggestedFilename()).toBe("IMG_2041-edited.png");
});

test("a picture saved from a page opens, and a moving one says why it does not", async ({ page }) => {
  await open(page);
  await attach(page, "bien.webp", "image/webp", await halves(page, "image/webp"));
  await type(page, "Make this picture darker");
  await expect(page.locator("[data-photo-editor] [data-photo-brightness]")).toHaveValue("-10");
  await page.keyboard.press("Escape");

  const moving = Buffer.alloc(30);
  moving.write("RIFF", 0, "latin1");
  moving.writeUInt32LE(22, 4);
  moving.write("WEBPVP8X", 8, "latin1");
  moving.writeUInt32LE(10, 16);
  moving[20] = 0x02;
  await attach(page, "dong.webp", "image/webp", moving);
  await page.locator('[data-attachment-chip="dong.webp"] [data-photo-edit]').click();
  await expect(page.locator("[data-photo-error]")).toContainText("WebP tĩnh");
});

test("a phone's own format is refused with the way to bring the picture anyway", async ({ page }) => {
  await open(page);
  await page.locator("[data-attachment-input]").setInputFiles({ name: "IMG_7.HEIC", mimeType: "", buffer: Buffer.from("ftypheic") });
  await expect(page.locator("[data-attachment-chip], [data-refused-files], .cc-tray").first()).toContainText("JPEG hoặc PNG");
});

test("a very small picture and one with clear parts keep their pixels through an edit", async ({ page }) => {
  await open(page);
  const pixels = new Uint8Array([200, 40, 30, 255, 10, 20, 30, 0]);
  await attach(page, "cham.png", "image/png", rgbaPng(2, 1, pixels));
  await type(page, "Tăng độ sáng của ảnh này thêm 20");
  await expect(page.locator("[data-photo-editor] [data-photo-brightness]")).toHaveValue("20");
  await expect.poll(() => colorAt(page, 0.1, 0.5)).toEqual([251, 91, 81, 255]);
  // Nothing appears where the picture was clear.
  expect((await colorAt(page, 0.9, 0.5))[3]).toBe(0);
});

test("a slider held down with a key is one change to take back", async ({ page }) => {
  await open(page);
  await attach(page, "bien.png", "image/png", await halves(page, "image/png"));
  await type(page, "Tăng độ sáng của ảnh này thêm 20");
  const brightness = page.locator("[data-photo-editor] [data-photo-brightness]");
  await brightness.focus();
  for (let step = 0; step < 6; step += 1) await page.keyboard.down("ArrowRight");
  await page.keyboard.up("ArrowRight");
  await expect(brightness).toHaveValue("26");
  await page.locator("[data-photo-undo]").click();
  await expect(brightness).toHaveValue("20");
});
