import { describe, expect, it, vi } from "vitest";

import { createMediaFocus } from "../src/media-focus.ts";

/** One holder of this page's microphone: a talk takes it, a microphone check never interrupts a talk. */

describe("the page's microphone", () => {
  it("is taken by a talk from a running check, which is told to stop", () => {
    const focus = createMediaFocus();
    const stopCheck = vi.fn();
    const check = focus.takeMicrophone({ owner: "other-widget", stop: stopCheck });
    expect(focus.state().microphoneOwner).toBe("other-widget");

    const talk = focus.takeMicrophone({ owner: "assistant-voice", stop: vi.fn() });
    expect(talk.ok).toBe(true);
    expect(stopCheck).toHaveBeenCalledOnce();
    expect(focus.state().microphoneOwner).toBe("assistant-voice");

    // The check's own release, made while it stops, leaves the talk holding it.
    if (check.ok) check.release();
    expect(focus.state().microphoneOwner).toBe("assistant-voice");
  });

  it("refuses a check while a talk holds it, and names the holder", () => {
    const focus = createMediaFocus();
    const stopTalk = vi.fn();
    const talk = focus.takeMicrophone({ owner: "assistant-voice", stop: stopTalk });

    expect(focus.takeMicrophone({ owner: "other-widget", stop: vi.fn() })).toEqual({ ok: false, heldBy: "assistant-voice" });
    expect(stopTalk).not.toHaveBeenCalled();

    if (talk.ok) talk.release();
    expect(focus.state().microphoneOwner).toBeUndefined();
    expect(focus.takeMicrophone({ owner: "other-widget", stop: vi.fn() }).ok).toBe(true);
  });

  it("gives a second talk the microphone and stops the first", () => {
    const focus = createMediaFocus();
    const stopFirst = vi.fn();
    focus.takeMicrophone({ owner: "assistant-voice", stop: stopFirst });
    expect(focus.takeMicrophone({ owner: "assistant-voice", stop: vi.fn() }).ok).toBe(true);
    expect(stopFirst).toHaveBeenCalledOnce();
  });
});
