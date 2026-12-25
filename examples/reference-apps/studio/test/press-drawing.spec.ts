import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pressAwareDrawing } from "../widgets/shared/ui.js";

/** A window as far as press-aware drawing knows one: events it can be told of. */
let events: EventTarget;

beforeEach(() => {
  vi.useFakeTimers();
  events = new EventTarget();
  vi.stubGlobal("window", events);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const send = (type: string): boolean => events.dispatchEvent(new Event(type));

describe("drawing around a press", () => {
  it("waits for the click, which a touch sends after the pointer is up and its field has committed", () => {
    const draw = vi.fn();
    const drawing = pressAwareDrawing(draw);
    send("pointerdown");
    send("pointerup");
    vi.advanceTimersByTime(20);
    drawing.afterPress();
    expect(draw).not.toHaveBeenCalled();
    send("click");
    vi.advanceTimersByTime(1);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("draws after a release that brings no click", () => {
    const draw = vi.fn();
    const drawing = pressAwareDrawing(draw);
    send("pointerdown");
    drawing.afterPress();
    send("pointerup");
    vi.advanceTimersByTime(500);
    expect(draw).toHaveBeenCalledTimes(1);
  });
});
