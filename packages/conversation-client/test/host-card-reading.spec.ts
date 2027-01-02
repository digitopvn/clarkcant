import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { watchCardReading } from "../src/host-card-reading.ts";
import type { Area } from "../src/host-question-place.ts";

/**
 * When a card's answer is taken to have been read, and where a card that does not fit is put.
 *
 * The browser journey (`stage-host-cards.spec.ts`) draws real cards; this covers the rule itself, with a page made of
 * as little as the rule reads: a window, what the card scrolls in, the card and a button near its end.
 */

const WIDTH = 400;
const CARD_HEIGHT = 320;
const BUTTON_AT = 270;

/** The room the card scrolls in, from the top of the window. */
let room: number;
let scrolled: number;
/** How far below the start of what scrolls the card begins. */
const ABOVE = 60;

const port = {
  parentElement: null,
  get clientHeight() {
    return room;
  },
  scrollHeight: 2_000,
  get scrollTop() {
    return scrolled;
  },
  set scrollTop(value: number) {
    scrolled = Math.max(0, value);
  },
  getBoundingClientRect: (): Area => ({ left: 0, top: 0, right: WIDTH, bottom: room }),
};

const cardTop = (): number => ABOVE - scrolled;
const card = {
  parentElement: port,
  getAttribute: (name: string): string | null => (name === "data-approval-id" ? "a1" : null),
  offsetWidth: WIDTH,
  checkVisibility: () => true,
  contains: () => true,
  closest: () => null,
  getBoundingClientRect: (): Area & { height: number } => ({ left: 0, top: cardTop(), right: WIDTH, bottom: cardTop() + CARD_HEIGHT, height: CARD_HEIGHT }),
};
const button = {
  closest: () => card,
  getBoundingClientRect: (): Area => ({ left: 20, top: cardTop() + BUTTON_AT, right: 120, bottom: cardTop() + BUTTON_AT + 32 }),
} as unknown as Element;

beforeEach(() => {
  vi.useFakeTimers();
  room = 600;
  scrolled = 0;
  vi.stubGlobal("window", { innerWidth: WIDTH, innerHeight: 600 });
  vi.stubGlobal("document", { visibilityState: "visible", elementFromPoint: () => null });
  vi.stubGlobal("getComputedStyle", (element: unknown) => {
    const overflow = element === port ? "auto" : "visible";
    return { overflowX: overflow, overflowY: overflow };
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("reading a card before answering it", () => {
  it("takes a card that is wholly on screen as read at once", () => {
    expect(watchCardReading().read(button)).toBe(true);
  });

  it("does not take a card as read while only a strip of it shows", () => {
    room = ABOVE + 40;
    expect(watchCardReading().read(button)).toBe(false);
  });

  it("does not take the end of a card as read when its start was never on screen", () => {
    room = 180;
    scrolled = ABOVE + CARD_HEIGHT - room;
    expect(watchCardReading().read(button)).toBe(false);
  });

  it("takes a card scrolled through from its start as read", () => {
    room = 180;
    const reading = watchCardReading();
    scrolled = ABOVE;
    expect(reading.read(button)).toBe(false);
    scrolled = ABOVE + CARD_HEIGHT - room;
    expect(reading.read(button)).toBe(true);
  });

  it("has nothing to be read for a button outside a host card", () => {
    const alone = { closest: () => null } as unknown as Element;
    expect(watchCardReading().read(alone)).toBe(true);
  });
});

describe("where a waiting card is put", () => {
  it("shows a card that does not fit from its start", () => {
    room = 180;
    // Followed to the end of the conversation, as a new message leaves it.
    scrolled = ABOVE + CARD_HEIGHT - room;
    watchCardReading().place(button);
    expect(cardTop()).toBeGreaterThanOrEqual(0);
    expect(cardTop()).toBeLessThan(20);
  });

  it("brings the whole of a card that fits into its room", () => {
    room = 360;
    scrolled = 0;
    watchCardReading().place(button);
    expect(cardTop()).toBeGreaterThanOrEqual(0);
    expect(cardTop() + CARD_HEIGHT).toBeLessThanOrEqual(room);
  });

  it("does not move a card because the room it is in changed height, as a widget's frame can make it", () => {
    room = 600;
    const reading = watchCardReading();
    reading.place(button);
    vi.advanceTimersByTime(2_000);
    room = 180;
    scrolled = ABOVE + CARD_HEIGHT - room;
    reading.place(button);
    expect(scrolled).toBe(ABOVE + CARD_HEIGHT - room);
  });

  it("leaves a person who has scrolled since where they are", () => {
    room = 180;
    const reading = watchCardReading();
    reading.place(button);
    vi.advanceTimersByTime(50);
    reading.acted();
    scrolled = ABOVE + CARD_HEIGHT - room;
    reading.place(button);
    expect(scrolled).toBe(ABOVE + CARD_HEIGHT - room);
  });
});
