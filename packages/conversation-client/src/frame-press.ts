import { randomUuid } from "@clarkcant/contracts";

/**
 * Whether the person just pressed inside a widget's frame.
 *
 * The page cannot see input inside a sandboxed frame. It can see that focus is in the frame and that the browser still
 * counts a user activation (`navigator.userActivation.isActive`), and it sees every input of its own. An activation is
 * only counted for the frame at once when this page's own input cannot account for it: none in the last few seconds, or
 * the person moved focus into the frame by pointer after their last press here. Focus this page moved into a frame
 * itself, and keyboard input here (a Tab into a frame is one), count for nothing at once.
 *
 * A script can move focus too. In Chromium a frame can take focus only within a few seconds of a press inside it, so the
 * move counts at once only when no frame had focus in the few seconds before the person's last press here: otherwise the
 * frame they just left could take focus back and pass their press on this page off as one inside it. Other browsers are
 * not known to hold frames to that, so there the move never counts at once.
 *
 * When only this page's own recent input stands in the way, the answer waits for that activation to lapse: one still
 * counted then came from a frame. That is how someone using only the keyboard, who just tabbed into a widget and pressed
 * Enter there, is still recognised. More input here during the wait ends it with no.
 *
 * A press is named, so the node can tell one press from the next: calls made while the same activation is counted carry
 * the same name, and one press lets one call that changes something run without asking (`takePress` waits out a count to
 * tell a second press from the first).
 *
 * Nothing a frame sends is read.
 */

/** How long a browser keeps counting an activation (Chromium and Firefox: five seconds). */
export const ACTIVATION_LIFESPAN_MS = 5_000;

/** Past the lifespan before the browser is asked again, so an earlier activation has surely lapsed. */
const RECHECK_MARGIN_MS = 50;

export interface PressEvidence {
  /** The browser still counts a user activation on this page or a frame in it. */
  activated: boolean;
  /** Focus is in this frame. */
  focused: boolean;
  now: number;
  /** When this page last took input of its own, and whether it was a key. */
  lastInput: { at: number; key: boolean } | undefined;
  /** When the person's last press or key on this page began. */
  lastDownAt: number;
  /** When focus last left this page's own content for this frame. */
  enteredAt: number | undefined;
  /** When this page last put focus in a frame itself. */
  placedAt: number;
  /** When focus was last in any frame, as far as this page's own events tell: as it left one, or was pressed out of it. */
  frameHeldAt: number;
  /** The browser lets a frame take focus only within a few seconds of a press inside it. */
  focusNeedsPress: boolean;
}

export function pressedInFrame(evidence: PressEvidence): boolean {
  if (!evidence.activated || !evidence.focused) return false;
  const { lastInput, lastDownAt } = evidence;
  if (lastInput === undefined || evidence.now - lastInput.at >= ACTIVATION_LIFESPAN_MS) return true;
  return (
    evidence.focusNeedsPress &&
    !lastInput.key &&
    evidence.enteredAt !== undefined &&
    evidence.enteredAt > lastDownAt &&
    evidence.placedAt < lastDownAt &&
    lastDownAt - evidence.frameHeldAt >= ACTIVATION_LIFESPAN_MS
  );
}

/**
 * How long until this page's own activation lapses, when it is the only thing in the way: a count still standing then
 * can only be a frame's. `undefined` when waiting would change nothing.
 */
export function pressRecheckDelay(evidence: PressEvidence): number | undefined {
  const { lastInput } = evidence;
  if (!evidence.activated || !evidence.focused || lastInput === undefined || pressedInFrame(evidence)) return undefined;
  return lastInput.at + ACTIVATION_LIFESPAN_MS + RECHECK_MARGIN_MS - evidence.now;
}

let counted: { id: string; since: number } | undefined;

/**
 * The name of the press behind an activation counted at `now`: a new one only once the activation the last name was
 * given for has surely lapsed. One name for the whole page, so two frames cannot each claim the same press.
 */
export function pressIdentity(now: number): string {
  if (counted === undefined || now - counted.since > ACTIVATION_LIFESPAN_MS + RECHECK_MARGIN_MS) counted = { id: randomUuid(), since: now };
  return counted.id;
}

/** The presses calls of this page have already taken, oldest first. */
const taken = new Set<string>();

/**
 * The press a call that uses one up stands on. The first such call takes the press the page counted. A later one holding
 * the same name waits for the count that name was given for to lapse, then looks again: one still counted then comes from
 * a press made since, which gets its own name. With none, the call goes out on the used press and the node asks the
 * person. The node decides; this only keeps a second press made soon after the first from being mistaken for it.
 */
export async function takePress(frame: HTMLIFrameElement | null, press: string | undefined): Promise<string | undefined> {
  let offered = press;
  while (offered !== undefined && taken.has(offered)) {
    const lapses = counted?.id === offered ? counted.since + ACTIVATION_LIFESPAN_MS + RECHECK_MARGIN_MS + 1 - performance.now() : 0;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, lapses)));
    const next = await freshFramePress(frame);
    if (next === undefined || next === offered) return offered;
    offered = next;
  }
  if (offered !== undefined) {
    taken.add(offered);
    const [oldest] = taken;
    if (taken.size > 64 && oldest !== undefined) taken.delete(oldest);
  }
  return offered;
}

let lastInput: PressEvidence["lastInput"];
let lastDownAt = Number.NEGATIVE_INFINITY;
let placedAt = Number.NEGATIVE_INFINITY;
let frameHeldAt = Number.NEGATIVE_INFINITY;
/** Focus left this page's content for a frame and has not been seen back. */
let inFrame = false;
const entered = new WeakMap<Element, number>();

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  const input = (event: Event): void => {
    const at = performance.now();
    // Read before the press moves focus: a frame that still has it was being used until now.
    if (document.activeElement instanceof HTMLIFrameElement) frameHeldAt = at;
    lastInput = { at, key: event.type === "keydown" };
    if (event.type === "pointerdown" || event.type === "keydown") lastDownAt = at;
  };
  // In the capture phase on the window, so nothing on the page can keep an input from being counted.
  for (const type of ["pointerdown", "pointerup", "touchend", "keydown"]) window.addEventListener(type, input, true);
  // An element's own focus event reaches this page only when the page focused the frame: a press inside one does not.
  window.addEventListener(
    "focusin",
    (event) => {
      if (event.target instanceof HTMLIFrameElement) placedAt = performance.now();
    },
    true,
  );
  // Focus leaving this page's content for a frame: a press inside it, or a Tab into it.
  window.addEventListener("blur", () => {
    const active = document.activeElement;
    if (!(active instanceof HTMLIFrameElement)) return;
    entered.set(active, performance.now());
    inFrame = true;
  });
  window.addEventListener("focus", () => {
    if (inFrame) frameHeldAt = performance.now();
    inFrame = false;
  });
}

function activated(): boolean {
  return (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;
}

/**
 * Call as a frame's message arrives, before anything is awaited: what the page saw is read at once, though the answer
 * may take until this page's own activation has lapsed. Resolves to the press's name, or `undefined` for no press.
 */
export function freshFramePress(frame: HTMLIFrameElement | null): Promise<string | undefined> {
  if (frame === null) return Promise.resolve(undefined);
  const evidence: PressEvidence = {
    activated: activated(),
    focused: document.activeElement === frame,
    now: performance.now(),
    lastInput,
    lastDownAt,
    enteredAt: entered.get(frame),
    placedAt,
    frameHeldAt,
    focusNeedsPress: /Chrome\//.test(navigator.userAgent),
  };
  if (pressedInFrame(evidence)) return Promise.resolve(pressIdentity(evidence.now));
  const wait = pressRecheckDelay(evidence);
  if (wait === undefined) return Promise.resolve(undefined);
  // Any further input on this page would account for a later count, so it ends the question with no.
  return new Promise((resolve) =>
    setTimeout(() => {
      const still = lastInput === evidence.lastInput && activated() && document.activeElement === frame;
      resolve(still ? pressIdentity(performance.now()) : undefined);
    }, wait),
  );
}
