import { join } from "node:path";

import {
  codingAgentRunDetailSchema, codingAgentRunsResponseSchema, type CodingAgentActivityEntry, type CodingAgentRunDetail,
  type CodingAgentRunsResponse, type CodingAgentRunSummary, type CodingAgentToolEntry,
} from "@clarkcant/contracts";
import { setConfinementForTests } from "@clarkcant/execution-supervisor";
import { allRows } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { agentNode, conversationId, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * What a surface can read about a coding agent's run: what the stand-in agents report in their own protocols, and what
 * the node reads from the run's copy, stored redacted and served by the run routes. The stand-ins are shell scripts, so
 * this does not run on Windows.
 */
const { it, settled } = trackedTests(60_000);
let node: AgentNode;

beforeEach(() => {
  node = agentNode({ posture: "restricted" });
});
afterEach(async () => {
  await settled();
  setConfinementForTests(undefined);
  await node.close();
});

const claude = (instructions: string) =>
  node.started(`Have Claude work on Atlas: ${instructions}`, { action: "start", agent: "Claude Code", project: "Atlas", instructions });
const codex = (instructions: string) =>
  node.started(`Ask Codex to work on Atlas: ${instructions}`, { action: "start", agent: "codex", project: "Atlas", instructions });

async function runs(query = ""): Promise<CodingAgentRunsResponse["runs"]> {
  const response = await node.request("GET", `/coding-agents/runs${query}`);
  expect(response.status).toBe(200);
  return codingAgentRunsResponseSchema.parse(response.body).runs;
}

async function detail(taskId: string, query = ""): Promise<CodingAgentRunDetail> {
  const response = await node.request("GET", `/coding-agents/runs/${node.run(taskId)?.runId ?? ""}${query}`);
  expect(response.status).toBe(200);
  return codingAgentRunDetailSchema.parse(response.body);
}

/** The list once one run in it looks as asked: the node writes down what it hears a moment after it hears it. */
async function summary(what: string, ready: (run: CodingAgentRunSummary) => boolean): Promise<CodingAgentRunSummary> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const [run] = await runs();
    if (run !== undefined && ready(run)) return run;
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}: ${JSON.stringify(run)}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const messages = (events: CodingAgentActivityEntry[]): string[] => events.flatMap((entry) => (entry.kind === "message" ? [entry.text] : []));
const tools = (events: CodingAgentActivityEntry[]): CodingAgentToolEntry[] => events.flatMap((entry) => (entry.kind === "tool" ? [entry] : []));
const stored = (): string => JSON.stringify([
  allRows(node.db, "SELECT * FROM coding_agent_activity"), allRows(node.db, "SELECT * FROM coding_agent_progress"),
]);

const WORK = "[[plan Read the code~;Change it]][[write account.ts|export const getUserId = () => 2;]][[write notes/new.md|one\ntwo\nthree]]" +
  "[[run printf 'two tests passed\\n']][[plan Read the code*;Change it*]]";

describe.skipIf(process.platform === "win32")("what a coding agent's run reports", () => {
  it("keeps Claude Code's words, calls, list and changed files with the run", async () => {
    const taskId = await claude(WORK);
    expect(await node.settled(taskId)).toMatchObject({ state: "succeeded" });

    const [run] = await runs();
    const copy = node.worktree(taskId);
    expect(run).toMatchObject({
      taskId, conversationId, mode: "write", posture: "restricted", state: "succeeded", project: "Atlas", fromBranch: "main",
      agent: { name: "Claude Code", version: "2.1.357" }, goal: WORK,
      asked: { spoken: false }, copy: { copyId: taskId, path: copy },
      plan: { done: 2, total: 2 }, changes: { fileCount: 2, added: 4, removed: 1, final: true },
    });
    expect(run?.copy?.branch).toContain(taskId);
    expect(run?.current).toBeUndefined();
    expect(run?.lastMessage?.text).toBe("Xong: đã sửa các tệp được yêu cầu.");

    const read = await detail(taskId);
    expect(messages(read.events)).toEqual(["Đang làm…", "Xong: đã sửa các tệp được yêu cầu."]);
    expect(tools(read.events).map(({ tool, name, status, files, target, title }) => ({ tool, name, status, files, target, title }))).toEqual([
      { tool: "write", name: "Write", status: "ok", files: ["account.ts"], target: undefined, title: undefined },
      { tool: "write", name: "Write", status: "ok", files: ["notes/new.md"], target: undefined, title: undefined },
      { tool: "command", name: "Bash", status: "ok", files: undefined, target: "printf 'two tests passed\\n'", title: "Run what was asked" },
    ]);
    expect(tools(read.events)[2]?.output).toBe("two tests passed");
    // Claude Code says nothing of an exit code or a duration, so none is given.
    expect(tools(read.events)[2]).not.toHaveProperty("exitCode");
    expect(tools(read.events)[2]).not.toHaveProperty("durationMs");
    expect(read.plan?.steps.map(({ text, status }) => `${text}:${status}`)).toEqual(["Read the code:completed", "Change it:completed"]);
    expect(read.plan?.steps[0]).toMatchObject({ startedAt: expect.any(String), completedAt: expect.any(String) });
    // It was never seen in progress, so when it started is not known.
    expect(read.plan?.steps[1]).not.toHaveProperty("startedAt");
    expect(read.changes).toMatchObject({
      final: true, truncated: false,
      files: [
        { path: "account.ts", change: "modified", added: 1, removed: 1 },
        { path: "notes/new.md", change: "added", added: 3, removed: 0 },
      ],
    });
    expect(read).toMatchObject({ more: false, dropped: 0, cursor: read.run.seq });
  });

  it("keeps what Codex reports, with a command's exit code and how long it took", async () => {
    const taskId = await codex(`${WORK}[[run echo broken >&2; exit 3]]`);
    await node.settled(taskId);

    const read = await detail(taskId);
    expect(messages(read.events)).toEqual(["Đã xong phần được giao."]);
    expect(tools(read.events).map(({ tool, name, status, files, exitCode }) => ({ tool, name, status, files, exitCode }))).toEqual([
      { tool: "edit", name: "fileChange", status: "ok", files: ["account.ts"], exitCode: undefined },
      { tool: "write", name: "fileChange", status: "ok", files: ["notes/new.md"], exitCode: undefined },
      { tool: "command", name: "commandExecution", status: "ok", files: undefined, exitCode: 0 },
      { tool: "command", name: "commandExecution", status: "failed", files: undefined, exitCode: 3 },
    ]);
    expect(tools(read.events)[3]).toMatchObject({ output: "broken", durationMs: 12 });
    expect(read.plan?.steps).toHaveLength(2);
    expect(read.changes).toMatchObject({ fileCount: 2, added: 4, removed: 1, final: true });
  });

  it("fills in nothing an agent did not report", async () => {
    const taskId = await codex("Look at the code and say what you see");
    await node.settled(taskId);

    const read = await detail(taskId);
    expect(read.events.map(({ kind }) => kind)).toEqual(["message"]);
    expect(read).not.toHaveProperty("plan");
    expect(read.run).not.toHaveProperty("plan");
    expect(read.run).not.toHaveProperty("current");
    expect(read.changes).toMatchObject({ fileCount: 0, added: 0, removed: 0, files: [], final: true });
  });

  for (const [name, agent, start] of [["Claude Code", "claude", claude], ["Codex", "codex", codex]] as const) {
    it(`shows ${name}'s command and the changed files while it is still working`, async () => {
      const taskId = await start("[[write account.ts|x\ny]][[busy halfway|sleep 1]]");
      await until("the agent is halfway", () => node.fake.reached(agent, "halfway"));

      const live = await summary("the copy and the command are seen", (run) => run.changes !== undefined && run.current !== undefined);
      expect(live).toMatchObject({
        state: "running", current: { tool: "command", target: "sleep 1" }, changes: { fileCount: 1, added: 2, removed: 1, final: false },
      });
      expect(live).not.toHaveProperty("endedAt");
      const read = await detail(taskId);
      expect(tools(read.events).at(-1)).toMatchObject({ status: "running" });

      node.fake.release(agent, "halfway");
      await node.settled(taskId);
      const after = await detail(taskId, `?after=${String(read.cursor)}`);
      // The call that was running is read again, under the same id, with how it ended.
      expect(tools(after.events).map(({ id, status }) => ({ id, status }))).toEqual([{ id: tools(read.events).at(-1)?.id, status: "ok" }]);
      expect(tools(after.events)[0]?.output).toContain("finished halfway");
      expect(after.run).not.toHaveProperty("current");
      expect(after.changes).toMatchObject({ final: true });
    });
  }

  it("says nobody knows how a call ended when the run is stopped under it", async () => {
    const taskId = await codex("[[busy stuck|sleep 100]]");
    await until("the agent is stuck", () => node.fake.reached("codex", "stuck"));
    expect((await node.request("POST", `/tasks/${taskId}/cancel`, {})).status).toBe(200);
    await node.settled(taskId);

    const read = await detail(taskId);
    expect(read.run.state).toBe("stopped");
    expect(tools(read.events)).toMatchObject([{ status: "unknown", target: "sleep 100", endedAt: expect.any(String) }]);
    expect(read.run).not.toHaveProperty("current");
  });

  it("stores no secret, and none of this machine's folders in what was said", async () => {
    const github = `ghp_${"a".repeat(36)}`;
    const bearer = `Bearer ${"b".repeat(24)}`;
    node.fake.script("claude", [
      `[[say The token is ${github} and it works]]`,
      `[[run printf 'API_TOKEN=plainsecret99\\nAuthorization: ${bearer}\\nrun --password hunter2hunter2\\n']]`,
      "[[write token-refresh.ts|export const one = 1;]]",
      "[[run echo \"$(pwd)/account.ts\"]]",
      `[[plan Use ${github}~]]`,
    ].join(""));
    const taskId = await claude("do the chores");
    await node.settled(taskId);

    const read = await detail(taskId);
    const served = JSON.stringify([read, await runs()]);
    for (const secret of [github, "plainsecret99", "b".repeat(24), "hunter2hunter2"]) {
      expect(stored()).not.toContain(secret);
      expect(served).not.toContain(secret);
    }
    expect(messages(read.events)[1]).toBe("The token is [redacted] and it works");
    // A file is still named as it is, and what is inside the copy is named from the copy.
    expect(read.changes?.files.map(({ path }) => path)).toContain("token-refresh.ts");
    expect(tools(read.events).at(-1)?.output).toBe("account.ts");
    expect(stored()).not.toContain(node.worktree(taskId) ?? join(node.dir, "node", "worktrees"));
  });

  it("is read again after a restart, a page at a time", async () => {
    const taskId = await claude(WORK);
    await node.settled(taskId);
    const before = await detail(taskId);
    node.restart();

    expect(await detail(taskId)).toMatchObject({ events: before.events, plan: before.plan, changes: before.changes });
    const first = await detail(taskId, "?limit=2");
    expect(first).toMatchObject({ more: true });
    expect(first.events).toHaveLength(2);
    const rest = await detail(taskId, `?after=${String(first.cursor)}`);
    expect(rest.more).toBe(false);
    expect([...first.events, ...rest.events]).toEqual(before.events);
    expect((await detail(taskId, `?after=${String(rest.cursor)}`)).events).toEqual([]);
    expect(await runs("?conversationId=conv_other")).toEqual([]);
    expect(await runs(`?conversationId=${conversationId}&limit=1`)).toHaveLength(1);
  });

  it("refuses a run it does not have and a page it cannot give", async () => {
    expect(await runs()).toEqual([]);
    expect((await node.request("GET", "/coding-agents/runs/run_nothing")).status).toBe(404);
    expect((await node.request("GET", "/coding-agents/runs?limit=1000")).status).toBe(400);
    expect((await node.request("GET", "/coding-agents/runs/run_nothing?after=-1")).status).toBe(400);
  });
});
