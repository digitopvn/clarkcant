import { afterEach, describe, expect, it } from "vitest";

import { getGrant, getTask, getTaskRoute } from "@clarkcant/storage";

import { identityOf, pair } from "./live-nodes.ts";
import { type MeshNode, allow, conversation, meshNodes, questionOn, said, says, tasksOn, twoMachines, useTool, waitUntil } from "./mesh-nodes.ts";

const nodes = meshNodes();
afterEach(() => nodes.stopAll());

const taskIn = (text: string): string => /task_mesh_[0-9a-f]{40}/u.exec(text)?.[0] ?? "";
const logs = (gpu: MeshNode) => ({ goal: "Summarise the training logs.", folders: [{ path: gpu.root, access: "write" }] });

describe("asking Clark to run work on one of the person's machines", { timeout: 60_000 }, () => {
  it.each(["composer", "voice"] as const)("runs it on the machine the person names from the %s", async (surface) => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const messageId = says(home, onHome, "Tóm tắt log huấn luyện, chạy trên máy GPU nhé", surface);

    const told = await useTool(home, onHome, messageId, "run_on_machine", { ...logs(gpu), machine: "máy GPU" });
    const taskId = taskIn(told);
    expect(told).toContain("Chạy trên Máy GPU vì bạn chọn máy đó.");
    expect(getTaskRoute(home.services.runtime.db, taskId)).toMatchObject({ role: "home", nodeId: identityOf(gpu).nodeId, document: { decision: { code: "NAMED" } } });
    await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "succeeded", "the task to be done");
    expect(tasksOn(gpu)).toMatchObject([{ taskId, state: "succeeded" }]);

    // The same message asks for the same work once.
    expect(await useTool(home, onHome, messageId, "run_on_machine", { ...logs(gpu), machine: "máy GPU" })).toContain("already started that");
    expect(tasksOn(gpu)).toHaveLength(1);
  });

  it("finds the machine that has the data when the person names none, and keeps the rest here", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);

    const there = taskIn(await useTool(home, onHome, says(home, onHome, "Tóm tắt log huấn luyện giúp mình"), "run_on_machine", logs(gpu)));
    const here = taskIn(await useTool(home, onHome, says(home, onHome, "Viết ghi chú hôm nay"), "run_on_machine", { goal: "Write today's note.", folders: [{ path: home.root, access: "write" }] }));
    expect(getTaskRoute(home.services.runtime.db, there)).toMatchObject({ nodeId: identityOf(gpu).nodeId, document: { decision: { code: "ONLY_DATA" } } });
    expect(getTaskRoute(home.services.runtime.db, here)).toMatchObject({ nodeId: identityOf(home).nodeId, document: { decision: { code: "STAYS_HERE" } } });
    for (const taskId of [there, here]) await waitUntil(() => getTask(home.services.runtime.db, taskId)?.state === "succeeded", "both tasks to be done");
  });

  it("starts nothing on a machine only the model named, or in a turn the person did not write", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes);
    await allow(gpu, onGpu, home);
    const messageId = says(home, onHome, "Tóm tắt log huấn luyện");
    const work = { ...logs(gpu), machine: "máy GPU" };

    expect(await useTool(home, onHome, messageId, "run_on_machine", work)).toContain("The person did not name Máy GPU");
    expect(await useTool(home, onHome, messageId, "run_on_machine", logs(gpu), { origin: () => "automation" as never })).toContain("Only the owner");
    expect(await useTool(home, onHome, messageId, "run_on_machine", logs(gpu), { principalId: "principal_guest" })).toContain("Only the owner");
    expect(await useTool(home, onHome, messageId, "run_on_machine", { ...logs(gpu), allowedEffects: ["financial"] })).toContain("Nothing was started");
    expect(tasksOn(home)).toEqual([]);
    expect(tasksOn(gpu)).toEqual([]);
  });

  it("asks which machine when the name fits two", async () => {
    const { home, gpu, onHome } = await twoMachines(nodes);
    await pair(home, await nodes.start("GPU phòng lab"), { advertise: true });
    const told = await useTool(home, onHome, says(home, onHome, "chạy trên máy GPU"), "run_on_machine", { ...logs(gpu), machine: "máy GPU của tôi trên lab?" });
    expect(told).toContain("Nothing was started");
    const both = await useTool(home, onHome, says(home, onHome, "chạy trên GPU"), "run_on_machine", { ...logs(gpu), machine: "gpu" });
    expect(both).toContain("Có nhiều máy khớp với “gpu”: Máy GPU và GPU phòng lab");
    expect(tasksOn(gpu)).toEqual([]);
  });
});

describe("asking which machine is doing the work", { timeout: 60_000 }, () => {
  it("is answered from what was recorded, without asking that machine", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    const taskId = taskIn(await useTool(home, onHome, says(home, onHome, "Chạy trên máy GPU"), "run_on_machine", { ...logs(gpu), machine: "máy GPU" }));
    await waitUntil(() => tasksOn(gpu)[0]?.state === "running", "the task to run there");

    // Any call would be a question to that machine.
    const client = { fetchImpl: () => Promise.reject(new Error("asked")) };
    const told = await useTool(home, onHome, says(home, onHome, "Máy nào đang chạy việc này?", "voice"), "where_is_work", {}, { client });
    expect(told).toContain(`${taskId}: Việc này ở trên Máy GPU`);
    expect(told).toContain("Chạy trên Máy GPU vì bạn chọn máy đó.");
    // The machine that runs it can say whose work it is.
    expect(await useTool(gpu, onGpu, says(gpu, onGpu, "Máy đang làm gì?"), "where_is_work", { task: taskId })).toContain("Laptop");
  });

  it("asks that machine once when the person wants to know now, and starts nothing again", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { hang: true } });
    await allow(gpu, onGpu, home);
    const taskId = taskIn(await useTool(home, onHome, says(home, onHome, "Chạy trên máy GPU"), "run_on_machine", { ...logs(gpu), machine: "máy GPU" }));
    await waitUntil(() => tasksOn(gpu)[0]?.state === "running", "the task to run there");

    const asked: string[] = [];
    const client = { fetchImpl: ((input: string | URL | Request, init?: RequestInit) => { asked.push(new URL(String(input)).pathname); return fetch(input, init); }) as typeof fetch };
    const told = await useTool(home, onHome, says(home, onHome, "Hỏi máy GPU xem tới đâu rồi"), "where_is_work", { askNow: true }, { client });
    expect(told).toContain("đang chạy");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(taskId);
    expect(tasksOn(gpu)).toHaveLength(1);
  });

  it("says so when there is no such work", async () => {
    const { home, onHome } = await twoMachines(nodes);
    expect(await useTool(home, onHome, says(home, onHome, "Máy nào đang chạy?"), "where_is_work", {})).toContain("No task of this conversation");
    expect(await useTool(home, onHome, says(home, onHome, "Việc kia đâu?"), "where_is_work", { task: "task_nowhere" })).toBe("Không tìm thấy việc đó trên máy này.");
    expect(said(home, onHome)).toEqual([]);
  });
});

describe("asking Clark to stop work on another machine", { timeout: 60_000 }, () => {
  const running = async () => {
    const machines = await twoMachines(nodes, { other: { hang: true } });
    const { home, gpu, onHome, onGpu } = machines;
    await allow(gpu, onGpu, home);
    const taskId = taskIn(await useTool(home, onHome, says(home, onHome, "Chạy trên máy GPU"), "run_on_machine", { ...logs(gpu), machine: "máy GPU" }));
    await waitUntil(() => tasksOn(gpu)[0]?.state === "running", "the task to run there");
    return { ...machines, taskId };
  };

  it.each(["composer", "voice"] as const)("reaches that machine from the %s, and does not call it stopped before that machine says so", async (surface) => {
    const { home, gpu, onHome, taskId } = await running();
    const { db } = home.services.runtime;
    const told = await useTool(home, onHome, says(home, onHome, "Dừng việc đó đi", surface), "where_is_work", { stop: true });
    expect(told).toContain('yêu cầu dừng "Summarise the training logs"');
    expect(told).toContain("cho tới khi nơi chạy xác nhận");
    expect(getTask(db, taskId)?.state).toBe("cancel_requested");
    // Nothing more of it may start there or be fetched from here.
    const { grantId } = getTaskRoute(db, taskId)!;
    expect(getGrant(db, grantId!)?.revokedAt).toBeDefined();
    await waitUntil(() => ["cancel_requested", "cancelled"].includes(tasksOn(gpu)[0]?.state ?? ""), "the stop to reach that machine");
    expect(gpu.runs()).toBe(1);
  });

  it("is only the owner's own words' to do, and asks which when there are several", async () => {
    const { home, onHome, taskId } = await running();
    const { db } = home.services.runtime;
    const asks = says(home, onHome, "Máy nào đang chạy việc này?");
    for (const other of [{ origin: () => "automation" as never }, { principalId: "principal_guest" }]) {
      expect(await useTool(home, onHome, asks, "where_is_work", { stop: true }, other)).toContain("Nothing was stopped");
    }
    const studio = await nodes.start("Studio", { hang: true });
    await pair(home, studio, { advertise: true });
    await allow(studio, await conversation(studio, "Studio"), home);
    const more = taskIn(await useTool(home, onHome, says(home, onHome, "Đếm tệp trên Studio nhé"), "run_on_machine", { goal: "Count the files.", folders: [{ path: studio.root, access: "write" }], machine: "Studio" }));
    const which = await useTool(home, onHome, says(home, onHome, "Dừng đi"), "where_is_work", { stop: true });
    expect(which).toContain("Nothing was stopped. Ask the person which one");
    for (const id of [taskId, more]) {
      expect(which).toContain(id);
      expect(getTask(db, id)?.state).not.toBe("cancel_requested");
    }
    await useTool(home, onHome, says(home, onHome, "Dừng việc đếm tệp"), "where_is_work", { task: more, stop: true });
    expect(getTask(db, more)?.state).toBe("cancel_requested");
    expect(getTask(db, taskId)?.state).toBe("running");
  });

  it("ends work that still waits for the person's agreement, which then goes nowhere", async () => {
    const { home, gpu, onHome, onGpu } = await twoMachines(nodes, { other: { cost: "metered" } });
    await allow(gpu, onGpu, home);
    const taskId = taskIn(await useTool(home, onHome, says(home, onHome, "Chạy trên máy GPU"), "run_on_machine", { ...logs(gpu), machine: "máy GPU" }));
    expect(getTask(home.services.runtime.db, taskId)?.state).toBe("waiting_approval");
    const { approvalId, digest } = questionOn(home, taskId);
    expect(await useTool(home, onHome, says(home, onHome, "Thôi, đừng chạy nữa"), "where_is_work", { stop: true })).toContain("Đã dừng");
    expect(getTask(home.services.runtime.db, taskId)?.state).toBe("cancelled");
    expect((await home.ask("POST", `/tasks/${taskId}/approvals/${approvalId}/decide`, { decision: "granted", digest })).status).not.toBe(200);
    expect(tasksOn(gpu)).toEqual([]);
  });

  it("says that nothing on another machine is running when there is nothing to stop", async () => {
    const { home, onHome } = await twoMachines(nodes);
    expect(await useTool(home, onHome, says(home, onHome, "Dừng việc trên máy GPU"), "where_is_work", { stop: true })).toContain("No task of this conversation");
  });
});
