import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { type Instant, MACHINE_SURFACE_HEADER, WEB_SESSION_ERRORS, peerAllowanceAnswerSchema, peerAllowanceChoicesSchema } from "@clarkcant/contracts";
import { getTask, livePeerAllowance, pendingOutbox, putPeerAllowance, upsertProject } from "@clarkcant/storage";

import { createAutomationTools } from "../src/automation-tools.ts";
import { identityOf, pair, tokenFor } from "./live-nodes.ts";
import { type MeshNode, allow, meshNodes, said, tasksOn, twoMachines, waitUntil } from "./mesh-nodes.ts";
import { Browser, type BrowserNode, mintCode } from "./web-browser.ts";

/**
 * Letting another machine run work here, and taking that back, by pressing it: the same permission the person can give
 * in words, for the person only, and one that never leaves work waiting under a permission that is gone.
 */

const nodes = meshNodes();
afterEach(() => nodes.stopAll());

const allowanceOf = (peer: MeshNode): string => `/peers/${identityOf(peer).nodeId}/allowance`;

/** A project this node knows, as the finder leaves one. */
function project(node: MeshNode, name: string, options: { git?: boolean } = {}): string {
  const path = join(node.root, name);
  mkdirSync(options.git === true ? join(path, ".git") : path, { recursive: true });
  upsertProject(node.services.runtime.db, {
    projectId: `project_${name}`, nodeId: identityOf(node).nodeId, path, name, aliases: [], gitRemote: undefined, markers: [],
    kind: "other" as never, mtime: 1, lastUsedAt: undefined, indexedAt: new Date().toISOString(),
  });
  return path;
}

const handOver = async (home: MeshNode, gpu: MeshNode, conversationId: string, goal: string): Promise<string> => {
  const placed = await home.ask("POST", "/mesh/tasks", {
    conversationId, goal, node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }],
  });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return String(placed.body["taskId"]);
};

/** Work that waits on `gpu` behind work that runs there: what a standing request on `home` hands over each time it comes up. */
async function waitingBehindRunning(home: MeshNode, gpu: MeshNode, onHome: string): Promise<{ running: string[]; waiting: string[] }> {
  const { db, identity } = home.services.runtime;
  const tool = createAutomationTools({
    db, nodeId: identity.nodeId, principalId: identity.ownerPrincipalId, ownerPrincipalId: identity.ownerPrincipalId, conversationId: onHome,
    now: () => new Date().toISOString() as Instant, newId: home.services.conductor.newId, ownedRoots: () => [home.root],
    kick: () => home.services.automation?.kick(), kickDelivery: () => home.services.peerDelivery?.kick(), fingerprint: identity.fingerprint,
  }).find((one) => one.name === "create_automation");
  const { text } = (await tool?.execute({
    summary: "Dựng cảnh", topic: "local.scene.ready", action: "task", goal: "Render the scene.",
    folders: [{ path: gpu.root, access: "write" }], allowedEffects: ["read", "local-write"], executor: identityOf(gpu).nodeId,
  } as never)) as { text: string };
  expect(text).toContain("Set up.");
  await waitUntil(() => pendingOutbox(db).length === 0, "the grant to arrive there");
  for (const scene of ["1", "2", "3"]) {
    const sent = await home.ask("POST", "/signals", {
      source: { kind: "local", sourceId: "scenes" }, topic: "local.scene.ready", payload: {}, occurredAt: new Date().toISOString(), dedupeKey: scene,
    });
    expect(sent.status).toBe(202);
  }
  const inState = (state: string): string[] => (gpu.services.taskDispatch?.work() ?? []).filter((one) => one.state === state).map((one) => one.workId);
  await waitUntil(() => tasksOn(gpu).length === 3 && inState("running").length + inState("queued").length === 3 && gpu.runs() > 0, "all three to be there");
  expect(inState("queued").length).toBeGreaterThan(0);
  return { running: inState("running"), waiting: inState("queued") };
}

const stateOn = (node: MeshNode, taskId: string): string | undefined => getTask(node.services.runtime.db, taskId)?.state;
const ended = (node: MeshNode, taskIds: readonly string[]): boolean => taskIds.every((id) => ["cancelled", "failed"].includes(stateOn(node, id) ?? ""));

describe("letting a paired machine work here with a press", { timeout: 60_000 }, () => {
  it("offers the projects this machine knows, and allows exactly the folders chosen", async () => {
    const { home, gpu } = await twoMachines(nodes);
    const photos = project(home, "photos");
    const clark = project(home, "clark", { git: true });

    const offered = peerAllowanceChoicesSchema.parse((await home.ask("GET", allowanceOf(gpu))).body);
    expect(offered).toEqual({ worksHere: null, projects: expect.arrayContaining([{ name: "photos", path: photos }, { name: "clark", path: clark }]) as unknown });

    const allowed = await home.ask("PUT", allowanceOf(gpu), { places: [{ path: photos, readOnly: true }, { path: clark, readOnly: false }] });
    expect(allowed.status).toBe(200);
    expect(peerAllowanceAnswerSchema.parse(allowed.body)).toMatchObject({
      worksHere: { places: [{ name: photos, readOnly: true }, { name: clark, readOnly: false }] }, stopped: 0, going: 0,
    });
    // Written as the same permission the words write: a project under Git can be worked on in a copy of its own too.
    const grant = livePeerAllowance(home.services.runtime.db, identityOf(gpu).nodeId, new Date().toISOString() as Instant)?.grant;
    expect(grant?.resources.map(({ resourceId, kind, access }) => [resourceId, kind, access])).toEqual([
      [photos, "folder", "read"], [clark, "folder", "write"], [clark, "repository", "write"],
    ]);
    expect(grant?.allowedEffectCategories).toEqual(["read", "local-write"]);
    expect(grant?.budget?.maxArtifactBytes).toBeUndefined();

    // Looking only, when nothing chosen may be changed.
    await home.ask("PUT", allowanceOf(gpu), { places: [{ path: photos, readOnly: true }] });
    expect(livePeerAllowance(home.services.runtime.db, identityOf(gpu).nodeId, new Date().toISOString() as Instant)?.grant.allowedEffectCategories).toEqual(["read"]);
  });

  it("runs what the other machine hands over then, and reports it here", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    expect((await gpu.ask("PUT", allowanceOf(home), { places: [{ path: gpu.root, readOnly: false }] })).status).toBe(200);
    const taskId = await handOver(home, gpu, onHome, "Write the note.");
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "succeeded", "the work to be done there");
    expect(said(gpu, onGpu).join("\n")).toContain("Write the note.");
  });

  it("refuses a folder Clark does not work in, one that is not there, and a machine nobody confirmed", async () => {
    const home = await nodes.start("Máy bàn");
    const studio = await nodes.start("Mac Studio");
    await pair(home, studio, { advertise: true });
    const put = async (path: string) => (await home.ask("PUT", allowanceOf(studio), { places: [{ path, readOnly: true }] }));
    expect(await put("/etc")).toMatchObject({ status: 400, body: { code: "FOLDER_NOT_OURS" } });
    expect(await put(join(home.root, "..", "..", "elsewhere"))).toMatchObject({ status: 400, body: { code: "FOLDER_NOT_OURS" } });
    expect(await put(join(home.root, "gone"))).toMatchObject({ status: 400, body: { code: "FOLDER_MISSING" } });
    expect(await home.ask("PUT", allowanceOf(studio), { places: [] })).toMatchObject({ status: 400, body: { code: "INVALID_SCHEMA" } });
    expect(await home.ask("PUT", "/peers/node_unknown/allowance", { places: [{ path: home.root, readOnly: true }] })).toMatchObject({ status: 404, body: { code: "PEER_UNKNOWN" } });
    await home.ask("POST", `/peers/${identityOf(studio).nodeId}/revoke`, {});
    expect(await put(home.root)).toMatchObject({ status: 404, body: { code: "PEER_UNKNOWN" } });
  });

  it("is the person's: neither a program carrying their token nor the other machine can press it", async () => {
    const { home, gpu } = await twoMachines(nodes);
    const send = async (method: string, headers: Record<string, string>): Promise<number> =>
      (await fetch(`${home.base}${allowanceOf(gpu)}`, {
        method, headers: { "content-type": "application/json", ...headers },
        ...(method === "PUT" ? { body: JSON.stringify({ places: [{ path: home.root, readOnly: false }] }) } : {}),
      })).status;
    for (const method of ["PUT", "DELETE"]) {
      for (const surface of ["mcp", "relay", "cli-api"]) {
        expect(await send(method, { authorization: `Bearer ${home.token}`, [MACHINE_SURFACE_HEADER]: surface }), `${method} ${surface}`).toBe(403);
      }
      expect(await send(method, { authorization: `Bearer ${tokenFor(gpu, home)}` }), `${method} by the other machine`).toBe(401);
      expect(await send(method, {}), `${method} by nobody`).toBe(401);
    }
    expect(livePeerAllowance(home.services.runtime.db, identityOf(gpu).nodeId, new Date().toISOString() as Instant)).toBeUndefined();
  });

  it("lets a signed-in browser choose among the projects, and never a folder it wrote itself", async () => {
    const { home, gpu } = await twoMachines(nodes);
    const photos = project(home, "photos");
    mkdirSync(join(home.root, "private"));
    const page = { services: home.services, port: Number(new URL(home.base).port) } as BrowserNode;
    const browser = new Browser(page);
    await browser.signIn((await mintCode(page)).code);
    const put = (path: string) => browser.request("PUT", allowanceOf(gpu), { places: [{ path, readOnly: true }] });
    expect((await put(join(home.root, "private"))).json()).toMatchObject({ code: WEB_SESSION_ERRORS.localPath });
    expect((await put(photos)).status).toBe(200);
    // One that was allowed on the machine itself can be kept, though it is no project.
    await home.ask("PUT", allowanceOf(gpu), { places: [{ path: join(home.root, "private"), readOnly: true }] });
    expect((await put(join(home.root, "private"))).status).toBe(200);
    expect((await browser.request("DELETE", allowanceOf(gpu))).status).toBe(200);
  });
});

describe("taking it back", { timeout: 60_000 }, () => {
  it.each(["a press", "words"])("with %s stops what had not started, and leaves what runs", async (how) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    const { running, waiting } = await waitingBehindRunning(home, gpu, onHome);
    const runs = gpu.runs();

    if (how === "words") {
      const said = await allow(gpu, onGpu, home, { stop: true });
      expect(said).toContain(`${String(waiting.length)} of its tasks had not started and were cancelled`);
      expect(said).toContain(`${String(running.length)} already under way goes on`);
    } else {
      expect(await gpu.ask("DELETE", allowanceOf(home))).toMatchObject({ status: 200, body: { worksHere: null, stopped: waiting.length, going: running.length } });
    }
    await waitUntil(() => ended(gpu, waiting), "what waited to be stopped there");
    expect(running.map((id) => stateOn(gpu, id))).toEqual(running.map(() => "running"));
    expect(gpu.runs()).toBe(runs);
    // The machine that asked is told, rather than left waiting for an answer that will not come.
    await waitUntil(() => ended(home, waiting), "the other machine to hear it");
    expect(running.map((id) => stateOn(home, id))).toEqual(running.map(() => "running"));
  });

  it("stops work that waits for something this machine cannot run yet, so it does not start by itself later", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const taskId = await handOver(home, gpu, onHome, "Write the note.");
    await waitUntil(() => stateOn(home, taskId) === "succeeded", "the first to be done");
    // As after a restart in which what runs it did not load.
    gpu.services.runtime.db.prepare("UPDATE tasks SET state = 'waiting_capability' WHERE task_id = ?").run(taskId);
    home.services.runtime.db.prepare("UPDATE tasks SET state = 'running' WHERE task_id = ?").run(taskId);
    expect((await gpu.ask("DELETE", allowanceOf(home))).body).toMatchObject({ stopped: 1, going: 0 });
    expect(stateOn(gpu, taskId)).toBe("cancelled");
    await waitUntil(() => stateOn(home, taskId) === "cancelled", "the other machine to hear it");
  });

  it("answers for nothing to take back, and gives back exactly what was taken when asked again", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    expect(await gpu.ask("DELETE", allowanceOf(home))).toMatchObject({ status: 404, body: { code: "NOTHING_ALLOWED" } });
    expect(await gpu.ask("PUT", allowanceOf(home), { restore: true })).toMatchObject({ status: 409, body: { code: "NOTHING_TO_RESTORE" } });

    // Given in words, with more than a press gives.
    await allow(gpu, onGpu, home, { effects: ["read", "local-write", "external-write"], maxArtifactBytes: 5_000 });
    const { db } = gpu.services.runtime;
    const live = () => livePeerAllowance(db, identityOf(home).nodeId, new Date().toISOString() as Instant);
    const before = live()?.grant;
    await gpu.ask("DELETE", allowanceOf(home));
    expect(live()).toBeUndefined();
    expect((await gpu.ask("PUT", allowanceOf(home), { restore: true })).status).toBe(200);
    expect(live()?.grant).toEqual(before);
    await waitUntil(() => home.services.peerDelivery !== undefined, "delivery");
    const taskId = await handOver(home, gpu, onHome, "Write the note.");
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "succeeded", "the work to run again");

    // What was allowed under an earlier pairing is not brought back by a press.
    await gpu.ask("DELETE", allowanceOf(home));
    db.prepare("UPDATE peers SET paired_at = ?").run(new Date(Date.now() + 1_000).toISOString());
    expect(await gpu.ask("PUT", allowanceOf(home), { restore: true })).toMatchObject({ status: 409, body: { code: "NOTHING_TO_RESTORE" } });
  });

  it("keeps what words gave when a press adds a folder or changes one", async () => {
    const { gpu, home, onGpu } = await twoMachines(nodes);
    const repo = project(gpu, "clark", { git: true });
    const more = project(gpu, "photos");
    await allow(gpu, onGpu, home, { folders: [{ path: gpu.root, access: "write" }], effects: ["read", "local-write", "external-write"], maxArtifactBytes: 5_000 });
    const live = () => livePeerAllowance(gpu.services.runtime.db, identityOf(home).nodeId, new Date().toISOString() as Instant)?.grant;
    const places = () => live()?.resources.map(({ resourceId, kind, access }) => [resourceId, kind, access]);

    // What the page sends back for what was there already, with one folder more.
    expect((await gpu.ask("PUT", allowanceOf(home), { places: [{ path: gpu.root, readOnly: false }, { path: more, readOnly: true }] })).status).toBe(200);
    expect(places()).toEqual([[gpu.root, "folder", "write"], [more, "folder", "read"]]);
    expect(live()?.allowedEffectCategories).toEqual(["read", "local-write", "external-write"]);
    expect(live()?.budget?.maxArtifactBytes).toBe(5_000);
    // The page is told, so it does not say that sending still waits for a yes.
    expect((await gpu.ask("GET", allowanceOf(home))).body).toMatchObject({ worksHere: { actsOutside: true, returnsFiles: true } });

    // A folder whose files may no longer change is given the new way.
    await gpu.ask("PUT", allowanceOf(home), { places: [{ path: gpu.root, readOnly: true }] });
    expect(places()).toEqual([[gpu.root, "folder", "read"]]);

    // A repository given on its own stays a copy of its own: adding a folder does not open it for writing in place.
    const { db, identity } = gpu.services.runtime;
    await createAutomationTools({
      db, nodeId: identity.nodeId, principalId: identity.ownerPrincipalId, ownerPrincipalId: identity.ownerPrincipalId, conversationId: onGpu,
      now: () => new Date().toISOString() as Instant, newId: gpu.services.conductor.newId, ownedRoots: () => [gpu.root], dataDir: gpu.services.runtime.dataDir, kick: () => undefined,
    }).find((one) => one.name === "allow_peer_tasks")?.execute({ peer: identityOf(home).nodeId, repositories: [repo], allowedEffects: ["read", "local-write"] } as never);
    expect(places()).toEqual([[repo, "repository", "write"]]);
    await gpu.ask("PUT", allowanceOf(home), { places: [{ path: repo, readOnly: false }, { path: more, readOnly: true }] });
    expect(places()).toEqual([[repo, "repository", "write"], [more, "folder", "read"]]);
  });

  it("stops work that waits when its folder is no longer among those allowed", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    mkdirSync(join(gpu.root, "other"));
    await allow(gpu, onGpu, home);
    const { running, waiting } = await waitingBehindRunning(home, gpu, onHome);

    // The same folders once more change nothing for what waits.
    expect((await gpu.ask("PUT", allowanceOf(home), { places: [{ path: gpu.root, readOnly: false }] })).body).toMatchObject({ stopped: 0, going: 3 });
    expect((await gpu.ask("PUT", allowanceOf(home), { places: [{ path: join(gpu.root, "other"), readOnly: false }] })).body).toMatchObject({ stopped: waiting.length, going: running.length });
  });
});

describe("Clark's own data folder", { timeout: 60_000 }, () => {
  /** A machine that works in the folder above its data folder, which holds its token and its conversations. */
  async function above() {
    const made = await twoMachines(nodes);
    const data = made.gpu.services.runtime.dataDir;
    const holder = dirname(data);
    made.gpu.services.projects.roots = () => [holder, made.gpu.root];
    upsertProject(made.gpu.services.runtime.db, {
      projectId: "project_holder", nodeId: identityOf(made.gpu).nodeId, path: holder, name: "holder", aliases: [], gitRemote: undefined, markers: [],
      kind: "other" as never, mtime: 1, lastUsedAt: undefined, indexedAt: new Date().toISOString(),
    });
    const inside = join(data, "inside");
    mkdirSync(inside, { recursive: true });
    const link = join(made.gpu.root, "innocent");
    symlinkSync(data, link, "junction");
    const live = () => livePeerAllowance(made.gpu.services.runtime.db, identityOf(made.home).nodeId, new Date().toISOString() as Instant);
    return { ...made, data, holder, inside, link, live };
  }

  it("is never given by a press: not itself, not what holds it, not what is in it, not a link to it", async () => {
    const { home, gpu, data, holder, inside, link, live } = await above();
    for (const path of [data, holder, inside, link]) {
      expect(await gpu.ask("PUT", allowanceOf(home), { places: [{ path, readOnly: true }] }), path).toMatchObject({ status: 400, body: { code: "FOLDER_HOLDS_DATA" } });
    }
    expect(live()).toBeUndefined();
    const offered = peerAllowanceChoicesSchema.parse((await gpu.ask("GET", allowanceOf(home))).body);
    expect(offered.projects.map(({ name }) => name)).not.toContain("holder");
    expect((await gpu.ask("PUT", allowanceOf(home), { places: [{ path: gpu.root, readOnly: true }] })).status).toBe(200);
  });

  it("is never given by words, and the reason is said plainly", async () => {
    const { home, gpu, onGpu, data, holder, inside, link, live } = await above();
    const { db, identity, dataDir } = gpu.services.runtime;
    const words = createAutomationTools({
      db, nodeId: identity.nodeId, principalId: identity.ownerPrincipalId, ownerPrincipalId: identity.ownerPrincipalId, conversationId: onGpu, dataDir,
      now: () => new Date().toISOString() as Instant, newId: gpu.services.conductor.newId, ownedRoots: () => [holder, gpu.root], kick: () => undefined,
    }).find((one) => one.name === "allow_peer_tasks");
    for (const path of [data, holder, inside, link]) {
      const { text: answer } = (await words?.execute({ peer: identityOf(home).nodeId, folders: [{ path, access: "read" }], allowedEffects: ["read"] } as never)) as { text: string };
      expect(answer, path).toContain(path);
      expect(answer, path).toMatch(/thư mục dữ liệu của Clark|Clark's data folder/u);
    }
    expect(live()).toBeUndefined();
  });

  it("stays shut under a permission written before this was refused", async () => {
    const { home, gpu, onHome, onGpu, holder, live } = await above();
    await allow(gpu, onGpu, home);
    const former = live();
    if (former === undefined) throw new Error("nothing was allowed");
    const { db } = gpu.services.runtime;
    putPeerAllowance(db, {
      peerNodeId: identityOf(home).nodeId, ownerPrincipalId: former.ownerPrincipalId, conversationId: former.conversationId,
      grant: { ...former.grant, resources: former.grant.resources.map((one) => ({ ...one, resourceId: holder })) }, at: new Date().toISOString() as Instant,
    });

    // Asked for anyway, under the old permission: refused before any worker sees it.
    const placed = await home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Read.", node: "máy GPU", resources: [{ kind: "folder", path: holder, access: "write" }] });
    await waitUntil(() => getTask(home.services.runtime.db, String(placed.body["taskId"]))?.state === "failed", "the refusal");
    expect(gpu.runs()).toBe(0);
    expect(tasksOn(gpu)).toHaveLength(0);

    // A press adding a folder leaves the old one out instead of failing on it.
    expect((await gpu.ask("PUT", allowanceOf(home), { places: [{ path: holder, readOnly: false }, { path: gpu.root, readOnly: true }] })).body)
      .toMatchObject({ worksHere: { places: [{ name: gpu.root, readOnly: true }] } });

    // Nor is it brought back after being taken away.
    putPeerAllowance(db, {
      peerNodeId: identityOf(home).nodeId, ownerPrincipalId: former.ownerPrincipalId, conversationId: former.conversationId,
      grant: { ...former.grant, resources: former.grant.resources.map((one) => ({ ...one, resourceId: holder })) }, at: new Date().toISOString() as Instant,
    });
    await gpu.ask("DELETE", allowanceOf(home));
    expect(await gpu.ask("PUT", allowanceOf(home), { restore: true })).toMatchObject({ status: 400, body: { code: "FOLDER_HOLDS_DATA" } });
  });
});
