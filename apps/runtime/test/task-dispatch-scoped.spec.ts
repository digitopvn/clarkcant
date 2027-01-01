import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_EXECUTION_POLICY_CONFIG,
  type ConversationId,
  type Instant,
  type IntentOrigin,
  type PersistentIntent,
  type Principal,
  type TaskRecord,
  type TaskResource,
} from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask, registerCapability, resourceCapabilities, type ConductorDeps } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK, managedBranchFor, workerCapabilitiesFor } from "@clarkcant/project-work";
import { getTask, putPersistentIntent, putPeerAllowance } from "@clarkcant/storage";

import type { CommandToolDeps } from "../src/node-tools.ts";
import { bootRuntime, type Runtime } from "../src/node.ts";
import { ownedResources } from "../src/preflight.ts";
import { listRunningCommands } from "../src/run-command.ts";
import { createTaskDispatcher, type TaskDispatcher, type TaskDispatcherDeps } from "../src/task-dispatch.ts";
import { taskGrant } from "../src/delegation.ts";
import { runWorkerProcess, type WorkerProcessResult } from "../src/worker-process.ts";
import { RUNS_ANYWHERE } from "./scope-fixtures.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * What a dispatched task may touch, decided from the task.
 *
 * A task a person asks for in the conversation keeps the node's folders, as it always has. Work nobody is watching — an
 * automation, a peer, the node's own — names the folders and repositories it may touch and gets exactly those; one that
 * names none never gets a worker. A repository is worked on in a worktree the node makes of it, and the commands the
 * worker needs go to the host over the worker's own channel rather than to a shell of the worker's.
 */

const AT = "2026-09-29T09:00:00.000Z" as Instant;
const CONVERSATION_ID = "conv_scoped_dispatch" as ConversationId;
const PRINCIPAL: Principal = { principalId: "user_test", kind: "user", nodeId: "node_test" as never };
const AUTOMATION: IntentOrigin = {
  kind: "persistent",
  principalId: "user_test",
  intentId: "intent_1",
  triggerSignalId: "signal_1",
  allowedCategories: ["read", "local-write"],
};

let cleanup: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  // Taken first, so a step that throws never leaves its siblings to run again after the next test. Every step runs even
  // when one before it threw, so a stuck run still has its node closed and its folders removed; the first error is the
  // one reported.
  const steps = cleanup.reverse();
  cleanup = [];
  let failed: { cause: unknown } | undefined;
  for (const step of steps) {
    try {
      await step();
    } catch (cause) {
      failed ??= { cause };
    }
  }
  if (failed !== undefined) throw failed.cause;
}, 40_000);

function tempDir(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(() => removeTestDirectory(path));
  return path;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeRepo(parent: string, name = "repo"): string {
  const path = join(parent, name);
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--initial-branch=main"]);
  git(path, ["config", "user.email", "test@example.invalid"]);
  git(path, ["config", "user.name", "Test"]);
  git(path, ["config", "core.autocrlf", "false"]);
  // Whether this machine signs commits, and with what, is not what these tests are about.
  git(path, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(path, "readme.txt"), "original\n", "utf8");
  git(path, ["add", "."]);
  git(path, ["commit", "-m", "initial"]);
  return path;
}

function testNode(): { runtime: Runtime; conductor: ConductorDeps } {
  const runtime = bootRuntime({ dataDir: tempDir("cc-scoped-node-"), label: "scoped dispatch test node" });
  // A test may have closed it already, the way a node's shutdown does.
  cleanup.push(() => {
    if (runtime.db.isOpen) runtime.close();
  });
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
  return { runtime, conductor };
}

function dispatchedTask(
  conductor: ConductorDeps,
  executionNodeId: string,
  input: { taskId?: string; origin?: IntentOrigin; resources?: TaskResource[]; budget?: NonNullable<TaskRecord["budget"]> },
): TaskRecord {
  const task = createTask(conductor, {
    conversationId: CONVERSATION_ID,
    goal: "change the repository",
    principal: PRINCIPAL,
    ...input,
  });
  applyTaskEvent(conductor, task.taskId, "resolve.start");
  advanceResolving(conductor, task.taskId, { kind: "ready", executionNodeId });
  applyTaskEvent(conductor, task.taskId, "dispatch.acknowledged");
  const dispatched = getTask(conductor.db, task.taskId);
  if (dispatched === undefined) throw new Error("test setup: task disappeared right after dispatch");
  return dispatched;
}

function verifiedResult(): WorkerProcessResult {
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
      evidence: [{ kind: "file-diff", summary: "done", verdict: "verified", observedAt: AT }],
    },
    usage: { turns: 1 },
  };
}

function commandDeps(fallback: string): CommandToolDeps {
  return {
    autonomy: () => ({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "autonomous", ...RUNS_ANYWHERE }),
    resources: () => ownedResources([fallback]),
    fallbackCwd: () => fallback,
    guardrails: async () => ({ status: "allow" }),
    newId: () => `op_${Math.random().toString(36).slice(2)}`,
  };
}

async function waitUntil(condition: () => boolean, timeoutMs: number, describe?: () => string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(describe?.() ?? `condition not met within ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * A dispatcher whose runs end before the test's node and folders go.
 *
 * A run goes on after it reports: it takes its worktrees away with `git worktree remove`, run in the repository. The
 * worktree's folder is gone from disk before that git has exited, and the repository is still its working directory
 * until it does. Removing the repository then is refused on Windows, and closing the node under a run that is still
 * writing its lease fails it. Cleanup runs in reverse, so this wait comes before both.
 */
function dispatcherFor(deps: TaskDispatcherDeps): TaskDispatcher {
  const dispatcher = createTaskDispatcher(deps);
  cleanup.push(() =>
    waitUntil(
      () => dispatcher.runningCount() === 0 && dispatcher.queuedCount() === 0,
      30_000,
      () =>
        `the dispatcher still has ${String(dispatcher.runningCount())} running / ${String(dispatcher.queuedCount())} queued runs after 30 s`,
    ),
  );
  return dispatcher;
}

describe("work nobody asked for in the conversation names what it may touch", () => {
  it("never routes a damaged symbol edit as a general task with the owner's roots or command access", async () => {
    const { conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const routes: string[] = [];
    const refusals: string[] = [];
    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => { routes.push("default roots"); return [owned]; },
      ownedRoots: () => [owned],
      workerModel: { available: () => true, launch: async () => { routes.push("model"); return undefined; } },
      commandDeps: () => { routes.push("commands"); return commandDeps(owned); },
      onSettled: (input) => {
        if (input.outcome === "failed" && input.ran === false) refusals.push(input.taskId);
      },
    });
    const origin = { kind: "interactive", principalId: PRINCIPAL.principalId, turnOrigin: "person" };
    const damaged = [
      { taskId: "task_symbol_missing", origin: null },
      { taskId: "task_symbol_dropped", origin },
      { taskId: "task_other", origin: { ...origin, symbolEdit: null } },
      { taskId: "task_mixed", origin: { ...AUTOMATION, symbolEdit: {} } },
    ];
    for (const entry of damaged) {
      const { taskId } = dispatchedTask(conductor, conductor.nodeId, { taskId: entry.taskId });
      conductor.db.prepare("UPDATE tasks SET origin=? WHERE task_id=?").run(
        entry.origin === null ? null : JSON.stringify(entry.origin), taskId,
      );
      dispatcher.dispatch({ taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: conductor.nodeId });
      expect(await dispatcher.drain(5_000)).toBe(true);
    }
    expect(routes).toEqual([]);
    expect(refusals).toEqual(damaged.map((entry) => entry.taskId));
  });

  it("refuses an automation's task that named no folder, before any worker exists", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const task = dispatchedTask(conductor, runtime.identity.nodeId, { origin: AUTOMATION });
    let workerStarted = false;
    const settled: { outcome: string; message: string }[] = [];

    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => [owned],
      ownedRoots: () => [owned],
      onSettled: (input) => settled.push({ outcome: input.outcome, message: input.message }),
      runWorker: async () => {
        workerStarted = true;
        return verifiedResult();
      },
    });
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: runtime.identity.nodeId });
    await waitUntil(() => settled.length > 0, 5_000);

    expect(workerStarted).toBe(false);
    expect(settled[0]?.outcome).toBe("failed");
    expect(settled[0]?.message).toContain("named none");
    expect(getTask(conductor.db, task.taskId)?.origin).toEqual(AUTOMATION);
  });

  it("gives a task exactly the folders it named, writable only where it said so", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const readable = join(owned, "docs");
    const writable = join(owned, "src");
    const notGiven = join(owned, "private");
    for (const path of [readable, writable, notGiven]) mkdirSync(path, { recursive: true });
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: AUTOMATION,
      resources: [
        { kind: "folder", path: readable, access: "read" },
        { kind: "folder", path: writable, access: "write" },
      ],
    });
    let brief: Parameters<typeof runWorkerProcess>[0] | undefined;
    const settled: string[] = [];

    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => [owned],
      ownedRoots: () => [owned],
      commandDeps: () => commandDeps(owned),
      onSettled: (input) => settled.push(input.outcome),
      runWorker: async (options) => {
        brief = options;
        return verifiedResult();
      },
    });
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
    await waitUntil(() => settled.length > 0, 5_000);

    expect(brief?.brief.projectRoots).toEqual([readable, writable]);
    expect(brief?.brief.writableRoots).toEqual([writable]);
    expect(brief?.brief.projectRoots).not.toContain(notGiven);
    expect(brief?.brief.allowedCapabilityRefs).toEqual([
      "project.code.change@1",
      "project.file.read@1",
      "project.command.run@1",
    ]);
    // A worker that may write may ask the host for commands; that channel exists only then.
    expect(typeof brief?.onCommand).toBe("function");
  });

  it("refuses a named folder this node does not own", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const foreign = tempDir("cc-scoped-foreign-");
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: AUTOMATION,
      resources: [{ kind: "folder", path: foreign, access: "write" }],
    });
    let workerStarted = false;
    const settled: string[] = [];

    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => [owned],
      ownedRoots: () => [owned],
      onSettled: (input) => settled.push(input.message),
      runWorker: async () => {
        workerStarted = true;
        return verifiedResult();
      },
    });
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
    await waitUntil(() => settled.length > 0, 5_000);

    expect(workerStarted).toBe(false);
    expect(settled[0]).toContain("not a root this node owns");
  });

  it("gives a standing run the real folder behind a link, and refuses one that now leads elsewhere", async () => {
    const { runtime, conductor } = testNode();
    const real = realpathSync.native(tempDir("cc-scoped-real-"));
    const root = join(tempDir("cc-scoped-link-"), "owned");
    symlinkSync(real, root, "junction");
    for (const name of ["kept", "swapped", "other"]) mkdirSync(join(real, name));
    putPersistentIntent(conductor.db, {
      intentId: "intent_1", principalId: "user_test", conversationId: "conv_1", state: "active", revision: 0,
      when: { topic: "timer.fired" }, createdAt: conductor.now(), updatedAt: conductor.now(),
      envelope: {
        version: 1, allowedEffects: ["read", "local-write"],
        resources: ["kept", "swapped"].map((name) => ({ kind: "folder", path: join(real, name), access: "read" })),
      },
    } as unknown as PersistentIntent);
    const settled: string[] = [];
    const given: (readonly string[])[] = [];
    const dispatcher = dispatcherFor({
      conductor, projectRoots: () => [root], ownedRoots: () => [root],
      onSettled: (input) => settled.push(input.message),
      runWorker: async (options) => {
        given.push(options.brief.projectRoots);
        return verifiedResult();
      },
    });
    const run = async (name: string) => {
      const task = dispatchedTask(conductor, runtime.identity.nodeId, {
        origin: AUTOMATION, resources: [{ kind: "folder", path: join(root, name), access: "read" }],
      });
      if (name === "swapped") {
        rmdirSync(join(real, name));
        symlinkSync(join(real, "other"), join(real, name), "junction");
      }
      const before = settled.length;
      dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: runtime.identity.nodeId });
      await waitUntil(() => settled.length > before, 5_000);
    };
    await run("kept");
    expect(given).toEqual([[join(real, "kept")]]);
    await run("swapped");
    expect(given).toHaveLength(1);
    expect(settled[1]).toContain("not a root this node owns");
  });

  it("ends a standing run whose folder is swapped for a link while it goes, and accepts one only emptied", async () => {
    const { runtime, conductor } = testNode();
    const owned = realpathSync.native(tempDir("cc-scoped-moved-"));
    for (const name of ["given", "emptied", "private"]) mkdirSync(join(owned, name));
    putPersistentIntent(conductor.db, {
      intentId: "intent_1", principalId: "user_test", conversationId: "conv_1", state: "active", revision: 0,
      when: { topic: "timer.fired" }, createdAt: conductor.now(), updatedAt: conductor.now(),
      envelope: {
        version: 1, allowedEffects: ["read", "local-write"],
        resources: ["given", "emptied"].map((name) => ({ kind: "folder", path: join(owned, name), access: "write" })),
      },
    } as unknown as PersistentIntent);
    const settled: { outcome: string; message: string }[] = [];
    const replies: { kind: string; text: string }[] = [];
    let during: (options: Parameters<typeof runWorkerProcess>[0]) => Promise<void> = async () => {};
    const dispatcher = dispatcherFor({
      conductor, projectRoots: () => [owned], ownedRoots: () => [owned],
      commandDeps: () => commandDeps(owned),
      onSettled: (input) => settled.push(input),
      runWorker: async (options) => {
        await during(options);
        return verifiedResult();
      },
    });
    const run = async (name: string) => {
      const task = dispatchedTask(conductor, runtime.identity.nodeId, {
        origin: AUTOMATION, resources: [{ kind: "folder", path: join(owned, name), access: "write" }],
      });
      const before = settled.length;
      dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
      await waitUntil(() => settled.length > before, 5_000);
    };

    during = async () => {
      rmdirSync(join(owned, "emptied"));
      mkdirSync(join(owned, "emptied"));
    };
    await run("emptied");
    expect(settled[0]?.message).not.toContain("no longer leads");

    during = async (options) => {
      rmdirSync(join(owned, "given"));
      symlinkSync(join(owned, "private"), join(owned, "given"), "junction");
      replies.push(await options.onCommand!({ command: "echo after" }) as { kind: string; text: string });
    };
    await run("given");
    expect(replies[0]?.kind).toBe("refused");
    expect(settled[1]?.outcome).toBe("failed");
    expect(settled[1]?.message).toContain("no longer leads where it did");
  });

  it("briefs a standing run with no more than its envelope gives", async () => {
    // What an envelope records is what a worker is offered, for both kinds of folder work.
    expect(resourceCapabilities([{ kind: "folder", path: "/a", access: "write" }])).toEqual([...workerCapabilitiesFor(CONTROLLED_CODE_TASK.ref)]);
    expect(resourceCapabilities([{ kind: "folder", path: "/a", access: "read" }])).toEqual([...workerCapabilitiesFor("project.file.read@1")]);

    const { runtime, conductor } = testNode();
    const owned = realpathSync.native(tempDir("cc-scoped-given-"));
    const give = (capabilities: string[]) => putPersistentIntent(conductor.db, {
      intentId: "intent_1", principalId: "user_test", conversationId: "conv_1", state: "active", revision: 0,
      when: { topic: "timer.fired" }, createdAt: conductor.now(), updatedAt: conductor.now(),
      envelope: {
        version: 1, allowedEffects: ["read", "local-write"], capabilities, resources: [{ kind: "folder", path: owned, access: "write" }],
        // A routine as the node records it also names who runs it and its limits; neither is a wider folder.
        executor: { nodeIds: [runtime.identity.nodeId] }, budget: { maxTokens: 50_000 },
      },
    } as unknown as PersistentIntent);
    const settled: string[] = [];
    const briefs: Parameters<typeof runWorkerProcess>[0][] = [];
    const dispatcher = dispatcherFor({
      conductor, projectRoots: () => [owned], ownedRoots: () => [owned], commandDeps: () => commandDeps(owned),
      onSettled: (input) => settled.push(input.message),
      runWorker: async (options) => {
        briefs.push(options);
        return verifiedResult();
      },
    });
    const run = async () => {
      const task = dispatchedTask(conductor, runtime.identity.nodeId, {
        origin: AUTOMATION, resources: [{ kind: "folder", path: owned, access: "write" }],
      });
      const before = settled.length;
      dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
      await waitUntil(() => settled.length > before, 5_000);
    };
    give(["project.code.change@1", "project.file.read@1"]);
    await run();
    expect(briefs[0]?.brief.allowedCapabilityRefs).toEqual(["project.code.change@1", "project.file.read@1"]);
    expect(briefs[0]?.onCommand).toBeUndefined();
    give(["project.file.read@1"]);
    await run();
    expect(briefs).toHaveLength(1);
    expect(settled[1]).toContain("was not given project.code.change@1");
  });

  it("does not let a link carry a peer's work out of the node's folders or into its data folder", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    mkdirSync(join(owned, "kept"));
    symlinkSync(tempDir("cc-scoped-foreign-"), join(owned, "escape"), "junction");
    symlinkSync(runtime.dataDir, join(owned, "data"), "junction");
    const settled: string[] = [];
    const given: (readonly string[])[] = [];
    const dispatcher = dispatcherFor({
      conductor, dataDir: runtime.dataDir, projectRoots: () => [owned], ownedRoots: () => [owned, runtime.dataDir],
      onSettled: (input) => settled.push(input.message),
      runWorker: async (options) => {
        given.push(options.brief.projectRoots);
        return verifiedResult();
      },
    });
    for (const name of ["kept", "escape", "data"]) {
      const task = dispatchedTask(conductor, runtime.identity.nodeId, {
        origin: { kind: "delegated", principalId: "user_test", peerNodeId: "node_peer", delegationId: "del_1", allowedCategories: [] } as IntentOrigin,
        resources: [{ kind: "folder", path: join(owned, name), access: "read" }],
      });
      const before = settled.length;
      dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: runtime.identity.nodeId });
      await waitUntil(() => settled.length > before, 5_000);
    }
    expect(given).toEqual([[join(realpathSync.native(owned), "kept")]]);
    expect(settled.slice(1).every((message) => message.includes("not a root this node owns"))).toBe(true);
  });

  it("holds a followed link to what the peer was allowed, not only to what the node owns", async () => {
    const { runtime, conductor } = testNode();
    const owned = realpathSync.native(tempDir("cc-scoped-owned-"));
    for (const name of ["shared", "private"]) mkdirSync(join(owned, name));
    // Allowed by name and since swapped for a link: one to a folder it was not given, one to a folder it was.
    symlinkSync(join(owned, "private"), join(owned, "swapped"), "junction");
    symlinkSync(join(owned, "shared"), join(owned, "alias"), "junction");
    const allowance = taskGrant({
      grantId: "alw_1", ownerPrincipalId: "user_test", senderNodeId: "node_peer", receiverNodeId: runtime.identity.nodeId,
      resources: ["shared", "swapped", "alias"].map((name) => ({ kind: "folder", path: join(owned, name), access: "read" })),
      allowedCategories: [], expiresAt: "2099-01-01T00:00:00.000Z" as Instant,
    });
    if (!allowance.ok) throw new Error(allowance.message);
    putPeerAllowance(conductor.db, {
      peerNodeId: "node_peer", ownerPrincipalId: "user_test", conversationId: "conv_1", grant: allowance.grant, at: AT,
    });
    const settled: string[] = [];
    const given: (readonly string[])[] = [];
    const dispatcher = dispatcherFor({
      conductor, projectRoots: () => [owned], ownedRoots: () => [owned],
      onSettled: (input) => settled.push(input.message),
      runWorker: async (options) => {
        given.push(options.brief.projectRoots);
        return verifiedResult();
      },
    });
    for (const name of ["swapped", "alias"]) {
      const task = dispatchedTask(conductor, runtime.identity.nodeId, {
        origin: { kind: "delegated", principalId: "user_test", peerNodeId: "node_peer", delegationId: "del_1", allowedCategories: [] } as IntentOrigin,
        resources: [{ kind: "folder", path: join(owned, name), access: "read" }],
      });
      const before = settled.length;
      dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: runtime.identity.nodeId });
      await waitUntil(() => settled.length > before, 5_000);
    }
    expect(settled[0]).toContain("not a root this node owns");
    expect(given).toEqual([[join(owned, "shared")]]);

    // A folder allowed for reading and since swapped for a link is not a way to what lies below where it leads.
    mkdirSync(join(owned, "private", "sub"));
    const below = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: { kind: "delegated", principalId: "user_test", peerNodeId: "node_peer", delegationId: "del_1", allowedCategories: [] } as IntentOrigin,
      resources: [{ kind: "folder", path: join(owned, "swapped", "sub"), access: "read" }],
    });
    dispatcher.dispatch({ taskId: below.taskId, capabilityRef: "project.file.read@1", executionNodeId: runtime.identity.nodeId });
    await waitUntil(() => settled.length > 2, 5_000);
    expect(settled[2]).toContain("not a root this node owns");
    expect(given).toHaveLength(1);
  });

  it("still refuses a link on the way to a folder once what the peer was allowed has run out", async () => {
    const { runtime, conductor } = testNode();
    const owned = realpathSync.native(tempDir("cc-scoped-owned-"));
    mkdirSync(join(owned, "private", "leaf"), { recursive: true });
    mkdirSync(join(owned, "shared"));
    // Allowed to write `shared`, the peer left a link where `shared/mid` was.
    symlinkSync(join(owned, "private"), join(owned, "shared", "mid"), "junction");
    const allowance = taskGrant({
      grantId: "alw_1", ownerPrincipalId: "user_test", senderNodeId: "node_peer", receiverNodeId: runtime.identity.nodeId,
      resources: [
        { kind: "folder", path: join(owned, "shared"), access: "write" },
        { kind: "folder", path: join(owned, "shared", "mid", "leaf"), access: "read" },
      ],
      allowedCategories: [], expiresAt: "2000-01-01T00:00:00.000Z" as Instant,
    });
    if (!allowance.ok) throw new Error(allowance.message);
    putPeerAllowance(conductor.db, {
      peerNodeId: "node_peer", ownerPrincipalId: "user_test", conversationId: "conv_1", grant: allowance.grant, at: AT,
    });
    const settled: string[] = [];
    const given: (readonly string[])[] = [];
    const dispatcher = dispatcherFor({
      conductor, projectRoots: () => [owned], ownedRoots: () => [owned],
      onSettled: (input) => settled.push(input.message),
      runWorker: async (options) => {
        given.push(options.brief.projectRoots);
        return verifiedResult();
      },
    });
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: { kind: "delegated", principalId: "user_test", peerNodeId: "node_peer", delegationId: "del_1", allowedCategories: [] } as IntentOrigin,
      resources: [{ kind: "folder", path: join(owned, "shared", "mid", "leaf"), access: "read" }],
    });
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: runtime.identity.nodeId });
    await waitUntil(() => settled.length > 0, 5_000);
    expect(settled[0]).toContain("not a root this node owns");
    expect(given).toEqual([]);
  });

  it("makes a standing run's worktree where a repository link was checked to lead, only inside what the node owns", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const inside = makeRepo(owned, "target");
    const foreign = makeRepo(tempDir("cc-scoped-foreign-"), "foreign");
    symlinkSync(inside, join(owned, "linked"), "junction");
    symlinkSync(foreign, join(owned, "escape"), "junction");
    putPersistentIntent(conductor.db, {
      intentId: "intent_1", principalId: "user_test", conversationId: "conv_1", state: "active", revision: 0,
      when: { topic: "timer.fired" }, createdAt: conductor.now(), updatedAt: conductor.now(),
      envelope: {
        version: 1, allowedEffects: ["read", "local-write"],
        resources: [inside, foreign].map((path) => ({ kind: "repository", path: realpathSync.native(path) })),
      },
    } as unknown as PersistentIntent);
    const settled: string[] = [];
    const sources: string[] = [];
    const dispatcher = dispatcherFor({
      conductor, projectRoots: () => [owned], ownedRoots: () => [owned],
      worktreesDir: () => join(runtime.dataDir, "worktrees"),
      onSettled: (input) => settled.push(input.message),
      runWorker: async (options) => {
        const tree = options.brief.projectRoots[0]!;
        sources.push(realpathSync.native(git(tree, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim()));
        return verifiedResult();
      },
    });
    for (const name of ["linked", "escape"]) {
      const task = dispatchedTask(conductor, runtime.identity.nodeId, {
        origin: AUTOMATION, resources: [{ kind: "repository", path: join(owned, name) }],
      });
      const before = settled.length;
      dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
      await waitUntil(() => settled.length > before, 30_000);
    }
    expect(sources).toEqual([realpathSync.native(join(inside, ".git"))]);
    expect(settled[1]).toContain("not a root this node owns");
    expect(git(foreign, ["worktree", "list", "--porcelain"]).match(/^worktree /gm)).toHaveLength(1);
  }, 60_000);

  it("keeps a person's own task on the node's folders when it named none", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {});
    let brief: Parameters<typeof runWorkerProcess>[0] | undefined;
    const settled: string[] = [];

    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => [owned],
      ownedRoots: () => [owned],
      onSettled: (input) => settled.push(input.outcome),
      runWorker: async (options) => {
        brief = options;
        return verifiedResult();
      },
    });
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: "project.file.read@1", executionNodeId: runtime.identity.nodeId });
    await waitUntil(() => settled.length > 0, 5_000);

    expect(getTask(conductor.db, task.taskId)?.origin).toEqual({ kind: "interactive", principalId: "user_test" });
    expect(brief?.brief.projectRoots).toEqual([owned]);
    expect(brief?.brief.writableRoots).toBeUndefined();
    expect(settled).toEqual(["succeeded"]);
  });
});

describe("a repository is worked on in the task's own worktree", () => {
  it("runs a real worker whose command commits on the task's branch, and leaves the person's tree alone", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const repo = makeRepo(owned);
    // Something the person is in the middle of, which nothing the task does may touch.
    writeFileSync(join(repo, "readme.txt"), "a person's unsaved thought\n", "utf8");
    const worktreesDir = join(tempDir("cc-scoped-data-"), "worktrees");

    registerCapability(
      { db: conductor.db, nodeId: runtime.identity.nodeId },
      {
        ...CONTROLLED_CODE_TASK,
        executionNodeId: runtime.identity.nodeId as never,
        readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true },
      },
    );
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: AUTOMATION,
      resources: [{ kind: "repository", path: repo }],
      budget: { maxWallClockMs: 10_000, maxDelegationDepth: 4 },
    });

    // The model's one tool call: a command, which the worker cannot run itself and asks the host for.
    const scriptFile = join(tempDir("cc-scoped-script-"), "script.json");
    writeFileSync(
      scriptFile,
      JSON.stringify([
        {
          callTool: { name: "run_command", params: { command: "git commit --allow-empty -m task-change", why: "record the change" } },
          reply: "committed",
        },
      ]),
      "utf8",
    );

    const settled: { outcome: string; message: string }[] = [];
    const kept: string[] = [];
    let givenRoots: readonly string[] = [];
    let advancedDuringInspection = false;
    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => [owned],
      ownedRoots: () => [owned],
      worktreesDir: () => worktreesDir,
      commandDeps: () => commandDeps(owned),
      onWorktreeKept: (input) => kept.push(input.path),
      onSettled: (input) => settled.push({ outcome: input.outcome, message: input.message }),
      timeoutMs: 30_000,
      runWorker: async (options) => {
        givenRoots = options.brief.projectRoots;
        const result = await runWorkerProcess({ ...options, scriptPath: scriptFile });
        // Let the worker return and its broker drain. Only the host is inspecting Git when the
        // worker's original deadline passes on the next event-loop turn.
        setImmediate(() => {
          advancedDuringInspection = settled.length === 0;
          vi.advanceTimersByTime(10_001);
        });
        return result;
      },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
      expect(await dispatcher.drain(30_000)).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    expect(advancedDuringInspection).toBe(true);
    expect(settled[0]?.outcome).toBe("succeeded");
    // The worker was given the worktree, never the repository the person has open.
    expect(givenRoots).toHaveLength(1);
    expect(givenRoots[0]?.startsWith(worktreesDir)).toBe(true);
    // The commit is on the task's branch; the person's branch and unsaved work are where they were.
    const branch = managedBranchFor(task.taskId);
    expect(git(repo, ["log", "-1", "--format=%s", branch])).toBe("task-change");
    expect(git(repo, ["log", "-1", "--format=%s", "main"])).toBe("initial");
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(readFileSync(join(repo, "readme.txt"), "utf8")).toBe("a person's unsaved thought\n");
    // A clean worktree is taken away when the task ends — after it settles, so the run's end is waited for — and its
    // branch stays. Not the folder's disappearance: git removes the folder before it has finished and exited.
    await waitUntil(() => !dispatcher.holds(task.taskId), 10_000);
    expect(existsSync(givenRoots[0] ?? "")).toBe(false);
    expect(kept).toEqual([]);
  }, 40_000);

  it("gives each repository of one task its own worktree, and takes them all away when it ends", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const app = makeRepo(owned, "app");
    const docs = makeRepo(owned, "docs");
    for (const repo of [app, docs]) writeFileSync(join(repo, "readme.txt"), "a person's unsaved thought\n", "utf8");
    const worktreesDir = join(tempDir("cc-scoped-data-"), "worktrees");
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: AUTOMATION,
      resources: [
        { kind: "repository", path: app },
        { kind: "repository", path: docs },
      ],
    });

    const settled: { outcome: string; message: string }[] = [];
    const kept: string[] = [];
    let given: { read: readonly string[]; write: readonly string[] } = { read: [], write: [] };
    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => [owned],
      ownedRoots: () => [owned],
      worktreesDir: () => worktreesDir,
      commandDeps: () => commandDeps(owned),
      onWorktreeKept: (input) => kept.push(input.path),
      onSettled: (input) => settled.push({ outcome: input.outcome, message: input.message }),
      // The worker changes and commits in each worktree it was given.
      runWorker: async (options) => {
        given = { read: options.brief.projectRoots, write: options.brief.writableRoots ?? [] };
        for (const path of options.brief.writableRoots ?? []) {
          writeFileSync(join(path, "readme.txt"), "the task's change\n", "utf8");
          git(path, ["commit", "-am", "task change"]);
        }
        return verifiedResult();
      },
    });
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
    await waitUntil(() => settled.length > 0, 10_000);

    expect(settled[0]?.outcome).toBe("succeeded");
    expect(given.write).toHaveLength(2);
    expect(given.write[0]).not.toBe(given.write[1]);
    expect(given.write.every((path) => path.startsWith(join(worktreesDir, task.taskId)))).toBe(true);
    expect(given.read).toEqual(given.write);
    const branch = managedBranchFor(task.taskId);
    for (const repo of [app, docs]) {
      expect(git(repo, ["show", `${branch}:readme.txt`])).toBe("the task's change");
      expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
      expect(readFileSync(join(repo, "readme.txt"), "utf8")).toBe("a person's unsaved thought\n");
    }
    // Both clean worktrees go when the task ends, and so does the task's folder that held them.
    await waitUntil(() => !dispatcher.holds(task.taskId), 10_000);
    expect(kept).toEqual([]);
    expect(existsSync(join(worktreesDir, task.taskId))).toBe(false);
  }, 30_000);

  it("refuses a repository task on a node that keeps no place for worktrees, rather than working in place", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const repo = makeRepo(owned);
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: AUTOMATION,
      resources: [{ kind: "repository", path: repo }],
    });
    let workerStarted = false;
    const settled: string[] = [];

    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => [owned],
      ownedRoots: () => [owned],
      onSettled: (input) => settled.push(input.message),
      runWorker: async () => {
        workerStarted = true;
        return verifiedResult();
      },
    });
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
    await waitUntil(() => settled.length > 0, 5_000);

    expect(workerStarted).toBe(false);
    expect(settled[0]).toContain("worker was never started");
  });
});

describe("stopping a task stops the commands its worker started on the host", () => {
  it("closes admission while a real worker command is still under review", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: AUTOMATION, resources: [{ kind: "folder", path: owned, access: "write" }],
    });
    const scriptPath = join(tempDir("cc-scoped-script-"), "script.json");
    writeFileSync(scriptPath, JSON.stringify([{
      callTool: { name: "run_command", params: { command: "mkdir after-stop" } }, reply: "Finished.",
    }]), "utf8");
    let reviewing = false;
    let release!: () => void;
    const review = new Promise<void>((resolve) => { release = resolve; });
    const audited: string[] = [];
    const settled: string[] = [];
    const dispatcher = dispatcherFor({
      conductor, projectRoots: () => [owned], ownedRoots: () => [owned],
      onSettled: (result) => settled.push(result.message),
      commandDeps: () => ({
        ...commandDeps(owned),
        guardrails: async () => {
          reviewing = true;
          await review;
          return { status: "allow" };
        },
        audit: (event) => audited.push(event.outcome),
      }),
      runWorker: (options) => runWorkerProcess({ ...options, scriptPath }),
    });
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
    try {
      await waitUntil(() => reviewing, 15_000);
      // The dispatcher can also be stopped directly, without a prior cancellation in the database.
      expect(dispatcher.stop(task.taskId)).toBe(true);
      expect(getTask(conductor.db, task.taskId)?.state).toBe("running");
    } finally {
      release();
    }
    expect(await dispatcher.drain(15_000)).toBe(true);
    expect(settled).toHaveLength(1);
    expect(audited).toEqual(["refused"]);
    expect(existsSync(join(owned, "after-stop"))).toBe(false);
  }, 35_000);

  it("ends a long command when the task is stopped", async () => {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const work = join(owned, "work");
    mkdirSync(work, { recursive: true });
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: AUTOMATION,
      resources: [{ kind: "folder", path: work, access: "write" }],
    });
    let commandReply: unknown;
    let release: ((cause: Error) => void) | undefined;
    const settled: string[] = [];

    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => [owned],
      ownedRoots: () => [owned],
      commandDeps: () => commandDeps(owned),
      onSettled: (input) => settled.push(input.message),
      runWorker: async (options) => {
        options.onChild?.({ kill: () => release?.(new Error("the worker exited on SIGKILL")) } as never);
        const long = process.platform === "win32" ? "ping -n 30 127.0.0.1" : "sleep 30";
        commandReply = await options.onCommand?.({ command: long });
        await new Promise<void>((_resolve, reject) => {
          release = reject;
        });
        return verifiedResult();
      },
    });
    const started = Date.now();
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
    await waitUntil(() => listRunningCommands().some((running) => running.taskId === task.taskId), 10_000);

    expect(dispatcher.stop(task.taskId)).toBe(true);
    await waitUntil(() => commandReply !== undefined, 15_000);
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(listRunningCommands().some((running) => running.taskId === task.taskId)).toBe(false);
    release?.(new Error("the worker exited on SIGKILL"));
    await waitUntil(() => settled.length > 0, 5_000);
    expect(settled[0]).toContain("stopped on request");
  }, 30_000);
});

describe("a node that closes waits for its tasks to tidy up", () => {
  /** A repository task whose worker waits until the test lets it end. */
  function heldRepositoryRun(): {
    runtime: Runtime;
    dispatcher: TaskDispatcher;
    task: TaskRecord;
    worktreesDir: string;
    kept: string[];
    settled: string[];
    started: () => boolean;
    finish: () => void;
  } {
    const { runtime, conductor } = testNode();
    const owned = tempDir("cc-scoped-owned-");
    const repo = makeRepo(owned);
    const worktreesDir = join(tempDir("cc-scoped-data-"), "worktrees");
    const task = dispatchedTask(conductor, runtime.identity.nodeId, {
      origin: AUTOMATION,
      resources: [{ kind: "repository", path: repo }],
    });
    const kept: string[] = [];
    const settled: string[] = [];
    let workerStarted = false;
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispatcher = dispatcherFor({
      conductor,
      projectRoots: () => [owned],
      ownedRoots: () => [owned],
      worktreesDir: () => worktreesDir,
      commandDeps: () => commandDeps(owned),
      onWorktreeKept: (input) => kept.push(input.path),
      onSettled: (input) => settled.push(input.message),
      runWorker: async () => {
        workerStarted = true;
        await held;
        return verifiedResult();
      },
    });
    dispatcher.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
    return { runtime, dispatcher, task, worktreesDir, kept, settled, started: () => workerStarted, finish: () => release?.() };
  }

  it("keeps the database open until a run that outlasts the grace has finished", async () => {
    const run = heldRepositoryRun();
    await waitUntil(run.started, 10_000);

    // The node's shutdown: refuse new work, stop what runs, wait for the dispatcher, then close the database.
    run.dispatcher.close();
    run.dispatcher.stopAll();
    let openWhenClosed: boolean | undefined;
    const closed = run.dispatcher.drain(10_000).then((drained) => {
      openWhenClosed = run.runtime.db.isOpen;
      run.runtime.close();
      return drained;
    });

    // Past any fixed grace, the run is still tidying up, and the database is still under it.
    expect(await run.dispatcher.drain(200)).toBe(false);
    expect(run.runtime.db.isOpen).toBe(true);
    expect(run.dispatcher.holds(run.task.taskId)).toBe(true);

    run.finish();
    expect(await closed).toBe(true);
    expect(openWhenClosed).toBe(true);
    expect(run.settled).toHaveLength(1);
    expect(run.dispatcher.runningCount()).toBe(0);
    // Its clean worktree went before the database closed.
    expect(run.kept).toEqual([]);
    expect(existsSync(join(run.worktreesDir, run.task.taskId))).toBe(false);
  }, 30_000);

  it("still takes a run's worktrees away when the database closed under it", async () => {
    const run = heldRepositoryRun();
    await waitUntil(run.started, 10_000);

    // Waited on before the database goes, so the run's own failure to report is not left unhandled.
    const drained = run.dispatcher.drain(10_000);
    run.runtime.close();
    run.finish();

    expect(await drained).toBe(true);
    expect(run.kept).toEqual([]);
    expect(existsSync(join(run.worktreesDir, run.task.taskId))).toBe(false);
  }, 30_000);
});
