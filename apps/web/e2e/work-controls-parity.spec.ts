import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { placedCard, test } from "./layout-journeys.ts";

/**
 * The summonable work controls in both languages at a desktop, a tablet and a phone width.
 *
 * Each command answers in the language the person chose, on a card or a dialog that fits the window, and a node refusal
 * behind one of them is read in that language too. The node writes the card's words from its own preference and the page
 * writes the chrome from its own, so both are set here and both are looked for.
 */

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

async function setLanguage(request: APIRequestContext, value: "vi" | "en"): Promise<void> {
  const answer = await request.put(`${GATEWAY}/preferences/experience.language`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { value },
  });
  expect(answer.ok()).toBe(true);
}

async function send(page: Page, text: string): Promise<void> {
  const composer = page.locator("[data-composer]");
  await composer.click();
  await composer.fill(text);
  await composer.press("Enter");
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

const WORDS = {
  vi: {
    processes: "Việc đang chạy",
    automations: "Việc tự động",
    projects: "Dự án",
    policy: "Chế độ và quyền đã nhớ",
    inbox: "Hộp thư",
    settings: "Cài đặt",
    refused: "Đang dừng khẩn cấp",
  },
  en: {
    processes: "Running work",
    automations: "Automations",
    projects: "Projects",
    policy: "Mode and saved permissions",
    inbox: "Inbox",
    settings: "Settings",
    refused: "the node is stopped",
  },
} as const;

const SIZES = [
  { width: 1440, height: 900 },
  { width: 768, height: 1024 },
  { width: 375, height: 812 },
] as const;

test.afterEach(async ({ request }) => setLanguage(request, "vi"));

for (const locale of ["vi", "en"] as const) {
  for (const size of SIZES) {
    test(`work controls answer in ${locale} at ${String(size.width)} px`, async ({ page, request }) => {
      const words = WORDS[locale];
      await setLanguage(request, locale);
      await page.setViewportSize(size);
      await page.addInitScript((chosen) => localStorage.setItem("cc.locale", chosen), locale);
      await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
      await expect(page.locator("[data-composer]")).toBeVisible();

      for (const command of ["processes", "automations", "projects", "policy"] as const) {
        // The card this command just placed: the stage lifts it out of its reply, where earlier ones may stay.
        const cards = page.locator(`[data-command="${command}"]`);
        await expect(page.locator("[data-composer]")).toBeEnabled();
        const before = await cards.count();
        await send(page, `/${command}`);
        await expect(cards).toHaveCount(before + 1, { timeout: 20_000 });
        const card = await placedCard(page, `[data-command="${command}"]`, before);
        await expect(card).toBeVisible();
        await expect(card).toContainText(words[command]);
        await expectNoSidewaysScroll(page);
      }

      await send(page, "/inbox");
      const inbox = page.getByRole("dialog", { name: words.inbox });
      await expect(inbox).toBeVisible({ timeout: 20_000 });
      await expectNoSidewaysScroll(page);
      await page.keyboard.press("Escape");
      await expect(inbox).toHaveCount(0);

      // A refusal behind a summoned view is said in the same language; only the node's answer is replaced.
      await page.route(
        (url) => url.port === NODE_PORT && url.pathname === "/memory",
        (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "EMERGENCY_STOPPED", message: "the node is stopped" }) }),
      );
      await send(page, "/memory");
      const settings = page.getByRole("dialog", { name: words.settings });
      await expect(settings).toBeVisible({ timeout: 20_000 });
      await expect(settings).toContainText(words.refused, { timeout: 10_000 });
      if (locale === "vi") await expect(settings).not.toContainText("the node is stopped");
      await expectNoSidewaysScroll(page);
      await page.keyboard.press("Escape");
      await expect(settings).toHaveCount(0);

      await send(page, "/terminal");
      const terminal = page.locator('[data-host-card="terminal-session"]').last();
      await expect(terminal).toBeVisible({ timeout: 20_000 });
      await expectNoSidewaysScroll(page);
      await terminal.locator("[data-terminal-kill]").click();

      await send(page, "/voice");
      await expect(page.locator('[data-voice-open="true"]').first()).toBeVisible({ timeout: 20_000 });
      await expectNoSidewaysScroll(page);
    });
  }
}
