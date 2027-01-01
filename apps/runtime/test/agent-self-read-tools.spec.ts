import { describe, expect, it } from "vitest";

import { guardToolResult } from "../../../packages/pi-adapter/src/tool-result-guard.ts";
import { createAskUserTool } from "../src/ask-user-question.ts";
import { toolFailure } from "../src/tool-outcome.ts";

const deps = { now: () => "2026-09-19T01:00:00.000Z" as never, newId: (prefix: string) => `${prefix}_1` };

describe("the one asking tool", () => {
  it("raises a confirmation, and a choice when no kind is named", async () => {
    const tool = createAskUserTool(deps);
    const confirm = await tool.execute({ question: "Continue?", kind: "confirm" });
    expect(confirm.hostCard).toMatchObject({ type: "question-card", questionType: "confirm" });
    const choice = await tool.execute({ question: "Which?", options: [{ label: "a" }, { label: "b" }] });
    expect(choice.hostCard).toMatchObject({ type: "question-card", questionType: "single-choice" });
  });

  it("refuses a secret with a code and the tool to use instead", async () => {
    const refused = await createAskUserTool(deps).execute({ question: "What is your password?", kind: "text" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("code=SECRET_REQUEST retryable=false nextAction=use request_secret");
  });
});

describe("a failed call stays failed through the result guard", () => {
  it("keeps isError when the result is withheld", async () => {
    const tool = guardToolResult(
      {
        name: "x", label: "x", description: "x", parameters: {},
        execute: async () => toolFailure({ code: "X", message: "secret", retryable: false, nextAction: "stop" }),
      },
      () => ({ withheld: true, text: "withheld" }),
    );
    expect(await tool.execute({})).toEqual({ text: "withheld", isError: true });
  });
});
