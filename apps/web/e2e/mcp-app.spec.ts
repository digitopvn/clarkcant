import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { closePageAfterEach } from "./close-page.ts";
import { type OwnNode, startOwnNode } from "./own-node.ts";

closePageAfterEach();

/**
 * A tool's MCP app, in a real browser: the fixture package's service runs in a container, the agent calls its tool, the
 * app is shown with the result, and the app calls its own tool through the node's widget gate. The app then tries what
 * it must not reach, and finally to leave.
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
  node = await startOwnNode("mcp app", { CC_DIRECTORY_INDEX: index });
});

test.afterAll(async () => {
  await node?.stop();
  await removeTestDirectory(directory);
});

test("an MCP app shows its tool's result, calls its own tool, and is kept inside its sandbox", async ({ page }) => {
  test.setTimeout(240_000);
  const headers = { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" };
  const installed = await fetch(`${node.origin}/packages/install`, {
    method: "POST",
    headers,
    body: JSON.stringify({ packageId: "com.example.tally", version: "1.0.0" }),
  });
  expect(installed.ok, `install answered ${String(installed.status)}: ${await installed.text()}`).toBe(true);

  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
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
  await expect(app.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
  const inner = app.frameLocator("iframe").frameLocator("iframe");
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
  const removed = await fetch(`${node.origin}/packages/com.example.tally/uninstall`, { method: "POST", headers });
  expect(removed.ok, `uninstall answered ${String(removed.status)}: ${await removed.text()}`).toBe(true);
  await expect(app).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("[data-pin-live] [data-widget-text-fallback]")).toContainText("The tally is");
});
