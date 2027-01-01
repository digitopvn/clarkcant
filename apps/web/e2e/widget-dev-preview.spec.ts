import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * The preview controls beside a widget a dev session runs, in a real browser: the theme and reduced motion reach the
 * widget's own frame, the width narrows it, and a fixture is shown on a second frame while the first stays.
 */

const NODE_PORT = Number(process.env.CC_E2E_NODE_PORT ?? 8876);
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const DATA_DIR = join(process.cwd(), ".data", "e2e");

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("the node's identity file has no local token");
  return parsed.localToken;
}

/** A widget that writes down what the host told it: its title, the scheme it is drawn in and how long motion takes. */
const WIDGET_SCRIPT = `
const out = document.querySelector("#out");
function start() {
  const runtime = window.clarkcantWidget;
  if (runtime === undefined || runtime.status() !== "ready") { setTimeout(start, 20); return; }
  const api = runtime.api();
  const draw = () => {
    const appearance = api.appearance.current();
    out.textContent = [api.props.read().title || "own data", appearance?.scheme, appearance?.tokens.motion.normal].join(" | ");
  };
  api.appearance.subscribe(draw);
  api.props.subscribe(draw);
  draw();
}
start();
`;

function writeProject(): { root: string } {
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const root = join(process.cwd(), ".data", "e2e-develop", `preview-${unique}`);
  const packageId = `com.example.e2e.preview.t${unique}`;
  const widgetId = `${packageId}.main@1`;
  mkdirSync(join(root, "widgets", "main"), { recursive: true });
  mkdirSync(join(root, "fixtures"), { recursive: true });
  writeFileSync(join(root, "widgets", "main", "index.html"), '<!doctype html><p id="out"></p><script type="module" src="./main.js"></script>\n');
  writeFileSync(join(root, "widgets", "main", "main.js"), WIDGET_SCRIPT);
  writeFileSync(join(root, "fixtures", "default.json"), JSON.stringify({ title: "Fixture default" }));
  writeFileSync(join(root, "fixtures", "empty.json"), JSON.stringify({ title: "Fixture empty" }));
  writeFileSync(
    join(root, "widgets", "main", "widget.json"),
    JSON.stringify({
      id: widgetId,
      version: "0.1.0",
      renderer: "isolated-app",
      propsSchema: { type: "object", additionalProperties: true },
      eventSchemas: {},
      stateSchema: { type: "object" },
      stateVersion: 1,
      sizing: { compact: true, expanded: true },
      textFallback: "A preview probe.",
      effectCategories: [],
      datasetRefs: [],
      semanticDescription: "A preview probe",
      requestedCapabilities: [],
    }),
  );
  writeFileSync(
    join(root, "clarkcant.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: packageId,
      version: "0.1.0",
      displayName: "Preview probe",
      description: "A preview probe.",
      hostApi: { min: 1, max: 1 },
      facets: [{ kind: "widget", id: widgetId, entry: "widgets/main/index.html", definition: "widgets/main/widget.json", isolation: "isolated-ui" }],
      requestedCapabilities: [],
      permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
      platforms: ["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64", "web"],
      publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    }),
  );
  return { root };
}

async function openConversation(page: Page, conversationId: string): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await page.evaluate((id) => window.sessionStorage.setItem("cc_conversation", id), conversationId);
  await page.reload();
  await expect(page.locator("[data-composer]")).toBeVisible();
}

test("a dev session's widget can be previewed by fixture, width, theme and motion", async ({ page, request }) => {
  const { root } = writeProject();
  const headers = { authorization: `Bearer ${token()}` };
  const created = await request.post(`${GATEWAY}/conversations`, { headers, data: { title: "widget preview" } });
  const { conversationId } = (await created.json()) as { conversationId: string };
  const started = await request.post(`${GATEWAY}/widget-dev/sessions`, { headers, data: { root, conversationId } });
  expect(started.status()).toBe(201);
  const { sessionId } = (await started.json()) as { sessionId: string };
  try {
    await openConversation(page, conversationId);
    const own = page.locator("[data-widget-frame]:not([data-widget-frame-preview])");
    const ownText = own.frameLocator("iframe").locator("#out");
    await expect(ownText).toHaveText(/^own data \| (dark|light) \| /, { timeout: 20_000 });
    const appMotion = (await ownText.textContent())?.split(" | ")[2] ?? "";
    expect(appMotion).not.toBe("0ms");

    const controls = page.locator("[data-widget-dev-preview]");
    await controls.locator("summary").click();
    // Both schemes in turn, so the check does not depend on which one the app starts in.
    for (const theme of ["light", "dark"]) {
      await controls.locator("[data-widget-lab-theme]").selectOption(theme);
      await expect(ownText).toContainText(`| ${theme} |`);
    }
    await controls.locator("[data-widget-lab-reduced-motion]").check();
    await expect(ownText).not.toContainText(`| ${appMotion}`);

    await controls.locator("[data-widget-lab-viewport]").selectOption("320");
    await expect(own.locator("iframe")).toBeVisible();
    expect((await own.locator("iframe").boundingBox())?.width ?? 0).toBeLessThanOrEqual(320);

    await controls.locator("[data-widget-lab-fixture]").selectOption("empty");
    const copy = page.locator("[data-widget-frame-preview]");
    await expect(copy.frameLocator("iframe").locator("#out")).toContainText("Fixture empty | dark |", { timeout: 20_000 });
    await expect(own).toBeHidden();
    await expect(page.locator("[data-widget-dev-fixture='empty']")).toBeVisible();

    await controls.locator("[data-widget-lab-fixture]").selectOption("");
    await expect(copy).toHaveCount(0);
    await expect(ownText).toContainText("own data");
  } finally {
    await request.delete(`${GATEWAY}/widget-dev/sessions/${sessionId}`, { headers });
  }
});
