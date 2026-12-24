import { expect, type Locator, type Page } from "@playwright/test";

import type { ReleaseBench } from "./release-bench.ts";

/** The host's own question, answered in each of the ways a person has. */
export const question = (page: Page): Locator => page.locator('[data-host-card="question"]').last();

export const optionOf = (page: Page, words: string | RegExp): Locator => question(page).locator("[data-question-option]").filter({ hasText: words });

/** Asked, not answered, and with nothing chosen for the person. */
export async function expectAsked(page: Page, choices: number): Promise<Locator> {
  const asked = question(page);
  await expect(asked).toHaveAttribute("data-answered", "false", { timeout: 20_000 });
  await expect(asked.locator("[data-question-option]")).toHaveCount(choices);
  return asked;
}

/** Said to the microphone while the question is open. An answer is not a message, so the card is what shows it was heard. */
export async function answerAloud({ api, page }: Pick<ReleaseBench, "api" | "page">, words: string): Promise<void> {
  await api("POST", "/voice-fixture/words", { words });
  await page.locator('button[data-voice-open="true"]').click();
  await expect(question(page)).toHaveAttribute("data-answered", "true", { timeout: 30_000 });
  await page.locator("[data-voice-end]").click();
}

/** Reached with Tab alone, as a person without a pointer reaches it. */
export async function reachByKeyboard(target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  const { keyboard } = target.page();
  for (let step = 0; step < 80 && !(await target.evaluate((element) => element === document.activeElement)); step += 1) await keyboard.press("Tab");
  await expect(target).toBeFocused();
}
