import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { openApp, openDesktop as openDesktopIn, png, setNodeLanguage } from "./desktop-harness.ts";
import { gateVoice, hide, names, openOrb, rows, said, tray, watchSound, asked, hearing } from "./orb-harness.ts";

/**
 * What the Orb and its tray do when something comes later than the person's next move: an upload that ends after the Orb
 * was closed, a file that was read after it was taken out, a list that changed while a sentence was being said.
 */

let folder: string;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "orb-late-e2e-"));
});
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  rmSync(folder, { recursive: true, force: true });
  await setNodeLanguage(page, "vi");
});

const openDesktop = (page: Page) => openDesktopIn(page, folder, { grants: ["read", "storage", "export"], locale: "vi" });

function screenshots(): string[] {
  return [1, 2, 3, 4].map((number) => {
    const path = join(folder, `anh-${String(number)}.png`);
    writeFileSync(path, png(24 + number, 16, 60 + number * 30));
    return path;
  });
}

const select = (world: Awaited<ReturnType<typeof openDesktop>>["world"], files: string[]): void => {
  world.selection = { ok: true, source: { app: "Files" }, files, folders: 0, virtual: 0, text: "" };
  world.pressed?.();
};

/** Holds every upload until the returned call, and counts them. */
async function holdUploads(page: Page): Promise<{ sent: () => number; letGo: () => void }> {
  let letGo = (): void => undefined;
  let sent = 0;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  await page.route("**/attachments", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent += 1;
    await held;
    return route.fallback();
  });
  return { sent: () => sent, letGo };
}

test("closing the Orb while its things are still being attached opens no microphone when they arrive", async ({ page }) => {
  await watchSound(page);
  await gateVoice(page);
  const { world } = await openDesktop(page);
  const uploads = await holdUploads(page);
  await openOrb(page);
  select(world, screenshots());
  await expect(rows(page, "suggested")).toHaveCount(4);
  await page.locator("[data-tray-talk]").click();
  await expect.poll(uploads.sent).toBe(1);
  await page.locator("[data-voice-end]").click();
  await expect(page.locator(".cc-voice-scrim")).toHaveCount(0);
  const before = await asked(page);
  uploads.letGo();
  await expect(page.locator("[data-attachment-pin]")).toHaveCount(4, { timeout: 15_000 });
  await page.waitForTimeout(1_500);
  expect(await asked(page)).toBe(before);
  expect(await hearing(page)).toBe(false);
  await expect(page.locator(".cc-voice-scrim")).toHaveCount(0);
});

test("a window hidden while the Orb opens, or while its things are being attached, does not listen", async ({ page }) => {
  await watchSound(page);
  await gateVoice(page);
  const { world } = await openDesktop(page);
  const uploads = await holdUploads(page);
  await page.locator('button[data-voice-open="true"]').click();
  await hide(page, true);
  await expect.poll(() => asked(page), { timeout: 15_000 }).toBe(1);
  await expect(page.locator("[data-voice-mute]")).toHaveAttribute("data-muted", "true");
  expect(await hearing(page)).toBe(false);
  await hide(page, false);
  await expect(page.locator(".cc-voice-scrim")).toContainText("Micro đã tắt khi cửa sổ bị ẩn");
  expect(await hearing(page)).toBe(false);
  await page.locator("[data-voice-mute]").click();
  await expect.poll(() => hearing(page)).toBe(true);

  select(world, screenshots());
  await expect(rows(page, "suggested")).toHaveCount(4);
  await page.locator("[data-tray-talk]").click();
  await expect.poll(uploads.sent).toBe(1);
  await hide(page, true);
  await expect.poll(() => hearing(page)).toBe(false);
  uploads.letGo();
  await expect(rows(page, "attached").filter({ hasText: "Sẽ gửi kèm" })).toHaveCount(4, { timeout: 15_000 });
  await page.waitForTimeout(1_500);
  expect(await hearing(page)).toBe(false);
  expect(await asked(page)).toBe(1);
  // The things are still there, and one press asks again.
  await hide(page, false);
  await page.locator("[data-tray-talk]").click();
  await expect.poll(() => asked(page), { timeout: 15_000 }).toBe(2);
  await page.locator("[data-voice-end]").click();
});

test("a thing taken out while it is being read is not attached after all, and a second press attaches it once", async ({ page }) => {
  await gateVoice(page);
  const { world, context } = await openDesktop(page);
  const uploads = await holdUploads(page);
  uploads.letGo();
  await openOrb(page);
  select(world, screenshots());
  await expect(rows(page, "suggested")).toHaveCount(4);
  const read = context.attach.bind(context);
  let letGo = (): void => undefined;
  let reading = 0;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  (context as { attach: unknown }).attach = async (handle: string) => {
    const answer = await read(handle as never);
    reading += 1;
    if (reading > 1) await held;
    return answer;
  };
  await page.locator("[data-tray-talk]").click();
  await expect.poll(() => reading).toBe(2);
  // The first has been read already, the second is being read.
  await rows(page).nth(0).locator("[data-desk-remove]").click();
  await expect(names(page)).toHaveText(["anh-2.png", "anh-3.png", "anh-4.png"]);
  await rows(page).nth(1).locator("[data-desk-attach]").click();
  letGo();
  await expect(rows(page, "attached")).toHaveCount(3, { timeout: 15_000 });
  await page.waitForTimeout(500);
  await expect(names(page)).toHaveText(["anh-2.png", "anh-3.png", "anh-4.png"]);
  expect(uploads.sent()).toBe(3);
  await page.locator("[data-voice-end]").click();
});

test("what was said about the second picture is about the one that was second when it was said", async ({ page }) => {
  const voice = await gateVoice(page);
  const { world } = await openDesktop(page);
  await openOrb(page);
  select(world, screenshots());
  await expect(rows(page)).toHaveCount(4);
  const sayWhile = async (words: string, change: () => Promise<void>): Promise<void> => {
    await page.locator("[data-voice-end]").click();
    await voice.script(words);
    await openOrb(page);
    voice.speak("half");
    // The first half has reached the node before the list changes.
    await page.waitForTimeout(800);
    await change();
    voice.speak("half");
  };

  // The list moves up while the sentence is being said. The second one is still the one they were looking at.
  await sayWhile("bỏ ảnh thứ hai", async () => {
    await rows(page).nth(0).locator("[data-desk-remove]").click();
    await expect(names(page)).toHaveText(["anh-2.png", "anh-3.png", "anh-4.png"]);
  });
  await expect(names(page)).toHaveText(["anh-3.png", "anh-4.png"], { timeout: 20_000 });
  await expect(said(page)).toContainText("Đã bỏ “anh-2.png”");

  // The one they meant is gone by then. Nothing moves up to be taken for it.
  await sayWhile("bỏ ảnh thứ nhất", async () => {
    await rows(page).nth(0).locator("[data-desk-remove]").click();
    await expect(names(page)).toHaveText(["anh-4.png"]);
  });
  await expect(said(page)).toContainText("Khay đã thay đổi trong lúc đó", { timeout: 20_000 });
  await expect(names(page)).toHaveText(["anh-4.png"]);
  await page.locator("[data-voice-end]").click();
});

test("a file added to a conversation about the tray goes with one sentence and not with the next", async ({ page }) => {
  const voice = await gateVoice(page);
  await openApp(page, "vi");
  await openOrb(page);
  const drop = (name: string, shade: number) =>
    page.locator(".cc-voice").evaluate((element, [filename, bytes]) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes as number[])], filename as string, { type: "image/png" }));
      element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
    }, [name, [...png(20, 20, shade)]] as const);
  await drop("mot.png", 30);
  await expect(rows(page, "attached")).toHaveCount(1);
  await voice.script("Hai ảnh này có gì");
  await page.locator("[data-tray-talk]").click();
  await expect(page.locator("[data-tray-talking]")).toBeVisible({ timeout: 15_000 });
  await drop("hai.png", 90);
  await expect(rows(page, "attached").filter({ hasText: "Sẽ gửi kèm" })).toHaveCount(2);
  await expect.poll(() => voice.frames.filter((frame) => frame["type"] === "tray").at(-1)?.["items"]).toBe(2);
  voice.speak();
  await expect(tray(page)).toHaveCount(0, { timeout: 20_000 });
  expect(voice.frames.filter((frame) => frame["type"] === "tray").at(-1)).toMatchObject({ items: 0, attachmentIds: [] });
  await page.locator("[data-voice-end]").click();
  await expect(page.locator('[data-role="user"]').last()).toContainText("mot.png");
  await expect(page.locator('[data-role="user"]').last()).toContainText("hai.png");
});
