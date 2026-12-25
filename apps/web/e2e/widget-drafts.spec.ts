import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

/**
 * What a person typed into a note or a form and has not saved is still there after the page is loaded again, because
 * the node keeps it. Saving a note commits the words, and discarding takes the draft away.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const GATEWAY = `http://127.0.0.1:${String(process.env.CC_E2E_NODE_PORT)}`;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("no local token");
  return parsed.localToken;
}

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function say(page: Page, text: string): Promise<void> {
  const composer = page.locator("[data-composer='true']");
  await composer.waitFor();
  await composer.fill(text);
  await composer.press("Enter");
}

/** Resolves once the node has taken a draft. */
const draftKept = (page: Page) =>
  page.waitForResponse((response) => response.url().endsWith("/draft") && response.request().method() === "PUT" && response.ok());

test("a note's and a form's unsaved words survive a reload, and a saved note is saved", async ({ page }) => {
  await openApp(page);
  await say(page, "đặt ghi chú");
  const note = page.locator("[data-widget-role='note']").last();
  const area = note.locator("textarea");
  await expect(area).toBeVisible({ timeout: 20_000 });

  let kept = draftKept(page);
  await area.fill("Mua bánh cho cuộc họp");
  await kept;
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "draft");

  await page.reload();
  await expect(area).toHaveValue("Mua bánh cho cuộc họp", { timeout: 20_000 });

  await note.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");
  await page.reload();
  await expect(area).toHaveValue("Mua bánh cho cuộc họp", { timeout: 20_000 });
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");

  await say(page, "đặt biểu mẫu");
  const form = page.locator("[data-widget-role='form']").last();
  const topic = form.getByLabel(/^Chủ đề/u);
  await expect(topic).toBeVisible({ timeout: 20_000 });
  kept = draftKept(page);
  await topic.fill("Rà soát quý");
  await kept;
  await page.reload();
  await expect(topic).toHaveValue("Rà soát quý", { timeout: 20_000 });
});
