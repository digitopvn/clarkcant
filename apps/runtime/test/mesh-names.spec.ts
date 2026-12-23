import { afterEach, describe, expect, it } from "vitest";

import { allRows, getTask, pendingOutbox } from "@clarkcant/storage";

import { taskDispatchReports } from "../src/task-reporting.ts";
import { identityOf, pair } from "./live-nodes.ts";
import { type MeshNode, allow, answer, conversation, meshNodes, said, tasksOn, twoMachines, waitUntil } from "./mesh-nodes.ts";

const nodes = meshNodes();
afterEach(() => nodes.stopAll());

const there = (gpu: MeshNode, conversationId: string) => ({ conversationId, goal: "Summarise the training logs.", resources: [{ kind: "folder", path: gpu.root, access: "write" }] });

async function refusal(home: MeshNode, body: unknown): Promise<{ code: unknown; message: string }> {
  const answered = await home.ask("POST", "/mesh/tasks", body);
  expect(answered.status).toBe(409);
  return { code: answered.body["code"], message: String(answered.body["message"]) };
}

describe("what the person hears about work on another machine", { timeout: 60_000 }, () => {
  /** An id of a machine or of a piece of work, an ability as the software names it, or what the software calls a machine. */
  const RUNTIME_TERM = /node_|task_|grant_|run_|project\.[a-z]|@\d|\bnode\b|\bpeer\b|\bgrant\b|\bdigest\b/iu;
  const heard = (node: MeshNode): string[] => [
    ...allRows<{ conversation_id: string }>(node.services.runtime.db, "SELECT DISTINCT conversation_id FROM messages").flatMap((row) => said(node, row.conversation_id)),
    ...allRows<{ title: string; body: string }>(node.services.runtime.db, "SELECT title, body FROM notifications").flatMap((row) => [row.title, row.body]),
    ...allRows<{ asks: string }>(node.services.runtime.db, "SELECT operation_description AS asks FROM approvals").map((row) => row.asks),
  ];

  it.each(["vi", "en"] as const)("names machines and work, and no id or term of the software, in %s", async (language) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { home: { language }, other: { language, cost: "metered" } });
    await allow(gpu, onGpu, home);

    // Asked about first, agreed to, handed over and done.
    const asked = await home.ask("POST", "/mesh/tasks", there(gpu, onHome));
    const first = String(asked.body["taskId"]);
    await answer(home, first, "granted");
    await waitUntil(() => getTask(home.services.runtime.db, first)?.state === "succeeded", "the work to be done");
    // Turned down there when its worker could not start.
    const busy = await home.ask("POST", "/mesh/tasks", { ...there(gpu, onHome), goal: "Render the second scene.", acceptedCost: "metered" });
    const second = String(busy.body["taskId"]);
    await waitUntil(() => tasksOn(gpu).length === 2 && tasksOn(home).every((task) => task.state === "succeeded"), "the second to be done");
    const onTheOther = heard(gpu);
    taskDispatchReports(gpu.services).onSettled({
      taskId: second, conversationId: onGpu, outcome: "failed", ran: false,
      message: "capability project.code.change@1 is busy on this node (held by another run); the task was not run and can be retried",
      reason: { code: "capability-busy", capabilityRef: "project.code.change@1" },
    });
    const { payload } = pendingOutbox(gpu.services.runtime.db, identityOf(home).nodeId).at(-1) as { payload: { evidence: { code?: string } } };
    expect(payload.evidence.code).toBe("AT_CAPACITY");
    // Refused before it left, and stopped by the person.
    expect((await home.ask("POST", "/mesh/tasks", { ...there(gpu, onHome), goal: "Read another folder.", resources: [{ kind: "folder", path: "/srv/elsewhere", access: "read" }] })).status).toBe(409);
    const waiting = await home.ask("POST", "/mesh/tasks", { ...there(gpu, onHome), goal: "Render the third scene." });
    expect((await home.ask("POST", `/tasks/${String(waiting.body["taskId"])}/cancel`)).status).toBe(200);

    const all = [...heard(home), ...onTheOther];
    expect(all.length).toBeGreaterThan(8);
    expect(all.join("\n")).toContain("Máy GPU");
    // The worker's own report and the folders the person named are theirs, not the software's.
    for (const text of all) expect(text.replaceAll(home.root, "").replaceAll(gpu.root, "")).not.toMatch(RUNTIME_TERM);
  });

  it("says on both machines that a task waits its turn behind another, and stops it there without running it", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { home: { language: "en" }, other: { language: "en", cost: "metered", hang: true } });
    await allow(gpu, onGpu, home);
    // Both asked about while the other machine is free, and both agreed to.
    const first = String((await home.ask("POST", "/mesh/tasks", there(gpu, onHome))).body["taskId"]);
    const second = String((await home.ask("POST", "/mesh/tasks", { ...there(gpu, onHome), goal: "Render the second scene." })).body["taskId"]);
    await answer(home, first, "granted");
    await waitUntil(() => tasksOn(gpu)[0]?.state === "running", "the first to run there");
    await answer(home, second, "granted");
    const waits = '"Render the second scene" is waiting its turn because another task is using what it needs. It starts by itself when that one ends; you can still stop it.';
    await waitUntil(() => heard(gpu).includes(waits), "the other machine to say that it waits");
    await waitUntil(() => said(home, onHome).some((text) => text.includes("Render the second scene") && text.includes("reached Máy GPU but has not run")), "this machine to hear it");
    expect((await home.ask("POST", `/tasks/${second}/cancel`)).status).toBe(200);
    await waitUntil(() => getTask(home.services.runtime.db, second)?.state === "cancelled", "the stop to be confirmed");
    expect(tasksOn(gpu).map((task) => task.state).sort()).toEqual(["cancelled", "running"]);
    for (const text of [...heard(home), ...heard(gpu)]) expect(text.replaceAll(home.root, "").replaceAll(gpu.root, "")).not.toMatch(RUNTIME_TERM);
  });

  it("tells two machines of one name apart by where they answer, and one with no name by that alone", async () => {
    const home = await nodes.start("MacBook");
    const twin = await nodes.start("MacBook");
    const nameless = await nodes.start("Studio");
    await pair(home, twin, { advertise: true });
    await pair(home, nameless, { advertise: true });
    home.services.runtime.db.prepare("UPDATE peers SET label = NULL WHERE peer_node_id = ?").run(identityOf(nameless).nodeId);
    const where = (node: MeshNode): string => new URL(node.base).host;
    const onHome = await conversation(home, "Việc");
    const twice = await refusal(home, { conversationId: onHome, goal: "Render.", node: "MacBook", resources: [{ kind: "folder", path: twin.root, access: "write" }] });
    expect(twice).toMatchObject({ code: "NODE_AMBIGUOUS", message: `Có nhiều máy khớp với “MacBook”: MacBook và MacBook (${where(twin)}). Bạn muốn máy nào?` });
    const unnamed = await refusal(home, { conversationId: onHome, goal: "Render.", node: "xưởng", resources: [{ kind: "folder", path: twin.root, access: "write" }] });
    expect(unnamed.message).toContain(`Các máy đã ghép: MacBook (${where(twin)}) và ${where(nameless)}.`);
    // Said back as it was shown, it is that machine.
    const picked = await refusal(home, { conversationId: onHome, goal: "Render.", node: `MacBook (${where(twin)})`, resources: [{ kind: "folder", path: twin.root, access: "write" }] });
    expect(picked).toMatchObject({ code: "NOT_ALLOWED", message: expect.stringContaining(`MacBook (${where(twin)})`) });
  });
});
