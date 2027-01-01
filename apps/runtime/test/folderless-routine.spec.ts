import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CapabilityDescriptor, EffectCategory, Instant } from "@clarkcant/contracts";
import { registerCapability } from "@clarkcant/core";
import { allRows, getTask, listPersistentIntents } from "@clarkcant/storage";

import type { CapabilityInvokeDeps } from "../src/application/capability-invoke.ts";
import { startAutomationService, type AutomationService } from "../src/automation-service.ts";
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
function withDispatcher(tool: { name: string; params: Record<string, unknown> }): void {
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
    projectRoots: () => [dir],
    ownedRoots: () => [dir],
    ownerPrincipalId: () => services.runtime.identity.ownerPrincipalId,
    capabilities,
    onSettled: ({ outcome, message }) => settled.push({ outcome, message }),
    runWorker: (options) => {
      briefs.push(options.brief);
      return runWorkerProcess({ ...options, scriptPath, timeoutMs: 20_000 });
    },
  });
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
});

function create(params: Record<string, unknown>): Promise<{ text: string }> {
  const tool = createAutomationTools({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    principalId: services.runtime.identity.ownerPrincipalId,
    conversationId,
    now: () => AT,
    newId: services.conductor.newId,
    ownedRoots: () => [dir],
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
