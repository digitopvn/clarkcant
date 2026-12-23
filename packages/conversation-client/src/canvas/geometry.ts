import type { ScenePoint, SceneSize } from "@clarkcant/contracts";

/**
 * Where things are, on the canvas and on the screen.
 *
 * Two spaces. `scene` is the canvas's own: what is stored, the same on every screen. `viewport` is this screen's, in CSS
 * pixels from the top left of the canvas's area. A camera is the scene point in the middle of that area and a zoom, so
 * the same camera shows the same middle on a phone and on a wide window.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export const ZOOM = { min: 0.08, max: 3, step: 1.25 } as const;

export const clampZoom = (zoom: number): number => Math.min(ZOOM.max, Math.max(ZOOM.min, zoom));

export const rectOf = (item: { position: ScenePoint; size: SceneSize }): Rect => ({
  x: item.position.x,
  y: item.position.y,
  width: item.size.width,
  height: item.size.height,
});

/** The scene rectangle holding all of these, or `undefined` when there are none. */
export function boundsOf(rects: readonly Rect[]): Rect | undefined {
  if (rects.length === 0) return undefined;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  return {
    x: left,
    y: top,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - left,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - top,
  };
}

export const intersects = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export const overlapArea = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

export const inflate = (rect: Rect, by: number): Rect => ({
  x: rect.x - by,
  y: rect.y - by,
  width: rect.width + 2 * by,
  height: rect.height + 2 * by,
});

/** The rectangle between two corners given in any order. */
export const rectBetween = (a: ScenePoint, b: ScenePoint): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});

export const toViewport = (rect: Rect, camera: Camera, area: SceneSize): Rect => ({
  x: (rect.x - camera.x) * camera.zoom + area.width / 2,
  y: (rect.y - camera.y) * camera.zoom + area.height / 2,
  width: rect.width * camera.zoom,
  height: rect.height * camera.zoom,
});

export const toScene = (point: ScenePoint, camera: Camera, area: SceneSize): ScenePoint => ({
  x: (point.x - area.width / 2) / camera.zoom + camera.x,
  y: (point.y - area.height / 2) / camera.zoom + camera.y,
});

/** The part of the scene a camera shows. */
export const sceneShown = (camera: Camera, area: SceneSize): Rect => ({
  ...toScene({ x: 0, y: 0 }, camera, area),
  width: area.width / camera.zoom,
  height: area.height / camera.zoom,
});

/** Zoom so that the scene point under `at` stays under it, which is what a pinch or a wheel turn is aimed at. */
export function zoomAbout(camera: Camera, zoom: number, at: ScenePoint, area: SceneSize): Camera {
  const next = clampZoom(zoom);
  const held = toScene(at, camera, area);
  return { zoom: next, x: held.x - (at.x - area.width / 2) / next, y: held.y - (at.y - area.height / 2) / next };
}

export const panBy = (camera: Camera, dx: number, dy: number): Camera => ({
  ...camera,
  x: camera.x - dx / camera.zoom,
  y: camera.y - dy / camera.zoom,
});

/** How much of the area's top and bottom is under controls, where a thing can be seen but not taken hold of. */
export interface Covered {
  top: number;
  bottom: number;
}
const UNCOVERED: Covered = { top: 0, bottom: 0 };

/** The camera that shows all of `rect` with room around it, clear of the controls, never enlarging past `largest`. */
export function fitCamera(rect: Rect, area: SceneSize, options: { margin?: number; largest?: number; covered?: Covered } = {}): Camera {
  const { margin = 48, largest = 1, covered = UNCOVERED } = options;
  const room = { width: Math.max(1, area.width - 2 * margin), height: Math.max(1, area.height - covered.top - covered.bottom - 2 * margin) };
  const zoom = clampZoom(Math.min(largest, room.width / Math.max(1, rect.width), room.height / Math.max(1, rect.height)));
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 - (covered.top - covered.bottom) / 2 / zoom, zoom };
}

/**
 * The smallest move of the camera that brings `rect` into the area, or the same camera when it is there already: going
 * to a neighbour should not throw away the place a person had chosen.
 */
export function revealCamera(rect: Rect, camera: Camera, area: SceneSize, margin = 24, covered: Covered = UNCOVERED): Camera {
  const shown = toViewport(rect, camera, area);
  const shift = (start: number, size: number, from: number, to: number): number => {
    if (size > to - from || start < from) return from - start;
    return start + size > to ? to - start - size : 0;
  };
  const dx = shift(shown.x, shown.width, margin, area.width - margin);
  const dy = shift(shown.y, shown.height, covered.top + margin, area.height - covered.bottom - margin);
  return dx === 0 && dy === 0 ? camera : panBy(camera, dx, dy);
}

/**
 * Items in the order a person reads them: rows from the top, each from the left.
 *
 * Two items are in one row when their middles are within half of the shorter one, so a few pixels of unevenness from
 * placing things by hand does not send reading back and forth.
 */
export function readingOrder<T extends { itemId: string; position: ScenePoint; size: SceneSize }>(items: readonly T[]): T[] {
  const middle = (item: T): number => item.position.y + item.size.height / 2;
  const byTop = [...items].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x || a.itemId.localeCompare(b.itemId));
  const rows: { items: T[]; middle: number; height: number }[] = [];
  for (const item of byTop) {
    const row = rows.find((entry) => Math.abs(entry.middle - middle(item)) <= Math.min(entry.height, item.size.height) / 2);
    if (row === undefined) rows.push({ items: [item], middle: middle(item), height: item.size.height });
    else row.items.push(item);
  }
  return rows
    .sort((a, b) => a.middle - b.middle)
    .flatMap((row) => row.items.sort((a, b) => a.position.x - b.position.x || a.itemId.localeCompare(b.itemId)));
}

export type Direction = "left" | "right" | "up" | "down";

/** The nearest thing in a direction, preferring one straight ahead over a closer one off to the side. */
export function nearestInDirection<T extends { rect: Rect }>(from: Rect, direction: Direction, others: readonly T[]): T | undefined {
  const middle = (rect: Rect): ScenePoint => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
  const start = middle(from);
  let best: { entry: T; cost: number } | undefined;
  for (const entry of others) {
    const at = middle(entry.rect);
    const along = direction === "left" ? start.x - at.x : direction === "right" ? at.x - start.x : direction === "up" ? start.y - at.y : at.y - start.y;
    const across = direction === "left" || direction === "right" ? Math.abs(at.y - start.y) : Math.abs(at.x - start.x);
    // Within 45° of straight ahead, or it is not "to the right of" anything a person would say.
    if (along <= 0 || across > along * 2.5) continue;
    const cost = along + across * 2;
    if (best === undefined || cost < best.cost) best = { entry, cost };
  }
  return best?.entry;
}
