import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { claudeCode } from "../src/coding-agents/claude-code.ts";
import { codex } from "../src/coding-agents/codex.ts";
import type { AgentLaunch, AgentQuestion } from "../src/coding-agents/protocol.ts";

/** What each adapter makes of its agent's messages, without a process: the host's side of the conversation only. */
const launch: AgentLaunch = { cwd: "/copy", prompt: "fix it", posture: "restricted", mode: "write", sessionId: "session-1" };

function heard() {
  const sent: Record<string, unknown>[] = [];
  const questions: AgentQuestion[] = [];
  const seen = { finished: false, refused: 0 };
  return {
    sent, questions, seen,
    channel: { send: (message: Record<string, unknown>) => { sent.push(message); }, finish: () => { seen.finished = true; } },
    observer: {
      session: () => undefined, said: () => undefined, refused: () => { seen.refused += 1; },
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

describe("what Codex asks for", () => {
  const working = async () => {
    const host = heard();
    const session = codex.open(launch, host.channel, host.observer);
    session.begin();
    const answers: Record<string, unknown> = {
      initialize: {}, "account/read": { account: { type: "chatgpt" } }, "thread/start": { thread: { id: "thr_1" } }, "turn/start": { turn: { id: "turn_1" } },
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

  it("is put to the person whole, or refused: never a command cut short", async () => {
    const { ask, questions, seen } = await working();
    const command = `printf '%s' '${"a".repeat(5_000)}'; rm -rf ~/work`;
    expect(await ask("item/commandExecution/requestApproval", { command })).toEqual({ decision: "decline" });
    expect(questions).toEqual([]);
    expect(seen.refused).toBe(1);
  });

  it("names the files it wants to change, and is refused when it names none", async () => {
    const first = await working();
    first.session.receive({ method: "item/started", params: { threadId: "thr_1", turnId: "turn_1", item: {
      id: "item_1", type: "fileChange", status: "inProgress", changes: [
        { path: "/home/person/.profile", kind: { type: "add" }, diff: "+x" },
        { path: "/copy/notes.txt", kind: { type: "update", move_path: "/home/person/notes.txt" }, diff: "" },
      ],
    } } });
    expect(await first.ask("item/fileChange/requestApproval", {})).toEqual({ decision: "accept" });
    expect(first.questions).toEqual([{ kind: "files", target: "/home/person/.profile, /copy/notes.txt, /home/person/notes.txt" }]);

    const second = await working();
    expect(await second.ask("item/fileChange/requestApproval", {})).toEqual({ decision: "decline" });
    expect(second.questions).toEqual([]);
  });
});
