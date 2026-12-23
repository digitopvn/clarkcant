import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { rgbaPng } from "../../runtime/src/test-support/fake-image-service.ts";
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

const microphone = (page: Page): Promise<Voice> => gateVoice(page, () => ({ origin: node.origin, token: node.localToken }));

async function openOwn(page: Page): Promise<void> {
  const { links } = (await node.cli("web", "code")) as { links: string[] };
  await page.goto(links[0] ?? "");
  const start = page.locator("[data-onboarding-start]");
  await expect(start.or(page.locator("[data-composer]"))).toBeVisible({ timeout: 20_000 });
  if (await start.isVisible()) await start.click();
  await expect(page.locator("[data-composer]")).toBeVisible();
}

/** From four things on the tray to the README with them in it, by one press and one sentence, and nothing left changed. */
async function askForReadme(page: Page, voice: Voice): Promise<void> {
  const spoken: string[] = [];
  await voice.script(SENTENCE);
  await page.locator("[data-tray-talk]").click();
  await expect(rows(page, "attached")).toHaveCount(4);
  await expect(page.locator("[data-tray-talking]")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  voice.speak();
  await expect(page.locator("[data-voice-transcript-agent]")).toContainText("demo-app", { timeout: 20_000 });
  spoken.push(await orb(page).innerText());

  const review = orb(page).locator("[data-voice-answer] [data-readme-review]");
  await expect(review).toBeVisible({ timeout: 40_000 });
  await review.click();
  await orb(page).locator("[data-readme-preview]").first().click();
  const pages = orb(page).locator(".cc-readme-preview");
  await expect(pages.locator("img").first()).toBeVisible({ timeout: 40_000 });
  spoken.push(await orb(page).innerText());
  for (const text of spoken) {
    expect(text).not.toContain(folder);
    expect(text).not.toContain(node.dataDir);
  }
  // What was selected and the project's own copy are as they were. The draft is somewhere of its own.
  for (const { path, bytes } of files) expect(readFileSync(path).equals(bytes)).toBe(true);
  expect(readFileSync(join(project, "README.md"), "utf8")).toBe(README);
  expect(git("status", "--porcelain")).toBe("");
}

test("four screenshots selected on the desktop and one sentence become a README preview, with the chat closed", async ({ page }) => {
  const voice = await microphone(page);
  const { world } = await openDesktop(page, folder, { grants: ["read", "storage"], locale: "vi", open: () => openOwn(page) });
  world.selection = { ok: true, source: { app: "Files" }, files: files.map(({ path }) => path), folders: 0, virtual: 0, text: "" };
  await openOrb(page);
  world.pressed?.();
  await expect(tray(page)).toHaveAttribute("data-orb-tray", "4");
  await expect(page.locator("[data-tray-heading]")).toHaveText("4 mục từ Files");
  await askForReadme(page, voice);
});
