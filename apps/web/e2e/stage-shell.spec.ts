import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * The stage layout, with the chat closed.
 *
 * The person chooses it (a slash command, Settings or their voice), works on it with the drawer closed, opens and closes
 * the drawer, stops a reply, switches light and dark, and goes back to the classic layout with their history and draft
 * where they left them.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set; run this through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

/** Matched by the model fixture, which answers it with plain text and no card or effect. */
const MESSAGE = "thử audio giả lập";
const FIXTURE_REPLY = "Fixture đã nhận câu bạn nói";

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string") throw new Error("no local token");
  return parsed.localToken;
}

async function chooseLayout(request: APIRequestContext, layout: "classic" | "stage"): Promise<void> {
  const response = await request.put(`${GATEWAY}/preferences/experience.shell`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { value: layout },
  });
  expect(response.ok()).toBe(true);
}

async function openApp(page: Page): Promise<void> {
  await page.route("**/suggestions", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }),
  );
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function say(page: Page, text: string): Promise<void> {
  await page.locator("[data-composer]").fill(text);
  await page.locator("[data-composer]").press("Enter");
}

const shell = (page: Page) => page.locator(".cc-shell");

// The node is shared with every other journey, which expects the classic layout.
test.afterEach(async ({ request }) => {
  await chooseLayout(request, "classic");
});

test("a slash command picks the stage, and a typed request completes with the chat closed", async ({ page }) => {
  await openApp(page);
  await say(page, "/layout stage");
  await expect(shell(page)).toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "closed");
  await expect(page.locator("[data-stage-talk]")).toBeVisible();

  await say(page, MESSAGE);
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });

  // Only the current turn is on the stage; the conversation before it is in the drawer.
  await say(page, `${MESSAGE} lần hai`);
  await expect(page.locator('[data-role="user"]')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('[data-role="user"]')).toContainText("lần hai");

  // The choice is the node's, so it is still there after a reload.
  await page.reload();
  await expect(shell(page)).toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
});

test("the drawer holds the whole conversation, and closing it gives focus back", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  await say(page, MESSAGE);
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });
  await say(page, `${MESSAGE} thêm`);
  await expect(page.locator('[data-role="user"]')).toContainText("thêm", { timeout: 15_000 });
  const toggle = page.locator("[data-stage-chat-toggle]");

  await toggle.click();
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "open");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("[data-composer]")).toBeFocused();
  expect(await page.locator('[data-role="user"]').count()).toBeGreaterThanOrEqual(2);
  // The separate Stop belongs to the command bar; the drawer's composer keeps send and stop in one place.
  await expect(page.locator("[data-stage-stop]")).toHaveCount(0);

  await page.locator("[data-stage-chat-close]").click();
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "closed");
  await expect(toggle).toBeFocused();

  await page.locator("[data-composer]").focus();
  await page.keyboard.press("Control+j");
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "open");
  await page.keyboard.press("Escape");
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "closed");
  await expect(page.locator("[data-composer]")).toBeFocused();

  await toggle.focus();
  await page.keyboard.press("Control+k");
  await expect(page.locator("[data-composer]")).toBeFocused();
});

test("Stop on the command bar stops the reply being written", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  const stop = page.locator("[data-stage-stop]");
  await expect(stop).toBeDisabled();

  await say(page, "viết một câu trả lời thật dài");
  await expect(stop).toBeEnabled({ timeout: 15_000 });
  await expect(page.locator("[data-stage-status]")).toHaveAttribute("data-stage-status", "working");
  await stop.click();
  await expect(stop).toBeDisabled({ timeout: 15_000 });
  await expect(page.locator("[data-stage-status]")).toHaveAttribute("data-stage-status", "idle");
});

test("the header switches light and dark, each with the stage palette", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  const canvas = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--cc-canvas").trim().toUpperCase());

  await expect(page.locator("html")).toHaveAttribute("data-cc-theme", "light");
  await expect.poll(canvas).toBe("#F3F2EE");
  await page.locator("[data-stage-theme]").click();
  await expect(page.locator("html")).toHaveAttribute("data-cc-theme", "dark");
  await expect.poll(canvas).toBe("#07080C");
});

test("going back to classic from Settings keeps the history and the draft", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  await say(page, MESSAGE);
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });
  await say(page, `${MESSAGE} nữa`);
  await expect(page.locator('[data-role="user"]')).toContainText("nữa", { timeout: 15_000 });
  await expect(page.locator("[data-stage-stop]")).toBeDisabled({ timeout: 20_000 });
  await page.locator("[data-composer]").fill("một bản nháp chưa gửi");

  await page.locator("[data-settings]").click();
  await page.locator('[data-segmented="shell"] [data-segment="classic"]').click();
  await expect(shell(page)).not.toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
  await page.keyboard.press("Escape");

  await expect(page.locator("[data-composer]")).toHaveValue("một bản nháp chưa gửi");
  expect(await page.locator('[data-role="user"]').count()).toBeGreaterThanOrEqual(2);
  await expect(page.locator("[data-stage-talk]")).toHaveCount(0);
  // Nothing of the stage's palette stays behind.
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--cc-canvas").trim().toUpperCase()))
    .toBe("#F7F7F5");
});

test("a spoken command picks the stage", async ({ page, request }) => {
  await openApp(page);
  await say(page, MESSAGE);
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });

  // The words the fixture recognizer hears are set before the microphone opens.
  const response = await request.post(`${GATEWAY}/voice-fixture/words`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { words: "chuyển sang bố cục sân khấu" },
  });
  expect(response.status()).toBe(200);
  await page.locator('[data-voice-open="true"][type="button"]').click();
  await expect(shell(page)).toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
});
