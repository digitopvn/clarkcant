import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { rgbaPng } from "../../runtime/src/test-support/fake-image-service.ts";
import { closePageAfterEach } from "./close-page.ts";
import { openDesktop } from "./desktop-harness.ts";
import { gateVoice, openOrb, orb, rows, tray, type Voice } from "./orb-harness.ts";
import { ORDINARY_USER, type OwnNode, startOwnNode } from "./own-node.ts";

/**
 * Four screenshots and one sentence said to the Orb become a README with them in it, and the chat is never opened.
 *
 * Real: the browser, the node, its reading of the sentence, the Git project, the draft in a copy of it and the preview.
 * Played: the operating system's selection, and which words the voice provider heard.
 */
const SENTENCE = "Thêm mấy ảnh này vào README của demo-app";
const README = "# demo-app\n\nMột dự án mẫu.\n\n## Cách dùng\n\nMở lên là chạy.\n";

let node: OwnNode;
let folder: string;
let project: string;
let files: { name: string; path: string; bytes: Buffer }[];

const git = (...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: project, encoding: "utf8", ...ORDINARY_USER });

/** A picture with something on it: two halves, whose shades no two of these pictures share. */
function screenshot(number: number): Buffer {
  const width = 96;
  const height = 60;
  const pixels = new Uint8Array(width * height * 4);
  for (let at = 0; at < width * height; at += 1) {
    pixels.set(at % width < width / 2 ? [30 * number, 90, 160, 255] : [240, 230 - 30 * number, 200, 255], at * 4);
  }
  return rgbaPng(width, height, pixels);
}

test.setTimeout(120_000);

test.beforeAll(async () => {
  node = await startOwnNode("readme", { CC_SESSION_FIXTURE: "0" }, ORDINARY_USER);
  const found = readdirSync(node.dataDir, { recursive: true, encoding: "utf8" }).find((path) => /(?:^|[\\/])demo-app$/u.test(path));
  project = join(node.dataDir, found ?? "missing");
  writeFileSync(join(project, "README.md"), README);
  git("init", "--initial-branch=main");
  git("add", ".");
  git("commit", "-m", "Start");
});
test.afterAll(() => node.stop());

test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "orb-readme-"));
  files = [1, 2, 3, 4].map((number) => {
    const name = `Screenshot ${String(number)}.png`;
    const bytes = screenshot(number);
    writeFileSync(join(folder, name), bytes);
    return { name, path: join(folder, name), bytes };
  });
});
test.afterEach(() => rmSync(folder, { recursive: true, force: true }));
closePageAfterEach();

const microphone = (page: Page): Promise<Voice> => gateVoice(page, () => ({ origin: node.origin, token: node.localToken }));

async function openOwn(page: Page): Promise<void> {
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  const start = page.locator("[data-onboarding-start]");
  await expect(start.or(page.locator("[data-composer]"))).toBeVisible({ timeout: 20_000 });
  if (await start.isVisible()) await start.click();
  await expect(page.locator("[data-composer]")).toBeVisible();
}

type Press = (target: Locator) => Promise<void>;
const byPointer: Press = (target) => target.click();
/** Only Tab, to where it leads from here, and Enter. Nothing on the way may keep the focus. */
const byKeyboard: Press = async (target) => {
  await expect(target).toBeVisible();
  for (let step = 0; step < 80 && !(await target.evaluate((element) => element === document.activeElement)); step += 1) await target.page().keyboard.press("Tab");
  await expect(target).toBeFocused();
  await target.page().keyboard.press("Enter");
};

/** From four things on the tray to the README with them in it, by one press and one sentence, and nothing left changed. */
async function askForReadme(page: Page, voice: Voice, press: Press = byPointer): Promise<void> {
  const shown: string[] = [];
  await voice.script(SENTENCE);
  await press(page.locator("[data-tray-talk]"));
  await expect(rows(page, "attached")).toHaveCount(4);
  await expect(page.locator("[data-tray-talking]")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  shown.push(await orb(page).innerText());
  voice.speak();
  await expect(page.locator("[data-voice-transcript-agent]")).toContainText("demo-app", { timeout: 40_000 });
  shown.push(await orb(page).innerText());

  const answer = orb(page).getByRole("region", { name: "Clark vừa trả lời" });
  await expect(answer.locator("[data-readme-review]")).toBeVisible({ timeout: 40_000 });
  await press(answer.locator("[data-readme-review]"));
  // The tray went with the sentence, and an empty one is not drawn.
  await expect(tray(page)).toHaveCount(0);
  await press(answer.locator("[data-readme-preview]"));
  await expect(answer.locator(".cc-readme-preview img").first()).toBeVisible({ timeout: 40_000 });
  shown.push(await orb(page).innerText());
  for (const text of shown) {
    expect(text).not.toContain(folder);
    expect(text).not.toContain(node.dataDir);
  }
  // What was selected and the project's own copy are as they were. The draft is somewhere of its own.
  for (const { path, bytes } of files) expect(readFileSync(path).equals(bytes)).toBe(true);
  expect(readFileSync(join(project, "README.md"), "utf8")).toBe(README);
  expect(git("status", "--porcelain")).toBe("");
}

const desktop = (page: Page) => openDesktop(page, folder, { grants: ["read", "storage", "export"], locale: "vi", open: () => openOwn(page) });

/** Put the four pictures on the Orb the way a browser hands over what was dropped or pasted. */
const give = (page: Page, way: "drop" | "paste") =>
  page.locator(".cc-voice").evaluate((element, [kind, pictures]) => {
    const transfer = new DataTransfer();
    for (const { name, bytes } of pictures) transfer.items.add(new File([new Uint8Array(bytes)], name, { type: "image/png" }));
    element.dispatchEvent(kind === "drop"
      ? new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true })
      : new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, [way, files.map(({ name, bytes }) => ({ name, bytes: [...bytes] }))] as const);

test("four screenshots selected on the desktop and one sentence become a README preview, with the chat closed", async ({ page }) => {
  const voice = await microphone(page);
  const { world } = await desktop(page);
  world.selection = { ok: true, source: { app: "Files" }, files: files.map(({ path }) => path), folders: 0, virtual: 0, text: "" };
  await openOrb(page);
  world.pressed?.();
  await expect(tray(page)).toHaveAttribute("data-orb-tray", "4");
  await expect(page.locator("[data-tray-heading]")).toHaveText("4 mục từ Files");
  await askForReadme(page, voice);
});

test("four pictures dropped on the Orb in a browser become the same README preview", async ({ page }) => {
  const voice = await microphone(page);
  await page.addInitScript(() => localStorage.setItem("cc.locale", "vi"));
  await openOwn(page);
  await openOrb(page);
  await give(page, "drop");
  await expect(rows(page, "attached")).toHaveCount(4);
  await askForReadme(page, voice);
});

test("four pictures pasted on the Orb become the same README preview, and the clipboard is never read", async ({ page }) => {
  await page.addInitScript(() => {
    const scope = window as unknown as { __read: number };
    scope.__read = 0;
    for (const name of ["read", "readText"] as const) {
      Object.defineProperty(navigator.clipboard, name, { value: async () => ((scope.__read += 1), Promise.reject(new Error("not in this test"))) });
    }
  });
  const voice = await microphone(page);
  await desktop(page);
  await openOrb(page);
  await give(page, "paste");
  await expect(rows(page, "attached")).toHaveCount(4);
  await askForReadme(page, voice);
  expect(await page.evaluate(() => (window as unknown as { __read: number }).__read)).toBe(0);
});

test("the newest pictures of the approved screenshots folder become the same README preview, with the keyboard alone", async ({ page }) => {
  const voice = await microphone(page);
  await desktop(page);
  await byKeyboard(page.locator('button[data-voice-open="true"]'));
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("dialog", { name: "Giọng nói" })).toBeVisible();
  await byKeyboard(page.locator("[data-tray-ways]"));
  const count = page.locator("[data-desk-count]");
  await expect(count).toBeVisible();
  while (!(await count.evaluate((element) => element === document.activeElement))) await page.keyboard.press("Tab");
  for (let more = 1; more < 4; more += 1) await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("[data-desk-screenshots]")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rows(page, "suggested")).toHaveCount(4);
  await expect(page.getByRole("region", { name: /^Khay ngữ cảnh: 4 mục/u })).toBeVisible();
  await askForReadme(page, voice, byKeyboard);
  await byKeyboard(page.locator("[data-voice-end]"));
  await expect(orb(page)).toHaveCount(0);
  // After a conversation that carried files, the keyboard is where the next words can be typed.
  await expect(page.locator("[data-composer]")).toBeFocused();
});

test("a draft that fails after it was queued says so on the Orb, with why and the next step", async ({ page }) => {
  // Markup the host does not put pictures in. It is found out only when the draft is made, after "queued" was said.
  const markup = "# demo-app\n\nMột <span hidden>đoạn ẩn</span> trong trang.\n";
  writeFileSync(join(project, "README.md"), markup);
  git("commit", "-am", "Use HTML");
  try {
    const voice = await microphone(page);
    await page.addInitScript(() => localStorage.setItem("cc.locale", "vi"));
    await openOwn(page);
    await openOrb(page);
    await give(page, "drop");
    await expect(rows(page, "attached")).toHaveCount(4);
    await voice.script(SENTENCE);
    await page.locator("[data-tray-talk]").click();
    // The Orb was listening before the press too, in a call without the pictures. What is said to that one is not about them.
    await expect(page.locator("[data-tray-talking]")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
    voice.speak();
    await expect(page.locator("[data-voice-transcript-agent]")).toContainText("Đã xếp hàng tạo bản nháp README cho demo-app", { timeout: 40_000 });
    const card = orb(page).getByRole("region", { name: "Clark vừa trả lời" }).locator('[data-host-card="task-summary"]');
    await expect(card).toHaveAttribute("data-outcome", "failed", { timeout: 40_000 });
    await expect(card).toContainText("Bản nháp README.md · demo-app");
    await expect(card).toContainText(/Clark không .+ README\.md gốc vẫn giữ nguyên\. Hãy .+ yêu cầu lại/u);
    expect(await card.innerText()).not.toContain(node.dataDir);
    expect(readFileSync(join(project, "README.md"), "utf8")).toBe(markup);
  } finally {
    writeFileSync(join(project, "README.md"), README);
    git("commit", "-am", "Back to plain Markdown");
  }
});
