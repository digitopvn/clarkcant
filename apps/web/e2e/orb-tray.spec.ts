import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { closePageAfterEach } from "./close-page.ts";
import { openApp, openDesktop as openDesktopIn, png, setNodeLanguage } from "./desktop-harness.ts";
import { gateVoice, names, openOrb, orb, rows, said, tray } from "./orb-harness.ts";

/**
 * The context tray on the Orb, with the chat closed.
 *
 * Real: Chromium with its fake microphone, the page, its socket to a real node, what the node reads out of a sentence, and
 * the desktop service that holds what was brought in. Played: the operating system's selection, and which words the voice
 * provider heard. Each sentence is one second of sound let through on purpose, so two never race.
 */

let folder: string;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "orb-tray-e2e-"));
});
test.afterEach(async ({ page }) => {
  rmSync(folder, { recursive: true, force: true });
  await setNodeLanguage(page, "vi");
});
closePageAfterEach();

const openDesktop = (page: Page, options?: Parameters<typeof openDesktopIn>[2]) =>
  openDesktopIn(page, folder, { grants: ["read", "storage", "export"], locale: "vi", ...options });

/** Four screenshots selected in the file manager. */
function screenshots(): string[] {
  return [1, 2, 3, 4].map((number) => {
    const path = join(folder, `anh-${String(number)}.png`);
    writeFileSync(path, png(24 + number, 16, 60 + number * 30));
    return path;
  });
}

test("what was selected is on the Orb with its count and source, and one press and one sentence send it", async ({ page }) => {
  const voice = await gateVoice(page);
  const { world } = await openDesktop(page);
  const files = screenshots();
  world.selection = { ok: true, source: { app: "Files" }, files, folders: 0, virtual: 0, text: "" };
  await voice.script("Xin chào");
  await openOrb(page);
  // Nothing is looked at before the summon key, and an empty tray is not drawn.
  await expect(tray(page)).toHaveCount(0);
  expect(world.looked).toBe(0);

  world.pressed?.();
  await expect(tray(page)).toHaveAttribute("data-orb-tray", "4");
  await expect(page.locator("[data-tray-heading]")).toHaveText("4 mục từ Files");
  await expect(rows(page, "suggested")).toHaveCount(4);
  await expect(rows(page).first()).toContainText("Chưa gửi");
  await expect(orb(page)).not.toContainText(folder);
  await expect(page.locator("[data-voice-state]").first()).toHaveAttribute("data-voice-state", "listening");

  const uploads: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/attachments")) uploads.push(request.url()); });
  // A sentence said before anything is attached goes without them.
  voice.speak();
  await expect(page.locator("[data-voice-transcript-agent]")).toBeVisible({ timeout: 20_000 });
  expect(uploads).toEqual([]);

  await voice.script("Mấy ảnh này có gì");
  await page.locator("[data-tray-talk]").press("Enter");
  await expect(rows(page, "attached")).toHaveCount(4);
  await expect(rows(page, "suggested")).toHaveCount(0);
  await expect(page.locator("[data-tray-talking]")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  expect(uploads).toHaveLength(4);

  voice.speak();
  await expect(tray(page)).toHaveCount(0, { timeout: 20_000 });
  await page.locator("[data-voice-end]").click();
  await expect(page.locator('[data-role="user"]').last()).toContainText("Mấy ảnh này có gì");
  for (const number of [1, 2, 3, 4]) await expect(page.locator('[data-role="user"]').last()).toContainText(`anh-${String(number)}.png`);
});

test("taking one out, pinning and clearing come to the same tray by voice, by keyboard and by pointer", async ({ page }) => {
  const voice = await gateVoice(page);
  const { world } = await openDesktop(page);
  const files = screenshots();
  await openOrb(page);

  const ways = {
    voice: {
      remove: () => voice.sayOnTheOrb("bỏ ảnh thứ hai"),
      pin: () => voice.sayOnTheOrb("ghim ảnh thứ nhất"),
      clear: () => voice.sayOnTheOrb("xoá hết"),
    },
    keyboard: {
      remove: () => rows(page).nth(1).locator("[data-desk-remove]").press("Delete"),
      pin: () => rows(page).nth(0).locator("[data-tray-pin]").press("Enter"),
      clear: () => page.locator("[data-tray-clear]").press("Enter"),
    },
    pointer: {
      remove: () => rows(page).nth(1).locator("[data-desk-remove]").click(),
      pin: () => rows(page).nth(0).locator("[data-tray-pin]").click(),
      clear: () => page.locator("[data-tray-clear]").click(),
    },
  };
  for (const [name, way] of Object.entries(ways)) {
    await test.step(name, async () => {
      world.selection = { ok: true, source: { app: "Files" }, files, folders: 0, virtual: 0, text: "" };
      world.pressed?.();
      await expect(rows(page)).toHaveCount(4);
      await page.locator("[data-tray-talk]").click();
      await expect(rows(page, "attached")).toHaveCount(4);
      await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator("[data-tray-talking]")).toBeVisible();

      await way.remove();
      await expect(names(page)).toHaveText(["anh-1.png", "anh-3.png", "anh-4.png"], { timeout: 20_000 });
      await expect(said(page)).toContainText("Đã bỏ “anh-2.png” khỏi khay");
      if (name === "keyboard") await expect(rows(page).nth(1).locator("[data-desk-remove]")).toBeFocused();
      await way.pin();
      await expect(page.locator("[data-tray-pinned]")).toHaveCount(1, { timeout: 20_000 });
      await expect(rows(page).nth(0)).toContainText("Đã ghim");
      await way.clear();
      await expect(tray(page)).toHaveCount(0, { timeout: 20_000 });
      await expect(said(page)).toContainText("Đã bỏ 3 mục khỏi khay");
      // The files the person has are where they were.
      await expect(page.locator('[data-voice-state="listening"]')).toBeVisible();
    });
  }
  // What the node was told is a count and the ids of what is attached, never a name.
  const told = voice.frames.filter((frame) => frame["type"] === "tray");
  expect(told.at(-1)).toMatchObject({ type: "tray", version: 1, items: 0, attachmentIds: [] });
  expect(JSON.stringify(told)).not.toContain("anh-");
});

test("the number on a thing is what it is called by, and words that fit two things are asked about", async ({ page }) => {
  const voice = await gateVoice(page);
  const { world } = await openDesktop(page);
  const [first, second, third] = screenshots();
  const note = join(folder, "ghi-chu.txt");
  writeFileSync(note, "một dòng");
  world.selection = { ok: true, source: { app: "Files" }, files: [note, first!, second!, third!], folders: 0, virtual: 0, text: "" };
  await openOrb(page);
  world.pressed?.();
  await expect(names(page)).toHaveText(["ghi-chu.txt", "anh-1.png", "anh-2.png", "anh-3.png"]);
  await expect(page.locator("[data-tray-number]")).toHaveText(["1", "2", "3", "4"]);

  // Two pictures it could be: the one with a 2 on it, and the second of the pictures. Nothing is taken out for a guess.
  await voice.sayOnTheOrb("bỏ ảnh thứ hai");
  await expect(said(page)).toContainText("mục 2 “anh-1.png” hoặc mục 3 “anh-2.png”", { timeout: 20_000 });
  await expect(said(page)).toContainText("Hãy nói “bỏ mục 2” hoặc “bỏ mục 3”");
  await expect(rows(page)).toHaveCount(4);
  await voice.sayOnTheOrb("bỏ mục 3");
  await expect(names(page)).toHaveText(["ghi-chu.txt", "anh-1.png", "anh-3.png"], { timeout: 20_000 });
  // The one with a 2 on it, though it is the first of the pictures.
  await voice.sayOnTheOrb("bỏ ảnh 2");
  await expect(names(page)).toHaveText(["ghi-chu.txt", "anh-3.png"], { timeout: 20_000 });
  await expect(said(page)).toContainText("Đã bỏ “anh-1.png” khỏi khay");
});

test("several things go out of the tray in one sentence, spoken or typed, and none when a number is not there", async ({ page }) => {
  const voice = await gateVoice(page);
  const { world } = await openDesktop(page);
  const files = screenshots();
  world.selection = { ok: true, source: { app: "Files" }, files, folders: 0, virtual: 0, text: "" };
  await openOrb(page);
  world.pressed?.();
  await expect(rows(page)).toHaveCount(4);

  await voice.sayOnTheOrb("bỏ ảnh 2 và 9");
  await expect(orb(page)).toContainText("Trong khay có 4 mục nên tui chưa đổi gì", { timeout: 20_000 });
  await expect(rows(page)).toHaveCount(4);
  await voice.sayOnTheOrb("bỏ ảnh 2 và 3");
  await expect(names(page)).toHaveText(["anh-1.png", "anh-4.png"], { timeout: 20_000 });
  await expect(said(page)).toContainText("Đã bỏ 2 mục khỏi khay. Các tệp gốc vẫn nguyên.");
  await voice.sayOnTheOrb("bỏ hết trừ ảnh đầu");
  await expect(names(page)).toHaveText(["anh-1.png"], { timeout: 20_000 });

  // The four are brought in once more, beside the one that stayed.
  world.pressed?.();
  await expect(rows(page)).toHaveCount(5);
  await page.locator("[data-voice-end]").click();
  await expect(orb(page)).toHaveCount(0);
  await page.locator("textarea").first().fill("bỏ hai ảnh cuối");
  await page.locator("textarea").first().press("Enter");
  await expect(rows(page)).toHaveCount(3, { timeout: 20_000 });
  await expect(page.locator('[data-role="assistant"]').last()).toContainText("bỏ 2 ảnh cuối khỏi khay");
});

test("a thing that changed or ran out of time is refused when it is used, and the tray says what to do", async ({ page }) => {
  const { world } = await openDesktop(page, { ttlMs: 6_000 });
  const files = screenshots();
  world.selection = { ok: true, source: { app: "Files" }, files: files.slice(0, 1), folders: 0, virtual: 0, text: "" };
  await openOrb(page);
  world.pressed?.();
  await expect(rows(page, "suggested")).toHaveCount(1);
  writeFileSync(files[0]!, png(60, 60, 10));
  await page.locator("[data-tray-talk]").click();
  await expect(orb(page).locator('[data-desk-refused="SOURCE_CHANGED"]')).toContainText("Hãy đưa vào lại");
  await expect(rows(page, "attached")).toHaveCount(0);

  // Brought in again and left alone: gone when its time is up, without a press.
  world.pressed?.();
  await expect(rows(page, "suggested")).toHaveCount(1);
  await expect(tray(page)).toHaveCount(0, { timeout: 15_000 });
});

test("many files refused at once are one sentence with the reasons, and their names are there to open", async ({ page }) => {
  await openApp(page, "vi");
  const drop = (target: string) =>
    page.locator(target).evaluate((element, bytes) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], "anh.png", { type: "image/png" }));
      for (let index = 1; index < 200; index += 1) transfer.items.add(new File(["MZ"], `cai-${String(index)}.exe`, { type: "application/x-msdownload" }));
      element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
    }, [...png(20, 20, 30)]);
  const refused = (place: string) => page.locator(`${place} [data-refused-files]`);

  await drop("[data-composer-drop]");
  const above = refused("[data-attachment-chips]");
  await expect(above.locator("[data-refused-count]")).toHaveText("199 tệp chưa đính kèm được.");
  await expect(page.locator("[data-attachment-chip]")).toHaveCount(1);
  // Seven could have gone with the message and are of the wrong type. The others are past what a message carries.
  await expect(above.locator("summary")).toHaveText(["7 tệp: loại tệp này không được nhận", "192 tệp: một tin nhắn chỉ mang được 8 tệp"]);
  await expect(above.getByText("cai-1.exe", { exact: true })).toBeHidden();
  await above.locator("summary").first().press("Enter");
  await expect(above.getByText("cai-1.exe", { exact: true })).toBeVisible();
  expect((await above.boundingBox())!.height).toBeLessThan(400);
  await page.screenshot({ path: join(folder, "refused-composer.png") });
  await above.locator("[data-refused-dismiss]").press("Enter");
  await expect(above).toHaveCount(0);
  await expect(page.locator("[data-composer]")).toBeFocused();
  await expect(page.locator("[data-attachment-chip]")).toHaveCount(1);
  await page.locator("[data-attachment-remove]").click();

  await openOrb(page);
  await drop(".cc-voice");
  const orbRefused = refused(".cc-orb-tray-wrap");
  await expect(orbRefused.locator("[data-refused-count]")).toHaveText("199 tệp chưa đính kèm được.");
  await expect(rows(page)).toHaveCount(1);
  await expect(page.locator("[data-tray-heading]")).toHaveText("1 mục");
  await orbRefused.locator("[data-refused-dismiss]").press("Enter");
  await expect(orbRefused).toHaveCount(0);
  await expect(page.locator("[data-tray-ways]")).toBeFocused();
  await expect(rows(page)).toHaveCount(1);
});

/** Drop a picture on the Orb, or paste it there. */
const give = (page: Page, way: "drop" | "paste", name: string) =>
  page.locator(".cc-voice").evaluate((element, [kind, filename, bytes]) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes as number[])], filename as string, { type: "image/png" }));
    element.dispatchEvent(kind === "drop"
      ? new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true })
      : new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, [way, name, [...png(20, 20, way === "drop" ? 30 : 90)]] as const);

test("a file added while Clark was already listening is named with the others once the sentence has gone", async ({ page }) => {
  const voice = await gateVoice(page);
  await openApp(page, "vi");
  await openOrb(page);
  await give(page, "drop", "truoc.png");
  await expect(rows(page, "attached")).toHaveCount(1);
  await voice.script("Hai ảnh này có gì");
  await page.locator("[data-tray-talk]").click();
  await expect(page.locator("[data-tray-talking]")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  await give(page, "paste", "sau.png");
  await expect(page.locator('[data-voice-attachments="pending"]')).toContainText("sau.png");
  voice.speak();
  const used = page.locator('[data-voice-attachments="used"]');
  await expect(used.locator("bdi")).toHaveText("truoc.png, sau.png", { timeout: 20_000 });
});

test("in a browser the Orb takes a dropped, a pasted and a picked file, and says why there is no more", async ({ page }) => {
  await openApp(page, "vi");
  await openOrb(page);
  await expect(tray(page)).toHaveCount(0);
  await page.locator("[data-tray-ways]").press("Enter");
  await expect(page.locator("[data-tray-browser-only]")).toContainText("ứng dụng Clark trên máy");
  await expect(page.locator("[data-tray-browser-only]")).toContainText("Bạn đang mở Clark trong trình duyệt");
  await expect(orb(page).locator("[data-desk-selection], [data-desk-files], [data-desk-screenshots], [data-desk-area], [data-desk-targets]")).toHaveCount(0);

  await give(page, "drop", "tha.png");
  await expect(rows(page, "attached").filter({ hasText: "tha.png" })).toContainText("được thả vào");
  await give(page, "paste", "dan.png");
  await expect(rows(page, "attached").filter({ hasText: "dan.png" })).toContainText("được dán vào");
  const chooser = page.waitForEvent("filechooser");
  await page.locator("[data-tray-pick]").press("Enter");
  await (await chooser).setFiles({ name: "chon.png", mimeType: "image/png", buffer: png(20, 20, 200) });
  await expect(rows(page, "attached").filter({ hasText: "chon.png" })).toContainText("chọn từ tệp");
  await expect(page.locator("[data-tray-heading]")).toHaveText("3 mục");
  // An ordinary microphone was open all along. These go with a sentence only once the person says so.
  await expect(page.locator("[data-tray-talk]")).toHaveText("Nói về 3 mục này");
});

for (const [width, height] of [[1280, 800], [390, 844], [640, 400]] as const) {
  test(`with four pictures in the tray, what is said and Clark's answer are on a ${String(width)} by ${String(height)} screen`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const voice = await gateVoice(page);
    await openApp(page);
    await openOrb(page);
    await page.locator("[data-attachment-input]").setInputFiles(
      await Promise.all([1, 2, 3, 4].map(async (number) => ({ name: `anh-${String(number)}.png`, mimeType: "image/png", buffer: png(20, 20, number * 50) }))),
    );
    await expect(rows(page, "attached")).toHaveCount(4, { timeout: 20_000 });
    /** A page still holds a line that its controls cover, so its place on the screen is measured. */
    const onScreen = (line: string) => page.locator(line).evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      const body = element.closest(".cc-voice-body")!.getBoundingClientRect();
      return top >= body.top - 1 && bottom <= body.bottom + 1;
    });
    const line = (role: "user" | "assistant", text: string, final: boolean) => voice.fromNode(JSON.stringify({ type: "transcript", role, text, final }));
    line("user", "Bốn ảnh này chụp ở đâu?", true);
    await expect.poll(() => onScreen("[data-voice-transcript]")).toBe(true);
    line("assistant", "Cả bốn ảnh", false);
    line("assistant", "Cả bốn ảnh đều chụp ở bến Bạch Đằng, ".repeat(4), false);
    await expect.poll(() => onScreen("[data-voice-transcript-agent]")).toBe(true);

    // Whoever goes back up to the tray while the answer is still being written stays there.
    await page.locator(".cc-voice-body").evaluate((body) => { body.scrollTop = 0; });
    await page.waitForTimeout(100);
    line("assistant", "Cả bốn ảnh đều chụp ở bến Bạch Đằng, ".repeat(5), true);
    await expect(page.locator("[data-voice-transcript-agent]")).toHaveText("Cả bốn ảnh đều chụp ở bến Bạch Đằng, ".repeat(5).trim());
    expect(await page.locator(".cc-voice-body").evaluate((body) => body.scrollTop)).toBe(0);
  });
}

/** The tray's pictures are decoded on the page, which a busy machine does late. Here they wait until the test lets them. */
async function holdPictures(page: Page): Promise<() => Promise<void>> {
  await page.addInitScript(() => {
    const decode = window.createImageBitmap.bind(window) as (source: ImageBitmapSource) => Promise<ImageBitmap>;
    const held = new Promise<void>((resolve) => { Object.assign(window, { releasePictures: resolve }); });
    window.createImageBitmap = async (source: ImageBitmapSource) => {
      await held;
      return decode(source);
    };
  });
  return () => page.evaluate(() => (window as unknown as { releasePictures: () => void }).releasePictures());
}

async function answerUnderFourPictures(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  const voice = await gateVoice(page);
  await openApp(page);
  await openOrb(page);
  await page.locator("[data-attachment-input]").setInputFiles(
    await Promise.all([1, 2, 3, 4].map(async (number) => ({ name: `anh-${String(number)}.png`, mimeType: "image/png", buffer: png(20, 20, number * 50) }))),
  );
  await expect(rows(page, "attached")).toHaveCount(4, { timeout: 20_000 });
  const line = (role: "user" | "assistant", text: string, final: boolean) => voice.fromNode(JSON.stringify({ type: "transcript", role, text, final }));
  const onScreen = () => page.locator("[data-voice-transcript-agent]").evaluate((element) => {
    const body = element.closest(".cc-voice-body")!.getBoundingClientRect();
    return element.getBoundingClientRect().bottom <= body.bottom + 1;
  });
  return { line, onScreen };
}

test("a picture drawn late takes the room kept for it, and the answer stays on the screen", async ({ page }) => {
  const releasePictures = await holdPictures(page);
  const { line, onScreen } = await answerUnderFourPictures(page);
  line("user", "Bốn ảnh này chụp ở đâu?", true);
  line("assistant", "Cả bốn ảnh đều chụp ở bến Bạch Đằng, ".repeat(4), true);
  await expect.poll(onScreen).toBe(true);
  const trayHeight = () => tray(page).evaluate((element) => element.getBoundingClientRect().height);
  const before = await trayHeight();

  await releasePictures();
  await expect(tray(page).locator("img.cc-chip-preview")).toHaveCount(4);
  expect(await trayHeight()).toBe(before);
  expect(await onScreen()).toBe(true);
});

/** A browser reports a scroll on its next frame. The answer is made longer before the report of its own scroll arrives. */
async function lengthenAfterOwnScroll(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function grow(this: Element, options?: boolean | ScrollIntoViewOptions) {
      scroll.call(this, options);
      if (!this.matches("[data-voice-transcript-agent]")) return;
      Element.prototype.scrollIntoView = scroll;
      (this as HTMLElement).style.paddingBottom = "40px";
    };
  });
}

test("words drawn between the Orb's own scroll and its report do not stop the answer being followed", async ({ page }) => {
  const { line, onScreen } = await answerUnderFourPictures(page);
  await expect(tray(page).locator("img.cc-chip-preview")).toHaveCount(4);
  line("user", "Bốn ảnh này chụp ở đâu?", true);
  await expect(page.locator("[data-voice-transcript]")).toBeVisible();
  await lengthenAfterOwnScroll(page);
  line("assistant", "Cả bốn ảnh", false);
  await expect.poll(() => page.locator("[data-voice-transcript-agent]").evaluate((element) => (element as HTMLElement).style.paddingBottom)).toBe("40px");
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  line("assistant", "Cả bốn ảnh đều chụp ở bến Bạch Đằng, ".repeat(5), true);
  await expect.poll(onScreen).toBe(true);
});

test("an answer that begins after the person went back up is followed from its start", async ({ page }) => {
  const { line, onScreen } = await answerUnderFourPictures(page);
  await expect(tray(page).locator("img.cc-chip-preview")).toHaveCount(4);
  const frames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  line("user", "Bốn ảnh này chụp ở đâu?", true);
  line("assistant", "Cả bốn ảnh đều chụp ở bến Bạch Đằng, ".repeat(4), true);
  await expect.poll(onScreen).toBe(true);
  // Back up to the tray, away from that answer, before Clark begins another one.
  await page.locator(".cc-voice-body").evaluate((body) => { body.scrollTop = 0; });
  await frames();
  expect(await onScreen()).toBe(false);
  await lengthenAfterOwnScroll(page);
  line("assistant", "Tất cả", false);
  await expect.poll(() => page.locator("[data-voice-transcript-agent]").evaluate((element) => (element as HTMLElement).style.paddingBottom)).toBe("40px");
  await frames();
  line("assistant", "Tất cả đều chụp buổi chiều, ".repeat(5), true);
  await expect(page.locator("[data-voice-transcript-agent]")).toContainText("buổi chiều");
  await expect.poll(onScreen).toBe(true);
});

test("pictures of the tray that are drawn after Clark's answer do not push it off the screen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  // The small pictures are held back until the answer is on the screen: how long drawing them takes is the machine's.
  await page.addInitScript(() => {
    const held: (() => void)[] = [];
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      held.push(() => toBlob.call(this, done, type, quality));
    };
    Object.assign(window, { drawPictures: () => held.splice(0).forEach((draw) => draw()) });
  });
  const voice = await gateVoice(page);
  await openApp(page);
  await openOrb(page);
  await page.locator("[data-attachment-input]").setInputFiles(
    await Promise.all([1, 2, 3, 4].map(async (number) => ({ name: `anh-${String(number)}.png`, mimeType: "image/png", buffer: png(20, 20, number * 50) }))),
  );
  await expect(rows(page, "attached")).toHaveCount(4, { timeout: 20_000 });
  // Until it is drawn, a picture is an empty span of the same size, so only an image counts.
  const pictures = page.locator("[data-tray-row] img.cc-chip-preview");
  await expect(pictures).toHaveCount(0);
  const onScreen = () => page.locator("[data-voice-transcript-agent]").evaluate((element) =>
    element.getBoundingClientRect().bottom <= element.closest(".cc-voice-body")!.getBoundingClientRect().bottom + 1);
  voice.fromNode(JSON.stringify({ type: "transcript", role: "user", text: "Bốn ảnh này chụp ở đâu?", final: true }));
  voice.fromNode(JSON.stringify({ type: "transcript", role: "assistant", text: "Cả bốn ảnh đều chụp ở bến Bạch Đằng, ".repeat(4), final: true }));
  await expect.poll(onScreen).toBe(true);

  await page.evaluate(() => (window as unknown as { drawPictures: () => void }).drawPictures());
  await expect(pictures).toHaveCount(4);
  await expect.poll(onScreen).toBe(true);
});

