import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { GATEWAY, openApp, openDesktop as openDesktopIn, png, setNodeLanguage, token } from "./desktop-harness.ts";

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

/** One second of 16 kHz PCM16, which the scripted recogniser hears as one sentence. */
const ONE_SENTENCE = 32_000;

interface Voice {
  /** What the next session opened hears when its first sentence comes. The scripted recogniser takes its words as it opens. */
  script: (words: string) => Promise<void>;
  /** Let one sentence through. */
  speak: () => void;
  /** Close the Orb, open it again and say this: a sentence on its own, with whatever the tray holds now. */
  sayOnTheOrb: (words: string) => Promise<void>;
  /** Every control frame the page sent. */
  frames: Record<string, unknown>[];
  fromNode: (frame: string) => void;
}

/** The microphone's sound stops at a gate that opens for one sentence. Set before the page is opened, whose sockets it stands in. */
async function gateVoice(page: Page): Promise<Voice> {
  let left = 0;
  const frames: Record<string, unknown>[] = [];
  let toPage: ((frame: string) => void) | undefined;
  await page.routeWebSocket((url) => url.pathname === "/voice", (socket) => {
    const server = socket.connectToServer();
    toPage = (frame) => socket.send(frame);
    socket.onMessage((frame) => {
      if (typeof frame === "string") {
        frames.push(JSON.parse(frame) as Record<string, unknown>);
        return server.send(frame);
      }
      if (left === 0) return;
      const heard = frame.subarray(0, left);
      left -= heard.byteLength;
      server.send(heard);
    });
  });
  const script = async (words: string): Promise<void> => {
    const answer = await page.request.post(`${GATEWAY}/voice-fixture/words`, { headers: { authorization: `Bearer ${token()}` }, data: { words } });
    expect(answer.status()).toBe(200);
  };
  const speak = (): void => {
    left = ONE_SENTENCE;
  };
  return {
    frames,
    fromNode: (frame) => toPage?.(frame),
    script,
    speak,
    sayOnTheOrb: async (words) => {
      await page.locator("[data-voice-end]").click();
      await script(words);
      await openOrb(page);
      speak();
    },
  };
}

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

async function openOrb(page: Page): Promise<void> {
  await page.locator('button[data-voice-open="true"]').click();
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
}

const orb = (page: Page) => page.locator(".cc-voice-scrim");
const tray = (page: Page) => page.locator("[data-orb-tray]");
const rows = (page: Page, state?: "attached" | "suggested") => page.locator(state === undefined ? "[data-tray-row]" : `[data-tray-row="${state}"]`);
const names = (page: Page) => rows(page).locator(".cc-desk-name > bdi");
const said = (page: Page) => page.locator("[data-desk-status]");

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

test("in a browser the Orb takes a dropped, a pasted and a picked file, and says why there is no more", async ({ page }) => {
  await openApp(page, "vi");
  await openOrb(page);
  await expect(tray(page)).toHaveCount(0);
  await page.locator("[data-tray-ways]").press("Enter");
  await expect(page.locator("[data-tray-browser-only]")).toContainText("ứng dụng Clark trên máy");
  await expect(page.locator("[data-tray-browser-only]")).toContainText("Bạn đang mở Clark trong trình duyệt");
  await expect(orb(page).locator("[data-desk-selection], [data-desk-files], [data-desk-screenshots], [data-desk-area], [data-desk-targets]")).toHaveCount(0);

  const give = (way: "drop" | "paste", name: string) =>
    page.locator(".cc-voice").evaluate((element, [kind, filename, bytes]) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes as number[])], filename as string, { type: "image/png" }));
      element.dispatchEvent(kind === "drop"
        ? new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true })
        : new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, [way, name, [...png(20, 20, way === "drop" ? 30 : 90)]] as const);
  await give("drop", "tha.png");
  await expect(rows(page, "attached").filter({ hasText: "tha.png" })).toContainText("được thả vào");
  await give("paste", "dan.png");
  await expect(rows(page, "attached").filter({ hasText: "dan.png" })).toContainText("được dán vào");
  const chooser = page.waitForEvent("filechooser");
  await page.locator("[data-tray-pick]").press("Enter");
  await (await chooser).setFiles({ name: "chon.png", mimeType: "image/png", buffer: png(20, 20, 200) });
  await expect(rows(page, "attached").filter({ hasText: "chon.png" })).toContainText("chọn từ tệp");
  await expect(page.locator("[data-tray-heading]")).toHaveText("3 mục");
  // An ordinary microphone was open all along. These go with a sentence only once the person says so.
  await expect(page.locator("[data-tray-talk]")).toHaveText("Nói về 3 mục này");
});
