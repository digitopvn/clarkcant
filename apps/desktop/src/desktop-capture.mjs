/**
 * Take one picture of one rectangle, and nothing else.
 *
 * The systems Electron runs on hand over whole displays, so the rectangle is cut out here and the rest is dropped before
 * anything is stored or sent. That is only honest if the rectangle still shows what was agreed to, so the desktop is
 * looked at when the request arrives, again right before the picture with Clark's own windows out of the way, and again
 * right after it. If a window moved, opened, closed or changed places over the rectangle, or a display was turned,
 * rescaled or unplugged, the picture is dropped and the capture refused. Nothing is retried: the next attempt is a new
 * request with a new consent.
 *
 * No Electron in this file. Everything the system does is a port, so each refusal is a test.
 */

import { digestOf } from "./desktop-handles.mjs";
import {
  appsInRegion,
  overlaps,
  placeDisplays,
  placementRevision,
  regionObstruction,
  resolveRegion,
  sceneRevision,
} from "./desktop-geometry.mjs";

/** How long the desktop gets to repaint where a dialog or one of Clark's windows was. */
const SETTLE_MS = 250;

/** How long the system may take to hand over a picture. */
const PICTURE_TIMEOUT_MS = 10_000;

/** The largest picture kept, in pixels: an 8K display and a little more. */
const MAX_REGION_PIXELS = 40_000_000;

class Refused extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * @typedef {{ width: number, height: number, crop(rect: { x: number, y: number, width: number, height: number }): Picture, png(): Buffer }} Picture
 * @typedef {{
 *   width: number, height: number, scale: number, app: string | undefined, title: string | undefined,
 *   apps: string[], displaysRead: number,
 * }} CaptureDetails
 */

/**
 * @param {{
 *   look: (signal: AbortSignal) => Promise<any>,
 *   displays: () => readonly any[],
 *   picture: (display: import("./desktop-geometry.mjs").DisplayPlace) => Promise<Picture | undefined>,
 *   conceal: (windowIds: readonly string[]) => () => void,
 *   allowed: () => string | undefined,
 *   confirm: (details: CaptureDetails, signal: AbortSignal) => Promise<boolean>,
 *   pick: (signal: AbortSignal) => Promise<{ displayId: string, rect: import("./desktop-geometry.mjs").Rect, scale: number } | { refused: string } | undefined>,
 *   onChange?: () => void,
 *   settleMs?: number,
 * }} ports `allowed` answers the refusal when the grant or the system's permission is missing, at any moment
 */
export function createRegionCapture(ports) {
  /** @type {{ controller: AbortController } | undefined} */
  let active;

  /** The desktop now: windows front to back, and each display with the exact size of its picture. */
  async function inventory(signal) {
    const found = await ports.look(signal);
    if (!found.ok) throw new Refused(found.refused);
    return { plane: found.plane, windows: found.windows, displays: placeDisplays(ports.displays(), found.monitors) };
  }

  const withoutOwn = (seen) => ({ ...seen, windows: seen.windows.filter((window) => !window.own) });

  /** Find the rectangle and check that nothing but what was asked for is in it. */
  function locate(request, seen, { ownHidden }) {
    const region = resolveRegion(request, seen);
    if (!region.ok) throw new Refused(region.refused);
    const obstruction = regionObstruction(region, ownHidden ? seen : withoutOwn(seen));
    if (obstruction !== undefined) throw new Refused(obstruction);
    if (region.imageRect.width * region.imageRect.height > MAX_REGION_PIXELS) throw new Refused("TOO_LARGE");
    return { region, scene: sceneRevision(region, seen) };
  }

  /**
   * @param {(signal: AbortSignal, hide: (windowIds: readonly string[]) => void) =>
   *   Promise<{ request: any, first: any, agreed: boolean }>} plan
   */
  async function run(plan) {
    if (active !== undefined) return { ok: false, refused: "BUSY" };
    const controller = new AbortController();
    const { signal } = controller;
    active = { controller };
    ports.onChange?.();
    /** Run between every step: a stop or a permission taken back counts from the moment it happens. */
    const checkpoint = () => {
      if (signal.aborted) throw new Refused(typeof signal.reason === "string" ? signal.reason : "STOPPED");
      const refused = ports.allowed();
      if (refused !== undefined) throw new Refused(refused);
    };
    /** @type {(() => void)[]} */
    const reveals = [];
    const hide = (windowIds) => {
      if (windowIds.length > 0) reveals.unshift(ports.conceal(windowIds));
    };
    try {
      checkpoint();
      const { request, first, agreed } = await plan(signal, hide);
      checkpoint();
      const { region: planned, scene } = locate(request, first, { ownHidden: false });
      if (request.geometryRevision !== undefined && request.geometryRevision !== placementRevision(planned.display, planned.window)) {
        throw new Refused("GEOMETRY_CHANGED");
      }
      const displaysRead = Math.max(1, ports.displays().length);
      if (!agreed) {
        const consent = await ports.confirm(
          {
            width: planned.imageRect.width,
            height: planned.imageRect.height,
            scale: planned.display.scaleFactor,
            app: planned.window?.app,
            title: planned.window?.title,
            apps: appsInRegion(planned, first),
            displaysRead,
          },
          signal,
        );
        checkpoint();
        if (!consent) throw new Refused("DECLINED");
      }

      const open = await inventory(signal);
      checkpoint();
      hide(open.windows.filter((window) => window.own && overlaps(window.frame, planned.planeRect)).map((window) => window.id));
      await pause(ports.settleMs ?? SETTLE_MS, signal);
      checkpoint();

      const before = locate(request, await inventory(signal), { ownHidden: true });
      checkpoint();
      if (before.scene !== scene) throw new Refused("GEOMETRY_CHANGED");
      const whole = await withTimeout(ports.picture(before.region.display), signal);
      const after = locate(request, await inventory(signal), { ownHidden: true });
      checkpoint();
      if (after.scene !== scene) throw new Refused("GEOMETRY_CHANGED");
      if (whole === undefined) throw new Refused("ISOLATION_UNCERTAIN");

      const { display, window, imageRect } = after.region;
      // A picture of another size was resampled, or is of another display: no crop of it is exactly the rectangle.
      if (whole.width !== display.pixelBounds.width || whole.height !== display.pixelBounds.height) throw new Refused("CAPTURE_FAILED");
      const cropped = whole.crop(imageRect);
      if (cropped.width !== imageRect.width || cropped.height !== imageRect.height) throw new Refused("CAPTURE_FAILED");
      const png = cropped.png();
      if (png.length === 0) throw new Refused("CAPTURE_FAILED");
      const { id: displayId, bounds, scaleFactor, rotation } = display;
      return {
        ok: true,
        png,
        region: {
          rect: imageRect,
          unit: "px",
          origin: "top-left",
          scale: scaleFactor,
          width: imageRect.width,
          height: imageRect.height,
          digest: digestOf(png),
          display: { displayId, bounds, scaleFactor, rotation },
          ...(window === undefined ? {} : { window: { windowId: window.id, app: window.app, title: window.title } }),
          displaysRead,
        },
      };
    } catch (cause) {
      return { ok: false, refused: cause instanceof Refused ? cause.code : "CAPTURE_FAILED" };
    } finally {
      for (const reveal of reveals) reveal();
      active = undefined;
      ports.onChange?.();
    }
  }

  return {
    /** Capture a rectangle somebody named. The person is always asked, with what would be read and what would be kept. */
    capture: (request) => run(async (signal) => ({ request, first: await inventory(signal), agreed: false })),

    /**
     * Let the person draw the rectangle. Drawing it and confirming on Clark's own overlay is the consent. Clark's other
     * windows are hidden first: a picture never holds them, so drawing over one would hide what the picture will show.
     * The rest of the desktop is remembered from before the overlay opened, so a window that appears meanwhile is not
     * captured by surprise.
     */
    pick: () =>
      run(async (signal, hide) => {
        const first = await inventory(signal);
        hide(first.windows.filter((window) => window.own).map((window) => window.id));
        const picked = await ports.pick(signal);
        if (picked === undefined) throw new Refused(typeof signal.reason === "string" ? signal.reason : "STOPPED");
        if ("refused" in picked) throw new Refused(picked.refused);
        const { displayId, rect, scale } = picked;
        return { request: { space: { kind: "display", displayId }, unit: "dip", scale, rect }, first, agreed: true };
      }),

    /** End the capture that is waiting or running. Nothing of it is kept. @param {string} [reason] */
    stop(reason = "STOPPED") {
      if (active === undefined) return false;
      active.controller.abort(reason);
      return true;
    },
    active: () => active !== undefined,
    /** The displays and windows a rectangle can be measured in, with the placement each is planned against. */
    async inventory(signal = new AbortController().signal) {
      try {
        return { ok: true, ...(await inventory(signal)) };
      } catch (cause) {
        return { ok: false, refused: cause instanceof Refused ? cause.code : "HELPER_FAILED" };
      }
    },
  };
}

function pause(ms, signal) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve(undefined);
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** A system that asks the person something of its own can hold a picture back for as long as it likes. */
function withTimeout(work, signal) {
  return new Promise((resolve, reject) => {
    const end = (settle, value) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stopped);
      settle(value);
    };
    const stopped = () => end(reject, new Refused("STOPPED"));
    const timer = setTimeout(() => end(reject, new Refused("CAPTURE_FAILED")), PICTURE_TIMEOUT_MS);
    signal.addEventListener("abort", stopped, { once: true });
    work.then((value) => end(resolve, value), (cause) => end(reject, cause));
  });
}
