import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { placedCard, replyCards, STAGE_RUN, test } from "./layout-journeys.ts";

/**
 * The work controls while a job is running, and the summon commands while a canvas frame is open with the chat closed.
 *
 * One job shows the same state in the header's work list, `/processes` and `/sessions`, and is stopped from the header.
 * On the stage the canvas with a widget on it stays as it is while the same typed commands are answered: no second copy
 * of the widget, and no transcript to open first.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set; run this through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string") throw new Error("no local token");
  return parsed.localToken;
}
const headers = () => ({ authorization: `Bearer ${token()}` });

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function send(page: Page, text: string): Promise<void> {
  const composer = page.locator("[data-composer]");
  await composer.click();
  await composer.fill(text);
  await composer.press("Enter");
}

async function chooseLayout(request: APIRequestContext, value: "classic" | "stage"): Promise<void> {
  expect((await request.put(`${GATEWAY}/preferences/experience.shell`, { headers: headers(), data: { value } })).ok()).toBe(true);
}

const card = (page: Page, command: string) => replyCards(page, `[data-command="${command}"]`).last();

/** Sends a command and follows the card it makes. The stage holds several side by side, so the last one is not the newest. */
async function answer(page: Page, command: string): Promise<Locator> {
  const selector = `.cc-card[data-command="${command}"]`;
  const before = await page.locator(selector).count();
  await send(page, `/${command}`);
  await expect(page.locator(selector)).toHaveCount(before + 1, { timeout: 20_000 });
  return placedCard(page, selector, before);
}

test("a running job shows the same in the header, /processes and /sessions, and stops from the header", async ({ page, request }) => {
  await openApp(page);
  const created = await request.post(`${GATEWAY}/conversations`, { headers: headers(), data: { title: "Việc nền ở chỗ khác" } });
  const { conversationId } = (await created.json()) as { conversationId: string };
  const title = "việc nền dài: đối chiếu ba nơi";
  const started = await request.post(`${GATEWAY}/background-sessions`, { headers: headers(), data: { conversationId, text: title } });
  expect(started.status()).toBe(202);
  const { sessionId } = (await started.json()) as { sessionId: string };

  const mark = page.locator("[data-background-sessions]");
  await expect(mark).toBeVisible({ timeout: 15_000 });
  const entry = mark.locator(`[data-background-work="${sessionId}"]`);
  await expect(entry).toHaveAttribute("data-background-status", "running");
  await expect(entry).toContainText(title);

  for (const command of ["processes", "sessions"] as const) {
    const listed = await answer(page, command);
    await expect(listed).toContainText(title, { timeout: 20_000 });
    await expect(listed).toContainText("đang chạy");
  }

  // The list opens on focus, so a keyboard reaches its controls.
  await mark.focus();
  await expect(entry.locator("[data-open-conversation]")).toBeVisible();
  await entry.locator(`[data-stop-work="${sessionId}"]`).click();
  await expect(mark).toHaveCount(0, { timeout: 15_000 });
  await expect(await answer(page, "sessions")).toContainText("đã dừng", { timeout: 20_000 });
});

test.describe("on the stage with its chat closed", () => {
  test.use({ stageChat: "closed" });

  test("typed commands answer while a canvas frame is open and the chat is closed, without a second copy of the widget", async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await chooseLayout(request, "stage");
    try {
      await page.route("**/suggestions?language=*", (route) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }),
      );
      await openApp(page);
      await expect(page.locator(".cc-shell")).toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
      await send(page, "đặt biểu đồ vùng");
      await page.locator("[data-stage-result] [data-put-on-canvas]").first().click({ timeout: 20_000 });
      const canvas = page.locator("[data-canvas='true']");
      await expect(canvas).toBeVisible();
      const items = canvas.locator("[data-canvas-item]");
      await expect(items.first()).toBeVisible();
      const before = await items.count();

      // The canvas covers the transcript's cards by design: the answer is said in a short note over it, with a way to the
      // card for anyone who wants it. Each note is put away so that the next one is the next command's.
      const note = page.locator('[data-canvas-reply="new"]');
      for (const command of ["processes", "sessions", "automations", "projects", "policy"] as const) {
        await send(page, `/${command}`);
        await expect(card(page, command)).toBeAttached({ timeout: 20_000 });
        await expect(note).toBeVisible();
        await expect(page.locator(".cc-shell")).toHaveAttribute("data-stage-chat", "closed");
        await expect(canvas).toBeVisible();
        await expect(items).toHaveCount(before);
        await note.getByRole("button").last().click();
        await expect(note).toHaveCount(0);
      }

      // A job that runs can be seen and stopped from the header without leaving the canvas.
      const made = await request.post(`${GATEWAY}/conversations`, { headers: headers(), data: { title: "Việc nền khi mở canvas" } });
      const { conversationId } = (await made.json()) as { conversationId: string };
      const started = await request.post(`${GATEWAY}/background-sessions`, {
        headers: headers(), data: { conversationId, text: "việc nền dài: canvas vẫn mở" },
      });
      const { sessionId } = (await started.json()) as { sessionId: string };
      const mark = page.locator("[data-background-sessions]");
      await expect(mark).toBeVisible({ timeout: 15_000 });
      await mark.focus();
      await mark.locator(`[data-stop-work="${sessionId}"]`).click();
      await expect(mark).toHaveCount(0, { timeout: 15_000 });
      await expect(items).toHaveCount(before);

      await send(page, "/inbox");
      const inbox = page.getByRole("dialog", { name: "Hộp thư" });
      await expect(inbox).toBeVisible({ timeout: 20_000 });
      await page.keyboard.press("Escape");
      await expect(inbox).toHaveCount(0);
      await expect(items).toHaveCount(before);
    } finally {
      // The node is shared with every other journey, which runs on the layout of this run.
      await chooseLayout(request, STAGE_RUN ? "stage" : "classic");
    }
  });
});
