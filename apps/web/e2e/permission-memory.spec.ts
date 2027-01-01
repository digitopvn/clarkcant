import { expect, type Page } from "@playwright/test";
import { replyCards, test } from "./layout-journeys.ts";

import { startOwnNode, type OwnNode } from "./own-node.ts";

/**
 * "Remember this" on an approval card, and taking it back, in a real browser.
 *
 * The node's side is covered by `permission-memory.spec.ts` in the runtime. What only a browser can show is that the
 * card draws what may be remembered, that the next question is not asked, and that both places that list a saved
 * permission can revoke it. The command is real and goes through the host's own gate; it calls a closed loopback port.
 *
 * A node of its own for each test: the journey changes the policy and keeps a permission, which no other spec may meet.
 */

let node: OwnNode;

test.beforeEach(async ({ page }) => {
  node = await startOwnNode("permission-node");
  // Past the first-run screen, which has its own journey; the suite's stored state covers only the shared origin.
  await page.addInitScript(() => window.localStorage.setItem("cc_onboarded", "1"));
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
});

test.afterEach(async () => {
  await node.stop();
});

const approvals = (page: Page) => page.locator('[data-host-card="approval"]');
const receipts = (page: Page) => page.locator('[data-tool-name="run_command"]');

async function send(page: Page, text: string): Promise<void> {
  await page.locator("[data-composer]").fill(text);
  await page.locator("[data-send]").click();
}

async function openControl(page: Page): Promise<void> {
  await page.locator('[data-settings="true"]').click();
  await page.locator("#cc-tab-control").click();
  await expect(page.locator("[data-saved-permissions]")).toBeVisible();
}

/** A permission is only offered where the policy asks, so the person chooses "Guarded" first. */
async function guard(page: Page): Promise<void> {
  await openControl(page);
  await expect(page.locator("[data-saved-permissions-empty]")).toBeVisible();
  const panel = page.locator("#cc-tabpanel-control");
  await panel.locator('[data-segmented="autonomy-policy"] [data-segment="guarded"]').click();
  await panel.locator("[data-autonomy-save]").click();
  await expect(panel).toContainText("Đã lưu", { timeout: 10_000 });
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
}

/** The next card that asks, with what it offers to remember. */
async function askAndRead(page: Page, cards: number): Promise<void> {
  await send(page, "gọi ra ngoài thử");
  await expect(approvals(page)).toHaveCount(cards, { timeout: 20_000 });
  // The newest: the stage holds the current turn's card ahead of the earlier ones in the page.
  const card = replyCards(page, '[data-host-card="approval"]').last();
  await expect(card).toHaveAttribute("data-decision", "pending");
  await expect(card.locator("[data-approval-remember-note]")).toContainText("127.0.0.1:9/cc-fixture");
  await expect(card.locator('[data-approve-remember="session"]')).toBeEnabled();
  await expect(card.locator('[data-approve-remember="standing"]')).toBeEnabled();
}

test("an always-allow answer runs the next one unasked until it is revoked in Settings", async ({ page }) => {
  await guard(page);
  await askAndRead(page, 1);
  await expect(receipts(page)).toHaveCount(0);

  await approvals(page).last().locator('[data-approve-remember="standing"]').click();
  await expect(receipts(page)).toHaveCount(1, { timeout: 30_000 });
  await expect(approvals(page).locator("[data-approve-remember]")).toHaveCount(0);

  // The same words in the same folder: it runs, and no second card is raised.
  await expect(page.locator("[data-stop]")).toHaveCount(0);
  await send(page, "gọi ra ngoài thử");
  await expect(receipts(page)).toHaveCount(2, { timeout: 30_000 });
  await expect(approvals(page)).toHaveCount(1);

  await openControl(page);
  const revoke = page.locator("[data-revoke-permission]");
  await expect(revoke).toHaveCount(1);
  await expect(page.locator("[data-saved-permissions]")).toContainText("127.0.0.1:9/cc-fixture");
  await revoke.click();
  await expect(page.locator("[data-saved-permissions-empty]")).toBeVisible();
  await page.keyboard.press("Escape");

  await askAndRead(page, 2);
});

test("an answer remembered for one conversation is asked again in another, and /policy revokes it", async ({ page }) => {
  await guard(page);
  await askAndRead(page, 1);
  await approvals(page).last().locator('[data-approve-remember="session"]').click();
  await expect(receipts(page)).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator("[data-stop]")).toHaveCount(0);
  await send(page, "gọi ra ngoài thử");
  await expect(receipts(page)).toHaveCount(2, { timeout: 30_000 });
  await expect(approvals(page)).toHaveCount(1);

  await send(page, "/new");
  await expect(approvals(page)).toHaveCount(0);
  await askAndRead(page, 1);

  await send(page, "/policy");
  const list = page.locator('[data-command="policy"]').last();
  await expect(list).toContainText("127.0.0.1:9/cc-fixture", { timeout: 20_000 });
  // The card also carries the mode rows, so the revoke is the one on the remembered permission's own row.
  await list.locator("[data-row-id]", { hasText: "127.0.0.1:9/cc-fixture" }).getByRole("button").click();
  await expect(list.locator(".cc-command-status")).toContainText("Đã thu hồi", { timeout: 10_000 });

  await openControl(page);
  await expect(page.locator("[data-saved-permissions-empty]")).toBeVisible();
});
