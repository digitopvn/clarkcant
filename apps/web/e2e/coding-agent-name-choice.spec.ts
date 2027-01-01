import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, type Browser, type Page } from "@playwright/test";
import { inTranscript, test } from "./layout-journeys.ts";

import { answerAloud, expectAsked, optionOf, question, reachByKeyboard } from "./journeys/question-ways.ts";
import { openBench, type ReleaseBench, type Way } from "./journeys/release-bench.ts";
import { openScreen } from "./screens-bench.ts";

/**
 * A function called by its spoken words, in a project that writes it in two ways.
 *
 * What is claimed is that the person sees both spellings with the file each is in, that nothing starts before they
 * choose, and that their choice starts one run on exactly that one, however often they press. The node, the search
 * through the commit, the question and the agent's process are real. The agent is a stand-in, the words the microphone
 * hears are scripted, and the phone is Chromium with a phone's size and touch.
 */
const SAID = "Giao Claude sửa get user ID trong demo-app";
const FILES = { getUserId: "account.ts", getUserID: "src/legacy/session.ts" } as const;
type Spelling = keyof typeof FILES;

test.describe.configure({ timeout: 120_000 });
test.skip(process.platform === "win32", "the stand-in coding agent is a shell script, which Windows does not start");

interface Asked extends ReleaseBench {
  /** One run, on the chosen one, and no other, whatever was pressed since. */
  oneRunOn: (chosen: Spelling) => Promise<void>;
}

/**
 * Every read of the conversation answers as if the question had not been asked, until the inbox has listed it. This is
 * the order when it is asked after Voice has ended: the page's last read comes before the question does.
 */
async function askedAfterTheLastRead(page: Page): Promise<void> {
  let listed = false;
  await page.route(/\/inbox$/u, async (route) => {
    const response = await route.fetch();
    const inbox = (await response.json()) as { waiting: { kind: string }[] };
    listed ||= inbox.waiting.some(({ kind }) => kind === "question");
    await route.fulfill({ response });
  });
  await page.route(/\/timeline\?/u, async (route) => {
    const response = await route.fetch();
    if (listed) return route.fulfill({ response });
    const timeline = (await response.json()) as { messages: { blocks: { type: string }[] }[]; window: { fromSequence: number; toSequence: number; sequences: number[] } };
    // The message that asks is left out whole: a stored message never changes, so it cannot gain the card later.
    const stored = timeline.messages.map(({ blocks }) => !blocks.some(({ type }) => type === "question-card"));
    timeline.messages = timeline.messages.filter((_, index) => stored[index]);
    timeline.window.sequences = timeline.window.sequences.filter((_, index) => stored[index]);
    timeline.window.toSequence = timeline.window.sequences.at(-1) ?? timeline.window.fromSequence;
    await route.fulfill({ response, json: timeline });
  });
}

async function askedWhichName(browser: Browser, way: Way, run: (bench: Asked) => Promise<void>): Promise<void> {
  const bench = await openBench(browser, way, false);
  const { agents, page, project, record, taskState, tell } = bench;
  const runs = (): ReturnType<typeof record>["done"] => record().done.filter(({ kind }) => kind === "code");
  try {
    const legacy = join(project, FILES.getUserID);
    mkdirSync(dirname(legacy), { recursive: true });
    writeFileSync(legacy, "export function getUserID() { return 2; }\n");
    for (const args of [["add", "."], ["commit", "-m", "Keep the older session"]]) {
      execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: project, stdio: "pipe" });
    }
    agents.script("claude", "[[wait chosen]][[write done.txt|xong]]");
    if (way === "voice") await askedAfterTheLastRead(page);
    await tell(SAID);
    await expectBoth(page);
    expect(runs()).toEqual([]);
    expect(agents.notes("claude", "launches")).toEqual([]);
    await run({
      ...bench,
      oneRunOn: async (chosen) => {
        const [other] = (Object.keys(FILES) as Spelling[]).filter((name) => name !== chosen);
        await expect.poll(() => agents.reached("claude", "chosen"), { timeout: 30_000 }).toBe(true);
        await expect(inTranscript(page).getByText(`${chosen} (${FILES[chosen]})`)).toBeVisible();
        await expect(inTranscript(page).getByText("Đó là mặc định, vì bạn chưa chọn mức nào khác"), "told while it works, not only in its report").toHaveCount(1);
        agents.release("claude", "chosen");
        await expect.poll(() => runs().map(({ id }) => taskState(id)), { timeout: 30_000 }).toEqual(["succeeded"]);
        expect(agents.notes("claude", "launches")).toHaveLength(1);
        const heard = agents.notes("claude", "heard").map(({ words }) => String(words)).join("\n");
        expect(heard).toContain(chosen);
        expect(heard).toContain(FILES[chosen]);
        expect(heard).not.toContain(other);
      },
    });
  } finally {
    await bench.close();
  }
}

async function expectBoth(page: Page): Promise<void> {
  const asked = await expectAsked(page, 2);
  await expect(asked.locator(".cc-question-option-label")).toHaveText(["1. getUserId", "2. getUserID"]);
  await expect(asked.locator(".cc-question-option-desc")).toHaveText([FILES.getUserId, FILES.getUserID]);
}

test("a name said aloud is shown in both spellings, and the number said aloud starts one run on that one", async ({ browser }) => {
  await askedWhichName(browser, "voice", async (bench) => {
    await answerAloud(bench, "chọn số hai");
    await bench.oneRunOn("getUserID");
  });
});

test("the keyboard alone chooses between two spellings, and pressing again starts nothing more", async ({ browser }) => {
  await askedWhichName(browser, "chat", async (bench) => {
    const { page } = bench;
    await reachByKeyboard(optionOf(page, /getUserId/u));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(question(page)).toHaveAttribute("data-answered", "true");
    await bench.oneRunOn("getUserId");
  });
});

test("a name asked for at the desk is chosen by touch on the phone, and neither a second tap nor a late press at the desk starts more", async ({ browser }) => {
  await askedWhichName(browser, "chat", async (bench) => {
    const phone = await openScreen(browser, bench.node, "phone");
    try {
      await expectBoth(phone.page);
      const chosen = optionOf(phone.page, /getUserID/u);
      await chosen.scrollIntoViewIfNeeded();
      const place = await chosen.boundingBox();
      if (place === null) throw new Error("the choice is not on the phone's screen");
      const [x, y] = [place.x + place.width / 2, place.y + place.height / 2];
      // The desk is told of the answer as it happens. Its reads are held, so the press below is made on what it showed
      // before being told, which is when a late press can still happen.
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      await bench.page.route(/\/timeline\?/u, async (route) => {
        await held;
        await route.continue();
      });
      await phone.page.touchscreen.tap(x, y);
      await phone.page.touchscreen.tap(x, y);
      const expectClosed = async (page: Page): Promise<void> => {
        await expect(question(page)).toHaveAttribute("data-answered", "true");
        await expect(question(page).locator("[data-question-option]")).toHaveCount(0);
      };
      await expectClosed(phone.page);
      // Both are still there on the desk. The other one, pressed now, comes too late.
      await optionOf(bench.page, /getUserId/u).click();
      await expect(bench.page.getByText("Câu hỏi này đã được trả lời hoặc đã bỏ qua.")).toBeVisible();
      release();
      await expectClosed(bench.page);
      await bench.oneRunOn("getUserID");
    } finally {
      await phone.context.close();
    }
  });
});
