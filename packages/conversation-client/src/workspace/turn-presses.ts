import { thingAt } from "../canvas/semantic-bounds.ts";

/**
 * What a person presses while they speak.
 *
 * A press is a finger or a button going down and coming up in one place, or the key that does the same. Where the
 * pointer is, passes over or comes to rest says nothing: a hand moves while its owner talks about something else. A drag
 * is a drag, also one that comes back to where it began. Only what was pressed is noted, by the id it is stored under; no
 * path, no time spent and no keys.
 *
 * A finger does more than a button does: it scrolls, it stops what still glides, it is held down for a menu or a selection, and two of them zoom.
 * None of those points at anything.
 */

/** Further than this from where it went down is a drag. */
const SLOP_PX = 8;
/** A finger or a pen that stays down this long is asking for something else: phones open their menu at about this. */
const HELD_MS = 500;
/** What scrolled this lately is still gliding. A finger put on it then only stops it, and the browser makes no click of it. */
const GLIDE_MS = 100;

export interface Press {
  ref: string;
  label: string;
  /** When it went down, on the page's clock (`performance.now()`). */
  at: number;
}

/** Hears presses on things until the returned call. Nothing about the press itself is changed or stopped. */
export function watchPresses(heard: (press: Press) => void, target: Document = document): () => void {
  const down = new Map<number, { x: number; y: number; at: number; thing: ReturnType<typeof thingAt> }>();
  const note = (thing: ReturnType<typeof thingAt>, at: number): void => {
    if (thing !== undefined) heard({ ref: thing.ref, label: thing.label, at });
  };
  const thingOf = (event: Event): ReturnType<typeof thingAt> => (event.target instanceof Element ? thingAt(event.target) : undefined);
  const scrolled = new WeakMap<EventTarget, number>();
  const onScroll = ({ target: scroller, timeStamp }: Event): void => void (scroller !== null && scrolled.set(scroller, timeStamp));
  const gliding = (event: PointerEvent): boolean => {
    for (let at = event.target as Node | null; at != null; at = at.parentNode) if (event.timeStamp - (scrolled.get(at) ?? -Infinity) < GLIDE_MS) return true;
    return false;
  };
  const lift = ({ pointerId }: PointerEvent): void => void down.delete(pointerId);
  const onDown = (event: PointerEvent): void => {
    if (!event.isTrusted) return;
    // A second finger, while the first is still there, makes it a pinch.
    if (event.pointerType === "touch" && !event.isPrimary) down.clear();
    else if (event.button === 0 && (event.pointerType === "mouse" || !gliding(event))) down.set(event.pointerId, { x: event.clientX, y: event.clientY, at: event.timeStamp, thing: thingOf(event) });
  };
  const onMove = (event: PointerEvent): void => {
    const from = down.get(event.pointerId);
    if (from !== undefined && Math.hypot(event.clientX - from.x, event.clientY - from.y) > SLOP_PX) down.delete(event.pointerId);
  };
  const onUp = (event: PointerEvent): void => {
    onMove(event);
    const from = down.get(event.pointerId);
    lift(event);
    if (from !== undefined && (event.pointerType === "mouse" || event.timeStamp - from.at < HELD_MS)) note(from.thing, from.at);
  };
  const onKey = (event: KeyboardEvent): void => {
    if (!event.isTrusted || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || (event.key !== "Enter" && event.key !== " ")) return;
    // The key is for the thing itself only while the keyboard is on it, and not on something to write in or press inside it.
    if (event.target instanceof Element && event.target.matches("[data-canvas-item],[data-canvas-row]")) note(thingAt(event.target), event.timeStamp);
  };
  /** A button or a tick box within a thing, pressed by the keyboard or by a screen reader. */
  const onClick = (event: MouseEvent): void => {
    if (event.isTrusted && event.detail === 0) note(thingOf(event), event.timeStamp);
  };
  const listeners = [["pointerdown", onDown], ["pointermove", onMove], ["pointerup", onUp], ["pointercancel", lift], ["scroll", onScroll], ["keydown", onKey], ["click", onClick]] as const;
  for (const [name, listener] of listeners) target.addEventListener(name, listener as EventListener, true);
  return () => {
    for (const [name, listener] of listeners) target.removeEventListener(name, listener as EventListener, true);
  };
}
