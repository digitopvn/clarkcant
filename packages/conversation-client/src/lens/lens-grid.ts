import { readRegionRef, regionRef, type ImageRegion } from "@clarkcant/contracts";

import type { MessageKey } from "../i18n/messages.ts";
import { drawnAt, sameSize, type LensArea } from "./lens-areas.ts";
import { sameThing, type LensThing } from "./lens-numbering.ts";

/**
 * Nine numbered squares over an area that has no parts of its own.
 *
 * They are numbers like any other: put up once as a set, each only ever the part it was given to, and taken away with
 * the thing they are on. What is chosen is a rectangle in the picture's own pixels, so it stays the same place when the
 * page moves, and is refused when the thing has changed.
 */

/** Three by three, read like a page. Each square has a place that can be said without seeing it. */
const SIDE = 3;
const PLACES = [
  "lens.place.topLeft", "lens.place.top", "lens.place.topRight",
  "lens.place.left", "lens.place.middle", "lens.place.right",
  "lens.place.bottomLeft", "lens.place.bottom", "lens.place.bottomRight",
] as const satisfies readonly MessageKey[];

export interface LensGrid {
  /** What it is over, as it was when the grid was asked for, and its area then. */
  on: LensThing & { area: LensArea };
  /** The part that is divided. */
  region: ImageRegion;
  /** The square of the grid before this one that this one divides. The first grid has none. */
  within: number | undefined;
}

/** The part of an area that is in view, in its own pixels. */
export function regionInView({ rect, seen, of }: LensArea): ImageRegion {
  const along = (from: number, length: number, start: number, extent: number, pixels: number): [number, number] => {
    const first = Math.min(pixels - 1, Math.max(0, Math.round(((from - start) / extent) * pixels)));
    return [first, Math.min(pixels - first, Math.max(1, Math.round((length / extent) * pixels)))];
  };
  const [x, width] = along(seen.x, seen.width, rect.x, rect.width, of.width);
  const [y, height] = along(seen.y, seen.height, rect.y, rect.height, of.height);
  return { x, y, width, height };
}

/** Whether a number fits in each square of a grid over this part, as it is drawn now. */
export function fits(area: LensArea, region: ImageRegion, leastPx: number): boolean {
  const { width, height } = drawnAt(area, region);
  return Math.min(width, height) / SIDE >= leastPx && Math.min(region.width, region.height) >= SIDE;
}

/** The squares in the order of their numbers, by the pixels between their edges, so together they are the whole part. */
export function squaresOf({ on, region }: LensGrid, nameOf: (place: MessageKey) => string): LensThing[] {
  const edge = (from: number, length: number, at: number): number => from + Math.round((length * at) / SIDE);
  return PLACES.map((place, index) => {
    const [column, row] = [index % SIDE, Math.floor(index / SIDE)];
    const [x, y] = [edge(region.x, region.width, column), edge(region.y, region.height, row)];
    const square = { x, y, width: edge(region.x, region.width, column + 1) - x, height: edge(region.y, region.height, row + 1) - y };
    return { ref: regionRef(on.ref, { region: square, of: on.area.of }), kind: "region", label: nameOf(place), itemId: on.itemId, revision: on.revision, changedAt: on.changedAt, rect: drawnAt(on.area, square) };
  });
}

/** Where a square is while the thing it is on is still what it was and that part of it is in view. */
export function squareNow({ on }: LensGrid, square: LensThing, now: LensThing | undefined): LensThing["rect"] | undefined {
  const part = readRegionRef(square.ref);
  if (part === undefined || now?.area === undefined || !sameThing(on, now) || !sameSize(on.area.of, now.area.of)) return undefined;
  const rect = drawnAt(now.area, part.region);
  const { seen } = now.area;
  const [x, y] = [rect.x + rect.width / 2, rect.y + rect.height / 2];
  return x >= seen.x && x <= seen.x + seen.width && y >= seen.y && y <= seen.y + seen.height ? rect : undefined;
}
