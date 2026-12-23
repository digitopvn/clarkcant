/**
 * How the rectangle on the picker changes, by pointer and by key. Whole numbers in, whole numbers out, and always inside
 * the surface: a rectangle that hangs over the edge of the display would be refused after the person agreed to it.
 *
 * @typedef {{ x: number, y: number, width: number, height: number }} Rect
 * @typedef {{ width: number, height: number }} Size
 */

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** The rectangle the picker opens with, so that Enter works before anything was drawn. @param {Size} surface @returns {Rect} */
export function startingRect(surface) {
  const width = Math.max(1, Math.round(surface.width / 3));
  const height = Math.max(1, Math.round(surface.height / 3));
  return { x: Math.floor((surface.width - width) / 2), y: Math.floor((surface.height - height) / 2), width, height };
}

/**
 * The rectangle between where a drag started and where it is, or nothing while it is only a click.
 *
 * @param {{ x: number, y: number }} from
 * @param {{ x: number, y: number }} to
 * @param {Size} surface
 * @returns {Rect | undefined}
 */
export function draggedRect(from, to, surface) {
  const left = clamp(Math.floor(Math.min(from.x, to.x)), 0, surface.width);
  const top = clamp(Math.floor(Math.min(from.y, to.y)), 0, surface.height);
  const right = clamp(Math.ceil(Math.max(from.x, to.x)), 0, surface.width);
  const bottom = clamp(Math.ceil(Math.max(from.y, to.y)), 0, surface.height);
  return right - left < 3 || bottom - top < 3 ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
}

const DIRECTIONS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/**
 * What an arrow key does: moves the rectangle by ten, or resizes it with Shift. With Alt it goes by one.
 *
 * @param {Rect} rect
 * @param {{ key: string, shiftKey: boolean, altKey: boolean }} pressed
 * @param {Size} surface
 * @returns {Rect | undefined} nothing for a key that is not an arrow
 */
export function keyedRect(rect, pressed, surface) {
  const direction = DIRECTIONS[pressed.key];
  if (direction === undefined) return undefined;
  const step = pressed.altKey ? 1 : 10;
  const [x, y] = [direction[0] * step, direction[1] * step];
  return pressed.shiftKey
    ? { ...rect, width: clamp(rect.width + x, 1, surface.width - rect.x), height: clamp(rect.height + y, 1, surface.height - rect.y) }
    : { ...rect, x: clamp(rect.x + x, 0, surface.width - rect.width), y: clamp(rect.y + y, 0, surface.height - rect.height) };
}
