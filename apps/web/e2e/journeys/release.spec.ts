import { expect, test, type Browser, type TestInfo } from "@playwright/test";

import { report } from "./evidence.ts";
import { attachPhoto, audit, composer, enterServiceKey, markBin, openBench, said, type Asked, type NodeRecord, type Way } from "./release-bench.ts";

/**
 * The epic's first promise, in one sitting: code work handed to an agent, a photo edited while it runs, a second agent
 * reading exactly what the first one changed, and one correction on the way.
 *
 * The same sitting is worked twice, by voice with the workspace on and typed with it off, and has to leave the same
 * things behind. What counts is read from the node's own tables, never from what the page or a reply says.
 */
const FIX = "Giao Claude sửa getUserId trong demo-app";
const CORRECTION = "Nhắc Claude: à không, trả về 3 thôi";
const PHOTO = "Làm sáng ảnh này, xoá thùng rác bên cạnh";
const REVIEW = "Nhờ Codex xem lại phần Claude vừa sửa";
const DRAFT = "viết dở: gửi ảnh này cho khách";
const FIXED = "export function getUserId() { return 3; }";

test.describe.configure({ timeout: 240_000 });
test.skip(process.platform === "win32", "the stand-in coding agents are shell scripts, which Windows does not start");

/** What a sitting leaves behind, without the ids and times that differ between any two. */
interface Left {
  said: string[];
  draft: string;
  pins: number;
  submissions: number;
  agentStarts: { claude: number; codex: number };
  effects: ReturnType<typeof audit>["effects"];
}
const EXPECTED: Left = {
  said: [FIX, CORRECTION, REVIEW],
  draft: DRAFT,
  pins: 1,
  submissions: 1,
  agentStarts: { claude: 1, codex: 1 },
  effects: { requested: 3, recorded: 3, duplicates: 0, unmatched: 0, wrongTarget: 0 },
};

async function sitting(browser: Browser, info: TestInfo, way: Way, workspace: boolean): Promise<void> {
  const bench = await openBench(browser, way, workspace);
  const { page, agents, service, node, api, tell, tellEditor, record } = bench;
  const canvas = page.locator("[data-canvas='true']");
  const done = (kind: string): NodeRecord["done"] => record().done.filter((one) => one.kind === kind);
  const settled = async (taskId: string): Promise<void> => {
    await expect.poll(() => bench.taskState(taskId), { timeout: 30_000 }).toBe("succeeded");
  };
  const timings: { name: string; ms: number }[] = [];
  const timed = async (name: string, run: () => Promise<unknown>): Promise<void> => {
    const from = performance.now();
    await run();
    timings.push({ name, ms: Math.round(performance.now() - from) });
  };
  try {
    // Somebody who has used this before: a question, its answer, and a mini-app they pinned.
    await page.locator("[data-suggestion]").first().click();
    await page.locator("[data-pin-instance]").first().click({ timeout: 30_000 });
    await expect(page.locator("[data-pin-shelf='true'] [data-pin-id]")).toHaveCount(1);
    await expect.poll(() => record().pins.length).toBe(1);
    const before = record();
    expect(said(before)).toHaveLength(1);

    agents.script("claude", `[[wait fix]][[write account.ts|${FIXED}]]`);
    await test.step("code work goes to the agent that was named, once", async () => {
      await timed("from the request to the agent at work", async () => {
        await tell(FIX);
        await expect.poll(() => agents.reached("claude", "fix"), { timeout: 30_000 }).toBe(true);
      });
    });
    const [fix] = done("code");
    if (fix === undefined) throw new Error("the node holds no work for the agent");

    let attachmentId = "";
    await test.step("while it works, a photo is brightened and an object taken out of it", async () => {
      attachmentId = await attachPhoto(bench);
      await tellEditor(PHOTO);
      const editor = page.locator("[data-photo-editor]");
      await enterServiceKey(bench);
      await editor.locator("[data-photo-remove]").click();
      await markBin(bench);
      await editor.locator("[data-photo-service-allow]").click();
      await editor.locator("[data-photo-result] [data-photo-adopt]").click({ timeout: 20_000 });
      const [copy] = await Promise.all([page.waitForEvent("download"), editor.locator("[data-photo-export]").click()]);
      expect(copy.suggestedFilename()).toBe("bai-bien-edited.png");
      await page.keyboard.press("Escape");
      await page.locator("[data-attachment-remove]").click();
      expect(service.submissions).toHaveLength(1);
    });

    await test.step(workspace ? "the workspace opens over it and closes again" : "there is no workspace to open", async () => {
      await page.keyboard.press("Control+Backslash");
      if (workspace) {
        await expect(canvas).toBeVisible();
        await page.keyboard.press("Control+Backslash");
      }
      await expect(canvas).toHaveCount(0);
      await expect(page.locator("[data-put-on-canvas]").first()).toBeAttached({ attached: workspace });
    });

    await test.step("one correction reaches the agent that is working, and starts nothing", async () => {
      await timed("from the correction to the agent having it", async () => {
        await tell(CORRECTION);
        await expect.poll(() => agents.notes("claude", "heard").length, { timeout: 20_000 }).toBe(2);
      });
      expect(JSON.stringify(agents.notes("claude", "heard")[1])).toContain("à không, trả về 3 thôi");
      expect(done("code"), "still one piece of work").toHaveLength(1);
      agents.release("claude", "fix");
      await settled(fix.id);
    });

    await test.step("the other agent reads exactly what changed, and its review is tied to that", async () => {
      await tell(REVIEW);
      await expect.poll(() => done("review").length, { timeout: 20_000 }).toBe(1);
      await settled(done("review")[0]!.id);
      const [turn] = agents.notes("codex", "turns");
      expect(JSON.stringify(turn)).toContain(`+${FIXED}`);
      const review = page.locator('[data-patch-review="true"]');
      await expect(review.locator("[data-patch-review-findings]")).toContainText("account.ts:1", { timeout: 20_000 });
      const { timeline } = await reviewedDigest(bench.api, before.messages[0]!.conversationId);
      const now = await api<{ status: string; digest: string }>("POST", `/tasks/${fix.id}/diff-status`, timeline.binding);
      expect(now).toMatchObject({ status: "current", digest: timeline.digest });
    });

    await test.step("a message left half written is still there after the page is loaded again", async () => {
      await composer(page).fill(DRAFT);
      await page.waitForTimeout(500);
      await page.reload();
      await expect(composer(page)).toHaveValue(DRAFT, { timeout: 20_000 });
      await expect(page.locator("[data-pin-shelf='true'] [data-pin-id]")).toHaveCount(1);
    });

    const after = record();
    const asked: Asked[] = [
      { kind: "code", target: "rt_claude_code demo-app", said: FIX },
      { kind: "image", target: attachmentId },
      { kind: "review", target: `rt_codex ${fix.id}`, said: REVIEW },
    ];
    const judged = audit(asked, after, before);
    expect(judged.findings).toEqual([]);
    const left: Left = {
      said: said(after).slice(said(before).length), draft: await composer(page).inputValue(), pins: after.pins.length, submissions: service.submissions.length,
      agentStarts: { claude: agents.notes("claude", "launches").length, codex: agents.notes("codex", "turns").length }, effects: judged.effects,
    };
    expect(left).toEqual(EXPECTED);
    expect(node.output(), "the key is never printed").not.toContain("stand-in-key");
    report(info, {
      startingState: `A signed-in browser with one earlier question and one pinned mini-app. ${way === "voice" ? "Scripted speech" : "Typed"}, workspace ${workspace ? "on" : "off"}.`,
      visibleOutcome: "The review stands beside the exact change; the edited photo was saved as a copy; the draft and the pin are where they were.",
      persistedState: `${String(after.messages.length)} messages, the ${String(before.messages.length)} earlier ones unchanged; ${String(after.pins.length)} pin.`,
      effects: judged.effects, repeatedInstructions: 0, wrongTargets: judged.effects.wrongTarget, workLost: 0, timings,
    });
  } finally {
    await bench.close();
  }
}

/** The review's card as the conversation keeps it: the change it was given, and how to look at that change again. */
async function reviewedDigest(api: <T>(method: string, path: string) => Promise<T>, conversationId: string): Promise<{ timeline: { digest: string; binding: unknown } }> {
  const { messages } = await api<{ messages: { blocks: { patchReview?: { digest: string }; gitObservations?: unknown[] }[] }[] }>("GET", `/conversations/${conversationId}/timeline`);
  const card = messages.flatMap(({ blocks }) => blocks).find(({ patchReview }) => patchReview !== undefined);
  if (card?.patchReview === undefined) throw new Error("the conversation keeps no review");
  return { timeline: { digest: card.patchReview.digest, binding: card.gitObservations?.[0] } };
}

test("code work, a photo and a review of the exact change by voice, with one correction and nothing done twice", async ({ browser }, info) => {
  await sitting(browser, info, "voice", true);
});

test("with the workspace turned off, the same requests through chat leave the same history, draft, pin and counts", async ({ browser }, info) => {
  await sitting(browser, info, "chat", false);
});
