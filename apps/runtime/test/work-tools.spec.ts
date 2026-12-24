import { describe, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";

import { createWorkSupervisor, type WorkSupervisor } from "../src/work-supervisor.ts";
import { createWorkTools } from "../src/work-tools.ts";

const AT = "2026-09-24T07:00:00.000Z" as Instant;

function tools(supervisor: WorkSupervisor, conversationId?: string) {
  const [list, stop] = createWorkTools({
    ...(conversationId === undefined ? {} : { conversationId }),
    supervisor: () => supervisor,
  });
  if (list === undefined || stop === undefined) throw new Error("both tools are defined");
  const call = async (tool: typeof list, params: Record<string, unknown>) =>
    (await (tool.execute as (params: Record<string, unknown>) => Promise<{ text: string }>)(params)).text;
  return { list: (params: Record<string, unknown> = {}) => call(list, params), stop: (params: Record<string, unknown>) => call(stop, params) };
}

function supervisorWithWork(): { supervisor: WorkSupervisor; workId: string; stoppedTerminal: string[] } {
  const supervisor = createWorkSupervisor({ now: () => AT });
  const stoppedTerminal: string[] = [];
  const started = supervisor.submitBackground({
    conversationId: "conv-a",
    title: "summarise the report",
    requestText: "summarise the report",
    run: (signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error))),
  });
  if (!started.accepted) throw new Error("should be admitted");
  supervisor.addSource({
    kind: "terminal",
    list: () => [{ workId: "term-1", kind: "terminal", title: "zsh", state: "running", conversationId: "conv-b", startedAt: AT }],
    cancel: (workId) => {
      stoppedTerminal.push(workId);
      return true;
    },
  });
  return { supervisor, workId: started.workId, stoppedTerminal };
}

describe("the agent's view of running work", () => {
  it("puts the question on the screen when a stop names no job, and only while there is something to stop", async () => {
    const { supervisor } = supervisorWithWork();
    const card = { type: "question-card", questionId: "q_work_one" };
    const asked: string[] = [];
    const stopIn = (conversationId: string) => createWorkTools({
      conversationId, supervisor: () => supervisor, ask: () => { asked.push(conversationId); return { text: "Which job? 1, the report.", question: card }; },
    })[1]!.execute({}, {} as never);
    const answer = await stopIn("conv-a");
    expect(answer.hostCard).toEqual(card);
    expect(answer.text).toMatch(/No stop was requested[^]*Which job\? 1, the report\./u);
    expect((await stopIn("conv-none")).hostCard).toBeUndefined();
    expect(asked).toEqual(["conv-a"]);
  });

  it("lists this conversation's work by default, and the whole node on request", async () => {
    const { supervisor, workId } = supervisorWithWork();
    const { list } = tools(supervisor, "conv-a");

    const mine = await list();
    expect(mine).toContain(workId);
    expect(mine).toContain("việc nền · đang chạy");
    expect(mine).not.toContain("term-1");

    expect(await list({ scope: "node" })).toContain("term-1");
  });

  it("never shows a pid, a working directory or an environment", async () => {
    const { supervisor } = supervisorWithWork();
    supervisor.addSource({
      kind: "command",
      list: () => [{ workId: "cmd-1", kind: "command", title: "sleep 60", state: "running", conversationId: "conv-a", startedAt: AT }],
      cancel: () => true,
    });
    const text = await tools(supervisor, "conv-a").list();
    expect(text).not.toMatch(/pid|cwd|PATH=/i);
  });

  it("says so when nothing is running", async () => {
    const { list } = tools(createWorkSupervisor({ now: () => AT }), "conv-a");
    expect(await list()).toBe("Nothing is running for this conversation on this node. Work on another machine is seen, and stopped, with where_is_work.");
  });
});

describe("the agent stopping work", () => {
  it("reports a request until the background run settles", async () => {
    const { supervisor, workId } = supervisorWithWork();
    const { stop } = tools(supervisor, "conv-a");

    expect(await stop({ workId })).toContain(`Stop requested for ${workId}.`);
    await Promise.resolve();
    expect(supervisor.list({ includeFinished: true })).toContainEqual(expect.objectContaining({ workId, state: "stopped" }));
    expect(await stop({ workId })).toContain("had already ended");
  });

  it("never probes a terminal with an unlisted id", async () => {
    const { supervisor, stoppedTerminal } = supervisorWithWork();
    expect(await tools(supervisor).stop({ workId: "unlisted" })).toContain("call list_work");
    expect(stoppedTerminal).toEqual([]);
  });

  it("distinguishes a refused request, a failed signal and a verified stop", async () => {
    const supervisor = createWorkSupervisor({ now: () => AT });
    supervisor.addSource({
      kind: "task",
      list: () => ["refused", "failed", "confirmed"].map((workId) => ({
        workId, kind: "task", title: workId, state: "running", startedAt: AT,
      })),
      cancel(workId) {
        if (workId === "failed") throw new Error("storage unavailable");
        return workId === "confirmed" ? "stopped" : false;
      },
    });
    const { stop } = tools(supervisor);
    expect(await stop({ workId: "refused" })).toContain("Could not confirm a stop request");
    expect(await stop({ workId: "failed" })).toContain("Could not confirm a stop request");
    expect(await stop({ workId: "confirmed" })).toBe("Stopped confirmed.");
  });

  it("names only this conversation's candidates when the user still has to choose", async () => {
    const { supervisor, workId } = supervisorWithWork();
    const waiting = supervisor.submitBackground({
      conversationId: "conv-a",
      title: "read the contract",
      requestText: "read the contract",
      run: (signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error))),
    });
    if (!waiting.accepted) throw new Error("both should run");
    const answer = await tools(supervisor, "conv-a").stop({});
    expect(answer).toContain("which");
    expect(answer).toContain(workId);
    expect(answer).toContain("read the contract");
    expect(answer).not.toContain("term-1");
    expect(supervisor.background().running).toBe(2);
    await supervisor.drain(1_000);
  });

  it("never guesses a single remaining job for a missing or blank id", async () => {
    const { supervisor, workId } = supervisorWithWork();
    const { stop } = tools(supervisor, "conv-a");
    try {
      for (const args of [{}, { workId: "  " }]) {
        const answer = await stop(args);
        expect(answer).toContain("No stop was requested");
        expect(answer).toContain(workId);
        expect(supervisor.background().running).toBe(1);
      }
    } finally {
      await supervisor.drain(1_000);
    }
  });

  it("does not close a person's terminal", async () => {
    const { supervisor, stoppedTerminal } = supervisorWithWork();
    const { stop } = tools(supervisor);

    expect(await stop({ workId: "term-1" })).toContain("the user closes it from its card");
    expect(stoppedTerminal).toEqual([]);
  });

  it("answers an unknown or missing id with how to find the right one", async () => {
    const { stop } = tools(createWorkSupervisor({ now: () => AT }));
    expect(await stop({ workId: "nope" })).toContain("call list_work");
    expect(await stop({})).toContain("workId is required");
  });
});
