import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * "Always run without isolation on this computer", given from the inbox, in a real browser.
 *
 * When the question is raised, once for everyone who waits, and what the node does with the answer is held by the
 * runtime's own test (`isolation-question.spec.ts`), and which cards offer it by the client's
 * (`approval-standing-answer.spec.ts`). Whether a computer can isolate a command depends on the machine a run is on, so
 * the waiting items are stated here. What only a browser can prove is the panel: that the answer stands beside yes and
 * no with what it changes, only on the question that offers it, and that pressing it sends exactly that.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

const ALWAYS = "Luôn chạy không cô lập trên máy này";

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("no local token in the e2e identity file");
  return parsed.localToken;
}

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

const HASH = "ab12".repeat(16);
const times = { requestedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
const TASK = {
  kind: "task-approval", approvalId: "appr_task", taskId: "task_wait", conversationId: "conv_elsewhere",
  description: "Chạy bộ kiểm thử", operationDigest: "sha256:isolation-question:task_wait:coding.run@1", effectCategory: "local-write", ...times,
};
const COMMAND = {
  kind: "command-approval", approvalId: "appr_command", conversationId: "conv_elsewhere",
  description: "Chạy bộ kiểm thử", command: "npm test", operationDigest: `sha256:isolation-question:conv_elsewhere:${HASH}`, ...times,
};
const ORDINARY = { ...COMMAND, approvalId: "appr_ordinary", command: "npm publish", operationDigest: `sha256:${HASH}` };

for (const { item, decide, answer, said } of [
  {
    item: TASK, decide: "/tasks/task_wait/approvals/appr_task/decide",
    answer: { decision: "granted", taskId: "task_wait", redispatched: false, waitsItsTurn: true, timeline: {} },
    said: "Việc này sẽ tự chạy khi việc đang làm kết thúc",
  },
  {
    item: COMMAND, decide: "/conversations/conv_elsewhere/approvals/appr_command/decide",
    answer: { decision: "granted", timeline: {} },
    said: "Đã duyệt",
  },
]) {
  test(`the standing answer is given from the inbox for a waiting ${item.kind}, by keyboard`, async ({ page }) => {
    const waiting: object[] = [item, ORDINARY];
    const sent: unknown[] = [];
    await page.route(`${GATEWAY}/inbox`, async (route) => {
      const response = await route.fetch();
      const inbox = (await response.json()) as Record<string, unknown>;
      await route.fulfill({ response, json: { ...inbox, waiting } });
    });
    await page.route(`${GATEWAY}${decide}`, async (route) => {
      sent.push(route.request().postDataJSON());
      waiting.splice(waiting.indexOf(item), 1);
      await route.fulfill({ json: answer });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page);
    await page.locator("[data-inbox-mark]").click();
    const dialog = page.getByRole("dialog");

    const row = dialog.locator(`[data-inbox-waiting-key="${item.kind}:${item.approvalId}"]`);
    await expect(row.locator("[data-approval-standing-note]")).toContainText("Cài đặt → Kiểm soát", { timeout: 10_000 });
    await expect(row.locator(`[data-inbox-approve="${item.approvalId}"]`)).toBeVisible();
    await expect(row.locator(`[data-inbox-deny="${item.approvalId}"]`)).toBeVisible();
    // A phone has room for all of it.
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

    // An approval about anything else offers no such answer.
    const ordinary = dialog.locator('[data-inbox-waiting-key="command-approval:appr_ordinary"]');
    await expect(ordinary).toBeVisible();
    await expect(ordinary.locator("[data-approve-standing], [data-approval-standing-note]")).toHaveCount(0);

    await row.locator(`[data-inbox-approve="${item.approvalId}"]`).focus();
    await page.keyboard.press("Tab");
    const always = row.getByRole("button", { name: ALWAYS });
    await expect(always).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(dialog.locator('[data-inbox-status="done"]')).toContainText(said, { timeout: 10_000 });
    expect(sent).toEqual([{ decision: "granted", digest: item.operationDigest, standing: "unisolated-commands" }]);
    await expect(row).toHaveCount(0);
    await expect(ordinary).toBeVisible();
  });
}
