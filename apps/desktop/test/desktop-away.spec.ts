import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { desktopAwaySchema } from "../../../packages/contracts/src/desktop-context.ts";
import { watchAway } from "../src/desktop-away.mjs";

/** The system's own signals that nobody is at this computer, and what the page is told of them. */

function watched() {
  const monitor = new EventEmitter();
  const told: boolean[] = [];
  const stop = watchAway(monitor, (message) => told.push(desktopAwaySchema.parse(message).away));
  return { monitor, told, stop };
}

describe("a computer nobody is at", () => {
  it.each([
    ["lock-screen", "unlock-screen"],
    ["suspend", "resume"],
    ["user-did-resign-active", "user-did-become-active"],
  ])("is told to the page at %s, and again at %s", (left, back) => {
    const { monitor, told } = watched();
    monitor.emit(left);
    expect(told).toEqual([true]);
    monitor.emit(back);
    expect(told).toEqual([true, false]);
  });

  it("stays away while it is awake and still locked, whichever came first", () => {
    const { monitor, told } = watched();
    for (const event of ["suspend", "lock-screen", "resume"]) monitor.emit(event);
    expect(told.at(-1)).toBe(true);
    monitor.emit("unlock-screen");
    expect(told.at(-1)).toBe(false);
  });

  it("is not watched any more once the shell goes", () => {
    const { monitor, told, stop } = watched();
    stop();
    monitor.emit("lock-screen");
    expect(told).toEqual([]);
    expect(monitor.eventNames()).toEqual([]);
  });
});
