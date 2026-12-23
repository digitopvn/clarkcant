import type { ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ConversationId, Instant, Principal, TaskRecord } from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask, type ConductorDeps } from "@clarkcant/core";
import { appendEvent, getTask, taskEventDocuments } from "@clarkcant/storage";

import { validateArgs } from "../src/application/capability-invoke.ts";
import { taskWorkSource } from "../src/bootstrap/runtime-bootstrap.ts";
import { bootRuntime, type Runtime } from "../src/node.ts";
import { createTaskDispatcher, settlingEvidence } from "../src/task-dispatch.ts";
import { runWorkerProcess, type WorkerProcessResult } from "../src/worker-process.ts";
import { readWorkerUsage } from "../src/worker-usage.ts";
import { createWorkSupervisor } from "../src/work-supervisor.ts";
import { createWorkTools } from "../src/work-tools.ts";

/**
 * The dispatch vertical slice.
 *
 * Before this, `ConductorDeps.runTask` was declared and never called from anywhere: a task the
 * conductor marked `dispatched` had a capability chosen for it and nothing that ran it. These tests
 * exercise the dispatcher that closes that gap — a bounded worker pool, a lease per capability, root
 * confinement, and the run's evidence settling the task through the same state machine every other
 * path in this repository uses.
 *
 * Two of the tests below inject `runWorker` rather than spawning a real process, because the only
 * adapter this environment can run is the fake one, and the fake adapter never calls a tool on its
 * own — a plain `prompt()` produces text, not evidence — so a scripted success or a hung run has to
 * be simulated to be deterministic. The "real worker" test spawns an actual child process with no
 * injection at all, to prove the wiring itself: brief file, `node` invocation, JSON record read back,
 * and the honest `not-verified` outcome a session that called no tool always reports.
 */

const AT = "2026-09-21T09:00:00.000Z" as Instant;
const CONVERSATION_ID = "conv_dispatch_test" as ConversationId;
const PRINCIPAL: Principal = {
  principalId: "user_test",
  kind: "user",
  nodeId: "node_test" as never,
};

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "cc-task-dispatch-"));
}

interface TestNode {
  runtime: Runtime;
  conductor: ConductorDeps;
  close: () => void;
}

function testNode(): TestNode {
  const runtime = bootRuntime({ dataDir: tempDir(), label: "task dispatch test node" });
  runtime.db
    .prepare("INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)")
    .run(CONVERSATION_ID, runtime.identity.nodeId, AT, AT);
  let counter = 0;
  const conductor: ConductorDeps = {
    db: runtime.db,
    nodeId: runtime.identity.nodeId,
    now: () => AT,
    newId: (prefix) => {
      counter += 1;
      return `${prefix}_${counter}`;
    },
    sampleRecipes: [],
    validateProps: () => ({ ok: true }),
  };
  return { runtime, conductor, close: () => runtime.close() };
}

/** A task already in `dispatched`, exactly as `handleUserMessage` leaves it before calling `runTask`. */
function dispatchedTask(conductor: ConductorDeps, executionNodeId: string, budget?: TaskRecord["budget"]): TaskRecord {
  const task = createTask(conductor, {
    conversationId: CONVERSATION_ID,
    goal: "read the report",
    principal: PRINCIPAL,
    ...(budget === undefined ? {} : { budget }),
  });
  applyTaskEvent(conductor, task.taskId, "resolve.start");
  advanceResolving(conductor, task.taskId, { kind: "ready", executionNodeId });
  applyTaskEvent(conductor, task.taskId, "dispatch.acknowledged");
  const dispatched = getTask(conductor.db, task.taskId);
  if (dispatched === undefined) throw new Error("test setup: task disappeared right after dispatch");
  return dispatched;
}

function fakeWorkerResult(
  evidence: WorkerProcessResult["record"]["evidence"],
  usage: WorkerProcessResult["usage"] = { turns: 1 },
): WorkerProcessResult {
  return {
    adapter: "fake",
    adapterVersion: "fake-1.0.0",
    stopReason: "settled",
    withheldCapabilities: [],
    record: {
      runId: "run_fake",
      taskId: "task_fake",
      taskRevision: 0,
      executionNodeId: "node_test",
      leaseEpoch: 1,
      startedAt: AT,
      endedAt: AT,
      evidence,
    },
    usage,
  };
}

let node: TestNode | undefined;

afterEach(() => {
  node?.close();
  node = undefined;
});

describe("a local worker's reported usage", () => {
  const usage = {
    turns: 2, tokens: 45, inputTokens: 12, outputTokens: 8,
    cacheReadTokens: 20, cacheWriteTokens: 5, estimatedCostUsd: 0.000213,
  };

  async function dispatch({ conductor }: TestNode, change?: (result: WorkerProcessResult) => void) {
    const { nodeId, db } = conductor;
    const { taskId } = dispatchedTask(conductor, nodeId);
    const result = fakeWorkerResult([{ kind: "file-diff", summary: "private evidence", verdict: "verified", observedAt: AT }], usage);
    const outcomes: string[] = [];
    const dispatcher = createTaskDispatcher({
      conductor, projectRoots: () => [], ownedRoots: () => [],
      onSettled: ({ outcome }) => outcomes.push(outcome),
      workerModel: {
        available: () => true,
        launch: async () => ({
          model: { provider: "local", id: "test" }, via: "configured", credential: "private", credentialSource: "stored",
        }),
      },
      runWorker: async ({ brief }) => {
        const { runId, taskRevision, leaseEpoch } = brief;
        result.record = { ...result.record, taskId, runId, taskRevision, leaseEpoch, executionNodeId: nodeId };
        result.adapter = "real";
        result.model = "local/test";
        change?.(result);
        return result;
      },
    });
    dispatcher.dispatch({ taskId, capabilityRef: "project.file.read@1", executionNodeId: nodeId });
    expect(await dispatcher.drain(2_000)).toBe(true);
    expect(outcomes).toEqual(["succeeded"]);
    expect(getTask(db, taskId)?.state).toBe("succeeded");
    return { db, run: result.record, documents: taskEventDocuments(db, { taskId, kind: "worker.usage" }) };
  }

  it("stores only the measured numbers and their run binding and rejects ambiguous readback", async () => {
    node = testNode();
    const { run, documents, db } = await dispatch(node);
    const { runId, taskId, taskRevision, executionNodeId, leaseEpoch } = run;
    expect(documents).toEqual([{ version: 1, runId, taskId, taskRevision, executionNodeId, leaseEpoch, ...usage }]);
    expect(readWorkerUsage(db, CONVERSATION_ID, run)).toEqual(usage);
    expect(readWorkerUsage(db, "conv_other", run)).toBeUndefined();
    expect(readWorkerUsage(db, CONVERSATION_ID, { ...run, runId: "run_other" })).toBeUndefined();
    expect(readWorkerUsage(db, CONVERSATION_ID, { ...run, leaseEpoch: leaseEpoch + 1 })).toBeUndefined();
    expect(readWorkerUsage(db, CONVERSATION_ID, { ...run, taskRevision: taskRevision + 1 })).toBeUndefined();
    appendEvent(db, {
      eventId: node.conductor.newId("evt"), nodeId: executionNodeId, conversationId: CONVERSATION_ID,
      kind: "worker.usage", stream: "task", taskId, runId, document: documents[0], occurredAt: AT,
    });
    expect(readWorkerUsage(db, CONVERSATION_ID, run)).toBeUndefined();
  });

  it.each([
    { runId: "run_other" }, { taskId: "task_other" }, { taskRevision: 99 }, { leaseEpoch: 99 }, { executionNodeId: "node_other" },
  ])("does not attribute a mismatched report %j to the admitted run", async (mismatch) => {
    node = testNode();
    const { documents } = await dispatch(node, (result) => Object.assign(result.record, mismatch));
    expect(documents).toEqual([]);
  });

  it("leaves unmeasured work without a usage event", async () => {
    node = testNode();
    const { documents } = await dispatch(node, (result) => { delete result.usage; });
    expect(documents).toEqual([]);
  });
});

describe("dispatching a task runs a worker", () => {
  it.each([false, true])("refuses a delayed dispatch after storage closes, with admission closed: %s", async (closeAdmission) => {
    node = testNode();
    const task = dispatchedTask(node.conductor, node.runtime.identity.nodeId);
    let workers = 0;
    let settlements = 0;
    const dispatcher = createTaskDispatcher({
      conductor: node.conductor,
      projectRoots: () => [],
      ownedRoots: () => [],
      onSettled: () => { settlements += 1; },
      runWorker: async () => { workers += 1; return fakeWorkerResult([]); },
    });
    const input = { taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: node.runtime.identity.nodeId };
    if (closeAdmission) dispatcher.close();
    node.close();
    node = undefined;
    const queued = await new Promise<boolean>((resolve) => setImmediate(() => resolve(dispatcher.dispatch(input))));
    await vi_flush();
    expect(queued).toBe(false);
    expect(workers).toBe(0);
    expect(settlements).toBe(0);
    expect(dispatcher.runningCount()).toBe(0);
    expect(dispatcher.queuedCount()).toBe(0);
  });

  it("succeeds and settles the task through verification when the run produces verified evidence", async () => {
    node = testNode();
    const task = dispatchedTask(node.conductor, node.runtime.identity.nodeId);
    const settled: { outcome: string; message: string }[] = [];

    const dispatcher = createTaskDispatcher({
      conductor: node.conductor,
      projectRoots: () => [],
      ownedRoots: () => [],
      onSettled: (input) => settled.push({ outcome: input.outcome, message: input.message }),
      runWorker: async () =>
        fakeWorkerResult([
          { kind: "file-diff", summary: "applied the change", verdict: "verified", observedAt: AT },
        ]),
    });

    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: node.runtime.identity.nodeId });
    await vi_flush();

    expect(settled).toEqual([{ outcome: "succeeded", message: "applied the change" }]);
    const after = getTask(node.conductor.db, task.taskId);
    expect(after?.state).toBe("succeeded");
  });

  it("fails the task when the run produces no verified evidence", async () => {
    node = testNode();
    const task = dispatchedTask(node.conductor, node.runtime.identity.nodeId);
    const settled: { outcome: string }[] = [];

    const dispatcher = createTaskDispatcher({
      conductor: node.conductor,
      projectRoots: () => [],
      ownedRoots: () => [],
      onSettled: (input) => settled.push({ outcome: input.outcome }),
      runWorker: async () =>
        fakeWorkerResult([
          { kind: "absent", summary: "nothing was demonstrated", verdict: "not-verified", observedAt: AT },
        ]),
    });

    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: node.runtime.identity.nodeId });
    await vi_flush();

    expect(settled).toEqual([{ outcome: "failed" }]);
    const after = getTask(node.conductor.db, task.taskId);
    expect(after?.state).toBe("failed");
  });

  it("runs a real worker child process, which honestly reports not-verified and fails the task", async () => {
    node = testNode();
    const task = dispatchedTask(node.conductor, node.runtime.identity.nodeId);
    const settled: { outcome: string; message: string }[] = [];

    // No `runWorker` injected: this spawns `apps/worker/src/main.ts` as a real child process with the
    // fake adapter. The fake adapter never calls a tool on a bare `prompt()`, so the session settles
    // having demonstrated nothing — the honest `not-verified` outcome, produced by a real process this
    // time rather than by a script.
    const dispatcher = createTaskDispatcher({
      conductor: node.conductor,
      projectRoots: () => [],
      ownedRoots: () => [],
      onSettled: (input) => settled.push({ outcome: input.outcome, message: input.message }),
      timeoutMs: 20_000,
    });

    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: node.runtime.identity.nodeId });
    await waitUntil(() => settled.length > 0, 20_000);

    expect(settled[0]?.outcome).toBe("failed");
    const after = getTask(node.conductor.db, task.taskId);
    expect(after?.state).toBe("failed");
  }, 25_000);

  it("refuses a project root this node does not own, without starting a worker", async () => {
    node = testNode();
    const task = dispatchedTask(node.conductor, node.runtime.identity.nodeId);
    const settled: { outcome: string; message: string }[] = [];
    let workerCalled = false;

    const dispatcher = createTaskDispatcher({
      conductor: node.conductor,
      // A root the dispatcher is asked to grant, and an owned set that plainly does not include it.
      projectRoots: () => ["/definitely-not-an-owned-root"],
      ownedRoots: () => ["/somewhere/this/node/actually/owns"],
      onSettled: (input) => settled.push({ outcome: input.outcome, message: input.message }),
      runWorker: async () => {
        workerCalled = true;
        return fakeWorkerResult([]);
      },
    });

    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: node.runtime.identity.nodeId });
    await vi_flush();

    expect(workerCalled).toBe(false);
    expect(settled[0]?.outcome).toBe("failed");
    expect(settled[0]?.message).toContain("refused");
    const after = getTask(node.conductor.db, task.taskId);
    expect(after?.state).toBe("failed");
  });

  it("records a named stop before the worker exits and leaves the other worker running", async () => {
    node = testNode();
    const { conductor, runtime } = node;
    const executionNodeId = runtime.identity.nodeId;
    const first = dispatchedTask(conductor, executionNodeId).taskId;
    const second = dispatchedTask(conductor, executionNodeId).taskId;
    const parked = createTask(conductor, { conversationId: CONVERSATION_ID, principal: PRINCIPAL, goal: "wait" });
    applyTaskEvent(conductor, parked.taskId, "resolve.start");
    applyTaskEvent(conductor, parked.taskId, "resolve.need_input");
    // Keep two real worker processes waiting at the host channel, independent of provider or machine speed.
    const scriptPath = join(runtime.dataDir, "read-context.json");
    writeFileSync(scriptPath, JSON.stringify([{ callTool: { name: "read_context", params: {} }, reply: "read" }]));
    const workers = new Map<string, ChildProcess>();
    const waiting = new Set<string>();
    const settled = new Map<string, string>();
    const supervisor = createWorkSupervisor();
    let afterConfirmation: string | undefined;
    const dispatcher = createTaskDispatcher({
      conductor,
      projectRoots: () => [],
      ownedRoots: () => [],
      onSettled: ({ taskId, outcome }) => {
        settled.set(taskId, outcome);
        // The dispatcher still holds the run for cleanup, but its outcome is now recorded.
        if (taskId === first) afterConfirmation = supervisor.cancel(taskId);
      },
      runWorker: (options) => runWorkerProcess({
        ...options,
        scriptPath,
        brief: { ...options.brief, contextItems: 1 },
        onChild: (child) => {
          workers.set(options.brief.taskId, child);
          options.onChild?.(child);
        },
        onContext: () => {
          waiting.add(options.brief.taskId);
          return new Promise<never>(() => undefined);
        },
      }),
    });
    supervisor.addSource(taskWorkSource(conductor, dispatcher));
    const stop = createWorkTools({ conversationId: CONVERSATION_ID, supervisor: () => supervisor })
      .find((tool) => tool.name === "stop_work");
    if (stop === undefined) throw new Error("stop_work should be available");
    const state = (taskId: string) => getTask(conductor.db, taskId)?.state;
    try {
      // The dispatcher leases a capability per run. Each worker needs its own lease.
      expect(dispatcher.dispatch({ taskId: first, capabilityRef: "project.file.read@1", executionNodeId })).toBe(true);
      expect(dispatcher.dispatch({ taskId: second, capabilityRef: "project.file.write@1", executionNodeId })).toBe(true);
      await waitUntil(() => waiting.size === 2, 20_000);
      const target = workers.get(first);
      const other = workers.get(second);
      if (target === undefined || other === undefined) throw new Error("both workers should have started");

      expect(validateArgs(stop.parameters, {})).toEqual({ ok: true });
      expect(validateArgs(stop.parameters, { workId: first })).toEqual({ ok: true });
      expect(validateArgs(stop.parameters, { workId: [first, second] }).ok).toBe(false);
      expect(validateArgs(stop.parameters, { all: true }).ok).toBe(false);
      const choice = await stop.execute({});
      expect(choice.text).toContain(first);
      expect(choice.text).toContain(second);
      expect((await stop.execute({ workId: parked.taskId })).text).toContain("No running work");
      expect(state(parked.taskId)).toBe("waiting_input");
      expect([state(first), state(second)]).toEqual(["running", "running"]);

      expect((await stop.execute({ workId: first })).text).toContain(`Stop requested for ${first}.`);
      expect(state(first)).toBe("cancel_requested");
      expect(settled.has(first)).toBe(false);
      expect((await stop.execute({ workId: first })).text).toContain("Waiting for confirmation");
      await waitUntil(() => !dispatcher.holds(first), 10_000);
      expect(target.exitCode !== null || target.signalCode !== null).toBe(true);
      expect(state(first)).toBe("cancelled");
      expect(settled.get(first)).toBe("cancelled");
      expect(afterConfirmation).toBe("stopped");
      expect(state(second)).toBe("running");
      expect(dispatcher.holds(second)).toBe(true);
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
      expect(settled.has(second)).toBe(false);
    } finally {
      dispatcher.stopAll();
      expect(await dispatcher.drain(10_000)).toBe(true);
    }
  }, 45_000);

  it("kills a running worker on stop, and reports how many it stopped", async () => {
    node = testNode();
    const task = dispatchedTask(node.conductor, node.runtime.identity.nodeId);
    const settled: { outcome: string; message: string }[] = [];
    let killed = false;
    let fail: ((cause: Error) => void) | undefined;

    const dispatcher = createTaskDispatcher({
      conductor: node.conductor,
      projectRoots: () => [],
      ownedRoots: () => [],
      onSettled: (input) => settled.push({ outcome: input.outcome, message: input.message }),
      // A killed worker process rejects, as `runWorkerProcess` does for a child that exits on a signal.
      runWorker: async (options) => {
        options.onChild?.({
          kill: () => {
            killed = true;
            fail?.(new Error("the worker exited on SIGKILL"));
          },
        } as never);
        await new Promise<void>((_resolve, reject) => {
          fail = reject;
        });
        return fakeWorkerResult([]);
      },
    });

    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: node.runtime.identity.nodeId });
    await waitUntil(() => dispatcher.runningCount() === 1, 2_000);

    const stopped = dispatcher.stopAll();
    expect(stopped).toBe(1);
    expect(killed).toBe(true);
    await waitUntil(() => settled.length > 0, 2_000);
    expect(settled[0]?.message).toContain("stopped on request");
    // Settled through the state machine, not left `running` for the next boot to call uncertain.
    expect(getTask(node.conductor.db, task.taskId)?.state).toBe("failed");
  });

  it("kills a worker and fails the task when its wall-clock budget is exhausted", async () => {
    node = testNode();
    const task = dispatchedTask(node.conductor, node.runtime.identity.nodeId, { maxWallClockMs: 50, maxDelegationDepth: 4 });
    const settled: { outcome: string; message: string }[] = [];
    let killed = false;
    let release: ((cause: Error) => void) | undefined;

    const dispatcher = createTaskDispatcher({
      conductor: node.conductor,
      projectRoots: () => [],
      ownedRoots: () => [],
      onSettled: (input) => settled.push({ outcome: input.outcome, message: input.message }),
      // A worker that never settles on its own — the shape the wall-clock timer exists to bound. It
      // only ends when killed, and then rejects, exactly as a real worker process does when its child
      // exits on a signal.
      runWorker: async (options) => {
        options.onChild?.({
          kill: () => {
            killed = true;
            release?.(new Error("the worker exited on SIGKILL"));
          },
        } as never);
        await new Promise<void>((_resolve, reject) => {
          release = reject;
        });
        return fakeWorkerResult([]);
      },
    });

    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: node.runtime.identity.nodeId });
    await waitUntil(() => settled.length > 0, 2_000);

    expect(killed).toBe(true);
    expect(settled[0]?.outcome).toBe("failed");
    expect(settled[0]?.message).toContain("wall-clock budget");
    expect(settled[0]?.message).toContain("50");
    const after = getTask(node.conductor.db, task.taskId);
    expect(after?.state).toBe("failed");
  });

  it("refuses to accept a run whose usage exceeded the task's token budget, even with verified evidence", async () => {
    node = testNode();
    const task = dispatchedTask(node.conductor, node.runtime.identity.nodeId, { maxTokens: 100, maxDelegationDepth: 4 });
    const settled: { outcome: string; message: string }[] = [];

    const dispatcher = createTaskDispatcher({
      conductor: node.conductor,
      projectRoots: () => [],
      ownedRoots: () => [],
      onSettled: (input) => settled.push({ outcome: input.outcome, message: input.message }),
      runWorker: async () =>
        fakeWorkerResult(
          [{ kind: "file-diff", summary: "applied the change", verdict: "verified", observedAt: AT }],
          { turns: 3, tokens: 150 },
        ),
    });

    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: node.runtime.identity.nodeId });
    await vi_flush();

    expect(settled[0]?.outcome).toBe("failed");
    expect(settled[0]?.message).toContain("token budget");
    expect(settled[0]?.message).toContain("150");
    const after = getTask(node.conductor.db, task.taskId);
    expect(after?.state).toBe("failed");
  });
});

/** Let queued microtasks (the dispatcher's own `.then` chain) run before asserting. */
async function vi_flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("condition was never met within the timeout");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("the evidence a task settles on", () => {
  const piece = (summary: string, verdict: "verified" | "contradicted" | "unverified") => ({ summary, verdict });

  it("is the last thing verified when everything was", () => {
    expect(settlingEvidence([piece("wrote the fix", "verified"), piece("opened the pull request", "verified")])?.summary).toBe(
      "opened the pull request",
    );
  });

  it("is the first thing that was not, however much succeeded after it", () => {
    // A failed test followed by a successful push is a failed task: the push does not make the test pass.
    const evidence = [piece("wrote the fix", "verified"), piece("tests failed", "contradicted"), piece("pushed", "verified")];
    expect(settlingEvidence(evidence)?.summary).toBe("tests failed");
    expect(settlingEvidence([piece("could not tell", "unverified"), piece("pushed", "verified")])?.summary).toBe("could not tell");
  });

  it("is nothing when there is none", () => {
    expect(settlingEvidence([])).toBeUndefined();
  });
});
