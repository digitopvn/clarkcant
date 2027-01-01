import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type BrowserContext, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * The message being written in the desktop window, through a restart of the app.
 *
 * A restart ends the tab and keeps the profile, so here it is the page closed and another one opened in the same context:
 * session storage is new, local storage is the one the last page left. The shell's half is one bridge verb that names the
 * node's token and home, played here; that the real shell keeps its profile's storage across an exit is proven by hand.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set; run this through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const MESSAGE = "thử audio giả lập";
const FIXTURE_REPLY = "Fixture đã nhận câu bạn nói";
const DRAFT = "nháp chưa gửi, còn đủ dấu";

const identity = (): { localToken: string; nodeId: string } =>
  JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken: string; nodeId: string };

/** One launch of the desktop app on a home. `recent` is the conversation its start screen offers to go back to. */
async function launch(context: BrowserContext, options: { homeId?: string; recent?: string } = {}): Promise<Page> {
  const page = await context.newPage();
  const { localToken, nodeId } = identity();
  await page.addInitScript((session) => {
    (window as unknown as Record<string, unknown>).clarkcant = { getSession: async () => ({ ok: true, session }) };
  }, { baseUrl: GATEWAY, token: localToken, homeId: options.homeId ?? nodeId });
  await page.route("**/suggestions?language=*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      headers: { "access-control-allow-origin": "*" },
      body: JSON.stringify({
        items: options.recent === undefined ? [] : [{
          suggestionId: "sug_recent",
          label: "Continue the last conversation",
          text: "Continue",
          source: "conversation",
          sourceLabel: "earlier",
          at: "2026-01-01T00:00:00.000Z",
          ref: options.recent,
        }],
      }),
    }),
  );
  await page.goto(`/?gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  return page;
}

const composer = (page: Page) => page.locator("[data-composer]");

async function openRecent(page: Page): Promise<void> {
  await page.locator("[data-suggestion]").first().click();
  await expect(page.locator('[data-role="user"]')).toHaveCount(1, { timeout: 15_000 });
}

test("an unsent draft comes back after a restart, on its own home and conversation only", async ({ context }) => {
  let page = await launch(context);

  // Written before there is any conversation.
  await composer(page).fill("lượt đầu chưa gửi");
  await page.close();
  page = await launch(context);
  await expect(composer(page)).toHaveValue("lượt đầu chưa gửi");

  // Sent: it does not come back, and the conversation it began starts empty.
  await composer(page).fill(MESSAGE);
  await page.locator("[data-send]").click();
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });
  const recent = await page.evaluate(() => window.sessionStorage.getItem("cc_conversation"));
  expect(recent).not.toBeNull();
  await page.close();
  page = await launch(context, { recent: recent! });
  await expect(composer(page)).toHaveValue("");
  await openRecent(page);
  await expect(composer(page)).toHaveValue("");

  // A command that leaves the conversation is used up there too: going back does not find it waiting.
  await composer(page).fill("/new");
  await page.locator("[data-send]").click();
  await expect(page.locator('[data-role="user"]')).toHaveCount(0);
  await page.close();
  page = await launch(context, { recent: recent! });
  await expect(composer(page)).toHaveValue("");
  await openRecent(page);
  await expect(composer(page)).toHaveValue("");

  // A reply half written in that conversation.
  await composer(page).fill(DRAFT);
  await page.close();

  // Another home on the same profile sees neither a draft nor the other home's.
  page = await launch(context, { homeId: "node_elsewhere", recent: recent! });
  await expect(composer(page)).toHaveValue("");
  await openRecent(page);
  await expect(composer(page)).toHaveValue("");
  await page.close();

  // The start screen does not show the conversation's draft; the conversation does, and nothing was sent.
  page = await launch(context, { recent: recent! });
  await expect(composer(page)).toHaveValue("");
  await openRecent(page);
  await expect(composer(page)).toHaveValue(DRAFT);
  await expect(page.locator('[data-role="user"]')).toHaveCount(1);

  // Cleared by hand: it stays cleared.
  await composer(page).fill("");
  await page.close();
  page = await launch(context, { recent: recent! });
  await openRecent(page);
  await expect(composer(page)).toHaveValue("");
});
