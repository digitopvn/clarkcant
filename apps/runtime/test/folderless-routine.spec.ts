import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_EXECUTION_POLICY_CONFIG, type CapabilityDescriptor, type EffectCategory, type Instant } from "@clarkcant/contracts";
import {
  advanceResolving,
  applyTaskEvent,
  createTask,
  EXECUTION_POLICY_PREFERENCE_KEY,
  getCapability,
  registerCapability,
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
  service = startAutomationService(services, { intervalMs: 3_600_000, now: () => AT });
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
