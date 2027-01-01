import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * An embedded frame the person used in the stage's chat drawer is still the same frame after the drawer closes.
 *
 * What runs inside a frame (a video's position, what was typed into it) is lost when the frame is removed or moved, and
 * cannot be read from outside it, so closing the drawer, which is closing a view, must leave it alone. The vendor's page
 * is stood in for by one that draws a number at each load and has a field to type in.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set; run this through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

const MESSAGE = "thử audio giả lập";
const STAND_IN = `<!doctype html><title>stand-in</title><input id="note" aria-label="note"><p id="boot"></p>
<script>document.getElementById("boot").textContent = String(Math.random());</script>`;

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

async function say(page: Page, text: string): Promise<void> {
  await page.locator("[data-composer]").fill(text);
  await page.locator("[data-composer]").press("Enter");
}

// The web build's policy frames only this machine, so the vendor's frame is let through it: what is under test is what
// the stage does with a frame, not where it came from.
test.use({ bypassCSP: true });

test.afterEach(async ({ request }) => {
  await chooseLayout(request, "classic");
});

/*
 * The stage keeps the newest thing made until a later turn makes something else. After words alone the video is still
 * that, and a wide window's drawer draws it as a card beside the Orb. After a new card it is not, and in a narrower
 * window it stays a row of the transcript, kept only because it is in use.
 */
for (const [where, size, later] of [
  ["a card", { width: 1280, height: 720 }, MESSAGE],
  ["a transcript row", { width: 880, height: 700 }, "đặt thẻ trạng thái"],
] as const) {
  test(`a video used in the drawer, drawn as ${where}, keeps running when the drawer closes`, async ({ page, request }) => {
    await page.setViewportSize(size);
    let loads = 0;
    await page.context().route("https://www.youtube-nocookie.com/**", (route) => {
      loads += 1;
      return route.fulfill({ status: 200, contentType: "text/html", body: STAND_IN });
    });
    await page.route("**/suggestions?language=*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }));
    await chooseLayout(request, "stage");
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
    await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });

    await say(page, "video youtube");
    const iframe = page.locator("iframe[data-video-id]");
    await expect(iframe).toHaveCount(1, { timeout: 20_000 });
    // A later turn: the video is no longer the current one.
    const inCard = where === "a card";
    await say(page, later);
    await expect(page.locator('[data-role="user"]', { hasText: later })).toBeVisible({ timeout: 15_000 });
    await expect(iframe).toHaveCount(inCard ? 1 : 0, { timeout: 15_000 });

    // The later reply has finished: nothing is still being written when the person turns to the video.
    await expect(page.locator("[data-stop]")).toHaveCount(0, { timeout: 15_000 });

    await page.locator("[data-stage-chat-toggle]").click();
    const inside = page.frameLocator("iframe[data-video-id]");
    // Clicked again if the drawer's rows were still settling and the frame moved from under the pointer.
    await expect(async () => {
      await inside.locator("#note").click();
      expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
    }).toPass();
    await page.keyboard.type("giữ lại");
    const boot = await inside.locator("#boot").textContent();
    const loaded = loads;
    await expect(page.locator("[data-stage-result] iframe[data-video-id]")).toHaveCount(inCard ? 1 : 0);

    const sameFrame = async (): Promise<void> => {
      await expect(iframe).toHaveCount(1);
      await expect(inside.locator("#note")).toHaveValue("giữ lại");
      await expect(inside.locator("#boot")).toHaveText(boot ?? "");
      expect(loads).toBe(loaded);
    };

    await page.locator("[data-stage-chat-close]").click();
    await expect(page.locator(".cc-shell")).toHaveAttribute("data-stage-chat", "closed");
    await sameFrame();
    await expect(iframe).toBeVisible();
    await page.screenshot({ path: join("/tmp/orb/shots/qa", `embed-closed-${inCard ? "card" : "row"}.png`) });

    // Another turn that makes something new while the drawer is closed, then the drawer again: what is in use stays.
    await say(page, "đặt thẻ tiến độ");
    await expect(page.locator('[data-role="user"]', { hasText: "tiến độ" })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("[data-widget-role='progress']")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("[data-stop]")).toHaveCount(0, { timeout: 15_000 });
    await sameFrame();
    await page.locator("[data-stage-chat-toggle]").click();
    await sameFrame();
  });
}
