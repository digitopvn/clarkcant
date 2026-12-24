/**
 * Tab inside a dialog that covers the page.
 *
 * What is behind it is still on the page and would take the keyboard while nobody can see it. What the host draws above
 * every dialog, a question that waits for a press, is marked `data-over-dialogs` and is part of the same round: a person
 * who sees it has to be able to reach it.
 */

/** Elements a dialog is allowed to move focus between. */
export const FOCUSABLE =
  'a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, summary, audio[controls], video[controls], iframe, [tabindex]:not([tabindex="-1"]):not(:disabled)';

const OVER_DIALOGS = "[data-over-dialogs]";

/** Safari before 17.4 and others of its time cannot be asked, so there it is worked out: drawn somewhere, and not made invisible. */
const isSeen = (element: HTMLElement): boolean =>
  typeof element.checkVisibility === "function"
    ? element.checkVisibility({ visibilityProperty: true })
    : element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";

const tabStops = (region: Element): HTMLElement[] =>
  [...region.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.tabIndex >= 0 && isSeen(element));

/** The dialog and what is drawn above it, each with the places Tab stops at. */
function regionsOf(dialog: Element): { region: Element; stops: HTMLElement[] }[] {
  const over = [...document.querySelectorAll(OVER_DIALOGS)].filter((region) => !dialog.contains(region));
  return [dialog, ...over].map((region) => ({ region, stops: tabStops(region) })).filter(({ stops }) => stops.length > 0);
}

/** Whether focus is in the dialog or in something drawn above it. */
export function isInDialog(dialog: Element, element: Element | null): boolean {
  return element !== null && (dialog.contains(element) || element.closest(OVER_DIALOGS) !== null);
}

/**
 * Answer a Tab press for the dialog in front. The browser moves focus as it always does, and only a step that would leave
 * goes on at the other end instead.
 */
export function keepTabIn(event: KeyboardEvent, dialog: HTMLElement): void {
  const regions = regionsOf(dialog);
  const step = event.shiftKey ? -1 : 1;
  const active = document.activeElement;
  const at = active === null ? -1 : regions.findIndex(({ region }) => region.contains(active));
  const enter = (index: number): void => {
    const stops = regions[(index + regions.length) % regions.length]?.stops;
    (step === 1 ? stops?.[0] : stops?.at(-1))?.focus();
  };
  if (regions.length === 0 || at === -1) {
    event.preventDefault();
    enter(0);
    return;
  }
  const towards = step === 1 ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
  if (regions[at]?.stops.some((stop) => stop !== active && (active!.compareDocumentPosition(stop) & towards) !== 0)) {
    // A group of radio buttons is one stop for the browser and several here, so its last step can still lead out.
    setTimeout(() => {
      const now = document.activeElement;
      if (dialog.isConnected && now !== document.body && !isInDialog(dialog, now)) enter(at + step);
    });
    return;
  }
  event.preventDefault();
  enter(at + step);
}
