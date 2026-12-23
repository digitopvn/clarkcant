import { describe, expect, it } from "vitest";

import { createElectronGeometryController } from "../src/window-controller.mjs";
import { type Bounds, fakeBrowserWindow } from "./fake-browser-window.ts";

/**
 * Leaving the bar or the Orb on a display whose scale is not a whole number.
 *
 * The desktop keeps a window in physical pixels and Electron speaks in whole device-independent ones, rounding outwards
 * in both directions, so asking for the bounds a window just reported can give a window one pixel larger. The stand-in
 * below rounds the way Electron 44 was seen to on X11 at 125% and 150%, down to the single-precision arithmetic.
 */

const WORK_AREA: Bounds = { x: 0, y: 0, width: 2400, height: 1400 };

/** A window kept in physical pixels, asked for and reported in device-independent ones. */
function scaledWindow(scale: number, pixels: Bounds) {
  const window = fakeBrowserWindow();
  const { fround } = Math;
  let held = pixels;
  // Origin and size are scaled apart and added back together, which is where a whole edge can gain a pixel.
  const outwards = (start: number, length: number, factor: number): [number, number] => {
    const from = fround(start * factor);
    const to = fround(from + fround(length * factor));
    return [Math.floor(from), Math.ceil(to) - Math.floor(from)];
  };
  const convert = (rect: Bounds, factor: number): Bounds => {
    const [x, width] = outwards(rect.x, rect.width, fround(factor));
    const [y, height] = outwards(rect.y, rect.height, fround(factor));
    return { x, y, width, height };
  };
  return Object.assign(window, {
    getBounds: () => convert(held, 1 / scale),
    setBounds(bounds: Bounds) {
      window.calls.push(`setBounds ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`);
      held = convert(bounds, scale);
    },
    /** What dragging does: the desktop moves the window by physical pixels and nobody asks Electron. */
    drag(rect: Bounds) {
      held = rect;
    },
  });
}

function controllerFor(window: ReturnType<typeof scaledWindow>) {
  return createElectronGeometryController({ getWindow: () => window, workAreaFor: () => WORK_AREA, settleMs: 10 });
}

describe("the conversation window on a scaled display", () => {
  it("rounds as Electron was measured to, so the cases below are about the real thing", () => {
    const at125 = scaledWindow(1.25, { x: 0, y: 35, width: 1280, height: 953 });
    expect(at125.getBounds()).toEqual({ x: 0, y: 28, width: 1024, height: 763 });
    at125.setBounds(at125.getBounds());
    expect(at125.getBounds()).toEqual({ x: 0, y: 28, width: 1024, height: 764 });
    at125.setBounds({ x: 61, y: 41, width: 701, height: 501 });
    expect(at125.getBounds()).toEqual({ x: 60, y: 40, width: 703, height: 503 });
    const at150 = scaledWindow(1.5, { x: 0, y: 0, width: 1280, height: 1023 });
    at150.setBounds({ x: 61, y: 41, width: 701, height: 501 });
    expect(at150.getBounds()).toEqual({ x: 60, y: 40, width: 703, height: 502 });
    at150.setBounds({ x: 63, y: 43, width: 703, height: 503 });
    expect(at150.getBounds()).toEqual({ x: 62, y: 42, width: 705, height: 504 });
  });

  it.each([1, 1.25, 1.5, 1.75, 2])("comes back from the bar, the Orb and the expanded size to exactly where it was at scale %s", async (scale) => {
    for (let offset = 0; offset < 20; offset += 1) {
      const window = scaledWindow(scale, WORK_AREA);
      // The window as the shell opens it: a request, and whatever the display made of it.
      window.setBounds({ x: 60 + offset, y: 40 + 3 * offset, width: 1100 + 7 * offset, height: 760 + offset });
      const before = window.getBounds();
      const controller = controllerFor(window);
      for (const mode of ["compact", "orb", "expanded", "compact"]) {
        await controller.setMode(mode);
        expect(controller.collapsedNormalBounds()).toEqual(before);
        expect(await controller.setMode("normal")).toMatchObject({ mode: "normal", bounds: before });
      }
    }
  });

  it("comes back to the bounds the desktop smoke opens with at 125%", async () => {
    const window = scaledWindow(1.25, { x: 0, y: 35, width: 1280, height: 953 });
    const before = window.getBounds();
    const controller = controllerFor(window);
    await controller.setMode("compact");
    await controller.setMode("orb");
    expect(await controller.setMode("normal")).toMatchObject({ bounds: before });
  });

  it.each([1.25, 1.5, 1.75])("moves at most one pixel, once, from a place only a drag can reach at scale %s", async (scale) => {
    for (let offset = 0; offset < 20; offset += 1) {
      const window = scaledWindow(scale, WORK_AREA);
      window.drag({ x: 70 + offset, y: 50 + 3 * offset, width: 1300 + 7 * offset, height: 900 + offset });
      const dragged = window.getBounds();
      const controller = controllerFor(window);
      await controller.setMode("orb");
      await controller.setMode("normal");
      const back = window.getBounds();
      for (const [edge, was] of [
        [back.x, dragged.x],
        [back.y, dragged.y],
        [back.x + back.width, dragged.x + dragged.width],
        [back.y + back.height, dragged.y + dragged.height],
      ] as const) {
        expect(Math.abs(edge - was)).toBeLessThanOrEqual(1);
      }
      for (const mode of ["compact", "orb", "compact"]) {
        await controller.setMode(mode);
        expect(await controller.setMode("normal")).toMatchObject({ bounds: back });
      }
    }
  });

  it("asks once and leaves the window where a desktop that has its own idea put it", async () => {
    const window = scaledWindow(1.25, { x: 100, y: 100, width: 1000, height: 800 });
    const controller = controllerFor(window);
    await controller.setMode("compact");
    const { setBounds } = window;
    const placed = { x: 0, y: 0, width: 500, height: 400 };
    window.setBounds = () => setBounds(placed);
    window.calls.length = 0;
    expect(await controller.setMode("normal")).toMatchObject({ mode: "normal", bounds: placed });
    expect(window.calls).toHaveLength(1);
  });
});
