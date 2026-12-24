import { describe, expect, it } from "vitest";

import { SCREEN_LIMITS, type Instant, type OtherScreen, type ScreenAnswer, type ScreenReport, type WorkspaceClientId } from "@clarkcant/contracts";

import { createScreenLink, type ScreensApi } from "../src/workspace/handoff.ts";

/** One screen among several: what it says about itself, and how the talk moves from one to another. */

const AT = "2026-12-23T10:00:00.000Z" as Instant;
const other = (over: Partial<OtherScreen> = {}): OtherScreen => ({ shape: "desktop", attended: false, conversationId: null, voice: false, seenAt: AT, ...over });
const answer = (over: Partial<ScreenAnswer> = {}): ScreenAnswer => ({ v: 1, others: [], tells: false, movedTo: null, ...over });
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

function screen(voice = false) {
  const doing: Omit<ScreenReport, "v"> = { shape: "phone", attended: true, conversationId: null, voice, notifies: false };
  const timers: { run: () => void; ms: number }[] = [];
  const said: ScreenReport[] = [];
  const letGo: string[] = [];
  let next: () => Promise<ScreenAnswer> = () => Promise.resolve(answer());
  let taken: ScreenAnswer = answer();
  let left = 0;
  let clock = 0;
  const api: ScreensApi = {
    report: (_, report) => {
      said.push(report);
      return next();
    },
    takeOver: () => Promise.resolve(taken),
    leave: () => {
      left += 1;
      return Promise.resolve();
    },
  };
  const link = createScreenLink({
    api, clientId: "client_1" as WorkspaceClientId, read: () => doing, hidden: () => false, onLetGo: (to) => letGo.push(to), now: () => clock,
    setTimer: (run, ms) => timers.push({ run, ms }), clearTimer: () => undefined,
  });
  return {
    link, doing, timers, said, letGo, left: () => left,
    answers: (with_: ScreenAnswer) => (next = () => Promise.resolve(with_)),
    fails: (status: number) => (next = () => Promise.reject(Object.assign(new Error("no"), { status }))),
    never: () => (next = () => new Promise(() => undefined)),
    takes: (with_: ScreenAnswer) => (taken = with_),
    pass: (ms: number) => (clock += ms),
  };
}

describe("a screen among the person's others", () => {
  it("lets go of the microphone when the talk was taken over, and is told where it went once", async () => {
    const it_ = screen(true);
    const moved = answer({ movedTo: { shape: "phone", at: AT } });
    it_.answers(moved);
    it_.link.start();
    await settle();
    expect(it_.letGo).toEqual(["phone"]);
    expect(it_.link.getState().movedTo).toBe("phone");
    it_.link.dismissMoved();
    it_.link.changed();
    await settle();
    expect(it_.link.getState().movedTo, "the node says it until it was heard; the person is told once").toBeUndefined();
  });

  it("goes on talking here only after the other screen has let go", async () => {
    const it_ = screen();
    it_.takes(answer({ others: [other({ voice: true })] }));
    it_.answers(answer({ others: [other({ voice: true })] }));
    let here = false;
    void it_.link.takeOver().then(() => (here = true));
    await settle();
    expect(it_.link.getState().taking).toBe(true);
    it_.timers.at(-1)?.run();
    await settle();
    expect(here).toBe(false);
    it_.answers(answer({ others: [other()] }));
    it_.timers.at(-1)?.run();
    await settle();
    expect(here).toBe(true);
    expect(it_.link.getState().taking).toBe(false);
  });

  it("asks who has the talk at every press, also right after it heard that nobody is there", async () => {
    const it_ = screen();
    it_.link.start();
    await settle();
    expect(it_.link.getState().others).toEqual([]);
    it_.answers(answer({ others: [other({ voice: true })] }));
    expect(await it_.link.talkingElsewhere()).toMatchObject({ shape: "desktop" });
  });

  it("goes by what it last heard when the node is slow to say who has the talk", async () => {
    const it_ = screen();
    it_.answers(answer({ others: [other({ voice: true })] }));
    it_.link.start();
    await settle();
    it_.never();
    const asked = it_.link.talkingElsewhere();
    await settle();
    expect(it_.timers.at(-1)?.ms).toBe(1_500);
    it_.timers.at(-1)?.run();
    expect(await asked).toMatchObject({ shape: "desktop" });
  });

  it("does not wait for ever for a screen that never lets go", async () => {
    const it_ = screen();
    it_.takes(answer({ others: [other({ voice: true })] }));
    it_.answers(answer({ others: [other({ voice: true })] }));
    let here = false;
    void it_.link.takeOver().then(() => (here = true));
    await settle();
    it_.pass(60_000);
    it_.timers.at(-1)?.run();
    await settle();
    expect(here).toBe(true);
  });

  it("tells a notice itself once the screen it was left to has fallen silent, and leaves it to one that has not", async () => {
    for (const { over, wait } of [
      { over: { attended: true }, wait: SCREEN_LIMITS.attendedGoneMs },
      { over: {}, wait: SCREEN_LIMITS.goneMs },
    ]) {
      const asked = async (then: ScreenAnswer): Promise<readonly string[]> => {
        const it_ = screen();
        Object.assign(it_.doing, { attended: false, notifies: true });
        it_.answers(answer({ others: [other(over)] }));
        it_.link.start();
        await settle();
        const told = it_.link.tells(["new:a"]);
        await settle();
        expect(it_.timers.at(-1)?.ms).toBe(wait);
        it_.answers(then);
        it_.timers.at(-1)?.run();
        return told;
      };
      expect(await asked(answer({ tells: true }))).toEqual(["new:a"]);
      expect(await asked(answer({ others: [other(over)] }))).toEqual([]);
    }
  });

  it("does not wait to tell what it could not show, or what the person has in front of them", async () => {
    const it_ = screen();
    it_.link.start();
    await settle();
    expect(await it_.link.tells(["new:a"])).toEqual([]);
  });

  it("does not tell again what the screen it was left to has shown before it went", async () => {
    const it_ = screen();
    Object.assign(it_.doing, { attended: false, notifies: true });
    it_.answers(answer({ others: [other()], told: [] }));
    it_.link.start();
    await settle();
    const told = it_.link.tells(["new:a", "new:b"]);
    await settle();
    expect(it_.said.at(-1)).toMatchObject({ notices: ["new:a", "new:b"] });
    it_.answers(answer({ tells: true, told: ["new:a"] }));
    it_.timers.at(-1)?.run();
    expect(await told).toEqual(["new:b"]);
  });

  it("names no notice to a node that would not know what to do with it", async () => {
    const it_ = screen();
    it_.answers(answer({ tells: true }));
    it_.link.start();
    await settle();
    expect(await it_.link.tells(["new:a"])).toEqual(["new:a"]);
    expect(it_.said.at(-1)).not.toHaveProperty("notices");
  });

  it("asks nothing more of a node that does not know about screens, and is then on its own as before", async () => {
    const it_ = screen();
    it_.fails(404);
    it_.link.start();
    await settle();
    it_.link.changed();
    await settle();
    expect(await it_.link.talkingElsewhere()).toBeUndefined();
    expect(it_.said).toHaveLength(1);
    expect(await it_.link.tells(["new:a"])).toEqual(["new:a"]);
    it_.link.stop();
    expect(it_.left()).toBe(0);
  });

  it("says it is gone when the page goes, and reports often only while it has the microphone", async () => {
    const it_ = screen();
    it_.link.start();
    await settle();
    expect(it_.timers.at(-1)?.ms).toBe(10_000);
    it_.doing.voice = true;
    it_.link.changed();
    await settle();
    expect(it_.timers.at(-1)?.ms).toBe(2_000);
    it_.link.stop();
    expect(it_.left()).toBe(1);
  });
});
