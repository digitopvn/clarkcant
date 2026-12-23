import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ConversationId, Instant, Principal } from "@clarkcant/contracts";
import { acquireLease, advanceResolving, applyTaskEvent, createTask, type ConductorDeps } from "@clarkcant/core";
import { allRows, getTask } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { bootRuntime, type Runtime } from "../src/node.ts";
import { createTaskDispatcher, stopTask, type TaskDispatcher, type TaskDispatcherDeps } from "../src/task-dispatch.ts";
import { recoverUnfinishedWork } from "../src/work-recovery.ts";
import type { WorkerProcessResult } from "../src/worker-process.ts";

/**
 * Two tasks that need the same capability at once.
 *
 * A capability is given to one run at a time, so the second has to wait. It waits in the dispatcher's queue: the person
 * who approved both is told it is waiting, can stop it, and never sees it fail for being second.
 */

const READ = "project.file.read@1";
const WRITE = "project.code.change@1";
const CONVERSATION = "conv_turns" as ConversationId;

let dir: string;
let runtime: Runtime;
let conductor: ConductorDeps;
let dispatcher: TaskDispatcher;
/** Every dispatcher a test built, so none outlives the storage it writes to. */
let built: TaskDispatcher[];
/** Runs whose worker is going, by task, each ended by calling its entry. */
let going: Map<string, () => void>;
/** Every worker that was ever started, in order. */
let started: string[];
let settled: { taskId: string; outcome: string; code: string | undefined; ran: boolean | undefined; message: string }[];
let turns: { taskId: string; state: string }[];

const now = (): Instant => new Date().toISOString() as Instant;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cc-task-turns-"));
  runtime = bootRuntime({ dataDir: dir, label: "turns" });
  runtime.db.prepare("INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)")
    .run(CONVERSATION, runtime.identity.nodeId, now(), now());
  let counter = 0;
  conductor = {
    db: runtime.db, nodeId: runtime.identity.nodeId, now, sampleRecipes: [], validateProps: () => ({ ok: true }),
    newId: (prefix) => `${prefix}_${String(counter += 1)}`,
  };
  going = new Map();
  started = [];
  settled = [];
  turns = [];
  built = [];
  dispatcher = build();
});

afterEach(async () => {
  for (const one of built) {
    one.close();
    one.stopAll();
  }
  for (const end of going.values()) end();
  for (const one of built) await one.drain(5_000);
  if (runtime.db.isOpen) runtime.close();
  await removeTestDirectory(dir);
});

function build(change: Partial<TaskDispatcherDeps> = {}): TaskDispatcher {
  const one = createTaskDispatcher({
    conductor, projectRoots: () => [], ownedRoots: () => [],
    onSettled: ({ taskId, outcome, reason, ran, message }) => { settled.push({ taskId, outcome, code: reason?.code, ran, message }); },
    onTurn: ({ taskId, state }) => { turns.push({ taskId, state }); },
    runWorker: async ({ brief }) => {
      started.push(brief.taskId);
      await new Promise<void>((resolve) => { going.set(brief.taskId, resolve); });
      going.delete(brief.taskId);
      return done(brief.taskId);
    },
    ...change,
  });
  built.push(one);
  return one;
}

function done(taskId: string): WorkerProcessResult {
  const at = now();
  return {
    adapter: "fake", adapterVersion: "fake-1.0.0", stopReason: "settled", withheldCapabilities: [], usage: { turns: 1 },
    record: {
      runId: "run_fake", taskId, taskRevision: 0, executionNodeId: conductor.nodeId, leaseEpoch: 1, startedAt: at, endedAt: at,
      evidence: [{ kind: "file-diff", summary: "done", verdict: "verified", observedAt: at }],
    },
  };
}

function start(goal: string, capabilityRef = READ): string {
  const principal: Principal = { principalId: "user_test", kind: "user", nodeId: conductor.nodeId as never };
  const { taskId } = createTask(conductor, { conversationId: CONVERSATION, goal, principal });
  applyTaskEvent(conductor, taskId, "resolve.start");
  advanceResolving(conductor, taskId, { kind: "ready", executionNodeId: conductor.nodeId });
  applyTaskEvent(conductor, taskId, "dispatch.acknowledged");
  dispatcher.dispatch({ taskId, capabilityRef, executionNodeId: conductor.nodeId });
  return taskId;
}

const stateOf = (taskId: string): string | undefined => getTask(runtime.db, taskId)?.state;
const running = (taskId: string) => expect.poll(() => going.has(taskId)).toBe(true);

describe("two tasks that need the same capability", () => {
  it("lets the second wait its turn, says so once, and runs it when the first has ended", async () => {
    const first = start("read the report");
    const second = start("read the notes");
    const third = start("read the minutes");
    await running(first);
    await expect.poll(() => turns).toEqual([{ taskId: second, state: "waiting" }, { taskId: third, state: "waiting" }]);
    expect(dispatcher.work().map(({ workId, state }) => [workId, state])).toEqual([[first, "running"], [second, "queued"], [third, "queued"]]);
    expect(started).toEqual([first]);

    going.get(first)?.();
    await running(second);
    // One at a time to the end: the third waits for the second as the second did for the first, and is not told again.
    expect(started).toEqual([first, second]);
    going.get(second)?.();
    await running(third);
    going.get(third)?.();
    await expect.poll(() => settled.map(({ taskId, outcome }) => [taskId, outcome]))
      .toEqual([[first, "succeeded"], [second, "succeeded"], [third, "succeeded"]]);
    expect(turns).toEqual([
      { taskId: second, state: "waiting" }, { taskId: third, state: "waiting" },
      { taskId: second, state: "started" }, { taskId: third, state: "started" },
    ]);
  });

  it("does not hold back a task that needs something else", async () => {
    const first = start("read the report");
    const second = start("read the notes");
    const other = start("change the code", WRITE);
    await running(first);
    await running(other);
    expect(stateOf(second)).toBe("running");
    expect(started).toEqual([first, other]);
    await expect.poll(() => turns).toEqual([{ taskId: second, state: "waiting" }]);
  });

  it("stops one that is waiting without starting it, and leaves the one that runs alone", async () => {
    const first = start("read the report");
    const second = start("read the notes");
    await expect.poll(() => turns).toHaveLength(1);
    expect(stopTask(conductor, dispatcher, second)).toMatchObject({ ok: true, changed: true });
    await expect.poll(() => stateOf(second)).toBe("cancelled");
    expect(settled).toEqual([expect.objectContaining({ taskId: second, outcome: "cancelled", code: "stopped-before-start", ran: false })]);
    going.get(first)?.();
    await expect.poll(() => stateOf(first)).toBe("succeeded");
    expect(started).toEqual([first]);
  });

  it("gives up after the longest wait, says the task never ran, and holds only so many", async () => {
    dispatcher = build({ capabilityWaitMs: 150, maxQueued: 1 });
    const first = start("read the report");
    const second = start("read the notes");
    const third = start("read the minutes");
    await expect.poll(() => settled.find(({ taskId }) => taskId === third)?.code).toBe("queue-full");
    await expect.poll(() => settled.find(({ taskId }) => taskId === second)).toMatchObject({ outcome: "failed", code: "capability-busy", ran: false });
    expect(settled.find(({ taskId }) => taskId === second)?.message).toContain("the task was not run and can be retried");
    going.get(first)?.();
    await expect.poll(() => stateOf(first)).toBe("succeeded");
    expect(started).toEqual([first]);
  });

  it("waits out a hold left behind by a node that went down, instead of failing", async () => {
    const lease = acquireLease(conductor, { resourceNodeId: conductor.nodeId, resourceId: READ, resourceKind: "capability", ttlMs: 400 });
    expect(lease.ok).toBe(true);
    const task = start("read the report");
    await expect.poll(() => turns).toEqual([{ taskId: task, state: "waiting" }]);
    expect(started).toEqual([]);
    await running(task);
    going.get(task)?.();
    await expect.poll(() => stateOf(task)).toBe("succeeded");
  });

  it("never runs twice across a restart, whether it had started or was still waiting", async () => {
    const first = start("read the report");
    const second = start("read the notes");
    await running(first);
    await expect.poll(() => turns).toHaveLength(1);

    // The node goes down with both open. What the next one finds is what is written down.
    dispatcher = build();
    const again: string[] = [];
    recoverUnfinishedWork({
      db: runtime.db, nodeId: conductor.nodeId, nodeBootId: "boot_next", machineBootId: undefined, now, newId: conductor.newId,
      policyMode: () => "autonomous",
      report: (_conversation, text) => { again.push(text); }, rerun: () => false,
    });
    expect([stateOf(first), stateOf(second)]).toEqual(["uncertain", "uncertain"]);
    expect(again).toHaveLength(2);
    // Sent once more, by a late peer or a second click: a task that was called uncertain is not picked up again.
    for (const taskId of [first, second]) dispatcher.dispatch({ taskId, capabilityRef: READ, executionNodeId: conductor.nodeId });
    await dispatcher.drain(2_000);
    expect(started).toEqual([first]);
    expect(allRows(runtime.db, "SELECT 1 FROM runs")).toEqual([]);
  });
});
