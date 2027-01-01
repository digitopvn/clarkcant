import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { type Instant, decodePairingCode, encodePairingCode } from "@clarkcant/contracts";
import { createTask } from "@clarkcant/core";
import { allRows, getPeer, getPeerAllowance, getTask, putPeerAllowance, revokePeer } from "@clarkcant/storage";

import { tellPairingEnded } from "../src/pairing-farewell.ts";
import { signClaim, signWithdrawal } from "../src/peers.ts";
import { type LiveNode, call, identityOf, offerTo, pair, tokenFor } from "./live-nodes.ts";
import { type MeshNode, allow, conversation, meshNodes, said, setCost, showTask, tasksOn, twoMachines, waitUntil } from "./mesh-nodes.ts";

const nodes = meshNodes();
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await nodes.stopAll();
});

/** Work on the other machine's folder, which only it can do. */
const there = (gpu: MeshNode, conversationId: string, more: Record<string, unknown> = {}) => ({
  conversationId,
  goal: "Summarise the training logs.",
  resources: [{ kind: "folder", path: gpu.root, access: "write" }],
  ...more,
});

async function refusal(home: MeshNode, body: unknown): Promise<{ code: unknown; message: string; rejected: { nodeId: string; code: string; why: string }[] }> {
  const answered = await home.ask("POST", "/mesh/tasks", body);
  expect(answered.status).toBe(409);
  const decision = answered.body["decision"] as { rejected: { nodeId: string; code: string; why: string }[] } | undefined;
  return { code: answered.body["code"], message: String(answered.body["message"]), rejected: decision?.rejected ?? [] };
}

/** Nothing left the home, and nothing ran on the other machine. */
function nothingLeft(home: LiveNode, gpu: LiveNode): void {
  expect(allRows(home.services.runtime.db, "SELECT message_id FROM outbox WHERE document LIKE '%\"kind\":\"delegate\"%'")).toEqual([]);
  expect(tasksOn(gpu)).toEqual([]);
}

/** The other machine as some other build of ClarkCant would answer. */
async function answersInstead(home: MeshNode, gpu: LiveNode, answer: { status: number; body: unknown }): Promise<void> {
  const server = createServer((_request, response) => {
    response.writeHead(answer.status, { "content-type": "application/json" });
    response.end(JSON.stringify(answer.body));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  home.services.runtime.db.prepare("UPDATE peers SET endpoint = ? WHERE peer_node_id = ?").run(`http://127.0.0.1:${String(port)}`, identityOf(gpu).nodeId);
}

describe("work another machine may not take", { timeout: 60_000 }, () => {
  it("says each reason in its own words, and nothing leaves", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    const reasons: string[] = [];
    const refused = async (code: string, body: Record<string, unknown>): Promise<string> => {
      const answer = await refusal(home, body);
      expect(answer).toMatchObject({ code });
      reasons.push(answer.message);
      // The same words the person reads in the conversation.
      expect(said(home, onHome).at(-1)).toBe(answer.message);
      nothingLeft(home, gpu);
      return answer.message;
    };

    expect(await refused("NODE_UNKNOWN", there(gpu, onHome, { node: "máy in phòng khách" }))).toContain("Máy GPU");
    await refused("NOT_ALLOWED", there(gpu, onHome, { node: "máy GPU" }));

    await allow(gpu, onGpu, home, { folders: [{ path: gpu.root, access: "read" }] });
    // What is allowed there is reading, and the task would write.
    await refused("CAPABILITY_MISSING", there(gpu, onHome, { node: "máy GPU" }));

    await allow(gpu, onGpu, home);
    await refused("DATA_ELSEWHERE", { ...there(gpu, onHome, { node: "máy GPU" }), resources: [{ kind: "folder", path: `${gpu.root}-other`, access: "write" }] });
    await refused("DATA_CLASS", there(gpu, onHome, { node: "máy GPU", goal: "Email the summary to lan.nguyen@example.com and call 0912 345 678." }));

    const held = gpu.services.taskDispatch;
    gpu.services.taskDispatch = { ...held!, hasFreeWorker: () => false };
    await refused("AT_CAPACITY", there(gpu, onHome, { node: "máy GPU" }));
    gpu.services.taskDispatch = held!;

    const allowance = getPeerAllowance(gpu.services.runtime.db, identityOf(home).nodeId)!;
    const past = new Date(Date.now() - 60_000).toISOString() as Instant;
    putPeerAllowance(gpu.services.runtime.db, {
      peerNodeId: identityOf(home).nodeId,
      ownerPrincipalId: identityOf(gpu).ownerPrincipalId,
      conversationId: onGpu,
      grant: { ...allowance.grant, expiresAt: past },
      at: past,
    });
    await refused("GRANT_EXPIRED", there(gpu, onHome, { node: "máy GPU" }));

    await allow(gpu, onGpu, home);
    await allow(gpu, onGpu, home, { stop: true });
    await refused("GRANT_REVOKED", there(gpu, onHome, { node: "máy GPU" }));

    await answersInstead(home, gpu, { status: 404, body: { code: "NOT_FOUND" } });
    await refused("PROTOCOL_INCOMPATIBLE", there(gpu, onHome, { node: "máy GPU" }));

    home.services.runtime.db.prepare("UPDATE peers SET endpoint = 'http://127.0.0.1:9' WHERE peer_node_id = ?").run(identityOf(gpu).nodeId);
    await refused("UNREACHABLE", there(gpu, onHome, { node: "máy GPU" }));

    expect(new Set(reasons).size).toBe(reasons.length);
  });

  it("does not hand a routed task to a build that shares no protocol version with this one", async () => {
    const { home, gpu, onHome } = await twoMachines(nodes);
    await answersInstead(home, gpu, {
      status: 200,
      body: {
        v: 1, protocol: { min: 7, max: 9 }, authority: "allowed", capability: "ready", resources: [true], dataClassAllowed: true,
        atCapacity: false, cost: "none", revision: "0".repeat(32), answeredAt: new Date().toISOString(),
      },
    });
    expect(await refusal(home, there(gpu, onHome, { node: "máy GPU" }))).toMatchObject({ code: "PROTOCOL_INCOMPATIBLE" });
    nothingLeft(home, gpu);
  });

  it("asks which machine is meant when two answer to the name", async () => {
    const { home, gpu, onHome } = await twoMachines(nodes);
    const second = await nodes.start("GPU phòng lab");
    await pair(home, second, { advertise: true });
    const answer = await refusal(home, there(gpu, onHome, { node: "máy gpu kia" }));
    expect(answer.code).toBe("NODE_AMBIGUOUS");
    expect(answer.message).toContain("Máy GPU");
    expect(answer.message).toContain("GPU phòng lab");
    nothingLeft(home, gpu);
  });

  it("refuses there, and runs nothing, a task whose machine changed what it allows while the task was on its way", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    const placed = await home.ask("POST", "/mesh/tasks", there(gpu, onHome));
    expect(placed.status).toBe(201);
    // Allowed again on the same folder, and now no more than reading: what the home was told no longer holds.
    await allow(gpu, onGpu, home, { folders: [{ path: gpu.root, access: "write" }], effects: ["read"] });
    delivery.kick();

    const taskId = String(placed.body["taskId"]);
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "failed", "the refusal to come back");
    expect(tasksOn(gpu)).toEqual([]);
    expect(said(home, onHome).at(-1)).toContain("Những gì Máy GPU nói về khả năng của nó đã thay đổi");
  });

  it("refuses there a task that would now cost more than was accepted, and says so", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    const placed = await home.ask("POST", "/mesh/tasks", there(gpu, onHome));
    expect(placed.body).toMatchObject({ outcome: "started", decision: { cost: "none" } });
    setCost(gpu.services, "metered");
    delivery.kick();

    await waitUntil(() => getTask(home.services.runtime.db, String(placed.body["taskId"]))?.state === "failed", "the refusal to come back");
    expect(tasksOn(gpu)).toEqual([]);
    expect(said(home, onHome).at(-1)).toContain("giờ tốn hơn mức bạn đã đồng ý");
  });
});

describe("what a machine that was handed work may do with it", { timeout: 60_000 }, () => {
  it("cannot be used by a peer as a way to a third machine", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    const third = await nodes.start("Máy thứ ba");
    await pair(gpu, third, { advertise: true });
    const onThird = await conversation(third, "Máy thứ ba");
    await allow(gpu, onGpu, home);
    await allow(third, onThird, gpu);

    // The peer's own token opens none of the routes that place work.
    const asPeer = tokenFor(home, gpu);
    for (const path of ["/mesh/tasks", "/mesh/route"]) {
      expect((await call(gpu, path, { token: asPeer, body: { conversationId: onGpu, goal: "x", resources: [{ kind: "folder", path: third.root, access: "read" }], node: identityOf(third).nodeId } })).status).toBe(401);
    }
    // Naming the third machine's folder in what it hands over is naming something this machine does not have.
    const asked = await refusal(home, { conversationId: onHome, goal: "Read it.", resources: [{ kind: "folder", path: third.root, access: "read" }] });
    expect(asked.code).toBe("DATA_ELSEWHERE");
    expect(asked.rejected).toContainEqual(expect.objectContaining({ nodeId: identityOf(gpu).nodeId, code: "DATA_ELSEWHERE" }));
    expect(tasksOn(third)).toEqual([]);

    // The home knows the machine it is paired with and not the one behind it.
    expect((await refusal(home, { conversationId: onHome, goal: "Read it.", node: "Máy thứ ba", resources: [{ kind: "folder", path: third.root, access: "read" }] })).code).toBe("NODE_UNKNOWN");
  });

  it("holds no secret, no permission of the other's owner and none of the other's records", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    const third = await nodes.start("Máy thứ ba");
    await pair(home, third, { advertise: true });
    const onThird = await conversation(third, "Máy thứ ba");
    await allow(gpu, onGpu, home, { maxArtifactBytes: 1_000_000 });
    await allow(third, onThird, home);
    const placed = await home.ask("POST", "/mesh/tasks", there(gpu, onHome));
    const elsewhere = await home.ask("POST", "/mesh/tasks", { conversationId: onHome, goal: "Write the notes there.", resources: [{ kind: "folder", path: third.root, access: "write" }] });
    for (const answer of [placed, elsewhere]) {
      await waitUntil(() => getTask(home.services.runtime.db, String(answer.body["taskId"]))?.state === "succeeded", "both tasks to be done");
    }

    const all = (node: LiveNode): string => {
      const { db } = node.services.runtime;
      return allRows<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%_fts%' AND name NOT LIKE 'sqlite_%'")
        .map(({ name }) => `${name} ${JSON.stringify(allRows(db, `SELECT * FROM "${name}"`), (_key, value: unknown) => (value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : value))}`)
        .join("\n");
    };
    const [homeHeld, gpuHeld] = [all(home), all(gpu)];
    for (const node of [home, gpu, third]) {
      expect(homeHeld).not.toContain(identityOf(node).localToken);
      expect(gpuHeld).not.toContain(identityOf(node).localToken);
    }
    for (const token of [tokenFor(home, gpu), tokenFor(gpu, home), tokenFor(home, third), tokenFor(third, home)]) {
      expect(homeHeld).not.toContain(token);
      expect(gpuHeld).not.toContain(token);
    }
    // What the GPU machine's owner allowed is theirs: the home was told whether, never what.
    const allowance = getPeerAllowance(gpu.services.runtime.db, identityOf(home).nodeId)!;
    expect(gpuHeld).toContain(allowance.grant.grantId);
    expect(homeHeld).not.toContain(allowance.grant.grantId);
    // And nothing the home gave the third machine, or that there is one, is known to the GPU machine.
    expect(gpuHeld).not.toContain(identityOf(third).nodeId);
    expect(allRows<{ grant_id: string }>(gpu.services.runtime.db, "SELECT grant_id FROM grants")).toHaveLength(1);
  });

  it("does not hand on, from an item of its workspace, work another machine gave it", async () => {
    const { home, gpu, onGpu } = await twoMachines(nodes);
    const third = await nodes.start("Máy thứ ba");
    await pair(gpu, third, { advertise: true });
    const { identity } = gpu.services.runtime;
    createTask(gpu.services.conductor, {
      taskId: "task_from_home",
      conversationId: onGpu as never,
      goal: "Work the home asked for.",
      principal: { principalId: identity.ownerPrincipalId as never, kind: "user", nodeId: identity.nodeId as never },
      origin: { kind: "delegated", principalId: identity.ownerPrincipalId, peerNodeId: identityOf(home).nodeId as never, delegationId: "grant_from_home", allowedCategories: ["read"] },
    });
    const itemId = await showTask(gpu, "task_from_home");
    const asked = await refusal(gpu, {
      conversationId: onGpu,
      goal: "Go on with this there.",
      node: "Máy thứ ba",
      sceneItemId: itemId,
      resources: [{ kind: "folder", path: third.root, access: "read" }],
    });
    expect(asked.code).toBe("ONWARD_ROUTING");
    expect(tasksOn(third)).toEqual([]);
  });
});

describe("a machine whose pairing was ended", { timeout: 60_000 }, () => {
  /** Whether this machine still holds a pairing with that one. */
  const pairedWith = (node: LiveNode, other: LiveNode): boolean => getPeer(node.services.runtime.db, identityOf(other).nodeId)?.revokedAt === null;
  const endOn = async (node: MeshNode, other: LiveNode): Promise<void> => {
    expect((await node.ask("POST", `/peers/${identityOf(other).nodeId}/revoke`)).status).toBe(200);
  };
  const endedNotices = (node: LiveNode, other: LiveNode): { title: string; body: string }[] =>
    allRows<{ title: string; body: string }>(node.services.runtime.db, `SELECT title, body FROM notifications WHERE dedup_key LIKE 'pairing-ended:${identityOf(other).nodeId}:%'`);
  /** As a machine that is off: the address it was at does not answer. */
  const moveAway = (node: LiveNode, other: LiveNode, endpoint: string): void => {
    node.services.runtime.db.prepare("UPDATE peers SET endpoint = ? WHERE peer_node_id = ?").run(endpoint, identityOf(other).nodeId);
  };
  const OFF = "http://127.0.0.1:9";

  it("ends the pairing on the other machine too, stops the work there, and tells its owner once", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    expect((await home.ask("POST", "/mesh/tasks", there(gpu, onHome))).status).toBe(201);
    await waitUntil(() => gpu.runs() === 1, "the task to run there");

    await endOn(home, gpu);
    await waitUntil(() => !pairedWith(gpu, home), "the other machine to hear of it");
    expect(tasksOn(gpu).map((task) => task.state)).toEqual(["cancel_requested"]);
    expect(getPeerAllowance(gpu.services.runtime.db, identityOf(home).nodeId)?.revokedAt).toBeDefined();
    expect(endedNotices(gpu, home)).toEqual([{ title: "Một máy đã ngừng ghép với máy này", body: expect.stringContaining(identityOf(home).label) as string }]);
    // Nobody is told about what they did themselves, also not by the other machine saying it back.
    expect(endedNotices(home, gpu)).toEqual([]);

    // Said again, with a token that opens nothing any more.
    expect((await call(gpu, "/peers/ended", { token: tokenFor(home, gpu) })).status).toBe(401);
    expect(endedNotices(gpu, home)).toHaveLength(1);
  });

  it("calls work that machine still held unknown once it ends the pairing, and says why once", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    expect((await home.ask("POST", "/mesh/tasks", there(gpu, onHome))).status).toBe(201);
    await waitUntil(() => gpu.runs() === 1, "the task to run there");
    expect(tasksOn(home).map((task) => task.state)).toEqual(["running"]);

    await endOn(gpu, home);
    await waitUntil(() => !pairedWith(home, gpu), "the machine that asked for it to hear of it");
    expect(tasksOn(home).map((task) => task.state)).toEqual(["uncertain"]);
    const told = () => said(home, onHome).filter((text) => text.includes("không còn ghép với máy này"));
    expect(told()).toEqual([expect.stringContaining("không rõ việc ở đó đã xong hay chưa")]);
    // Asked about later, it is the same unknown, and nothing is said a second time.
    const [open] = tasksOn(home);
    expect((await home.ask("POST", `/mesh/tasks/${open?.taskId ?? ""}/reconcile`)).body).toMatchObject({ answered: false, placement: { state: "uncertain" } });
    expect(told()).toHaveLength(1);
  });

  it("says that work which never got to that machine did not run there, without waiting for the next try", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const { db } = home.services.runtime;
    const delivery = home.services.peerDelivery!;
    home.services.peerDelivery = { kick: () => undefined, stop: () => delivery.stop() };
    expect((await home.ask("POST", "/mesh/tasks", there(gpu, onHome))).status).toBe(201);
    moveAway(home, gpu, OFF);
    delivery.kick();
    await waitUntil(() => allRows(db, "SELECT 1 FROM outbox WHERE attempts > 0 AND acknowledged_at IS NULL").length > 0, "a try that reached nobody");
    // As after many tries: the next one is far off.
    db.prepare("UPDATE outbox SET next_attempt_at = '2999-01-01T00:00:00.000Z' WHERE acknowledged_at IS NULL").run();
    home.services.peerDelivery = delivery;

    await endOn(gpu, home);
    await waitUntil(() => !pairedWith(home, gpu), "the machine that asked for it to hear of it");
    await waitUntil(() => tasksOn(home)[0]?.state === "failed", "the task to be given up");
    expect(said(home, onHome).at(-1)).toContain("nên nó không chạy ở đó");
    expect(gpu.runs()).toBe(0);
  });

  it("is ended by nobody but the machine it is with", async () => {
    const { home, gpu } = await twoMachines(nodes);
    for (const token of [undefined, "", "somebody-else", gpu.token]) {
      expect((await call(gpu, "/peers/ended", token === undefined ? {} : { token })).status).toBe(401);
    }
    expect(pairedWith(gpu, home)).toBe(true);
  });

  it("is told later to a machine that was off, and not after the two were paired again", async () => {
    const { home, gpu } = await twoMachines(nodes);
    const gpuId = identityOf(gpu).nodeId;
    moveAway(home, gpu, OFF);
    await endOn(home, gpu);
    let tries = 0;
    const counted: typeof fetch = (input, init) => {
      tries += 1;
      // Back on after the first try.
      if (tries === 2) return fetch(`${gpu.base}/peers/ended`, init);
      return fetch(input, init);
    };
    tellPairingEnded(home.services, gpuId, { fetchImpl: counted, sayAgainMs: [20, 20, 20] });
    await waitUntil(() => !pairedWith(gpu, home), "the machine that was off to hear of it");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(tries).toBe(2);

    await pair(home, gpu, { advertise: true });
    moveAway(home, gpu, OFF);
    await endOn(home, gpu);
    tries = 0;
    const off: typeof fetch = () => {
      tries += 1;
      return Promise.reject(new TypeError("fetch failed"));
    };
    tellPairingEnded(home.services, gpuId, { fetchImpl: off, sayAgainMs: [200, 20, 20] });
    await waitUntil(() => tries === 1, "the first try");
    await pair(home, gpu, { advertise: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(tries).toBe(1);
    expect(pairedWith(gpu, home)).toBe(true);
  });

  it("tells nothing to one that was turned down before it was confirmed, whatever name it came under", async () => {
    const { home, gpu } = await twoMachines(nodes);
    const heard: string[] = [];
    const stranger = createServer((request, response) => {
      if (request.headers.authorization !== undefined) heard.push(request.headers.authorization);
      response.end("{}");
    });
    servers.push(stranger);
    await new Promise<void>((resolve) => stranger.listen(0, "127.0.0.1", resolve));
    const { port } = stranger.address() as AddressInfo;
    // Somebody who got hold of a code and of the paired machine's device key uses them under its name, at their own address.
    const invite = await call(home, "/peers/invites", { body: { endpoint: home.base }, token: home.token });
    const { inviteId } = invite.body["invite"] as { inviteId: string };
    const offer = { ...offerTo(gpu, home, true), endpoint: `http://127.0.0.1:${String(port)}` };
    const signature = signClaim(identityOf(gpu), { inviteId, to: identityOf(home).nodeId, offer });
    const claim = await call(home, "/peers/claim", { body: { inviteId, node: offer, signature } });
    expect(claim.status).toBe(200);

    // The two screens do not show the same number, so the owner does not confirm it.
    await endOn(home, gpu);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Not the token that still opens the real one.
    expect(heard).toEqual([]);
    expect((await call(gpu, "/peers/ended", { token: tokenFor(home, gpu) })).status).toBe(200);
  });

  it("tells the other machine when a pairing is ended before both have confirmed it", async () => {
    for (const confirmed of [[], ["issuer"], ["claimant"]] as const) {
      for (const ends of ["issuer", "claimant"] as const) {
        const side = { issuer: await nodes.start("Máy bàn"), claimant: await nodes.start("Máy GPU") };
        const other = { issuer: side.claimant, claimant: side.issuer };
        await joinByCode(side.issuer, side.claimant);
        for (const who of confirmed) await confirm(side[who], other[who]);
        await endOn(side[ends], other[ends]);
        await waitUntil(
          () => getPeer(other[ends].services.runtime.db, identityOf(side[ends]).nodeId)?.revokedAt !== null,
          `the other machine to hear that the ${ends} ended it (confirmed: ${confirmed.join() || "neither"})`,
        );
      }
    }
  });

  /** Two machines paired by a code, which is how both come to hold the invitation a withdrawal names. */
  async function pairedByCode(): Promise<{ issuer: LiveNode; claimant: LiveNode; inviteId: string }> {
    const issuer = await nodes.start("Máy bàn");
    const claimant = await nodes.start("Máy GPU");
    const inviteId = await joinByCode(issuer, claimant);
    for (const [at, of] of [[issuer, claimant], [claimant, issuer]] as const) await confirm(at, of);
    return { issuer, claimant, inviteId };
  }

  async function joinByCode(issuer: LiveNode, claimant: LiveNode): Promise<string> {
    const made = await call(issuer, "/peers/invites", { body: { endpoint: issuer.base }, token: issuer.token });
    const code = String(made.body["code"]);
    const joined = await call(claimant, "/peers/join", { body: { code, endpoint: claimant.base }, token: claimant.token });
    expect(joined.status, JSON.stringify(joined.body)).toBeLessThan(300);
    return decodePairingCode(code)!.inviteId;
  }

  async function confirm(at: LiveNode, of: LiveNode): Promise<void> {
    const nodeId = identityOf(of).nodeId;
    const comparison = getPeer(at.services.runtime.db, nodeId)?.comparison;
    expect((await call(at, `/peers/${nodeId}/confirm`, { body: { comparison }, token: at.token })).status).toBe(200);
  }

  /** What `from` would send `to` to take the pairing back under one invitation. */
  const withdrawal = (from: LiveNode, to: LiveNode, inviteId: string) => ({
    nodeId: identityOf(from).nodeId,
    inviteId,
    signature: signWithdrawal(identityOf(from), { inviteId, to: identityOf(to).nodeId }),
  });

  const withdraw = async (to: LiveNode, body: unknown): Promise<unknown> => (await call(to, "/peers/withdrawn", { body })).body;

  it("is not taken back by somebody who only saw the code, whether or not the two have confirmed it", async () => {
    const { issuer, claimant, inviteId } = await pairedByCode();
    const stranger = await nodes.start("Người lạ");
    const seen = { nodeId: identityOf(issuer).nodeId, inviteId };
    for (const unsigned of [seen, { ...seen, signature: "" }]) {
      expect(await withdraw(claimant, unsigned)).toMatchObject({ code: "INVALID_SCHEMA" });
    }
    for (const body of [
      // Signed by a key the claimant never paired with.
      { ...seen, signature: signWithdrawal({ ...identityOf(stranger), nodeId: identityOf(issuer).nodeId }, { inviteId, to: identityOf(claimant).nodeId }) },
      // The real machine's words to somebody else.
      { ...seen, signature: signWithdrawal(identityOf(issuer), { inviteId, to: identityOf(stranger).nodeId }) },
      withdrawal(issuer, claimant, "inv_guessed"),
    ]) {
      expect(await withdraw(claimant, body)).toEqual({ ended: false });
    }
    expect(getPeer(claimant.services.runtime.db, identityOf(issuer).nodeId)?.revokedAt).toBeNull();
  });

  it("is taken back by the paired key also after the invitation ran out, and only for the latest pairing", async () => {
    const { issuer, claimant, inviteId } = await pairedByCode();
    const old = withdrawal(issuer, claimant, inviteId);
    claimant.services.runtime.db.prepare("UPDATE pair_invites SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    expect(await withdraw(claimant, old)).toEqual({ ended: true });

    const later = await joinByCode(issuer, claimant);
    // Replayed: it was signed for the pairing before this one.
    expect(await withdraw(claimant, old)).toEqual({ ended: false });
    expect(await withdraw(claimant, withdrawal(issuer, claimant, later))).toEqual({ ended: true });
  });

  it("says a withdrawal again when the other machine has not written the pairing down yet", async () => {
    const issuer = await nodes.start("Máy bàn");
    const claimant = await nodes.start("Máy GPU");
    await joinByCode(issuer, claimant);
    const claimantId = identityOf(claimant).nodeId;
    revokePeer(issuer.services.runtime.db, claimantId, new Date().toISOString() as Instant);
    let tries = 0;
    const early: typeof fetch = (input, init) => {
      tries += 1;
      return tries === 1 ? Promise.resolve(Response.json({ ended: false })) : fetch(input, init);
    };
    tellPairingEnded(issuer.services, claimantId, { fetchImpl: early, sayAgainMs: [20, 20] });
    await waitUntil(() => getPeer(claimant.services.runtime.db, identityOf(issuer).nodeId)?.revokedAt !== null, "the second try to be heard");
    expect(tries).toBe(2);
  });

  it("refuses a claim that names a trusted machine under another key, and leaves what that machine may do", async () => {
    const { home, gpu, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const stranger = await nodes.start("Người lạ");
    const made = await call(gpu, "/peers/invites", { body: { endpoint: gpu.base }, token: gpu.token });
    const { inviteId } = made.body["invite"] as { inviteId: string };
    const offer = { ...offerTo(stranger, gpu, true), nodeId: identityOf(home).nodeId };
    const claim = await call(gpu, "/peers/claim", { body: { inviteId, node: offer } });
    expect(claim).toMatchObject({ status: 409, body: { code: "NODE_ID_TAKEN" } });
    expect(pairedWith(gpu, home)).toBe(true);
    expect(getPeerAllowance(gpu.services.runtime.db, identityOf(home).nodeId)?.revokedAt).toBeUndefined();
    // The code was not spent on it.
    expect((await call(gpu, "/peers/claim", { body: { inviteId, node: offerTo(stranger, gpu, true) } })).status).toBe(200);

    // The same from the side that uses a code: one naming that id with another key is not joined.
    const theirs = await call(stranger, "/peers/invites", { body: { endpoint: stranger.base }, token: stranger.token });
    const forged = encodePairingCode({ ...decodePairingCode(String(theirs.body["code"]))!, issuerNodeId: identityOf(home).nodeId });
    const joined = await call(gpu, "/peers/join", { body: { code: forged, endpoint: gpu.base }, token: gpu.token });
    expect(joined).toMatchObject({ status: 409, body: { code: "NODE_ID_TAKEN" } });
    expect(pairedWith(gpu, home)).toBe(true);
  });

  it("takes a claim under a trusted machine's id only with a signature by the key it holds for it", async () => {
    const { home, gpu, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const stranger = await nodes.start("Người lạ");
    const made = await call(gpu, "/peers/invites", { body: { endpoint: gpu.base }, token: gpu.token });
    const { inviteId } = made.body["invite"] as { inviteId: string };
    const to = identityOf(gpu).nodeId;
    // The real machine's id and public key, which anybody who saw it pair knows, with the stranger's token.
    const offer = { ...offerTo(home, gpu, true), tokenHash: offerTo(stranger, gpu, true).tokenHash };
    for (const signature of [
      undefined,
      signClaim({ ...identityOf(stranger), nodeId: identityOf(home).nodeId }, { inviteId, to, offer }),
      // The real machine's signature, on the claim it made with its own token.
      signClaim(identityOf(home), { inviteId, to, offer: offerTo(home, gpu, true) }),
    ]) {
      const claim = await call(gpu, "/peers/claim", { body: { inviteId, node: offer, signature } });
      expect(claim).toMatchObject({ status: 409, body: { code: "NODE_ID_TAKEN" } });
    }
    expect(pairedWith(gpu, home)).toBe(true);

    const own = offerTo(home, gpu, true);
    const signature = signClaim(identityOf(home), { inviteId, to, offer: own });
    expect((await call(gpu, "/peers/claim", { body: { inviteId, node: own, signature } })).status).toBe(200);
  });

  it("tells the other machine's owner every time a pairing between the two ends", async () => {
    const { home, gpu } = await twoMachines(nodes);
    for (const times of [1, 2]) {
      await endOn(home, gpu);
      await waitUntil(() => !pairedWith(gpu, home), "the other machine to hear of it");
      expect(endedNotices(gpu, home)).toHaveLength(times);
      await pair(home, gpu, { advertise: true });
    }
  });

  it("stays ended here when the other machine's build is not told such things", async () => {
    const { home, gpu } = await twoMachines(nodes);
    await answersInstead(home, gpu, { status: 404, body: { code: "NOT_FOUND" } });
    let tries = 0;
    const counted: typeof fetch = (input, init) => {
      tries += 1;
      return fetch(input, init);
    };
    await endOn(home, gpu);
    tellPairingEnded(home.services, identityOf(gpu).nodeId, { fetchImpl: counted, sayAgainMs: [10, 10] });
    await waitUntil(() => tries === 1, "the first try");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(tries).toBe(1);
    expect(pairedWith(home, gpu)).toBe(false);
  });

  it("stops the work it was handed, and finds nothing allowed when it is paired again", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    expect((await home.ask("POST", "/mesh/tasks", there(gpu, onHome))).status).toBe(201);
    await waitUntil(() => gpu.runs() === 1, "the task to run there");

    // The owner of the machine that runs it is done with the other one, which is off and does not hear of it.
    moveAway(gpu, home, OFF);
    await endOn(gpu, home);
    expect(tasksOn(gpu).map((task) => task.state)).toEqual(["cancel_requested"]);

    // The other one is told that, and not that the machine is off or needs updating.
    const elsewhere = await conversation(home, "Lần sau");
    const unpaired = await refusal(home, there(gpu, elsewhere, { goal: "Something else.", node: "máy GPU" }));
    expect(unpaired).toMatchObject({ code: "NODE_UNKNOWN" });
    expect(unpaired.message).toContain("Máy GPU chưa được ghép với máy này");
    const [open] = tasksOn(home);
    const asked = await home.ask("POST", `/mesh/tasks/${open?.taskId ?? ""}/reconcile`);
    // Nobody told this machine, so asking is how it finds out that nothing more will be heard of it.
    expect(asked.body).toMatchObject({ answered: false, placement: { state: "uncertain" } });
    expect(asked.body["text"]).toContain("Máy GPU chưa được ghép với máy này");

    // Paired again later, it may do what it is allowed then, and nobody allowed it anything yet.
    await pair(home, gpu, { advertise: true });
    const again = await refusal(home, there(gpu, elsewhere, { goal: "Something else.", node: "máy GPU" }));
    expect(again.code).toBe("GRANT_REVOKED");
    expect(gpu.runs()).toBe(1);
    await allow(gpu, onGpu, home);
    expect(getPeerAllowance(gpu.services.runtime.db, identityOf(home).nodeId)?.revokedAt).toBeUndefined();
  });
});
