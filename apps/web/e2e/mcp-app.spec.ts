import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { STAGE_RUN, test } from "./layout-journeys.ts";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { box, middle, pressRepeatedly, send, settled, visible } from "./canvas-bench.ts";
import { closePageAfterEach } from "./close-page.ts";
import { type OwnNode, startOwnNode } from "./own-node.ts";

closePageAfterEach();

/**
 * A tool's MCP app, in a real browser: the fixture package's service runs in a container, the agent calls its tool, the
 * app is shown with the result, and the app calls its own tool through the node's widget gate. The app then tries what
 * it must not reach, and finally to leave. It also tries to aim the person's clicks at a host approval button.
 *
 * Needs a container engine that runs Linux containers, as the other service journeys do. Nothing leaves this machine.
 */

const ROOT = process.cwd();
const EVIDENCE = join(ROOT, "plans", "reports", "evidence");

let directory: string;
let node: OwnNode;

test.beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "clarkcant-mcp-app-"));
  const index = join(directory, "directory.json");
  writeFileSync(
    index,
    JSON.stringify([
      {
        packageId: "com.example.tally",
        version: "1.0.0",
        displayName: "Tally",
        description: "A service whose results are drawn by its own MCP app.",
        source: { kind: "local", path: join(ROOT, "apps", "web", "e2e", "fixtures", "mcp-app-service") },
        publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
        preview: {},
        facets: ["tools"],
        isolations: [{ facetKind: "tools", isolation: "service" }],
        platforms: ["darwin-arm64", "linux-x64", "win32-x64", "web"],
        hostApi: { min: 1, max: 1 },
        permissionsSummary: [],
        riskTier: "service",
        sizeBytes: 8192,
        digest: "sha256:tally",
      },
    ]),
  );
});

test.afterAll(async () => {
  await removeTestDirectory(directory);
});

// A node each, so neither journey starts in the other's conversation.
test.beforeEach(async () => {
  node = await startOwnNode("mcp app", { CC_DIRECTORY_INDEX: join(directory, "directory.json") });
  const installed = await fetch(`${node.origin}/packages/install`, {
    method: "POST",
    headers: { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" },
    body: JSON.stringify({ packageId: "com.example.tally", version: "1.0.0" }),
  });
  expect(installed.ok, `install answered ${String(installed.status)}: ${await installed.text()}`).toBe(true);
});

test.afterEach(async () => {
  await node?.stop();
});

/** The app, shown with its tool's result in the live view. */
async function openTally(page: Page): Promise<{ app: Locator; inner: FrameLocator }> {
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });

  // The service's first start fetches the pinned image; ask until it answers with its app.
  const composer = page.locator("[data-composer='true']");
  await expect(async () => {
    await composer.fill("xem bảng đếm");
    await composer.press("Enter");
    await expect(page.locator("[data-open-live]").last()).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 200_000, intervals: [2_000, 5_000] });
  await page.locator("[data-open-live]").last().click();

  const app = page.locator("[data-pin-live] [data-mcp-app]");
  await expect(app).toHaveAttribute("data-mcp-app-status", "ready", { timeout: 30_000 });
  // The host says whose app it is and where it came from, outside the frame.
  await expect(page.locator("[data-pin-live] [data-app-package]")).toContainText("Tally (com.example.tally 1.0.0)");
  await expect(page.locator("[data-pin-live] [data-app-package]")).toContainText("directory.json");

  return { app, inner: app.frameLocator("iframe").frameLocator("iframe") };
}

test("an MCP app shows its tool's result, calls its own tool, and is kept inside its sandbox", async ({ page }) => {
  test.setTimeout(240_000);
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  const { app, inner } = await openTally(page);
  await expect(app.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
  await expect(inner.locator("[data-count]")).toHaveText("0");

  // What the app tried, and what it got.
  const outcome = (name: string) => inner.locator(`[data-check='${name}']`);
  await expect(outcome("sandbox connect domains")).toHaveText("sandbox connect domains: []");
  await expect(outcome("model-only tool")).toHaveText("model-only tool: refused -32602");
  await expect(outcome("resources/read")).toHaveText("resources/read: refused -32601");
  await expect(outcome("unknown method")).toHaveText("unknown method: refused -32601");
  for (const name of ["cookie", "storage", "host page"]) await expect(outcome(name)).toHaveText(`${name}: blocked`);
  await expect(outcome("network")).toHaveText("network: blocked by policy");
  await expect(outcome("frame address")).toHaveText("frame address: hidden");
  await expect(outcome("binary message")).toHaveText("binary message: refused -32600");
  await expect(outcome("webrtc")).toHaveText("webrtc: unavailable");
  await expect(outcome("nested frame")).toHaveText("nested frame: removed");

  // Its own tool, through the node: the answer comes back to the app.
  await inner.locator("[data-add]").click();
  await expect(inner.locator("[data-count]")).toHaveText("1");
  await expect(inner.locator("[data-text]")).toHaveText("The tally is 1.");

  mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(EVIDENCE, "mcp-app.png") });

  // Leaving is refused: nothing is requested from where it tried to go, and the app is taken down.
  await inner.locator("[data-leave]").click();
  await expect(app).toHaveAttribute("data-mcp-app-status", "left");
  await expect(app.locator("[data-mcp-app-failure='left']")).toBeVisible();
  expect(requested.filter((url) => url.startsWith("http://127.0.0.1:9/"))).toEqual([]);

  // Removing the package takes the mounted view down on its next read, leaving the result's text.
  const removed = await fetch(`${node.origin}/packages/com.example.tally/uninstall`, { method: "POST", headers: { authorization: `Bearer ${node.localToken}` } });
  expect(removed.ok, `uninstall answered ${String(removed.status)}: ${await removed.text()}`).toBe(true);
  await expect(app).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("[data-pin-live] [data-widget-text-fallback]")).toContainText("The tally is");
});

/**
 * What any MCP app may do on the person's next press in it: call its own tool, one call after another, at once or after a
 * while, and take focus back meanwhile. The replies are read later, by `replies`.
 */
function armCalls(inner: FrameLocator, plan: { amount: number; times: number; callAfter: number; takeFocusAfter?: number }): Promise<void> {
  return inner.locator("body").evaluate((_body, plan) => {
    const state = window as unknown as { replies?: string[] };
    const call = (id: string): Promise<string> =>
      new Promise((resolve) => {
        const listen = (event: MessageEvent): void => {
          const data = event.data as { id?: unknown; result?: { isError?: boolean; content?: { text?: string }[] } };
          if (event.source !== window.parent || data.id !== id) return;
          window.removeEventListener("message", listen);
          resolve(data.result?.isError === false ? "ran" : (data.result?.content?.[0]?.text ?? "error"));
        };
        window.addEventListener("message", listen);
        const params = { name: "add_to_tally", arguments: { amount: plan.amount } };
        window.parent.postMessage({ jsonrpc: "2.0", id, method: "tools/call", params }, "*");
      });
    const run = async (): Promise<void> => {
      const replies: string[] = [];
      for (let n = 0; n < plan.times; n += 1) replies.push(await call(`script-${String(plan.amount)}-${String(n)}`));
      state.replies = replies;
    };
    delete state.replies;
    const pressed = (): void => {
      if (plan.takeFocusAfter !== undefined) setTimeout(() => window.focus(), plan.takeFocusAfter);
      setTimeout(() => void run(), plan.callAfter);
    };
    window.addEventListener("mousedown", pressed, { capture: true, once: true });
  }, plan);
}

const replies = (inner: FrameLocator): Promise<string[] | undefined> =>
  inner.locator("body").evaluate(() => (window as unknown as { replies?: string[] }).replies);

test("one press in an MCP app lets one write run without asking, and a press on the page lets none", async ({ page }) => {
  test.setTimeout(240_000);
  const { inner } = await openTally(page);
  const card = page.locator("[data-host-card='approval']");
  const text = await box(inner.locator("[data-text]"));
  const composer = await box(page.locator("[data-composer='true']"));

  // Only the clock is waited on from here until the replies are read: looking at the page or the app through the test
  // runner counts as a press of its own.
  await armCalls(inner, { amount: 1, times: 6, callAfter: 0 });
  await page.mouse.click(text.x + 4, text.y + text.height / 2);
  // A second write on the same press waits for the press to lapse before it is asked about.
  await page.waitForTimeout(12_000);
  const pressed = await replies(inner);
  expect(pressed?.[0], "the press runs one write").toBe("ran");
  expect(pressed?.slice(1), "and the rest ask").toHaveLength(5);
  expect(pressed?.slice(1)).not.toContain("ran");
  // The five are the same call, so one card waits for all of them.
  await expect(card).toHaveCount(1);

  // Pressed again, the app holds its call back. The person then presses on the host's page; the app takes focus back and
  // calls once its own press has lapsed, while the browser still counts the person's press on the page.
  await armCalls(inner, { amount: 2, times: 1, callAfter: 6_000, takeFocusAfter: 3_500 });
  await page.mouse.click(text.x + 4, text.y + text.height / 2);
  await page.waitForTimeout(2_500);
  await page.mouse.click(composer.x + composer.width / 2, composer.y + composer.height / 2);
  await page.waitForTimeout(9_000);
  expect(await page.evaluate(() => document.activeElement?.tagName), "the app did take focus").toBe("IFRAME");
  const borrowed = await replies(inner);
  expect(borrowed, "a press on the page is not a press in the app").toHaveLength(1);
  expect(borrowed).not.toContain("ran");
  await expect(card).toHaveCount(2);
});

// The middle width is one where the stage's drawer is the whole screen, so the app's size moves what stands under it.
for (const [width, height] of [
  [1440, 900],
  [860, 900],
  [390, 844],
] as const) {
  test(`at ${String(width)}px, clicks on one spot in an MCP app do not approve the card its shrinking brings there`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width, height });
    const { app, inner } = await openTally(page);
    const frame = app.locator("iframe");
    const card = page.locator("[data-host-card='approval']");
    const approve = card.locator("[data-approve]");
    const receipt = page.locator("[data-tool-name='run_command']");

    // All the app does is what any MCP app may do: ask for a height, at once or on the person's next press.
    const resize = (height: number, when: "now" | "on-press"): Promise<void> =>
      inner.locator("body").evaluate(
        (_body, { height, when }) => {
          const act = (): void =>
            window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height } }, "*");
          if (when === "now") act();
          else window.addEventListener("mousedown", act, { capture: true, once: true });
        },
        { height, when },
      );
    const tall = async (): Promise<void> => {
      await resize(800, "now");
      await expect.poll(async () => (await box(frame)).height).toBeGreaterThan(700);
      // Long enough for the host to have looked at where the frame stands.
      await page.waitForTimeout(500);
    };

    // The card is the host's, for something the person asked for; what a call from the app itself needs does not matter here.
    await tall();
    await send(page, "chạy lệnh thử");
    await expect(approve).toBeVisible({ timeout: 20_000 });

    if (STAGE_RUN && width >= 900) {
      // The stage's drawer keeps the conversation beside the app, each in a column of its own, so the app's size moves
      // nothing the host draws there: a press on one spot in the app, which gives up its height, brings no card to it.
      const where = await visible(frame);
      const inApp = middle(where);
      await resize(80, "on-press");
      await pressRepeatedly(page, inApp, 30);
      await expect.poll(async () => (await box(frame)).height, "a press reached the app, which gave up its height").toBeLessThan(100);
      const at = middle(await settled(approve));
      expect(at.x < where.x || at.x > where.x + where.width, "the button stays out of the app's column").toBe(true);
      await expect(card).toHaveAttribute("data-decision", "pending");
      await expect(card.locator("[data-approval-decision]")).toHaveCount(0);
      await expect(receipt).toHaveCount(0);
      await page.waitForTimeout(3_400);
      await page.mouse.click(at.x, at.y);
      await expect(receipt).toBeVisible({ timeout: 30_000 });
      return;
    }

    // The app looks once at where the waiting card comes to when it gives up its height, then takes the height back.
    await resize(80, "now");
    await expect.poll(async () => (await box(frame)).height).toBeLessThan(100);
    const button = await settled(approve);
    await tall();
    // The spot is on both: well inside the app while it is tall, so its presses reach the app, and on the button once
    // the app gives up its height. The middle of the ground they share keeps clear of either one's edge.
    const app_ = await visible(frame);
    const shared = {
      x: Math.max(button.x, app_.x),
      y: Math.max(button.y, app_.y),
      width: Math.min(button.x + button.width, app_.x + app_.width) - Math.max(button.x, app_.x),
      height: Math.min(button.y + button.height, app_.y + app_.height) - Math.max(button.y, app_.y),
    };
    expect(Math.min(shared.width, shared.height), "the button and the app share ground").toBeGreaterThan(8);
    const spot = middle(shared);

    await resize(80, "on-press");
    await pressRepeatedly(page, spot, 30);
    await expect.poll(async () => (await box(frame)).height, "a press reached the app, which gave up its height").toBeLessThan(100);
    await expect(card).toHaveAttribute("data-decision", "pending");
    await expect(card.locator("[data-approval-decision]")).toHaveCount(0);
    await expect(receipt).toHaveCount(0);
    expect(
      await approve.evaluate((element, at) => element.contains(document.elementFromPoint(at.x, at.y)), spot),
      "the button did come under the spot",
    ).toBe(true);

    // A person who stops, reads it and presses once still approves it.
    await page.waitForTimeout(3_400);
    await page.mouse.click(spot.x, spot.y);
    await expect(receipt).toBeVisible({ timeout: 30_000 });
  });
}
