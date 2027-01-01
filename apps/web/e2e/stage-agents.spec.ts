import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { optionOf, question } from "./journeys/question-ways.ts";
import { composer, openBench, type ReleaseBench } from "./journeys/release-bench.ts";

/**
 * Coding agents on the stage and in the view of one of them.
 *
 * What is claimed: each agent at work or waiting has its own card drawn from what it really reported; one card opens the
 * whole of its run; stopping one agent leaves the others at work; leaving the view cancels nothing and gives the
 * keyboard back; and the view is reached without speech, by a press, a command or a sentence. The node, the agents'
 * processes, the copies and the records are real. The agents themselves are stand-ins, and so is the model's choice to
 * call its tool.
 */
const PICTURES = process.env["CC_AGENT_PICTURES"] ?? join(tmpdir(), "clarkcant-agent-pictures");
const shoot = async (page: Page, name: string): Promise<void> => {
  mkdirSync(PICTURES, { recursive: true });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(PICTURES, `${name}-${colorScheme}.png`) });
  }
};

const FOR_CLAUDE = "Giao Claude viết phần cài đặt trong demo-app";
const FOR_CODEX = "Giao Codex thêm phép thử trong demo-app";
const THEN_REVIEW = "Khi Claude xong thì nhờ Codex xem lại";
const PLAN = "[[plan Đọc mã liên quan*;Viết phần cài đặt~;Chạy phép thử]]";

test.describe.configure({ timeout: 180_000 });
test.skip(process.platform === "win32", "the stand-in coding agents are shell scripts, which Windows does not start");

async function onStage(browser: Browser): Promise<ReleaseBench> {
  const bench = await openBench(browser, "chat", false);
  await bench.api("PUT", "/preferences/experience.shell", { value: "stage" });
  await bench.page.reload();
  await expect(composer(bench.page)).toBeVisible();
  return bench;
}

const stateOf = ({ record, taskState }: ReleaseBench, target: string): string | undefined =>
  taskState(record().done.find((done) => done.target.startsWith(target))?.id ?? "");

test("each agent has a card with what it reported, one opens in full, and stopping one leaves the other at work", async ({ browser }) => {
  const bench = await onStage(browser);
  const { agents, page, tell } = bench;
  try {
    agents.script(
      "claude",
      `${PLAN}[[say Đang đọc account.ts.]][[write account.ts|export const a = 1;]][[write setup.txt|xong]][[run echo "12 phép thử đạt"]][[wait claude]]`,
    );
    agents.script("codex", "[[say Đang viết phép thử.]][[write account.test.ts|test]][[wait codex]]");
    await tell(FOR_CLAUDE);
    await expect.poll(() => agents.reached("claude", "claude"), { timeout: 30_000 }).toBe(true);
    await tell(FOR_CODEX);
    await expect.poll(() => agents.reached("codex", "codex"), { timeout: 30_000 }).toBe(true);
    await tell(THEN_REVIEW);

    const cards = page.locator("[data-stage-agent]");
    await expect(cards).toHaveCount(3, { timeout: 20_000 });
    const claude = cards.filter({ has: page.getByRole("heading", { name: "Claude Code" }) });
    const codex = cards.filter({ hasText: "thêm phép thử" });
    const waiting = page.locator('[data-stage-agent][data-agent-state="waiting"]');
    await expect(claude).toContainText("1/3 bước");
    await expect(claude).toContainText("Viết phần cài đặt");
    await expect(claude).toContainText("2 file đã đổi");
    await expect(claude).toContainText("demo-app · từ main");
    await expect(waiting).toContainText("Chờ Claude Code");
    await expect(waiting.locator("[data-agent-details]")).toHaveCount(0);
    await expect(page.locator("[data-agent-coordination]")).toContainText("2 agent đang làm việc trên demo-app");
    const found = page.locator("[data-agent-found]");
    await expect(found.locator("[data-found-agent]")).toHaveCount(2);
    await expect(found).toContainText("Toàn quyền trên máy này");
    await shoot(page, "stage-cards");

    // By the keyboard: into the view, across its tabs, and out again to the same button.
    const details = claude.locator("[data-agent-details]");
    await details.focus();
    await page.keyboard.press("Enter");
    const view = page.locator("[data-agent-view]");
    await expect(view).toBeVisible();
    await expect(view.locator("[data-agent-view-close]")).toBeFocused();
    await expect(view.locator("[data-agent-goal]")).toHaveText("viết phần cài đặt");
    await expect(view.locator("[data-agent-steps] li")).toHaveCount(3);
    await expect(view.locator('[data-agent-steps] li[data-step-status="completed"]')).toContainText("Đọc mã liên quan");
    await expect(view.locator("[data-agent-changed]")).toContainText("account.ts");
    await expect(view.locator("[data-agent-next]")).toContainText("Codex bắt đầu khi Claude Code xong");
    await expect(view.locator('[data-entry="message"]').filter({ hasText: "Đang đọc account.ts." })).toBeVisible();
    await shoot(page, "detail-activity");

    await view.locator('[data-agent-tab="activity"]').focus();
    await page.keyboard.press("ArrowRight");
    await expect(view.locator('[data-agent-tab="changes"]')).toBeFocused();
    await expect(view.locator('[data-agent-tab="changes"]')).toHaveAttribute("aria-selected", "true");
    await expect(view.locator("[data-agent-change-list] li")).toHaveCount(2);
    await shoot(page, "detail-changes");
    await page.keyboard.press("ArrowRight");
    await expect(view.getByRole("tabpanel")).toContainText("12 phép thử đạt");
    await shoot(page, "detail-output");

    await view.locator("[data-agent-switch]").filter({ hasText: "Codex" }).click();
    await expect(view.locator("[data-agent-goal]")).toHaveText("thêm phép thử");

    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect(details).toBeFocused();
    expect([stateOf(bench, "rt_claude_code"), stateOf(bench, "rt_codex")]).toEqual(["running", "running"]);

    // A stop that names nothing asks which, on the stage, and ends only the one chosen.
    await composer(page).fill("Dừng nó lại");
    await page.keyboard.press("Enter");
    await expect(question(page).locator("[data-question-option]")).toHaveCount(3, { timeout: 20_000 });
    await expect(cards).toHaveCount(3);
    await shoot(page, "stage-stop-question");
    await optionOf(page, "thêm phép thử").click();
    await expect.poll(() => stateOf(bench, "rt_codex"), { timeout: 20_000 }).toBe("cancelled");
    await expect(codex).toHaveCount(0, { timeout: 15_000 });
    expect(stateOf(bench, "rt_claude_code")).toBe("running");

    // The card's own Stop ends that agent, and the keyboard goes to the composer when its card goes.
    const stop = claude.locator("[data-stop-work]");
    await stop.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => stateOf(bench, "rt_claude_code"), { timeout: 20_000 }).toBe("cancelled");
    await expect(claude).toHaveCount(0, { timeout: 15_000 });
    await expect(composer(page)).toBeFocused();
  } finally {
    await bench.close();
  }
});

test("“/agents” and a sentence open the view without speech, a message starts in the composer, and a narrow window keeps a way in", async ({
  browser,
}) => {
  const bench = await onStage(browser);
  const { agents, page, tell, api } = bench;
  try {
    await composer(page).fill("/agents");
    await page.keyboard.press("Enter");
    const view = page.locator("[data-agent-view]");
    await expect(view).toContainText("Chưa agent nào làm việc", { timeout: 20_000 });
    await expect(view.locator("[data-found-agent]")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect(composer(page)).toBeFocused();

    agents.script("claude", "[[say Đang làm.]][[wait claude]]");
    await tell(FOR_CLAUDE);
    await expect.poll(() => agents.reached("claude", "claude"), { timeout: 30_000 }).toBe(true);
    await composer(page).fill("xem các agent");
    await page.keyboard.press("Enter");
    await expect(view.locator("[data-agent-run]")).toHaveAttribute("data-agent-run-state", "running", { timeout: 20_000 });

    await view.locator("[data-agent-message]").click();
    await expect(view).toHaveCount(0);
    await expect(composer(page)).toHaveValue("Nhắc Claude Code: ");
    await expect(composer(page)).toBeFocused();
    await composer(page).fill("");

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("[data-stage-agent]")).toHaveCount(0);
    await shoot(page, "phone-stage");
    await page.locator("[data-agents-open]").click();
    await expect(view.locator("[data-agent-run]")).toBeVisible();
    await shoot(page, "phone-view");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(wide, "nothing is wider than the phone").toBeLessThanOrEqual(0);

    // Seen through to the end while the view is open: what it shows is the run's real end.
    agents.release("claude", "claude");
    await expect(view.locator("[data-agent-run]")).toHaveAttribute("data-agent-run-state", "succeeded", { timeout: 30_000 });
    await expect(view.locator("[data-stop-work]")).toHaveCount(0);

    // The classic layout reaches the same view.
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1440, height: 900 });
    await api("PUT", "/preferences/experience.shell", { value: "classic" });
    await page.reload();
    await composer(page).fill("/agents");
    await page.keyboard.press("Enter");
    await expect(view.locator("[data-agent-run]")).toHaveAttribute("data-agent-run-state", "succeeded", { timeout: 20_000 });
  } finally {
    await bench.close();
  }
});

test("an idle stage reads the agents when the node says work changed, never on a timer", async ({ browser }) => {
  const bench = await onStage(browser);
  const { agents, page, tell } = bench;
  try {
    const asked: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "GET") asked.push(new URL(request.url()).pathname);
    });
    // Let the first reads finish.
    await page.waitForTimeout(4_000);
    const before = asked.length;
    await page.waitForTimeout(12_000);
    expect(asked.slice(before).filter((path) => path === "/work" || path === "/coding-agents/runs")).toEqual([]);

    agents.script("claude", "[[say Đang đọc account.ts.]][[wait claude]]");
    await tell(FOR_CLAUDE);
    await expect(page.locator("[data-stage-agent]")).toHaveCount(1, { timeout: 30_000 });
    await expect(page.locator("[data-stage-agent]")).toContainText("Đang đọc account.ts.", { timeout: 20_000 });
  } finally {
    await bench.close();
  }
});
