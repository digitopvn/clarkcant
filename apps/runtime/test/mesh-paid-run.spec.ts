import { afterEach, describe, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";
import { applyTaskEvent, prepareEffect, setPreference } from "@clarkcant/core";
import { allRows, getTask, getTaskRoute, putTaskRoute, upsertEffect } from "@clarkcant/storage";

import { reportDelegatedOutcome, reportTaskEffects } from "../src/delegation.ts";
import { resumeHandOvers } from "../src/mesh-tasks.ts";
import { identityOf, pair } from "./live-nodes.ts";
import { type MeshNode, allow, answer, attach, conversation, meshNodes, networkBetween, questionOn, said, tasksOn, twoMachines, waitUntil } from "./mesh-nodes.ts";

/**
 * The person's own GPU machine is given paid work on private footage and goes away after it asked its provider.
 *
 * The provider is a recorded effect, not a real one: what is held here is that this machine says what it last heard,
 * starts nothing a second time, and lets the footage go nowhere the person did not send it, through a lost
 * acknowledgement, a machine that vanishes and a restart of the one that asked.
 */

const nodes = meshNodes();
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  await nodes.stopAll();
});

const now = (): Instant => new Date().toISOString() as Instant;

/** The machine's worker asks its paid provider for the render, once, and has not heard back. */
function submitPaidRender(gpu: MeshNode, taskId: string, clock: () => Instant = now): () => void {
  const { db, identity } = gpu.services.runtime;
  const deps = { db, identity, now: clock, newId: gpu.services.conductor.newId };
  const effect = prepareEffect(deps as never, {
    taskId, executorNodeId: identity.nodeId, category: "financial", capabilityRef: "video.render@1",
    intent: "Render the scene", operationDigest: "d".repeat(64), externalSupportsDedup: false,
  } as never);
  upsertEffect(db, { ...effect, state: "submitted", submittedAt: now(), submitAttempts: 1 });
  expect(reportTaskEffects(deps, taskId)).toBe(true);
  gpu.services.peerDelivery?.kick();
  return () => {
    upsertEffect(db, { ...effect, state: "confirmed", submittedAt: now(), settledAt: now(), submitAttempts: 1 });
    reportTaskEffects(deps, taskId);
    gpu.services.peerDelivery?.kick();
  };
}

const paidRequests = (node: MeshNode): number =>
  allRows<{ submit_attempts: number }>(node.services.runtime.db, "SELECT submit_attempts FROM effects WHERE category = 'financial'").reduce((sum, row) => sum + row.submit_attempts, 0);

describe("paid work on private footage whose machine goes away", { timeout: 60_000 }, () => {
  it("keeps the last it said through a lost acknowledgement and a restart, and neither pays twice nor sends the footage elsewhere", async () => {
    const watch = { askEveryMs: 0, silentAfterMs: 0 };
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { home: { watch }, other: { cost: "metered", hang: true } });
    // A machine that could do the same, which nobody asked for this work.
    const cloud = await nodes.start("Máy thuê", { cost: "metered" });
    await pair(home, cloud, { advertise: true });
    await allow(gpu, onGpu, home);
    await allow(cloud, await conversation(cloud, "Máy thuê"), home);

    const footage = await attach(home, onHome, "take-3.txt", "text/plain", new TextEncoder().encode("synthetic private footage"));
    const work = {
      conversationId: onHome, goal: "Render the scene.", node: "máy GPU",
      resources: [{ kind: "folder", path: gpu.root, access: "write" }],
      inputs: [{ artifactId: footage.id, digest: footage.digest, placeIn: "in" }],
    };
    let unanswered = 0;
    const road = await networkBetween(home, gpu, (request) =>
      request.path === "/peers/messages" && request.body.toString("utf8").includes('"kind":"delegate"') && unanswered++ === 0 ? "drop" : undefined);
    closing.push(road.close);
    const toCloud = await networkBetween(home, cloud, () => undefined);
    closing.push(toCloud.close);

    // It costs money and takes a file with it, so the person is asked, about that machine and no other.
    const placed = await home.ask("POST", "/mesh/tasks", work);
    expect(placed.status, JSON.stringify(placed.body)).toBe(202);
    const taskId = String(placed.body["taskId"]);
    expect(questionOn(home, taskId).asks).toContain("Máy GPU");
    expect(tasksOn(gpu)).toEqual([]);
    expect((await answer(home, taskId, "granted")).status).toBe(200);

    await waitUntil(() => {
      home.services.runtime.db.prepare("UPDATE outbox SET next_attempt_at = NULL WHERE acknowledged_at IS NULL").run();
      home.services.peerDelivery?.kick();
      return gpu.runs() === 1 && unanswered > 1;
    }, "the hand-over to be sent again after its first acknowledgement was lost");
    const confirm = submitPaidRender(gpu, taskId);
    const heard = async (): Promise<Record<string, unknown>> => (await home.ask("GET", `/mesh/tasks/${taskId}`)).body;
    const deadline = Date.now() + 20_000;
    while (((await heard())["lastKnown"] as { effects?: { submitted: number } } | undefined)?.effects?.submitted !== 1) {
      if (Date.now() > deadline) throw new Error("this machine never heard that the request went out");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    // The GPU machine is gone, and the one that asked restarts on what it had written down.
    await road.close();
    closing.length = 0;
    closing.push(toCloud.close);
    const back = await nodes.start("Laptop", { watch }, home);
    expect(await resumeHandOvers(back.services, now, () => undefined)).toBe(0);
    for (let pass = 0; pass < 3; pass += 1) await back.watch.pass();

    expect((await back.ask("GET", `/mesh/tasks/${taskId}`)).body).toMatchObject({
      answering: false, options: ["wait", "reconcile", "stop"], lastKnown: { state: "running", effects: { submitted: 1, confirmed: 0 } },
    });
    const words = said(back, onHome).at(-1) ?? "";
    expect(words).toContain("Máy GPU không còn trả lời");
    expect(words).toContain("1 yêu cầu đã gửi ra ngoài và chưa có xác nhận");
    expect(words).toContain("không chuyển nó sang dịch vụ hay máy khác");

    // Asked to go on elsewhere, it refuses: that would pay again and take the footage to another owner's machine.
    const elsewhere = await back.ask("POST", "/mesh/tasks", { ...work, node: "máy thuê" });
    expect(elsewhere).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
    // Nor is it told a way round: something already went out of that machine.
    expect(String(elsewhere.body["message"])).not.toContain("yêu cầu lại");
    expect(tasksOn(cloud)).toEqual([]);
    expect(toCloud.seen.map((request) => request.body.toString("utf8")).join("\n")).not.toMatch(/"delegate"|take-3|synthetic private footage/u);
    expect([gpu.runs(), cloud.runs(), back.runs()]).toEqual([1, 0, 0]);

    // It comes back: the same work, asked about by its first id, is settled there with the one request it made.
    back.services.runtime.db.prepare("UPDATE peers SET endpoint = ? WHERE peer_node_id = ?").run(gpu.base, identityOf(gpu).nodeId);
    confirm();
    const asked = await back.ask("POST", `/mesh/tasks/${taskId}/reconcile`);
    expect(asked).toMatchObject({ status: 200, body: { answered: true, placement: { lastKnown: { effects: { submitted: 0, confirmed: 1 } } } } });
    expect(paidRequests(gpu)).toBe(1);
    expect(tasksOn(gpu)).toHaveLength(1);
    expect(getTask(back.services.runtime.db, taskId)?.taskId).toBe(taskId);
  });

  it.each(["metered", "unknown", "none"] as const)("keeps work with model cost %s locked across a lost effect notice, unconfirmed Stop and home restart", async (cost) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { cost, hang: true } });
    await allow(gpu, onGpu, home);
    const work = { conversationId: onHome, goal: "Render the scene.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }] };
    const placed = await home.ask("POST", "/mesh/tasks", work);
    const taskId = String(placed.body["taskId"]);
    if (cost === "none") expect(placed.status).toBe(201);
    else expect((await answer(home, taskId, "granted")).status).toBe(200);
    await waitUntil(() => gpu.runs() === 1, "the render to start");
    // The request left, but its notice and any reply to Stop cannot reach home.
    gpu.services.runtime.db.prepare("UPDATE peers SET endpoint = 'http://127.0.0.1:9'").run();
    submitPaidRender(gpu, taskId);
    expect((await home.ask("POST", `/tasks/${taskId}/cancel`)).body).toMatchObject({ state: "cancel_requested", confirmed: false });
    expect(getTaskRoute(home.services.runtime.db, taskId)?.lastKnown?.effects?.submitted ?? 0).toBe(0);

    // Capacity on the executor is available again. A new run would have a fresh id and a second charge.
    gpu.services.runtime.db.prepare("UPDATE leases SET released_at = ? WHERE released_at IS NULL").run(now());
    const dispatch = gpu.services.taskDispatch;
    if (dispatch === undefined) throw new Error("no dispatcher");
    gpu.services.taskDispatch = { ...dispatch, hasFreeWorker: () => true };
    const refused = { status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } };
    const repeated = await home.ask("POST", "/mesh/tasks", work);
    expect(repeated).toMatchObject(refused);
    expect(String(repeated.body["message"])).not.toContain("yêu cầu lại");
    expect(await home.ask("POST", "/mesh/route", work)).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED" } });
    await waitUntil(() => getTask(gpu.services.runtime.db, taskId)?.state === "cancel_requested", "the Stop to reach the executor");
    const back = await nodes.start("Laptop", {}, home);
    expect(await resumeHandOvers(back.services, now, () => undefined)).toBe(0);
    expect((await gpu.ask("GET", `/mesh/tasks/${taskId}`)).body["state"]).toBe("cancel_requested");
    expect(await back.ask("POST", "/mesh/tasks", work)).toMatchObject(refused);
    expect(await back.ask("POST", "/mesh/tasks", { ...work, goal: "Render the same scene again." })).toMatchObject(refused);
    expect(tasksOn(back)).toHaveLength(1);
    expect(paidRequests(gpu)).toBe(1);
  });

  it.each(["uncertain", "reconciling", "unpaired"])("blocks a repeat after Stop with a lost paid notice on an unmetered route (%s)", async (phase) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    const { db, identity } = home.services.runtime;
    setPreference(home.services.conductor, { principalId: identity.ownerPrincipalId, key: "workspace.roots", scope: "global", value: [home.root, gpu.root], source: "user" });
    // Let revocation make the queue due before the lost reply writes its retry delay.
    let release!: () => void;
    const revoked = new Promise<void>((resolve) => { release = resolve; });
    const network = await networkBetween(home, gpu, async (request) => {
      if (!request.body.toString("utf8").includes('"kind":"delegate"')) return;
      if (phase === "unpaired") await revoked;
      return "drop";
    });
    closing.push(() => {
      release();
      return network.close();
    });
    const work = { conversationId: onHome, goal: "Render the scene.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }] };
    const placed = await home.ask("POST", "/mesh/tasks", work);
    expect(placed.status).toBe(201);
    const taskId = String(placed.body["taskId"]);
    await waitUntil(() => gpu.runs() === 1, "the render to start despite the missing acknowledgement");
    gpu.services.runtime.db.prepare("UPDATE peers SET endpoint = 'http://127.0.0.1:9'").run();
    submitPaidRender(gpu, taskId);
    if (phase === "unpaired") {
      expect((await home.ask("POST", `/peers/${identityOf(gpu).nodeId}/revoke`)).status).toBe(200);
      release();
      await waitUntil(() => getTask(db, taskId)?.state === "uncertain", "the lost pairing to leave the result uncertain");
    } else {
      expect(applyTaskEvent(home.services.conductor, taskId, "effect.unknown").ok).toBe(true);
      if (phase === "reconciling") expect(applyTaskEvent(home.services.conductor, taskId, "reconcile.start").ok).toBe(true);
    }
    expect(getTaskRoute(db, taskId)?.lastKnown?.effects).toBeUndefined();
    expect((await home.ask("POST", `/tasks/${taskId}/cancel`)).body).toMatchObject({ state: "cancel_requested", confirmed: false });
    const local = { ...work, node: "Laptop" };
    expect(await home.ask("POST", "/mesh/tasks", local)).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
    expect(await home.ask("POST", "/mesh/route", local)).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED" } });
    expect(tasksOn(home)).toHaveLength(1);
    expect([paidRequests(gpu), gpu.runs(), home.runs()]).toEqual([1, 1, 0]);
  });

  it("keeps a stopped worker's outstanding charge open for reconciliation by the original id", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { cost: "metered", hang: true } });
    await allow(gpu, onGpu, home);
    const work = { conversationId: onHome, goal: "Render the scene.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }] };
    const taskId = String((await home.ask("POST", "/mesh/tasks", work)).body["taskId"]);
    expect((await answer(home, taskId, "granted")).status).toBe(200);
    await waitUntil(() => gpu.runs() === 1, "the render to start");
    const confirm = submitPaidRender(gpu, taskId);
    await waitUntil(() => getTaskRoute(home.services.runtime.db, taskId)?.lastKnown?.effects?.submitted === 1, "news of the request");
    await home.ask("POST", `/tasks/${taskId}/cancel`);
    const { db, identity } = gpu.services.runtime;
    await waitUntil(() => getTask(db, taskId)?.state === "cancel_requested", "the Stop to reach the executor");
    expect(applyTaskEvent(gpu.services.conductor, taskId, "cancel.confirmed").ok).toBe(true);
    expect(reportDelegatedOutcome({ db, identity, now, newId: gpu.services.conductor.newId }, {
      taskId, outcome: "cancelled", message: "Worker stopped.", ran: true,
    })).toBe(true);
    gpu.services.peerDelivery?.kick();
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "cancelled", "the worker's confirmed stop");

    const reconcile = () => home.ask("POST", `/mesh/tasks/${taskId}/reconcile`);
    expect(await reconcile()).toMatchObject({ body: { answered: true, placement: { state: "cancelled", options: ["reconcile"], lastKnown: { effects: { submitted: 1 } } } } });
    expect(await home.ask("POST", "/mesh/tasks", work)).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
    confirm();
    expect(await reconcile()).toMatchObject({ body: { answered: true, placement: { state: "cancelled", options: [], lastKnown: { effects: { confirmed: 1 } } } } });
    expect((await reconcile()).body["answered"]).toBe(false);
    expect(paidRequests(gpu)).toBe(1);
  });

  it("permits another metered request after a confirmed stop before delivery", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { cost: "metered", hang: true } });
    await allow(gpu, onGpu, home);
    const work = { conversationId: onHome, goal: "Render the scene.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }] };
    const taskId = String((await home.ask("POST", "/mesh/tasks", work)).body["taskId"]);
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    expect((await answer(home, taskId, "granted")).status).toBe(200);
    expect((await home.ask("POST", `/tasks/${taskId}/cancel`)).body).toMatchObject({ state: "cancelled", confirmed: true });
    const fresh = await home.ask("POST", "/mesh/tasks", work);
    expect(fresh).toMatchObject({ status: 202, body: { outcome: "asked" } });
    expect(fresh.body["taskId"]).not.toBe(taskId);
    expect(tasksOn(gpu)).toEqual([]);
  });

  it.each([-10, 10])("keeps a submitted effect when a previous empty answer arrives late with %i minutes of clock skew", async (minutes) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    const work = { conversationId: onHome, goal: "Render the scene.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }] };
    const taskId = String((await home.ask("POST", "/mesh/tasks", work)).body["taskId"]);
    await waitUntil(() => gpu.runs() === 1, "the task to run there");
    const path = `/mesh/tasks/${taskId}/reconcile`;
    let held = false;
    const road = await networkBetween(home, gpu, async (request) => {
      if (held || request.path !== `/peers/tasks/${taskId}`) return;
      held = true;
      // The GET already saw no effects. Deliver a newer status before releasing that answer.
      submitPaidRender(gpu, taskId, () => new Date(Date.now() + minutes * 60_000).toISOString() as Instant);
      await waitUntil(() => getTaskRoute(home.services.runtime.db, taskId)?.lastKnown?.effects?.submitted === 1, "the newer effect notice", 5_000);
    });
    closing.push(road.close);
    const asked = await home.ask("POST", path);
    expect(held).toBe(true);
    expect(asked).toMatchObject({ status: 200, body: { answered: true, placement: { lastKnown: { effects: { submitted: 1 } } } } });
    expect((await home.ask("POST", `/tasks/${taskId}/cancel`)).status).toBe(200);
    expect(await home.ask("POST", "/mesh/tasks", work)).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
    expect(paidRequests(gpu)).toBe(1);
  });

  it("hears that a request went out from a machine whose clock runs behind", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    const work = { conversationId: onHome, goal: "Render the scene.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }] };
    const taskId = String((await home.ask("POST", "/mesh/tasks", work)).body["taskId"]);
    await waitUntil(() => gpu.runs() === 1, "the task to run there");
    // The person asked how it goes just before the request went out.
    expect((await home.ask("POST", `/mesh/tasks/${taskId}/reconcile`)).body).toMatchObject({ answered: true });
    submitPaidRender(gpu, taskId, () => new Date(Date.now() - 10 * 60_000).toISOString() as Instant);
    await waitUntil(() => getTaskRoute(home.services.runtime.db, taskId)?.lastKnown?.effects?.submitted === 1, "this machine to hear that the request went out", 5_000);

    // So stopping it is not offered as a way to pay for it again.
    expect((await home.ask("POST", `/tasks/${taskId}/cancel`)).status).toBe(200);
    const again = await home.ask("POST", "/mesh/tasks", work);
    expect(again).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
    expect(String(again.body["message"])).not.toContain("yêu cầu lại");
  });

  it("starts once when the same work was asked for twice and both questions were answered yes", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { cost: "metered", hang: true } });
    await allow(gpu, onGpu, home);
    const work = { conversationId: onHome, goal: "Render the scene.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }] };
    const [first, second] = [await home.ask("POST", "/mesh/tasks", work), await home.ask("POST", "/mesh/tasks", work)].map((placed) => String(placed.body["taskId"])) as [string, string];
    expect((await answer(home, first, "granted")).status).toBe(200);
    await waitUntil(() => gpu.runs() === 1, "the first to run there");
    // That machine stopped halfway and came back: it is free, and nobody knows what became of the first.
    gpu.services.runtime.db.prepare("UPDATE leases SET released_at = ? WHERE released_at IS NULL").run(now());
    const dispatch = gpu.services.taskDispatch;
    if (dispatch === undefined) throw new Error("no dispatcher");
    gpu.services.taskDispatch = { ...dispatch, hasFreeWorker: () => true };
    expect((await answer(home, second, "granted")).body).toMatchObject({ redispatched: false });

    expect(getTask(home.services.runtime.db, second)?.state).toBe("failed");
    const told = said(home, onHome).at(-1) ?? "";
    expect(told).toContain("đã được giao cho Máy GPU");
    expect(told).not.toContain("Chưa giao cho máy nào");
    expect(getTaskRoute(home.services.runtime.db, second)?.grantId).toBeUndefined();
    expect(tasksOn(gpu).map((task) => task.taskId)).toEqual([first]);
  });

  it("remembers work that may still be out however much was asked for since", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    const work = { conversationId: onHome, goal: "Render the scene.", node: "máy GPU", resources: [{ kind: "folder", path: gpu.root, access: "write" }] };
    const taskId = String((await home.ask("POST", "/mesh/tasks", work)).body["taskId"]);
    await waitUntil(() => gpu.runs() === 1, "the task to run there");
    const { db, identity } = home.services.runtime;
    const route = getTaskRoute(db, taskId);
    if (route?.role !== "home") throw new Error("no route");
    for (let later = 0; later < 250; later += 1) putTaskRoute(db, { taskId: `task_later_${String(later)}`, role: "home", nodeId: identity.nodeId, document: route.document, at: now() });

    expect(await home.ask("POST", "/mesh/tasks", work)).toMatchObject({ status: 409, body: { code: "EARLIER_RUN_UNSETTLED", taskId } });
  });
});
