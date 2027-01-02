import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { startOwnNode, type OwnNode } from "./own-node.ts";

/**
 * An emergency stop that stays, in a real browser: the notice that says new work is held, and the one press that lifts
 * it. The stop comes from the command line here, as from another screen, so the page has to be told by the node.
 *
 * A node of its own for each test: a latched stop would hold back every other spec's work.
 */

let node: OwnNode;

test.beforeEach(async ({ page }) => {
  node = await startOwnNode("stop-latch-node");
  // Past the first-run screen, which has its own journey; the suite's stored state covers only the shared origin.
  await page.addInitScript(() => window.localStorage.setItem("cc_onboarded", "1"));
  await open(page);
});

test.afterEach(async () => {
  await node.stop();
});

async function open(page: Page): Promise<void> {
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

const banner = (page: Page) => page.locator("[data-stop-latch]");

async function stopped(): Promise<boolean> {
  const response = await fetch(`${node.origin}/stop`, { headers: { authorization: `Bearer ${node.localToken}` } });
  return ((await response.json()) as { stopped: boolean }).stopped;
}

test("a stop is said until the person resumes, through a reload and a restart of the node", async ({ page }) => {
  await expect(banner(page)).toHaveCount(0);
  await node.cli("stop");
  await expect(banner(page)).toBeVisible({ timeout: 15_000 });
  await expect(banner(page)).toContainText("Bạn đã dừng mọi việc");

  await page.reload();
  await expect(banner(page)).toBeVisible({ timeout: 15_000 });

  await node.restart();
  await open(page);
  await expect(banner(page)).toBeVisible({ timeout: 15_000 });

  // The command line cannot lift it.
  await expect(node.cli("resume")).rejects.toThrow("only you can resume");
  expect(await stopped()).toBe(true);

  await banner(page).locator("[data-stop-resume]").click();
  await expect(banner(page)).toHaveCount(0);
  expect(await stopped()).toBe(false);
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await expect(banner(page)).toHaveCount(0);
});

test("a resume that fails says the stop still holds, and can be pressed again", async ({ page }) => {
  await node.cli("stop");
  await expect(banner(page)).toBeVisible({ timeout: 15_000 });

  await page.route("**/stop/resume", (route) => route.abort());
  await banner(page).locator("[data-stop-resume]").click();
  await expect(banner(page)).toContainText("Chưa cho chạy lại được");
  expect(await stopped()).toBe(true);

  await page.unroute("**/stop/resume");
  await banner(page).locator("[data-stop-resume]").click();
  await expect(banner(page)).toHaveCount(0);
  expect(await stopped()).toBe(false);
});
