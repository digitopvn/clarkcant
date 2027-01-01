import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * What the composer holds after a send.
 *
 * A sent message leaves the composer empty. A draft that outlives its send is one Enter away from
 * sending the same message again, and in Autonomous mode that repeats whatever the message asked
 * for. A send the node refuses gives the text back, so a failure never costs the person what they
 * typed. Only a browser can show both, because the draft is component state.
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

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

test("a sent message leaves the composer empty", async ({ page }) => {
  await openApp(page);
  const composer = page.locator("[data-composer]");

  await composer.fill(MESSAGE);
  await page.locator("[data-send]").click();

  // Empty while the turn is still running, which is when a second Enter would send it again.
  await expect(composer).toHaveValue("");
  await expect(page.locator('[data-role="user"]')).toHaveCount(1, { timeout: 15_000 });

  // And still empty once the reply has arrived: nothing puts the sent text back.
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });
  await expect(composer).toHaveValue("");
});

test("a refused send gives the typed text back", async ({ page }) => {
  await openApp(page);
  const composer = page.locator("[data-composer]");

  // Held until the test has looked at the composer mid-send, then refused. The preflight goes to the real
  // node; only the send itself is answered here.
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/messages/stream", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    await released;
    const origin = route.request().headers().origin ?? "*";
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      headers: { "access-control-allow-origin": origin, vary: "origin" },
      body: JSON.stringify({ code: "E2E_REFUSED", message: "the node refused this send" }),
    });
  });

  await composer.fill(MESSAGE);
  await page.locator("[data-send]").click();

  // Accepted: the composer empties before the node has answered.
  await expect(composer).toHaveValue("");
  release();

  // Refused: the text is back, the placeholder message is gone, and the failure is said.
  await expect(composer).toHaveValue(MESSAGE);
  await expect(page.locator('[data-role="user"]')).toHaveCount(0);
  await expect(page.locator('.cc-hint[data-statusline="false"]')).toContainText("the node refused this send");

  // The restored text is a working draft: sending it again goes through.
  await page.unroute("**/messages/stream");
  await page.locator("[data-send]").click();
  await expect(composer).toHaveValue("");
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });
});

test("a first message that never reaches the node says so and gives the start screen back", async ({ page }) => {
  await openApp(page);
  const composer = page.locator("[data-composer]");
  await expect(page.locator("[data-suggestion]").first()).toBeVisible();

  // The request fails in the network, the way it does when the node has gone away: no answer at all to word.
  await page.route("**/messages/stream", (route) =>
    route.request().method() === "POST" ? route.abort("connectionrefused") : route.continue(),
  );
  await composer.fill(MESSAGE);
  await page.locator("[data-send]").click();

  // Said in the interface's language, with what was kept and what to do next, not as the browser's "Failed to fetch".
  const failure = page.locator("[data-send-error='true']");
  await expect(failure).toContainText("không kết nối tới Clark");
  await expect(failure).toContainText("vẫn còn trong ô nhập");
  await expect(failure).not.toContainText("fetch");
  await expect(composer).toHaveValue(MESSAGE);

  // Nothing was sent, so the page is the start screen again rather than an empty transcript.
  await expect(page.locator(".cc-empty[data-leaving='false']")).toBeVisible();
  await expect(page.locator("[data-suggestion]").first()).toBeVisible();
  await expect(page.locator('[data-role="user"]')).toHaveCount(0);

  await page.unroute("**/messages/stream");
  await page.locator("[data-send]").click();
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });
  await expect(failure).toHaveCount(0);
});

test("a refused send of files alone keeps what was typed while it was on its way", async ({ page }) => {
  await openApp(page);
  const composer = page.locator("[data-composer]");
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/messages/stream", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await released;
    await route.abort("connectionrefused");
  });

  await page.locator("[data-attachment-input]").setInputFiles({ name: "ghi-chu.md", mimeType: "text/markdown", buffer: Buffer.from("# Ghi chú\n") });
  await expect(page.locator('[data-attachment-chip][data-attachment-state="ready"]')).toHaveCount(1);
  await composer.press("Enter");
  await expect(page.locator("[data-pending-files]")).toBeVisible();
  await composer.fill("gõ tiếp khi đang gửi");
  release();

  await expect(page.locator("[data-send-error='true']")).toBeVisible();
  await expect(composer).toHaveValue("gõ tiếp khi đang gửi");
});
