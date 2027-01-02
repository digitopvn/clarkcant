import { join } from "node:path";

import { expect, type FrameLocator, type Page } from "@playwright/test";
import { replyCards, test } from "./layout-journeys.ts";

import { closePageAfterEach } from "./close-page.ts";
import { type OwnNode, startOwnNode } from "./own-node.ts";

/**
 * A node on a fresh data folder, with no marketplace and no directory of its own: the editors the app ships are there
 * for the person to make things with, and one they removed stays removed when the node starts again.
 */

test.setTimeout(240_000);

/** Where review pictures go, when somebody asks for them. */
const SHOTS = process.env["CC_E2E_SHOTS"];

let node: OwnNode;
test.beforeEach(async () => {
  node = await startOwnNode("built-in-editors");
});
test.afterEach(async () => {
  await node.stop();
});
closePageAfterEach();

const library = (page: Page) => page.locator("[data-artifact-library]");
const composer = (page: Page) => page.locator("[data-composer='true']");
const frameOf = (page: Page): FrameLocator => page.frameLocator("[data-pin-live] [data-widget-frame] iframe");

async function open(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("cc_onboarded", "1");
    localStorage.setItem("cc.locale", "vi");
  });
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
}

async function say(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Ask for an editor, and open the one that answered live. */
async function make(page: Page, sentence: string): Promise<FrameLocator> {
  const openers = page.locator("[data-open-live]");
  const before = await openers.count();
  await say(page, sentence);
  await expect(openers).toHaveCount(before + 1, { timeout: 30_000 });
  // The newest one. Not by page order: the stage lifts the current turn's card ahead of the transcript.
  await replyCards(page, "[data-open-live]").last().click();
  await expect(page.locator("[data-pin-live] [data-widget-frame][data-frame-status='ready']")).toBeVisible({ timeout: 20_000 });
  return frameOf(page);
}

async function closeLive(page: Page): Promise<void> {
  await page.locator("[data-pin-live] [data-close-live]").click();
  await expect(page.locator("[data-pin-live]")).toHaveCount(0);
}

/** A review picture in each theme, when pictures were asked for. */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return;
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-cc-theme"))).toBe(colorScheme);
    await page.screenshot({ path: join(SHOTS, `${name}-${colorScheme}.png`), animations: "disabled" });
  }
}

async function openInstalled(page: Page): Promise<void> {
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-extensions").click();
}

test("a fresh node can make a document, a spreadsheet, a canvas and slides with nothing installed by hand", async ({ page }) => {
  await open(page);
  await say(page, "/library");
  await expect(library(page)).toBeVisible({ timeout: 20_000 });
  for (const kind of ["document", "spreadsheet", "design-canvas", "slides", "dashboard", "mini-app"]) {
    await expect(library(page).locator(`[data-library-create="${kind}"]`)).toBeVisible();
  }
  await shoot(page, "library-fresh-node");
  // The tile writes the sentence and leaves sending it to the person.
  await library(page).locator('[data-library-create="document"]').click();
  await expect(composer(page)).not.toHaveValue("");

  const doc = await make(page, "đặt tài liệu mẫu");
  await expect(doc.locator("[data-doc-save='saved']")).toBeVisible({ timeout: 20_000 });
  await closeLive(page);

  const sheet = await make(page, "place widget com.clarkcant.reference.spreadsheet.main@1");
  await expect(sheet.locator("#root[data-widget-ready='true']")).toBeVisible({ timeout: 20_000 });
  await closeLive(page);

  const canvas = await make(page, "vẽ canvas mẫu");
  await expect(canvas.locator("[data-frame]")).toHaveCount(3, { timeout: 30_000 });
  await closeLive(page);

  const deck = await make(page, "soạn slide mẫu");
  await expect(deck.locator("[data-slide]")).toHaveCount(3, { timeout: 30_000 });
});

test("a removed editor stays removed when the node starts again, and can be restored", async ({ page }) => {
  await open(page);
  await openInstalled(page);
  const editor = "com.clarkcant.reference.text-editor";
  const row = page.locator(`[data-installed-package='${editor}']`);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row).toContainText("Có sẵn trong ClarkCant");
  await shoot(page, "settings-built-in");
  await row.locator("[data-package-uninstall]").click();
  await expect(page.locator("[data-package-status]")).toHaveAttribute("data-package-status", "done", { timeout: 20_000 });
  await expect(row).toHaveCount(0);

  await node.restart();
  await open(page);
  await openInstalled(page);
  // The others were listed, so the list was read; the removed one is offered back rather than installed again.
  await expect(page.locator("[data-installed-package='com.clarkcant.reference.spreadsheet']")).toBeVisible({ timeout: 20_000 });
  await expect(row).toHaveCount(0);
  const restorable = page.locator(`[data-restorable-package='${editor}']`);
  await restorable.locator("[data-package-restore]").click();
  await expect(row).toBeVisible({ timeout: 20_000 });
});
