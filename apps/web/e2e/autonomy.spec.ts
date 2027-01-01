import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * Autonomy, in a real browser.
 *
 * Two claims only a browser can settle. First, that a command the agent proposes *runs* under the default
 * policy, with no approval card anywhere in the conversation — the change this refactor exists for. Second,
 * that the screen which decides that policy shows what this node is actually set to, and that saving it
 * reaches the node. The command comes from the node's scripted fixture, so this stays account-free.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") {
    throw new Error("no local token in the e2e identity file");
  }
  return parsed.localToken;
}

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

test("a command runs without an approval card under the default policy", async ({ page }) => {
  await openApp(page);

  await page.locator("[data-composer]").fill("chạy lệnh tự động");
  await page.locator("[data-send]").click();

  // The receipt, and no card. These two assertions together are the whole change: the same command that used
  // to wait for a person now runs, and the evidence of it is in the transcript.
  const receipt = page.locator('[data-tool-name="run_command"]').first();
  await expect(receipt).toBeVisible({ timeout: 30_000 });
  await expect(receipt).toContainText("fixture ran");
  await expect(page.locator('[data-host-card="approval"]')).toHaveCount(0);

  await page.screenshot({ path: join(EVIDENCE, "autonomy-01-guarded-run.png"), fullPage: true });
});

test("the Autonomy control lives in the Control tab, and saving it reaches the node", async ({ page }) => {
  await openApp(page);
  await page.locator('[data-settings="true"]').click();
  await page.locator("#cc-tab-control").click();

  const panel = page.locator("#cc-tabpanel-control");
  await expect(panel).toBeVisible();
  /*
   * The default, read from the node rather than assumed by the panel: the segment the stored policy reads as is
   * the one that is pressed. A node that stored no policy runs Autonomous, and this panel spells Autonomous as
   * `auto` — so the pressed segment is `auto`, and the assertion says so instead of encoding the legacy default.
   */
  const policy = panel.locator('[data-segmented="autonomy-policy"]');
  await expect(policy.locator('[data-segment="auto"]')).toHaveAttribute("aria-pressed", "true");
  /*
   * One control for the mode, and no second one. A level control used to sit below this panel writing the legacy
   * `execution.mode` preference, so a save on either could overwrite a mode just chosen on the other; this asserts
   * the surface a person actually sees has exactly one place to change it.
   */
  await expect(panel.locator('[data-segmented="execution-mode"]')).toHaveCount(0);
  await expect(panel.locator('[data-segmented="autonomy-policy"]')).toHaveCount(1);
  await expect(panel.locator('[data-toggle="autonomy-guardrails"] input[type="checkbox"]')).toBeChecked();
  // Reads are not guarded by default: a guardrail call on every read spends a provider call to decide nothing.
  await expect(panel.locator('[data-autonomy-class="reads"]')).not.toBeChecked();
  await page.screenshot({ path: join(EVIDENCE, "autonomy-02-settings.png"), fullPage: true });

  // Change it and put it back, so the node this suite shares with the other specs ends where it started.
  await expect(panel.locator("[data-unsaved]")).toHaveCount(0);
  await policy.locator('[data-segment="confirm"]').click();
  // Every control around this one applies as it is pressed, so this section says its change has not reached the node.
  await expect(panel.locator("[data-unsaved]")).toBeVisible();
  await panel.locator("[data-autonomy-save]").click();
  await expect(panel).toContainText("Đã lưu", { timeout: 10_000 });
  await expect(panel.locator("[data-unsaved]")).toHaveCount(0);

  // Back to the segment that means the default it started on, so the next spec in this suite sees one policy and
  // not a node left asking for every effect.
  await policy.locator('[data-segment="auto"]').click();
  await expect(panel).not.toContainText("Đã lưu");
  await panel.locator("[data-autonomy-save]").click();
  await expect(panel).toContainText("Đã lưu", { timeout: 10_000 });
});

test("Settings says how far a command can see, and where nothing can hold one the choice made there reaches the node", async ({ page }) => {
  await openApp(page);
  await page.locator('[data-settings="true"]').click();
  await page.locator("#cc-tab-control").click();
  const section = page.locator("[data-command-isolation]");
  // What this machine itself answers, whichever it is: the sentence and the choice go together.
  await expect(section).toBeVisible({ timeout: 10_000 });
  const held = (await section.getAttribute("data-command-isolation")) === "held";
  await expect(section.locator('[data-segmented="unisolated-commands"]')).toHaveCount(held ? 0 : 1);

  // The same page on a machine without the tool. Only the node's answer about its machine is replaced; the choice is
  // written to the real node and read back from it.
  await page.route(
    (url) => url.port === NODE_PORT && url.pathname === "/node",
    async (route) => {
      const response = await route.fetch();
      const node = (await response.json()) as Record<string, unknown>;
      await route.fulfill({ response, json: { ...node, commandIsolation: { available: false, gap: "not-installed" } } });
    },
  );
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await page.locator('[data-settings="true"]').click();
  await page.locator("#cc-tab-control").click();
  await expect(section).toHaveAttribute("data-command-isolation", "not-installed", { timeout: 10_000 });
  await expect(section).toContainText("bubblewrap");

  const stored = async (): Promise<unknown> => {
    const answer = await page.request.get(`${GATEWAY}/preferences`, { headers: { authorization: `Bearer ${token()}` } });
    const { preferences } = (await answer.json()) as { preferences: { key: string; value: unknown }[] };
    return preferences.find((entry) => entry.key === "execution.unisolatedCommands")?.value;
  };
  const before = (await stored()) === "run" ? "run" : "ask";
  const other = before === "run" ? "ask" : "run";
  const choice = section.locator('[data-segmented="unisolated-commands"]');
  await expect(choice.locator(`[data-segment="${before}"]`)).toHaveAttribute("aria-pressed", "true");
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(EVIDENCE, "autonomy-03-command-isolation.png") });
  // Changed and put back, so the node this suite shares ends where it started.
  for (const value of [other, before]) {
    await choice.locator(`[data-segment="${value}"]`).click();
    await expect(choice.locator(`[data-segment="${value}"]`)).toHaveAttribute("aria-pressed", "true");
    await expect.poll(stored).toBe(value);
  }
});
