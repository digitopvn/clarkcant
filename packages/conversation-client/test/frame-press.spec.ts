import { describe, expect, it } from "vitest";

import {
  ACTIVATION_LIFESPAN_MS,
  freshFramePress,
  type PressEvidence,
  pressedInFrame,
  pressRecheckDelay,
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

  it("asks again once the page's own activation has lapsed, when only that is in the way", () => {
    // A key on the page, then focus in the frame: a count still standing after the lifespan can only be the frame's.
    const keyboard = afterPageInput(59_000, 59_500, { lastInput: { at: 59_000, key: true } });
    expect(pressRecheckDelay(keyboard)).toBeGreaterThan(59_000 + ACTIVATION_LIFESPAN_MS - keyboard.now);
    expect(pressRecheckDelay(evidence())).toBeUndefined();
    expect(pressRecheckDelay(afterPageInput(59_000, 59_500, { activated: false }))).toBeUndefined();
    expect(pressRecheckDelay(afterPageInput(59_000, undefined, { focused: false }))).toBeUndefined();
  });

  it("is never true without a frame", async () => {
    expect(await freshFramePress(null)).toBe(false);
  });
});
