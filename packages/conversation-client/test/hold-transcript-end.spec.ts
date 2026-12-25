import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { holdTranscriptEnd } from "../src/hold-transcript-end.ts";

/** A scroller with the few things the hold reads and writes, its rows measured by setting `scrollHeight`. */
function fakeScroller() {
  const node = {
    scrollTop: 0,
    scrollHeight: 2000,
    clientHeight: 400,
    live: false,
    scrollTo(options: ScrollToOptions): void {
      node.scrollTop = Math.min(Math.max(options.top ?? node.scrollTop, 0), node.scrollHeight - node.clientHeight);
    },
    querySelector: (): object | null => (node.live ? {} : null),
    addEventListener: (): void => {},
    removeEventListener: (): void => {},
  };
  return node;
}

let frames: FrameRequestCallback[] = [];

/** One animation frame: what the hold asked to do next. */
function frame(): void {
  const due = frames;
  frames = [];
  for (const callback of due) callback(0);
}

describe("holding the newest message while rows settle", () => {
  beforeEach(() => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", () => {
      frames = [];
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const held = (node: ReturnType<typeof fakeScroller>) => {
    holdTranscriptEnd(node as unknown as HTMLElement);
    frame();
    return node;
  };

  it("follows the end as rows measure taller", () => {
    const node = held(fakeScroller());
    node.scrollHeight = 2600;
    frame();
    expect(node.scrollTop).toBe(2200);
  });

  it("keeps going when rows above shrink and rows below grow in one layout", () => {
    const node = held(fakeScroller());
    // Pulled up by the shrink above, and short of the end by the growth below: nobody took the view there.
    node.scrollTop -= 90;
    node.scrollHeight += 97;
    frame();
    expect(node.scrollTop).toBe(node.scrollHeight - node.clientHeight);
  });

  it("lets go once something scrolls the view up while nothing is being laid out", () => {
    const node = held(fakeScroller());
    node.scrollTop -= 90;
    frame();
    expect(node.scrollTop).toBe(1510);
    expect(frames).toHaveLength(0);
  });

  it("lets go once something takes the view more than a screen up while rows settle", () => {
    const node = held(fakeScroller());
    node.scrollTop = 0;
    node.scrollHeight = 2100;
    frame();
    expect(node.scrollTop).toBe(0);
    expect(frames).toHaveLength(0);
  });

  it("lets go once a reply starts being written, which the transcript follows itself", () => {
    const node = held(fakeScroller());
    node.live = true;
    node.scrollHeight = 2800;
    frame();
    expect(node.scrollTop).toBe(1600);
    expect(frames).toHaveLength(0);
  });

  it("stops once the height stays the same", () => {
    const node = held(fakeScroller());
    for (let index = 0; index < 20 && frames.length > 0; index += 1) frame();
    expect(frames).toHaveLength(0);
    expect(node.scrollTop).toBe(1600);
  });
});
