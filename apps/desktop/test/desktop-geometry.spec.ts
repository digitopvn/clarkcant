import { describe, expect, it } from "vitest";

import {
  appsInRegion,
  contains,
  displayOfWindow,
  insidePixels,
  overlaps,
  placeDisplays,
  placementRevision,
  regionObstruction,
  resolveRegion,
  sceneRevision,
  withPixelOrigins,
} from "../src/desktop-geometry.mjs";

/**
 * Where a rectangle lands in one display's picture, over the desks that break it: a monitor on the left with negative
 * coordinates, two scales side by side, a display turned on its side, a scrolled and zoomed page, a window across two
 * monitors.
 */

type Rect = { x: number; y: number; width: number; height: number };
const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

/** A laptop at 150% and, to its left and a little higher, a monitor at 100%. */
const LAPTOP = { id: "1", bounds: rect(0, 0, 1280, 800), pixelBounds: rect(0, 0, 1920, 1200), scaleFactor: 1.5, rotation: 0 };
const LEFT = { id: "2", bounds: rect(-1920, -200, 1920, 1080), pixelBounds: rect(-1920, -300, 1920, 1080), scaleFactor: 1, rotation: 0 };
/** A monitor on its side, to the right, at 200%. */
const TURNED = { id: "3", bounds: rect(1280, 0, 540, 960), pixelBounds: rect(1920, 0, 1080, 1920), scaleFactor: 2, rotation: 90 };
const DISPLAYS = [LAPTOP, LEFT, TURNED];

const windowAt = (id: string, bounds: Rect, more: Record<string, unknown> = {}) => ({
  id, app: `app-${id}`, title: `title ${id}`, bounds, frame: bounds, minimized: false, own: false, sensitive: false, ...more,
});

const px = (windows: ReturnType<typeof windowAt>[] = []) => ({ plane: "px" as const, displays: DISPLAYS, windows });
const onDisplay = (displayId: string, unit: "dip" | "px", scale: number, area: Rect) =>
  ({ space: { kind: "display" as const, displayId }, unit, scale, rect: area });
const inWindow = (windowId: string, unit: "dip" | "px", scale: number, area: Rect) =>
  ({ space: { kind: "window" as const, windowId }, unit, scale, rect: area });

describe("rectangles measured on a display", () => {
  it.each([
    ["whole scale, dip", onDisplay("2", "dip", 1, rect(10, 20, 30, 40)), rect(10, 20, 30, 40), rect(-1910, -280, 30, 40)],
    ["150%, dip", onDisplay("1", "dip", 1.5, rect(10, 20, 30, 40)), rect(15, 30, 45, 60), rect(15, 30, 45, 60)],
    ["150%, screen pixels are taken as they are", onDisplay("1", "px", 1, rect(11, 21, 31, 41)), rect(11, 21, 31, 41), rect(11, 21, 31, 41)],
    ["200% on a display turned on its side", onDisplay("3", "dip", 2, rect(0, 900, 540, 60)), rect(0, 1800, 1080, 120), rect(1920, 1800, 1080, 120)],
    ["the whole display", onDisplay("1", "dip", 1.5, rect(0, 0, 1280, 800)), rect(0, 0, 1920, 1200), rect(0, 0, 1920, 1200)],
    ["the last pixel", onDisplay("2", "px", 1, rect(1919, 1079, 1, 1)), rect(1919, 1079, 1, 1), rect(-1, 779, 1, 1)],
  ])("%s", (_name, request, imageRect, planeRect) => {
    expect(resolveRegion(request, px())).toMatchObject({ ok: true, imageRect, planeRect });
  });

  it.each([
    [853, 533, 1279, 799],
    [854, 534, 1280, 800],
  ])("a display chosen whole ends at its last pixel, whichever way its size was rounded: %i by %i dips", (width, height, right, bottom) => {
    const uneven = { id: "1", bounds: rect(0, 0, width, height), pixelBounds: rect(0, 0, 1280, 800), scaleFactor: 1.5, rotation: 0 };
    const inventory = { plane: "px" as const, displays: [uneven], windows: [] };
    expect(resolveRegion(onDisplay("1", "dip", 1.5, rect(0, 0, width, height)), inventory)).toMatchObject({ ok: true, imageRect: rect(0, 0, right, bottom) });
    expect(resolveRegion(onDisplay("1", "dip", 1.5, rect(0, 0, width + 1, height)), inventory)).toEqual({ ok: false, refused: "OUT_OF_BOUNDS" });
  });

  it.each([
    ["one pixel past the right edge", onDisplay("1", "px", 1, rect(1, 0, 1920, 10)), "OUT_OF_BOUNDS"],
    ["starting left of the display", onDisplay("2", "dip", 1, rect(-1, 0, 10, 10)), "OUT_OF_BOUNDS"],
    ["a display that was unplugged", onDisplay("9", "dip", 1, rect(0, 0, 10, 10)), "TARGET_CLOSED"],
    ["a scale the display no longer has", onDisplay("1", "dip", 1, rect(0, 0, 10, 10)), "GEOMETRY_CHANGED"],
    ["thinner than a pixel", onDisplay("3", "dip", 2, rect(0.1, 0, 0.3, 10)), "OUT_OF_BOUNDS"],
  ])("refuses %s", (_name, request, refused) => {
    expect(resolveRegion(request, px())).toEqual({ ok: false, refused });
  });
});

describe("rectangles measured in a window", () => {
  it.each([
    ["at 150%, in dip", windowAt("w", rect(300, 150, 900, 600)), inWindow("w", "dip", 1.5, rect(10, 10, 100, 50)), "1", rect(315, 165, 150, 75)],
    ["at 150%, in px", windowAt("w", rect(300, 150, 900, 600)), inWindow("w", "px", 1, rect(10, 10, 100, 50)), "1", rect(310, 160, 100, 50)],
    ["on the monitor with negative coordinates", windowAt("w", rect(-1000, -100, 400, 300)), inWindow("w", "dip", 1, rect(5, 6, 7, 8)), "2", rect(925, 206, 7, 8)],
    ["on the turned display", windowAt("w", rect(2000, 1000, 800, 800)), inWindow("w", "dip", 2, rect(50, 60, 70, 80)), "3", rect(180, 1120, 140, 160)],
  ])("%s", (_name, window, request, displayId, imageRect) => {
    expect(resolveRegion(request, px([window]))).toMatchObject({ ok: true, display: { id: displayId }, window: { id: "w" }, imageRect });
  });

  it("reads macOS windows, which the system places in points", () => {
    const retina = { id: "1", bounds: rect(0, 0, 1440, 900), pixelBounds: rect(0, 0, 2880, 1800), scaleFactor: 2, rotation: 0 };
    const above = { id: "2", bounds: rect(-300, -1080, 1920, 1080), pixelBounds: rect(-600, -2160, 1920, 1080), scaleFactor: 1, rotation: 0 };
    const inventory = { plane: "dip" as const, displays: [retina, above], windows: [windowAt("a", rect(100, 50, 400, 300)), windowAt("b", rect(-250, -900, 400, 300))] };
    expect(resolveRegion(inWindow("a", "dip", 2, rect(1, 2, 3, 4)), inventory)).toMatchObject({ ok: true, imageRect: rect(202, 104, 6, 8), planeRect: rect(101, 52, 3, 4) });
    expect(resolveRegion(inWindow("a", "px", 1, rect(1, 2, 3, 4)), inventory)).toMatchObject({ ok: true, imageRect: rect(201, 102, 3, 4) });
    expect(resolveRegion(inWindow("b", "dip", 1, rect(1, 2, 3, 4)), inventory)).toMatchObject({ ok: true, display: { id: "2" }, imageRect: rect(51, 182, 3, 4) });
  });

  const straddling = windowAt("w", rect(-200, 0, 400, 300));
  it.each([
    ["the part on one display is fine", inWindow("w", "px", 1, rect(0, 0, 200, 100)), { ok: true, display: { id: "2" } }],
    ["the part on the other is fine, at its own scale", inWindow("w", "dip", 1.5, rect(140, 0, 20, 20)), { ok: true, display: { id: "1" }, imageRect: rect(10, 0, 30, 30) }],
    ["a rectangle across both is refused", inWindow("w", "px", 1, rect(150, 0, 100, 100)), { ok: false, refused: "SPANS_DISPLAYS" }],
  ])("a window across two scales: %s", (_name, request, answer) => {
    expect(resolveRegion(request, px([straddling]))).toMatchObject(answer);
  });

  it.each([
    ["a rectangle that leaves the window", windowAt("w", rect(0, 0, 100, 100)), inWindow("w", "px", 1, rect(50, 50, 51, 10)), "OUT_OF_BOUNDS"],
    ["a window that closed", windowAt("other", rect(0, 0, 100, 100)), inWindow("w", "px", 1, rect(0, 0, 10, 10)), "TARGET_CLOSED"],
    ["a minimized window", windowAt("w", rect(0, 0, 100, 100), { minimized: true }), inWindow("w", "px", 1, rect(0, 0, 10, 10)), "TARGET_CLOSED"],
    ["a scale that changed", windowAt("w", rect(300, 150, 900, 600)), inWindow("w", "dip", 2, rect(0, 0, 10, 10)), "GEOMETRY_CHANGED"],
    ["a window dragged past the edge", windowAt("w", rect(1900, 1100, 200, 200)), inWindow("w", "px", 1, rect(0, 90, 10, 20)), "SPANS_DISPLAYS"],
  ])("refuses %s", (_name, window, request, refused) => {
    expect(resolveRegion(request, px([window]))).toEqual({ ok: false, refused });
  });
});

describe("rectangles measured on a page", () => {
  const browser = windowAt("w", rect(300, 150, 1200, 900));
  const page = (area: Rect, over: Record<string, unknown> = {}, scale = 1.5) => ({
    space: { kind: "css" as const, windowId: "w", viewport: rect(0, 80, 800, 520), zoom: 1, basis: "viewport" as const, scroll: { x: 0, y: 0 }, ...over },
    unit: "css-px" as const,
    scale,
    rect: area,
  });

  it.each([
    ["below the browser's own toolbar", page(rect(10, 20, 100, 50)), rect(315, 300, 150, 75)],
    ["zoomed to 200%", page(rect(10, 20, 100, 50), { zoom: 2 }, 3), rect(330, 330, 300, 150)],
    ["scrolled, measured from the document", page(rect(10, 1020, 100, 50), { basis: "document", scroll: { x: 0, y: 1000 } }), rect(315, 300, 150, 75)],
    ["scrolled, measured from the viewport", page(rect(10, 20, 100, 50), { scroll: { x: 0, y: 1000 } }), rect(315, 300, 150, 75)],
  ])("%s", (_name, request, imageRect) => {
    expect(resolveRegion(request, px([browser]))).toMatchObject({ ok: true, imageRect });
  });

  it.each([
    ["scrolled out of view", page(rect(10, 20, 100, 50), { basis: "document", scroll: { x: 0, y: 1000 } }), "OUT_OF_BOUNDS"],
    ["wider than the viewport", page(rect(0, 0, 801, 10)), "OUT_OF_BOUNDS"],
    ["planned at another zoom", page(rect(10, 20, 100, 50), { zoom: 2 }), "GEOMETRY_CHANGED"],
  ])("refuses a rectangle %s", (_name, request, refused) => {
    expect(resolveRegion(request, px([browser]))).toEqual({ ok: false, refused });
  });
});

describe("edges that fall inside a pixel", () => {
  it.each([
    ["move inwards, so nothing outside is included", rect(1.4, 1.6, 10, 10), rect(2, 2, 9, 9)],
    ["stay put when they are whole", rect(3, 4, 5, 6), rect(3, 4, 5, 6)],
    ["ignore floating point noise", rect(100 * 1.1, 0, 10, 0.1 + 0.2 + 0.7), rect(110, 0, 10, 1)],
    ["work below zero", rect(-1.5, -0.2, 3, 2), rect(-1, 0, 2, 1)],
  ])("%s", (_name, given, expected) => {
    expect(insidePixels(given)).toEqual(expected);
  });

  it("neighbouring rectangles at 125% never share a pixel", () => {
    const display = { ...LAPTOP, bounds: rect(0, 0, 1536, 960), pixelBounds: rect(0, 0, 1920, 1200), scaleFactor: 1.25 };
    const inventory = { plane: "px" as const, displays: [display], windows: [] };
    let end = 0;
    for (let x = 0; x < 200; x += 7) {
      const found = resolveRegion(onDisplay("1", "dip", 1.25, rect(x, 0, 7, 7)), inventory);
      if (!found.ok) throw new Error(found.refused);
      expect(found.imageRect.x).toBeGreaterThanOrEqual(end);
      end = found.imageRect.x + found.imageRect.width;
    }
  });
});

describe("what is in the way", () => {
  const target = windowAt("t", rect(100, 100, 400, 300));
  const region = (windows: ReturnType<typeof windowAt>[], request = inWindow("t", "px", 1, rect(0, 0, 100, 100))) => {
    const inventory = px(windows);
    const found = resolveRegion(request, inventory);
    if (!found.ok) throw new Error(found.refused);
    return { found, inventory };
  };
  const obstruction = (windows: ReturnType<typeof windowAt>[], request?: ReturnType<typeof inWindow>) => {
    const { found, inventory } = region(windows, request);
    return regionObstruction(found, inventory);
  };

  it("a window in front of the rectangle refuses a window capture, one beside or behind it does not", () => {
    expect(obstruction([target])).toBeUndefined();
    expect(obstruction([windowAt("front", rect(150, 150, 50, 50)), target])).toBe("OCCLUDED");
    expect(obstruction([target, windowAt("behind", rect(0, 0, 900, 900))])).toBeUndefined();
    expect(obstruction([windowAt("beside", rect(200, 100, 50, 50)), target])).toBeUndefined();
    expect(obstruction([windowAt("minimized", rect(150, 150, 50, 50), { minimized: true }), target])).toBeUndefined();
  });

  it("counts a title bar as part of the window that covers the rectangle", () => {
    const below = windowAt("front", rect(100, 220, 400, 300), { frame: rect(100, 190, 400, 330) });
    expect(obstruction([below, target])).toBe("OCCLUDED");
  });

  it("a sensitive window refuses the rectangle even from behind, and refuses being captured itself", () => {
    expect(obstruction([target, windowAt("vault", rect(0, 0, 900, 900), { sensitive: true })])).toBe("SENSITIVE_SURFACE");
    expect(obstruction([{ ...target, sensitive: true }])).toBe("SENSITIVE_SURFACE");
  });

  it("one of the app's own windows still showing means hiding it failed", () => {
    expect(obstruction([windowAt("orb", rect(150, 150, 50, 50), { own: true }), target])).toBe("ISOLATION_UNCERTAIN");
    expect(obstruction([{ ...target, own: true }])).toBe("OWN_WINDOW");
  });

  it("names the apps a display rectangle would show, front to back and once each", () => {
    const windows = [windowAt("a", rect(0, 0, 50, 50)), windowAt("b", rect(900, 900, 50, 50)), windowAt("c", rect(0, 0, 80, 80)), windowAt("a", rect(10, 10, 5, 5))];
    const found = resolveRegion(onDisplay("1", "px", 1, rect(0, 0, 100, 100)), px(windows));
    if (!found.ok) throw new Error(found.refused);
    expect(appsInRegion(found, px(windows))).toEqual(["app-a", "app-c"]);
  });

  it("the scene changes when a window moves by one pixel, closes, opens over it or changes places", () => {
    const other = windowAt("o", rect(50, 50, 100, 100));
    const display = onDisplay("1", "px", 1, rect(0, 0, 600, 600));
    const scene = (windows: ReturnType<typeof windowAt>[]) => {
      const found = resolveRegion(display, px(windows));
      if (!found.ok) throw new Error(found.refused);
      return sceneRevision(found, px(windows));
    };
    const before = scene([target, other]);
    expect(scene([target, other])).toBe(before);
    expect(scene([windowAt("t", rect(101, 100, 400, 300)), other])).not.toBe(before);
    expect(scene([target])).not.toBe(before);
    expect(scene([windowAt("n", rect(0, 0, 5, 5)), target, other])).not.toBe(before);
    expect(scene([other, target])).not.toBe(before);
    // Somewhere else on the desktop is not this rectangle's business, and neither are the app's own hidden windows.
    expect(scene([target, other, windowAt("far", rect(700, 700, 50, 50))])).toBe(before);
    expect(scene([windowAt("orb", rect(0, 0, 50, 50), { own: true }), target, other])).toBe(before);
  });
});

describe("placement revisions", () => {
  it("change with anything about a display or window's place", () => {
    const window = windowAt("w", rect(10, 10, 100, 100));
    const before = placementRevision(LAPTOP, window);
    expect(placementRevision({ ...LAPTOP }, { ...window })).toBe(before);
    for (const display of [{ ...LAPTOP, rotation: 180 }, { ...LAPTOP, scaleFactor: 1.25 }, { ...LAPTOP, id: "7" }, { ...LAPTOP, bounds: rect(1, 0, 1280, 800) }]) {
      expect(placementRevision(display, window)).not.toBe(before);
    }
    expect(placementRevision(LAPTOP, { ...window, bounds: rect(10, 11, 100, 100) })).not.toBe(before);
  });
});

describe("pairing displays with monitors", () => {
  const described = (bounds: Rect, scaleFactor: number, nativeOrigin?: { x: number; y: number }) =>
    ({ id: 5, bounds, scaleFactor, rotation: 0, ...(nativeOrigin === undefined ? {} : { nativeOrigin }) });

  it.each([
    ["1280 at 150% is 853 dip, and still 1280 pixels", described(rect(0, 0, 853, 533), 1.5), [rect(0, 0, 1280, 800)], rect(0, 0, 1280, 800)],
    ["1280 at 175% is 731 dip, a pixel and more short", described(rect(0, 0, 731, 457), 1.75), [rect(0, 0, 1280, 800)], rect(0, 0, 1280, 800)],
    ["a monitor to the left is found by its pixel origin", described(rect(-1280, 0, 1280, 720), 1.5, { x: -1920, y: 0 }), [rect(0, 0, 1920, 1080), rect(-1920, 0, 1920, 1080)], rect(-1920, 0, 1920, 1080)],
  ])("%s", (_name, display, monitors, pixelBounds) => {
    expect(placeDisplays([display], monitors)).toEqual([{ id: "5", bounds: display.bounds, pixelBounds, scaleFactor: display.scaleFactor, rotation: 0 }]);
  });

  it("leaves out a display whose picture could not be cropped exactly", () => {
    expect(placeDisplays([described(rect(0, 0, 1280, 800), 1)], [rect(0, 0, 1920, 1080)])).toEqual([]);
    expect(placeDisplays([described(rect(0, 0, 1280, 800), 1)], [rect(50, 0, 1280, 800)])).toEqual([]);
    expect(placeDisplays([described(rect(0, 0, 853, 533), 1.5)], undefined)).toEqual([]);
    expect(placeDisplays([described(rect(0, 0, 0, 0), 1)], undefined)).toEqual([]);
  });

  it("trusts neither of two displays in different places that claim the same monitor", () => {
    const monitors = [rect(0, 0, 1920, 1080), rect(1920, 0, 1920, 1080)];
    const first = described(rect(0, 0, 1920, 1080), 1, { x: 0, y: 0 });
    const second = { ...described(rect(1920, 0, 1920, 1080), 1, { x: 0, y: 0 }), id: 6 };
    expect(placeDisplays([first, second], monitors)).toEqual([]);
    // A mirrored display is one place shown twice.
    expect(placeDisplays([first, { ...first, id: 6 }], monitors)).toHaveLength(2);
    const asked = withPixelOrigins([first, second], ({ x, y }) => ({ x, y }));
    expect(placeDisplays(asked, monitors).map((place) => [place.id, place.pixelBounds.x])).toEqual([["5", 0], ["6", 1920]]);
  });

  it("trusts whole scales where the system places windows in points", () => {
    expect(placeDisplays([described(rect(-10, 5, 1440, 900), 2)], undefined)[0]?.pixelBounds).toEqual(rect(-20, 10, 2880, 1800));
  });
});

describe("the small rules", () => {
  it("touching rectangles do not overlap, and a rectangle contains itself", () => {
    expect(overlaps(rect(0, 0, 10, 10), rect(10, 0, 10, 10))).toBe(false);
    expect(overlaps(rect(0, 0, 10, 10), rect(9, 9, 10, 10))).toBe(true);
    expect(contains(rect(0, 0, 10, 10), rect(0, 0, 10, 10))).toBe(true);
  });

  it("a window belongs to the display that shows most of it", () => {
    expect(displayOfWindow(windowAt("w", rect(-300, 0, 400, 300)), px())?.id).toBe("2");
    expect(displayOfWindow(windowAt("w", rect(-100, 0, 400, 300)), px())?.id).toBe("1");
    expect(displayOfWindow(windowAt("w", rect(9000, 0, 400, 300)), px())).toBeUndefined();
  });
});
