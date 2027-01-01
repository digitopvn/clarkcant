import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * What the page does when a reply, a socket or a setting changes under it.
 *
 * The unit tests hold the rules; these hold what only a browser can: that the request really is let go of, that what the
 * person reads stays true after a voice connection drops, and that a file alone is a message.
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

const composer = (page: Page) => page.locator("textarea[aria-label='Nhập tin nhắn']");

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

for (const [width, height] of [[1440, 900], [375, 700]] as const) {
  test(`a file with no words is sent and answered at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openApp(page);
    await page.locator("[data-attachment-input]").setInputFiles([
      { name: "chi-co-tep.md", mimeType: "text/markdown", buffer: Buffer.from("# Ghi chú\nchỉ có tệp này\n") },
    ]);
    await expect(page.locator('[data-attachment-chip][data-attachment-state="ready"]')).toHaveCount(1);
    await page.locator("[data-send]").click();

    await expect(page.locator('[data-role="assistant"]').last()).toContainText("chỉ có tệp này", { timeout: 20_000 });
    const sent = page.locator('[data-role="user"]');
    await expect(sent).toHaveCount(1);
    await expect(sent).toContainText("chi-co-tep.md");
    await expect(page.locator("[data-attachment-chip]")).toHaveCount(0);
  });
}

test("leaving a reply for a new conversation lets go of its stream", async ({ page }) => {
  await openApp(page);
  await composer(page).fill("viết một câu trả lời thật dài");
  await composer(page).press("Enter");
  await expect(page.getByText(/Đoạn 3\./).first()).toBeVisible({ timeout: 15_000 });

  const abandoned = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/messages/stream"));
  await page.locator('[data-home="true"]').click();
  await abandoned;

  await expect(page.locator(".cc-empty")).toBeVisible();
  await expect(page.getByText(/Đoạn 3\./)).toHaveCount(0);
});

test("a voice connection that drops on its own is not reported as ended by the person", async ({ page }) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/voice/u, (route) => {
    socket = route;
    route.connectToServer();
  });
  await openApp(page);
  await page.locator('[data-voice-open="true"]').click();
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });

  await socket!.close();

  await expect(page.locator('[data-voice-state="failed"]').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("[data-voice-try-again]")).toBeVisible();
  await expect(page.locator("[data-voice-ended]")).toHaveCount(0);
});

test("a model chosen while the page is open stops the start screen asking for one", async ({ page }) => {
  let model = false;
  await page.route("**/readiness", async (route) => {
    const answer = await route.fetch();
    await route.fulfill({ response: answer, json: { ...((await answer.json()) as object), model } });
  });
  await page.route("**/model-pool/cycle", (route) => route.fulfill({ json: {} }));
  await openApp(page);
  const setup = page.locator(".cc-setup-card");
  await expect(setup).toBeVisible();

  model = true;
  await page.keyboard.press("Control+]");
  await expect(setup).toHaveCount(0);
});

test("Open on an earlier conversation does not drop what is being written", async ({ page }) => {
  await openApp(page);
  await composer(page).fill("cho tui xem biểu đồ");
  await composer(page).press("Enter");
  await expect(page.locator('[data-role="assistant"]').first()).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-home="true"]').click();
  await composer(page).fill("/sessions");
  await composer(page).press("Escape");
  await composer(page).press("Enter");
  const open = page.locator('.cc-row[data-role="assistant"] [data-command="sessions"]').last().getByRole("button", { name: "Mở" }).first();
  await expect(open).toBeVisible({ timeout: 20_000 });

  await composer(page).fill("câu đang viết dở");
  await open.click();
  await expect(page.locator("[data-intent-notice]")).toContainText("Hội thoại này còn dở");
  await expect(composer(page)).toHaveValue("câu đang viết dở");
});

test("an install that runs without some permissions says so and leads to them", async ({ page }) => {
  await page.route("**/packages/install", (route) =>
    route.fulfill({
      json: {
        installed: { packageId: "com.acme.dashboard", version: "1.0.0" },
        pendingCapabilities: [{ ref: "calendar.read@1", approvalId: "appr_review" }],
        deniedCapabilities: ["mail.send@1"],
      },
    }),
  );
  await openApp(page);
  await composer(page).fill("tìm gói");
  await composer(page).press("Enter");
  // Another spec may have installed it on this shared node; a listing with nothing to press has nothing to check here.
  const listed = page.locator("[data-marketplace-package]").filter({ has: page.locator("[data-install-package]") }).first();
  await expect(listed).toBeVisible({ timeout: 20_000 });
  await listed.locator("[data-install-package]").click();

  const state = listed.locator("[data-install-state='installed']");
  await expect(state).toContainText("Đã cài.");
  await expect(state).toContainText("đang chờ bạn duyệt");
  await expect(state).toContainText("bị chế độ thực thi của bạn từ chối");
  await listed.locator("[data-install-review-permissions]").click();
  await expect(page.getByRole("dialog").locator('[data-inbox-panel="ready"]')).toBeVisible({ timeout: 20_000 });
});
