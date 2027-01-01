import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/** Backing up from Settings: one press makes a real copy on the node's machine, and the page says how to go back to it. */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("the node's identity file has no local token");
  return parsed.localToken;
}

async function openBackups(page: Page) {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await page.locator("[data-settings='true']").click();
  const section = page.locator("[data-backup-settings='true']");
  await expect(section).toBeVisible({ timeout: 20_000 });
  return section;
}

test("Settings backs up what Clark keeps, from the keyboard, and shows the way back to it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const section = await openBackups(page);
  await section.locator("[data-back-up='true']").focus();
  await page.keyboard.press("Enter");
  await expect(section.locator("[data-backup-outcome='made']")).not.toBeEmpty({ timeout: 60_000 });

  const newest = await section.locator("[data-backup-newest]").getAttribute("data-backup-newest");
  const folder = join(DATA_DIR, "backups", newest ?? "");
  const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8")) as { files: { path: string }[] };
  expect(manifest.files.map(({ path }) => path)).toContain("identity.json");

  await section.locator("summary").click();
  await expect(section.locator("[data-backup-restore='true']")).toHaveText(`pnpm -C ${process.cwd()} clarkcant backup restore ${newest ?? ""} --data-dir ${DATA_DIR}`);
  // A long command wraps instead of making the panel scroll sideways.
  expect(await section.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(process.cwd(), "plans", "reports", "evidence", "settings-backup-390.png") });

  // Another visit finds the copy, because it is read from disk.
  const again = await openBackups(page);
  await expect(again.locator("[data-backup-newest]")).toHaveAttribute("data-backup-newest", newest ?? "");
});

test("a backup whose answer was lost is not called a failure while the node goes on making it", async ({ page }) => {
  await page.route(`${GATEWAY}/backups`, async (route) => {
    if (route.request().method() === "POST") return route.abort("connectionreset");
    return route.fulfill({ json: { dataDir: DATA_DIR, making: true, backups: [] } });
  });
  const section = await openBackups(page);
  await section.locator("[data-back-up='true']").click();
  await expect(section.locator("[data-backup-outcome='running']")).not.toBeEmpty();
});
