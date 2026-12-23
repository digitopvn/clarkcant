import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { getTask, getTaskRoute } from "@clarkcant/storage";

import { identityOf } from "./live-nodes.ts";
import { allow, meshNodes, said, tasksOn, twoMachines, waitUntil } from "./mesh-nodes.ts";

const nodes = meshNodes();
afterEach(() => nodes.stopAll());

describe("a task a person starts on whichever of their machines suits it", { timeout: 60_000 }, () => {
  it("runs beside its data on the only machine that has it, and the record names the grant, the machine, the file and where it returns to", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home, { maxArtifactBytes: 1_000_000 });

    const placed = await home.ask("POST", "/mesh/tasks", {
      conversationId: onHome,
      goal: "Summarise the training logs.",
      resources: [{ kind: "folder", path: gpu.root, access: "write" }],
    });
    expect(placed.body).toMatchObject({ outcome: "started", decision: { chosen: { nodeId: identityOf(gpu).nodeId, here: false }, code: "ONLY_DATA" } });
    expect(placed.status).toBe(201);
    const taskId = String(placed.body["taskId"]);

    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "succeeded", "the task to be done");
    expect(readFileSync(join(gpu.root, "result.md"), "utf8")).toBe("made on Máy GPU\n");
    expect(existsSync(join(home.root, "result.md"))).toBe(false);

    await waitUntil(() => said(home, onHome).some((text) => text.includes("result.md")), "the file to come back");
    const placement = (await home.ask("GET", `/mesh/tasks/${taskId}`)).body;
    const route = getTaskRoute(home.services.runtime.db, taskId);
    expect(placement).toMatchObject({
      taskId,
      state: "succeeded",
      runsOn: { nodeId: identityOf(gpu).nodeId, label: "Máy GPU", here: false },
      grant: { grantId: route?.grantId, state: "live" },
      returnTo: { nodeId: identityOf(home).nodeId, conversationId: onHome },
      files: [{ name: "result.md", direction: "returned", state: "received", originNodeId: identityOf(gpu).nodeId, digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) }],
      decision: { code: "ONLY_DATA", rejected: [{ nodeId: identityOf(home).nodeId, code: "DATA_ELSEWHERE" }] },
    });
    expect(tasksOn(gpu)).toMatchObject([{ taskId, state: "succeeded", origin: { kind: "delegated", peerNodeId: identityOf(home).nodeId } }]);
  });

  it("stays on the machine it was asked for on when that one can do it, and asks no other", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);

    const placed = await home.ask("POST", "/mesh/tasks", {
      conversationId: onHome,
      goal: "Write today's note.",
      resources: [{ kind: "folder", path: home.root, access: "write" }],
    });
    expect(placed.body).toMatchObject({ outcome: "started", decision: { chosen: { here: true }, code: "STAYS_HERE", rejected: [] } });
    await waitUntil(() => getTask(home.services.runtime.db, String(placed.body["taskId"]))?.state === "succeeded", "the task to be done");
    expect(readFileSync(join(home.root, "result.md"), "utf8")).toBe("made on Laptop\n");
    expect(tasksOn(gpu)).toEqual([]);
  });
});
