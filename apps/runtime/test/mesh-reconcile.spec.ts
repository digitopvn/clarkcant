import { afterEach, describe, expect, it } from "vitest";

import type { Instant, PeerEnvelope } from "@clarkcant/contracts";
import { sendEnvelope } from "@clarkcant/node-link";
import { allRows, getTask, getTaskRoute, nextOutboundSequence, oneRow, pendingOutbox } from "@clarkcant/storage";

import { reportTaskEffects } from "../src/delegation.ts";
import { placeTask, resumeHandOvers } from "../src/mesh-tasks.ts";
import { type LiveNode, identityOf, pair } from "./live-nodes.ts";
import { type MeshNode, allow, answer, attach, conversation, meshNodes, networkBetween, said, showTask, tasksOn, twoMachines, waitUntil } from "./mesh-nodes.ts";

const nodes = meshNodes();
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  await nodes.stopAll();
});

const now = (): Instant => new Date().toISOString() as Instant;
const work = (gpu: MeshNode, conversationId: string, more: Record<string, unknown> = {}) => ({
  conversationId, goal: "Render the scene.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }], ...more,
});
const handOvers = (node: LiveNode): number =>
  allRows<{ document: string }>(node.services.runtime.db, "SELECT document FROM outbox").filter((row) => (JSON.parse(row.document) as { kind: string }).kind === "delegate").length;
/**
 * Let a node run out of tries at everything it still owes a peer. A pass stops at the first message nothing answered,
 * so the grant ahead of a hand-over is given up on before the hand-over is.
 */
async function giveUp(node: LiveNode, kick: () => void, until: () => boolean): Promise<void> {
  await waitUntil(() => {
    if (until()) return true;
    node.services.runtime.db.prepare("UPDATE outbox SET attempts = 11, next_attempt_at = NULL WHERE acknowledged_at IS NULL AND dead_lettered_at IS NULL").run();
    kick();
    return false;
  }, "this machine to stop trying");
}

async function started(home: MeshNode, body: unknown): Promise<string> {
  const placed = await home.ask("POST", "/mesh/tasks", body);
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return String(placed.body["taskId"]);
}

describe("a hand-over whose acknowledgement was lost", { timeout: 60_000 }, () => {
  it("is sent again under the same id and run once", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    let lost = 0;
    const network = await networkBetween(home, gpu, (request) => {
      if (request.path === "/peers/messages" && request.body.toString("utf8").includes('"delegate"') && lost++ < 2) return "drop";
      return undefined;
    });
    closing.push(network.close);
    const taskId = await started(home, work(gpu, onHome));
    await waitUntil(() => {
      home.services.runtime.db.prepare("UPDATE outbox SET next_attempt_at = NULL WHERE acknowledged_at IS NULL").run();
      home.services.peerDelivery?.kick();
      return getTask(home.services.runtime.db, taskId)?.state === "succeeded";
    }, "the work to be done");
    expect(lost).toBeGreaterThan(2);
    expect(tasksOn(gpu)).toMatchObject([{ taskId, state: "succeeded" }]);
    expect(gpu.runs()).toBe(1);
    expect(handOvers(home)).toBe(1);
  });

  it("changes nothing when it comes again as a new message while the work runs", async () => {
    const home = await nodes.start("Máy bàn");
    const gpu = await nodes.start("Máy GPU", { hang: true });
    await pair(home, gpu, { advertise: true });
    await allow(gpu, await conversation(gpu, "Máy bàn"), home);
    const onHome = await conversation(home, "Việc xa");
    const taskId = await started(home, work(gpu, onHome));
    await waitUntil(() => gpu.runs() === 1, "the work to start there");
    const { db } = home.services.runtime;
    const delivered = (): boolean => [home, gpu].every((node) => pendingOutbox(node.services.runtime.db).length === 0);
    await waitUntil(delivered, "its start to be told");
    const before = said(home, onHome);

    const sent = allRows<{ document: string }>(db, "SELECT document FROM outbox").map((row) => JSON.parse(row.document) as PeerEnvelope).find((one) => one.kind === "delegate");
    if (sent === undefined) throw new Error("nothing was handed over");
    sendEnvelope({ db, now }, { ...sent, messageId: "msg_again" as PeerEnvelope["messageId"], sourceSequence: nextOutboundSequence(db, identityOf(gpu).nodeId), sentAt: now() });
    home.services.peerDelivery?.kick();
    await waitUntil(delivered, "the second to be answered");

    // Answered as the task it already is: no second run, and no word that it did not run while it does.
    expect(gpu.runs()).toBe(1);
    expect(tasksOn(gpu)).toMatchObject([{ taskId, state: "running" }]);
    expect(getTask(db, taskId)?.state).toBe("running");
    expect(said(home, onHome)).toEqual(before);
  });

  it("is settled by asking for the original id after this machine had given up on an answer", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const cut = await networkBetween(home, gpu, (request) => (request.body.toString("utf8").includes('"kind":"delegate"') ? "drop" : undefined));
    closing.push(cut.close);
    // And what the other machine has to say does not arrive either.
    gpu.services.runtime.db.prepare("UPDATE peers SET endpoint = 'http://127.0.0.1:9'").run();
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    const taskId = await started(home, work(gpu, onHome));
    await giveUp(home, () => delivery.kick(), () => getTask(home.services.runtime.db, taskId)?.state !== "running");
    expect(getTask(home.services.runtime.db, taskId)?.state).toBe("uncertain");
    await waitUntil(() => tasksOn(gpu)[0]?.state === "succeeded", "the work to be done there");

    const learned = await home.ask("POST", `/mesh/tasks/${taskId}/reconcile`);
    expect(learned).toMatchObject({ status: 200, body: { answered: true, settled: "succeeded", placement: { state: "succeeded" } } });
    expect(gpu.runs()).toBe(1);
    expect(handOvers(home)).toBe(1);
    // Asking again finds nothing more to do.
    expect((await home.ask("POST", `/mesh/tasks/${taskId}/reconcile`)).body).toMatchObject({ answered: false });
  });

  it.each([
    ["the other machine ended the pairing", (home: MeshNode, gpu: MeshNode) => gpu.ask("POST", `/peers/${identityOf(home).nodeId}/revoke`)],
    ["the person ended the pairing here", (home: MeshNode, gpu: MeshNode) => home.ask("POST", `/peers/${identityOf(gpu).nodeId}/revoke`)],
  ])("stays unknown, and is not run again, when after it %s", async (_when, end) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    let taken = 0;
    const network = await networkBetween(home, gpu, (request, answered) => {
      if (answered.status !== 200 || !request.body.toString("utf8").includes('"kind":"delegate"')) return undefined;
      taken += 1;
      return "drop";
    });
    closing.push(network.close);
    const taskId = await started(home, work(gpu, onHome));
    await waitUntil(() => taken > 0 && gpu.runs() === 1, "the work to start there without this machine hearing so");
    // What it says about the task from now on does not arrive either.
    gpu.services.runtime.db.prepare("UPDATE peers SET endpoint = 'http://127.0.0.1:9'").run();
    expect((await end(home, gpu)).status).toBe(200);
    await giveUp(home, () => home.services.peerDelivery?.kick(), () => getTask(home.services.runtime.db, taskId)?.state !== "running");

    expect(getTask(home.services.runtime.db, taskId)?.state).toBe("uncertain");
    const again = await home.ask("POST", "/mesh/tasks", work(gpu, onHome, { node: "Laptop" }));
    expect(again).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
    expect(gpu.runs()).toBe(1);
    expect(home.runs()).toBe(0);

    // Home has the same evidence as when a paid request went out and the notice was lost.
    expect(getTaskRoute(home.services.runtime.db, taskId)?.lastKnown?.effects).toBeUndefined();
    expect((await home.ask("POST", `/tasks/${taskId}/cancel`)).status).toBe(200);
    expect(await home.ask("POST", "/mesh/tasks", work(gpu, onHome, { node: "Laptop" }))).toMatchObject({
      status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId },
    });
    expect(String(again.body["message"])).toContain("kiểm tra việc gốc");
    expect(String(again.body["message"])).not.toContain("hãy bảo tôi dừng việc đó trước");
    expect(tasksOn(home)).toHaveLength(1);
  });

  it("is known never to have run when the other machine has not heard of it", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    const taskId = await started(home, work(gpu, onHome));
    const { endpoint } = oneRow<{ endpoint: string }>(home.services.runtime.db, "SELECT endpoint FROM peers")!;
    home.services.runtime.db.prepare("UPDATE peers SET endpoint = 'http://127.0.0.1:9'").run();
    await giveUp(home, () => delivery.kick(), () => ["uncertain", "failed"].includes(getTask(home.services.runtime.db, taskId)?.state ?? ""));
    if (getTask(home.services.runtime.db, taskId)?.state === "uncertain") {
      home.services.runtime.db.prepare("UPDATE peers SET endpoint = ?").run(endpoint);
      expect((await home.ask("POST", `/mesh/tasks/${taskId}/reconcile`)).body).toMatchObject({ answered: true, settled: "failed", text: expect.stringContaining("Máy GPU") });
    }
    expect(getTask(home.services.runtime.db, taskId)?.state).toBe("failed");
    expect(tasksOn(gpu)).toEqual([]);
  });

  it("is known never to have run when the other machine ended the pairing before it was sent", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    const taskId = await started(home, work(gpu, onHome));
    gpu.services.runtime.db.prepare("UPDATE peers SET endpoint = 'http://127.0.0.1:9'").run();
    expect((await gpu.ask("POST", `/peers/${identityOf(home).nodeId}/revoke`)).status).toBe(200);
    // The person asks what came of it before this machine has tried to send it.
    expect((await home.ask("POST", `/mesh/tasks/${taskId}/reconcile`)).body).toMatchObject({ answered: false });
    expect(getTask(home.services.runtime.db, taskId)?.state).toBe("running");
    await giveUp(home, () => delivery.kick(), () => getTask(home.services.runtime.db, taskId)?.state !== "running");
    expect(getTask(home.services.runtime.db, taskId)?.state).toBe("failed");
    expect(tasksOn(gpu)).toEqual([]);
  });
});

describe("a machine that goes silent while it holds work", { timeout: 60_000 }, () => {
  const quiet = { askEveryMs: 0, silentAfterMs: 0 };

  it.each(["status", "settlement"])("ignores a failed check overtaken by a fresh %s", async (change) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { home: { watch: quiet }, other: { hang: change === "status" } });
    await allow(gpu, onGpu, home);
    const delivery = gpu.services.peerDelivery!;
    gpu.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    const taskId = await started(home, work(gpu, onHome));
    await waitUntil(() => tasksOn(gpu)[0]?.state === (change === "status" ? "running" : "succeeded"), "the executor to reach its state");
    const route = () => getTaskRoute(home.services.runtime.db, taskId);
    const observed = route()?.lastKnown?.observation;
    let dropped = false;
    const network = await networkBetween(home, gpu, async (request) => {
      if (request.path !== `/peers/tasks/${taskId}`) return;
      if (change === "status") {
        const { db, identity } = gpu.services.runtime;
        reportTaskEffects({ db, identity, now, newId: gpu.services.conductor.newId }, taskId);
      }
      delivery.kick();
      await waitUntil(() => change === "status" ? route()?.lastKnown?.observation !== observed :
        getTask(home.services.runtime.db, taskId)?.state === "succeeded", "a newer report before losing the GET", 5_000);
      dropped = true;
      return "drop";
    });
    closing.push(network.close);
    await home.watch.pass();
    expect(dropped).toBe(true);
    expect(route()?.silentSince).toBeUndefined();
    expect(said(home, onHome).join("\n")).not.toContain("không còn trả lời");
  });

  it("is told once with the last it said and how old that is, and nothing is sent again or to another machine", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { home: { watch: quiet }, other: { hang: true } });
    const spare = await nodes.start("Máy dự phòng");
    await pair(home, spare, { advertise: true });
    await allow(gpu, onGpu, home);
    await allow(spare, await conversation(spare, "Máy dự phòng"), home);
    const taskId = await started(home, work(gpu, onHome));
    await waitUntil(() => tasksOn(gpu)[0]?.state === "running", "the work to run there");
    await home.watch.pass();
    expect((await home.ask("GET", `/mesh/tasks/${taskId}`)).body).toMatchObject({ answering: true, options: [], lastKnown: { state: "running" } });
    const before = said(home, onHome).length;

    const { endpoint } = oneRow<{ endpoint: string }>(home.services.runtime.db, "SELECT endpoint FROM peers WHERE peer_node_id = ?", identityOf(gpu).nodeId)!;
    const move = (to: string) => home.services.runtime.db.prepare("UPDATE peers SET endpoint = ? WHERE peer_node_id = ?").run(to, identityOf(gpu).nodeId);
    move("http://127.0.0.1:9");
    for (let pass = 0; pass < 3; pass += 1) await home.watch.pass();
    const told = said(home, onHome).slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("Máy GPU không còn trả lời");
    expect(told[0]).toContain("đang chạy");
    expect(told[0]).toMatch(/vừa xong|phút trước/u);
    expect((await home.ask("GET", `/mesh/tasks/${taskId}`)).body).toMatchObject({
      answering: false,
      options: ["wait", "reconcile", "stop"],
      lastKnown: { state: "running", ageMs: expect.any(Number) },
    });

    // The same work, or other words for work on the same folder, does not start a second run anywhere.
    const again = await home.ask("POST", "/mesh/tasks", work(gpu, onHome));
    expect(again).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
    const reworded = await home.ask("POST", "/mesh/tasks", work(gpu, onHome, { goal: "Render that scene again please.", node: "máy dự phòng" }));
    expect(reworded).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
    expect(handOvers(home)).toBe(1);
    expect(tasksOn(spare)).toEqual([]);
    expect(tasksOn(home)).toHaveLength(1);

    const silent = said(home, onHome).length;
    move(endpoint);
    await home.watch.pass();
    await home.watch.pass();
    expect(said(home, onHome)).toHaveLength(silent + 1);
    expect(said(home, onHome).at(-1)).toContain("Máy GPU đã trả lời lại");
    expect(gpu.runs()).toBe(1);
  });

  it("answers a peer about its own work only", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    const third = await nodes.start("Máy thứ ba");
    await pair(third, gpu, { advertise: true });
    await allow(gpu, onGpu, home);
    const taskId = await started(home, work(gpu, onHome));
    await waitUntil(() => tasksOn(gpu)[0]?.state === "running", "the work to run there");
    const { askPeerTask } = await import("../src/mesh-peer-client.ts");
    const ask = (from: LiveNode) => askPeerTask({ db: from.services.runtime.db, identity: from.services.runtime.identity }, identityOf(gpu).nodeId, taskId);
    expect(await ask(home)).toMatchObject({ ok: true, answer: { known: true, state: "running" } });
    expect(await ask(third)).toMatchObject({ ok: true, answer: { known: false } });
  });
});

describe("stopping work for a machine that was off", { timeout: 60_000 }, () => {
  const stop = (home: MeshNode, taskId: string) => home.ask("POST", `/tasks/${taskId}/cancel`);
  const stateOf = (node: LiveNode, taskId: string) => getTask(node.services.runtime.db, taskId)?.state;
  /** Everything a node owes is due, and is sent. */
  const sendAll = (node: LiveNode) => {
    node.services.runtime.db.prepare("UPDATE outbox SET next_attempt_at = NULL WHERE acknowledged_at IS NULL").run();
    node.services.peerDelivery?.kick();
  };

  it("takes back what never left, so it never starts there, and what follows still arrives", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const { db } = home.services.runtime;
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    const taskId = await started(home, work(gpu, onHome));
    // It tried, and nothing answered at that address: a connection never made carried nothing.
    const { endpoint } = oneRow<{ endpoint: string }>(db, "SELECT endpoint FROM peers")!;
    db.prepare("UPDATE peers SET endpoint = 'http://127.0.0.1:9'").run();
    const tries = () => oneRow<{ least: number }>(db, "SELECT min(attempts) AS least FROM outbox WHERE acknowledged_at IS NULL")?.least ?? 0;
    delivery.kick();
    await waitUntil(() => tries() > 0, "a try that reached nobody");

    expect((await stop(home, taskId)).body).toMatchObject({ state: "cancelled", confirmed: true });
    expect(handOvers(home)).toBe(0);
    expect(JSON.stringify(allRows(db, "SELECT document FROM outbox"))).not.toContain("Render the scene");

    // That machine is back. The next work gets there past the place the first one had, and is the only one to run.
    db.prepare("UPDATE peers SET endpoint = ?").run(endpoint);
    home.services.peerDelivery = delivery;
    const next = await started(home, work(gpu, onHome, { goal: "Render the credits." }));
    await waitUntil(() => {
      sendAll(home);
      return stateOf(home, next) === "succeeded";
    }, "the next work to be done");
    expect(tasksOn(gpu).map((task) => task.taskId)).toEqual([next]);
    expect(gpu.runs()).toBe(1);
    expect(stateOf(home, taskId)).toBe("cancelled");
  });

  it.each(["in order", "as they come"])("takes back what is next in line while the message before it is on its way, to a machine that takes messages %s", async (how) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    if (how === "as they come") home.services.runtime.db.prepare("UPDATE peers SET features = NULL").run();
    let taskId = "";
    const answers: unknown[] = [];
    const network = await networkBetween(home, gpu, async (request) => {
      if (answers.length > 0 || !request.body.toString("utf8").includes('"pair.confirm"')) return;
      await waitUntil(() => tasksOn(home).some((task) => task.activeRunId !== undefined), "the hand-over to be queued");
      taskId = String(tasksOn(home)[0]?.taskId);
      answers.push((await stop(home, taskId)).body);
    });
    closing.push(network.close);
    await started(home, work(gpu, onHome));
    await waitUntil(() => {
      sendAll(home);
      return answers.length > 0 && allRows(home.services.runtime.db, "SELECT 1 FROM outbox WHERE acknowledged_at IS NULL").length === 0;
    }, "everything to be delivered");
    expect(answers).toMatchObject([{ state: "cancelled", confirmed: true }]);
    expect(network.seen.filter((request) => request.body.toString("utf8").includes('"kind":"delegate"'))).toEqual([]);
    expect(tasksOn(gpu)).toEqual([]);
  });

  it("asks that machine to stop when the work may have left, and does not call it stopped", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    let lost = 0;
    const network = await networkBetween(home, gpu, (request) => {
      if (!request.body.toString("utf8").includes('"kind":"delegate"')) return undefined;
      lost += 1;
      return "drop";
    });
    closing.push(network.close);
    const taskId = await started(home, work(gpu, onHome));
    await waitUntil(() => lost > 0 && gpu.runs() === 1, "the work to start there without this machine hearing so");
    expect((await stop(home, taskId)).body).toMatchObject({ state: "cancel_requested", confirmed: false });
    expect(handOvers(home)).toBe(1);
  });
});

describe("a home that stopped before the work left", { timeout: 60_000 }, () => {
  it("goes on with what the person had just agreed to, once", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { cost: "metered" } });
    await allow(gpu, onGpu, home);
    const placed = await home.ask("POST", "/mesh/tasks", work(gpu, onHome));
    expect(placed.status).toBe(202);
    const taskId = String(placed.body["taskId"]);
    // Nobody has answered: nothing goes on by itself.
    const told: string[] = [];
    const resume = () => resumeHandOvers(home.services, now, (_conversation, text) => told.push(text));
    expect(await resume()).toBe(0);
    expect(tasksOn(gpu)).toEqual([]);

    // The answer was written down, and this machine stopped before acting on it.
    home.services.runtime.db.prepare("UPDATE approvals SET decision = 'granted' WHERE task_id = ?").run(taskId);
    expect(await resume()).toBe(1);
    expect(told).toHaveLength(1);
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "succeeded", "the work to be done");
    expect(await resume()).toBe(0);
    expect(handOvers(home)).toBe(1);
    expect(gpu.runs()).toBe(1);
  });

  it("does not send a file the person asked to keep here after the question was put", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const file = await attach(home, onHome, "notes.md", "text/markdown", Buffer.from("notes\n"));
    const outcome = await placeTask(home.services, now, {
      request: { ...work(gpu, onHome), inputs: [{ artifactId: file.id, digest: file.digest }] } as never,
      filesApproved: false,
    });
    if (outcome.kind !== "asked") throw new Error(outcome.kind);
    const { says } = await import("./mesh-nodes.ts");
    says(home, onHome, "Khoan, đừng gửi tệp nào ra khỏi máy này");
    await answer(home, outcome.taskId, "granted");
    expect(getTask(home.services.runtime.db, outcome.taskId)?.state).toBe("failed");
    expect(handOvers(home)).toBe(0);
    expect(tasksOn(gpu)).toEqual([]);
  });
});

describe("the workspace item work was started from", { timeout: 60_000 }, () => {
  it("can be followed by the machine that runs the work, and nothing of the workspace goes there", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    const third = await nodes.start("Máy thứ ba");
    await pair(home, third, { advertise: true });
    await allow(gpu, onGpu, home);
    // An item that shows a task of this machine's own; the work it starts runs on the other one.
    const own = String((await home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Note.", resources: [{ kind: "folder", path: home.root, access: "write" }] })).body["taskId"]);
    await waitUntil(() => getTask(home.services.runtime.db, own)?.state === "succeeded", "the first task to be done");
    const itemId = await showTask(home, own);
    const taskId = await started(home, work(gpu, onHome, { sceneItemId: itemId }));
    await waitUntil(() => tasksOn(gpu)[0]?.state === "running", "the work to run there");
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "running", "this machine to hear of it");

    const status = await gpu.ask("GET", `/mesh/tasks/${taskId}/scene-item`);
    expect(status).toMatchObject({ status: 200, body: { known: true, status: "running", onScene: true } });
    expect(Object.keys(status.body).sort()).toEqual(["answeredAt", "known", "onScene", "status", "updatedAt", "v"]);
    expect((await gpu.ask("GET", `/mesh/tasks/${taskId}`)).body).toMatchObject({ sceneItemId: itemId, returnTo: { conversationId: onHome } });
    // No scene, item or layout of the home's is on the other machine.
    for (const table of ["workspace_scenes", "scene_items"].filter((name) => oneRow(gpu.services.runtime.db, "SELECT 1 AS one FROM sqlite_master WHERE name = ?", name) !== undefined)) {
      expect(JSON.stringify(allRows(gpu.services.runtime.db, `SELECT * FROM ${table}`))).not.toContain(itemId);
    }
    // A paired machine that runs nothing for the item learns nothing of it, not even that it exists.
    const { askPeerSceneItem } = await import("../src/mesh-peer-client.ts");
    expect(await askPeerSceneItem({ db: third.services.runtime.db, identity: third.services.runtime.identity }, identityOf(home).nodeId, itemId)).toMatchObject({ ok: true, answer: { known: false } });
    expect(getTaskRoute(home.services.runtime.db, taskId)).toMatchObject({ document: { sceneItemId: itemId } });
  });
});
