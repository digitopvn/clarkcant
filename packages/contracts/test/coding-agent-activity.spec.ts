import { describe, expect, it } from "vitest";

import {
  CODING_AGENT_ACTIVITY_LIMITS, codingAgentActivityEntrySchema, codingAgentRunDetailSchema, codingAgentRunSummarySchema,
  codingAgentRunsResponseSchema,
} from "../src/index.ts";

const at = "2026-12-24T10:00:00.000Z";
const summary = {
  runId: "run_one", taskId: "task_one", conversationId: "conv_one", agent: { runtimeId: "rt_example", name: "Example" },
  mode: "write", posture: "restricted", state: "running", startedAt: at, seq: 0,
};
const tool = { id: "tool:1", position: 1, seq: 2, at, updatedAt: at, kind: "tool", tool: "command", name: "Bash", status: "running" };

describe("what is served about a coding agent's run", () => {
  it("needs nothing the agent may not have reported", () => {
    expect(codingAgentRunSummarySchema.parse(summary)).toEqual(summary);
    expect(codingAgentRunDetailSchema.parse({ run: summary, events: [], cursor: 0, more: false, dropped: 0 }))
      .not.toHaveProperty("plan");
    expect(codingAgentActivityEntrySchema.parse(tool)).toEqual(tool);
  });

  it("takes no field it does not name, such as the agent's own session id or a file's content", () => {
    expect(codingAgentRunSummarySchema.safeParse({ ...summary, nativeSessionId: "session-1" }).success).toBe(false);
    expect(codingAgentActivityEntrySchema.safeParse({ ...tool, diff: "+secret" }).success).toBe(false);
  });

  it("bounds what an entry holds and how much is read at once", () => {
    const message = { id: "message:1", position: 1, seq: 1, at, updatedAt: at, kind: "message", text: "a".repeat(CODING_AGENT_ACTIVITY_LIMITS.message) };
    expect(codingAgentActivityEntrySchema.safeParse(message).success).toBe(true);
    expect(codingAgentActivityEntrySchema.safeParse({ ...message, text: `${message.text}a` }).success).toBe(false);
    expect(codingAgentActivityEntrySchema.safeParse({ ...tool, output: "a".repeat(CODING_AGENT_ACTIVITY_LIMITS.output + 1) }).success).toBe(false);
    expect(codingAgentRunsResponseSchema.safeParse({ runs: Array.from({ length: CODING_AGENT_ACTIVITY_LIMITS.runs + 1 }, () => summary) }).success)
      .toBe(false);
  });
});
