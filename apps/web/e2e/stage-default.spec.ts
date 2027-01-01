/**
 * The stage is the layout drawn when nobody has chosen one, and the classic layout stays a choice that holds. The node
 * is this journey's own, so no other journey's choice can stand in for the default.
 */
import { expect, test, type Page } from "@playwright/test";

import { type OwnNode, startOwnNode } from "./own-node.ts";

let node: OwnNode;

test.beforeAll(async () => {
  node = await startOwnNode("stage-default");
});

test.afterAll(async () => {
  await node.stop();
});

async function chosenLayout(): Promise<{ value: unknown; isDefault: boolean } | undefined> {
  const response = await fetch(`${node.origin}/preferences`, { headers: { authorization: `Bearer ${node.localToken}` } });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { preferences: { key: string; value: unknown; isDefault: boolean }[] };
  return body.preferences.find((preference) => preference.key === "experience.shell");
}

async function ready(page: Page): Promise<void> {
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
}

test("a node nobody configured draws the stage, and choosing classic holds across a reload", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  const shell = page.locator(".cc-shell");

  // With the node's preferences unanswered, the page draws its own default.
  await page.route("**/preferences", (route) => route.abort());
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await ready(page);
  await expect(shell).toHaveAttribute("data-experience", "stage");
  await expect(shell).toHaveAttribute("data-stage-chat", "closed");

  await page.unroute("**/preferences");
  await page.reload();
  await ready(page);
  await expect(shell).toHaveAttribute("data-experience", "stage");
  expect(await chosenLayout()).toMatchObject({ value: "stage", isDefault: true });

  await page.locator("[data-settings]").click();
  await page.locator('[data-segmented="shell"] [data-segment="classic"]').click();
  await expect(shell).not.toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect.poll(chosenLayout).toMatchObject({ value: "classic", isDefault: false });

  await page.reload();
  await ready(page);
  await expect(shell).not.toHaveAttribute("data-experience", "stage");
  await expect(page.locator("[data-stage-talk]")).toHaveCount(0);

  // The device remembers the choice, so a node that is slow to answer does not flash the stage.
  await page.route("**/preferences", (route) => route.abort());
  await page.reload();
  await ready(page);
  await expect(page.locator("[data-composer]")).toBeVisible();
  await expect(shell).not.toHaveAttribute("data-experience", "stage");
});
