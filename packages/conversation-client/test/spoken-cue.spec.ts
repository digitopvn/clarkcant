import { describe, expect, it } from "vitest";

import { createSpokenCue } from "../src/inbox/spoken-cue.ts";

/** A fixture voice: what would have been said is counted, and nothing is heard. */
function fixture() {
  const state = { said: 0, hushed: 0, talking: false, elsewhere: false, away: false, later: [] as (() => void)[] };
  const cue = createSpokenCue({
    say: () => {
      state.said += 1;
      return true;
    },
    hush: () => void (state.hushed += 1),
    talkingHere: () => state.talking,
    talkingElsewhere: () => Promise.resolve(state.elsewhere),
    away: () => state.away,
    later: (run) => {
      state.later.push(run);
      return () => undefined;
    },
  });
  return { state, cue };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the spoken delivery cue", () => {
  it("is said at once when nobody is talking", async () => {
    const { state, cue } = fixture();
    cue.cue();
    await settled();
    expect(state.said).toBe(1);
  });

  it("waits while the person talks and is said once when they stop", async () => {
    const { state, cue } = fixture();
    state.talking = true;
    cue.cue();
    cue.cue();
    cue.changed();
    await settled();
    expect(state).toMatchObject({ said: 0, hushed: 1 });
    state.talking = false;
    cue.changed();
    await settled();
    expect(state.said).toBe(1);
    cue.changed();
    await settled();
    expect(state.said).toBe(1);
  });

  it("waits for a talk on another screen", async () => {
    const { state, cue } = fixture();
    state.elsewhere = true;
    cue.cue();
    await settled();
    expect(state.said).toBe(0);
    state.elsewhere = false;
    state.later.at(-1)?.();
    await settled();
    expect(state.said).toBe(1);
  });

  it("drops the cue on a computer the person has left, and says nothing after it is stopped", async () => {
    const { state, cue } = fixture();
    state.away = true;
    cue.cue();
    await settled();
    state.away = false;
    cue.changed();
    await settled();
    expect(state.said).toBe(0);
    cue.stop();
    cue.cue();
    await settled();
    expect(state.said).toBe(0);
  });
});
