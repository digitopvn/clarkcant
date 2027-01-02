import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * Installing from a listing, in the browser.
 *
 * The route's own tests cover what it refuses and why; this covers the part only a browser can: that the listing a
 * person is looking at has a control that reaches that route, and that both an install and a refusal come back as
 * something a reader can tell apart.
 *
 * The directory the node reads is a fixture, and the suite configures it — without one the honest answer to every
 * install is "no directory is configured", which would leave the refusal path as the only journey a browser could
 * ever walk.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string") throw new Error("no local token");
  return parsed.localToken;
}

async function openSearch(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(`http://127.0.0.1:${NODE_PORT}`)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  const composer = page.locator("[data-composer='true']");
  await composer.waitFor();
  await composer.fill("tìm gói");
  await composer.press("Enter");
  await expect(page.locator("[data-marketplace='true']").first()).toBeVisible();
}

/** An installed package offers no Install on its listing, and the node is shared, so it is removed when another spec left it. */
async function uninstall(request: APIRequestContext, packageId: string): Promise<void> {
  const gateway = `http://127.0.0.1:${NODE_PORT}`;
  const headers = { authorization: `Bearer ${token()}` };
  const listed = (await (await request.get(`${gateway}/packages`, { headers })).json()) as { packages: { packageId: string }[] };
  if (!listed.packages.some((entry) => entry.packageId === packageId)) return;
  const removed = await request.post(`${gateway}/packages/${encodeURIComponent(packageId)}/uninstall`, { headers });
  expect(removed.ok(), `uninstall answered ${String(removed.status())}: ${await removed.text()}`).toBe(true);
}

test.beforeEach(async ({ request }) => {
  await uninstall(request, "com.acme.dashboard");
});

test("a listing can be installed, and says so", async ({ page }) => {
  await openSearch(page);

  const listed = page.locator("[data-marketplace-package='com.acme.dashboard']");
  await listed.locator("[data-install-package]").click();

  // The outcome is shown where the control is, so a reader does not have to infer it from the card changing shape.
  await expect(listed.locator("[data-install-state='installed']")).toBeVisible({ timeout: 20_000 });
  await expect(listed.locator("[data-install-state='installed']")).toContainText("Đã cài");
});

test("a package the directory does not list is refused by name, in place", async ({ page }) => {
  await openSearch(page);

  const unlisted = page.locator("[data-marketplace-package='com.acme.not-listed']");
  await unlisted.locator("[data-install-package]").click();

  /*
   * The refusal is not a silent no-op: the node's own reason lands beside the button that was pressed, which is the
   * difference between "we refuse that" and "nothing happened".
   */
  const refused = unlisted.locator("[data-install-state='refused']");
  await expect(refused).toBeVisible({ timeout: 20_000 });
  await expect(refused).toContainText("Chưa cài com.acme.not-listed@2.0.0: gói này không có trong danh mục");
  await expect(refused).not.toContainText("is not in the directory");
});

for (const [width, scheme] of [
  [1280, "dark"],
  [390, "light"],
  [390, "dark"],
] as const) {
  test(`a result's source, risk lane and digest read apart at ${String(width)} px, ${scheme}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: scheme });
    await openSearch(page);

    const meta = page.locator("[data-marketplace-package='com.acme.dashboard'] .cc-marketplace-meta");
    await meta.scrollIntoViewIfNeeded();
    const parts = await meta.locator(":scope > span").evaluateAll((spans) =>
      spans.map((span) => {
        const box = span.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
      }),
    );
    expect(parts).toHaveLength(3);
    // Each part either sits after the one before it with room between them, or starts on a line below it.
    for (let index = 1; index < parts.length; index += 1) {
      const before = parts[index - 1];
      const part = parts[index];
      if (before === undefined || part === undefined) throw new Error("unreachable");
      const sameLine = part.top < before.bottom;
      if (sameLine) expect(part.left - before.right).toBeGreaterThanOrEqual(8);
      else expect(part.top).toBeGreaterThanOrEqual(before.bottom);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await meta.locator("xpath=ancestor::li[1]").screenshot({ path: testInfo.outputPath(`marketplace-meta-${String(width)}-${scheme}.png`) });
  });
}

test("only the listing that was pressed reports an outcome", async ({ page }) => {
  await openSearch(page);

  const listed = page.locator("[data-marketplace-package='com.acme.dashboard']");
  await listed.locator("[data-install-package]").click();
  await expect(listed.locator("[data-install-state]")).toBeVisible({ timeout: 20_000 });

  // A status shown on every row would read as though every row had been installed.
  await expect(page.locator("[data-marketplace-package='com.acme.not-listed'] [data-install-state]")).toHaveCount(0);
});
