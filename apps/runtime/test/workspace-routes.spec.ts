import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  MACHINE_SURFACES,
  SCENE_ORIGIN,
  WORKSPACE_LIMITS,
  isPersonOnlyRoute,
  sceneCommandResponseSchema,
  sceneDeltaSchema,
  sceneResolutionResponseSchema,
  sceneViewResponseSchema,
  workspaceViewSchema,
  type SceneCommandResponse,
  type SceneCursor,
  type WorkspaceView,
} from "@clarkcant/contracts";
import { allRows, createConversation, upsertPeer, upsertTask } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { routeAccess } from "../src/routes/access.ts";
import { bodyLimitForPath, createNodeServer } from "../src/server.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createWorkJournal } from "../src/work-journal.ts";
import { configureNodeWork, createWorkSupervisor, nodeWork, type WorkSupervisor } from "../src/work-supervisor.ts";

/**
 * The workspace over the wire: what a screen sends, what it gets back, and what none of it can do to the work the
 * workspace shows.
 */

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let clock: string;
let modelTurns: number;
let previousWork: WorkSupervisor;
/** The cursor the node gave with each revision, as a client keeps them. */
let cursors: Map<number, SceneCursor>;
const cursor = (revision: number): SceneCursor => {
  const known = revision === 0 ? SCENE_ORIGIN : cursors.get(revision);
  if (known === undefined) throw new Error(`the node gave no cursor for revision ${revision}`);
  return known;
};

function boot(): void {
  services = bootNodeServices({
    dataDir: dir,
    label: "workspace test node",
    respondWithModel: () => {
      modelTurns += 1;
      return Promise.reject(new Error("no turn may start from a scene"));
    },
  });
  deps = { services, now: () => clock as never };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-workspace-"));
  clock = "2026-12-01T09:00:00.000Z";
  modelTurns = 0;
  cursors = new Map();
  previousWork = nodeWork();
  boot();
});
afterEach(async () => {
  await nodeWork().drain(1_000);
  configureNodeWork(previousWork);
  services.runtime.close();
  await removeTestDirectory(dir);
});

async function call(method: string, path: string, body?: unknown, options: { authed?: boolean; surface?: string } = {}): Promise<GatewayResponse> {
  const [pathname = "", search = ""] = path.split("?");
  return handleRequest(deps, {
    method,
    path: pathname,
    query: Object.fromEntries(new URLSearchParams(search)),
    headers: {
      ...(options.authed === false ? {} : { authorization: `Bearer ${services.runtime.identity.localToken}` }),
      ...(options.surface === undefined ? {} : { "x-clarkcant-surface": options.surface }),
    },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

async function openWorkspace(): Promise<WorkspaceView> {
  const response = await call("GET", "/workspace");
  expect(response.status).toBe(200);
  return workspaceViewSchema.parse(response.body);
}

let counter = 0;
const command = (edit: object, base = 0, commandId = `cmd_${(counter += 1)}`) => ({ v: 1, commandId, base: cursor(base), ...edit });
const add = (name: string, target: object = { kind: "note" }) => ({
  type: "item.add", itemId: `sitem_${name}`, target, position: { x: 0, y: 0 }, size: { width: 200, height: 100 },
});

async function send(sceneId: string, commands: object[], options: { after?: number; clientId?: string } = {}): Promise<SceneCommandResponse> {
  const response = await call("POST", `/workspace/scenes/${sceneId}/commands`, {
    v: 1, clientId: options.clientId ?? "client_desktop", after: cursor(options.after ?? 0), commands,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const answer = sceneCommandResponseSchema.parse(response.body);
  for (const outcome of answer.outcomes) cursors.set(outcome.revision, outcome.cursor);
  return answer;
}

const nodeId = () => services.runtime.identity.nodeId;
function conversation(id: string): void {
  createConversation(services.runtime.db, { conversationId: id, homeNodeId: nodeId(), at: clock as never });
}

describe("opening the workspace", () => {
  it("makes one empty scene the first time and finds the same one after a restart", async () => {
    expect(allRows(services.runtime.db, "SELECT * FROM workspaces")).toEqual([]);
    const first = await openWorkspace();
    expect(first.workspace.homeNodeId).toBe(nodeId());
    expect(first.scene).toMatchObject({ sceneId: first.workspace.defaultSceneId, revision: 0, cursor: SCENE_ORIGIN, items: [], conflicts: [] });
    services.runtime.close();
    boot();
    expect(await openWorkspace()).toEqual(first);
  });

  it("is refused without the token, and by the wrong method", async () => {
    for (const [method, path] of [
      ["GET", "/workspace"], ["POST", "/workspace/scenes/scene_1/commands"], ["GET", "/workspace/scenes/scene_1/changes"],
      ["PUT", "/workspace/scenes/scene_1/views/client_1"], ["POST", "/workspace/references"], ["POST", "/workspace/references/check"],
    ] as const) {
      expect((await call(method, path, {}, { authed: false })).status, path).toBe(401);
    }
    const { scene } = await openWorkspace();
    for (const [method, path] of [
      ["POST", "/workspace"], ["PUT", `/workspace/scenes/${scene.sceneId}`], ["GET", `/workspace/scenes/${scene.sceneId}/commands`],
      ["POST", `/workspace/scenes/${scene.sceneId}/changes`], ["DELETE", `/workspace/scenes/${scene.sceneId}/views/client_1`], ["PATCH", "/workspace/references"],
    ] as const) {
      expect((await call(method, path, {})).body, path).toMatchObject({ code: "METHOD_NOT_ALLOWED" });
    }
  });

  it("answers 404 for a scene that is not there, whatever is asked of it", async () => {
    const commands = { v: 1, clientId: "client_1", after: SCENE_ORIGIN, commands: [command(add("a"))] };
    for (const [method, path, body] of [
      ["GET", "/workspace/scenes/scene_none", undefined], ["GET", "/workspace/scenes/nonsense", undefined],
      ["GET", `/workspace/scenes/scene_none/changes?after=${SCENE_ORIGIN}`, undefined], ["POST", "/workspace/scenes/scene_none/commands", commands],
      ["GET", "/workspace/scenes/scene_none/views/client_1", undefined],
    ] as const) {
      expect(await call(method, path, body), path).toMatchObject({ status: 404, body: { code: "SCENE_NOT_FOUND" } });
    }
  });
});

describe("sending edits", () => {
  it("answers with each outcome and everything the screen was missing", async () => {
    const { scene } = await openWorkspace();
    await send(scene.sceneId, [command(add("a")), command({ type: "item.move", itemId: "sitem_a", position: { x: 5, y: 5 } })]);
    const answer = await send(scene.sceneId, [command({ type: "item.rename", itemId: "sitem_a", title: "Plan" }, 2)], { clientId: "client_tablet" });
    expect(answer.outcomes).toMatchObject([{ status: "applied", changed: true, revision: 3 }]);
    expect(answer.delta).toMatchObject({ from: SCENE_ORIGIN, revision: 3, cursor: cursor(3), items: [{ title: "Plan", position: { x: 5, y: 5 } }] });
  });

  it("answers a request whose reply was lost exactly as the first time", async () => {
    const { scene } = await openWorkspace();
    const commands = [command(add("a")), command({ type: "item.rename", itemId: "sitem_a", title: "Plan" })];
    const first = await send(scene.sceneId, commands);
    expect(await send(scene.sceneId, commands)).toEqual(first);
    expect((await openWorkspace()).scene).toMatchObject({ revision: 2, items: [{ title: "Plan" }] });
  });

  it("refuses a body outside the schema, whole", async () => {
    const { scene } = await openWorkspace();
    const path = `/workspace/scenes/${scene.sceneId}/commands`;
    const request = (commands: unknown[]) => ({ v: 1, clientId: "client_1", after: SCENE_ORIGIN, commands });
    for (const body of [
      {}, request([]), request([command(add("a")), { type: "item.explode" }]), { ...request([command(add("a"))]), v: 2 },
      request([command({ ...add("a"), target: { kind: "task", nodeId: nodeId(), taskId: "task_1", state: "running" } })]),
      request(Array.from({ length: WORKSPACE_LIMITS.commandsPerRequest + 1 }, (_, index) => command(add(`n${index}`)))),
    ]) {
      expect(await call("POST", path, body)).toMatchObject({ status: 400, body: { code: "INVALID_SCHEMA" } });
    }
    expect((await openWorkspace()).scene.revision).toBe(0);
  });

  it("shows only what is there and theirs, on this computer or one they paired", async () => {
    const { scene } = await openWorkspace();
    conversation("conv_mine");
    const { db } = services.runtime;
    const peer = { endpoint: "http://127.0.0.1:1", publicKey: "k", fingerprint: "f", tokenHash: "h", pairedAt: clock, revokedAt: null };
    upsertPeer(db, { ...peer, peerNodeId: "node_trusted", trustedAt: clock } as never);
    upsertPeer(db, { ...peer, peerNodeId: "node_revoked", tokenHash: "h2", trustedAt: clock, revokedAt: clock } as never);
    const on = (node: string, conversationId: string) => ({ kind: "conversation", nodeId: node, conversationId });
    const { outcomes } = await send(scene.sceneId, [
      command(add("mine", on(nodeId(), "conv_mine"))),
      command(add("gone", on(nodeId(), "conv_none"))),
      command(add("peer", on("node_trusted", "conv_theirs"))),
      command(add("revoked", on("node_revoked", "conv_theirs"))),
      command(add("stranger", on("node_unknown", "conv_mine"))),
      command(add("widget", { kind: "widget", nodeId: nodeId(), instanceId: "winst_none", conversationId: "conv_mine" })),
      command(add("artifact", { kind: "artifact", nodeId: nodeId(), artifactId: "art_none", revision: `sha256:${"a".repeat(64)}` })),
    ]);
    expect(outcomes.map((outcome) => (outcome.status === "rejected" ? outcome.code : outcome.status))).toEqual([
      "applied", "TARGET_UNKNOWN", "applied", "TARGET_NODE_UNKNOWN", "TARGET_NODE_UNKNOWN", "TARGET_UNKNOWN", "TARGET_UNKNOWN",
    ]);
  });

  it("has a body ceiling on every workspace path and on no other", async () => {
    for (const path of ["/workspace/scenes/scene_1/commands", "//workspace/references", "/workspace"]) {
      expect(bodyLimitForPath(path), path).toBe(WORKSPACE_LIMITS.requestBytes);
    }
    expect(bodyLimitForPath("/workspaces")).toBeUndefined();
    const server = createNodeServer({ services, origin: "http://127.0.0.1" } as never);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/workspace/scenes/scene_1/commands`, {
        method: "POST",
        headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, "content-type": "application/json" },
        body: "x".repeat(WORKSPACE_LIMITS.requestBytes + 1),
      });
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ error: { code: "PAYLOAD_TOO_LARGE" } });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("catching up", () => {
  it("replays what is different since a scene the node had", async () => {
    const { scene } = await openWorkspace();
    await send(scene.sceneId, [command(add("a")), command(add("b")), command({ type: "item.remove", itemId: "sitem_a" })]);
    const response = await call("GET", `/workspace/scenes/${scene.sceneId}/changes?after=${cursor(1)}`);
    expect(response.status).toBe(200);
    expect(sceneDeltaSchema.parse(response.body)).toMatchObject({ from: cursor(1), revision: 3, cursor: cursor(3), items: [{ itemId: "sitem_b" }], removedItemIds: ["sitem_a"] });
    for (const after of ["", "1", "-1", "x", "1.5", `01${cursor(1).slice(1)}`]) {
      expect((await call("GET", `/workspace/scenes/${scene.sceneId}/changes?after=${after}`)).body, after).toMatchObject({ code: "INVALID_SCHEMA" });
    }
  });

  it("tells a screen that was away too long to take a fresh snapshot, and where", async () => {
    const { scene } = await openWorkspace();
    await send(scene.sceneId, [command(add("a")), command(add("b"))]);
    clock = "2027-02-01T09:00:00.000Z";
    const late = await send(scene.sceneId, [command({ type: "item.rename", itemId: "sitem_b", title: "Later" }, 2)], { after: 0 });
    expect(late).toMatchObject({ outcomes: [{ status: "applied" }], revision: 3, delta: null });
    const response = await call("GET", `/workspace/scenes/${scene.sceneId}/changes?after=${cursor(1)}`);
    expect(response).toMatchObject({ status: 410, body: { code: "CURSOR_EXPIRED", revision: 3, retainedFrom: 2 } });
    const { message, snapshot } = response.body as { message: string; snapshot: string };
    expect(message).toContain("fresh snapshot");
    expect(await call("GET", snapshot)).toMatchObject({ status: 200, body: { revision: 3, items: [{ itemId: "sitem_a" }, { title: "Later" }] } });
  });

  it("tells a screen that holds a scene of another history the same, though the number is one it has", async () => {
    const { scene } = await openWorkspace();
    await send(scene.sceneId, [command(add("a")), command({ type: "item.rename", itemId: "sitem_a", title: "Here" }), command(add("b"))]);
    const elsewhere = `2.${"e".repeat(32)}`;
    expect(await call("GET", `/workspace/scenes/${scene.sceneId}/changes?after=${elsewhere}`)).toMatchObject({
      status: 410, body: { code: "CURSOR_EXPIRED", revision: 3, retainedFrom: 0, snapshot: `/workspace/scenes/${scene.sceneId}` },
    });
    const edit = { ...command({ type: "item.rename", itemId: "sitem_a", title: "There" }, 0, "cmd_there"), base: elsewhere };
    const response = await call("POST", `/workspace/scenes/${scene.sceneId}/commands`, { v: 1, clientId: "client_tablet", after: elsewhere, commands: [edit] });
    expect(sceneCommandResponseSchema.parse(response.body)).toMatchObject({ outcomes: [{ status: "conflict", conflictIds: ["sconf_there"] }], delta: null });
    expect((await openWorkspace()).scene).toMatchObject({
      items: [{ title: "Here" }, {}], conflicts: [{ field: "title", current: "Here", drafts: [{ value: "There" }] }],
    });
  });
});

describe("two screens writing one title", () => {
  it("shows both, takes one choice, and refuses a second", async () => {
    const { scene } = await openWorkspace();
    await send(scene.sceneId, [command(add("a"))]);
    await send(scene.sceneId, [command({ type: "item.rename", itemId: "sitem_a", title: "Desktop" }, 1)]);
    const held = await send(scene.sceneId, [command({ type: "item.rename", itemId: "sitem_a", title: "Tablet" }, 1, "cmd_tablet")], { clientId: "client_tablet", after: 1 });
    expect(held).toMatchObject({ outcomes: [{ status: "conflict", conflictIds: ["sconf_tablet"] }], delta: { items: [{ title: "Desktop" }] } });
    const [conflict] = held.delta?.conflicts ?? [];
    const path = `/workspace/scenes/${scene.sceneId}/conflicts/sconf_tablet/resolve`;
    const choose = (commandId: string, expectedRevision: number, choice: object = { use: "draft", commandId: "cmd_tablet" }) =>
      call("POST", path, { v: 1, clientId: "client_desktop", commandId, after: cursor(held.revision), expectedRevision, choice });

    expect(await choose("cmd_r0", (conflict?.revision ?? 0) - 1)).toMatchObject({ status: 409, body: { code: "CONFLICT_CHANGED" } });
    expect(await choose("cmd_r1", conflict?.revision ?? 0, { use: "draft", commandId: "cmd_none" })).toMatchObject({ status: 400, body: { code: "CHOICE_NOT_POSSIBLE" } });
    const settled = await choose("cmd_r2", conflict?.revision ?? 0);
    expect(settled.status).toBe(200);
    expect(sceneResolutionResponseSchema.parse(settled.body)).toMatchObject({ delta: { items: [{ title: "Tablet" }], closedConflictIds: ["sconf_tablet"] } });
    expect(await choose("cmd_r2", conflict?.revision ?? 0)).toEqual(settled);
    expect(await choose("cmd_r3", conflict?.revision ?? 0)).toMatchObject({ status: 409, body: { code: "CONFLICT_ALREADY_RESOLVED" } });
    expect(await call("POST", path.replace("sconf_tablet", "sconf_none"), { v: 1, clientId: "client_1", commandId: "cmd_r4", after: SCENE_ORIGIN, expectedRevision: 1, choice: { use: "current" } }))
      .toMatchObject({ status: 404, body: { code: "CONFLICT_UNKNOWN" } });
  });

  it("leaves the choice to the person: no machine surface can settle it, though it can make edits and read what is open", async () => {
    const { scene } = await openWorkspace();
    await send(scene.sceneId, [command(add("a"))]);
    await send(scene.sceneId, [command({ type: "item.rename", itemId: "sitem_a", title: "Desktop" }, 1)]);
    const held = await send(scene.sceneId, [command({ type: "item.rename", itemId: "sitem_a", title: "Tablet" }, 1, "cmd_tablet")], { clientId: "client_tablet" });
    const path = `/workspace/scenes/${scene.sceneId}/conflicts/sconf_tablet/resolve`;
    const choice = { v: 1, clientId: "client_program", commandId: "cmd_program", after: cursor(held.revision), expectedRevision: held.revision, choice: { use: "draft", commandId: "cmd_tablet" } };

    // What the relays, MCP and `clarkcant api` ask before they pass anything on.
    for (const spelled of [path, `/${path}/`, `${path}?x=1`]) expect(isPersonOnlyRoute("post", spelled), spelled).toBe(true);
    expect(isPersonOnlyRoute("POST", `/workspace/scenes/${scene.sceneId}/commands`)).toBe(false);
    expect(routeAccess(path)).toBe("person");
    for (const surface of MACHINE_SURFACES) {
      expect(await call("POST", path, choice, { surface }), surface).toMatchObject({ status: 403, body: { code: "PERSON_ONLY" } });
    }
    const { conflicts, items, revision } = (await openWorkspace()).scene;
    expect({ conflicts: conflicts.length, title: items[0]?.title, revision }).toEqual({ conflicts: 1, title: "Desktop", revision: held.revision });
    expect(await call("GET", `/workspace/scenes/${scene.sceneId}`, undefined, { surface: "mcp" })).toMatchObject({ status: 200 });
    expect(await call("POST", path, choice)).toMatchObject({ status: 200 });
  });

  it("refuses a machine surface an edit that would let go of words that wait, and applies nothing sent with it", async () => {
    const { scene } = await openWorkspace();
    await send(scene.sceneId, [command(add("a")), command(add("b"))]);
    const { revision: seen } = (await openWorkspace()).scene;
    await send(scene.sceneId, [command({ type: "note.edit", itemId: "sitem_a", note: "Desktop" }, seen)]);
    const held = await send(scene.sceneId, [command({ type: "note.edit", itemId: "sitem_a", note: "Tablet" }, seen, "cmd_tablet")], { clientId: "client_tablet" });
    expect(held.outcomes).toMatchObject([{ status: "conflict" }]);
    const before = (await openWorkspace()).scene;
    const other = { type: "item.rename", itemId: "sitem_b", title: "Program" };
    const edit = (clientId: string, wanted: object, base = before.revision) =>
      ({ v: 1, clientId, after: cursor(base), commands: [command(other, before.revision), command(wanted, base)] });
    const path = `/workspace/scenes/${scene.sceneId}/commands`;

    const lettingGo = {
      "as the screen whose words wait": edit("client_tablet", { type: "note.edit", itemId: "sitem_a", note: "Program" }),
      "as that screen, from an older scene": edit("client_tablet", { type: "note.edit", itemId: "sitem_a", note: "Program" }, seen),
      "by writing the waiting words itself": edit("client_program", { type: "note.edit", itemId: "sitem_a", note: "Tablet" }),
      "by taking the item off": edit("client_program", { type: "item.remove", itemId: "sitem_a" }),
    };
    for (const surface of MACHINE_SURFACES) {
      for (const [how, body] of Object.entries(lettingGo)) {
        expect(await call("POST", path, body, { surface }), `${surface} ${how}`).toMatchObject({ status: 403, body: { code: "PERSON_ONLY", surface } });
      }
    }
    expect((await openWorkspace()).scene).toEqual(before);

    // What it may do beside a conflict, and what the person may still do to end it.
    const beside = await call("POST", path, edit("client_program", { type: "item.move", itemId: "sitem_a", position: { x: 9, y: 9 } }), { surface: "mcp" });
    expect(beside).toMatchObject({ status: 200, body: { outcomes: [{ status: "applied" }, { status: "applied" }] } });
    expect((await openWorkspace()).scene.conflicts).toMatchObject([{ drafts: [{ value: "Tablet" }] }]);
    expect(await call("POST", path, { ...lettingGo["by writing the waiting words itself"], clientId: "client_desktop" })).toMatchObject({ status: 200 });
    expect((await openWorkspace()).scene.conflicts).toEqual([]);
  });
});

describe("where a screen is looking", () => {
  it("is each screen's own", async () => {
    const { scene } = await openWorkspace();
    await send(scene.sceneId, [command(add("a"))]);
    const view = { v: 1, camera: { x: 9, y: 9 }, zoom: 2, selection: ["sitem_a"], focusItemId: "sitem_a", collapsedGroupIds: [] };
    const path = (client: string) => `/workspace/scenes/${scene.sceneId}/views/${client}`;
    expect(await call("PUT", path("client_phone"), view)).toMatchObject({ status: 200, body: { view, savedAt: clock } });
    expect(sceneViewResponseSchema.parse((await call("GET", path("client_desktop"))).body)).toMatchObject({ savedAt: null, view: { zoom: 1 } });
    expect((await openWorkspace()).scene.revision).toBe(1);
    expect(await call("PUT", path("client_phone"), { ...view, zoom: 0 })).toMatchObject({ status: 400, body: { code: "INVALID_SCHEMA" } });
    expect(await call("GET", path("phone"))).toMatchObject({ status: 400 });
  });
});

describe("the work a scene shows", () => {
  it("keeps running when its item is closed, reopened, replayed and repeated, and none of that starts anything", async () => {
    const { db } = services.runtime;
    conversation("conv_work");
    configureNodeWork(createWorkSupervisor({ journal: createWorkJournal({ db, nodeId: nodeId(), machineBootId: undefined }) }));
    let aborted = false;
    let started = 0;
    let finish = (): void => undefined;
    const job = nodeWork().submitBackground({
      conversationId: "conv_work", title: "Review the report", requestText: "Review the report",
      run(signal) {
        started += 1;
        signal.addEventListener("abort", () => { aborted = true; });
        return new Promise<void>((resolve) => { finish = resolve; });
      },
    });
    if (!job.accepted) throw new Error("the job was not accepted");
    upsertTask(db, { taskId: "task_1", conversationId: "conv_work", homeNodeId: nodeId(), state: "running", revision: 1, goal: "Report", createdAt: clock, updatedAt: clock } as never);
    const effects = () => ["tasks", "runs", "commands", "messages", "outbox", "work_runs"].map((table) => [table, allRows(db, `SELECT * FROM ${table}`)]);
    const before = effects();

    const { scene } = await openWorkspace();
    const place = [
      command(add("job", { kind: "background-work", nodeId: nodeId(), workId: job.workId })),
      command(add("task", { kind: "task", nodeId: nodeId(), taskId: "task_1" })),
      command(add("chat", { kind: "conversation", nodeId: nodeId(), conversationId: "conv_work" })),
    ];
    expect((await send(scene.sceneId, place)).outcomes).toMatchObject([{ status: "applied" }, { status: "applied" }, { status: "applied" }]);
    await send(scene.sceneId, ["job", "task", "chat"].map((name) => command({ type: "item.remove", itemId: `sitem_${name}` }, 3)));
    expect((await openWorkspace()).scene.items).toEqual([]);
    // Opened again, sent again after a lost reply, and replayed from the start.
    await send(scene.sceneId, [command(add("job-again", { kind: "background-work", nodeId: nodeId(), workId: job.workId }), 6)]);
    await send(scene.sceneId, place);
    await call("GET", `/workspace/scenes/${scene.sceneId}/changes?after=${SCENE_ORIGIN}`);

    expect({ aborted, started, modelTurns }).toEqual({ aborted: false, started: 1, modelTurns: 0 });
    expect(nodeWork().list()).toMatchObject([{ workId: job.workId, state: "running" }]);
    expect(effects()).toEqual(before);
    finish();
  });
});
