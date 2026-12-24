import { describe, expect, it, vi } from "vitest";

import { desktopIsAway, onDesktopAway } from "../src/desktop-away.ts";

/** What the page makes of the shell's word that nobody is at the computer. */

function shell() {
  const listeners = new Set<(payload: unknown) => void>();
  const scope = { clarkcant: { onAway: (callback: (payload: unknown) => void) => (listeners.add(callback), () => listeners.delete(callback)) } };
  return { scope, listeners, say: (payload: unknown) => listeners.forEach((listener) => listener(payload)) };
}

describe("a computer nobody is at", () => {
  it("stops what listens once each time the person leaves, and says nothing when they are back", () => {
    const { scope, say } = shell();
    const stop = vi.fn();
    onDesktopAway(stop, scope);
    say({ version: 1, away: true });
    say({ version: 1, away: true });
    expect([stop.mock.calls.length, desktopIsAway(scope)]).toEqual([1, true]);
    say({ version: 1, away: false });
    expect([stop.mock.calls.length, desktopIsAway(scope)]).toEqual([1, false]);
    say({ version: 1, away: true });
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("listens to the shell once, however many ask, and no longer tells one that left", () => {
    const { scope, listeners, say } = shell();
    const [stays, leaves] = [vi.fn(), vi.fn()];
    onDesktopAway(stays, scope);
    onDesktopAway(leaves, scope)();
    say({ version: 1, away: true });
    expect([listeners.size, stays.mock.calls.length, leaves.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it("stops at a message it cannot read, and does not take the computer for locked from then on", () => {
    const { scope, say } = shell();
    const stop = vi.fn();
    onDesktopAway(stop, scope);
    say({ version: 2, away: "locked" });
    expect([stop.mock.calls.length, desktopIsAway(scope)]).toEqual([1, false]);
  });

  it("is never claimed in a browser or by an older shell", () => {
    for (const scope of [{}, { clarkcant: { setCompactMode: () => undefined } }]) {
      const stop = vi.fn();
      onDesktopAway(stop, scope)();
      expect(desktopIsAway(scope)).toBe(false);
      expect(stop).not.toHaveBeenCalled();
    }
  });
});
