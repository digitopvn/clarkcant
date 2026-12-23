import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { runtimeFeatures } from "@clarkcant/contracts";

/**
 * How much a coding agent may touch, chosen by a person in Settings.
 *
 * The choice is real end to end: the page writes it, the node stores it and refuses it from a machine interface. This
 * suite's node runs no tasks, so it has no agents to look for; what was found is given here with made-up agents, which
 * also shows that the page draws whatever a node reports and knows no agent by name.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const PREFERENCE = `${GATEWAY}/preferences/execution.codingAgentPosture`;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("no local token");
  return parsed.localToken;
}
const authorized = () => ({ authorization: `Bearer ${token()}` });

const agent = (runtimeId: string, displayName: string, state: string, runtimeVersion?: string) => ({
  state,
  descriptor: {
    version: 1, runtimeId, displayName, nodeId: "node_example", integration: "structured-cli",
    ...(runtimeVersion === undefined ? {} : { runtimeVersion }),
    features: runtimeFeatures({}),
  },
});

async function openControl(page: Page) {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-control").click();
  const section = page.locator("[data-coding-agents]");
  await expect(section).toBeVisible({ timeout: 20_000 });
  return section;
}

test("a person sees the coding agents found and alone decides how much one may touch", async ({ page }) => {
  await page.route(`${GATEWAY}/coding-agents`, (route) => route.fulfill({
    json: { posture: "restricted", agents: [agent("rt_one", "Agent One", "available", "2.1.0"), agent("rt_two", "Agent Two", "not-installed")] },
    headers: { "access-control-allow-origin": "*" },
  }));
  let section = await openControl(page);
  await expect(section.locator('[data-coding-agent-state="available"]')).toContainText("2.1.0");
  await expect(section.locator('[data-coding-agent-state="not-installed"]')).toBeVisible();
  await expect(section).toContainText("Agent Two");

  const own = section.locator('[data-segment="restricted"]');
  const full = section.locator('[data-segment="full-access"]');
  await expect(own).toHaveAttribute("aria-pressed", "true");
  await expect(full).toHaveAttribute("aria-pressed", "false");

  // A machine interface cannot make this choice, whatever it holds.
  const refused = await page.request.put(PREFERENCE, { headers: { ...authorized(), "x-clarkcant-surface": "cli-api" }, data: { value: "full-access" } });
  expect(refused.status()).toBe(403);

  const wrote = page.waitForResponse((response) => response.url() === PREFERENCE && response.request().method() === "PUT");
  await full.press("Enter");
  expect((await wrote).ok()).toBe(true);
  await expect(full).toHaveAttribute("aria-pressed", "true");

  section = await openControl(page);
  await expect(section.locator('[data-segment="full-access"]')).toHaveAttribute("aria-pressed", "true");
  await section.locator('[data-segment="restricted"]').click();
  await expect(section.locator('[data-segment="restricted"]')).toHaveAttribute("aria-pressed", "true");
  await section.scrollIntoViewIfNeeded();
  await section.screenshot({ path: join(EVIDENCE, "coding-agent-settings.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await section.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test("a node that cannot look for agents says so, and the choice is still there", async ({ page }) => {
  const section = await openControl(page);
  await expect(section).toHaveAttribute("data-coding-agents", "failed");
  await expect(section.locator("[data-coding-agent]")).toHaveCount(0);
  await expect(section.locator('[data-segment="restricted"]')).toHaveAttribute("aria-pressed", "true");
});
