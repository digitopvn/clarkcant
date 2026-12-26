import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Area } from "../src/host-question-place.ts";

/**
 * Which of the host's buttons in the page wait before they answer, and which presses count on them.
 *
 * The browser journey (`widget-approval-attack.spec.ts`) drives a real widget; this covers the rule itself, with a page
 * made of as little as the rule reads.
 */

type Listener = (event: unknown) => void;

/** Just enough of an element: a box, attributes, and the selectors the guard asks about. */
class FakeElement {
  parentElement = null;
  readonly attributes = new Map<string, string>();
  area: Area;
  is: readonly string[];
  constructor(...args: [Area, ...string[]]) {
    const [area, ...is] = args;
    this.area = area;
    this.is = is;
  }
  matches(selector: string): boolean {
    return this.is.some((mark) => selector.includes(mark));
  }
  closest(selector: string): FakeElement | null {
    // The button itself is the only thing a test presses, and a widget surface the only thing it stands in.
    return selector === "button" || this.matches(selector) ? this : null;
  }
  contains(node: unknown): boolean {
    return node === this;
  }
  getBoundingClientRect(): Area {
    return this.area;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
}

const box = (top: number, left = 20): Area => ({ left, top, right: left + 110, bottom: top + 32 });
const FRAME = { left: 0, top: 300, right: 700, bottom: 900 };
const HOST_BUTTON = '[data-owner="host"]';

let listeners: Map<string, Listener[]>;
let buttons: FakeElement[];
let stop: () => void;
let place: typeof import("../src/host-question-place.ts");

const fire = (type: string, event: object): void => {
  for (const listener of listeners.get(type) ?? []) listener({ type, ...event });
};
const wait = (ms: number): void => void vi.advanceTimersByTime(ms);
const press = (target: FakeElement, x = target.area.left + 5, y = target.area.top + 5): void =>
  fire("pointerdown", { target, clientX: x, clientY: y });

/** A press and its click; says whether the click reached the button. */
function click(button: FakeElement): boolean {
  press(button);
  let reached = true;
  fire("click", { target: button, preventDefault: () => (reached = false), stopPropagation: () => undefined });
  return reached;
}

const held = (button: FakeElement): boolean => button.getAttribute("aria-disabled") === "true";

function hostButton(area: Area, ...also: string[]): FakeElement {
  const button = new FakeElement(area, HOST_BUTTON, ...also);
  buttons.push(button);
  return button;
}

/** A widget frame standing on FRAME, seen once, as a mounted frame is. */
const frameStands = (): void => place.noteFootprint(new FakeElement(FRAME) as unknown as Element);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  listeners = new Map();
  buttons = [];
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("window", {
    innerWidth: 1200,
    innerHeight: 900,
    addEventListener: (type: string, listener: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    removeEventListener: (type: string, listener: Listener) =>
      listeners.set(type, (listeners.get(type) ?? []).filter((other) => other !== listener)),
  });
  vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true, querySelectorAll: () => buttons });
  place = await import("../src/host-question-place.ts");
  const { guardPresses } = await import("../src/press-guard.ts");
  stop = guardPresses();
});

afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a host button with no widget about", () => {
  it("answers at once, and again, and is never held back", () => {
    const button = hostButton(box(400));
    wait(500);
    expect(held(button)).toBe(false);
    expect(click(button)).toBe(true);
    wait(100);
    expect(click(button)).toBe(true);
  });
});

describe("a host button standing where a widget frame has been", () => {
  it("waits to be read, takes no press from a run, and then answers one that stands alone", () => {
    frameStands();
    const button = hostButton(box(400));
    wait(100);
    expect(held(button)).toBe(true);
    for (let at = 0; at < 20; at += 1) {
      expect(click(button)).toBe(false);
      wait(180);
    }
    // Read long enough by now, and still marked, because a press would still be refused.
    expect(held(button)).toBe(true);
    expect(click(button)).toBe(false);
    wait(1_100);
    expect(held(button)).toBe(false);
    expect(click(button)).toBe(true);
  });

  it("never looks ready to somebody tapping steadily, and takes nothing from a run that outlasts the ground", () => {
    frameStands();
    const button = hostButton(box(400));
    wait(100);
    for (let tap = 0; tap < 20; tap += 1) {
      expect(held(button)).toBe(true);
      expect(click(button)).toBe(false);
      wait(700);
    }
    // Fourteen seconds on: where the frame stood is forgotten, and the run has not ended.
    expect(held(button)).toBe(true);
    wait(400);
    expect(held(button)).toBe(false);
    expect(click(button)).toBe(true);
  });

  it("starts over when it moves", () => {
    frameStands();
    const button = hostButton(box(400));
    wait(1_500);
    expect(held(button)).toBe(false);
    button.area = box(460);
    expect(click(button)).toBe(false);
    wait(100);
    expect(held(button)).toBe(true);
  });

  it("answers at once when it stands beside that ground", () => {
    frameStands();
    const button = hostButton(box(100));
    wait(100);
    expect(held(button)).toBe(false);
    expect(click(button)).toBe(true);
  });

  it("answers at once again once the frame is long gone from there", () => {
    frameStands();
    const button = hostButton(box(400));
    wait(place.REMEMBERED_MS + 200);
    expect(held(button)).toBe(false);
    expect(click(button)).toBe(true);
  });

  it("never makes Stop wait", () => {
    frameStands();
    const button = hostButton(box(400), "[data-task-stop]");
    wait(100);
    expect(held(button)).toBe(false);
    expect(click(button)).toBe(true);
  });

  it("holds a download that is marked on the button itself", () => {
    frameStands();
    const button = new FakeElement(box(400), "button[data-press-guard]");
    buttons.push(button);
    wait(100);
    expect(held(button)).toBe(true);
    expect(click(button)).toBe(false);
    wait(1_200);
    expect(click(button)).toBe(true);
  });

  it("marks a held button again when a redraw writes over the mark, and gives back what the card had said", () => {
    frameStands();
    const button = hostButton(box(400));
    button.setAttribute("aria-disabled", "false");
    wait(100);
    button.setAttribute("aria-disabled", "false");
    wait(100);
    expect(held(button)).toBe(true);
    wait(1_200);
    expect(button.getAttribute("aria-disabled")).toBe("false");
  });

  it("leaves a button the card itself has turned off as it is", () => {
    frameStands();
    const button = hostButton(box(400));
    button.setAttribute("aria-disabled", "true");
    wait(2_000);
    expect(button.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("a button that replaces or throws away somebody's words", () => {
  const CHOICE = "button[data-press-deliberate]";
  const choice = (): FakeElement => {
    const button = new FakeElement(box(400), CHOICE);
    buttons.push(button);
    return button;
  };

  it("waits with no widget anywhere, refuses a second press meant for what it replaced, and takes a deliberate one", () => {
    const button = choice();
    wait(400);
    expect(held(button)).toBe(true);
    expect(click(button)).toBe(false);
    wait(400);
    expect(click(button)).toBe(false);
    wait(1_100);
    expect(held(button)).toBe(false);
    expect(click(button)).toBe(true);
  });

  it("starts its reading time again each time the button becomes this choice", () => {
    const button = choice();
    wait(1_500);
    expect(held(button)).toBe(false);
    button.is = [];
    wait(1_500);
    button.is = [CHOICE];
    expect(click(button)).toBe(false);
    wait(100);
    expect(held(button)).toBe(true);
  });

  it("is let go as soon as the button stops being this choice", () => {
    const button = choice();
    wait(100);
    expect(held(button)).toBe(true);
    button.is = [];
    wait(100);
    expect(held(button)).toBe(false);
    expect(click(button)).toBe(true);
  });
});

describe("a host button that arrives where the person pressed on a widget", () => {
  const surface = (): FakeElement => new FakeElement(box(400), "[data-widget-instance]");

  it("takes only a press that stands alone", () => {
    press(surface(), 40, 410);
    wait(200);
    const button = hostButton(box(400));
    wait(100);
    expect(held(button)).toBe(true);
    expect(click(button)).toBe(false);
    wait(1_200);
    expect(click(button)).toBe(true);
  });

  it("is not the one that arrives somewhere else", () => {
    press(surface(), 600, 120);
    const button = hostButton(box(400));
    wait(100);
    expect(held(button)).toBe(false);
    expect(click(button)).toBe(true);
  });

  it("is not one whose own press was on a host card drawn inside a widget's place", () => {
    const button = hostButton(box(400), "[data-widget-instance]");
    wait(100);
    expect(click(button)).toBe(true);
    wait(100);
    expect(held(button)).toBe(false);
  });

  it("is not one the person pressed elsewhere in the page", () => {
    press(new FakeElement(box(400)), 40, 410);
    const button = hostButton(box(400));
    wait(100);
    expect(click(button)).toBe(true);
  });
});
