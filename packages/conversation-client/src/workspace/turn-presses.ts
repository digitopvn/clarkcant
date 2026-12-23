import { thingAt } from "../canvas/semantic-bounds.ts";

/**
 * What a person presses while they speak.
 *
 * A press is a finger or a button going down and coming up in one place, or the key that does the same. Where the
 * pointer is, passes over or comes to rest says nothing: a hand moves while its owner talks about something else. A drag
 * is a drag. Only what was pressed is noted, by the id it is stored under; no path, no time spent and no keys.
 */

/** Further than this between down and up is a drag. */
const SLOP_PX = 8;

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
  const onDown = (event: PointerEvent): void => {
    if (event.isTrusted && event.button === 0) down.set(event.pointerId, { x: event.clientX, y: event.clientY, at: event.timeStamp, thing: thingOf(event) });
  };
  const onUp = (event: PointerEvent): void => {
    const from = down.get(event.pointerId);
    down.delete(event.pointerId);
    if (from !== undefined && Math.hypot(event.clientX - from.x, event.clientY - from.y) <= SLOP_PX) note(from.thing, from.at);
  };
  const onCancel = (event: PointerEvent): void => void down.delete(event.pointerId);
  const onKey = (event: KeyboardEvent): void => {
    if (!event.isTrusted || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || (event.key !== "Enter" && event.key !== " ")) return;
    // The key is for the thing itself only while the keyboard is on it, and not on something to write in or press inside it.
    if (event.target instanceof Element && event.target.matches("[data-canvas-item],[data-canvas-row]")) note(thingAt(event.target), event.timeStamp);
  };
  /** A button or a tick box within a thing, pressed by the keyboard or by a screen reader. */
  const onClick = (event: MouseEvent): void => {
    if (event.isTrusted && event.detail === 0) note(thingOf(event), event.timeStamp);
  };
  const listeners = [["pointerdown", onDown], ["pointerup", onUp], ["pointercancel", onCancel], ["keydown", onKey], ["click", onClick]] as const;
  for (const [name, listener] of listeners) target.addEventListener(name, listener as EventListener, true);
  return () => {
    for (const [name, listener] of listeners) target.removeEventListener(name, listener as EventListener, true);
  };
}
