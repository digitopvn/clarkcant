import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { cardsReturned, inTranscript, STAGE_RUN, test } from "./layout-journeys.ts";

import { openBench } from "./journeys/release-bench.ts";

/**
 * A person takes an agent's work into their own project, some of it or all of it, and back out.
 *
 * The node, the project's Git, the agent's copy and what is written are real. The agent is a stand-in, and so is the
 * model's choice to call its tool.
 */
test.describe.configure({ timeout: 150_000 });

const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");
const shoot = async (page: Page, name: string): Promise<void> => {
  mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(EVIDENCE, `agent-changes-${name}.png`) });
};

test("the changed files go into the project as chosen, beside the person's own work, and come out again", async ({ browser }) => {
  const bench = await openBench(browser, "chat", false);
  const { page, project, agents } = bench;
  const mine = (name: string): string => join(project, name);
  try {
    agents.script("claude", "[[write account.ts|export function getUserId() { return 2; }]][[write cai-dat/huong-dan.md|# Cài đặt]][[write cai-dat/ghi-chu.md|Ghi chú]]");
    await bench.tell("Giao Claude viết phần cài đặt trong demo-app");
    const compare = page.locator("[data-diff-status]");
    await expect(compare).toBeVisible({ timeout: 30_000 });
    expect(readFileSync(mine("account.ts"), "utf8")).toContain("return 1;");
    // Meanwhile the person changed the same line themselves.
    writeFileSync(mine("account.ts"), "export function getUserId() { return 7; }\n");

    await expect(page.getByText(/Lần chạy Claude Code này dùng 150 token/u)).toBeVisible();
    await compare.click();
    const changes = page.locator("[data-agent-changes]");
    const opener = changes.locator("[data-agent-changes-toggle]");
    await expect(opener).toHaveText("Dùng thay đổi này trong dự án");
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(changes.locator("[data-agent-change]")).toHaveCount(3);
    await expect(changes.locator("[data-agent-change='conflict']")).toContainText("bạn đã sửa đúng chỗ này");
    await expect(changes.locator("[data-agent-change='conflict'] input")).toBeDisabled();
    const bring = changes.locator("[data-agent-changes-bring]");
    await expect(bring).toHaveText("Đưa 2 tệp vào dự án");
    await changes.scrollIntoViewIfNeeded();
    await shoot(page, "list");

    // Only one of them, by keyboard alone.
    await changes.getByRole("checkbox", { name: /ghi-chu/u }).focus();
    await page.keyboard.press("Space");
    await expect(bring).toHaveText("Đưa 1 tệp vào dự án");
    // Another checkout at exactly the same commit still needs its own comparison.
    execFileSync("git", ["switch", "-q", "-c", "another-branch"], { cwd: project, windowsHide: true });
    await bring.focus();
    await page.keyboard.press("Enter");
    await expect(changes.locator("[data-agent-changes-outcome='changed']")).toContainText("Chưa ghi gì");
    await expect(changes).toContainText("nhánh another-branch");
    expect(existsSync(mine("cai-dat"))).toBe(false);
    expect(readFileSync(mine("account.ts"), "utf8")).toContain("return 7;");
    await bring.focus();
    await page.keyboard.press("Enter");
    await expect(changes.locator("[data-agent-changes-outcome='done']")).toContainText("cai-dat/huong-dan.md");
    expect(readFileSync(mine("cai-dat/huong-dan.md"), "utf8")).toContain("# Cài đặt");
    expect(existsSync(mine("cai-dat/ghi-chu.md"))).toBe(false);
    expect(readFileSync(mine("account.ts"), "utf8")).toContain("return 7;");
    // The conversation has it too, for whoever reads on elsewhere.
    await expect(inTranscript(page).getByText(/Thay đổi của Claude Code đã nằm trong thư mục demo-app/u)).toBeVisible();

    // On a phone in the dark, the rest goes in and all of it comes out.
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 844 });
    await cardsReturned(page);
    // A narrow stage has no room for the card and draws it in its reply anew, where the comparison is asked for again.
    if (STAGE_RUN) {
      await compare.click();
      await opener.click();
    }
    await changes.scrollIntoViewIfNeeded();
    await changes.getByRole("checkbox", { name: /ghi-chu/u }).check();
    await shoot(page, "phone");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    // Where the copy is kept is one long word: all of it can be read here as well.
    const cut = await page.locator(".cc-assistant-body").filter({ hasText: "worktrees" }).evaluateAll((all) =>
      all.flatMap((body) => [body, ...body.querySelectorAll("*")]).filter((one) => one.scrollWidth > one.clientWidth + 1 && one.clientWidth > 0).map((one) => one.className));
    expect(cut).toEqual([]);
    await bring.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => existsSync(mine("cai-dat/ghi-chu.md"))).toBe(true);
    await expect(bring).toHaveCount(0);
    await expect(opener, "the keyboard stays here when the button has nothing left to do").toBeFocused();
    await changes.locator("[data-agent-changes-take-out]").click();
    await expect(changes.locator("[data-agent-changes-outcome='done']")).toContainText("Đã lấy ra khỏi thư mục demo-app");
    await shoot(page, "taken-out");
    expect(existsSync(mine("cai-dat"))).toBe(false);
    expect(readFileSync(mine("account.ts"), "utf8")).toContain("return 7;");
    expect(agents.notes("claude", "launches")).toHaveLength(1);
  } finally {
    await bench.close();
  }
});
