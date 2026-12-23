/**
 * A picture of what is on the canvas, without what the canvas draws over it.
 *
 * Outlines, handles, numbers, the toolbar and the lasso help a person work on things; they are not part of the things.
 * Whatever takes a picture (an export, a screenshot shared with someone, a region sent to a model) takes it inside
 * `withoutChrome`. Nothing moves meanwhile: what is hidden keeps its place, so bounds read before the picture are still
 * right for it. Printing the page leaves the same things out.
 */
export const CAPTURING = "data-canvas-capturing";

/** Two frames: the first may already be under way with the old styles. */
const drawn = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** How many pictures of a canvas are being taken, so the first to finish does not bring the handles into the second. */
const taking = new WeakMap<Element, number>();

/** Runs `take` while nothing but the things themselves is drawn on `canvas`, and brings the rest back whatever happens. */
export async function withoutChrome<T>(canvas: Element, take: () => T | Promise<T>): Promise<T> {
  taking.set(canvas, (taking.get(canvas) ?? 0) + 1);
  canvas.setAttribute(CAPTURING, "true");
  try {
    await drawn();
    return await take();
  } finally {
    const left = (taking.get(canvas) ?? 1) - 1;
    taking.set(canvas, left);
    if (left === 0) canvas.removeAttribute(CAPTURING);
  }
}
