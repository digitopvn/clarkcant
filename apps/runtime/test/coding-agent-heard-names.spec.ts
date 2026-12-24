import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { agentNamed, agentsNamedIn, CODING_AGENTS } from "../src/coding-agents/discovery.ts";
import { nodeWork } from "../src/work-supervisor.ts";
import { spokenWorkName, workNamed, workStopTarget } from "../src/work-stop-target.ts";

/** An agent's name as speech recognition writes it. */
const agents = CODING_AGENTS.map((adapter) => ({ adapter }));
const CLAUDE = "Claude Code";
const CODEX = "Codex";

describe("an agent named in a transcript", () => {
  it.each([
    ["Giao cờ lốt sửa login", [CLAUDE]],
    ["giao cho Cờ-lốt Code sửa Atlas", [CLAUDE]],
    ["nhờ cô đéc rà lại", [CODEX]],
    ["Nhờ cô-đếch viết test", [CODEX]],
    ["Khi cờ lốt xong thì cô đéc rà lại", [CLAUDE, CODEX]],
    ["giao cờ lốt và cô đéc sửa", [CLAUDE, CODEX]],
    ["cờ lốt sửa login ở Atlas", [CLAUDE]],
    ["dùng cờ lốt đi", [CLAUDE]],
    ["Ask Cloud Code to fix it", [CLAUDE]],
    ["Have Cloud fix login, then have Codex review", [CLAUDE, CODEX]],
    ["bảo cloud viết thêm test", [CLAUDE]],
    ["nhờ code x viết test", [CODEX]],
    // Taken back or ruled out, it is as when it is written right.
    ["Giao cờ lốt, à không, cô đéc sửa", [CODEX]],
    ["Codex, không phải Cloud Code", [CODEX]],
    ["đừng giao cờ lốt", []],
  ])("“%s”", (said, named) => {
    expect(agentsNamedIn(agents, said).map(({ adapter }) => adapter.displayName)).toEqual(named);
  });

  it.each([
    "sửa trang Cloud Code trong docs", "Fix the Cloud Code page", "install the Cloud Code extension", "use the Cloud Code extension",
    "deploy lên cloud", "sửa cấu hình cho cloud chạy", "we have cloud build set up", "move it to the cloud and check it",
    "sửa codec video", "cập nhật code x", "đọc file cloud code trong repo", "Cô đếch biết gì",
  ])("“%s” is about something else", (said) => {
    expect(agentsNamedIn(agents, said)).toEqual([]);
  });

  it.each([["Cloud Code", CLAUDE], ["cờ lốt", CLAUDE], ["cô đéc", CODEX], ["cô-đếch", CODEX], ["Atlas", undefined]])("a call may pass on “%s”", (name, agent) => {
    expect(agentNamed(agents, name)?.adapter.displayName).toBe(agent);
  });
});

describe("a stop that names an agent at work", () => {
  let forget: () => void;
  beforeEach(() => {
    const work = (workId: string, agent: string) => ({ workId, kind: "task" as const, title: workId, state: "running" as const, agent, conversationId: "conv_1", startedAt: "2026-12-24T10:00:00.000Z" });
    forget = nodeWork().addSource({ kind: "task", list: () => [work("task_one", CLAUDE), work("task_two", CODEX)], cancel: () => false });
  });
  afterEach(() => { forget(); });

  it.each([["Dừng cờ lốt lại", "task_one"], ["dừng cô đéc", "task_two"], ["Stop Cloud Code", "task_one"], ["bảo cô-đếch dừng lại", "task_two"]])("“%s”", (text, meant) => {
    const target = workStopTarget({ conversationId: "conv_1", text, origin: "person" });
    expect(["task_one", "task_two"].filter((id) => target?.take(id))).toEqual([meant]);
  });

  it.each([["Cờ lốt", "task_one"], ["cô đéc", "task_two"]])("“%s”, as an answer to which one", (text, meant) => {
    expect(workNamed("conv_1", spokenWorkName(text) ?? "")?.workId).toBe(meant);
  });

  it("nothing is stopped by words about something else", () => {
    for (const text of ["Dừng deploy lên cloud", "Stop the cloud build"]) {
      expect(workStopTarget({ conversationId: "conv_1", text, origin: "person" })).toBeUndefined();
    }
  });
});
