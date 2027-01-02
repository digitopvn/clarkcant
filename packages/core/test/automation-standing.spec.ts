import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { instantSchema, nodeIdSchema, type AutomationSchedule, type Instant, type IntentAction } from "@clarkcant/contracts";
import { getPersistentIntent, getSignalDelivery, getTask, migrate, openDatabase, putPersistentIntent, type Database } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createAutomation, fireDueTimers, matchDueSignals, prepareIntentRun, updateAutomation } from "../src/index.ts";
import { jitterOffsetMs } from "../src/calendar-schedule.ts";

const NODE = nodeIdSchema.parse("node_a");
const PRINCIPAL = "prin_owner";
let clock: number;
let counter = 0;
let db: Database;
let root: string;

const deps = () => ({
  db,
  nodeId: NODE,
  now: () => new Date(clock).toISOString() as Instant,
  newId: (prefix: string) => `${prefix}_${String(++counter).padStart(6, "0")}`,
});

beforeEach(() => {
  clock = Date.parse("2027-01-01T00:00:00.000Z");
  root = mkdtempSync(join(tmpdir(), "cc-envelope-"));
  db = openDatabase({ path: join(root, "node.sqlite") });
  migrate(db);
  const at = instantSchema.parse(new Date(clock).toISOString());
  db.prepare("INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)").run("conv_1", NODE, at, at);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function create(schedule: AutomationSchedule, action: IntentAction = { kind: "remind", message: "x" }) {
  const result = createAutomation(deps(), { principalId: PRINCIPAL, conversationId: "conv_1", summary: "s", schedule, do: action });
  if (!result.ok) throw new Error(result.message);
  return result.intent;
}

const weekdays = (misfire: "run-once" | "skip"): AutomationSchedule => ({
  calendar: { rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0", timezone: "Asia/Ho_Chi_Minh", misfire },
});

describe("calendar timers", () => {
  it("fires a slot once, keeps its place across a restart and runs a missed time once", () => {
    const intent = create(weekdays("run-once"));
    expect(intent.nextFireAt).toBe("2027-01-01T01:00:00.000Z");
    // Off from Friday morning until the next Wednesday.
    clock = Date.parse("2027-01-06T05:00:00.000Z");
    db.close();
    db = openDatabase({ path: join(root, "node.sqlite") });
    migrate(db);
    expect(fireDueTimers(deps()).fired).toEqual([intent.intentId]);
    expect(fireDueTimers(deps()).fired).toEqual([]);
    expect(matchDueSignals(deps()).runs).toHaveLength(1);
    expect(getPersistentIntent(db, intent.intentId)?.nextFireAt).toBe("2027-01-07T01:00:00.000Z");
  });

  it("lets a missed time go when the schedule skips it, and fires one that is only a little late", () => {
    const intent = create(weekdays("skip"));
    clock = Date.parse("2027-01-04T05:00:00.000Z");
    expect(fireDueTimers(deps()).fired).toEqual([]);
    expect(matchDueSignals(deps()).runs).toEqual([]);
    clock = Date.parse("2027-01-05T01:00:20.000Z");
    expect(fireDueTimers(deps()).fired).toEqual([intent.intentId]);
  });

  it("fires the slot that is on time after sleeping through earlier ones, even when missed times are skipped", () => {
    const intent = create(weekdays("skip"));
    // Off from Friday morning until Tuesday, twenty seconds after that day's time.
    clock = Date.parse("2027-01-05T01:00:20.000Z");
    expect(fireDueTimers(deps()).fired).toEqual([intent.intentId]);
    const [run] = matchDueSignals(deps()).runs;
    expect(getSignalDelivery(db, run!.signalId)?.signal.occurredAt).toBe("2027-01-05T01:00:00.000Z");
    expect(getPersistentIntent(db, intent.intentId)?.nextFireAt).toBe("2027-01-06T01:00:00.000Z");
  });

  it("stops after endAt", () => {
    const intent = create({
      calendar: { rrule: "FREQ=DAILY;BYHOUR=8;BYMINUTE=0", timezone: "UTC", misfire: "run-once", endAt: "2027-01-01T08:00:00.000Z" as Instant },
    });
    clock = Date.parse("2027-01-01T08:00:00.000Z");
    expect(fireDueTimers(deps()).fired).toEqual([intent.intentId]);
    expect(getPersistentIntent(db, intent.intentId)?.nextFireAt).toBeUndefined();
  });
});

describe("bounded jitter", () => {
  const jittered = (misfire: "run-once" | "skip", rrule = "FREQ=DAILY;BYHOUR=8;BYMINUTE=0"): AutomationSchedule => ({
    calendar: { rrule, timezone: "UTC", misfire, jitterMinutes: 30 },
  });
  const restart = (): void => {
    db.close();
    db = openDatabase({ path: join(root, "node.sqlite") });
    migrate(db);
  };

  it("holds a slot back by the same bounded amount across a restart, and keeps the slot as the cadence", () => {
    const intent = create(jittered("run-once"));
    const slot = "2027-01-01T08:00:00.000Z" as Instant;
    expect(intent.nextFireAt).toBe(slot);
    const offset = jitterOffsetMs(intent.intentId, intent.schedule!, slot);
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThanOrEqual(30 * 60_000);
    clock = Date.parse(slot) + offset - 1_000;
    expect(fireDueTimers(deps()).fired).toEqual([]);
    restart();
    expect(jitterOffsetMs(intent.intentId, intent.schedule!, slot)).toBe(offset);
    clock = Date.parse(slot) + offset;
    expect(fireDueTimers(deps()).fired).toEqual([intent.intentId]);
    expect(fireDueTimers(deps()).fired).toEqual([]);
    const [run] = matchDueSignals(deps()).runs;
    expect(getSignalDelivery(db, run!.signalId)?.signal.occurredAt).toBe(slot);
    expect(getPersistentIntent(db, intent.intentId)?.nextFireAt).toBe("2027-01-02T08:00:00.000Z");
  });

  it("stays a minute short of the following slot", () => {
    const schedule = jittered("run-once", "FREQ=DAILY;BYHOUR=8;BYMINUTE=0,2");
    for (let i = 0; i < 40; i += 1) {
      expect(jitterOffsetMs(`intent_${String(i)}`, schedule, "2027-01-01T08:00:00.000Z" as Instant)).toBeLessThanOrEqual(60_000);
    }
  });

  it("counts the skip grace from the held-back time", () => {
    const intent = create(jittered("skip"));
    const slot = "2027-01-01T08:00:00.000Z" as Instant;
    clock = Date.parse(slot) + jitterOffsetMs(intent.intentId, intent.schedule!, slot) + 4 * 60_000;
    expect(fireDueTimers(deps()).fired).toEqual([intent.intentId]);
  });

  it("does not step over a slot still held back after sleeping through an earlier one", () => {
    const intent = create(jittered("skip"));
    const today = "2027-01-02T08:00:00.000Z" as Instant;
    const offset = jitterOffsetMs(intent.intentId, intent.schedule!, today);
    if (offset === 0) return;
    clock = Date.parse(today);
    expect(fireDueTimers(deps()).fired).toEqual([]);
    expect(getPersistentIntent(db, intent.intentId)?.nextFireAt).toBe(today);
    clock = Date.parse(today) + offset;
    expect(fireDueTimers(deps()).fired).toEqual([intent.intentId]);
  });

  it("keeps a later slot still held back when the same late tick fires an earlier one", () => {
    const intent = create(jittered("skip", "FREQ=DAILY;BYHOUR=8;BYMINUTE=0,2"));
    const first = "2027-01-01T08:00:00.000Z" as Instant;
    const second = "2027-01-01T08:02:00.000Z" as Instant;
    const held = jitterOffsetMs(intent.intentId, intent.schedule!, second);
    expect(held).toBeGreaterThan(0);
    clock = Date.parse(second);
    expect(Date.parse(first) + jitterOffsetMs(intent.intentId, intent.schedule!, first)).toBeLessThanOrEqual(clock);
    expect(fireDueTimers(deps()).fired).toEqual([intent.intentId]);
    expect(getPersistentIntent(db, intent.intentId)?.nextFireAt).toBe(second);
    clock += held;
    expect(fireDueTimers(deps()).fired).toEqual([intent.intentId]);
  });

  it("refuses jitter as wide as its interval", () => {
    expect(createAutomation(deps(), {
      principalId: PRINCIPAL, conversationId: "conv_1", summary: "s", schedule: { everyMinutes: 5, jitterMinutes: 5 },
      do: { kind: "remind", message: "x" },
    })).toMatchObject({ ok: false, code: "AUTOMATION_INVALID" });
  });
});

describe("the envelope a standing task is held to", () => {
  const task = (path: string, access: "read" | "write" = "read"): IntentAction => ({
    kind: "task", goal: "look", resources: [{ kind: "folder", path, access }], allowedCategories: ["read"],
  });
  const schedule: AutomationSchedule = { everyMinutes: 1 };

  function due() {
    clock += 60_000;
    fireDueTimers(deps());
    const [run] = matchDueSignals(deps()).runs;
    if (!run) throw new Error("no run");
    return run;
  }

  it("records what the request was given, with folders followed to where they are", () => {
    mkdirSync(join(root, "given"));
    const intent = create(schedule, task(join(root, "given")));
    expect(intent.envelope).toEqual({
      version: 1,
      resources: [{ kind: "folder", path: realpathSync.native(join(root, "given")), access: "read" }],
      capabilities: ["project.file.read@1"],
      allowedEffects: ["read"],
      executor: { nodeIds: [NODE] },
    });
    expect(prepareIntentRun(deps(), due()).kind).not.toBe("refused");
  });

  it("refuses a run whose folder was swapped for a link that leads outside", () => {
    mkdirSync(join(root, "given"));
    mkdirSync(join(root, "private"));
    create(schedule, task(join(root, "given")));
    renameSync(join(root, "given"), join(root, "moved"));
    symlinkSync(join(root, "private"), join(root, "given"), "junction");
    const run = due();
    expect(prepareIntentRun(deps(), run)).toMatchObject({ kind: "refused" });
    expect(getTask(db, run.taskId)).toBeUndefined();
  });

  it("refuses a link that leads nowhere", () => {
    mkdirSync(join(root, "given"));
    create(schedule, task(join(root, "given")));
    rmSync(join(root, "given"), { recursive: true });
    symlinkSync(join(root, "gone"), join(root, "given"), "junction");
    expect(prepareIntentRun(deps(), due())).toMatchObject({ kind: "refused" });
  });

  it("keeps the folder as named on the task, and refuses a retry once its link leads elsewhere", () => {
    mkdirSync(join(root, "real"));
    mkdirSync(join(root, "other"));
    symlinkSync(join(root, "real"), join(root, "given"), "junction");
    create(schedule, task(join(root, "given")));
    const run = due();
    expect(prepareIntentRun(deps(), run).kind).toBe("parked");
    expect(getTask(db, run.taskId)?.resources).toEqual([{ kind: "folder", path: join(root, "given"), access: "read" }]);
    unlinkSync(join(root, "given"));
    symlinkSync(join(root, "other"), join(root, "given"), "junction");
    expect(prepareIntentRun(deps(), run).kind).toBe("refused");
  });

  it("refuses to set up a folder it could not hold a run to", () => {
    symlinkSync(join(root, "gone"), join(root, "dangling"), "junction");
    if (process.platform !== "darwin") {
      let deep = root;
      for (let i = 0; i < 5; i += 1) deep = join(deep, "d".repeat(220));
      mkdirSync(deep, { recursive: true });
      symlinkSync(deep, join(root, "short"), "junction");
    }
    // macOS cannot make a path past its own 1024-byte limit, so only the dangling link can be set up there.
    for (const path of process.platform === "darwin" ? [join(root, "dangling")] : [join(root, "dangling"), join(root, "short")]) {
      expect(createAutomation(deps(), { principalId: PRINCIPAL, conversationId: "conv_1", summary: "s", schedule, do: task(path) }))
        .toMatchObject({ ok: false, code: "AUTOMATION_INVALID" });
    }
  });

  it("checks a stored action that reaches further, and cancels a task already waiting", () => {
    mkdirSync(join(root, "given"));
    const intent = create(schedule, task(join(root, "given")));
    const run = due();
    expect(prepareIntentRun(deps(), run).kind).toBe("parked");
    putPersistentIntent(db, { ...intent, envelope: { ...intent.envelope!, resources: [] } });
    expect(prepareIntentRun(deps(), run)).toMatchObject({ kind: "refused" });
    expect(getTask(db, run.taskId)?.state).toBe("cancelled");
  });

  it("refuses a run that needs a capability the envelope does not give, and reads an older envelope from its folders", () => {
    mkdirSync(join(root, "given"));
    const intent = create(schedule, task(join(root, "given"), "write"));
    expect(intent.envelope?.capabilities).toEqual(["project.code.change@1", "project.file.read@1", "project.command.run@1"]);
    const { capabilities: _named, ...older } = intent.envelope!;
    putPersistentIntent(db, { ...intent, envelope: older });
    const run = due();
    expect(prepareIntentRun(deps(), run).kind).toBe("parked");
    putPersistentIntent(db, { ...intent, envelope: { ...older, capabilities: ["project.file.read@1" as never] } });
    expect(prepareIntentRun(deps(), run)).toMatchObject({ kind: "refused" });
  });

  it("lets an edit narrow but not widen", () => {
    mkdirSync(join(root, "given"));
    const intent = create(schedule, task(join(root, "given")));
    const edit = (action: IntentAction) =>
      updateAutomation(deps(), { intentId: intent.intentId, principalId: PRINCIPAL, change: { do: action } });
    for (const wider of [task(root), task(join(root, "given"), "write")]) {
      expect(edit(wider)).toMatchObject({ ok: false, code: "AUTOMATION_WIDENING" });
    }
    expect(edit(task(join(root, "given", "sub")))).toMatchObject({ ok: true });
  });

  it("gives each run's task the time limit it was set up with, and keeps it through an edit", () => {
    mkdirSync(join(root, "given"));
    const action = task(join(root, "given"));
    const made = createAutomation(deps(), { principalId: PRINCIPAL, conversationId: "conv_1", summary: "s", schedule, do: action, maxWallClockMs: 300_000 });
    if (!made.ok) throw new Error(made.message);
    expect(made.intent.envelope?.budget).toEqual({ maxWallClockMs: 300_000 });
    expect(updateAutomation(deps(), { intentId: made.intent.intentId, principalId: PRINCIPAL, change: { do: action } })).toMatchObject({ ok: true });
    const run = due();
    expect(prepareIntentRun(deps(), run).kind).toBe("parked");
    expect(getTask(db, run.taskId)?.budget).toEqual({ maxWallClockMs: 300_000, maxDelegationDepth: 0 });
    // The retry is held to the same envelope, and the task it already made stays inside it.
    expect(prepareIntentRun(deps(), run).kind).toBe("parked");
  });

  it("gives each run's task the token limit it was set up with, and refuses one on a reminder", () => {
    mkdirSync(join(root, "given"));
    const made = createAutomation(deps(), {
      principalId: PRINCIPAL, conversationId: "conv_1", summary: "s", schedule, do: task(join(root, "given")), maxTokens: 50_000,
    });
    if (!made.ok) throw new Error(made.message);
    expect(made.intent.envelope?.budget).toEqual({ maxTokens: 50_000 });
    const run = due();
    expect(prepareIntentRun(deps(), run).kind).toBe("parked");
    expect(getTask(db, run.taskId)?.budget).toEqual({ maxTokens: 50_000, maxDelegationDepth: 0 });
    expect(createAutomation(deps(), {
      principalId: PRINCIPAL, conversationId: "conv_1", summary: "s", schedule, do: { kind: "remind", message: "x" }, maxTokens: 50_000,
    })).toMatchObject({ ok: false, code: "AUTOMATION_INVALID" });
  });

  it("lets a time-limited task be edited into a reminder, which is past no limit", () => {
    mkdirSync(join(root, "given"));
    const made = createAutomation(deps(), {
      principalId: PRINCIPAL, conversationId: "conv_1", summary: "s", schedule, do: task(join(root, "given")), maxWallClockMs: 300_000,
    });
    if (!made.ok) throw new Error(made.message);
    expect(updateAutomation(deps(), {
      intentId: made.intent.intentId, principalId: PRINCIPAL, change: { do: { kind: "remind", message: "look" } },
    })).toMatchObject({ ok: true });
    expect(prepareIntentRun(deps(), due()).kind).toBe("remind");
  });

  it("refuses a time limit on a reminder", () => {
    expect(createAutomation(deps(), {
      principalId: PRINCIPAL, conversationId: "conv_1", summary: "s", schedule, do: { kind: "remind", message: "x" }, maxWallClockMs: 1_000,
    })).toMatchObject({ ok: false, code: "AUTOMATION_INVALID" });
  });

  it("keeps an intent set up before envelopes running as it did", () => {
    mkdirSync(join(root, "given"));
    const { envelope: _envelope, ...old } = create(schedule, task(join(root, "given")));
    putPersistentIntent(db, old);
    expect(prepareIntentRun(deps(), due()).kind).toBe("parked");
  });
});
