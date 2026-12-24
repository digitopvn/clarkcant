import { mkdirSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { expect } from "vitest";

import type { Instant, MessageRecord, TaskRecord } from "@clarkcant/contracts";
import { registerCapability, setPreference } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK } from "@clarkcant/project-work";
import { allRows, appendMessage, getTask, nextMessageSequence, oneRow, parseJson } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { startAutomationService } from "../src/automation-service.ts";
import { createAutomationTools } from "../src/automation-tools.ts";
import { placeInputs } from "../src/delegated-inputs.ts";
import { reportTaskEffects } from "../src/delegation.ts";
import { resumeTaskInputs, settleUndeliveredTasks } from "../src/delegation-handlers.ts";
import { type MeshWatch, type ReconcileTiming, watchMeshTasks } from "../src/mesh-reconcile.ts";
import { type MeshToolDeps, createMeshTools } from "../src/mesh-tools.ts";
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
  /** How many times a worker was started here. */
  runs: () => number;
  /** The person's own request to this node. */
  ask: (method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) => Promise<CallResult>;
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
  /** `again` starts a node of this set anew on what it had written down, as after a restart of its machine. */
  start: (label: string, options?: MeshNodeOptions, again?: MeshNode) => Promise<MeshNode>;
  stopAll: () => Promise<void>;
} {
  const nodes = liveNodes();
  const work = new Set<string>();
  return {
    async stopAll() {
      await nodes.stopAll();
      for (const directory of work) await removeTestDirectory(directory);
      work.clear();
    },
    async start(label, options = {}, again) {
      let root = "";
      let runs = 0;
      let watch: MeshWatch = { pass: () => Promise.resolve() };
      const node = await nodes.start(label, (services) => {
        const { db, dataDir, identity } = services.runtime;
        // Beside the data folder, not in it: no other machine is let into that one.
        root = `${dataDir}-work`;
        work.add(root);
        mkdirSync(root, { recursive: true });
        // Both nodes share this disk, so each is told which folders are its own.
        setPreference(services.conductor, { principalId: identity.ownerPrincipalId, key: "workspace.roots", scope: "global", value: [root], source: "user" });
        if (options.language !== undefined) {
          setPreference(services.conductor, { principalId: identity.ownerPrincipalId, key: "experience.language", scope: "global", value: options.language, source: "user" });
        }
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
          worktreesDir: () => join(dataDir, "worktrees"),
          ownerPrincipalId: () => identity.ownerPrincipalId,
          ...taskDispatchReports(services),
          taskInputs: (input) => placeInputs({ db, dataDir }, input),
          onTaskEffect: (taskId) => {
            if (reportTaskEffects({ db, identity, now, newId: services.conductor.newId }, taskId)) services.peerDelivery?.kick();
          },
          timeoutMs: 60_000,
          runWorker: (worker) => {
            runs += 1;
            return options.hang === true ? new Promise<never>(() => undefined) : runWorkerProcess({ ...worker, scriptPath });
          },
        });
        services.conductor.runTask = (input) => dispatcher.dispatch(input);
        // The scripted worker stands in for a model, whose place decides what running here costs.
        services.taskDispatch = { ...dispatcher, workersRunAModel: () => true };
        services.currentModel = () => ({ provider: "stub", id: "stub-model" });
      }, again);
      return { ...node, root, watch, runs: () => runs, ask: (method, path, body) => call(node, path, { method, token: node.token, ...(body === undefined ? {} : { body }) }) };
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
    dataDir: node.services.runtime.dataDir,
    kick: () => undefined,
    taskDispatch: () => node.services.taskDispatch,
    kickDelivery: () => node.services.peerDelivery?.kick(),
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
  const { sceneId, cursor } = body["scene"] as { sceneId: string; cursor: string };
  const itemId = `sitem_${taskId}`;
  const sent = await node.ask("POST", `/workspace/scenes/${sceneId}/commands`, {
    v: 1,
    clientId: "client_desktop",
    after: cursor,
    commands: [
      {
        v: 1, commandId: `cmd_${taskId}`, base: cursor, type: "item.add", itemId,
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

/** What the person says to a node, typed or by voice. Answers the message's id. */
export function says(node: LiveNode, conversationId: string, text: string, surface: "composer" | "voice" = "composer"): string {
  const { db, identity } = node.services.runtime;
  const messageId = node.services.conductor.newId("msg");
  appendMessage(
    db,
    {
      messageId, conversationId, authorNodeId: identity.nodeId, authorPrincipalId: identity.ownerPrincipalId, role: "user", surface, origin: "person",
      delivery: "accepted", createdAt: now(), blocks: [{ type: "text", format: "plain", content: text, streaming: false }],
    } as unknown as Parameters<typeof appendMessage>[1],
    nextMessageSequence(db, conversationId),
  );
  return messageId;
}

/** The one call a model makes in the turn that answers a message. */
export async function useTool(
  node: LiveNode,
  conversationId: string,
  messageId: string,
  name: "run_on_machine" | "where_is_work",
  params: Record<string, unknown>,
  more: Partial<Pick<MeshToolDeps, "origin" | "principalId" | "client">> = {},
): Promise<string> {
  const tool = createMeshTools({
    services: () => node.services,
    conversationId,
    principalId: identityOf(node).ownerPrincipalId,
    origin: () => "person",
    userMessageId: () => messageId,
    ...more,
  }).find((one) => one.name === name);
  if (tool === undefined) throw new Error(`no ${name} tool`);
  return ((await tool.execute(params as never)) as { text: string }).text;
}

/** A file the person puts in a conversation, as their screen uploads it. */
export async function attach(node: MeshNode, conversationId: string, filename: string, mime: string, bytes: Uint8Array): Promise<{ id: string; digest: string }> {
  const sent = await node.ask("POST", "/attachments", { conversationId, filename, mime, contentBase64: Buffer.from(bytes).toString("base64") });
  expect(sent.status, JSON.stringify(sent.body)).toBe(201);
  const { attachmentId } = sent.body["attachmentRef"] as { attachmentId: string };
  const row = oneRow<{ sha256: string }>(node.services.runtime.db, "SELECT sha256 FROM attachments WHERE attachment_id = ?", attachmentId);
  if (row === undefined) throw new Error("the attachment was not kept");
  return { id: attachmentId, digest: row.sha256 };
}

/** The question a task waits on, as the person's inbox holds it. */
export function questionOn(node: LiveNode, taskId: string): { approvalId: string; digest: string; asks: string; effect: string } {
  const row = oneRow<{ approval_id: string; operation_digest: string; operation_description: string; effect_category: string }>(
    node.services.runtime.db,
    "SELECT approval_id, operation_digest, operation_description, effect_category FROM approvals WHERE task_id = ? AND decision = 'pending' ORDER BY requested_at DESC, rowid DESC LIMIT 1",
    taskId,
  );
  if (row === undefined) throw new Error(`task ${taskId} waits on no question`);
  return { approvalId: row.approval_id, digest: row.operation_digest, asks: row.operation_description, effect: row.effect_category };
}

/** The person's answer to it. */
export async function answer(node: MeshNode, taskId: string, decision: "granted" | "denied"): Promise<CallResult> {
  const { approvalId, digest } = questionOn(node, taskId);
  return node.ask("POST", `/tasks/${taskId}/approvals/${approvalId}/decide`, { decision, digest });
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

export interface PeerRequest {
  method: string;
  path: string;
  body: Buffer;
}

/**
 * The network between two nodes: what `from` sends `to` goes through here from now on. `passed` runs once `to` has
 * answered and before `from` hears it; answering "drop" cuts the connection there, which is a lost acknowledgement.
 */
export async function networkBetween(
  from: LiveNode,
  to: LiveNode,
  passed: (request: PeerRequest, answer: { status: number; body: Buffer }) => "drop" | void | Promise<"drop" | void>,
): Promise<{ seen: PeerRequest[]; close: () => Promise<void> }> {
  const seen: PeerRequest[] = [];
  const server: Server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      void (async () => {
        const request = { method: incoming.method ?? "GET", path: incoming.url ?? "/", body: Buffer.concat(chunks) };
        seen.push(request);
        const headers = Object.fromEntries(Object.entries(incoming.headers).filter(([name]) => !["host", "connection", "content-length"].includes(name))) as Record<string, string>;
        const answered = await fetch(`${to.base}${request.path}`, { method: request.method, headers, ...(request.body.length === 0 ? {} : { body: new Uint8Array(request.body) }) });
        const body = Buffer.from(await answered.arrayBuffer());
        if ((await passed(request, { status: answered.status, body })) === "drop") {
          incoming.socket.destroy();
          return;
        }
        outgoing.writeHead(answered.status, { "content-type": answered.headers.get("content-type") ?? "application/json" });
        outgoing.end(body);
      })().catch(() => incoming.socket.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  from.services.runtime.db.prepare("UPDATE peers SET endpoint = ? WHERE peer_node_id = ?").run(`http://127.0.0.1:${String(port)}`, identityOf(to).nodeId);
  return {
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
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
