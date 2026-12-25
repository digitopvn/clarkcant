import type { CodingAgentActivityEntry, CodingAgentRunDetail, CodingAgentRunSummary, WorkEntry } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import {
  agentCards, agentKind, agentMark, anyAgentWork, cardColumns, commonProject, elapsed, mergeDetail, runState, waitingOn,
} from "../src/agents/agent-model.ts";

const run = (taskId: string, overrides: Partial<CodingAgentRunSummary> = {}): CodingAgentRunSummary => ({
  runId: `run_${taskId}`,
  taskId,
  conversationId: "conv_a",
  agent: { runtimeId: "rt_claude_code", name: "Claude Code" },
  mode: "write",
  posture: "full-access",
  state: "running",
  startedAt: "2026-01-01T10:00:00.000Z",
  seq: 1,
  ...overrides,
} as CodingAgentRunSummary);

const work = (workId: string, overrides: Partial<WorkEntry> = {}): WorkEntry => ({
  workId, kind: "task", title: `goal of ${workId}`, state: "running", agent: "Claude Code", conversationId: "conv_a",
  startedAt: "2026-01-01T10:00:00.000Z",
  ...overrides,
});

describe("agent cards", () => {
  it("draws one card for each run going on and each piece of work that waits, and none for what ended or is no agent's", () => {
    const cards = agentCards(
      [run("one"), run("old", { state: "succeeded" })],
      [
        work("one", { lastWords: "Reading it." }),
        work("two", { agent: "Codex", state: "queued", waitsFor: "Claude Code" }),
        work("job", { kind: "background" }),
        work("plain", { agent: undefined }),
      ],
    );
    expect(cards.map((card) => [card.workId, card.name, card.state, card.waitsFor, card.said])).toEqual([
      ["one", "Claude Code", "working", undefined, "Reading it."],
      ["two", "Codex", "waiting", "Claude Code", undefined],
    ]);
  });

  it("keeps work the node is starting, and puts writers first, then reviews, then what waits, oldest first", () => {
    const cards = agentCards(
      [
        run("review", { mode: "review", startedAt: "2026-01-01T09:00:00.000Z" }),
        run("later", { startedAt: "2026-01-01T11:00:00.000Z" }),
        run("first"),
      ],
      [work("waits", { state: "queued" }), work("new", { agent: "Codex", startedAt: "2026-01-01T12:00:00.000Z" })],
    );
    expect(cards.map((card) => [card.workId, card.state])).toEqual([
      ["first", "working"], ["later", "working"], ["new", "starting"], ["review", "working"], ["waits", "waiting"],
    ]);
    expect(cardColumns(cards).map((column) => column.length)).toEqual([2, 3]);
  });

  it("names what an agent is doing from the call it has running", () => {
    const current = (tool: "edit" | "read" | "command" | "web"): CodingAgentRunSummary["current"] => ({
      id: "t", tool, name: "n", startedAt: "2026-01-01T10:00:00.000Z",
    });
    expect([
      runState(run("a", { current: current("edit") })),
      runState(run("a", { current: current("read") })),
      runState(run("a", { current: current("command") })),
      runState(run("a", { current: current("web") })),
      runState(run("a", { state: "stop-requested" })),
      runState(run("a", { state: "unknown" })),
    ]).toEqual(["editing", "reading", "command", "working", "stopping", "unknown"]);
  });

  it("names the project only when every run that says one says the same", () => {
    const cards = agentCards([run("a", { project: "shop" }), run("b", { project: "shop" })], [work("c", { state: "queued" })]);
    expect(commonProject(cards)).toBe("shop");
    expect(commonProject(agentCards([run("a", { project: "shop" }), run("b", { project: "blog" })], []))).toBeUndefined();
  });

  it("finds the work that starts once an agent is done, in the same conversation only", () => {
    const waiting = [
      work("x", { agent: "Codex", state: "queued", waitsFor: "Claude Code" }),
      work("y", { agent: "Codex", state: "queued", waitsFor: "Claude Code", conversationId: "conv_b" }),
      work("z", { agent: "Codex" }),
    ];
    expect(waitingOn(waiting, "Claude Code", "conv_a").map((entry) => entry.workId)).toEqual(["x"]);
    expect(anyAgentWork([work("done", { state: "done" })])).toBe(false);
  });

  it("marks the three agents it knows", () => {
    expect([
      agentKind("rt_claude_code"), agentKind("Codex"), agentKind("rt_antigravity"), agentKind("Antigravity"), agentKind("rt_other"),
    ]).toEqual(["claude", "codex", "agy", "agy", "other"]);
    expect([agentMark("claude", "x"), agentMark("codex", "x"), agentMark("agy", "x"), agentMark("other", "Zed")]).toEqual(["cl", "cx", "ag", "ze"]);
  });
});

describe("following a run", () => {
  const entry = (id: string, position: number, textValue: string): CodingAgentActivityEntry => ({
    id, position, seq: position, at: "2026-01-01T10:00:00.000Z", updatedAt: "2026-01-01T10:00:00.000Z", kind: "message", text: textValue,
  });
  const read = (runValue: CodingAgentRunSummary, events: CodingAgentActivityEntry[]): CodingAgentRunDetail =>
    ({ run: runValue, events, cursor: 9, more: false, dropped: 0 });

  it("replaces an entry that changed and keeps the order they first appeared in", () => {
    const first = mergeDetail(undefined, read(run("a"), [entry("one", 1, "a"), entry("two", 2, "b")]));
    const next = mergeDetail(first, read(run("a"), [entry("two", 2, "B"), entry("three", 3, "c")]));
    expect(next.entries.map((one) => (one.kind === "message" ? one.text : ""))).toEqual(["a", "B", "c"]);
  });

  it("starts again when it is another run", () => {
    const first = mergeDetail(undefined, read(run("a"), [entry("one", 1, "a")]));
    expect(mergeDetail(first, read(run("b"), [])).entries).toEqual([]);
  });
});

describe("how long something took", () => {
  it("says seconds under a minute, then minutes, then hours", () => {
    const from = "2026-01-01T10:00:00.000Z";
    expect(elapsed(from, "2026-01-01T10:00:42.000Z", "en")).toBe("42 sec");
    expect(elapsed(from, "2026-01-01T10:06:59.000Z", "en")).toBe("6 min");
    expect(elapsed(from, "2026-01-01T11:05:00.000Z", "en")).toBe("1 hr 5 min");
    expect(elapsed(from, "2026-01-01T09:00:00.000Z", "en")).toBeUndefined();
  });
});
