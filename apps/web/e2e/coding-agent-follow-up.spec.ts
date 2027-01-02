import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { cardsReturned, inTranscript, test } from "./layout-journeys.ts";

import { optionOf, question } from "./journeys/question-ways.ts";
import { openBench } from "./journeys/release-bench.ts";
import { canvasMark, openScreen } from "./screens-bench.ts";

/**
 * One coding agent's work after another's, as a person asks for it, sees it wait, and decides when the first one fails.
 *
 * The node, the agents' processes, the copies they work in and the screens are real. The agents themselves are
 * stand-ins, the words the microphone hears are scripted, and so is the model's choice to call its tool: it leaves out
 * what the second one waits for, and the node reads that from the person's own words.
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
const THEN_CODEX = "Khi Claude xong thì nhờ Codex xem lại";
const WORDS = "Đang đọc account.ts và viết thêm phần cài đặt.";

test.describe.configure({ timeout: 180_000 });
test.skip(process.platform === "win32", "the stand-in coding agents are shell scripts, which Windows does not start");

for (const way of ["voice", "chat"] as const) {
  test(`“${THEN_CODEX}” (${way}): it waits where the person sees it, starts once by itself, and the first one's words are shown as a quote`, async ({ browser }) => {
    const bench = await openBench(browser, way, true);
    const { agents, page, record, tell } = bench;
    try {
      agents.script("claude", `[[say Bắt đầu.\\n${WORDS}]][[wait on]][[write setup.txt|xong]]`);
      await tell(FOR_CLAUDE);
      await expect.poll(() => agents.reached("claude", "on"), { timeout: 30_000 }).toBe(true);
      await tell(THEN_CODEX);

      const mark = page.locator("[data-background-sessions]");
      const waiting = mark.locator('[data-background-agent][data-background-status="queued"]');
      await expect(waiting).toContainText("Codex · chờ Claude Code làm xong", { timeout: 15_000 });
      await mark.focus();
      const words = mark.locator("[data-agent-words]");
      await expect(words).toBeVisible();
      await expect(words).toHaveText(`Claude Code viết: ${WORDS}`);
      expect(agents.notes("codex", "launches")).toHaveLength(0);
      if (way === "chat") {
        await shoot(page, "desktop-waiting");
        const phone = await openScreen(browser, bench.node, "phone");
        try {
          await canvasMark(phone.page).tap();
          const running = phone.page.locator("[data-phone-section='running'] [data-phone-task]");
          await expect(running).toHaveCount(2);
          await expect(running.filter({ hasText: "chờ Claude Code làm xong" }).locator("[data-agent-words]")).toHaveCount(0);
          await expect(running.locator("[data-agent-words]")).toHaveText(`Claude Code viết: ${WORDS}`);
          await running.filter({ hasText: "chờ Claude Code làm xong" }).locator("button").first().tap();
          await expect(running.locator("[data-stop-work]")).toBeVisible();
          const wide = await phone.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(wide, "nothing is wider than the phone").toBeLessThanOrEqual(0);
          await shoot(phone.page, "phone-waiting");
        } finally {
          await phone.context.close();
        }
      }

      agents.release("claude", "on");
      const first = (): string | undefined => record().done.find(({ kind }) => kind === "code")?.id;
      await expect.poll(() => record().done.map(({ kind, target }) => `${kind} ${target}`), { timeout: 40_000 })
        .toEqual(["code rt_claude_code demo-app", `review rt_codex ${first()}`]);
      await expect(page.getByText("Claude Code đã xong nên Codex bắt đầu làm.")).toHaveCount(1);
      await expect(inTranscript(page).getByText(/Xong \(Codex/u)).toBeVisible({ timeout: 40_000 });
      expect(["claude", "codex"].map((agent) => agents.notes(agent as "claude", "launches").length)).toEqual([1, 1]);
      await expect(mark).toHaveCount(0, { timeout: 15_000 });
    } finally {
      await bench.close();
    }
  });
}

test("what waits can be stopped before it starts, by pointer, and then never does; the other one goes on, on the canvas too", async ({ browser }) => {
  const bench = await openBench(browser, "chat", true);
  const { agents, page, record, taskState, tell } = bench;
  try {
    agents.script("claude", `[[say ${WORDS}]][[wait on]][[write setup.txt|xong]]`);
    await tell(FOR_CLAUDE);
    await expect.poll(() => agents.reached("claude", "on"), { timeout: 30_000 }).toBe(true);
    await tell(THEN_CODEX);
    const mark = page.locator("[data-background-sessions]");
    const waiting = mark.locator('[data-background-agent][data-background-status="queued"]');
    await expect(waiting).toHaveCount(1, { timeout: 15_000 });
    await mark.hover();
    await waiting.locator("[data-stop-work]").click();
    await expect(page.getByText("Codex không chờ Claude Code nữa. Nó chưa bắt đầu gì.")).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await mark.hover();
    await mark.locator("[data-background-agent] [data-put-on-canvas]").click();
    const onCanvas = page.locator("[data-canvas-item] [data-agent-words]");
    await expect(onCanvas).toHaveText(`Claude Code viết: ${WORDS}`, { timeout: 15_000 });
    await page.mouse.move(700, 850);
    await shoot(page, "desktop-canvas");
    agents.release("claude", "on");
    await expect.poll(() => taskState(record().done[0]?.id ?? ""), { timeout: 40_000 }).toBe("succeeded");
    // The canvas reads its cards again every twenty seconds.
    await expect(onCanvas, "words of work that has ended are not shown").toHaveCount(0, { timeout: 30_000 });
    expect(agents.notes("codex", "launches")).toHaveLength(0);
  } finally {
    await bench.close();
  }
});

test("when the first one fails the person is told why, and one press starts the second one anyway", async ({ browser }) => {
  const bench = await openBench(browser, "chat", false);
  const { agents, page, tell } = bench;
  try {
    agents.script("claude", "[[write setup.txt|dở dang]][[wait on]][[error]]");
    await tell(FOR_CLAUDE);
    await expect.poll(() => agents.reached("claude", "on"), { timeout: 30_000 }).toBe(true);
    await tell(THEN_CODEX);
    await expect(page.locator('[data-background-agent][data-background-status="queued"]')).toHaveCount(1, { timeout: 15_000 });
    agents.release("claude", "on");
    await expect(inTranscript(page).getByText(/^Claude Code chưa làm xong việc của nó nên Codex chưa bắt đầu/u)).toBeVisible({ timeout: 40_000 });
    await expect(question(page)).toContainText("Nó sẽ nhận các tệp như Claude Code để lại.");
    expect(agents.notes("codex", "launches")).toHaveLength(0);
    await question(page).scrollIntoViewIfNeeded();
    await shoot(page, "desktop-held");
    await page.setViewportSize({ width: 390, height: 844 });
    await cardsReturned(page);
    await question(page).scrollIntoViewIfNeeded();
    await shoot(page, "phone-held");
    await optionOf(page, "Vẫn cho Codex bắt đầu").click();
    await expect(question(page)).toHaveAttribute("data-answered", "true");
    await expect(inTranscript(page).getByText(/Xong \(Codex/u)).toBeVisible({ timeout: 40_000 });
    expect(agents.notes("codex", "launches")).toHaveLength(1);
  } finally {
    await bench.close();
  }
});
