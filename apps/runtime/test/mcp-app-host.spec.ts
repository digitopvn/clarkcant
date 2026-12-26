import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type CapabilityRef,
  DEFAULT_EXECUTION_POLICY_CONFIG,
  type ExecutionPolicyConfig,
  type Instant,
  type MessageBlock,
} from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, writeRegisteredPreference } from "@clarkcant/core";
import { FakePiAdapter } from "@clarkcant/pi-adapter";

import { compileWidgetAction } from "../src/application/action-bindings.ts";
import { capabilityInvokeDeps, invokeCapability } from "../src/application/capability-invoke.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { createInvokeCapabilityTool } from "../src/invoke-capability-tool.ts";
import { appendHostReply, blocksOfConversation } from "../src/routes/conversations.ts";
import { createServiceHost } from "../src/service-host.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * MCP Apps, from a service's `ui://` resource to the app's own tool call.
 *
 * The fixture package's service runs as a plain process through the real service host. What has to hold: the app's
 * document is served only under its own grant with a policy built from what the manifest declared, an app-only tool is
 * not the model's, a model-only tool is not the app's, and a call from the app goes through the same widget gate and
 * approval card as a button.
 */

const PACKAGE = "com.example.tally";
const GENERATION = `${PACKAGE}@1.0.0:code_1`;
const SHOW = "com.example.tally.show@1" as CapabilityRef;
const ADD = "com.example.tally.add@1" as CapabilityRef;
const RESET = "com.example.tally.reset@1" as CapabilityRef;
const WIPE = "com.example.tally.wipe@1" as CapabilityRef;
const FIXTURE = fileURLToPath(new URL("../../web/e2e/fixtures/mcp-app-service/", import.meta.url));
const AT = "2026-09-24T06:00:00.000Z";

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let counter = 0;
const logs: string[] = [];

function activate(): void {
  const generation = {
    generationId: GENERATION,
    packageId: PACKAGE,
    version: "1.0.0",
    digest: "sha256:tally",
    nodeId: services.runtime.identity.nodeId,
    codeGeneration: "code_1",
    activatedAt: AT,
    uiOnlyFacets: [],
    grantedCapabilities: [],
  };
  services.runtime.db
    .prepare(
      `INSERT INTO package_generations
         (generation_id, package_id, version, digest, node_id, code_generation, activated_at, document)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(GENERATION, PACKAGE, "1.0.0", generation.digest, generation.nodeId, "code_1", AT, JSON.stringify(generation));
}

async function startServices(options: { appHtml?: string } = {}): Promise<void> {
  const root = join(dir, "package");
  cpSync(FIXTURE, root, { recursive: true });
  if (options.appHtml !== undefined) writeFileSync(join(root, "service", "app.html"), options.appHtml);
  services.serviceHost = createServiceHost({
    registry: { db: services.runtime.db, nodeId: services.runtime.identity.nodeId },
    dataDir: dir,
    engine: async () => ({ available: true, engine: "docker", version: "test" }),
    packageRoot: (generation) => (generation.packageId === PACKAGE ? root : undefined),
    // The file the container would run, as a plain process.
    launcher: (spec) => ({
      command: process.execPath,
      args: ["--input-type=module", "--eval", `await import(${JSON.stringify(pathToFileURL(join(spec.packageRoot, spec.entry)).href)})`],
    }),
    log: (line) => logs.push(line),
    timings: { restartBaseMs: 20, pingIntervalMs: 60_000 },
  });
  await services.serviceHost.reconcile();
  const started = Date.now();
  while (!(services.serviceHost.status().length > 0 && services.serviceHost.status().every((entry) => entry.state === "running"))) {
    if (Date.now() - started > 15_000) throw new Error(`the service did not start; log: ${logs.join(" | ")}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function send(method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...headers },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

/** How the node's own page sends a press: its surface mark, and whether it saw a fresh press inside the frame. */
const FROM_PAGE = { "x-clarkcant-surface": "composer" };

function writePolicy(value: ExecutionPolicyConfig): void {
  const outcome = writeRegisteredPreference(
    { db: services.runtime.db, now: () => new Date().toISOString() as Instant },
    { principalId: services.runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, value, source: "user" },
  );
  if (!outcome.ok) throw new Error(outcome.message);
}

/** The blocks a turn's answer is written with, the way the conductor writes it. */
function writeReply(messageId: string, blocks: readonly Record<string, unknown>[]): void {
  appendHostReply(services, { conversationId: "conv_1", messageId, blocks: blocks as unknown as MessageBlock[], at: AT as Instant });
}

/** Ask for the tally the way the model does, and write the answer it gets. */
async function askForTally(): Promise<{ text: string; hostBlocks?: Record<string, unknown>[]; hostCard?: Record<string, unknown> }> {
  const messageId = `msg_${String(++counter)}`;
  const adapter = new FakePiAdapter({ script: [] });
  const session = await adapter.createWorkerSession({
    goal: "show the tally",
    projectRoots: [],
    allowedCapabilityRefs: [],
    customTools: [
      createInvokeCapabilityTool({
        deps: () => capabilityInvokeDeps(services),
        channel: () => "chat",
        conversationId: "conv_1",
        widgets: () => services,
        messageId: () => messageId,
      }),
    ],
  });
  const answer = await adapter.callToolResult(session.sessionId, "invoke_capability", { action: "invoke", ref: SHOW, args: {} });
  const blocks = answer.hostBlocks ?? (answer.hostCard === undefined ? [] : [answer.hostCard]);
  if (blocks.length > 0) writeReply(messageId, blocks);
  return answer;
}

interface LiveApp {
  kind: string;
  revision: number;
  textFallback: string;
  frame: { url: string; document: string } | null;
  app: { tool: { name: string }; result: { structuredContent?: unknown }; csp: { connectDomains: string[] } };
  tools: { name: string; actionBindingId: string; bindingDigest: string; usesPress: boolean }[];
}

async function placedView(): Promise<{ instanceId: string; live: LiveApp }> {
  const answer = await askForTally();
  const block = answer.hostBlocks?.[0] as Extract<MessageBlock, { type: "surface" }> | undefined;
  const instanceId = block?.snapshot.instanceId;
  if (instanceId === undefined) throw new Error(`no view was placed: ${answer.text}`);
  const response = await send("GET", `/conversations/conv_1/widgets/${instanceId}/live`);
  return { instanceId, live: response.body as LiveApp };
}

let invocation = 0;
function press(
  instanceId: string,
  live: LiveApp,
  tool: string,
  input: Record<string, unknown>,
  options: { digest?: string; pressed?: boolean; press?: string; headers?: Record<string, string> } = {},
): Promise<GatewayResponse> {
  const binding = live.tools.find((entry) => entry.name === tool);
  if (binding === undefined) throw new Error(`no binding for ${tool}`);
  invocation += 1;
  return send(
    "POST",
    `/conversations/conv_1/widgets/${instanceId}/actions`,
    {
      instanceId,
      actionBindingId: binding.actionBindingId,
      expectedRevision: live.revision,
      expectedBindingDigest: options.digest ?? binding.bindingDigest,
      input,
      invocationId: `invocation-${String(invocation).padStart(8, "0")}`,
      // Each call stands for a press of its own unless the test says which press it came from.
      ...(options.pressed === false ? {} : { framePress: options.press ?? `press-${String(invocation)}` }),
    },
    options.headers ?? FROM_PAGE,
  );
}

/** The approval cards in the conversation. */
function cards(): Extract<MessageBlock, { type: "approval-card" }>[] {
  return blocksOfConversation(services, "conv_1").filter(
    (block): block is Extract<MessageBlock, { type: "approval-card" }> => block.type === "approval-card",
  );
}

function tallyIn(response: GatewayResponse): unknown {
  return (response.body as { structuredContent?: { count?: unknown } }).structuredContent?.count;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "cc-mcp-app-"));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "mcp app test node" });
  deps = { services, now: () => new Date().toISOString() as never };
  services.runtime.db
    .prepare("INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)")
    .run("conv_1", services.runtime.identity.nodeId, AT, AT);
  logs.length = 0;
  activate();
  await startServices();
});

afterEach(async () => {
  await services.serviceHost?.stopAll();
  services.runtime.close();
  await removeTestDirectory(dir);
});

describe("a package service with an MCP app", () => {
  it("reads the app the tool names and keeps out of its policy what the manifest did not declare", () => {
    const app = services.serviceHost?.app?.(SHOW);
    expect(app?.resource.uri).toBe("ui://tally/app.html");
    // The resource asked to connect to an origin the manifest does not list, and for the camera.
    expect(app?.csp).toEqual({ connectDomains: [], resourceDomains: [] });
    expect(app?.resource.refused).toContain("permissions.camera");
    expect(app?.appTools.map((entry) => entry.ref).sort()).toEqual([ADD, SHOW, WIPE].sort());
    // A tool with no app of its own shows none.
    expect(services.serviceHost?.app?.(ADD)).toBeUndefined();
  });

  it("keeps an app-only tool from the model, on every path the model has", async () => {
    const agent = await invokeCapability(capabilityInvokeDeps(services), { ref: ADD, args: { amount: 1 }, source: "agent" });
    expect(agent).toMatchObject({ kind: "refused", code: "APP_ONLY", sent: false });
    const voice = await invokeCapability(capabilityInvokeDeps(services), { ref: ADD, args: { amount: 1 }, source: "voice" });
    expect(voice).toMatchObject({ kind: "refused", code: "APP_ONLY" });
    expect(services.serviceHost?.visibleToModel?.(ADD)).toBe(false);
    expect(services.serviceHost?.visibleToModel?.(RESET)).toBe(true);

    const adapter = new FakePiAdapter({ script: [] });
    const session = await adapter.createWorkerSession({
      goal: "list",
      projectRoots: [],
      allowedCapabilityRefs: [],
      customTools: [createInvokeCapabilityTool({ deps: () => capabilityInvokeDeps(services), channel: () => "chat" })],
    });
    const listed = await adapter.callToolResult(session.sessionId, "invoke_capability", { action: "list" });
    expect(listed.text).toContain(SHOW);
    expect(listed.text).not.toContain(ADD);
  });

  it("lets no button the model composes call an app-only tool, alone or in a workflow", () => {
    const bindingDeps = {
      db: services.runtime.db,
      nodeId: services.runtime.identity.nodeId,
      serviceHost: services.serviceHost,
      now: () => AT,
      newId: services.conductor.newId,
    };
    const compile = (action: unknown) =>
      compileWidgetAction(bindingDeps, {
        definitionRef: { id: "canvas.action@1", version: "1.0.0", packageDigest: GENERATION },
        label: "Cộng",
        action,
      });

    expect(compile({ kind: "invoke", capabilityRef: SHOW, args: {} })).toMatchObject({ ok: true });
    for (const action of [
      { kind: "invoke", capabilityRef: ADD, args: { amount: 1 } },
      { kind: "invoke", capabilityRef: WIPE, args: {} },
      { kind: "workflow", steps: [{ stepId: "wipe", kind: "invoke", capabilityRef: WIPE, args: {}, dependsOn: [] }] },
    ]) {
      expect(compile(action)).toMatchObject({ ok: false, message: expect.stringContaining("kept to its own app's view") });
    }
  });

  it("shows the result in the conversation with the app, and runs the app's own tool through the widget gate", async () => {
    const { instanceId, live } = await placedView();
    // The host names the package beside the app, from the manifest and the install record, not from the app.
    expect((live as unknown as { package: unknown }).package).toMatchObject({ id: PACKAGE, version: "1.0.0", name: expect.any(String) });
    expect(live).toMatchObject({
      kind: "mcp-app",
      textFallback: "The tally is 0.",
      frame: { document: `mcp-app:${GENERATION}:${SHOW}` },
      app: { tool: { name: "show_tally" }, result: { structuredContent: { count: 0 } } },
    });
    // Only the tools the app may call have a binding; the model-only reset has none.
    expect(live.tools.map((entry) => entry.name).sort()).toEqual(["add_to_tally", "show_tally", "wipe_tally"]);
    // The page is told which calls use a press up: the ones that change something.
    expect(Object.fromEntries(live.tools.map((entry) => [entry.name, entry.usesPress]))).toEqual({ add_to_tally: true, show_tally: false, wipe_tally: true });

    const added = await press(instanceId, live, "add_to_tally", { amount: 2 });
    expect(added.status).toBe(200);
    expect(added.body).toMatchObject({ outcome: "done", output: "The tally is 2.", structuredContent: { count: 2 } });

    // The same checks a widget button meets: the input schema, unknown fields and the binding's digest.
    const extra = await press(instanceId, live, "add_to_tally", { amount: 1, note: "x" });
    expect(extra.status).toBeGreaterThanOrEqual(400);
    const wrongType = await press(instanceId, live, "add_to_tally", { amount: 500 });
    expect(wrongType.status).toBeGreaterThanOrEqual(400);
    const forged = await press(instanceId, live, "add_to_tally", { amount: 1 }, { digest: "sha256:forged" });
    expect(forged.status).toBeGreaterThanOrEqual(400);
    const again = await press(instanceId, live, "show_tally", {});
    expect(again.body).toMatchObject({ output: "The tally is 2." });
  });

  it("does not take the app's own call as the person's instruction", async () => {
    const { instanceId, live } = await placedView();
    expect((await press(instanceId, live, "add_to_tally", { amount: 3 })).body).toMatchObject({ outcome: "done" });

    // A script on load, under the default autonomous policy: a destructive tool asks and nothing runs.
    const onLoad = await press(instanceId, live, "wipe_tally", {}, { pressed: false });
    expect(onLoad.status).toBe(202);
    expect(onLoad.body).toMatchObject({ outcome: "approval-required" });
    // A local write without a press asks too; a read does not.
    expect((await press(instanceId, live, "add_to_tally", { amount: 1 }, { pressed: false })).status).toBe(202);
    const read = await press(instanceId, live, "show_tally", {}, { pressed: false });
    expect(read.status).toBe(200);
    expect(tallyIn(read)).toBe(3);

    // The card says which widget's script asked, and that nothing was pressed.
    const card = cards().find((entry) => entry.effectCategory === "destructive");
    expect(card?.operationDescription).toContain("(gói com.example.tally)");
    expect(card?.operationDescription).toContain("không có lần bấm nào");
    expect(card?.origin).toBe("widget");

    // The same call again waits on the same card, a press or not: one question, one decision.
    const again = await press(instanceId, live, "wipe_tally", {});
    expect(again.body).toMatchObject({ outcome: "approval-required", alreadyWaiting: true });
    expect((again.body as { approvalRequired: { approvalId: string } }).approvalRequired.approvalId).toBe(card?.approvalId);
    expect(cards()).toHaveLength(2);
  });

  it("asks about a destructive call even straight after a press, and runs it only once approved", async () => {
    const { instanceId, live } = await placedView();
    await press(instanceId, live, "add_to_tally", { amount: 4 });
    const asked = await press(instanceId, live, "wipe_tally", {});
    expect(asked.status).toBe(202);
    const card = cards().at(-1);
    expect(card?.operationDescription).toContain("sau một lần bấm");
    expect(tallyIn(await press(instanceId, live, "show_tally", {}))).toBe(4);

    const decided = await send("POST", `/conversations/conv_1/approvals/${card?.approvalId}/decide`, {
      decision: "granted",
      digest: card?.operationDigest,
    });
    expect(decided.status).toBe(200);
    expect(tallyIn(await press(instanceId, live, "show_tally", {}))).toBe(0);
  });

  it("holds only a few of one view's questions, and counts the view's calls together", async () => {
    const { instanceId, live } = await placedView();
    for (let amount = 1; amount <= 3; amount += 1) {
      expect((await press(instanceId, live, "add_to_tally", { amount }, { pressed: false })).status).toBe(202);
    }
    const full = await press(instanceId, live, "add_to_tally", { amount: 4 }, { pressed: false });
    expect(full.status).toBe(429);
    expect(JSON.stringify(full.body)).toContain("APPROVALS_WAITING");
    expect(cards()).toHaveLength(3);
    // One of those questions again is still answered with its card, and reads keep working.
    expect((await press(instanceId, live, "add_to_tally", { amount: 2 }, { pressed: false })).body).toMatchObject({ alreadyWaiting: true });
    expect((await press(instanceId, live, "show_tally", {}, { pressed: false })).status).toBe(200);

    // Sixty a minute across the view's bindings, though each binding alone allows thirty.
    const tools = ["show_tally", "add_to_tally", "wipe_tally"];
    let refused: GatewayResponse | undefined;
    for (let call = 0; call < 70 && refused === undefined; call += 1) {
      const tool = tools[call % tools.length] ?? "show_tally";
      const response = await press(instanceId, live, tool, tool === "add_to_tally" ? { amount: 1 } : {});
      if (JSON.stringify(response.body).includes("RATE_LIMITED")) refused = response;
    }
    expect(JSON.stringify(refused?.body)).toContain("this widget already made 60 calls");
  });

  it("lets one press run one write, and asks about the rest made on it", async () => {
    const { instanceId, live } = await placedView();
    const one = { press: "press-one" };
    // A read does not use the press.
    expect((await press(instanceId, live, "show_tally", {}, one)).status).toBe(200);
    expect((await press(instanceId, live, "add_to_tally", { amount: 1 }, one)).body).toMatchObject({ outcome: "done" });
    const second = await press(instanceId, live, "add_to_tally", { amount: 2 }, one);
    expect(second.status).toBe(202);
    expect(cards().at(-1)?.operationDescription).toContain("đã dùng");
    expect((await press(instanceId, live, "add_to_tally", { amount: 2 }, one)).body).toMatchObject({ alreadyWaiting: true });
    expect(tallyIn(await press(instanceId, live, "show_tally", {}, one))).toBe(1);
    // Another press runs one again.
    expect((await press(instanceId, live, "add_to_tally", { amount: 1 }, { press: "press-two" })).body).toMatchObject({ outcome: "done" });
  });

  it("keeps a call the person refused away for a while, a press or not", async () => {
    const { instanceId, live } = await placedView();
    expect((await press(instanceId, live, "add_to_tally", { amount: 5 }, { pressed: false })).status).toBe(202);
    const card = cards().at(-1);
    const decided = await send("POST", `/conversations/conv_1/approvals/${card?.approvalId}/decide`, {
      decision: "denied",
      digest: card?.operationDigest,
    });
    expect(decided.status).toBe(200);
    for (const pressed of [false, true]) {
      const again = await press(instanceId, live, "add_to_tally", { amount: 5 }, { pressed });
      expect(again.status).toBe(403);
      expect(JSON.stringify(again.body)).toContain("APPROVAL_DENIED");
    }
    expect(cards()).toHaveLength(1);
    expect(tallyIn(await press(instanceId, live, "show_tally", {}))).toBe(0);
    // A different call is still asked about.
    expect((await press(instanceId, live, "add_to_tally", { amount: 6 }, { pressed: false })).status).toBe(202);
    // Later the same call may be asked again.
    services.runtime.db
      .prepare("UPDATE approvals SET decided_at = ? WHERE approval_id = ?")
      .run(new Date(Date.now() - 6 * 60_000).toISOString(), card?.approvalId ?? "");
    expect((await press(instanceId, live, "add_to_tally", { amount: 5 }, { pressed: false })).status).toBe(202);
  });

  it("stops asking for what nobody pressed once the person refused this view three times", async () => {
    const { instanceId, live } = await placedView();
    for (let amount = 1; amount <= 3; amount += 1) {
      expect((await press(instanceId, live, "add_to_tally", { amount }, { pressed: false })).status).toBe(202);
      const card = cards().at(-1);
      await send("POST", `/conversations/conv_1/approvals/${card?.approvalId}/decide`, { decision: "denied", digest: card?.operationDigest });
    }
    const changed = await press(instanceId, live, "add_to_tally", { amount: 4 }, { pressed: false });
    expect(changed.status).toBe(403);
    expect(cards()).toHaveLength(3);
    // What runs without asking still does, so a view goes on showing what it reads.
    expect((await press(instanceId, live, "show_tally", {}, { pressed: false })).status).toBe(200);
    // The person pressing in the widget is not the script asking: that runs, and what always asks still does.
    expect((await press(instanceId, live, "add_to_tally", { amount: 4 })).body).toMatchObject({ outcome: "done" });
    expect((await press(instanceId, live, "wipe_tally", {})).status).toBe(202);
  });

  it("takes a press only from the node's own page", async () => {
    const { instanceId, live } = await placedView();
    for (const headers of [{}, { "x-clarkcant-surface": "mcp" }, { "x-clarkcant-surface": "relay" }]) {
      const elsewhere = await press(instanceId, live, "add_to_tally", { amount: 1 }, { headers });
      expect(elsewhere.status, JSON.stringify(headers)).toBe(202);
    }
    expect(tallyIn(await press(instanceId, live, "show_tally", {}))).toBe(0);
  });

  it("asks the person before a call the policy asks about, and runs nothing until they answer", async () => {
    const { instanceId, live } = await placedView();
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" });

    const asked = await press(instanceId, live, "add_to_tally", { amount: 1 });
    expect(asked.status).toBe(202);
    expect(asked.body).toMatchObject({ outcome: "approval-required" });
    writePolicy(DEFAULT_EXECUTION_POLICY_CONFIG);
    const after = await press(instanceId, live, "show_tally", {});
    expect(after.body).toMatchObject({ output: "The tally is 0." });
  });

  it("shows the app for a call the person approved on the card", async () => {
    writePolicy({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask", rules: [{ effectCategory: "read", decision: "ask" }] });
    const answer = await askForTally();
    expect(answer.hostBlocks).toBeUndefined();
    const card = answer.hostCard as Extract<MessageBlock, { type: "approval-card" }>;
    const decided = await send("POST", `/conversations/conv_1/approvals/${card.approvalId}/decide`, {
      decision: "granted",
      digest: card.operationDigest,
    });
    expect(decided.status).toBe(200);
    const rows = services.runtime.db.prepare("SELECT capability_ref FROM mcp_app_views").all() as { capability_ref: string }[];
    expect(rows).toEqual([{ capability_ref: SHOW }]);
  });

  it("loses only an app too large to take: the service keeps running and the tool answers in text", async () => {
    await services.serviceHost?.stopAll();
    logs.length = 0;
    await startServices({ appHtml: `<!doctype html><p>${"ệ".repeat(5 * 1024 * 1024)}</p>` });

    const answer = await askForTally();

    expect(answer.text).toContain("The tally is");
    expect(answer.hostBlocks).toBeUndefined();
    expect(logs.join("\n")).toContain("app not shown");
    expect(services.serviceHost?.status().map((entry) => entry.state)).toEqual(["running"]);
  });

  it("serves the app's document only under its own grant, with its sandbox policy", async () => {
    const { live } = await placedView();
    const url = live.frame?.url ?? "";
    const served = await send("GET", url);
    expect(served.status).toBe(200);
    const csp = served.binary?.headers?.["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("sandbox allow-scripts");
    expect(csp).not.toContain("allow-same-origin");
    expect(csp).not.toContain("127.0.0.1:9");
    expect(Buffer.from(served.binary?.bytes ?? []).toString("utf8")).toContain("app-document");

    const grant = url.slice(0, url.lastIndexOf("/"));
    for (const path of [`${grant}/service/server.mjs`, `${grant}/clarkcant.json`, `${grant}/mcp-app/x`]) {
      expect((await send("GET", path)).status, path).toBeGreaterThanOrEqual(400);
    }
    expect((await send("GET", "/frame/forged.grant/mcp-app")).status).toBeGreaterThanOrEqual(400);
  });

  it("stops serving the app once its service no longer runs that code", async () => {
    const { instanceId, live } = await placedView();
    await services.serviceHost?.stopAll();

    const after = await send("GET", `/conversations/conv_1/widgets/${instanceId}/live`);
    expect(after.body).toMatchObject({ kind: "mcp-app", frame: null, textFallback: "The tally is 0." });
    expect((await send("GET", live.frame?.url ?? "")).status).toBe(409);
  });
});
