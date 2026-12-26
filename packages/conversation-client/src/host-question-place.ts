/**
 * Where the host's question about a widget goes.
 *
 * The widget chooses when to ask and how tall its frame is, and a person may be pressing one spot inside it. So a
 * question takes no room beside the frame, which would move it, and is put in the window's top layer on a part the
 * frame has not covered a moment ago. A frame's document tells the host nothing about where it is pressed, so the whole
 * of the frame counts as that spot.
 */

export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Place {
  left: number;
  top: number;
  /** Which edge stays put when the question grows a line. */
  from: "top" | "bottom";
  /** There was no room clear of the frame: it must not be pressed while the question is over it. */
  covers: boolean;
}

/** Kept free at the window's edges, and between the question and what it stays clear of. */
const EDGE = 12;
const APART = 8;

export const overlaps = (a: Area, b: Area): boolean => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const between = (value: number, least: number, most: number): number => Math.max(least, Math.min(value, most));

/** The places worth trying, nearest the widget first. */
function places(size: Size, view: Size, around: readonly Area[]): { left: number; top: number; from: Place["from"] }[] {
  const { width, height } = size;
  const centred = Math.max(EDGE, (view.width - width) / 2);
  const lowest = Math.max(EDGE, view.height - EDGE - height);
  const furthest = Math.max(EDGE, view.width - EDGE - width);
  const inWindow: { left: number; top: number; from: Place["from"] }[] = [
    { left: centred, top: lowest, from: "bottom" },
    { left: centred, top: EDGE, from: "top" },
    { left: furthest, top: lowest, from: "bottom" },
    { left: EDGE, top: lowest, from: "bottom" },
  ];
  if (around.length === 0) return inWindow;
  const left = Math.min(...around.map((area) => area.left));
  const right = Math.max(...around.map((area) => area.right));
  const top = Math.min(...around.map((area) => area.top));
  const bottom = Math.max(...around.map((area) => area.bottom));
  const under = between((left + right - width) / 2, EDGE, furthest);
  const level = between(bottom - height, EDGE, lowest);
  return [
    { left: under, top: bottom + APART, from: "top" },
    { left: under, top: top - APART - height, from: "bottom" },
    { left: right + APART, top: level, from: "bottom" },
    { left: left - APART - width, top: level, from: "bottom" },
    ...inWindow,
  ];
}

/**
 * `been` is everywhere the frame has been lately, oldest first: the oldest is where the person was pressing before the
 * widget changed anything, so it is the last to be given up when no place is clear of all of it. `rather` is what is
 * better left uncovered when there is room.
 */
export function placeQuestion(size: Size, view: Size, been: readonly Area[], rather: readonly Area[] = []): Place {
  const covers = (at: { left: number; top: number }): boolean => {
    const area = { left: at.left, top: at.top, right: at.left + size.width, bottom: at.top + size.height };
    return been.some((frame) => overlaps(area, frame));
  };
  const clear = (at: { left: number; top: number }, of: readonly Area[]): boolean => {
    const area = { left: at.left, top: at.top, right: at.left + size.width, bottom: at.top + size.height };
    const inView = area.left >= EDGE - 1 && area.top >= EDGE - 1 && area.right <= view.width - EDGE + 1 && area.bottom <= view.height - EDGE + 1;
    return inView && !of.some((other) => overlaps(area, other));
  };
  for (let oldest = been.length; oldest > 0 || been.length === 0; oldest -= 1) {
    const frames = been.slice(0, oldest);
    const candidates = places(size, view, frames);
    for (const keep of [[...frames, ...rather], frames]) {
      const found = candidates.find((at) => clear(at, keep));
      if (found !== undefined) return { ...found, covers: covers(found) };
    }
    if (been.length === 0) break;
  }
  const fallback = { left: Math.max(EDGE, (view.width - size.width) / 2), top: Math.max(EDGE, view.height - EDGE - size.height) };
  return { ...fallback, from: "bottom", covers: covers(fallback) };
}

/** The part of an element a person can see and press: what is left after the window and everything that clips it. */
export function visibleArea(element: Element): Area | undefined {
  const box = element.getBoundingClientRect();
  const area = { left: Math.max(box.left, 0), top: Math.max(box.top, 0), right: Math.min(box.right, window.innerWidth), bottom: Math.min(box.bottom, window.innerHeight) };
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    const style = getComputedStyle(around);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const clip = around.getBoundingClientRect();
    area.left = Math.max(area.left, clip.left);
    area.top = Math.max(area.top, clip.top);
    area.right = Math.min(area.right, clip.right);
    area.bottom = Math.min(area.bottom, clip.bottom);
  }
  return area.right > area.left && area.bottom > area.top ? area : undefined;
}

/** How long a place the frame has left still counts as one the person may be pressing. */
export const REMEMBERED_MS = 10_000;
/** How often where a mounted frame stands is looked at: often enough to have it from before a widget scrolled itself. */
const LOOK_MS = 200;
const REMEMBERED_PLACES = 48;

interface Seen {
  area: Area;
  seen: number;
}

const lately = new WeakMap<Element, Seen[]>();
/** Every place any frame has stood lately, kept after that frame is gone: the host may move a button into one. */
let anywhere: Seen[] = [];
const same = (a: Area, b: Area): boolean =>
  Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1 && Math.abs(a.right - b.right) < 1 && Math.abs(a.bottom - b.bottom) < 1;

/** The places still remembered, with `area` among them as seen now. */
function remember(places: readonly Seen[], area: Area | undefined, now: number): Seen[] {
  const kept = places.filter((entry) => now - entry.seen <= REMEMBERED_MS);
  if (area === undefined) return kept;
  const known = kept.find((entry) => same(entry.area, area));
  if (known !== undefined) known.seen = now;
  else kept.push({ area, seen: now });
  // A frame resized without end loses the places in between, never the first one.
  if (kept.length > REMEMBERED_PLACES) kept.splice(1, 1);
  return kept;
}

/** Remember where this frame stands now. Called before the host changes its height, and on a timer. */
export function noteFootprint(frame: Element): void {
  const now = Date.now();
  const area = visibleArea(frame);
  lately.set(frame, remember(lately.get(frame) ?? [], area, now));
  anywhere = remember(anywhere, area, now);
}

/** Keep looking at a mounted frame. Returns what stops it. */
export function keepFootprint(frame: Element): () => void {
  noteFootprint(frame);
  const timer = setInterval(() => noteFootprint(frame), LOOK_MS);
  return () => clearInterval(timer);
}

/** Everywhere the frame has been lately, oldest first. */
export function footprint(frame: Element): Area[] {
  noteFootprint(frame);
  return (lately.get(frame) ?? []).map((entry) => entry.area);
}

/** Everywhere any frame has been lately, including frames that are no longer in the page. */
export function recentGround(): Area[] {
  anywhere = remember(anywhere, undefined, Date.now());
  return anywhere.map((entry) => entry.area);
}
