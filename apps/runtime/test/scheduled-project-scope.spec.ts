import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { instantSchema, type AutomationSchedule, type Instant, type IntentAction, type MessageRecord, type TaskRecord } from "@clarkcant/contracts";
import {
  applyTaskEvent, createAutomation, fireDueTimers, ingestSignal, matchDueSignals,
  prepareIntentRun, TIMER_TOPIC, updateAutomation, type TaskServiceDeps,
} from "@clarkcant/core";
import {
  appendMessage, createConversation, getPersistentIntent, getSignalDelivery, getTask, migrate, nextMessageSequence,
  openDatabase, putPersistentIntent, setIntentRunState, settleSignalDelivery, upsertTask,
} from "@clarkcant/storage";

import { createAutomationTools } from "../src/automation-tools.ts";
import { ownerProjectRequest, scheduledProjectScope } from "../src/scheduled-project-scope.ts";

const owner = "prin_owner";
const conversationId = "conv_schedule";
const at = instantSchema.parse("2026-12-17T08:01:00.000Z");
const repository = { kind: "repository", path: process.cwd() } as const;
type TaskAction = Extract<IntentAction, { kind: "task" }>;
const action: TaskAction = {
  kind: "task", goal: "Check the project documentation", resources: [repository], allowedCategories: ["read", "local-write"],
};
let deps: TaskServiceDeps;
let now: Instant;

beforeEach(() => {
  const db = openDatabase({ path: ":memory:" });
  migrate(db);
  let sequence = 0;
  now = instantSchema.parse("2026-12-17T08:00:00.000Z");
  deps = { db, nodeId: "node_home", now: () => now, newId: (prefix) => `${prefix}_${++sequence}` };
  createConversation(db, { conversationId, homeNodeId: deps.nodeId, at: now });
});

afterEach(() => deps.db.close());

function request(fields: Partial<MessageRecord> = {}) {
  const messageId = deps.newId("msg");
  appendMessage(deps.db, {
    messageId, conversationId, role: "user", authorNodeId: deps.nodeId, surface: "composer", origin: "person",
    createdAt: now, delivery: "accepted",
    blocks: [{ type: "text", format: "plain", content: "Schedule a project documentation check.", streaming: false }],
    ...fields,
  }, nextMessageSequence(deps.db, conversationId));
  return { version: 1, messageId } as const;
}

function scheduleTask(change: Partial<TaskAction> = {}, schedule: AutomationSchedule = { at }) {
  const created = createAutomation(deps, {
    principalId: owner, conversationId, schedule, summary: action.goal, do: { ...action, ...change }, localProjectRequest: request(),
  });
  if (!created.ok) throw new Error(created.message);
  return created.intent;
}

function matchAndPark() {
  const [run] = matchDueSignals(deps).runs;
  if (!run) throw new Error("No timer run");
  expect(prepareIntentRun(deps, run).kind).toBe("parked");
  const task = getTask(deps.db, run.taskId)!;
  return { run, task };
}

function fire(change: Partial<TaskAction> = {}, schedule?: AutomationSchedule) {
  const intent = scheduleTask(change, schedule);
  now = at;
  expect(fireDueTimers(deps).fired).toEqual([intent.intentId]);
  return { intent, ...matchAndPark() };
}

function pending(task: TaskRecord) {
  return scheduledProjectScope(deps, task, owner, "pending");
}

function editTimer(intentId: string, fields: Record<string, unknown>) {
  const { messageId } = request();
  const update = createAutomationTools({
    ...deps, principalId: owner, ownerPrincipalId: owner, conversationId, ownedRoots: () => [repository.path],
    origin: () => "person", userMessageId: () => messageId,
  }).find((tool) => tool.name === "update_automation")!;
  return update.execute({ intentId, ...fields });
}

describe("the local scope of a scheduled coding task", () => {
  it("keeps a fired one-shot bound to the original owner request through a rename and starts it once", async () => {
    const { intent, task, run } = fire();
    now = instantSchema.parse("2026-12-17T08:03:00.000Z");
    await editTimer(intent.intentId, { summary: "Review Atlas" });
    const renamed = getPersistentIntent(deps.db, intent.intentId)!;
    expect(renamed).toMatchObject({ summary: "Review Atlas", updatedAt: now, revision: 1 });
    expect(renamed.nextFireAt).toBeUndefined();
    expect(renamed.localProjectRequest).toEqual(intent.localProjectRequest);
    expect(pending(task)).toBe(repository.path);
    const localTimerAttempt = (candidate: TaskRecord) => pending(candidate) === repository.path;
    expect(prepareIntentRun(deps, run, { localTimerAttempt })).toMatchObject({ kind: "dispatch", taskId: task.taskId });
    expect(prepareIntentRun(deps, run, { localTimerAttempt }).kind).toBe("already-started");
    expect(fireDueTimers(deps).fired).toEqual([]);
  });

  it("retires an unstarted one-shot when the owner changes its goal, even in the same millisecond", async () => {
    const { intent, task, run } = fire();
    expect((await editTimer(intent.intentId, { goal: "Write release notes" })).text).toContain("Set a new timer");
    const changed = getPersistentIntent(deps.db, intent.intentId)!;
    expect(changed.localProjectRequest).toBeDefined();
    expect(changed.localProjectRequest?.messageId).not.toBe(intent.localProjectRequest?.messageId);
    expect(changed.nextFireAt).toBeUndefined();
    expect(prepareIntentRun(deps, run)).toMatchObject({ kind: "skipped", reason: expect.stringContaining("changed") });
    expect(getTask(deps.db, task.taskId)).toMatchObject({ state: "cancelled", goal: action.goal });
    expect(fireDueTimers(deps).fired).toEqual([]);
  });

  it("retires a dispatched task still awaiting acknowledgement across a pause and resume", async () => {
    const { intent, run } = fire({}, { everyMinutes: 1 });
    expect(prepareIntentRun(deps, run, {
      localTimerAttempt: (candidate) => candidate.state !== "dispatched" && pending(candidate) === repository.path,
    }).kind).toBe("parked");
    expect(getTask(deps.db, run.taskId)?.state).toBe("dispatched");
    await editTimer(intent.intentId, { change: "pause" });
    await editTimer(intent.intentId, { change: "resume" });
    expect(getPersistentIntent(deps.db, intent.intentId)?.state).toBe("active");
    expect(prepareIntentRun(deps, run).kind).toBe("skipped");
    expect(getTask(deps.db, run.taskId)?.state).toBe("cancelled");
  });

  it("never cancels or replays acknowledged work when an owner changes the timer", async () => {
    const { intent, task, run } = fire();
    const localTimerAttempt = (candidate: TaskRecord) => pending(candidate) === repository.path;
    expect(prepareIntentRun(deps, run, { localTimerAttempt }).kind).toBe("dispatch");
    const started = getTask(deps.db, task.taskId)!;
    await editTimer(intent.intentId, { goal: "Write release notes" });
    expect(scheduledProjectScope(deps, started, owner, "started")).toBeUndefined();
    expect(prepareIntentRun(deps, run, { localTimerAttempt }).kind).toBe("already-started");
    expect(getTask(deps.db, task.taskId)).toEqual(started);
  });

  it("binds only accepted local person turns, and reads the exact message again for every attempt", () => {
    const invalid: Partial<MessageRecord>[] = [
      { origin: "mcp" }, { origin: "relay" }, { origin: "cli-api" }, { origin: "channel" }, { origin: "peer" },
      { origin: "automation" }, { role: "assistant" }, { authorNodeId: "node_other" }, { authorPrincipalId: "prin_other" },
      { surface: undefined }, { delivery: "sending" }, { hostWritten: { kind: "host-continuation", version: 1 } },
      { blocks: [] }, { blocks: [{ type: "text", content: "   ", format: "plain", streaming: false }] },
    ];
    const rejected = invalid.map((fields) => ({ fields, binding: request(fields) }));
    const voice = request({ surface: "voice", authorPrincipalId: owner });
    const { task, intent } = fire();
    const current = getPersistentIntent(deps.db, intent.intentId)!;
    const valid = (id: string) => ownerProjectRequest(deps, conversationId, owner, id);
    expect(valid(current.localProjectRequest!.messageId)).toBe(true);
    expect(valid(voice.messageId)).toBe(true);
    expect(ownerProjectRequest(deps, "conv_other", owner, voice.messageId)).toBe(false);
    putPersistentIntent(deps.db, { ...current, localProjectRequest: voice });
    expect(pending(task)).toBe(repository.path);
    for (const { fields, binding } of rejected) {
      expect(valid(binding.messageId), JSON.stringify(fields)).toBe(false);
      putPersistentIntent(deps.db, { ...current, localProjectRequest: binding });
      expect(pending(task), JSON.stringify(fields)).toBeUndefined();
    }
  });

  it("requires a recorded host binding and allows an older person message only when already bound", () => {
    const older = request({ origin: undefined });
    expect(ownerProjectRequest(deps, conversationId, owner, older.messageId)).toBe(false);
    const { task, intent } = fire();
    const { localProjectRequest: _request, ...unbound } = getPersistentIntent(deps.db, intent.intentId)!;
    putPersistentIntent(deps.db, unbound);
    expect(pending(task)).toBeUndefined();
    putPersistentIntent(deps.db, { ...unbound, localProjectRequest: { version: 1, messageId: "msg_missing" } });
    expect(pending(task)).toBeUndefined();
    putPersistentIntent(deps.db, { ...unbound, localProjectRequest: older });
    expect(pending(task)).toBe(repository.path);
  });

  it("follows only the current task and run through resolution, acknowledgement and Stop", () => {
    const { task, run } = fire();
    const { taskId } = task;
    const started = (task: TaskRecord) => scheduledProjectScope(deps, task, owner, "started");
    expect(pending(task)).toBe(repository.path);
    expect(started(task)).toBeUndefined();
    const localTimerAttempt = (candidate: TaskRecord) => pending(candidate) === repository.path;
    // Lose the runner between resolution and acknowledgement, then resume from the durable dispatch.
    expect(prepareIntentRun(deps, run, {
      localTimerAttempt: (candidate) => candidate.state !== "dispatched" && localTimerAttempt(candidate),
    }).kind).toBe("parked");
    const dispatched = getTask(deps.db, taskId)!;
    expect(dispatched.state).toBe("dispatched");
    expect(pending(task)).toBeUndefined();
    expect(pending(dispatched)).toBe(repository.path);
    expect(prepareIntentRun(deps, run, { localTimerAttempt }).kind).toBe("dispatch");
    expect(prepareIntentRun(deps, run, { localTimerAttempt }).kind).toBe("already-started");
    const running = getTask(deps.db, taskId)!;
    expect(started(running)).toBe(repository.path);
    expect(pending(running)).toBeUndefined();
    applyTaskEvent(deps, taskId, "cancel.requested");
    expect(started(running)).toBeUndefined();
    expect(started(getTask(deps.db, taskId)!)).toBeUndefined();
    applyTaskEvent(deps, taskId, "cancel.confirmed");
    expect(started(getTask(deps.db, taskId)!)).toBeUndefined();
  });

  it("allows later recurring slots but cannot revive an earlier run after a pause and resume", () => {
    const { task, intent } = fire({ allowedCategories: ["local-write", "read"] }, { everyMinutes: 1 });
    now = instantSchema.parse("2026-12-17T08:05:30.000Z");
    expect(fireDueTimers(deps).fired).toEqual([intent.intentId]);
    expect(pending(task)).toBe(repository.path);
    expect(pending(matchAndPark().task)).toBe(repository.path);
    for (const state of ["paused", "active"] as const) {
      const localProjectRequest = state === "paused" ? intent.localProjectRequest : request();
      expect(updateAutomation(deps, { intentId: intent.intentId, principalId: owner, change: { state, localProjectRequest } }).ok).toBe(true);
      expect(pending(task)).toBeUndefined();
    }
    now = instantSchema.parse("2026-12-17T08:06:00.000Z");
    expect(fireDueTimers(deps).fired).toEqual([intent.intentId]);
    expect(pending(matchAndPark().task)).toBe(repository.path);
  });

  it("does not trust a copied task, a different owner, a missing run or a failed run", () => {
    const { task, run } = fire();
    expect(scheduledProjectScope(deps, task, "prin_other", "pending")).toBeUndefined();
    expect(scheduledProjectScope({ ...deps, nodeId: "node_peer" }, task, owner, "pending")).toBeUndefined();
    expect(pending({ ...task, revision: task.revision + 1 })).toBeUndefined();
    expect(pending({ ...task, goal: "A different goal" })).toBeUndefined();
    const copy = { ...task, taskId: "task_copy" };
    upsertTask(deps.db, copy);
    expect(pending(copy)).toBeUndefined();
    setIntentRunState(deps.db, run.runId, "failed", now);
    expect(pending(task)).toBeUndefined();
  });

  it("compares the stored task to the automation even if the changed task is read back", () => {
    const { task } = fire();
    for (const change of [
      { goal: "A different goal" }, { executionNodeId: "node_peer" }, { waitingCapabilityRef: "project.file.read@1" },
      { resources: [{ ...repository, path: "other" }] },
    ]) {
      upsertTask(deps.db, { ...task, ...change });
      expect(pending(getTask(deps.db, task.taskId)!)).toBeUndefined();
    }
  });

  it("requires the same local conversation, owner and action even when the stored timestamp is unchanged", () => {
    const { task, intent } = fire();
    const consumed = getPersistentIntent(deps.db, intent.intentId)!;
    for (const change of [
      { conversationId: "conv_other" }, { principalId: "prin_other" }, { do: { ...action, executor: "node_peer" } },
      { do: { ...action, grantId: "grant_peer" } }, { do: { ...action, goal: "A different goal" } },
    ]) {
      putPersistentIntent(deps.db, { ...consumed, ...change });
      expect(pending(task)).toBeUndefined();
    }
    putPersistentIntent(deps.db, consumed);
    expect(pending(task)).toBe(repository.path);
    deps.db.prepare("UPDATE conversation_authority SET home_node_id = ? WHERE conversation_id = ?").run("node_peer", conversationId);
    expect(pending(task)).toBeUndefined();
  });

  it.each<[string, Partial<TaskAction>]>([
    ["a read-only task", { allowedCategories: ["read"] }],
    ["write without read", { allowedCategories: ["local-write"] }],
    ["additional effects", { allowedCategories: ["read", "local-write", "external-write"] }],
    ["an additional repository", { resources: [repository, { ...repository, path: "other" }] }],
    ["a writable folder", { resources: [{ kind: "folder", access: "write", path: repository.path }] }],
  ])("excludes %s", (_label, change) => {
    expect(pending(fire(change).task)).toBeUndefined();
  });

  it("rejects an ingested lookalike while the actual timer slot is still due", () => {
    const intent = scheduleTask();
    now = at;
    expect(ingestSignal(deps, {
      source: { kind: "timer", sourceId: `timer:${intent.intentId}` }, topic: TIMER_TOPIC,
      subject: { type: "automation", id: intent.intentId }, occurredAt: at, payload: { scheduledAt: at },
      provenance: { via: "node timer" }, dedupeKey: `timer:${intent.intentId}:${at}`,
    }).ok).toBe(true);
    expect(pending(matchAndPark().task)).toBeUndefined();
  });

  it("rejects a signal that lost its recorded local provenance or was not processed", () => {
    const { task, run } = fire();
    const { signal } = getSignalDelivery(deps.db, run.signalId)!;
    const replace = deps.db.prepare("UPDATE signal_deliveries SET document = ? WHERE signal_id = ?");
    for (const change of [
      { provenance: { via: "paired node" } }, { source: { ...signal.source, kind: "external" } },
      { dedupeKey: "other" }, { payload: { scheduledAt: at, instructions: "extra" } },
    ]) {
      replace.run(JSON.stringify({ ...signal, ...change }), run.signalId);
      expect(pending(task)).toBeUndefined();
    }
    replace.run("{", run.signalId);
    expect(pending(task)).toBeUndefined();
    replace.run(JSON.stringify(signal), run.signalId);
    expect(pending(task)).toBe(repository.path);
    settleSignalDelivery(deps.db, run.signalId, "dead", now);
    expect(pending(task)).toBeUndefined();
  });
});
