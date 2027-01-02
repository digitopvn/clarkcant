import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * Settings, read by somebody who has never opened it: nothing on top of anything else, no word of the machine's own
 * where the person's language has one, and no choice made for them that they did not make.
 */

const port = process.env.CC_E2E_NODE_PORT;
if (!port) throw new Error("Run through playwright.config.ts");
const gateway = `http://127.0.0.1:${port}`;

async function openSettings(page: Page, locale: "vi" | "en", tab: string): Promise<void> {
  const { localToken } = JSON.parse(readFileSync(join(process.cwd(), ".data", "e2e", "identity.json"), "utf8")) as { localToken: string };
  await page.addInitScript((language) => localStorage.setItem("cc.locale", language), locale);
  await page.goto(`/?token=${localToken}&gateway=${encodeURIComponent(gateway)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeAttached({ timeout: 15_000 });
  await page.locator("[data-settings='true']").click();
  await page.locator(`#cc-tab-${tab}`).click();
}

const box = async (locator: Locator) => (await locator.boundingBox())!;

for (const [locale, width] of [["vi", 1280], ["en", 1280], ["vi", 820], ["vi", 390]] as const) {
  test(`the AI tab puts no control on its own label at ${String(width)}px in ${locale}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openSettings(page, locale, "ai");
    await expect(page.locator("[data-segmented='thinking-level']")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("[data-photo-edits-settings='true']")).toBeVisible();
    await expect(page.locator("[data-decision-hint]")).toBeVisible();
    const overlaps = await page.locator("[role=tabpanel] .cc-setting-row, .cc-modal .cc-setting-row").evaluateAll((rows) => rows.flatMap((row) => {
      const label = row.querySelector(".cc-setting-label");
      const control = row.querySelector(".cc-setting-control")?.getBoundingClientRect();
      // The words as drawn: a label squeezed to nothing still draws them, over whatever comes next.
      const words = document.createRange();
      if (label) words.selectNodeContents(label);
      const text = label ? words.getBoundingClientRect() : undefined;
      if (!text || !control || text.width === 0) return [];
      const side = Math.min(text.right, control.right) - Math.max(text.left, control.left);
      const down = Math.min(text.bottom, control.bottom) - Math.max(text.top, control.top);
      return side > 1 && down > 1 ? [row.textContent] : [];
    }));
    expect(overlaps).toEqual([]);
    // What answers Clark's own decisions is a sentence, and a column a word wide is not one.
    expect((await box(page.locator("[data-decision-hint]"))).width).toBeGreaterThan(200);
    // A switch with nothing written beside it does not say what it switches.
    const allow = page.locator("[data-toggle='photo-edits-allow']");
    await expect(page.locator(".cc-setting-row", { has: allow }).locator(".cc-setting-label")).toBeVisible();
  });
}

test("the thinking levels are words in the person's language", async ({ page }) => {
  await openSettings(page, "vi", "ai");
  const levels = page.locator("[data-segmented='thinking-level'] button");
  await expect(levels.first()).toBeVisible({ timeout: 15_000 });
  for (const label of await levels.allTextContents()) expect(label).not.toMatch(/^(?:off|minimal|low|medium|high|xhigh|max)$/i);
});

test("no provider is filled in for somebody who has signed in to none", async ({ page }) => {
  const providers = ["amazon-bedrock", "anthropic"];
  await page.route("**/model", (route) => route.request().method() !== "GET" ? route.fallback() : route.fulfill({ json: {
    current: null, catalogue: providers.map((id) => ({ id, models: [{ provider: id, id: `${id}-model`, current: false }] })),
  } }));
  await page.route("**/providers/auth", (route) => route.fulfill({ json: {
    providers: providers.map((id) => ({ providerId: id, name: id, apiKey: true, configured: false })),
  } }));
  await openSettings(page, "en", "ai");
  await expect(page.locator("[data-search-input='provider']")).toHaveValue("", { timeout: 15_000 });
});

test("the notes that came with this version are one press away, not a page of them under every setting", async ({ page }) => {
  await openSettings(page, "vi", "experience");
  const release = page.locator("[data-changelog-settings='true'] details[data-release-version]").first();
  await expect(release).toBeVisible({ timeout: 20_000 });
  await expect(release.locator("[data-entry-commit]").first()).toBeHidden();
  await release.locator("summary").click();
  await expect(release.locator("[data-entry-commit]").first()).toBeVisible();
});
