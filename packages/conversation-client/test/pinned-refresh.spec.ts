import { describe, expect, it } from "vitest";

import type { PinRefreshAnswer } from "@clarkcant/contracts";

import { startPinnedRefresh } from "../src/pinned-refresh.ts";

/** A pinned view asks before each read, waits as long as the node says, and asks for nothing while the page is hidden. */

function harness(answers: (PinRefreshAnswer | Error)[]) {
  const seen = { asks: 0, reads: 0, delays: [] as number[] };
  let due: (() => void) | undefined;
  let shown: (() => void) | undefined;
  const page = { visible: true };
  const stop = startPinnedRefresh({
    ask: async () => {
      const answer = answers[seen.asks++] ?? { allowed: false };
      if (answer instanceof Error) throw answer;
      return answer;
    },
    read: async () => {
      seen.reads += 1;
      return true;
    },
    visible: () => page.visible,
    onShown: (callback) => {
      shown = callback;
      return () => (shown = undefined);
    },
    schedule: (callback, delayMs) => {
      seen.delays.push(delayMs);
      due = callback;
      return () => (due = undefined);
    },
  });
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  };
  return {
    seen,
    page,
    stop,
    settle,
    scheduled: () => due !== undefined,
    async elapse() {
      const run = due;
      due = undefined;
      run?.();
      await settle();
    },
    async show() {
      page.visible = true;
      shown?.();
      await settle();
    },
  };
}

describe("refreshing a pinned view", () => {
  it("reads only when allowed, and waits as long as the node says", async () => {
    const view = harness([{ allowed: false, nextInMs: 5_000 }, { allowed: true, nextInMs: 900_000 }]);
    await view.settle();
    expect(view.seen).toEqual({ asks: 1, reads: 0, delays: [5_000] });
    await view.elapse();
    expect(view.seen).toEqual({ asks: 2, reads: 1, delays: [5_000, 900_000] });
  });

  it("asks for nothing while the page is hidden, and once when it is shown again", async () => {
    const view = harness([{ allowed: true, nextInMs: 900_000 }, { allowed: true, nextInMs: 900_000 }]);
    await view.settle();
    view.page.visible = false;
    await view.elapse();
    expect(view.seen.asks).toBe(1);
    await view.show();
    expect(view.seen.asks).toBe(2);
    expect(view.seen.reads).toBe(2);
  });

  it("stops asking once the grant is gone", async () => {
    const view = harness([{ allowed: false }]);
    await view.settle();
    expect(view.scheduled()).toBe(false);
  });

  it("waits a minute after the node could not be reached", async () => {
    const view = harness([new Error("offline")]);
    await view.settle();
    expect(view.seen).toEqual({ asks: 1, reads: 0, delays: [60_000] });
  });

  it("does nothing after it is stopped", async () => {
    const view = harness([{ allowed: true, nextInMs: 900_000 }]);
    await view.settle();
    view.stop();
    expect(view.scheduled()).toBe(false);
    await view.show();
    expect(view.seen.asks).toBe(1);
  });
});
