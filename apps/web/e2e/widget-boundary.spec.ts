import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * A widget that throws while it is drawn takes its own place and nothing else.
 *
 * The node's answer is altered on its way to the page so that one renderer throws, which is what a damaged or
 * unexpected record does. Without a boundary React removes the whole tree and the app is blank: no composer, no
 * history, no way out but a reload that draws the same widget and goes blank again.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

/** A value `String()` cannot turn into text, so any renderer that words it throws. */
const UNDRAWABLE = { toString: 0, valueOf: 0 };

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

/** Change what the node answers on one route, the way a damaged record would read. */
async function alter(route: Route, change: (body: Record<string, unknown>) => void): Promise<void> {
  const response = await route.fetch();
  if (!response.ok()) return route.fulfill({ response });
  const body = (await response.json()) as Record<string, unknown>;
  change(body);
  await route.fulfill({ response, json: body });
}

const TIMELINE = /\/conversations\/[^/]+\/timeline(\?|$)/u;
const LIVE = /\/conversations\/[^/]+\/widgets\/[^/]+\/live(\?|$)/u;

/** The conversation around the widget is still there and still takes a message. */
async function appIsUsable(page: Page, said: string): Promise<void> {
  await expect(page.locator("[data-composer='true']")).toBeVisible();
  await expect(page.locator("[data-role='user'] [data-bubble='user']").filter({ hasText: said }).first()).toBeVisible();
}

test("a widget in the conversation that throws leaves the app usable, and can be tried again", async ({ page }) => {
  test.setTimeout(90_000);
  await openApp(page);
  const before = await page.locator("[data-action-widget]").count();
  await say(page, "đặt nút view");
  await expect(page.locator("[data-action-widget]")).toHaveCount(before + 1, { timeout: 20_000 });

  await page.route(TIMELINE, (route) =>
    alter(route, (body) => {
      for (const instance of (body.instances ?? []) as { definitionId: string; props: Record<string, unknown> }[]) {
        if (instance.definitionId === "canvas.action@1") instance.props = { ...instance.props, label: UNDRAWABLE };
      }
    }),
  );
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });

  const failed = page.locator("[data-widget-failed]").first();
  await expect(failed).toBeVisible({ timeout: 20_000 });
  await appIsUsable(page, "đặt nút view");

  // The node answers as it should again: Try again reads the widget afresh and draws it.
  await page.unroute(TIMELINE);
  await failed.locator("[data-widget-retry]").click();
  await expect(page.locator("[data-widget-failed]")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator("[data-action-widget]").first()).toBeVisible();
});

/** The surface's own arrangement cannot be drawn: a fault no single part of it holds. */
function breakLayout(body: Record<string, unknown>): void {
  (body.spec as { layout?: unknown }).layout = { kind: "card", label: UNDRAWABLE, children: [] };
}

test("a pinned surface that throws can be tried again or unpinned", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const before = await page.locator("[data-layout-root]").count();
  await say(page, "bố cục bảng điều khiển");
  await expect(page.locator("[data-layout-root]")).toHaveCount(before + 1, { timeout: 30_000 });

  await page.route(LIVE, (route) => alter(route, breakLayout));
  const openCurrent: Locator = page.locator("[data-open-live]").last();
  await openCurrent.click();

  const pinned = page.locator("[data-pin-live]").last();
  await expect(pinned.locator("[data-widget-failed]")).toBeVisible({ timeout: 20_000 });
  await appIsUsable(page, "bố cục bảng điều khiển");

  await page.unroute(LIVE);
  await pinned.locator("[data-widget-retry]").click();
  await expect(pinned.locator("[data-layout-root]")).toBeVisible({ timeout: 20_000 });

  // And the other way out: a surface that keeps failing is taken off.
  await page.route(LIVE, (route) => alter(route, breakLayout));
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  const again = page.locator("[data-pin-live]").last();
  await expect(again.locator("[data-widget-remove]")).toBeVisible({ timeout: 20_000 });
  await again.locator("[data-widget-remove]").click();
  await expect(page.locator("[data-pin-live]")).toHaveCount(0, { timeout: 20_000 });
  await appIsUsable(page, "bố cục bảng điều khiển");
});

test("one part of a composed surface that throws leaves the other parts drawn", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const before = await page.locator("[data-layout-root]").count();
  await say(page, "bố cục bảng điều khiển");
  await expect(page.locator("[data-layout-root]")).toHaveCount(before + 1, { timeout: 30_000 });

  await page.route(LIVE, (route) =>
    alter(route, (body) => {
      const sections = (body.sections ?? []) as { definitionRef: { id: string }; props: Record<string, unknown> }[];
      const first = sections.find((section) => section.definitionRef.id === "canvas.metrics@1");
      if (first !== undefined) first.props = { ...first.props, title: UNDRAWABLE };
    }),
  );
  await page.locator("[data-open-live]").last().click();

  const pinned = page.locator("[data-pin-live]").last();
  await expect(pinned.locator("[data-section-id] [data-widget-failed]")).toHaveCount(1, { timeout: 20_000 });
  // The other figures and the table under them are still drawn.
  await expect(pinned.locator("[data-slot='metrics']")).toHaveCount(2);
  await expect(pinned.getByText("Nhịp làm việc").first()).toBeVisible();
  await expect(pinned.locator("[data-slot='table']")).toHaveCount(1);
  await expect(pinned.locator("[data-layout-root]")).toBeVisible();
  await page.unroute(LIVE);
});

test("an error outside any widget says what happened and offers to reload, not a blank page", async ({ page }) => {
  test.setTimeout(90_000);
  await openApp(page);
  await say(page, "câu này sẽ hỏng khi vẽ lại");
  await expect(page.locator("[data-bubble='user']").filter({ hasText: "câu này sẽ hỏng" })).toBeVisible({ timeout: 20_000 });

  await page.route(TIMELINE, (route) =>
    alter(route, (body) => {
      // A message whose parts are not parts: the transcript itself throws, outside every widget.
      for (const message of (body.messages ?? []) as { blocks: unknown[] }[]) message.blocks = [null];
    }),
  );
  await page.reload();

  const failed = page.locator("[data-app-failed]");
  await expect(failed).toBeVisible({ timeout: 20_000 });

  await page.unroute(TIMELINE);
  await failed.getByRole("button").click();
  await appIsUsable(page, "câu này sẽ hỏng khi vẽ lại");
});
