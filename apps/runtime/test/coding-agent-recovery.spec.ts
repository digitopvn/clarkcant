import { existsSync } from "node:fs";
import { join } from "node:path";

import { allRows } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { recoverNodeTasks } from "../src/bootstrap/work-bootstrap.ts";
import { recoverCodingAgentRuns } from "../src/coding-agents/recovery.ts";
import { sweepTaskWorktrees } from "../src/worktree-sweep.ts";
import { agentNode, goesWithItsNode, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * A node that goes away while an agent works, and comes back. The database is closed under the run and a second node
 * opens it, which is what a crash leaves; the agent's process is real and outlives the first node.
 */
const { it, settled } = trackedTests(60_000);
let node: AgentNode;

beforeEach(() => {
  node = agentNode();
});
afterEach(async () => {
  await settled();
  await node.close();
});

const start = (instructions: string) =>
  node.started(`Have Claude work on Atlas: ${instructions}`, { action: "start", agent: "claude", project: "Atlas", instructions });
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The node dies while the agent waits, and the next one boots as a real one does. */
async function interrupted(instructions: string) {
  const taskId = await start(instructions);
  await until("the agent works", () => node.fake.reached("claude", "on"));
  await until("its session is written down", () => node.run(taskId)?.state === "running");
  const pid = Number(node.db.prepare("SELECT pid FROM work_runs WHERE work_id = ?").get(taskId)?.pid);
  expect(alive(pid)).toBe(true);
  return { taskId, pid };
}

describe("a restart while a task only waits for a place", () => {
  it("says the task was not run instead of calling its outcome unknown, and leaves the one that worked unknown", async () => {
    await node.close();
    node = agentNode({ dispatcher: { maxConcurrent: 1 } });
    const { taskId: working, pid } = await interrupted("[[wait on]]");
    const waiting = await start("[[write a.txt|one]]");
    expect(node.dispatcher.work().map(({ workId, state }) => [workId, state])).toEqual([[working, "running"], [waiting, "queued"]]);
    node.restart();
    node.wire();
    await goesWithItsNode(pid);
    const before = node.said().length;
    expect(recoverNodeTasks(node.services, node.journal.nodeBootId)).toMatchObject({ uncertainTasks: 1 });

    expect([node.task(working)?.state, node.task(waiting)?.state]).toEqual(["uncertain", "failed"]);
    const said = node.said().slice(before);
    expect(said).toContain("khởi động lại khi việc còn đang chờ; việc chưa được chạy và bạn có thể yêu cầu lại");
    expect(said.match(/chưa rõ kết quả/gu)).toHaveLength(1);
    expect(said).toMatch(/toàn quyền trên máy này/u);
    // Asked for again, it is new work with nothing in its way.
    const again = await start("[[write a.txt|one]]");
    expect((await node.settled(again)).state).toBe("succeeded");
  });

  it("calls it unknown once it had left the queue, whatever was written down last", async () => {
    await node.close();
    node = agentNode({ dispatcher: { maxConcurrent: 1 } });
    const { taskId: working, pid } = await interrupted("[[wait on]]");
    // What is left when the note that it had started could not be written: it held its working copy, so it may have worked.
    node.journal.taskQueued({ workId: working, conversationId: "conv_agents", title: "Atlas" });
    node.db.prepare("UPDATE work_runs SET started_at = '2000-01-01T00:00:00.000Z' WHERE work_id = ?").run(working);
    node.restart();
    node.wire();
    await goesWithItsNode(pid);
    recoverNodeTasks(node.services, node.journal.nodeBootId);
    expect(node.task(working)?.state).toBe("uncertain");
    // The record of its process was overwritten above, so nothing in the node can end it.
    if (process.platform !== "win32") process.kill(pid, "SIGKILL");
  });
});

describe.skipIf(process.platform !== "linux")("a restart while an agent works", () => {
  it("settles the run as unknown, ends the process it left, starts nothing, and offers both ways on", async () => {
    const { taskId, pid } = await interrupted("[[write a.txt|one]] [[wait on]]");
    const session = node.run(taskId)?.nativeSessionId;
    node.restart();
    node.wire();
    recoverNodeTasks(node.services, node.journal.nodeBootId);

    expect(node.run(taskId)).toMatchObject({ state: "unknown", nativeSessionId: session });
    expect(node.task(taskId)?.state).toBe("uncertain");
    await until("the process it left has gone", () => !alive(pid));
    const said = node.said();
    expect(said).toMatch(/outcome is unknown|chưa rõ kết quả/u);
    expect(said).toMatch(/carry on where it stopped, or to start again from the files|làm tiếp từ chỗ dừng, hoặc bắt đầu lại từ các tệp/u);
    await sweepTaskWorktrees(node.services, { worktreesDir: join(node.services.runtime.dataDir, "worktrees") });
    expect(existsSync(join(node.worktree(taskId) ?? "", "a.txt"))).toBe(true);
    expect(node.dispatcher.work()).toEqual([]);
    expect(node.fake.notes("claude", "launches")).toHaveLength(1);

    // The person chooses, and the same session goes on in the same copy.
    const next = await node.started("Have Claude carry on", { action: "continue", agent: "claude", instructions: "[[write b.txt|two]]" });
    expect((await node.settled(next)).state).toBe("succeeded");
    expect((node.fake.notes("claude", "launches")[1] as { args: string[] }).args).toEqual(expect.arrayContaining(["--resume", session]));
    expect(node.run(next)?.checkoutTaskId).toBe(taskId);
    expect(node.task(taskId)?.state).toBe("failed");
  });

  it("starts again from the files when that is what the person chose", async () => {
    const { taskId } = await interrupted("[[write a.txt|one]] [[wait on]]");
    node.restart();
    node.wire();
    recoverNodeTasks(node.services, node.journal.nodeBootId);
    // What it goes on with repeats the first request, its wait included.
    node.fake.release("claude", "on");
    const next = await node.started("Have Claude start again from the files", { action: "continue", agent: "claude", from: "files", instructions: "[[write b.txt|two]]" });
    expect((await node.settled(next)).state).toBe("succeeded");
    const launch = node.fake.notes("claude", "launches")[1] as { args: string[]; cwd: string };
    expect(launch.args).not.toContain("--resume");
    expect(launch.cwd).toBe(node.worktree(taskId));
  });

  it("keeps the copy taken while nobody can say the earlier process has gone", async () => {
    const { taskId } = await interrupted("[[wait on]]");
    node.restart();
    node.wire();
    const { runtime: { db }, conductor } = node.services;
    const coordination = { db, nodeId: conductor.nodeId, now: conductor.now, newId: conductor.newId };
    expect(recoverCodingAgentRuns({ ...coordination, nodeBootId: node.journal.nodeBootId, machineBootId: undefined }, { isGone: () => false })).toBe(1);
    expect(node.run(taskId)?.state).toBe("unknown");
    expect(allRows<{ resource_id: string }>(db, "SELECT resource_id FROM leases WHERE released_at IS NULL").map((lease) => lease.resource_id)).toContain(`worktree:${taskId}`);
    recoverNodeTasks(node.services, node.journal.nodeBootId);
    const next = await node.started("Have Claude carry on", { action: "continue", agent: "claude", instructions: "go on" });
    expect((await node.settled(next)).state).toBe("failed");
    expect(node.said()).toMatch(/still using that separate copy|vẫn đang dùng bản sao riêng/u);
    expect(node.fake.notes("claude", "launches")).toHaveLength(1);
  });
});
