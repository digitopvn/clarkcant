import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * What installing a package gives the person: its widget in the library under its own name, with a way into the
 * conversation by keyboard and on a phone; the same widget opened from Settings; and search results that say what is
 * already here, one row per package.
 *
 * The node is shared by every spec in the run, so the packages this one installs are removed before and after.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const FRAME = "com.example.frame-widget";
const CARD = `${FRAME}/${FRAME}.main@1`;
const FORECAST = "com.acme.forecast";

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string") throw new Error("no local token");
  return parsed.localToken;
}

const headers = () => ({ authorization: `Bearer ${token()}` });

async function uninstall(request: APIRequestContext, packageId: string): Promise<void> {
  const listed = (await (await request.get(`${GATEWAY}/packages`, { headers: headers() })).json()) as {
    packages: { packageId: string; listing?: { listingId: string } }[];
  };
  for (const entry of listed.packages.filter((candidate) => (candidate.listing?.listingId ?? candidate.packageId) === packageId)) {
    const removed = await request.post(`${GATEWAY}/packages/${encodeURIComponent(entry.packageId)}/uninstall`, { headers: headers() });
    expect(removed.ok(), `uninstall answered ${String(removed.status())}: ${await removed.text()}`).toBe(true);
  }
}

async function install(request: APIRequestContext, packageId: string, version: string): Promise<void> {
  const answer = await request.post(`${GATEWAY}/packages/install`, { headers: headers(), data: { packageId, version } });
  expect(answer.ok(), `install answered ${String(answer.status())}: ${await answer.text()}`).toBe(true);
}

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function openExtensions(page: Page): Promise<void> {
  await openApp(page);
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-extensions").click({ timeout: 20_000 });
}

async function say(page: Page, text: string): Promise<void> {
  const composer = page.locator("[data-composer='true']");
  await composer.fill(text);
  await composer.press("Enter");
}

const noSidewaysScroll = async (page: Page): Promise<void> => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
};

test.beforeAll(async ({ request }) => {
  await uninstall(request, FRAME);
  await uninstall(request, FORECAST);
  await install(request, FRAME, "1.0.0");
});

test.afterAll(async ({ request }) => {
  await uninstall(request, FRAME);
  await uninstall(request, FORECAST);
});

for (const width of [1280, 390] as const) {
  test(`an installed frame widget is in the library and goes into the conversation by keyboard at ${String(width)} px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await openExtensions(page);
    await page.locator("[data-widget-library-open='browse']").click();

    const installed = page.locator("[data-widget-provenance='packages']");
    const card = installed.locator(`[data-widget-card='${CARD}']`);
    await expect(card).toContainText("Frame widget");
    // Its own words stand for it: no code of the package runs to draw a thumbnail.
    await expect(card).toContainText("Widget trong frame");
    await expect(page.locator("[data-widget-library='true']")).not.toContainText(`${FRAME}.main@1 has no renderer`);
    await noSidewaysScroll(page);
    await page.screenshot({ path: testInfo.outputPath(`library-${String(width)}.png`) });

    await card.focus();
    await page.keyboard.press("Enter");
    const add = page.locator(`[data-widget-place='${CARD}']`);
    await expect(add).toHaveText("Thêm vào cuộc trò chuyện");
    await noSidewaysScroll(page);
    await page.screenshot({ path: testInfo.outputPath(`detail-${String(width)}.png`) });
    await add.focus();
    await page.keyboard.press("Enter");

    await expect(page.locator("[data-widget-library='true']")).toHaveCount(0);
    // It is in the conversation as a frame widget Clark placed would be, with focus on the button that opens it.
    const open = page.locator("[data-open-live]").last();
    await expect(open).toHaveText("Mở bản hiện tại");
    await expect(open).toBeFocused();
    await noSidewaysScroll(page);
    await page.screenshot({ path: testInfo.outputPath(`placed-${String(width)}.png`) });
    await page.keyboard.press("Enter");

    // The package's own code runs in its frame, with the props the node placed it with.
    const frame = page.locator("[data-pin-live] iframe");
    await expect(frame).toBeVisible({ timeout: 20_000 });
    await expect(frame.contentFrame().locator("[data-widget-title]")).toHaveText("Frame widget", { timeout: 20_000 });
    await noSidewaysScroll(page);
    await page.screenshot({ path: testInfo.outputPath(`live-${String(width)}.png`) });
  });
}

test("Settings names the package and opens its widget", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openExtensions(page);

  const row = page.locator(`[data-installed-package='${FRAME}']`).first();
  await expect(row.locator(":scope > strong")).toHaveText("Frame widget 1.0.0");
  const open = row.locator(`[data-installed-open-widget='${CARD}']`);
  await open.scrollIntoViewIfNeeded();
  await noSidewaysScroll(page);
  await page.screenshot({ path: testInfo.outputPath("settings-390.png") });
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(`[data-widget-detail='${CARD}']`)).toBeVisible({ timeout: 20_000 });
});

test("search results are one row per package, marked installed or updatable", async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await say(page, "tìm gói dự báo");

  const row = page.locator(`[data-marketplace-package='${FORECAST}']`).last();
  await expect(row).toBeVisible();
  await expect(page.locator(`[data-marketplace='true']`).last().locator("[data-marketplace-package]")).toHaveCount(1);
  await expect(row).toHaveAttribute("data-marketplace-state", "not-installed");
  await expect(row.locator(`> .cc-marketplace-actions [data-install-package]`)).toHaveText("Cài");
  const versions = row.locator(`[data-marketplace-versions='${FORECAST}']`);
  await expect(versions.locator("summary")).toHaveText("Phiên bản khác (1)");

  // The older version is installed from under the fold, by keyboard, and the row says so where it was pressed.
  await versions.locator("summary").focus();
  await page.keyboard.press("Enter");
  const older = versions.locator("[data-marketplace-version='1.0.0']");
  await older.locator("[data-install-package]").focus();
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("data-marketplace-state", "updatable", { timeout: 30_000 });
  await expect(row.locator("[data-marketplace-installed='updatable']")).toHaveText("Đang dùng 1.0.0 · có bản 1.1.0");
  await expect(row.locator(`> .cc-marketplace-actions [data-install-package]`)).toHaveText("Cập nhật lên 1.1.0");
  await noSidewaysScroll(page);
  await row.screenshot({ path: testInfo.outputPath("marketplace-updatable-390.png") });

  await row.locator(`> .cc-marketplace-actions [data-install-package]`).click();
  await expect(row).toHaveAttribute("data-marketplace-state", "installed", { timeout: 30_000 });
  await expect(row.locator("[data-marketplace-installed='installed']")).toHaveText("Đã cài 1.1.0");
  await expect(row.locator(`> .cc-marketplace-actions [data-install-package]`)).toHaveCount(0);
  await row.screenshot({ path: testInfo.outputPath("marketplace-installed-390.png") });
  expect((await (await request.get(`${GATEWAY}/packages`, { headers: headers() })).json()).packages).toEqual(
    expect.arrayContaining([expect.objectContaining({ packageId: FORECAST, version: "1.1.0" })]),
  );
});

test("search results already on screen mark an install made elsewhere once the person comes back to the window", async ({ page, request }) => {
  await uninstall(request, FORECAST);
  await openApp(page);
  await say(page, "tìm gói dự báo");
  const row = page.locator(`[data-marketplace-package='${FORECAST}']`).last();
  await expect(row).toHaveAttribute("data-marketplace-state", "not-installed");

  // Another client of the same node, which this page is not told about.
  await install(request, FORECAST, "1.1.0");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));

  await expect(row).toHaveAttribute("data-marketplace-state", "installed");
  await uninstall(request, FORECAST);
});
