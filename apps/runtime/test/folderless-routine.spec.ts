import { taskSettledText } from "../src/task-settled-text.ts";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_EXECUTION_POLICY_CONFIG, type CapabilityDescriptor, type EffectCategory, type Instant } from "@clarkcant/contracts";
import {
  advanceResolving,
  applyTaskEvent,
  askedAgain,
  clearEmergencyStop,
  createTask,
  EXECUTION_POLICY_PREFERENCE_KEY,
  getCapability,
  registerCapability,
  requestEmergencyStop,
  updateReadiness,
  writeRegisteredPreference,
} from "@clarkcant/core";
import { allRows, getTask, listPersistentIntents } from "@clarkcant/storage";

import type { CapabilityInvokeDeps } from "../src/application/capability-invoke.ts";
import { startAutomationService, type AutomationService } from "../src/automation-service.ts";
import { resumeTasksWaitingOnCapability } from "../src/capability-waiters.ts";
import { createAutomationTools } from "../src/automation-tools.ts";
import { routineCapabilityProblem } from "../src/routine-capabilities.ts";
import type { ServiceHost } from "../src/service-host.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createTaskDispatcher } from "../src/task-dispatch.ts";
import { runWorkerProcess, type WorkerProcessOptions } from "../src/worker-process.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * A routine with no folder: it may call only the installed capabilities it was given, through the node's own gate.
 *
 * The node, the dispatcher and the worker process are real; the package service behind the capabilities is a fixture
 * that records what reached it.
 */

const AT = "2026-10-05T08:00:00.000Z" as Instant;
const LIST = "com.example.notes.list@1";
const SEND = "com.example.post.send@1";

let dir: string;
let services: NodeServices;
let service: AutomationService | undefined;
let calls: { ref: string; args: Record<string, unknown> }[];
let briefs: WorkerProcessOptions["brief"][];
let settled: { outcome: string; message: string }[];
let conversationId: string;
let clock: Instant;
const made: string[] = [];

const host = {
  serves: (ref: string) => (ref === LIST || ref === SEND ? { packageId: "com.example.notes", generationId: "gen_1" } : undefined),
  visibleToModel: () => true,
  execution: () => undefined,
  call: async (ref: string, args: Record<string, unknown>) => {
    calls.push({ ref, args });
    return { content: "ba ghi chú" };
  },
} as unknown as ServiceHost;

function descriptor(ref: string, effectCategory: EffectCategory): CapabilityDescriptor {
  return {
    ref: ref as CapabilityDescriptor["ref"],
    executionNodeId: services.runtime.identity.nodeId as CapabilityDescriptor["executionNodeId"],
    summary: ref,
    resourceKinds: ["workspace"],
    effectCategory,
    supportsCancellation: true,
    requiresConnection: false,
    readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true },
    uiAffordances: [],
  };
}

/** Dispatch with a real worker process whose scripted model calls `tool`. */
function withDispatcher(
  tool: { name: string; params: Record<string, unknown> },
  model?: "with-model" | "no-model",
  folders: () => readonly string[] = () => [dir],
): void {
  const scriptPath = join(dir, "script.json");
  writeFileSync(scriptPath, JSON.stringify([{ callTool: tool, reply: "xong" }]), "utf8");
  const capabilities = (): CapabilityInvokeDeps => ({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    principalId: services.runtime.identity.ownerPrincipalId,
    newId: services.conductor.newId,
    serviceHost: host,
  });
  const dispatcher = createTaskDispatcher({
    conductor: services.conductor,
    projectRoots: folders,
    ownedRoots: folders,
    ownerPrincipalId: () => services.runtime.identity.ownerPrincipalId,
    capabilities,
    onSettled: ({ outcome, message }) => settled.push({ outcome, message }),
    ...(model === undefined
      ? {}
      : {
          workerModel: {
            available: () => model === "with-model",
            launch: async () => ({ model: { provider: "fixture", id: "scripted" }, via: "model", credentialSource: "none" }) as never,
          },
        }),
    runWorker: (options) => {
      briefs.push(options.brief);
      // The worker process and its tools are real; only the model's words are scripted.
      return runWorkerProcess({ ...options, adapter: "fake", scriptPath, timeoutMs: 20_000 });
    },
  });
  services.taskDispatch = dispatcher;
  services.conductor.runTask = (input) => void dispatcher.dispatch(input);
}

beforeEach(() => {
  clock = AT;
  dir = mkdtempSync(join(tmpdir(), "cc-folderless-"));
  services = bootNodeServices({ dataDir: dir, label: "folderless node" });
  calls = [];
  briefs = [];
  settled = [];
  conversationId = "conv_folderless";
  services.runtime.db
    .prepare("INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)")
    .run(conversationId, services.runtime.identity.nodeId, AT, AT);
  const registry = { db: services.runtime.db, nodeId: services.runtime.identity.nodeId };
  registerCapability(registry, descriptor("project.file.read@1", "read"));
  registerCapability(registry, descriptor(LIST, "read"));
  registerCapability(registry, descriptor(SEND, "communication"));
  service = startAutomationService(services, { intervalMs: 3_600_000, now: () => clock });
  services.automation = service;
});

afterEach(async () => {
  service?.stop();
  services.runtime.close();
  await removeTestDirectory(dir);
  for (const folder of made.splice(0)) await removeTestDirectory(folder);
});

function create(params: Record<string, unknown>, owned: string[] = [dir]): Promise<{ text: string }> {
  const tool = createAutomationTools({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    principalId: services.runtime.identity.ownerPrincipalId,
    conversationId,
    now: () => AT,
    newId: services.conductor.newId,
    ownedRoots: () => owned,
    routineCapabilityProblem: (ref) => routineCapabilityProblem(host, ref),
  }).find((candidate) => candidate.name === "create_automation")!;
  return tool.execute(params as never) as Promise<{ text: string }>;
}

const routine = { summary: "Tóm tắt ghi chú mới", topic: "webhook.notes.changed", action: "task", goal: "Tóm tắt ghi chú" };

async function fire(): Promise<void> {
  const { ingestSignal } = await import("@clarkcant/core");
  const taken = ingestSignal(
    { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => AT, newId: services.conductor.newId },
    {
      source: { kind: "external", provider: "webhook", sourceId: "webhook:notes" },
      topic: "webhook.notes.changed",
      subject: { type: "note", id: "1", refs: {} },
      payload: {},
      occurredAt: AT,
      dedupeKey: "note-1",
    },
  );
  expect(taken.ok).toBe(true);
  service?.tick();
  service?.tick();
  const deadline = Date.now() + 20_000;
  while (settled.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
}

const approvals = (): number => allRows(services.runtime.db, "SELECT 1 FROM approvals").length;

describe("a routine with capabilities and no folder", () => {
  it("is set up with an envelope of exactly those capabilities, and refuses folders beside them", async () => {
    const both = await create({ ...routine, capabilities: [LIST], folders: [{ path: dir, access: "read" }] });
    expect(both.text).toContain("no folders");
    const unknown = await create({ ...routine, capabilities: ["com.example.absent.run@1"] });
    expect(unknown.text).toContain("is not a capability of an installed package");

    const made = await create({ ...routine, capabilities: [LIST] });
    expect(made.text).toContain(`no folder, uses ${LIST}`);
    // With no category agreed ahead, the policy still decides; that is not said as a promise to only read.
    expect(made.text).not.toContain("only read");
    const [intent] = listPersistentIntents(services.runtime.db, services.runtime.identity.ownerPrincipalId);
    expect(intent?.envelope).toMatchObject({ resources: [], capabilities: [LIST], allowedEffects: ["read"] });
  });

  it("runs: its worker is given only that capability, and the call goes through the node", async () => {
    withDispatcher({ name: "capability_1", params: {} });
    await create({ ...routine, capabilities: [LIST] });
    await fire();

    expect(briefs[0]).toMatchObject({ projectRoots: [], allowedCapabilityRefs: [LIST] });
    expect(calls).toEqual([{ ref: LIST, args: {} }]);
    expect(settled[0]?.outcome).toBe("succeeded");
    // The worker's own line names its tool; the owner is told what the tool returned.
    expect(settled[0]?.message).toContain("capability_1 reported: ");
    expect(taskSettledText(settled[0]!, "vi")).toMatch(/^công cụ trả về “/);
  }, 30_000);

  /** The project-work pack as a node really boots it: declared, then probed by a worker, never registered by hand. */
  async function bootedPack(): Promise<void> {
    updateReadiness(
      { db: services.runtime.db, nodeId: services.runtime.identity.nodeId },
      {
        ref: "project.file.read@1" as CapabilityDescriptor["ref"],
        executionNodeId: services.runtime.identity.nodeId,
        change: { installed: false, loaded: false, authenticated: false, authorized: false, healthy: false },
        at: AT,
      },
    );
    await services.loadProjectWorkPack({ timeoutMs: 20_000 });
  }

  it("runs on a booted node that has a model, without the pack being marked authorized", async () => {
    await bootedPack();
    withDispatcher({ name: "capability_1", params: {} }, "with-model");
    await create({ ...routine, capabilities: [LIST] });
    await fire();

    expect(calls).toEqual([{ ref: LIST, args: {} }]);
    expect(settled[0]?.outcome).toBe("succeeded");
    const pack = getCapability(
      { db: services.runtime.db, nodeId: services.runtime.identity.nodeId },
      "project.file.read@1" as CapabilityDescriptor["ref"],
      services.runtime.identity.nodeId,
    );
    expect(pack?.readiness).toMatchObject({ loaded: true, authorized: false, authenticated: false, healthy: false });
  }, 60_000);

  it("runs over a folder it may only read on a booted node too", async () => {
    const folder = mkdtempSync(join(tmpdir(), "cc-read-routine-"));
    writeFileSync(join(folder, "note.txt"), "xin chao", "utf8");
    await bootedPack();
    withDispatcher({ name: "read_project_file", params: { path: "note.txt" } }, "with-model", () => [folder]);
    await create({ ...routine, folders: [{ path: folder, access: "read" }] }, [folder]);
    await fire();

    expect(settled[0]?.outcome).toBe("succeeded");
    await removeTestDirectory(folder);
  }, 60_000);

  /** A routine over one folder it may write and one it may only read, fired once on a booted node with a model. */
  async function writeRoutine(
    write: { path: (folders: { out: string; kept: string }) => string },
    effects: string[] = ["read", "local-write"],
  ): Promise<{ out: string; kept: string }> {
    const out = mkdtempSync(join(tmpdir(), "cc-write-routine-"));
    const kept = mkdtempSync(join(tmpdir(), "cc-kept-routine-"));
    made.push(out, kept);
    await bootedPack();
    withDispatcher(
      { name: "write_project_file", params: { path: write.path({ out, kept }), contents: "viết rồi" } },
      "with-model",
      () => [out, kept],
    );
    await create(
      { ...routine, folders: [{ path: out, access: "write" }, { path: kept, access: "read" }], allowedEffects: effects },
      [out, kept],
    );
    await fire();
    return { out, kept };
  }

  it("writes into the folder it was given, on a booted node", async () => {
    const { out } = await writeRoutine({ path: () => "note.txt" });

    expect(settled[0]?.outcome).toBe("succeeded");
    expect(readFileSync(join(out, "note.txt"), "utf8")).toBe("viết rồi");
    expect(approvals()).toBe(0);
  }, 60_000);

  it("is refused a write it was not given the effect for, before any worker", async () => {
    const { out } = await writeRoutine({ path: () => "note.txt" }, ["read"]);

    expect(settled[0]?.outcome).not.toBe("succeeded");
    expect(settled[0]?.message).toContain("local-write");
    expect(briefs).toEqual([]);
    expect(existsSync(join(out, "note.txt"))).toBe(false);
    expect(approvals()).toBe(0);
  }, 60_000);

  it("is refused, not asked about, where the policy would ask before a write", async () => {
    const written = writeRegisteredPreference(
      { db: services.runtime.db, now: () => AT },
      {
        principalId: services.runtime.identity.ownerPrincipalId,
        key: EXECUTION_POLICY_PREFERENCE_KEY,
        value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "ask" }] },
        source: "user",
      },
    );
    expect(written.ok).toBe(true);
    const { out } = await writeRoutine({ path: () => "note.txt" });

    expect(settled[0]?.message).toContain("needs a person");
    expect(briefs).toEqual([]);
    expect(approvals()).toBe(0);
    expect(existsSync(join(out, "note.txt"))).toBe(false);
    expect(allRows<{ state: string }>(services.runtime.db, "SELECT state FROM tasks")).not.toContainEqual({ state: "waiting_approval" });
  }, 60_000);

  it.each([
    ["the folder it may only read", (folders: { kept: string }) => join(folders.kept, "note.txt")],
    ["a path that climbs out of its folder", () => "../cc-escaped-routine.txt"],
  ])("cannot write %s", async (_name, path) => {
    const folders = await writeRoutine({ path });

    expect(briefs).toHaveLength(1);
    expect(settled).toHaveLength(1);
    expect(settled[0]?.outcome).not.toBe("succeeded");
    expect(existsSync(join(folders.kept, "note.txt"))).toBe(false);
    expect(existsSync(join(tmpdir(), "cc-escaped-routine.txt"))).toBe(false);
  }, 60_000);

  it("waits on a booted node with no model to run it", async () => {
    await bootedPack();
    withDispatcher({ name: "capability_1", params: {} }, "no-model");
    await create({ ...routine, capabilities: [LIST] });
    const { ingestSignal } = await import("@clarkcant/core");
    ingestSignal(
      { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => AT, newId: services.conductor.newId },
      { source: { kind: "external", provider: "webhook", sourceId: "webhook:notes" }, topic: "webhook.notes.changed",
        subject: { type: "note", id: "1", refs: {} }, payload: {}, occurredAt: AT, dedupeKey: "note-1" },
    );
    service?.tick();
    service?.tick();

    const states = allRows<{ state: string }>(services.runtime.db, "SELECT state FROM tasks");
    expect(states).toEqual([{ state: "waiting_capability" }]);
    expect(briefs).toEqual([]);
  }, 60_000);

  it("carries on a task that was parked on a package's capability once that is usable, through the same gate", async () => {
    const registry = { db: services.runtime.db, nodeId: services.runtime.identity.nodeId };
    services.runtime.db.prepare("DELETE FROM capabilities WHERE capability_ref = ?").run(LIST);
    registerCapability(registry, {
      ...descriptor(LIST, "read"),
      providedBy: { packageId: "com.example.notes", version: "1.0.0", digest: "sha256:aa", generation: "gen_1" },
    });
    await bootedPack();
    withDispatcher({ name: "capability_1", params: {} }, "with-model");
    const task = createTask(services.conductor, {
      conversationId: conversationId as never,
      goal: "Đếm ghi chú",
      principal: { principalId: services.runtime.identity.ownerPrincipalId, kind: "user", nodeId: services.runtime.identity.nodeId } as never,
    });
    applyTaskEvent(services.conductor, task.taskId, "resolve.start");
    advanceResolving(services.conductor, task.taskId, { kind: "needs-capability", capabilityRef: LIST as never });

    resumeTasksWaitingOnCapability(services);
    await vi.waitFor(() => expect(settled).toHaveLength(1), { timeout: 20_000 });

    expect(briefs[0]).toMatchObject({ projectRoots: [], allowedCapabilityRefs: [LIST] });
    expect(calls).toEqual([{ ref: LIST, args: {} }]);
    expect(settled[0]?.outcome).toBe("succeeded");
  }, 60_000);

  it("is refused what its effects do not cover, with nothing sent and no card raised", async () => {
    withDispatcher({ name: "capability_1", params: {} });
    await create({ ...routine, capabilities: [SEND] });
    await fire();

    expect(calls).toEqual([]);
    expect(approvals()).toBe(0);
    expect(settled[0]?.outcome).not.toBe("succeeded");
    const taskId = allRows<{ task_id: string }>(services.runtime.db, "SELECT task_id FROM tasks")[0]?.task_id ?? "";
    expect(getTask(services.runtime.db, taskId)?.resources).toBeUndefined();
  }, 30_000);

  it("writes a call that sends something into the task's effect ledger", async () => {
    withDispatcher({ name: "capability_1", params: {} });
    await create({ ...routine, capabilities: [SEND], allowedEffects: ["communication"] });
    await fire();

    expect(calls).toEqual([{ ref: SEND, args: {} }]);
    const effects = allRows<{ state: string }>(services.runtime.db, "SELECT state FROM effects");
    expect(effects).toEqual([{ state: "confirmed" }]);
  }, 30_000);
});

describe("work that parked while nothing could run it", () => {
  const registry = () => ({ db: services.runtime.db, nodeId: services.runtime.identity.nodeId });
  const later = (minutes: number): Instant => new Date(Date.parse(AT) + minutes * 60_000).toISOString() as Instant;

  /** One occurrence of the routine, matched and looked at now. */
  async function occur(key: string): Promise<void> {
    const { ingestSignal } = await import("@clarkcant/core");
    ingestSignal(
      { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => clock, newId: services.conductor.newId },
      {
        source: { kind: "external", provider: "webhook", sourceId: "webhook:notes" },
        topic: "webhook.notes.changed",
        subject: { type: "note", id: key, refs: {} },
        payload: {},
        occurredAt: clock,
        dedupeKey: key,
      },
    );
    service?.tick();
  }

  /** The node as it boots, with no model yet: the routine's runs park. */
  async function parkedRoutine(occurrences: number): Promise<void> {
    updateReadiness(registry(), {
      ref: "project.file.read@1" as CapabilityDescriptor["ref"],
      executionNodeId: services.runtime.identity.nodeId,
      change: { installed: false, loaded: false, authenticated: false, authorized: false, healthy: false },
      at: AT,
    });
    await services.loadProjectWorkPack({ timeoutMs: 20_000 });
    withDispatcher({ name: "capability_1", params: {} }, "no-model");
    await create({ ...routine, capabilities: [LIST] });
    for (let n = 0; n < occurrences; n += 1) {
      clock = later(n);
      await occur(`note-${String(n)}`);
    }
    expect(taskStates()).toEqual(Array<string>(occurrences).fill("waiting_capability"));
  }

  const rows = (sql: string): Record<string, string>[] => allRows<Record<string, string>>(services.runtime.db, sql);
  const taskStates = (): string[] => rows("SELECT t.state FROM intent_runs r JOIN tasks t ON t.task_id = r.task_id ORDER BY r.rowid").map((row) => row.state!);
  const runStates = (): string[] => rows("SELECT state FROM intent_runs ORDER BY rowid").map((row) => row.state!);
  const skippedNotices = (): number => rows("SELECT * FROM notifications").filter((row) => JSON.stringify(row).includes("closed without running")).length;

  function speakEnglish(): void {
    writeRegisteredPreference(
      { db: services.runtime.db, now: () => AT },
      { principalId: services.runtime.identity.ownerPrincipalId, key: "experience.language", value: "en", source: "user" },
    );
  }

  async function modelArrives(): Promise<void> {
    withDispatcher({ name: "capability_1", params: {} }, "with-model");
    service?.tick();
    service?.tick();
    const deadline = Date.now() + 20_000;
    while (settled.length === 0 && taskStates().some((state) => state !== "cancelled") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it("runs only the newest occurrence and closes the others as skipped, said once", async () => {
    speakEnglish();
    await parkedRoutine(3);
    clock = later(60);
    await modelArrives();

    expect(briefs).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(taskStates()).toEqual(["cancelled", "cancelled", "succeeded"]);
    expect(runStates()).toEqual(["skipped", "skipped", "started"]);
    service?.tick();
    expect(skippedNotices()).toBe(1);
  }, 30_000);

  it("runs nothing that parked more than a day ago", async () => {
    speakEnglish();
    await parkedRoutine(2);
    clock = later(25 * 60);
    await modelArrives();

    expect(briefs).toEqual([]);
    expect(runStates()).toEqual(["skipped", "skipped"]);
    expect(taskStates()).toEqual(["cancelled", "cancelled"]);
    expect(skippedNotices()).toBe(1);
  }, 30_000);

  it("stays parked under an emergency stop, and goes on once it is lifted", async () => {
    await parkedRoutine(1);
    const latch = { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => AT, newId: services.conductor.newId };
    requestEmergencyStop(latch, { scope: "all", reason: "stop" });
    await modelArrives();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(taskStates()).toEqual(["waiting_capability"]);
    expect(runStates()).toEqual(["pending"]);
    expect(settled).toEqual([]);

    clearEmergencyStop(latch);
    await modelArrives();
    expect(settled[0]?.outcome).toBe("succeeded");
  }, 60_000);

  function parkedTask(at: Instant): string {
    registerCapability(registry(), descriptor(LIST, "read"));
    updateReadiness(registry(), {
      ref: LIST as CapabilityDescriptor["ref"],
      executionNodeId: services.runtime.identity.nodeId,
      change: { healthy: false },
      at: AT,
    });
    const deps = { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => at, newId: services.conductor.newId };
    const task = createTask(deps, {
      conversationId: conversationId as never,
      goal: "post the notes",
      principal: { principalId: services.runtime.identity.ownerPrincipalId, kind: "user", nodeId: services.runtime.identity.nodeId as never },
    });
    applyTaskEvent(deps, task.taskId, "resolve.start");
    advanceResolving(deps, task.taskId, { kind: "needs-capability", capabilityRef: "project.code.change@1" as never });
    return task.taskId;
  }

  /** The capability the task waits for, now usable here. */
  function arrives(): string[] {
    registerCapability(registry(), descriptor("project.code.change@1", "local-write"));
    const started: string[] = [];
    services.conductor.runTask = (input) => void started.push(input.taskId);
    return started;
  }

  it("keeps a person's parked task waiting under an emergency stop", () => {
    const taskId = parkedTask(services.conductor.now());
    const started = arrives();
    const latch = { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => AT, newId: services.conductor.newId };
    requestEmergencyStop(latch, { scope: "all", reason: "stop" });

    expect(resumeTasksWaitingOnCapability(services)).toEqual([]);
    expect(getTask(services.runtime.db, taskId)?.state).toBe("waiting_capability");

    clearEmergencyStop(latch);
    resumeTasksWaitingOnCapability(services);
    expect(started).toEqual([taskId]);
  });

  it("closes a person's task that waited more than a day, unless they just answered for it", () => {
    speakEnglish();
    const old = parkedTask("2026-01-01T00:00:00.000Z" as Instant);
    const answered = parkedTask("2026-01-01T00:00:00.000Z" as Instant);
    const started = arrives();

    askedAgain({ db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => services.conductor.now(), newId: services.conductor.newId }, answered);
    resumeTasksWaitingOnCapability(services);

    expect(started).toEqual([answered]);
    expect(getTask(services.runtime.db, old)?.state).toBe("cancelled");
    expect(skippedNotices()).toBe(1);
  });

  it("refuses a routine's send it was not given, even where a rule lets sends run", async () => {
    writeRegisteredPreference(
      { db: services.runtime.db, now: () => AT },
      {
        principalId: services.runtime.identity.ownerPrincipalId,
        key: EXECUTION_POLICY_PREFERENCE_KEY,
        value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "guarded", rules: [{ effectCategory: "communication", decision: "execute" }] },
        source: "user",
      },
    );
    withDispatcher({ name: "capability_1", params: {} });
    await create({ ...routine, capabilities: [SEND] });
    await fire();

    expect(briefs).toHaveLength(1);
    expect(calls).toEqual([]);
  }, 30_000);
});
