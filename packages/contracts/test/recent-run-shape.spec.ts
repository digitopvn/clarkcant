import { describe, expect, it } from "vitest";

import { RecentRunShape } from "../src/api/shapes.ts";
import { intentRunStateSchema } from "../src/signals.ts";

describe("the published shape of an automation's run", () => {
  it("accepts every state a run can be stored in", () => {
    const run = { runId: "run_1", intentId: "intent_1", signalId: "sig_1", taskId: "task_1", createdAt: "2026-10-05T08:00:00.000Z", updatedAt: "2026-10-05T08:00:00.000Z" };
    for (const state of intentRunStateSchema.options) {
      expect(RecentRunShape.safeParse({ ...run, state }).success, state).toBe(true);
    }
  });
});
