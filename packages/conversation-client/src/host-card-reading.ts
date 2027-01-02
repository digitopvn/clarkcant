/**
 * A host card that asks the person for a decision is answered only by somebody who could read it.
 *
 * A short window, a narrow column or another view can leave a line or two of a card in sight, buttons included. So a
 * card is shown from its start where it does not fit, and a button on it that allows or answers takes a press only once
 * everything above that button has been on screen: where the card does not fit, scrolling through it is reading it.
 * Refusing loses nothing and is never made to wait.
 */
import { visibleArea } from "./host-question-place.ts";

/** The buttons that allow or answer what a card asks. */
export const ANSWER_BUTTONS =
  "[data-approve], [data-approve-standing], [data-approve-remember], [data-question-answer], [data-question-option], [data-credential-submit]";
const CARD = "[data-host-card]";
/** Rounding, and a border, which is not words. */
const SLACK_PX = 8;
/** More than a scrollbar coming or going, which is not enough to move a card's words elsewhere. */
const REFLOW_PX = 24;
/** How long after a card is first drawn, or the layout around it changes, it is still being put where it can be read. */
const SETTLE_MS = 1_500;
/** Kept between the top of the room and the card's own. */
const ABOVE_PX = 8;

interface Card {
  width: number;
  /** The parts of the card that have been on screen, as distances from its top. */
  seen: [number, number][];
  /** The window and the layout it stood in the last time it was placed. */
  layout: string;
  settling: { from: number; until: number };
  /** Whether any of it was on screen the last time it was placed; absent before the first. */
  shown: boolean | undefined;
}

export interface CardReading {
  /** Whether everything above this button has been on screen. Buttons outside a host card have nothing to be read. */
  read(button: Element): boolean;
  /** Put a waiting card where it can be read from its start, while it is arriving or the layout has just changed. */
  place(button: Element): void;
  /** The person is moving the page themselves: nothing is moved under them. */
  acted(): void;
}

/** The width a card is laid out at, not the one an entrance scaling it draws. */
const widthOf = (card: Element): number => (card as HTMLElement).offsetWidth;

function add(seen: [number, number][], from: number, to: number): [number, number][] {
  const merged: [number, number][] = [];
  for (const [start, end] of [...seen, [from, to] as [number, number]].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last !== undefined && start <= last[1] + SLACK_PX) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

function scrollingAround(element: Element): HTMLElement | undefined {
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    const { overflowY } = getComputedStyle(around);
    if ((overflowY === "auto" || overflowY === "scroll") && around.scrollHeight > around.clientHeight + 1) return around;
  }
  return undefined;
}

export function watchCardReading(): CardReading {
  // By the decision it asks for where the card names one, so a card drawn again elsewhere is still the same card.
  const named = new Map<string, Card>();
  const unnamed = new WeakMap<Element, Card>();
  let actedAt = 0;

  const known = (card: Element, width: number): Card => {
    const name = card.getAttribute("data-approval-id") ?? card.getAttribute("data-question-id");
    const before = name === null ? unnamed.get(card) : named.get(name);
    // A card drawn at another width has its words elsewhere: it is read again.
    if (before !== undefined && Math.abs(before.width - width) <= REFLOW_PX) return before;
    const next = { width, seen: [], layout: before?.layout ?? "", settling: before?.settling ?? { from: 0, until: 0 }, shown: before?.shown };
    if (name === null) unnamed.set(card, next);
    else named.set(name, next);
    return next;
  };

  /** Note what of the card is on screen now, and not under something else. */
  const look = (card: Element): Card | undefined => {
    const box = card.getBoundingClientRect();
    const height = box.bottom - box.top;
    if (height <= 0) return undefined;
    const entry = known(card, widthOf(card));
    const area = document.visibilityState === "visible" && card.checkVisibility?.({ visibilityProperty: true }) !== false ? visibleArea(card) : undefined;
    if (area === undefined || area.right - area.left < box.right - box.left - SLACK_PX) return entry;
    const over = document.elementFromPoint((area.left + area.right) / 2, (area.top + area.bottom) / 2);
    if (over === null || card.contains(over)) entry.seen = add(entry.seen, area.top - box.top, area.bottom - box.top);
    return entry;
  };

  return {
    read(button) {
      const card = button.closest(CARD);
      if (card === null) return true;
      const entry = look(card);
      if (entry === undefined) return false;
      const need = button.getBoundingClientRect().top - card.getBoundingClientRect().top - SLACK_PX;
      return entry.seen.some(([from, to]) => from <= SLACK_PX && to >= need);
    },
    place(button) {
      const card = button.closest(CARD);
      if (card === null) return;
      const box = card.getBoundingClientRect();
      const entry = known(card, widthOf(card));
      const port = scrollingAround(card);
      const now = Date.now();
      // Only what the person or the host changes: the window, and the chat opening or closing. A widget changing its own
      // height changes the room too, and moving the card for that would let the widget choose where it goes.
      const layout = `${String(window.innerWidth)}x${String(window.innerHeight)} ${card.closest("[data-stage-chat]")?.getAttribute("data-stage-chat") ?? ""}`;
      if (entry.layout !== layout) {
        entry.layout = layout;
        entry.settling = { from: now, until: now + SETTLE_MS };
      }
      const wasShown = entry.shown;
      entry.shown = visibleArea(card) !== undefined;
      if (port === undefined || now > entry.settling.until || actedAt >= entry.settling.from) return;
      // A card being shown, one a change of room has just pushed out, or one just arrived below what is read: somebody
      // reading further back is left where they are.
      const arrivedBelow = wasShown === undefined && port.scrollHeight - port.scrollTop - port.clientHeight <= port.clientHeight;
      if (!entry.shown && wasShown !== true && !arrivedBelow) return;
      const frame = port.getBoundingClientRect();
      const fits = box.bottom - box.top + ABOVE_PX <= port.clientHeight;
      const fromTop = box.top - frame.top - ABOVE_PX;
      const by = !fits || box.top < frame.top ? fromTop : box.bottom > frame.bottom ? box.bottom - frame.bottom : 0;
      if (Math.abs(by) >= 2) port.scrollTop += by;
    },
    acted() {
      actedAt = Date.now();
    },
  };
}
