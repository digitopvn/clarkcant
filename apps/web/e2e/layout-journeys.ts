/**
 * Journeys that run against either layout. The stage is the default, and there each page opens the chat drawer as soon
 * as the stage is drawn, because these journeys read and type in the transcript, which the stage keeps there. A classic
 * run (`CC_E2E_LAYOUT=classic`) chooses the classic layout, which has no drawer, and adds nothing. The closed stage is
 * what `stage-*.spec.ts` cover.
 */
import { expect, test as base, type Locator, type Page } from "@playwright/test";

export const STAGE_RUN = process.env.CC_E2E_LAYOUT !== "classic";

/** Runs in the page before its own scripts: opens the drawer once, the first time the stage offers its button. */
const openDrawerOnce = (): void => {
  // A page may be given this twice, by its context and by itself. Two openers would put a closed drawer back.
  const page = window as unknown as { ccDrawerOpener?: boolean };
  if (page.ccDrawerOpener === true) return;
  page.ccDrawerOpener = true;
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

/**
 * `test.use({ stageChat: "closed" })` leaves the drawer shut for a journey about the stage itself: its start screen, or
 * a stage journey that chooses the layout on its own. In the classic layout it changes nothing.
 */
export const test = base.extend<{ stageChat: "open" | "closed"; drawerInEveryContext: void }>({
  stageChat: ["open", { option: true }],
  // A journey may open windows of its own, a phone's or a second person's. They get the drawer too.
  drawerInEveryContext: [
    async ({ browser, stageChat }, use) => {
      if (!STAGE_RUN || stageChat === "closed") return await use();
      const own = browser.newContext;
      browser.newContext = async (options) => {
        const context = await own.call(browser, options);
        await context.addInitScript(openDrawerOnce);
        return context;
      };
      try {
        await use();
      } finally {
        browser.newContext = own;
      }
    },
    { auto: true },
  ],
  // The context and not only its first page: a journey may open a second window beside it.
  context: async ({ context, stageChat }, use) => {
    if (STAGE_RUN && stageChat === "open") await context.addInitScript(openDrawerOnce);
    await use(context);
  },
});

/**
 * The cards matching `selector` in a reply: where the stage holds one (it holds the current turn's results) that is it,
 * and otherwise they are the transcript's, as they always are in the classic layout. `.last()` is the newest while the
 * stage holds at most two; past that, follow the card with `placedCard`.
 */
export const replyCards = (page: Page, selector: string): Locator =>
  page.locator(
    `.cc-onstage-result ${selector}, body:not(:has(.cc-onstage-result ${selector})) .cc-row[data-role="assistant"] ${selector}`,
  );

/**
 * The card a turn just placed, when `before` cards matched `selector` ahead of it, for a journey that goes on using it.
 * In the classic layout that is the next by position, so a later card never moves the locator onto itself. The stage
 * lifts the newest one out of its reply, ahead of the transcript, and puts it back when a later turn makes something
 * new; its position does not last there, so it is followed by its message instead.
 */
export async function placedCard(page: Page, selector: string, before: number): Promise<Locator> {
  const lifted = page.locator(`.cc-onstage-result:has(${selector})`);
  if (!STAGE_RUN || (await lifted.count()) === 0) return page.locator(selector).nth(before);
  // Each column holds its own cards, so the newest is the one ordered last, not the last one in the document.
  const message = await lifted.evaluateAll((cards) => {
    const order = (card: Element): number => Number((card as HTMLElement).style.order);
    return cards.reduce((newest, card) => (order(card) > order(newest) ? card : newest)).getAttribute("data-stage-message");
  });
  return page.locator(`[data-stage-message="${message}"] ${selector}, [data-row-id="${message}"] ${selector}`);
}

/**
 * For a journey that has just made the window phone narrow: waits until the stage has no card outside the transcript,
 * so nothing is still moving under the next press. The classic layout never has one.
 */
export const cardsReturned = (page: Page): Promise<void> => expect(page.locator(".cc-onstage-result")).toHaveCount(0);

/** The conversation itself. With chat open the stage also repeats the latest reply under the Orb, outside it. */
export const inTranscript = (page: Page): Locator => page.locator(".cc-timeline");

/** What names the model in use: the composer's label, or the stage header's button. */
export const modelName = (page: Page): Locator => page.locator(STAGE_RUN ? "[data-stage-model]" : "[data-model-label]");

/** On the stage a spoken session starts as the command bar. These journeys use the voice screen, so it is opened. */
export async function openVoiceScreen(page: Page, by: "pointer" | "keyboard" = "pointer"): Promise<void> {
  if (!STAGE_RUN) return;
  const expand = page.locator('.cc-voice-scrim[data-voice-collapsed="true"] [data-voice-minimize="true"]');
  if (by === "keyboard") await expand.press("Enter");
  else await expand.click();
}

export { expect };
