import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "vitest";

import type { Instant, MessageRecord, TaskRecord } from "@clarkcant/contracts";
import { registerCapability, setPreference } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK } from "@clarkcant/project-work";
import { allRows, getTask, parseJson } from "@clarkcant/storage";

import { startAutomationService } from "../src/automation-service.ts";
import { createAutomationTools } from "../src/automation-tools.ts";
import { placeInputs } from "../src/delegated-inputs.ts";
import { reportTaskEffects } from "../src/delegation.ts";
import { resumeTaskInputs, settleUndeliveredTasks } from "../src/delegation-handlers.ts";
import { type MeshWatch, type ReconcileTiming, watchMeshTasks } from "../src/mesh-reconcile.ts";
import { writeModelPool } from "../src/model-registry.ts";
import { startPeerDelivery } from "../src/peer-signals.ts";
import { createTaskDispatcher } from "../src/task-dispatch.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import { runWorkerProcess } from "../src/worker-process.ts";
import { type CallResult, type LiveNode, call, identityOf, liveNodes, pair } from "./live-nodes.ts";

/**
 * Nodes that run each other's tasks, each with a folder of its own, a dispatcher and what running there costs.
 *
 * The pieces `wireRuntime` puts together, with the worker's words scripted and the timers off: a test moves a message
 * on by kicking the delivery pass, so nothing in it waits for a clock.
 */

export interface MeshNode extends LiveNode {
  /** A folder this node owns. */
  root: string;
  watch: MeshWatch;
  /** The person's own request to this node. */
  ask: (method: "GET" | "POST", path: string, body?: unknown) => Promise<CallResult>;
}

export interface MeshNodeOptions {
  /** What a task run here costs, by the models this node would give a worker. */
  cost?: "none" | "metered" | "unknown";
  /** What the worker does; the default writes `result.md` in the folder it was given. */
  script?: unknown[];
  /** The worker never answers, as on a node that stopped halfway. */
  hang?: boolean;
  /** This node has no folder work: it is asked and says so. */
  withoutCapability?: boolean;
  watch?: ReconcileTiming;
  language?: "en" | "vi";
}

const now = (): Instant => new Date().toISOString() as Instant;

export function meshNodes(): {
  start: (label: string, options?: MeshNodeOptions) => Promise<MeshNode>;
  stopAll: () => Promise<void>;
} {
  const nodes = liveNodes();
  return {
    stopAll: nodes.stopAll,
    async start(label, options = {}) {
      let root = "";
      let watch: MeshWatch = { pass: () => Promise.resolve() };
      const node = await nodes.start(label, (services) => {
        const { db, dataDir, identity } = services.runtime;
        root = join(dataDir, "work");
        mkdirSync(root, { recursive: true });
        // Both nodes share this disk, so each is told which folders are its own.
        setPreference(services.conductor, { principalId: identity.ownerPrincipalId, key: "workspace.roots", scope: "global", value: [root], source: "user" });
        setCost(services, options.cost ?? "none");
        services.automation = startAutomationService(services, { intervalMs: 3_600_000 });
        watch = watchMeshTasks(services, now, options.watch ?? {});
        services.peerDelivery = startPeerDelivery(
          { db, identity, now },
          {
            intervalMs: 3_600_000,
            log: () => undefined,
            onDeadLettered: settleUndeliveredTasks(services, now),
            afterPass: () => {
              resumeTaskInputs(services, now);
            },
          },
        );
        if (options.withoutCapability !== true) {
          registerCapability(
            { db, nodeId: identity.nodeId },
            { ...CONTROLLED_CODE_TASK, executionNodeId: identity.nodeId as never, readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true } },
          );
        }
        const scriptPath = join(dataDir, "script.json");
        writeFileSync(
          scriptPath,
          JSON.stringify(options.script ?? [{ callTools: [{ name: "write_project_file", params: { path: "result.md", contents: `made on ${label}\n` } }], reply: "Wrote result.md." }]),
          "utf8",
        );
        const dispatcher = createTaskDispatcher({
          conductor: services.conductor,
          projectRoots: () => [root],
          ownedRoots: () => [root],
          ownerPrincipalId: () => identity.ownerPrincipalId,
          ...taskDispatchReports(services),
          taskInputs: (input) => placeInputs({ db, dataDir }, input),
          onTaskEffect: (taskId) => {
            if (reportTaskEffects({ db, identity, now, newId: services.conductor.newId }, taskId)) services.peerDelivery?.kick();
          },
          timeoutMs: 60_000,
          runWorker: options.hang === true ? () => new Promise<never>(() => undefined) : (worker) => runWorkerProcess({ ...worker, scriptPath }),
        });
        services.conductor.runTask = (input) => dispatcher.dispatch(input);
        // The scripted worker stands in for a model, whose place decides what running here costs.
        services.taskDispatch = { ...dispatcher, workersRunAModel: () => true };
        services.currentModel = () => ({ provider: "stub", id: "stub-model" });
      });
      return { ...node, root, watch, ask: (method, path, body) => call(node, path, { method, token: node.token, ...(body === undefined ? {} : { body }) }) };
    },
  };
}

export function setCost(services: LiveNode["services"], cost: "none" | "metered" | "unknown"): void {
  const { db, identity } = services.runtime;
  writeModelPool(
    db,
    identity.ownerPrincipalId,
    {
      profiles: [
        {
          modelProfileId: "worker",
          alias: "worker",
          provider: "stub",
          modelId: "stub-model",
          enabled: true,
          roles: [],
          priority: 0,
          ...(cost === "unknown" ? {} : { trustClass: cost === "none" ? "local" : "approved-third-party" }),
        },
      ],
    },
    now(),
  );
}

/** The owner of `node` says what a paired node may run there, with the words they would use for it. */
export async function allow(
  node: MeshNode,
  conversationId: string,
  peer: LiveNode,
  what: { folders?: { path: string; access: "read" | "write" }[]; effects?: string[]; maxArtifactBytes?: number; stop?: boolean } = {},
): Promise<string> {
  const { db } = node.services.runtime;
  const tool = createAutomationTools({
    db,
    nodeId: identityOf(node).nodeId,
    principalId: identityOf(node).ownerPrincipalId,
    ownerPrincipalId: identityOf(node).ownerPrincipalId,
    conversationId,
    now,
    newId: node.services.conductor.newId,
    ownedRoots: () => [node.root],
    kick: () => undefined,
  }).find((one) => one.name === "allow_peer_tasks");
  if (tool === undefined) throw new Error("no allow_peer_tasks tool");
  const params =
    what.stop === true
      ? { peer: identityOf(peer).nodeId, stop: true }
      : {
          peer: identityOf(peer).nodeId,
          folders: what.folders ?? [{ path: node.root, access: "write" }],
          allowedEffects: what.effects ?? ["read", "local-write"],
          ...(what.maxArtifactBytes === undefined ? {} : { maxArtifactBytes: what.maxArtifactBytes }),
        };
  return ((await tool.execute(params as never)) as { text: string }).text;
}

export async function conversation(node: MeshNode, title: string): Promise<string> {
  const made = await node.ask("POST", "/conversations", { title });
  expect(made.status).toBe(201);
  return String(made.body["conversationId"]);
}

/** Put a task on a node's workspace, as its owner's screen does. Answers the item's id. */
export async function showTask(node: MeshNode, taskId: string): Promise<string> {
  const { body } = await node.ask("GET", "/workspace");
  const { sceneId, revision } = body["scene"] as { sceneId: string; revision: number };
  const itemId = `sitem_${taskId}`;
  const sent = await node.ask("POST", `/workspace/scenes/${sceneId}/commands`, {
    v: 1,
    clientId: "client_desktop",
    after: revision,
    commands: [
      {
        v: 1, commandId: `cmd_${taskId}`, baseRevision: revision, type: "item.add", itemId,
        target: { kind: "task", nodeId: identityOf(node).nodeId, taskId },
        position: { x: 0, y: 0 }, size: { width: 200, height: 100 },
      },
    ],
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  return itemId;
}

/** What Clark said in a conversation, oldest first. */
export function said(node: LiveNode, conversationId: string): string[] {
  return allRows<{ document: string }>(node.services.runtime.db, "SELECT document FROM messages WHERE conversation_id = ? ORDER BY sequence", conversationId).flatMap((row) => {
    const message = parseJson<MessageRecord>(row.document, "messages.document");
    return message.role === "assistant" ? message.blocks.flatMap((block) => (block.type === "text" ? [block.content] : [])) : [];
  });
}

export function tasksOn(node: LiveNode): TaskRecord[] {
  return allRows<{ task_id: string }>(node.services.runtime.db, "SELECT task_id FROM tasks ORDER BY created_at").flatMap((row) => {
    const task = getTask(node.services.runtime.db, row.task_id);
    return task === undefined ? [] : [task];
  });
}

export async function waitUntil(condition: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** A person's machine and a second one, paired, each with a conversation. */
export async function twoMachines(
  nodes: ReturnType<typeof meshNodes>,
  options: { home?: MeshNodeOptions; other?: MeshNodeOptions } = {},
): Promise<{ home: MeshNode; gpu: MeshNode; onHome: string; onGpu: string }> {
  const home = await nodes.start("Laptop", options.home);
  const gpu = await nodes.start("Máy GPU", options.other);
  await pair(home, gpu, { advertise: true });
  return { home, gpu, onHome: await conversation(home, "Việc"), onGpu: await conversation(gpu, "Máy GPU") };
}
