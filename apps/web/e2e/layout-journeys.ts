/**
 * Journeys that run against either layout. In a stage run (`CC_E2E_LAYOUT=stage`) each page opens the chat drawer as
 * soon as the stage is drawn, because these journeys read and type in the transcript, which the stage keeps there. In
 * the classic layout there is no drawer and nothing is added. The closed stage is what `stage-*.spec.ts` cover.
 */
import { expect, test as base, type Locator, type Page } from "@playwright/test";

export const STAGE_RUN = process.env.CC_E2E_LAYOUT === "stage";

/** Runs in the page before its own scripts: opens the drawer once, the first time the stage offers its button. */
const openDrawerOnce = (): void => {
  const watch = new MutationObserver(() => {
    const toggle = document.querySelector<HTMLButtonElement>('[data-stage-chat-toggle="true"][aria-expanded="false"]');
    if (toggle === null) return;
    watch.disconnect();
    toggle.click();
  });
  watch.observe(document, { subtree: true, childList: true });
};

/** For a page a journey opens itself, such as a phone's context: the same drawer in a stage run. */
export async function openDrawerInStageRun(page: Page): Promise<void> {
  if (STAGE_RUN) await page.addInitScript(openDrawerOnce);
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await openDrawerInStageRun(page);
    await use(page);
  },
});

/**
 * The cards matching `selector` in a reply: where the stage holds one (it holds the current turn's results) that is it,
 * and otherwise they are the transcript's, as they always are in the classic layout. `.last()` is the newest.
 */
export const replyCards = (page: Page, selector: string): Locator =>
  page.locator(
    `.cc-onstage-result ${selector}, body:not(:has(.cc-onstage-result ${selector})) .cc-row[data-role="assistant"] ${selector}`,
  );

/** What names the model in use: the composer's label, or the stage header's button. */
export const modelName = (page: Page): Locator => page.locator(STAGE_RUN ? "[data-stage-model]" : "[data-model-label]");

/** On the stage a spoken session starts as the command bar. These journeys use the voice screen, so it is opened. */
export async function openVoiceScreen(page: Page): Promise<void> {
  if (!STAGE_RUN) return;
  await page.locator('.cc-voice-scrim[data-voice-collapsed="true"] [data-voice-minimize="true"]').click();
}

export { expect };
