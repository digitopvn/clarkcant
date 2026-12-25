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

test("a Save typed over an older note is held for the person, and neither window's words are lost", async ({ page, context }) => {
  await openApp(page);
  await say(page, "đặt ghi chú");
  const note = page.locator("[data-widget-role='note']").last();
  const area = note.locator("textarea");
  await expect(area).toBeVisible({ timeout: 20_000 });
  let kept = draftKept(page);
  await area.fill("Chữ cũ ở cửa sổ một");
  await kept;

  // The second window reads the same draft, writes newer words over it and saves them.
  const other = await context.newPage();
  await openApp(other);
  await other.getByRole("button", { name: /Mở lại cuộc trò chuyện gần nhất/u }).click();
  const otherNote = other.locator("[data-widget-role='note']").last();
  await expect(otherNote.locator("textarea")).toHaveValue("Chữ cũ ở cửa sổ một", { timeout: 20_000 });
  kept = draftKept(other);
  await otherNote.locator("textarea").fill("Chữ mới hơn ở cửa sổ hai");
  await kept;
  await otherNote.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(otherNote.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");

  // The first window has not read anything since, so it still offers Save over the older note.
  await note.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "conflict");
  await expect(note.locator("[data-note-newer]")).toContainText("Chữ mới hơn ở cửa sổ hai");
  await expect(area).toHaveValue("Chữ cũ ở cửa sổ một");
  await expect(note.getByRole("button", { name: "Lưu", exact: true })).toHaveCount(0);
  // The node keeps one draft per widget, so the second window reads the held words beside the note it saved.
  await other.reload();
  await expect(otherNote.locator("textarea")).toHaveValue("Chữ cũ ở cửa sổ một", { timeout: 20_000 });
  await expect(otherNote.locator("[data-note-newer]")).toContainText("Chữ mới hơn ở cửa sổ hai");

  // The person chooses, having seen both.
  await note.getByRole("button", { name: "Lưu bản của tôi" }).click();
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");
  await other.reload();
  await expect(otherNote.locator("textarea")).toHaveValue("Chữ cũ ở cửa sổ một", { timeout: 20_000 });

  // A window that is returned to reads again: it must not keep saying its draft is kept once another save ended it.
  kept = draftKept(page);
  await area.fill("Bản nháp chung");
  await kept;
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "draft");
  await other.reload();
  await expect(otherNote.locator("textarea")).toHaveValue("Bản nháp chung", { timeout: 20_000 });
  await otherNote.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(otherNote.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");
  await expect(area).toHaveValue("Bản nháp chung");
});
