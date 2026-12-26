import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setConfinementForTests } from "@clarkcant/execution-supervisor";
import type { WorkRunRecord } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { endLeftover } from "../src/coding-agents/recovery.ts";
import { endRecoveredGroups, processRows, processStartedAt, readProcesses, treeOf } from "../src/process-table.ts";
import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { agentNode, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * Stopping an agent where nothing but the agent itself, and who started whom, says which commands are its own. That is
 * every machine whose system does not hold it, macOS first of all, so the hold is switched off here.
 */
const { it, settled } = trackedTests(60_000);
const running = (pid: number): boolean => readProcesses().some((row) => row.pid === pid);

/** A command that writes down its id in `file` and stays. */
const stays = (file: string, first = ""): string => `[[leave ${first}echo $$ > ${file}; while :; do sleep 0.2; done]]`;
/** The id one of them wrote down. */
const idIn = (file: string): Promise<number> => until(`${file} is written`, () =>
  existsSync(file) && Number(readFileSync(file, "utf8")) > 0 && Number(readFileSync(file, "utf8")));

/** Every command a case started. One that a failing case left running is ended here, with its group. */
const started: number[] = [];
const tidy = (): void => {
  for (const pid of started.splice(0)) try { process.kill(-pid, "SIGKILL"); } catch { /* It had ended. */ }
};

describe.skipIf(process.platform === "win32")("stopping an agent that nothing holds", () => {
  let node: AgentNode;

  beforeEach(() => {
    setConfinementForTests({ available: false, gap: "not-installed" });
    node = agentNode();
  });
  afterEach(async () => {
    await settled();
    tidy();
    await node.close();
    setConfinementForTests(undefined);
  });

  const working = async (agent: "claude" | "codex", instructions: string) => {
    const taskId = await node.started(`Have ${agent} work on Atlas: ${instructions}`, { action: "start", agent, project: "Atlas", instructions: `${instructions} [[wait on]]` });
    await until("the agent works", () => node.fake.reached(agent, "on"));
    const copy = node.worktree(taskId) ?? "";
    const command = await idIn(join(copy, "id"));
    started.push(command);
    return { taskId, command };
  };
  const stop = async (taskId: string) => {
    expect((await node.request("POST", `/tasks/${taskId}/cancel`, {})).status).toBe(200);
    expect((await node.settled(taskId)).state).toBe("cancelled");
    expect(node.run(taskId)?.state).toBe("stopped");
  };

  it("asks Codex to end its turn before the kill, so a command in a session of its own goes too", async () => {
    const { taskId, command } = await working("codex", stays("id"));
    expect(running(command)).toBe(true);
    await stop(taskId);
    // The request reached a Codex that was still there to act on it, for the turn it was in.
    const [interrupt, ...more] = node.fake.notes("codex", "interrupts") as { params: { threadId: string; turnId: string } }[];
    expect(more).toEqual([]);
    expect(interrupt?.params).toEqual({ threadId: node.run(taskId)?.nativeSessionId, turnId: expect.stringMatching(/^turn_/u) });
    expect(running(command)).toBe(false);
  });

  it("ends the command itself when Codex does not answer, or the command ignores the polite signal", async () => {
    node.fake.set("codex", "deaf");
    const { taskId, command } = await working("codex", stays("id", "trap '' TERM; "));
    await stop(taskId);
    expect(node.fake.notes("codex", "interrupts")).toHaveLength(1);
    // The copy is not said to be free while something still writes in it.
    expect(running(command)).toBe(false);
  });

  it("does the same for Claude Code, which has nothing to ask it with", async () => {
    const { taskId, command } = await working("claude", stays("id"));
    await stop(taskId);
    expect(running(command)).toBe(false);
  });

  it("leaves nothing running in the copy when the agent finishes by itself, either", async () => {
    const { taskId, command } = await working("codex", `[[write a.txt|one]] ${stays("id", "trap '' TERM; ")}`);
    node.fake.release("codex", "on");
    expect((await node.settled(taskId)).state).toBe("succeeded");
    expect(running(command)).toBe(false);
  });

  it("is as thorough when everything is stopped at once, and the node waits for it before it closes", async () => {
    const { taskId, command } = await working("codex", stays("id"));
    expect(node.dispatcher.stopAll()).toBe(1);
    expect(await node.dispatcher.drain(15_000)).toBe(true);
    expect(node.run(taskId)?.state).toBe("stopped");
    expect(node.fake.notes("codex", "interrupts")).toHaveLength(1);
    expect(running(command)).toBe(false);
  });
});

describe("telling whose a process is", () => {
  it("reads the table macOS prints, whatever the width of its columns", () => {
    expect(processRows([
      "    1     0     1 Ss   Wed Dec 23 08:00:01 2026    ",
      "  412     1   412 S    Wed Dec  2 09:15:00 2026",
      " 7001   412   412 Z    Wed Dec 23 09:15:02 2026",
      "",
      "ps: something else",
    ].join("\n"))).toEqual([
      { pid: 1, ppid: 0, pgid: 1, startedAt: "Wed Dec 23 08:00:01 2026" },
      { pid: 412, ppid: 1, pgid: 412, startedAt: "Wed Dec 2 09:15:00 2026" },
    ]);
  });

  const row = (pid: number, ppid: number, pgid: number, startedAt = "then") => ({ pid, ppid, pgid, startedAt });

  it("keeps the copy held on a denied signal, an incomplete table or a still-running child group", () => {
    const mine = row(process.pid, 1, process.pid);
    const traced = [row(100, 1, 100), row(101, 100, 101)];
    const sent: number[] = [];
    expect(endRecoveredGroups(traced, "linux", (target) => {
      sent.push(target);
      if (target === -100) throw Object.assign(new Error("Denied"), { code: "EPERM" });
      return true;
    }, () => [mine])).toBe(false);
    expect(sent).toEqual([-100, -101]);
    const partial = `${process.pid} 1 ${process.pid} S Wed Dec 23 09:15:00 2026\n101 100`;
    expect(endRecoveredGroups(traced, "darwin", () => true, () => processRows(partial, true))).toBe(false);
    // The child is now parented by init and only its group identifies it.
    expect(endRecoveredGroups(traced, "linux", () => true, () => [mine, row(102, 1, 101)])).toBe(false);
  });

  it("waits for every signalled group to stop before freeing the copy", () => {
    const mine = row(process.pid, 1, process.pid);
    const traced = [row(100, 1, 100), row(101, 100, 101)];
    const snapshots = [[mine, ...traced], [mine, row(101, 1, 101)], [mine]];
    expect(endRecoveredGroups(traced, "linux", () => true, () => snapshots.shift() ?? [])).toBe(true);
    expect(snapshots).toHaveLength(0);
  });

  it("follows who started whom into other sessions, and takes nothing that is somebody else's", () => {
    const rows = [
      row(1, 0, 1), row(process.pid, 1, process.pid), row(50, process.pid, process.pid),
      // The agent, a command in a session of its own, and what that command left behind when it ended itself.
      row(100, process.pid, 100), row(101, 100, 101), row(103, 1, 101),
      row(200, 1, 200), row(201, 200, 200),
    ];
    expect(treeOf(rows, [row(100, 0, 0)]).map(({ pid }) => pid).sort()).toEqual([100, 101, 103]);
    // The same id with another start is another process, and so is everything it started.
    expect(treeOf(rows, [row(100, 0, 0, "earlier")])).toEqual([]);
    expect(treeOf(rows, [row(1, 0, 1), row(process.pid, 1, process.pid)])).toEqual([]);
  });
});

/** What a node on macOS does at its next start, with the real processes and the real `ps` of this machine. */
describe.skipIf(process.platform === "win32")("an agent that outlived its node, where the machine has no id for its boot", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cc-leftover-"));
  });
  afterEach(async () => {
    tidy();
    await removeTestDirectory(dir);
  });

  /** An agent, and a command it started in a session of its own. */
  const outlives = async () => {
    const command = `const { spawn } = require("node:child_process");
      const { pid } = spawn("/bin/sh", ["-c", "while :; do sleep 0.2; done"], { detached: true, stdio: "ignore" });
      require("node:fs").writeFileSync(${JSON.stringify(join(dir, "id"))}, String(pid));
      setInterval(() => undefined, 1000);`;
    const agent = spawn(process.execPath, ["-e", command], { detached: true, stdio: "ignore" });
    const pid = agent.pid ?? 0;
    started.push(pid);
    const inner = await idIn(join(dir, "id"));
    started.push(inner);
    return { pid, inner };
  };
  const left = (pid: number, procStartTime?: string) =>
    ({ pid, pgid: pid, ...(procStartTime === undefined ? {} : { procStartTime }) }) as WorkRunRecord;

  it("says the same start for a process each time it is asked", () => {
    for (const platform of [process.platform, "darwin"] as const) {
      const mine = readProcesses(platform).find(({ pid }) => pid === process.pid);
      expect(mine).toMatchObject({ ppid: process.ppid, startedAt: expect.stringMatching(/\d/u) });
      expect(processStartedAt(process.pid, platform)).toBe(mine?.startedAt);
    }
  });

  it("is known by when it started, and ended with what it started", async () => {
    const { pid, inner } = await outlives();
    expect(endLeftover(left(pid, processStartedAt(pid, "darwin")), undefined, "darwin")).toBe(true);
    expect(running(pid) || running(inner)).toBe(false);
  });

  it("frees the copy and touches nothing when its id is another process's now", async () => {
    const { pid, inner } = await outlives();
    expect(endLeftover(left(pid, "Wed Dec 2 09:15:00 2020"), undefined, "darwin")).toBe(true);
    expect(running(pid) && running(inner)).toBe(true);
  });

  it("neither ends it nor frees the copy when its start was never written down", async () => {
    const { pid, inner } = await outlives();
    expect(endLeftover(left(pid), undefined, "darwin")).toBe(false);
    expect(running(pid) && running(inner)).toBe(true);
  });
});
