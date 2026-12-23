/**
 * Where a rectangle is, in the pixels of one display's picture.
 *
 * Pure on purpose: no Electron, no operating system, no clock. Everything that goes wrong with screen capture on a real
 * desk goes wrong here — a monitor to the left has negative coordinates, a laptop at 150% sits beside a monitor at 100%,
 * a display is turned on its side, a window straddles two of them — and all of it can be checked with a table.
 *
 * Three coordinate systems are kept apart:
 *
 * - **dip**: display-independent pixels, what Electron's `display.bounds` and window bounds are in.
 * - **px**: the pixels of the screen. Each display's `pixelBounds` places its picture among them.
 * - **css-px**: CSS pixels of a page inside a window, scaled by the page's own zoom and moved by its scroll.
 *
 * The window list comes from the operating system in one of the first two: X11 and Windows answer in `px`, macOS in
 * points, which are `dip`. That is the inventory's `plane`.
 *
 * A picture never holds more than was asked for. Where an edge falls inside a screen pixel, the edge moves inwards, so
 * a fractional scale can cost a fraction of a pixel but never adds a row that belongs to something else.
 *
 * @typedef {{ x: number, y: number, width: number, height: number }} Rect
 * @typedef {{ id: string, bounds: Rect, pixelBounds: Rect, scaleFactor: number, rotation: number }} DisplayPlace
 *   `bounds` in dip and `pixelBounds` in px, both as the display is turned now.
 * @typedef {{
 *   id: string, app: string, title: string, bounds: Rect, frame: Rect,
 *   minimized: boolean, own: boolean, sensitive: boolean,
 * }} WindowPlace `bounds` is the part an app draws, `frame` everything it covers, title bar included.
 * @typedef {{ plane: "dip" | "px", displays: readonly DisplayPlace[], windows: readonly WindowPlace[] }} Inventory
 *   Windows are listed front to back.
 * @typedef {{
 *   space: { kind: "display", displayId: string } | { kind: "window", windowId: string } |
 *     { kind: "css", windowId: string, viewport: Rect, zoom: number, basis: "viewport" | "document", scroll: { x: number, y: number } },
 *   unit: "dip" | "px" | "css-px", scale: number, rect: Rect,
 * }} RegionRequest
 * @typedef {{ ok: true, display: DisplayPlace, window: WindowPlace | undefined, imageRect: Rect, planeRect: Rect }} Region
 *   `imageRect` is whole pixels from the top left of the display's picture; `planeRect` is where that is on the desktop.
 * @typedef {{ ok: false, refused: string }} Refusal
 */

/** Floating point leaves `100 * 1.1` a hair above 110; without this an edge would move a whole pixel for it. */
const EPSILON = 1e-6;

/** A scale that differs by less than this is the same scale, reported with fewer digits. */
const SCALE_TOLERANCE = 1e-3;

const refuse = (refused) => /** @type {Refusal} */ ({ ok: false, refused });

/** @param {Rect} outer @param {Rect} inner */
export function contains(outer, inner) {
  return (
    inner.x >= outer.x - EPSILON &&
    inner.y >= outer.y - EPSILON &&
    inner.x + inner.width <= outer.x + outer.width + EPSILON &&
    inner.y + inner.height <= outer.y + outer.height + EPSILON
  );
}

/** Whether two rectangles share any area. Touching edges do not. @param {Rect} a @param {Rect} b */
export function overlaps(a, b) {
  return (
    a.x < b.x + b.width - EPSILON &&
    b.x < a.x + a.width - EPSILON &&
    a.y < b.y + b.height - EPSILON &&
    b.y < a.y + a.height - EPSILON
  );
}

/** The whole pixels that lie entirely inside a rectangle. @param {Rect} rect @returns {Rect} */
export function insidePixels(rect) {
  const x = Math.ceil(rect.x - EPSILON);
  const y = Math.ceil(rect.y - EPSILON);
  return {
    // `+ 0` turns a rounded-up `-0` into `0`, which is the same place written the way everything else writes it.
    x: x + 0,
    y: y + 0,
    width: Math.floor(rect.x + rect.width + EPSILON) - x,
    height: Math.floor(rect.y + rect.height + EPSILON) - y,
  };
}

/** @param {Rect} rect @param {number} factor @returns {Rect} */
function scaled(rect, factor) {
  return { x: rect.x * factor, y: rect.y * factor, width: rect.width * factor, height: rect.height * factor };
}

/** @param {Rect} rect @param {number} x @param {number} y @returns {Rect} */
function moved(rect, x, y) {
  return { ...rect, x: rect.x + x, y: rect.y + y };
}

/** A rectangle cut off at the right and bottom edge of a picture. @param {Rect} rect @param {{ width: number, height: number }} picture */
function endingWithin(rect, picture) {
  return {
    ...rect,
    width: Math.min(rect.width, picture.width - rect.x),
    height: Math.min(rect.height, picture.height - rect.y),
  };
}

/** Where a display is on the desktop the window list speaks about. @param {DisplayPlace} display @param {"dip" | "px"} plane */
export function displayOnPlane(display, plane) {
  return plane === "px" ? display.pixelBounds : display.bounds;
}

/**
 * Pair the displays Electron describes with the monitors the operating system measures in pixels.
 *
 * Electron rounds a display's size to whole dips, so at a fractional scale `size × scale` can miss the real picture by a
 * pixel, and a picture asked for at the wrong size comes back resampled. The system's own measurement is used instead,
 * found by the display's pixel origin. A display with no monitor there, or one whose size disagrees by more than the
 * rounding can explain, is left out: its picture could not be cropped exactly.
 *
 * @param {readonly { id: number | string, bounds: Rect, scaleFactor: number, rotation?: number, nativeOrigin?: { x: number, y: number } }[]} displays
 * @param {readonly Rect[] | undefined} monitors in px, or `undefined` where the scale is whole and the size is exact
 * @returns {DisplayPlace[]}
 */
export function placeDisplays(displays, monitors) {
  const places = displays.flatMap((display) => {
    const { bounds, scaleFactor } = display;
    if (!(scaleFactor > 0) || !(bounds.width > 0) || !(bounds.height > 0)) return [];
    const place = { id: String(display.id), bounds: { ...bounds }, scaleFactor, rotation: display.rotation ?? 0 };
    if (monitors === undefined) {
      if (!Number.isInteger(scaleFactor)) return [];
      return [{ ...place, pixelBounds: scaled(bounds, scaleFactor) }];
    }
    const origin = display.nativeOrigin ?? { x: bounds.x * scaleFactor, y: bounds.y * scaleFactor };
    const monitor = monitors.find((entry) => Math.abs(entry.x - origin.x) < 1 && Math.abs(entry.y - origin.y) < 1);
    // A dip is `scaleFactor` pixels, so rounding a size to whole dips can hide at most that many.
    const slack = Math.max(1, scaleFactor);
    if (
      monitor === undefined ||
      Math.abs(monitor.width - bounds.width * scaleFactor) > slack ||
      Math.abs(monitor.height - bounds.height * scaleFactor) > slack
    ) {
      return [];
    }
    return [{ ...place, pixelBounds: { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height } }];
  });
  if (monitors === undefined) return places;
  // Two displays in different places cannot be one monitor: an origin was wrong, and the windows checked for the one
  // would be the windows of the other. Mirrored displays are in the same place.
  return places.filter((place) => places.every((other) => spell(other.pixelBounds) !== spell(place.pixelBounds) || spell(other.bounds) === spell(place.bounds)));
}

/**
 * Give each display its pixel origin, asked from the system.
 *
 * Electron fills in `nativeOrigin` on every system but means it only on X11: on Windows it is zero for every display.
 * There `screen.dipToScreenPoint` knows, and nothing else does once two monitors have different scales.
 *
 * @template {{ bounds: Rect }} T
 * @param {readonly T[]} displays
 * @param {(point: { x: number, y: number }) => { x: number, y: number }} toPixels
 */
export function withPixelOrigins(displays, toPixels) {
  return displays.map((display) => ({ ...display, nativeOrigin: toPixels({ x: display.bounds.x, y: display.bounds.y }) }));
}

/**
 * Find a requested rectangle in one display's picture.
 *
 * It has to lie on exactly one display. Two displays can have different scales, and then there is no single picture the
 * rectangle is an exact part of.
 *
 * @param {RegionRequest} request
 * @param {Inventory} inventory
 * @returns {Region | Refusal}
 */
export function resolveRegion(request, inventory) {
  const { space, unit } = request;
  if (space.kind === "display") {
    const display = inventory.displays.find((entry) => entry.id === space.displayId);
    if (display === undefined) return refuse("TARGET_CLOSED");
    const perUnit = unit === "dip" ? display.scaleFactor : 1;
    if (!sameScale(request.scale, perUnit)) return refuse("GEOMETRY_CHANGED");
    const { width, height } = display.bounds;
    const image = scaled(request.rect, perUnit);
    // 1280 pixels at 150% are 853.33 dips, which the system may report as 854: a display chosen whole would then reach
    // past its own last pixel. Up to the size it was reported with, the rectangle ends where the pixels do.
    const whole = unit === "dip" && contains({ x: 0, y: 0, width, height }, request.rect);
    return onDisplay(display, undefined, whole ? endingWithin(image, display.pixelBounds) : image, inventory.plane);
  }

  const window = inventory.windows.find((entry) => entry.id === space.windowId);
  if (window === undefined || window.minimized) return refuse("TARGET_CLOSED");

  let local = request.rect;
  let localUnit = unit;
  let zoom = 1;
  if (space.kind === "css") {
    const { viewport, basis, scroll } = space;
    zoom = space.zoom;
    const fromViewport = basis === "document" ? moved(local, -scroll.x, -scroll.y) : local;
    const inWindow = moved(scaled(fromViewport, zoom), viewport.x, viewport.y);
    // Scrolled out of view, or outside the page: those pixels belong to something else.
    if (!contains(viewport, inWindow)) return refuse("OUT_OF_BOUNDS");
    local = inWindow;
    localUnit = "dip";
  }

  /** @type {Region[]} */
  const found = [];
  let insideWindow = false;
  let scaleMatched = false;
  for (const display of inventory.displays) {
    const { scaleFactor } = display;
    const planePerDip = inventory.plane === "px" ? scaleFactor : 1;
    const planePerUnit = localUnit === "dip" ? planePerDip : planePerDip / scaleFactor;
    const onPlane = scaled(local, planePerUnit);
    if (!contains({ x: 0, y: 0, width: window.bounds.width, height: window.bounds.height }, onPlane)) continue;
    insideWindow = true;
    const absolute = moved(onPlane, window.bounds.x, window.bounds.y);
    const place = displayOnPlane(display, inventory.plane);
    if (!contains(place, absolute)) continue;
    if (!sameScale(request.scale, localUnit === "dip" ? scaleFactor * zoom : 1)) continue;
    scaleMatched = true;
    const image = scaled(moved(absolute, -place.x, -place.y), scaleFactor / planePerDip);
    const region = onDisplay(display, window, image, inventory.plane);
    if (!region.ok) return region;
    found.push(region);
  }
  const [only] = found;
  if (only !== undefined && found.length === 1) return only;
  if (!insideWindow) return refuse("OUT_OF_BOUNDS");
  if (found.length === 0 && !scaleMatched && onSomeDisplay(window, local, localUnit, inventory)) return refuse("GEOMETRY_CHANGED");
  return refuse("SPANS_DISPLAYS");
}

/** Whether the rectangle would sit on a single display if its scale were right, so a wrong scale is named as that. */
function onSomeDisplay(window, local, unit, inventory) {
  return inventory.displays.some((display) => {
    const planePerDip = inventory.plane === "px" ? display.scaleFactor : 1;
    const onPlane = scaled(local, unit === "dip" ? planePerDip : planePerDip / display.scaleFactor);
    return contains(displayOnPlane(display, inventory.plane), moved(onPlane, window.bounds.x, window.bounds.y));
  });
}

function sameScale(asked, actual) {
  return Math.abs(asked - actual) <= SCALE_TOLERANCE * Math.max(1, actual);
}

/** @returns {Region | Refusal} */
function onDisplay(display, window, image, plane) {
  const { pixelBounds, bounds, scaleFactor } = display;
  if (!contains({ x: 0, y: 0, width: pixelBounds.width, height: pixelBounds.height }, image)) return refuse("OUT_OF_BOUNDS");
  const imageRect = insidePixels(image);
  if (imageRect.width < 1 || imageRect.height < 1) return refuse("OUT_OF_BOUNDS");
  const planeRect = plane === "px"
    ? moved(imageRect, pixelBounds.x, pixelBounds.y)
    : moved(scaled(imageRect, 1 / scaleFactor), bounds.x, bounds.y);
  return { ok: true, display, window, imageRect, planeRect };
}

/**
 * Whether the pixels at a region are the ones that were asked for and nothing else's.
 *
 * A window capture is refused when anything covers part of the rectangle, because a crop of the display would then hold
 * that other app. A window marked sensitive anywhere in the rectangle refuses the whole capture. The app's own windows
 * are hidden first, so one still in the way means hiding it did not work.
 *
 * @param {Region} region
 * @param {Inventory} inventory
 * @returns {string | undefined} the refusal code
 */
export function regionObstruction(region, inventory) {
  if (region.window?.own === true) return "OWN_WINDOW";
  if (region.window?.sensitive === true) return "SENSITIVE_SURFACE";
  const covering = inventory.windows.filter((window) => !window.minimized && overlaps(window.frame, region.planeRect));
  if (covering.some((window) => window.sensitive)) return "SENSITIVE_SURFACE";
  if (covering.some((window) => window.own)) return "ISOLATION_UNCERTAIN";
  if (region.window !== undefined && covering[0]?.id !== region.window.id) return "OCCLUDED";
  return undefined;
}

const spell = (rect) => `${rect.x},${rect.y},${rect.width}x${rect.height}`;

/**
 * A display's placement, and a window's on it, in one string: equal only when nothing about where they are has changed.
 * A display turned, moved, rescaled or replaced changes it, and so does a window moved or resized by one pixel.
 *
 * @param {DisplayPlace} display
 * @param {WindowPlace} [window]
 */
export function placementRevision(display, window) {
  const place = `d${display.id}@${spell(display.bounds)}/${spell(display.pixelBounds)}*${display.scaleFactor}r${display.rotation}`;
  return window === undefined ? place : `${place}|w${window.id}@${spell(window.bounds)}/${spell(window.frame)}`;
}

/**
 * Everything visible in a region, front to back: what is compared around the capture itself. A window that opens, moves,
 * closes or changes places over the rectangle makes the two differ, even when the rectangle was measured on the display.
 *
 * @param {Region} region
 * @param {Inventory} inventory
 */
export function sceneRevision(region, inventory) {
  const seen = inventory.windows.filter((window) => !window.own && !window.minimized && overlaps(window.frame, region.planeRect));
  return [
    placementRevision(region.display, region.window),
    spell(region.imageRect),
    ...seen.map((window) => `${window.id}@${spell(window.frame)}`),
  ].join("|");
}

/** The apps with a visible window in a region, front to back, each once. @param {Region} region @param {Inventory} inventory */
export function appsInRegion(region, inventory) {
  const names = inventory.windows
    .filter((window) => !window.own && !window.minimized && overlaps(window.frame, region.planeRect))
    .map((window) => window.app || window.title)
    .filter((name) => name !== "");
  return [...new Set(names)];
}

/** The display a window is mostly on, or nothing when it is off every display. @param {WindowPlace} window @param {Inventory} inventory */
export function displayOfWindow(window, inventory) {
  let best;
  let most = 0;
  for (const display of inventory.displays) {
    const place = displayOnPlane(display, inventory.plane);
    const width = Math.min(place.x + place.width, window.bounds.x + window.bounds.width) - Math.max(place.x, window.bounds.x);
    const height = Math.min(place.y + place.height, window.bounds.y + window.bounds.height) - Math.max(place.y, window.bounds.y);
    if (width > 0 && height > 0 && width * height > most) {
      most = width * height;
      best = display;
    }
  }
  return best;
}
