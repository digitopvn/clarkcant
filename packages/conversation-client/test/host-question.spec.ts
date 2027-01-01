import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { placeQuestion, type Area } from "../src/host-question-place.ts";
import { forgetPresses, notePress, pressAnswers, pressesSettled, QUESTION_READING_MS } from "../src/host-question.tsx";

/** Where the host's question about a widget goes, and which presses answer it. */

const PHONE = { width: 390, height: 844 };
const QUESTION = { width: 366, height: 180 };

const under = (place: { left: number; top: number }, area: Area): boolean =>
  place.left < area.right && place.left + QUESTION.width > area.left && place.top < area.bottom && place.top + QUESTION.height > area.top;

describe("the place of a question", () => {
  it("is just below the widget when there is room", () => {
    const frame = { left: 20, top: 100, right: 370, bottom: 300 };
    expect(placeQuestion(QUESTION, PHONE, [frame])).toMatchObject({ top: 308, from: "top", covers: false });
  });

  it("is above a widget that stands at the bottom", () => {
    const frame = { left: 20, top: 500, right: 370, bottom: 800 };
    const place = placeQuestion(QUESTION, PHONE, [frame]);
    expect(place.covers).toBe(false);
    expect(under(place, frame)).toBe(false);
  });

  it("stays clear of where the widget stood before it shrank", () => {
    const before = { left: 20, top: 100, right: 370, bottom: 400 };
    const after = { left: 20, top: 100, right: 370, bottom: 180 };
    const place = placeQuestion(QUESTION, PHONE, [before, after]);
    expect(place.covers).toBe(false);
    expect(under(place, before)).toBe(false);
  });

  it("gives up the newest place first when the widget grows over the window, and says it covers", () => {
    const before = { left: 20, top: 100, right: 370, bottom: 300 };
    const grown = { left: 0, top: 0, right: 390, bottom: 844 };
    const place = placeQuestion(QUESTION, PHONE, [before, grown]);
    expect(place.covers).toBe(true);
    expect(under(place, before)).toBe(false);
  });

  it("leaves other widgets uncovered when there is room", () => {
    const frame = { left: 20, top: 100, right: 370, bottom: 300 };
    const other = { left: 12, top: 308, right: 378, bottom: 488 };
    expect(under(placeQuestion(QUESTION, PHONE, [frame], [other]), other)).toBe(false);
  });
});

describe("a press that answers a question", () => {
  const button = {};
  const on = button as unknown as Node;
  const answers = (readyAt: number | undefined): boolean => pressAnswers({ contains: (node) => node === on }, readyAt);
  const press = (type = "pointerdown", key?: string): void => notePress({ type, target: on, ...(key === undefined ? {} : { key }) });
  const wait = (ms: number): void => void vi.advanceTimersByTime(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    forgetPresses();
  });
  afterEach(() => vi.useRealTimers());

  it("stands alone and was made after the question was read", () => {
    const readyAt = Date.now();
    wait(10);
    press();
    expect(answers(readyAt)).toBe(true);
    // One press answers once.
    expect(answers(readyAt)).toBe(false);
  });

  it("is not one of a quick run, however long the question has stood", () => {
    const readyAt = Date.now();
    press();
    for (let at = 0; at < 12; at += 1) {
      wait(180);
      press(at % 2 === 0 ? "pointerdown" : "keydown", "Enter");
      expect(answers(readyAt)).toBe(false);
    }
    wait(QUESTION_READING_MS);
    press("keydown", " ");
    expect(answers(readyAt)).toBe(true);
  });

  it("did not start before the question was read", () => {
    press();
    wait(50);
    expect(answers(Date.now())).toBe(false);
  });

  it("is none while the question is still being read", () => {
    press();
    expect(answers(undefined)).toBe(false);
  });

  it("may come from assistive technology, with no press of its own, unless something was just pressed", () => {
    const readyAt = Date.now();
    expect(answers(readyAt)).toBe(true);
    notePress({ type: "pointerdown", target: null });
    wait(200);
    expect(answers(readyAt)).toBe(false);
    wait(QUESTION_READING_MS);
    expect(answers(readyAt)).toBe(true);
  });

  it("keeps a button saying it is waiting until a press would stand alone again", () => {
    expect(pressesSettled()).toBe(true);
    press();
    for (let at = 0; at < 12; at += 1) {
      wait(700);
      expect(pressesSettled()).toBe(false);
      press();
    }
    wait(QUESTION_READING_MS - 1);
    expect(pressesSettled()).toBe(false);
    wait(1);
    expect(pressesSettled()).toBe(true);
  });

  it("is not spoiled by moving between controls", () => {
    const readyAt = Date.now();
    press("keydown", "Tab");
    wait(10);
    press("keydown", "Enter");
    expect(answers(readyAt)).toBe(true);
  });
});
