import { expect, type Browser } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { answerAloud, expectAsked, optionOf, question, reachByKeyboard } from "./journeys/question-ways.ts";
import { composer, openBench, type ReleaseBench, type Way } from "./journeys/release-bench.ts";

/**
 * Two coding agents at work on one project, and one of them is stopped.
 *
 * What is claimed is that exactly the one the person meant ends, that the other one goes on and finishes, and that the
 * screen says which was which. The node, its question, the agents' processes and the stop are real. The agents
 * themselves are stand-ins, the words the microphone hears are scripted, and so is the model's choice to call its tool.
 */
const FOR_CLAUDE = "Giao Claude viết phần cài đặt trong demo-app";
const FOR_CODEX = "Giao Codex thêm phép thử trong demo-app";
const AGENTS = ["claude", "codex"] as const;
type Agent = (typeof AGENTS)[number];
const ON_SCREEN: Record<Agent, string> = { claude: "Claude Code", codex: "Codex" };
const WORDS: Record<Agent, string> = { claude: "viết phần cài đặt", codex: "thêm phép thử" };

test.describe.configure({ timeout: 120_000 });
test.skip(process.platform === "win32", "the stand-in coding agents are shell scripts, which Windows does not start");

interface Both extends ReleaseBench {
  /** Both are still at work: nothing was stopped on a guess. */
  untouched: () => void;
  /** This one was stopped, the other was left alone and does its work to the end, and the screen says so of each. */
  onlyStopped: (agent: Agent) => Promise<void>;
}

/** Claude Code asked first and Codex second, both at work. */
async function bothAtWork(browser: Browser, way: Way, run: (bench: Both) => Promise<void>): Promise<void> {
  const bench = await openBench(browser, way, false);
  const { agents, record, taskState, tell, page } = bench;
  try {
    for (const agent of AGENTS) agents.script(agent, `[[wait ${agent}]][[write ${agent}.txt|xong]]`);
    await tell(FOR_CLAUDE);
    await expect.poll(() => agents.reached("claude", "claude"), { timeout: 30_000 }).toBe(true);
    await tell(FOR_CODEX);
    await expect.poll(() => agents.reached("codex", "codex"), { timeout: 30_000 }).toBe(true);
    const runs = record().done.filter(({ kind }) => kind === "code");
    expect(runs.map(({ target }) => target).sort()).toEqual(["rt_claude_code demo-app", "rt_codex demo-app"]);
    const state = (agent: Agent): string | undefined => taskState(runs.find(({ target }) => target.startsWith(`rt_${agent}`))?.id ?? "");
    const untouched = (): void => expect(AGENTS.map(state)).toEqual(["running", "running"]);
    untouched();
    await run({
      ...bench, untouched,
      onlyStopped: async (agent) => {
        const other = agent === "claude" ? "codex" : "claude";
        await expect.poll(() => state(agent), { timeout: 20_000 }).toBe("cancelled");
        await expect(page.getByText(`Đã hủy (${ON_SCREEN[agent]} · "${WORDS[agent]}")`)).toBeVisible({ timeout: 20_000 });
        expect(state(other)).toBe("running");
        agents.release(other, other);
        await expect.poll(() => state(other), { timeout: 30_000 }).toBe("succeeded");
        await expect(page.getByText(`Xong (${ON_SCREEN[other]} · "${WORDS[other]}")`)).toBeVisible({ timeout: 20_000 });
        await expect(page.getByText(`Đã hủy (${ON_SCREEN[other]}`)).toHaveCount(0);
        // Neither the stop nor the answer started anything again.
        expect(record().done.filter(({ kind }) => kind === "code")).toHaveLength(2);
        expect(AGENTS.map((one) => agents.notes(one, "launches").length)).toEqual([1, 1]);
        expect(state(agent)).toBe("cancelled");
      },
    });
  } finally {
    await bench.close();
  }
}

/** The question names both agents, the newest first, and stops nothing. */
async function expectWhichOne({ page, untouched }: Both): Promise<void> {
  const asked = await expectAsked(page, 2);
  await expect(asked.locator(".cc-question-option-label")).toHaveText([/^1\. Codex · thêm phép thử/u, /^2\. Claude Code · viết phần cài đặt/u]);
  untouched();
}

test("“Dừng Codex”, said aloud, ends Codex's run alone and Claude Code finishes its own", async ({ browser }) => {
  await bothAtWork(browser, "voice", async ({ tell, onlyStopped, page }) => {
    await tell("Dừng Codex");
    await onlyStopped("codex");
    await expect(question(page), "a name that fits one of them needs no question").toHaveCount(0);
  });
});

test("a stop that names nothing asks which agent, and “stop the second one” said aloud ends the second alone", async ({ browser }) => {
  await bothAtWork(browser, "voice", async (bench) => {
    await bench.tell("Dừng nó lại");
    await expectWhichOne(bench);
    await answerAloud(bench, "stop the second one");
    await expect(bench.page.getByText(/dừng Claude Code\.|Claude Code đã dừng\./u)).toBeVisible();
    await bench.onlyStopped("claude");
  });
});

test("“Stop the second one” with no list in sight shows one first, and the keyboard alone chooses from it", async ({ browser }) => {
  await bothAtWork(browser, "chat", async (bench) => {
    const { page } = bench;
    await composer(page).fill("Stop the second one");
    await page.keyboard.press("Enter");
    await expectWhichOne(bench);
    await reachByKeyboard(optionOf(page, "Claude Code"));
    await page.keyboard.press("Enter");
    await expect(question(page)).toHaveAttribute("data-answered", "true");
    await bench.onlyStopped("claude");
  });
});

test("an unnamed stop is answered with the pointer, and pressing twice stops no second agent", async ({ browser }) => {
  await bothAtWork(browser, "chat", async (bench) => {
    const { page } = bench;
    await composer(page).fill("Dừng nó lại");
    await page.keyboard.press("Enter");
    await expectWhichOne(bench);
    await optionOf(page, "Codex").dblclick();
    await expect(question(page)).toHaveAttribute("data-answered", "true");
    await expect(question(page).locator("[data-question-option]")).toHaveCount(0);
    await expect(page.getByText(/dừng Codex\.|Codex đã dừng\./u)).toHaveCount(1);
    await bench.onlyStopped("codex");
  });
});
