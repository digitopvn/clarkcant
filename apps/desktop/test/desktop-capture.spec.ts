import { describe, expect, it } from "vitest";

import { regionProvenanceSchema } from "../../../packages/contracts/src/desktop-context.ts";
import { createRegionCapture } from "../src/desktop-capture.mjs";
import { placeDisplays, placementRevision } from "../src/desktop-geometry.mjs";

/**
 * One capture, from request to picture, against a desktop that can change at any step.
 *
 * What only this proves: that whatever moves, opens, closes, turns or is switched off between the request and the picture
 * ends in a refusal and never in a picture of something else.
 */

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Win {
  id: string;
  app: string;
  title: string;
  bounds: Rect;
  frame: Rect;
  minimized: boolean;
  own: boolean;
  sensitive: boolean;
}

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const win = (id: string, frame: Rect, extra: Partial<Win> = {}): Win => ({
  id, app: `App ${id}`, title: `Title ${id}`, bounds: frame, frame, minimized: false, own: false, sensitive: false, ...extra,
});

/** A desk with a laptop at 150% and a monitor above and to its left at 100%, so one display has negative coordinates. */
const laptop = { id: 1, bounds: rect(0, 0, 1280, 800), scaleFactor: 1.5, rotation: 0, nativeOrigin: { x: 0, y: 0 } };
const monitor = { id: 2, bounds: rect(-1920, -200, 1920, 1080), scaleFactor: 1, rotation: 0, nativeOrigin: { x: -1920, y: -200 } };

function desk() {
  const state = {
    windows: [win("clark", rect(0, 0, 300, 300), { own: true }), win("editor", rect(150, 150, 900, 600))],
    displays: [laptop, monitor] as (typeof laptop)[],
    monitors: [rect(0, 0, 1920, 1200), rect(-1920, -200, 1920, 1080)],
    hidden: [] as string[],
    revealed: 0,
    allowed: undefined as string | undefined,
    asked: [] as Record<string, unknown>[],
    pictures: [] as string[],
    crops: [] as Rect[],
    pictureSize: undefined as { width: number; height: number } | undefined,
    agrees: true,
    onAsk: undefined as (() => void) | undefined,
    onConceal: undefined as (() => void) | undefined,
    onPicture: undefined as (() => void) | undefined,
    noPicture: false,
    picks: undefined as ((signal: AbortSignal) => Promise<unknown>) | undefined,
    lookRefused: undefined as string | undefined,
  };
  const look = async () =>
    state.lookRefused === undefined
      ? { ok: true, plane: "px", windows: state.windows.filter((window) => !state.hidden.includes(window.id)), monitors: state.monitors }
      : { ok: false, refused: state.lookRefused };
  const capture = createRegionCapture({
    look,
    displays: () => state.displays,
    async picture(display) {
      state.pictures.push(display.id);
      state.onPicture?.();
      if (state.noPicture) return undefined;
      const size = state.pictureSize ?? { width: display.pixelBounds.width, height: display.pixelBounds.height };
      return {
        ...size,
        crop(wanted: Rect) {
          state.crops.push(wanted);
          return { width: wanted.width, height: wanted.height, crop: () => { throw new Error("cut twice"); }, png: () => Buffer.from(JSON.stringify(wanted)) };
        },
        png: () => { throw new Error("the whole display was kept"); },
      };
    },
    conceal(ids) {
      state.hidden = [...state.hidden, ...ids];
      state.onConceal?.();
      return () => {
        state.hidden = state.hidden.filter((id) => !ids.includes(id));
        state.revealed += 1;
      };
    },
    allowed: () => state.allowed,
    async confirm(details) {
      state.asked.push({ ...details });
      state.onAsk?.();
      return state.agrees;
    },
    pick: (signal) => (state.picks === undefined ? Promise.resolve(undefined) : (state.picks(signal) as Promise<undefined>)),
    settleMs: 1,
  });
  const places = () => placeDisplays(state.displays, state.monitors);
  const windowRequest = (wanted: Rect, id = "editor", scale = 1.5) => {
    const window = state.windows.find((entry) => entry.id === id) as Win;
    return {
      space: { kind: "window" as const, windowId: id }, unit: "dip" as const, origin: "top-left" as const, scale, rect: wanted,
      geometryRevision: placementRevision(places()[0]!, window),
    };
  };
  const displayRequest = (wanted: Rect, index = 0) => {
    const place = places()[index]!;
    return {
      space: { kind: "display" as const, displayId: place.id }, unit: "px" as const, origin: "top-left" as const, scale: 1, rect: wanted,
      geometryRevision: placementRevision(place),
    };
  };
  return { state, capture, windowRequest, displayRequest };
}

describe("a capture that goes to plan", () => {
  it("keeps exactly the rectangle and says where its pixels came from", async () => {
    const { state, capture, windowRequest } = desk();
    const answer = await capture.capture(windowRequest(rect(10, 20, 100, 50)));
    expect(answer.ok).toBe(true);
    if (!answer.ok || !("region" in answer)) return;
    // 150 px of window origin, then 10 and 20 dip at 1.5.
    expect(state.crops).toEqual([rect(165, 180, 150, 75)]);
    expect(regionProvenanceSchema.parse(answer.region)).toMatchObject({ rect: rect(165, 180, 150, 75), scale: 1.5, displaysRead: 2, window: { windowId: "editor" } });
  });

  it("asks first, with the size in pixels, whose window it is and how many displays the system will read", async () => {
    const { state, capture, windowRequest } = desk();
    state.onAsk = () => expect(state.pictures).toEqual([]);
    await capture.capture(windowRequest(rect(10, 20, 100, 50)));
    expect(state.asked).toEqual([{ width: 150, height: 75, scale: 1.5, app: "App editor", title: "Title editor", apps: ["App editor"], displaysRead: 2 }]);
  });

  it("hides Clark's own window from the picture and brings it back", async () => {
    const { state, capture, windowRequest } = desk();
    state.onPicture = () => expect(state.hidden).toEqual(["clark"]);
    expect((await capture.capture(windowRequest(rect(0, 0, 100, 50)))).ok).toBe(true);
    expect(state.hidden).toEqual([]);
    expect(state.revealed).toBe(1);
  });

  it("reads the display with negative coordinates from its own top left corner", async () => {
    const { state, capture, displayRequest } = desk();
    expect((await capture.capture(displayRequest(rect(5, 6, 70, 80), 1))).ok).toBe(true);
    expect(state.pictures).toEqual(["2"]);
    expect(state.crops).toEqual([rect(5, 6, 70, 80)]);
  });
});

describe("a desktop that changes before the picture", () => {
  const changes: [string, (state: ReturnType<typeof desk>["state"]) => void, string][] = [
    ["the window moves by one pixel", (state) => { state.windows[1] = win("editor", rect(151, 150, 900, 600)); }, "GEOMETRY_CHANGED"],
    ["the window is resized", (state) => { state.windows[1] = win("editor", rect(150, 150, 901, 600)); }, "GEOMETRY_CHANGED"],
    ["the window closes", (state) => { state.windows.splice(1, 1); }, "TARGET_CLOSED"],
    ["the window is minimized", (state) => { state.windows[1] = win("editor", rect(150, 150, 900, 600), { minimized: true }); }, "TARGET_CLOSED"],
    ["another app covers a corner", (state) => { state.windows.unshift(win("chat", rect(160, 170, 20, 20))); }, "OCCLUDED"],
    ["a password manager opens over it", (state) => { state.windows.unshift(win("vault", rect(160, 170, 20, 20), { sensitive: true })); }, "SENSITIVE_SURFACE"],
    ["the display is unplugged", (state) => { state.displays = [monitor]; }, "SPANS_DISPLAYS"],
    ["the display is turned on its side", (state) => {
      state.displays = [{ ...laptop, bounds: rect(0, 0, 800, 1280), rotation: 90 }, monitor];
      state.monitors[0] = rect(0, 0, 1200, 1920);
    }, "GEOMETRY_CHANGED"],
    ["the display's scale changes", (state) => { state.displays = [{ ...laptop, bounds: rect(0, 0, 1536, 960), scaleFactor: 1.25 }, monitor]; }, "GEOMETRY_CHANGED"],
    ["the permission is taken back", (state) => { state.allowed = "GRANT_MISSING"; }, "GRANT_MISSING"],
    ["the system stops answering", (state) => { state.lookRefused = "HELPER_FAILED"; }, "HELPER_FAILED"],
  ];

  it.each(changes)("while the person decides: %s", async (_name, change, refused) => {
    const { state, capture, windowRequest } = desk();
    state.onAsk = () => change(state);
    expect(await capture.capture(windowRequest(rect(10, 20, 100, 50)))).toEqual({ ok: false, refused });
    expect(state.pictures).toEqual([]);
    expect(state.hidden).toEqual([]);
  });

  it.each(changes)("while the picture is taken: %s", async (_name, change, refused) => {
    const { state, capture, windowRequest } = desk();
    state.onPicture = () => change(state);
    expect(await capture.capture(windowRequest(rect(10, 20, 100, 50)))).toEqual({ ok: false, refused });
    expect(state.crops).toEqual([]);
    expect(state.hidden).toEqual([]);
  });

  it("refuses a request that was planned before the window moved, without asking", async () => {
    const { state, capture, windowRequest } = desk();
    const request = windowRequest(rect(10, 20, 100, 50));
    state.windows[1] = win("editor", rect(200, 150, 900, 600));
    expect(await capture.capture(request)).toEqual({ ok: false, refused: "GEOMETRY_CHANGED" });
    expect(state.asked).toEqual([]);
  });

  it("notices a window that opens inside a rectangle measured on the display", async () => {
    const { state, capture, displayRequest } = desk();
    state.onAsk = () => { state.windows.unshift(win("chat", rect(400, 400, 50, 50))); };
    expect(await capture.capture(displayRequest(rect(300, 300, 300, 300)))).toEqual({ ok: false, refused: "GEOMETRY_CHANGED" });
  });
});

describe("two displays the system describes alike", () => {
  // Outside X11 Electron still fills in `nativeOrigin`, with zeros, so on Windows both displays claimed the first monitor.
  const alike = (index: number) => ({ id: index + 1, bounds: rect(index * 1920, 0, 1920, 1080), scaleFactor: 1, rotation: 0, nativeOrigin: { x: 0, y: 0 } });

  it("are not pictured with the windows of the wrong one checked: a password manager on the second display", async () => {
    const { state, capture } = desk();
    state.displays = [alike(0), alike(1)];
    state.monitors = [rect(0, 0, 1920, 1080), rect(1920, 0, 1920, 1080)];
    state.windows = [win("vault", rect(2000, 100, 400, 300), { sensitive: true })];
    const answer = await capture.capture({
      space: { kind: "display", displayId: "2" }, unit: "px", origin: "top-left", scale: 1, rect: rect(0, 0, 1000, 800), geometryRevision: undefined,
    });
    expect(answer.ok).toBe(false);
    expect(state.pictures).toEqual([]);
  });
});

describe("a capture that cannot be exact is refused", () => {
  it.each([
    ["one of Clark's windows stays on screen", (state: ReturnType<typeof desk>["state"]) => { state.onConceal = () => { state.hidden = []; }; }, "ISOLATION_UNCERTAIN"],
    ["the system hands over no picture", (state: ReturnType<typeof desk>["state"]) => { state.noPicture = true; }, "ISOLATION_UNCERTAIN"],
    ["the picture is not the display's exact size", (state: ReturnType<typeof desk>["state"]) => { state.pictureSize = { width: 1919, height: 1200 }; }, "CAPTURE_FAILED"],
  ])("when %s", async (_name, arrange, refused) => {
    const { state, capture, windowRequest } = desk();
    arrange(state);
    expect(await capture.capture(windowRequest(rect(0, 0, 100, 50)))).toEqual({ ok: false, refused });
    expect(state.crops).toEqual([]);
  });

  it("when the target is Clark's own window", async () => {
    const { capture, windowRequest } = desk();
    expect(await capture.capture(windowRequest(rect(0, 0, 10, 10), "clark"))).toEqual({ ok: false, refused: "OWN_WINDOW" });
  });

  it("when the person says no", async () => {
    const { state, capture, windowRequest } = desk();
    state.agrees = false;
    expect(await capture.capture(windowRequest(rect(10, 20, 100, 50)))).toEqual({ ok: false, refused: "DECLINED" });
    expect(state.pictures).toEqual([]);
  });
});

describe("stopping", () => {
  it("ends a capture that waits for the person, and the next one can start", async () => {
    const { state, capture, windowRequest } = desk();
    state.onAsk = () => void capture.stop();
    expect(await capture.capture(windowRequest(rect(10, 20, 100, 50)))).toEqual({ ok: false, refused: "STOPPED" });
    expect(state.pictures).toEqual([]);
    expect(capture.active()).toBe(false);
    state.onAsk = undefined;
    expect((await capture.capture(windowRequest(rect(10, 20, 100, 50)))).ok).toBe(true);
  });

  it("drops a picture that arrives after it was stopped", async () => {
    const { state, capture, windowRequest } = desk();
    state.onPicture = () => void capture.stop();
    expect(await capture.capture(windowRequest(rect(10, 20, 100, 50)))).toEqual({ ok: false, refused: "STOPPED" });
    expect(state.crops).toEqual([]);
  });

  it("takes one capture at a time", async () => {
    const { capture, windowRequest } = desk();
    const first = capture.capture(windowRequest(rect(10, 20, 100, 50)));
    expect(await capture.capture(windowRequest(rect(10, 20, 100, 50)))).toEqual({ ok: false, refused: "BUSY" });
    expect((await first).ok).toBe(true);
  });
});

describe("a rectangle the person draws", () => {
  it("is captured without a second question, with Clark out of the way while it is drawn", async () => {
    const { state, capture } = desk();
    state.picks = async () => {
      expect(state.hidden).toEqual(["clark"]);
      return { displayId: "1", rect: rect(200, 200, 40, 20), scale: 1.5 };
    };
    expect((await capture.pick()).ok).toBe(true);
    expect(state.asked).toEqual([]);
    expect(state.crops).toEqual([rect(300, 300, 60, 30)]);
    expect(state.hidden).toEqual([]);
  });

  it("is refused when a window opened under the overlay", async () => {
    const { state, capture } = desk();
    state.picks = async () => {
      state.windows.unshift(win("mail", rect(310, 310, 50, 50)));
      return { displayId: "1", rect: rect(200, 200, 40, 20), scale: 1.5 };
    };
    expect(await capture.pick()).toEqual({ ok: false, refused: "GEOMETRY_CHANGED" });
  });

  it.each([
    ["stops", async () => undefined, "STOPPED"],
    ["cannot be shown the overlay", async () => ({ refused: "OVERLAY_UNAVAILABLE" }), "OVERLAY_UNAVAILABLE"],
  ])("takes nothing when the person %s", async (_name, picks, refused) => {
    const { state, capture } = desk();
    state.picks = picks;
    expect(await capture.pick()).toEqual({ ok: false, refused });
    expect(state.pictures).toEqual([]);
    expect(state.hidden).toEqual([]);
  });

  it("ends with the reason when a display is unplugged while it is drawn", async () => {
    const { state, capture } = desk();
    state.picks = (signal) => new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve(undefined));
      capture.stop("GEOMETRY_CHANGED");
    });
    expect(await capture.pick()).toEqual({ ok: false, refused: "GEOMETRY_CHANGED" });
  });
});
