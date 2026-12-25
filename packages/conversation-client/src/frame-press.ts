/**
 * Whether the person just pressed inside a widget's frame.
 *
 * The page cannot see input inside a sandboxed frame. It can see that focus is in the frame and that the browser still
 * counts a user activation (`navigator.userActivation.isActive`), and it sees every input of its own. An activation is
 * only counted for the frame when this page's own input cannot account for it: none in the last few seconds, or the
 * person moved focus into the frame by pointer after their last press here. Focus this page moved into a frame itself,
 * and keyboard input here (a Tab into a frame is one), count for nothing at once.
 *
 * When only this page's own recent input stands in the way, the answer waits for that activation to lapse: one still
 * counted then came from a frame. That is how someone using only the keyboard, who just tabbed into a widget and pressed
 * Enter there, is still recognised.
 *
 * Nothing a frame sends is read.
 */

/** How long a browser keeps counting an activation (Chromium and Firefox: five seconds). */
export const ACTIVATION_LIFESPAN_MS = 5_000;

/** Past the lifespan before the browser is asked again, so this page's own activation has surely lapsed. */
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
}

export function pressedInFrame(evidence: PressEvidence): boolean {
  if (!evidence.activated || !evidence.focused) return false;
  const { lastInput } = evidence;
  if (lastInput === undefined || evidence.now - lastInput.at >= ACTIVATION_LIFESPAN_MS) return true;
  return (
    !lastInput.key &&
    evidence.enteredAt !== undefined &&
    evidence.enteredAt > evidence.lastDownAt &&
    evidence.placedAt < evidence.lastDownAt
  );
}

let lastInput: PressEvidence["lastInput"];
let lastDownAt = Number.NEGATIVE_INFINITY;
let placedAt = Number.NEGATIVE_INFINITY;
const entered = new WeakMap<Element, number>();

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  const input = (event: Event): void => {
    const at = performance.now();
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
    if (active instanceof HTMLIFrameElement) entered.set(active, performance.now());
  });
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

function activated(): boolean {
  return (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;
}

/**
 * Call as a frame's message arrives, before anything is awaited: what the page saw is read at once, though the answer
 * may take until this page's own activation has lapsed.
 */
export function freshFramePress(frame: HTMLIFrameElement | null): Promise<boolean> {
  if (frame === null) return Promise.resolve(false);
  const evidence: PressEvidence = {
    activated: activated(),
    focused: document.activeElement === frame,
    now: performance.now(),
    lastInput,
    lastDownAt,
    enteredAt: entered.get(frame),
    placedAt,
  };
  if (pressedInFrame(evidence)) return Promise.resolve(true);
  const wait = pressRecheckDelay(evidence);
  if (wait === undefined) return Promise.resolve(false);
  // Any further input on this page would account for a later count, so it ends the question with no.
  return new Promise((resolve) => setTimeout(() => resolve(lastInput === evidence.lastInput && activated()), wait));
}
