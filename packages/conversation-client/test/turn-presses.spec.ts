import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { watchPresses, type Press } from "../src/workspace/turn-presses.ts";

/** Which movements of a hand point at a thing while its owner speaks, and which are only a hand moving. */

/** As much of an element as is asked about here: its own attributes, and that it is inside nothing. */
class OnThePage {
  attributes: Record<string, string>;
  constructor(attributes: Record<string, string>) {
    this.attributes = attributes;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  closest(selector: string): OnThePage | null {
    return Object.keys(this.attributes).some((name) => selector.includes(`[${name}]`)) ? this : null;
  }
  parentElement = null;
  textContent = "";
}
const menu = new OnThePage({ "data-phone-thing": "sitem_menu", "data-semantic-label": "Thực đơn", "data-item-revision": "4" });
const budget = new OnThePage({ "data-canvas-item": "sitem_budget", "aria-label": "Ngân sách" });

type Hand = { pointerId?: number; isPrimary?: boolean; pointerType?: "mouse" | "touch" | "pen"; x?: number; y?: number; at: number; on?: OnThePage; isTrusted?: boolean };
let hands: Map<string, (event: object) => void>;
let heard: Press[];
let stop: () => void;
const hand = (name: string, { pointerId = 1, isPrimary = true, pointerType = "touch", x = 100, y = 100, at, on = menu, isTrusted = true }: Hand): void =>
  hands.get(name)?.({ isTrusted, button: 0, pointerId, isPrimary, pointerType, clientX: x, clientY: y, timeStamp: at, target: on });

beforeEach(() => {
  vi.stubGlobal("Element", OnThePage);
  hands = new Map();
  heard = [];
  const page = {
    addEventListener: (name: string, listener: (event: object) => void) => hands.set(name, listener),
    removeEventListener: (name: string) => hands.delete(name),
  };
  stop = watchPresses((press) => heard.push(press), page as unknown as Document);
});
afterEach(() => vi.unstubAllGlobals());

describe("a finger that points", () => {
  it("is a tap, at the moment it touched, on a phone's row as on the canvas", () => {
    hand("pointerdown", { at: 1_000 });
    hand("pointerup", { at: 1_120, x: 104, y: 97 });
    hand("pointerdown", { at: 2_000, on: budget });
    hand("pointerup", { at: 2_090, on: budget });
    expect(heard).toEqual([{ ref: "item:sitem_menu", label: "Thực đơn", at: 1_000 }, { ref: "item:sitem_budget", label: "Ngân sách", at: 2_000 }]);
  });

  it("is not one that scrolls, whether the browser takes it over or it comes back to where it began", () => {
    hand("pointerdown", { at: 1_000 });
    hand("pointercancel", { at: 1_060 });
    hand("pointerup", { at: 1_200 });
    hand("pointerdown", { at: 2_000 });
    hand("pointermove", { at: 2_050, y: 160 });
    hand("pointermove", { at: 2_100, y: 101 });
    hand("pointerup", { at: 2_150, y: 100 });
    expect(heard).toEqual([]);
  });

  it("is not one that stops a list still gliding, and what glides somewhere else does not matter", () => {
    hand("scroll", { at: 1_000 });
    hand("pointerdown", { at: 990 });
    hand("pointerup", { at: 1_060 });
    hand("scroll", { at: 1_500 });
    hand("pointerdown", { at: 1_530 });
    hand("pointerup", { at: 1_600 });
    expect(heard).toEqual([]);
    hand("scroll", { at: 2_000, on: budget });
    hand("pointerdown", { at: 2_010 });
    hand("pointerup", { at: 2_080 });
    hand("scroll", { at: 3_000 });
    hand("pointerdown", { at: 3_010, pointerType: "mouse" });
    hand("pointerup", { at: 3_080, pointerType: "mouse" });
    hand("pointerdown", { at: 3_400 });
    hand("pointerup", { at: 3_480 });
    expect(heard.map(({ at }) => at)).toEqual([2_010, 3_010, 3_400]);
  });

  it("is not one that is held down, which asks for a menu, while a mouse button may be held as long as anyone likes", () => {
    hand("pointerdown", { at: 1_000 });
    hand("pointerup", { at: 1_500 });
    hand("pointerdown", { at: 2_000, pointerType: "pen" });
    hand("pointerup", { at: 2_800, pointerType: "pen" });
    expect(heard).toEqual([]);
    hand("pointerdown", { at: 3_000, pointerType: "mouse" });
    hand("pointerup", { at: 4_500, pointerType: "mouse" });
    expect(heard.map(({ at }) => at)).toEqual([3_000]);
  });

  it("is not one of two that zoom, in whichever order they leave, and the next tap counts again", () => {
    hand("pointerdown", { at: 1_000, pointerId: 1 });
    hand("pointerdown", { at: 1_030, pointerId: 2, isPrimary: false, on: budget });
    hand("pointerup", { at: 1_100, pointerId: 1 });
    hand("pointerdown", { at: 1_150, pointerId: 3, isPrimary: false });
    hand("pointerup", { at: 1_200, pointerId: 3 });
    hand("pointerup", { at: 1_250, pointerId: 2, on: budget });
    expect(heard).toEqual([]);
    hand("pointerdown", { at: 2_000, pointerId: 4 });
    hand("pointerup", { at: 2_080, pointerId: 4 });
    expect(heard).toHaveLength(1);
  });

  it("is a person's, and is heard only until the microphone is off", () => {
    hand("pointerdown", { at: 1_000, isTrusted: false });
    hand("pointerup", { at: 1_050, isTrusted: false });
    expect(heard).toEqual([]);
    stop();
    expect(hands.size).toBe(0);
  });
});
