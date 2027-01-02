import { expect, type Page } from "@playwright/test";
import { test } from "../layout-journeys.ts";

import { readNode } from "../../../../tools/evidence/ledger-audit.ts";
import { startOwnNode } from "../own-node.ts";
import { report } from "./evidence.ts";

/**
 * How long somebody new waits for the first thing that is really theirs.
 *
 * The three sample chips answer at once and without a model. That is worth having, and it is not an answer to
 * anything: a time that took the sample for a success would look good on a node where nothing works. Both times are
 * measured, from the same page load, and are given under their own names.
 *
 * The model here is scripted, so these numbers are the product's own share of the wait: the page, the sign-in, the
 * first screen and the turn. What a real model adds is measured on a real account.
 */
const QUESTION = "thử audio giả lập";
const ANSWER = "Fixture đã nhận câu bạn nói";

const settled = (page: Page) => page.locator('[data-role="assistant"]:not([data-live="true"])');
/** A stored answer that carries no sample label. */
const realAnswer = (page: Page) => settled(page).filter({ hasNot: page.locator("[data-freshness='sample']") }).filter({ hasText: ANSWER });

test.describe.configure({ timeout: 120_000 });
test.use({ storageState: { cookies: [], origins: [] } });

test("a new profile reaches its first real answer, timed apart from the sample", async ({ browser }, info) => {
  const timings: { name: string; ms: number }[] = [];
  let stored = 0;
  for (const sampleFirst of [false, true]) {
    const visit = sampleFirst ? "after trying a sample" : "asking at once";
    await test.step(visit, async () => {
      const node = await startOwnNode("first-visit");
      const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
      context.setDefaultTimeout(20_000);
      try {
        const page = await context.newPage();
        const { links } = (await node.cli("web", "code")) as { links: string[] };
        const opened = performance.now();
        const since = (): number => Math.round(performance.now() - opened);
        await page.goto(links[0]!);
        await page.locator("[data-onboarding-start]").click();
        await expect(page.locator("[data-composer]")).toBeVisible();
        timings.push({ name: `page load to a place to type, ${visit}`, ms: since() });

        if (sampleFirst) {
          await page.locator("[data-suggestion]").first().click();
          // The stage draws the finished reply's card beside the Orb rather than inside its row.
          await expect(settled(page).locator("[data-freshness='sample']").or(page.locator(".cc-onstage-result [data-freshness='sample']")).first()).toBeVisible();
          timings.push({ name: "page load to the sample, which is not an answer", ms: since() });
          // The sample stands in the conversation as a finished reply, and is still not what is being waited for.
          await expect(settled(page)).not.toHaveCount(0);
          await expect(realAnswer(page)).toHaveCount(0);
        }

        await page.locator("[data-composer]").fill(QUESTION);
        await page.locator("[data-composer]").press("Enter");
        await expect(realAnswer(page)).toBeVisible();
        timings.push({ name: `page load to the first real answer, ${visit}`, ms: since() });

        // What was timed is what the node keeps, in answer to that question, and not a line of the page's own.
        const { messages } = readNode(node.dataDir);
        const asked = messages.findIndex((message) => message.byPerson && message.text === QUESTION);
        expect(asked).toBeGreaterThanOrEqual(0);
        expect(messages.slice(asked + 1).filter(({ role }) => role === "assistant").map(({ text }) => text).join("\n")).toContain(ANSWER);
        stored = messages.length;
      } finally {
        await context.close();
        await node.stop();
      }
    });
  }
  const at = (name: string): number => timings.find((timing) => timing.name.startsWith(name))?.ms ?? Number.NaN;
  expect(at("page load to the first real answer, after")).toBeGreaterThan(at("page load to the sample"));
  report(info, {
    startingState: "A node nobody has used and a browser that has never opened it, twice: once asking at once, once playing a sample first.",
    visibleOutcome: "The scripted model's answer to the typed question, settled and without a sample label.",
    persistedState: `The question and its answer are among the ${String(stored)} messages the node keeps.`,
    timings,
  });
});
