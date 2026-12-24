import { imageRegionSchema, readRegionRef, type ImageRegion, type ThingRegion } from "@clarkcant/contracts";

import type { Rect } from "../canvas/geometry.ts";
import { CANVAS_CHROME, clipOf, meet, thingAt, type Edges } from "../canvas/semantic-bounds.ts";
import { isSeen } from "../visibility.ts";

/**
 * The areas on the page that are only a picture to it: a photo, a framed app, a drawing, a chart. Nothing in one has a
 * name of its own, so a place in it is spoken of by where it lies.
 */
export interface LensArea {
  /** Where the whole of it is drawn, with what is cut off, in CSS pixels of the window. */
  rect: Rect;
  /** The part of that which can be seen. */
  seen: Rect;
  /** Its own size, which a part of it is measured in. */
  of: ThingRegion["of"];
  /** Which picture it is: the address of an image, and for anything else what draws it. Two of one size are not the same. */
  source: string | Element;
  /** What an image is of, in its own words. A thing can show several. */
  name: string;
}

const AREAS = "img,svg,canvas,iframe,embed,object";
/** The marks a drawing already has are things of their own. */
const MARKED = "[data-semantic-node],[data-diagram-node]";
/** Smaller than this it is an icon. */
const LEAST_PX = 48;
const EDGE_MAX = imageRegionSchema.shape.width.maxValue ?? 8192;

const rectOf = ({ left, top, right, bottom }: Edges): Rect => ({ x: left, y: top, width: right - left, height: bottom - top });

/** Where the picture itself is drawn in its box, which it may not fill or may be larger than. */
function drawn(element: Element, box: DOMRect): { edges: Edges; width: number; height: number } | undefined {
  if (!(element instanceof HTMLImageElement)) {
    // The size it is laid out at, which stays the same however far the canvas is zoomed.
    const [width, height] = element instanceof HTMLElement ? [element.offsetWidth, element.offsetHeight] : [element.clientWidth || box.width, element.clientHeight || box.height];
    return { edges: box, width, height };
  }
  const { naturalWidth: width, naturalHeight: height } = element;
  const fit = getComputedStyle(element).objectFit;
  if (width === 0 || height === 0 || fit === "none") return undefined;
  if (fit === "fill") return { edges: box, width, height };
  const scale = Math[fit === "cover" ? "max" : "min"](box.width / width, box.height / height);
  const left = box.left + (box.width - width * scale) / 2;
  const top = box.top + (box.height - height * scale) / 2;
  return { edges: { left, top, right: left + width * scale, bottom: top + height * scale }, width, height };
}

function areaOf(element: Element, root: Element, clips: Map<Element, Edges>): LensArea | undefined {
  if (element.closest(`[${CANVAS_CHROME}]`) !== null || element.parentElement?.closest("svg") != null || element.querySelector(MARKED) !== null) return undefined;
  if (!isSeen(element, { opacity: true })) return undefined;
  const box = element.getBoundingClientRect();
  if (box.width < LEAST_PX || box.height < LEAST_PX) return undefined;
  const picture = drawn(element, box);
  if (picture === undefined) return undefined;
  const seen = meet(meet(box, picture.edges), clipOf(element, root, clips));
  if (seen.right <= seen.left || seen.bottom <= seen.top) return undefined;
  const scale = Math.min(1, EDGE_MAX / Math.max(picture.width, picture.height));
  const [source, name] = element instanceof HTMLImageElement ? [element.getAttribute("data-image-ref") ?? element.currentSrc, element.alt.trim()] : [element, ""];
  return { source, name, rect: rectOf(picture.edges), seen: rectOf(seen), of: { width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) } };
}

const size = ({ width, height }: Rect): number => width * height;
/** Larger to somebody who looks. Two of a gallery differ by parts of a pixel, now one way and now the other. */
const isLarger = (area: LensArea, than: LensArea): boolean => size(area.seen) > size(than.seen) * 1.02;

/** Each thing under `root` that shows such an area, by its ref, with the largest one it shows, or the first of several alike. */
export function areasIn(root: Element): Map<string, LensArea> {
  const clips = new Map<Element, Edges>();
  const found = new Map<string, LensArea>();
  for (const element of root.querySelectorAll(AREAS)) {
    const area = areaOf(element, root, clips);
    if (area === undefined) continue;
    const on = thingAt(element);
    // On the canvas the item is what has the number, for whatever is shown in it.
    const item = element.closest("[data-canvas-item],[data-phone-thing]");
    for (const ref of [on?.ref, item === null ? undefined : `item:${item.getAttribute("data-canvas-item") ?? item.getAttribute("data-phone-thing") ?? ""}`]) {
      const known = ref === undefined ? undefined : found.get(ref);
      if (ref !== undefined && (known === undefined || isLarger(area, known))) found.set(ref, area);
    }
  }
  return found;
}

/** Where a part of an area is drawn. */
export const drawnAt = ({ rect, of }: LensArea, { x, y, width, height }: ImageRegion): Rect => ({
  x: rect.x + (x / of.width) * rect.width,
  y: rect.y + (y / of.height) * rect.height,
  width: (width / of.width) * rect.width,
  height: (height / of.height) * rect.height,
});

const sameSize = (a: ThingRegion["of"], b: ThingRegion["of"]): boolean => a.width === b.width && a.height === b.height;
/** Whether a place in one is the same place in the other. */
export const samePicture = (a: LensArea, b: LensArea): boolean => a.source === b.source && sameSize(a.of, b.of);

/** Whether an area is still drawn where it was, with as much of it in view. */
export const sameArea = (a: LensArea | undefined, b: LensArea | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && samePicture(a, b) && (["rect", "seen"] as const).every((of) => (["x", "y", "width", "height"] as const).every((side) => Math.abs(a[of][side] - b[of][side]) < 0.5)));

/** Where the parts named by these refs are now. One whose area is not in view, or has another size, has no place. */
export function partsAt(root: Element, refs: Iterable<string>): { ref: string; rect: Rect }[] {
  const parts = [...refs].flatMap((ref) => {
    const part = readRegionRef(ref);
    return part === undefined ? [] : [{ ref, part }];
  });
  if (parts.length === 0) return [];
  const areas = areasIn(root);
  return parts.flatMap(({ ref, part }) => {
    const area = areas.get(part.ref);
    return area === undefined || !sameSize(area.of, part.of) ? [] : [{ ref, rect: drawnAt(area, part.region) }];
  });
}
