import { describe, expect, it, vi } from "vitest";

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
