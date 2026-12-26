import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ACTIVATION_LIFESPAN_MS,
  freshFramePress,
  type PressEvidence,
  pressedInFrame,
  pressIdentity,
  pressRecheckDelay,
  takePress,
} from "../src/frame-press.ts";

/** What the page saw when a frame's message arrived. The frame's own input is invisible to it. */

function evidence(overrides: Partial<PressEvidence> = {}): PressEvidence {
  return {
    activated: true,
    focused: true,
    now: 60_000,
    lastInput: undefined,
    lastDownAt: Number.NEGATIVE_INFINITY,
    enteredAt: undefined,
    placedAt: Number.NEGATIVE_INFINITY,
    frameHeldAt: Number.NEGATIVE_INFINITY,
    focusNeedsPress: true,
    ...overrides,
  };
}

/** The person pressed on the page at `down`, then focus left for the frame at `entered`. */
function afterPageInput(down: number, entered: number | undefined, extra: Partial<PressEvidence> = {}): PressEvidence {
  return evidence({ lastInput: { at: down, key: false }, lastDownAt: down, enteredAt: entered, ...extra });
}

describe("a press inside a widget's frame", () => {
  it("needs a counted activation and focus in that frame", () => {
    expect(pressedInFrame(evidence())).toBe(true);
    expect(pressedInFrame(evidence({ activated: false }))).toBe(false);
    expect(pressedInFrame(evidence({ focused: false }))).toBe(false);
  });

  it("counts an activation the page's own older input cannot account for", () => {
    const at = 60_000 - ACTIVATION_LIFESPAN_MS;
    expect(pressedInFrame(evidence({ lastInput: { at, key: false }, lastDownAt: at }))).toBe(true);
  });

  it("counts a recent activation only when the person then moved into the frame by pointer", () => {
    expect(pressedInFrame(afterPageInput(59_000, 59_500))).toBe(true);
    // Focus never entered this frame after that press, or entered before it: the activation is the page's own.
    expect(pressedInFrame(afterPageInput(59_000, undefined))).toBe(false);
    expect(pressedInFrame(afterPageInput(59_000, 58_000))).toBe(false);
  });

  it("does not count focus the page put there itself, or a key on the page", () => {
    expect(pressedInFrame(afterPageInput(59_000, 59_500, { placedAt: 59_400 }))).toBe(false);
    expect(pressedInFrame(afterPageInput(59_000, 59_500, { lastInput: { at: 59_000, key: true } }))).toBe(false);
  });

  it("does not count at once when a frame could have taken focus back by itself", () => {
    // A frame had focus as the person pressed on the page, or just before: its script may have moved focus back.
    expect(pressedInFrame(afterPageInput(59_000, 59_500, { frameHeldAt: 59_000 }))).toBe(false);
    expect(pressedInFrame(afterPageInput(59_000, 59_500, { frameHeldAt: 59_001 - ACTIVATION_LIFESPAN_MS }))).toBe(false);
    expect(pressedInFrame(afterPageInput(59_000, 59_500, { frameHeldAt: 59_000 - ACTIVATION_LIFESPAN_MS }))).toBe(true);
    // A browser not known to stop a frame taking focus without a press in it.
    expect(pressedInFrame(afterPageInput(59_000, 59_500, { focusNeedsPress: false }))).toBe(false);
  });

  it("asks again once the page's own activation has lapsed, when only that is in the way", () => {
    // A key on the page, then focus in the frame: a count still standing after the lifespan can only be the frame's.
    const keyboard = afterPageInput(59_000, 59_500, { lastInput: { at: 59_000, key: true } });
    expect(pressRecheckDelay(keyboard)).toBeGreaterThan(59_000 + ACTIVATION_LIFESPAN_MS - keyboard.now);
    expect(pressRecheckDelay(evidence())).toBeUndefined();
    expect(pressRecheckDelay(afterPageInput(59_000, 59_500, { activated: false }))).toBeUndefined();
    expect(pressRecheckDelay(afterPageInput(59_000, undefined, { focused: false }))).toBeUndefined();
  });

  it("names one press once, and a later one anew only when the earlier activation has lapsed", () => {
    const first = pressIdentity(100_000);
    expect(pressIdentity(100_000 + ACTIVATION_LIFESPAN_MS - 1)).toBe(first);
    const next = pressIdentity(100_000 + ACTIVATION_LIFESPAN_MS + 100);
    expect(next).not.toBe(first);
    expect(next.length).toBeLessThanOrEqual(64);
  });

  it("is never counted without a frame", async () => {
    expect(await freshFramePress(null)).toBeUndefined();
  });
});

describe("a second write soon after the first", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A page with focus in `frame` and no input of its own, on which the browser counts an activation while `pressed`. */
  function page(): { frame: HTMLIFrameElement; pressed: { active: boolean } } {
    const frame = {} as HTMLIFrameElement;
    const pressed = { active: true };
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    vi.stubGlobal("document", { activeElement: frame });
    vi.stubGlobal("navigator", {
      userAgent: "Chrome/1",
      userActivation: {
        get isActive() {
          return pressed.active;
        },
      },
    });
    return { frame, pressed };
  }

  it("waits out the first press, and takes a new name for a press still counted then", async () => {
    const { frame } = page();
    vi.advanceTimersByTime(1_000_000);
    const first = await freshFramePress(frame);
    expect(await takePress(frame, first)).toBe(first);
    const second = takePress(frame, first);
    await vi.advanceTimersByTimeAsync(ACTIVATION_LIFESPAN_MS + 100);
    expect(await second).not.toBe(first);
  });

  it("keeps the used name when no press is counted once the first has lapsed", async () => {
    const { frame, pressed } = page();
    vi.advanceTimersByTime(2_000_000);
    const first = await freshFramePress(frame);
    expect(await takePress(frame, first)).toBe(first);
    const second = takePress(frame, first);
    pressed.active = false;
    await vi.advanceTimersByTimeAsync(ACTIVATION_LIFESPAN_MS + 100);
    expect(await second).toBe(first);
    expect(await takePress(frame, undefined)).toBeUndefined();
  });
});
