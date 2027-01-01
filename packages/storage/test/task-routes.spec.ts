import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Instant, TaskEffectCounts, TaskState } from "@clarkcant/contracts";

import { type Database, openDatabase } from "../src/db.ts";
import { migrate } from "../src/migrate.ts";
import { getTaskRoute, putTaskRoute, recordTaskLastKnown } from "../src/repositories/task-routes.ts";

const TASK = "task_render";
const clock = (time: string): Instant => `2026-12-23T${time}.000Z` as Instant;
const sent = (submitted: number, confirmed = 0): TaskEffectCounts => ({ submitted, confirmed, unknown: 0 });

let db: Database;

beforeEach(() => {
  db = openDatabase({ path: ":memory:" });
  migrate(db);
  putTaskRoute(db, { taskId: TASK, role: "home", nodeId: "node_gpu", document: {} as never, at: clock("10:00:00") });
});
afterEach(() => db.close());

/** The other machine says something at its own time; this one hears it at `here`. */
const hears = (saidAt: string, here: string, state: TaskState, effects?: TaskEffectCounts): boolean =>
  recordTaskLastKnown(db, { taskId: TASK, known: { state, ...(effects === undefined ? {} : { effects }) }, saidAt: clock(saidAt), at: clock(here) });
const known = () => getTaskRoute(db, TASK)?.lastKnown;

describe("the last another machine said about a task", () => {
  it("is told newer from older by that machine's clock, not this one's", () => {
    // Its clock is ten minutes behind: asked at 10:12 here, it answers at 10:02 there.
    expect(hears("10:02:00", "10:12:00", "running", sent(0))).toBe(true);
    expect(hears("10:03:00", "10:03:00", "running", sent(1))).toBe(true);
    expect(known()).toMatchObject({ state: "running", effects: sent(1) });
    // What is shown never goes back to before the answer it already gave.
    expect(getTaskRoute(db, TASK)?.lastKnownAt).toBe(clock("10:12:00"));
  });

  it("does not go back when an older message arrives late", () => {
    hears("10:05:00", "10:05:00", "verifying", sent(0, 1));
    expect(hears("10:04:00", "10:04:00", "running", sent(1))).toBe(false);
    expect(known()).toMatchObject({ state: "verifying", effects: sent(0, 1) });
  });

  it("never misses that something went out, even from a clock that was set back", () => {
    hears("10:05:00", "10:05:00", "verifying", sent(0));
    expect(hears("10:04:00", "10:04:00", "running", sent(1))).toBe(true);
    expect(known()).toMatchObject({ state: "verifying", ran: true, effects: sent(1) });
  });

  it("takes the answer to a question just asked, also after that machine's clock was set back", () => {
    hears("10:30:00", "10:05:00", "running", sent(1));
    expect(recordTaskLastKnown(db, { taskId: TASK, known: { state: "succeeded", effects: sent(0, 1) }, saidAt: clock("10:06:00"), at: clock("10:06:00"), asked: true })).toBe(true);
    expect(known()).toMatchObject({ state: "succeeded", effects: sent(0, 1) });
    expect(hears("10:07:00", "10:07:00", "succeeded")).toBe(true);
  });

  it("stops saying a request is out once that machine says it did not go through", () => {
    hears("10:05:00", "10:05:00", "running", sent(1));
    expect(hears("10:06:00", "10:06:00", "running")).toBe(true);
    expect(known()?.effects).toEqual(sent(1));
    expect(recordTaskLastKnown(db, {
      taskId: TASK, known: { state: "running", effects: sent(0) }, saidAt: clock("10:07:00"), at: clock("10:07:00"),
      asked: true, afterObservation: known()!.observation!,
    })).toBe(true);
    expect(known()?.effects).toEqual(sent(0));
  });

  it("keeps a submission seen directly when a queued empty report arrives with a later clock reading", () => {
    expect(recordTaskLastKnown(db, {
      taskId: TASK, known: { state: "running", effects: sent(1) }, saidAt: clock("09:30:00"), at: clock("10:01:00"),
      asked: true, afterObservation: 0,
    })).toBe(true);
    expect(hears("10:30:00", "10:02:00", "running", sent(0))).toBe(false);
    expect(known()).toMatchObject({ effects: sent(1), observation: 1 });
    expect(recordTaskLastKnown(db, {
      taskId: TASK, known: { state: "running", effects: sent(0) }, saidAt: clock("09:32:00"), at: clock("10:03:00"),
      asked: true, afterObservation: 1,
    })).toBe(true);
    expect(known()?.effects).toEqual(sent(0));
  });

  it("only lets a fresh check clear a submission, even when the peer changes its clock", () => {
    hears("10:00:00", "10:00:00", "running", sent(0));
    const before = known()!.observation!;
    hears("10:00:00", "10:00:00", "running", sent(1));
    const late = { taskId: TASK, known: { state: "running", effects: sent(0) }, saidAt: clock("10:03:00"), at: clock("10:03:00"), asked: true } as const;
    expect(recordTaskLastKnown(db, late)).toBe(false);
    expect(recordTaskLastKnown(db, { ...late, afterObservation: before })).toBe(false);
    expect(known()?.effects).toEqual(sent(1));
    const current = known()!.observation!;
    expect(recordTaskLastKnown(db, { ...late, afterObservation: current, saidAt: clock("09:30:00") })).toBe(true);
    expect(known()?.effects).toEqual(sent(0));
  });

  it("does not let a late pending report overwrite a confirmation or a stop after the worker ran", () => {
    hears("10:30:00", "10:00:00", "running", sent(1));
    const before = known()!.observation!;
    hears("10:31:00", "10:01:00", "running", sent(0, 1));
    expect(recordTaskLastKnown(db, {
      taskId: TASK, known: { state: "cancelled", ran: true }, saidAt: clock("09:30:00"), at: clock("10:02:00"),
    })).toBe(true);
    expect(recordTaskLastKnown(db, {
      taskId: TASK, known: { state: "running", effects: sent(1) }, saidAt: clock("10:32:00"), at: clock("10:03:00"),
      asked: true, afterObservation: before,
    })).toBe(false);
    expect(known()).toMatchObject({ state: "cancelled", effects: sent(0, 1), checkEffects: true });
  });
});
