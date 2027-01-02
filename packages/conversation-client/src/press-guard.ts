import { ANSWER_BUTTONS, watchCardReading } from "./host-card-reading.ts";
import { pressAnswers, pressesSettled, QUESTION_READING_MS, watchPresses, windowIsAttended } from "./host-question.tsx";
import { recentGround, REMEMBERED_MS, visibleArea, type Area } from "./host-question-place.ts";

/**
 * The host's buttons that stand in the page, such as an approval card's, and the ones that hand a file to the computer
 * (`data-press-guard`): the file may be one a widget made.
 *
 * A floating question can be put clear of a widget (`host-question-place.ts`). A card stands wherever the layout puts
 * it, and a widget changes the layout by changing its own height, under a person who is pressing one spot in it. So a
 * button that stands where a widget frame has been lately, or where the person has just pressed on a widget, follows
 * the question's rule: it takes only a press that stands alone, made after it has been there for the reading time. A
 * button anywhere else answers at once.
 *
 * What a person presses inside a frame is never heard by the host, so a frame's whole ground counts as the spot.
 *
 * A button that would refuse a press says so: it is marked while it has not stood long enough and while presses are still
 * going on. A button that replaces or throws away somebody's words (`data-press-deliberate`) follows the rule wherever
 * it stands, since a second press meant for the button it took the place of would otherwise do it. A button that allows
 * or answers what a card asks is also held until what it asks has been read (`host-card-reading.ts`).
 */

/** A host card, and the host's other places for a decision or a download that stand outside a card. */
const HOSTS = '[data-owner="host"], [data-press-guard]';
const GUARDED = '[data-owner="host"] button, [data-press-guard] button, button[data-press-guard]';
const DELIBERATE = "button[data-press-deliberate]";
/** Stopping is never made to wait. */
const STOPS =
  "[data-stop-work], [data-panel-stop], [data-task-stop], [data-control-stop], [data-control-takeover], " +
  "[data-desk-stop], [data-patch-review-stop], [data-photo-stop], [data-photo-service-stop]";
/** A dialog the person opened covers the page, so no widget moves what is in it; a host question has its own rule. */
const EXEMPT = '[aria-modal="true"], [data-modal="true"], .cc-artifact-prompt';
/** Where a widget is drawn in the host's own page, so a press there is one the host hears. */
const ON_WIDGET = "[data-widget-instance], [data-live-instance], [data-surface-instance], [data-canvas-item]";
/** How far from a press a button still counts as under the same spot: a hand does not land on one pixel twice. */
const SAME_SPOT_PX = 12;
/** A button that moves no further than this has not gone anywhere: a press effect, or rounding. */
const STILL_PX = 4;

interface Standing {
  area: Area;
  /** Since when the person could have been reading it where it is; absent while they are not at the window. */
  since: number | undefined;
}

const guarded = (button: Element): boolean =>
  button.matches(DELIBERATE) || (button.matches(GUARDED) && !button.matches(STOPS) && button.closest(EXEMPT) === null);

const overlaps = (a: Area, b: Area): boolean => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const moved = (a: Area, b: Area): boolean => Math.abs(a.left - b.left) > STILL_PX || Math.abs(a.top - b.top) > STILL_PX;

/**
 * Watch the host's buttons for as long as the page shows them. A button held back says so (`aria-disabled`, as a host
 * question's does) and keeps its place in the tab order. Returns what stops the watch.
 */
export function guardPresses(): () => void {
  const standing = new Map<Element, Standing>();
  /** The buttons held back, each with what `aria-disabled` said before. */
  const held = new Map<HTMLElement, string | null>();
  let pressed: { area: Area; at: number }[] = [];
  const reading = watchCardReading();
  const unread = (button: HTMLElement): boolean => button.matches(ANSWER_BUTTONS) && !reading.read(button);

  /** The places a person may be pressing for a widget's sake. */
  const ground = (now: number): Area[] => {
    pressed = pressed.filter((press) => now - press.at <= REMEMBERED_MS);
    return [...recentGround(), ...pressed.map((press) => press.area)];
  };

  /** Where the button stands, when its presses have to be judged; nothing for a button that answers at once. */
  const look = (button: HTMLElement, spots: readonly Area[], now: number): Standing | undefined => {
    const onSpot = (area: Area): boolean => spots.some((spot) => overlaps(spot, area));
    const always = button.matches(DELIBERATE);
    // The box first: it is cheap, and with no widget about it is all that is ever asked.
    const box = button.getBoundingClientRect();
    const area = always || onSpot(box) ? visibleArea(button) : undefined;
    const seen = area !== undefined && button.checkVisibility?.({ visibilityProperty: true }) !== false ? area : undefined;
    if (!always && (seen === undefined || !onSpot(seen))) {
      standing.delete(button);
      return undefined;
    }
    // Listened for from the first button that has to judge a press: a press that could spoil a later one comes after.
    watchPresses();
    const before = standing.get(button);
    const stayed = seen !== undefined && before !== undefined && !moved(before.area, seen);
    const next = {
      // The first place is kept while it stays, so a slow creep adds up to a move.
      area: stayed ? before.area : (seen ?? box),
      // Nothing is being read of a button out of sight, nor by somebody who is not at the window.
      since: seen === undefined || !windowIsAttended() ? undefined : stayed ? (before.since ?? now) : now,
    };
    standing.set(button, next);
    return next;
  };

  /** From when a press counts, once the button has been there long enough. */
  const readyAt = ({ since }: Standing, now: number): number | undefined =>
    since === undefined || now - since < QUESTION_READING_MS ? undefined : since + QUESTION_READING_MS;

  const release = (button: HTMLElement): void => {
    const before = held.get(button);
    if (before === undefined) return;
    held.delete(button);
    if (before === null) button.removeAttribute("aria-disabled");
    else button.setAttribute("aria-disabled", before);
    button.removeAttribute("data-press-held");
  };

  const scan = (): void => {
    const now = Date.now();
    const spots = ground(now);
    const settled = pressesSettled();
    const looked = new Set<Element>();
    const waiting = new Set<HTMLElement>();
    // With no widget about and nothing held, only the buttons that always wait, or are read first, need a look.
    const asked = spots.length === 0 && held.size === 0 ? `${ANSWER_BUTTONS}, ${DELIBERATE}` : `${GUARDED}, ${DELIBERATE}`;
    for (const button of document.querySelectorAll<HTMLElement>(asked)) {
      if (!guarded(button)) continue;
      looked.add(button);
      if (button.matches(ANSWER_BUTTONS)) reading.place(button);
      const stands = look(button, spots, now);
      // One held when a run of presses reached it waits for the run to end, however long ago the widget left: forgetting
      // the ground must not hand the button to the rest of the run.
      const wait = stands === undefined ? !settled && held.has(button) : !settled || readyAt(stands, now) === undefined;
      if (!unread(button) && !wait) continue;
      waiting.add(button);
      // A button its card has already turned off keeps the card's own word for it. One held here is marked again if a
      // redraw wrote over the mark.
      if (button.getAttribute("aria-disabled") === "true") continue;
      if (!held.has(button)) held.set(button, button.getAttribute("aria-disabled"));
      button.setAttribute("aria-disabled", "true");
      button.setAttribute("data-press-held", "true");
    }
    for (const button of held.keys()) if (!waiting.has(button)) release(button);
    // A button no longer asked about starts its reading time again if it comes back, and is not kept from being freed.
    for (const button of standing.keys()) if (!looked.has(button)) standing.delete(button);
  };

  const onPointerDown = (event: PointerEvent): void => {
    // A press on the host's own controls is not one on a widget, wherever they are drawn.
    if (!(event.target instanceof Element) || event.target.closest(HOSTS) !== null || event.target.closest(ON_WIDGET) === null) return;
    const { clientX: x, clientY: y } = event;
    pressed.push({
      area: { left: x - SAME_SPOT_PX, top: y - SAME_SPOT_PX, right: x + SAME_SPOT_PX, bottom: y + SAME_SPOT_PX },
      at: Date.now(),
    });
  };

  const onActed = (): void => reading.acted();
  const ACTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

  // On the window and while capturing, so a press that does not count never reaches the button's own handler.
  const onClick = (event: MouseEvent): void => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (button === null || !guarded(button)) return;
    if (unread(button)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const now = Date.now();
    // Looked at again at the press: a button that has just moved is not the one the person read.
    const stands = look(button, ground(now), now);
    // Nowhere a widget has been and not held: it answers at once. One still held from a run waits for the run to end.
    if (stands === undefined && !held.has(button)) return;
    if (pressAnswers(button, stands === undefined ? 0 : readyAt(stands, now))) return;
    event.preventDefault();
    event.stopPropagation();
  };

  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("click", onClick, true);
  for (const name of ACTS) window.addEventListener(name, onActed, { capture: true, passive: true });
  // Asked again and again rather than by events: what moves a button (a frame growing, a reply arriving) says nothing.
  const timer = setInterval(scan, 100);
  return () => {
    clearInterval(timer);
    window.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("click", onClick, true);
    for (const name of ACTS) window.removeEventListener(name, onActed, true);
    for (const button of held.keys()) release(button);
  };
}
