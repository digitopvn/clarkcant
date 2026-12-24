import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { claudeCode } from "../src/coding-agents/claude-code.ts";
import { codex } from "../src/coding-agents/codex.ts";
import type { AgentLaunch, AgentQuestion } from "../src/coding-agents/protocol.ts";

/** What each adapter makes of its agent's messages, without a process: the host's side of the conversation only. */
const launch: AgentLaunch = { cwd: "/copy", prompt: "fix it", posture: "restricted", mode: "write", sessionId: "session-1" };

function heard() {
  const sent: Record<string, unknown>[] = [];
  const questions: AgentQuestion[] = [];
  const seen = { finished: false, refused: 0, wondered: [] as string[] };
  return {
    sent, questions, seen,
    channel: { send: (message: Record<string, unknown>) => { sent.push(message); }, finish: () => { seen.finished = true; } },
    observer: {
      session: () => undefined, said: () => undefined, refused: () => { seen.refused += 1; },
      wondered: (question: string) => { seen.wondered.push(question); },
      ask: (question: AgentQuestion) => { questions.push(question); return Promise.resolve(true); },
    },
  };
}

describe("a Claude Code session that is told something late", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const result = (fields: Record<string, unknown>) => ({ type: "result", subtype: "success", is_error: false, queued_turn_count: 0, ...fields });
  const turns = async (confirmed: "before the result" | "after the result") => {
    const { sent, seen, channel, observer } = heard();
    const session = claudeCode.open(launch, channel, observer);
    session.begin();
    session.receive({ type: "system", subtype: "init", session_id: "session-1" });
    session.receive({ type: "user", isReplay: true, uuid: sent[0]?.uuid });
    void session.steer("Add a test as well.");
    const late = { type: "user", isReplay: true, uuid: sent[1]?.uuid };
    if (confirmed === "before the result") session.receive(late);
    session.receive(result({ result: "First part done.", queued_turn_count: confirmed === "before the result" ? 1 : 0 }));
    if (confirmed === "after the result") session.receive(late);
    // The next turn thinks for a while before it says anything.
    await vi.advanceTimersByTimeAsync(120_000);
    return { session, seen };
  };

  it.each(["before the result", "after the result"] as const)("is left to finish the turn that guidance started, taken up %s", async (confirmed) => {
    const { session, seen } = await turns(confirmed);
    // The earlier answer is not the end of this one, and closing its input now would end it in the middle of an edit.
    expect(seen.finished).toBe(false);
    expect(session.outcome()).toBeUndefined();
    session.receive(result({ result: "Both parts done." }));
    expect(seen.finished).toBe(true);
    expect(session.outcome()).toMatchObject({ kind: "finished", text: "Both parts done." });
  });

  it("is still closed when nothing more comes of what it was told", async () => {
    const { sent, seen, channel, observer } = heard();
    const session = claudeCode.open(launch, channel, observer);
    session.begin();
    session.receive({ type: "user", isReplay: true, uuid: sent[0]?.uuid });
    void session.steer("Add a test as well.");
    session.receive(result({ result: "Done." }));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(seen.finished).toBe(true);
    expect(session.outcome()).toMatchObject({ kind: "finished", text: "Done." });
  });
});

describe("a Claude Code that does not start", () => {
  const refusedToStart = (why: string | undefined, resume?: string) => {
    const { channel, observer } = heard();
    const session = claudeCode.open({ ...launch, posture: "full-access", ...(resume === undefined ? {} : { resume }) }, channel, observer);
    session.begin();
    session.receive({
      type: "result", subtype: "error_during_execution", is_error: true, errors: ["what it says about it"],
      ...(why === undefined ? {} : { startup_failure_reason: why }),
    });
    return session.outcome();
  };

  it("because the node runs as root is told apart from work that went wrong", () => {
    expect(refusedToStart("bypass_root")).toMatchObject({ kind: "failed", reason: "as-root" });
    expect(refusedToStart("bypass_root", "session-0")).toMatchObject({ kind: "failed", reason: "as-root" });
  });

  it("is only called a session that is gone when it is about that session", () => {
    expect(refusedToStart(undefined, "session-0")).toMatchObject({ reason: "no-session" });
    expect(refusedToStart("session_held_by_background", "session-0")).toMatchObject({ reason: "no-session" });
    // Starting again from the files would meet the same proxy.
    expect(refusedToStart("proxy_invalid", "session-0")).toMatchObject({ reason: "error", detail: "what it says about it" });
  });

  it("is told in every posture that nobody answers questions while it works", () => {
    for (const posture of ["restricted", "own-copy", "full-access"] as const) {
      const args = claudeCode.argv({ ...launch, posture });
      expect(args[args.indexOf("--permission-prompts") + 1], posture).toBe("none");
    }
  });
});

/** Codex in the middle of a turn. */
const workingCodex = async (posture: AgentLaunch["posture"] = "restricted", resume?: string) => {
  const host = heard();
  const session = codex.open({ ...launch, posture, ...(resume === undefined ? {} : { resume }) }, host.channel, host.observer);
  session.begin();
  const answers: Record<string, unknown> = {
    initialize: {}, "account/read": { account: { type: "chatgpt" } }, [resume === undefined ? "thread/start" : "thread/resume"]: { thread: { id: "thr_1" } }, "turn/start": { turn: { id: "turn_1" } },
  };
  for (const method of Object.keys(answers)) {
    await vi.waitFor(() => { expect(host.sent.some((message) => message.method === method)).toBe(true); });
    session.receive({ id: host.sent.find((message) => message.method === method)?.id, result: answers[method] });
  }
  const ask = async (method: string, params: Record<string, unknown>) => {
    session.receive({ id: "question", method, params: { threadId: "thr_1", turnId: "turn_1", itemId: "item_1", ...params } });
    return vi.waitFor(() => {
      const reply = host.sent.find((message) => message.id === "question");
      expect(reply).toBeDefined();
      return reply?.result;
    });
  };
  return { ...host, session, ask };
};

describe("what Codex asks for", () => {
  it("is put to the person whole, or refused: never a command cut short", async () => {
    const { ask, questions, seen } = await workingCodex();
    const command = `printf '%s' '${"a".repeat(5_000)}'; rm -rf ~/work`;
    expect(await ask("item/commandExecution/requestApproval", { command })).toEqual({ decision: "decline" });
    expect(questions).toEqual([]);
    expect(seen.refused).toBe(1);
  });

  it("names the files it wants to change, and is refused when it names none", async () => {
    const first = await workingCodex();
    first.session.receive({ method: "item/started", params: { threadId: "thr_1", turnId: "turn_1", item: {
      id: "item_1", type: "fileChange", status: "inProgress", changes: [
        { path: "/home/person/.profile", kind: { type: "add" }, diff: "+x" },
        { path: "/copy/notes.txt", kind: { type: "update", move_path: "/home/person/notes.txt" }, diff: "" },
      ],
    } } });
    expect(await first.ask("item/fileChange/requestApproval", {})).toEqual({ decision: "accept" });
    expect(first.questions).toEqual([{ kind: "files", target: "/home/person/.profile, /copy/notes.txt, /home/person/notes.txt" }]);

    const second = await workingCodex();
    expect(await second.ask("item/fileChange/requestApproval", {})).toEqual({ decision: "decline" });
    expect(second.questions).toEqual([]);
  });

  it("is refused from the moment a stop was asked for, also where it needs no answer from the person", async () => {
    const free = await workingCodex("own-copy");
    expect(await free.ask("item/commandExecution/requestApproval", { command: "rm -r build" })).toEqual({ decision: "accept" });
    free.sent.length = 0;
    void free.session.interrupt?.();
    expect(await free.ask("item/commandExecution/requestApproval", { command: "rm -r build" })).toEqual({ decision: "decline" });
    expect(free.questions).toEqual([]);
  });
});

describe("what Codex says besides its answer", () => {
  it("asks the person in words, is answered as nobody's choice, and told to the person", async () => {
    const { ask, seen, session } = await workingCodex("full-access");
    const answer = await ask("item/tool/requestUserInput", { isBlocking: true, questions: [
      { id: "db", header: "Database", question: "Postgres or SQLite?", options: [{ label: "SQLite", description: "one file" }] },
    ] });
    expect(answer).toEqual({ answers: { db: { answers: [expect.stringMatching(/^Nobody can answer/u)] } } });
    expect(seen.wondered).toEqual(["Postgres or SQLite?"]);
    expect(session.outcome()).toBeUndefined();
  });

  it("counts what the thread used, and not again for a thread that was gone back to", async () => {
    const tokens = (session: { receive(message: Record<string, unknown>): void }) => {
      for (const totalTokens of [900, 1_500]) {
        session.receive({ method: "thread/tokenUsage/updated", params: { threadId: "thr_1", turnId: "turn_1", tokenUsage: {
          last: { totalTokens: 600, inputTokens: 500, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0 },
          total: { totalTokens, inputTokens: totalTokens - 200, cachedInputTokens: 50, outputTokens: 200, reasoningOutputTokens: 10 },
        } } });
      }
      session.receive({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: "turn_1", status: "completed" } } });
    };
    const fresh = await workingCodex();
    tokens(fresh.session);
    expect(fresh.session.outcome()).toMatchObject({ kind: "finished", usage: { tokens: 1_500, inputTokens: 1_300, outputTokens: 200 } });
    const again = await workingCodex("restricted", "thr_1");
    tokens(again.session);
    expect(again.session.outcome()).toEqual({ kind: "finished", text: "" });
  });
});

describe("a Codex turn that is stopped", () => {
  it("is over once Codex says so, not when it answers the request", async () => {
    const { sent, session } = await workingCodex();
    let over = false;
    const stopping = session.interrupt?.().then(() => { over = true; });
    const request = sent.at(-1);
    expect(request).toMatchObject({ method: "turn/interrupt", params: { threadId: "thr_1", turnId: "turn_1" } });
    session.receive({ id: request?.id, result: {} });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(over).toBe(false);
    session.receive({ method: "turn/completed", params: { threadId: "thr_1", turn: { id: "turn_1", status: "interrupted" } } });
    await stopping;
    expect(session.outcome()).toMatchObject({ kind: "failed" });
  });

  it("is not waited for when Codex refuses, has gone, or has no turn to end", async () => {
    const refused = await workingCodex();
    const answer = refused.session.interrupt?.();
    refused.session.receive({ id: refused.sent.at(-1)?.id, error: { code: -32600, message: "no active turn to interrupt" } });
    await answer;

    const gone = await workingCodex();
    const waiting = gone.session.interrupt?.();
    gone.session.ended();
    await waiting;

    const host = heard();
    await codex.open(launch, host.channel, host.observer).interrupt?.();
    expect(host.sent).toEqual([]);
  });
});
