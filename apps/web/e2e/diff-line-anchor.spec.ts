import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { composer, openBench } from "./journeys/release-bench.ts";

/**
 * A person points at one line of an agent's change and says "this line", in the stage layout.
 *
 * The node, the project's Git, the agent's copy, the diff and the line read from it are real. The agent, the speech
 * recogniser and the model are stand-ins; the model quotes the line its turn was given.
 */
test.describe.configure({ timeout: 180_000 });
// A journey about the stage with its chat closed.
test.use({ stageChat: "closed" });
test.skip(process.platform === "win32", "the stand-in coding agents are shell scripts, which Windows does not start");

const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");
const shoot = async (page: Page, name: string): Promise<void> => {
  mkdirSync(EVIDENCE, { recursive: true });
  for (const scheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: join(EVIDENCE, `diff-line-${name}-${scheme}.png`) });
  }
};

const AFTER = "export function getUserId() { return 2; }";

test("this line, spoken, is the line that was pointed at, said back before anything is asked of Clark", async ({ browser }) => {
  const bench = await openBench(browser, "chat", false);
  const { page, agents, node, project } = bench;
  try {
    await bench.api("PUT", "/preferences/experience.shell", { value: "stage" });
    await page.reload();
    await expect(page.locator('.cc-shell[data-experience="stage"]')).toBeVisible();
    agents.script("claude", `[[write account.ts|${AFTER}]][[write ghi-chu.md|Ghi chú về phần đăng nhập]]`);
    await bench.tell("Giao Claude viết phần cài đặt trong demo-app");

    const compare = page.locator("[data-diff-status]").first();
    await expect(compare).toBeVisible({ timeout: 30_000 });
    await compare.click();
    const opener = page.locator("[data-diff-review-open]").first();
    await opener.focus();
    await page.keyboard.press("Enter");

    const sheet = page.locator('[data-diff-review="ready"]');
    await expect(sheet).toBeVisible();
    const pointed = sheet.locator("[data-diff-pointed]");
    const removed = sheet.getByRole("button", { name: "Dòng 1 bản cũ, bị bỏ: export function getUserId() { return 1; }" });
    const added = sheet.getByRole("button", { name: `Dòng 1 mới, thêm vào: ${AFTER}` });

    // By keyboard alone: the sheet puts it on the first line, one arrow crosses to the side after.
    await expect(removed).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(added).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(pointed).toHaveAttribute("data-diff-pointed", "account.ts:new:1");
    await expect(added).toHaveAttribute("aria-pressed", "true");
    // By pointer: the other line, and back.
    await removed.click();
    await expect(pointed).toHaveAttribute("data-diff-pointed", "account.ts:old:1");
    await added.click();
    await expect(pointed).toHaveAttribute("data-diff-pointed", "account.ts:new:1");

    // Spoken. Clark says which line it took it to mean, and waits.
    await bench.api("POST", "/voice-fixture/words", { words: "dòng này đổi mặc định thành 50" });
    await page.locator('button[data-voice-open="true"]').click();
    const understood = sheet.locator("[data-diff-understood]");
    await expect(understood).toContainText(`Ở dòng 1 của account.ts, đang là “${AFTER}”, bạn muốn: “dòng này đổi mặc định thành 50”.`, { timeout: 30_000 });
    await expect(sheet.locator('[data-diff-heard="asking"]')).toContainText("Gắn với dòng 1 lúc bạn nói");
    await expect(page.getByText(/Fixture: nhận dòng/u)).toHaveCount(0);
    await shoot(page, "asking");
    await page.locator("[data-voice-end]").click();

    await understood.locator("[data-diff-understood-yes]").click();
    // The sheet covers the stage, so Clark's answer is read inside it, with nothing of the stage showing around it.
    await expect(sheet.locator("[data-diff-review-reply]")).toContainText(`Fixture: nhận dòng 1 của account.ts: “${AFTER}”. Yêu cầu đã xác nhận: dòng này đổi mặc định thành 50`, { timeout: 30_000 });
    await expect(page.locator(".cc-onstage-top")).toBeHidden();
    await expect(sheet.locator('[data-diff-review-status="sent"]')).toBeVisible();
    await shoot(page, "sent");

    // The copy changes under the open sheet. The same words are now about an older revision, and nothing is done.
    const copy = readdirSync(join(node.dataDir, "worktrees"), { recursive: true, encoding: "utf8" })
      .map((path) => join(node.dataDir, "worktrees", path))
      .find((path) => path.endsWith("account.ts") && readFileSync(path, "utf8").includes("return 2"));
    if (copy === undefined) throw new Error("the agent's copy was not found");
    writeFileSync(copy, "export function getUserId() { return 3; }\n");
    await composer(page).fill("dòng này đổi thành 60");
    await composer(page).press("Enter");
    await expect(sheet.locator("[data-diff-review-stale]")).toContainText("Tui không làm gì với bản cũ", { timeout: 30_000 });
    await expect(sheet.locator("[data-diff-review-reply]")).toContainText("thuộc bản cũ");
    await expect(page.getByText(/Fixture: nhận dòng/u).filter({ hasText: "60" })).toHaveCount(0);
    await shoot(page, "stale");
    await sheet.locator("[data-diff-review-reload]").click();
    await expect(sheet.getByRole("button", { name: /return 3/u })).toBeVisible();
    await expect(pointed).toHaveCount(0);
    expect(readFileSync(join(project, "account.ts"), "utf8")).toContain("return 1;");

    // On a phone, one column, nothing wider than the screen; Escape closes and the node forgets the line.
    await page.setViewportSize({ width: 390, height: 844 });
    await sheet.locator('[data-diff-view="unified"]').click();
    await sheet.getByRole("button", { name: /return 3/u }).click();
    await expect(pointed).toHaveAttribute("data-diff-pointed", "account.ts:new:1");
    await shoot(page, "phone");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const cleared = page.waitForResponse((response) => response.url().endsWith("/diff-anchor") && response.request().method() === "DELETE");
    // The card that opened the sheet has left the stage by now: focus goes to the composer instead.
    await expect(page.locator("[data-diff-review-open]")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-diff-review]")).toHaveCount(0);
    await expect(page.locator('[data-composer="true"]')).toBeFocused();
    expect((await cleared).status()).toBe(200);
  } finally {
    await bench.close();
  }
});
