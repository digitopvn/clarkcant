import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { holdNodeEvents } from "./node-events-hold.ts";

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
  // That save drops the node's one draft, so the first window keeps its own words there again.
  const keptAgain = draftKept(page);
  await otherNote.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(otherNote.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");

  // The node tells the first window of that save, with no press or reload: it shows both and offers no plain Save.
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "conflict");
  await expect(note.locator("[data-note-newer]")).toContainText("Chữ mới hơn ở cửa sổ hai");
  await expect(area).toHaveValue("Chữ cũ ở cửa sổ một");
  await expect(note.getByRole("button", { name: "Lưu", exact: true })).toHaveCount(0);
  // The node keeps one draft per widget, so the second window reads the held words beside the note it saved.
  await keptAgain;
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

test("a plain Save pressed before the window is told of a save elsewhere is held for the person", async ({ page, context }) => {
  const events = await holdNodeEvents(page);
  await openApp(page);
  await say(page, "đặt ghi chú");
  const note = page.locator("[data-widget-role='note']").last();
  const area = note.locator("textarea");
  await expect(area).toBeVisible({ timeout: 20_000 });
  let kept = draftKept(page);
  await area.fill("Chữ cũ ở cửa sổ một");
  await kept;

  const other = await context.newPage();
  await openApp(other);
  await other.getByRole("button", { name: /Mở lại cuộc trò chuyện gần nhất/u }).click();
  const otherNote = other.locator("[data-widget-role='note']").last();
  await expect(otherNote.locator("textarea")).toHaveValue("Chữ cũ ở cửa sổ một", { timeout: 20_000 });
  kept = draftKept(other);
  await otherNote.locator("textarea").fill("Chữ mới hơn ở cửa sổ hai");
  await kept;
  // The first window hears nothing of this save until after its own press.
  events.hold();
  await otherNote.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(otherNote.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");

  const keptAgain = draftKept(page);
  await note.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "conflict");
  await expect(note.locator("[data-note-newer]")).toContainText("Chữ mới hơn ở cửa sổ hai");
  await expect(area).toHaveValue("Chữ cũ ở cửa sổ một");
  await keptAgain;
  events.release();
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "conflict");
  await other.reload();
  await expect(otherNote.locator("textarea")).toHaveValue("Chữ cũ ở cửa sổ một", { timeout: 20_000 });
  await expect(otherNote.locator("[data-note-newer]")).toContainText("Chữ mới hơn ở cửa sổ hai");
});

test("a form sent from one window is not sent again from another that still shows its values", async ({ page, context }) => {
  await openApp(page);
  await say(page, "đặt biểu mẫu");
  const form = page.locator("[data-widget-role='form']").last();
  const topic = form.getByLabel(/^Chủ đề/u);
  await expect(topic).toBeVisible({ timeout: 20_000 });
  // The write that carries both fields, whichever one the node happens to take first.
  const kept = page.waitForResponse(
    (response) => response.url().endsWith("/draft") && response.ok() && (response.request().postData() ?? "").includes("2026-10-05"),
  );
  await topic.fill("Rà soát quý");
  await form.getByLabel(/^Ngày họp/u).fill("2026-10-05");
  await kept;

  // Two more windows read the same values before they are sent.
  const [pressing, returning] = [await context.newPage(), await context.newPage()];
  for (const window of [pressing, returning]) {
    await openApp(window);
    await window.getByRole("button", { name: /Mở lại cuộc trò chuyện gần nhất/u }).click();
    await expect(window.locator("[data-widget-role='form']").last().getByLabel(/^Chủ đề/u)).toHaveValue("Rà soát quý", { timeout: 20_000 });
  }

  await form.locator("[data-form-submit]").click();
  await expect(form.locator("[data-form-result='done']")).toBeVisible({ timeout: 30_000 });

  // Pressing Send where the old values still show sends nothing, and says why.
  let sentAgain = 0;
  pressing.on("request", (request) => {
    if (request.method() === "POST" && /\/widgets\/[^/]+\/actions$/u.test(request.url())) sentAgain += 1;
  });
  const pressed = pressing.locator("[data-widget-role='form']").last();
  await pressed.locator("[data-form-submit]").click();
  await expect(pressed.locator("..").locator("[data-draft-sent-elsewhere='done']")).toBeVisible();
  await expect(pressed.getByLabel(/^Chủ đề/u)).toHaveValue("");
  expect(sentAgain).toBe(0);

  // A window that is only returned to reads again too.
  await returning.evaluate(() => window.dispatchEvent(new Event("focus")));
  const back = returning.locator("[data-widget-role='form']").last();
  await expect(back.locator("..").locator("[data-draft-sent-elsewhere='done']")).toBeVisible();
  await expect(back.getByLabel(/^Chủ đề/u)).toHaveValue("");
});

test("words whose write never reached the node are still there after the page is loaded again", async ({ page }) => {
  // Loses this page's draft writes on demand, the one made as it goes included, which request routing does not see.
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) =>
      (window as { loseDrafts?: boolean }).loseDrafts === true && init?.method === "PUT" && String(input instanceof Request ? input.url : input).endsWith("/draft")
        ? Promise.reject(new TypeError("Failed to fetch"))
        : send(input, init);
  });
  await openApp(page);
  await say(page, "đặt biểu mẫu");
  const form = page.locator("[data-widget-role='form']").last();
  const topic = form.getByLabel(/^Chủ đề/u);
  await expect(topic).toBeVisible({ timeout: 20_000 });
  const kept = draftKept(page);
  await topic.fill("Rà soát");
  await kept;

  await page.evaluate(() => {
    (window as { loseDrafts?: boolean }).loseDrafts = true;
  });
  await topic.fill("Rà soát quý và kế hoạch năm sau");
  const written = draftKept(page);
  await page.reload();
  await expect(topic).toHaveValue("Rà soát quý và kế hoạch năm sau", { timeout: 20_000 });
  // The page that came back writes them, and the browser keeps no copy once the node has them.
  await written;
  await expect.poll(() => page.evaluate(() => Object.keys(window.localStorage).filter((key) => key.startsWith("cc_left:")))).toEqual([]);
  await page.reload();
  await expect(topic).toHaveValue("Rà soát quý và kế hoạch năm sau", { timeout: 20_000 });
});
