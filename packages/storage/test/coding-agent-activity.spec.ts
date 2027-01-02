import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";

import {
  closeDatabase, codingAgentEntriesAfter, codingAgentProgress, endCodingAgentRun, latestCodingAgentEntry, migrate,
  openCodingAgentRun, openDatabase, recentCodingAgentRuns, saveCodingAgentEntry, saveCodingAgentSnapshot, type Database,
} from "../src/index.ts";
import { MIGRATIONS } from "../src/migrate.ts";

let db: Database;
const at = (minute: number) => `2026-12-24T10:${String(minute).padStart(2, "0")}:00.000Z` as Instant;

function open(runId: string, minute = 1, overrides: Partial<Parameters<typeof openCodingAgentRun>[1]> = {}): void {
  openCodingAgentRun(db, {
    runId, taskId: `task_${runId}`, nodeId: "node_1", conversationId: "conv_1", runtimeId: "rt_example", runtimeName: "Example",
    posture: "restricted", checkoutTaskId: `task_${runId}`, startedAt: at(minute), ...overrides,
  });
}

const entry = (runId: string, entryId: string, document: Record<string, unknown>, keep = 100, kind: "message" | "tool" = "tool"): void => {
  saveCodingAgentEntry(db, runId, { entryId, kind, document: JSON.stringify(document) }, keep);
};
const read = (runId: string, after = 0) => codingAgentEntriesAfter(db, runId, after, 100).map(({ entryId, position, seq }) => [entryId, position, seq]);

beforeEach(() => {
  db = openDatabase({ path: ":memory:" });
  migrate(db);
});
afterEach(() => { closeDatabase(db); });

describe("what a coding agent's run reported", () => {
  it("keeps each entry in its place and reads it again once it changed", () => {
    open("a");
    entry("a", "tool:1", { status: "running" });
    entry("a", "message:1", { text: "working" }, 100, "message");
    expect(read("a")).toEqual([["tool:1", 1, 1], ["message:1", 2, 2]]);
    entry("a", "tool:1", { status: "ok" });
    // The same again is not a change.
    entry("a", "tool:1", { status: "ok" });
    expect(read("a")).toEqual([["message:1", 2, 2], ["tool:1", 1, 3]]);
    expect(read("a", 2)).toEqual([["tool:1", 1, 3]]);
    expect(codingAgentProgress(db, "a")).toEqual({ seq: 3, dropped: 0 });
  });

  it("finds the latest message and the latest call still running", () => {
    open("a");
    entry("a", "tool:1", { status: "running" });
    entry("a", "tool:2", { status: "running" });
    entry("a", "message:1", { text: "one" }, 100, "message");
    entry("a", "tool:2", { status: "ok" });
    expect(latestCodingAgentEntry(db, "a", "running-tool")?.entryId).toBe("tool:1");
    expect(latestCodingAgentEntry(db, "a", "message")?.entryId).toBe("message:1");
    expect(latestCodingAgentEntry(db, "b", "message")).toBeUndefined();
  });

  it("keeps only so many, and says how many are gone", () => {
    open("a");
    for (const n of [1, 2, 3, 4, 5]) entry("a", `tool:${String(n)}`, { n }, 3);
    expect(read("a").map(([id]) => id)).toEqual(["tool:3", "tool:4", "tool:5"]);
    expect(codingAgentProgress(db, "a").dropped).toBe(2);
  });

  it("keeps the latest plan and changed files whole, and moves the cursor when one changes", () => {
    open("a");
    saveCodingAgentSnapshot(db, "a", "plan", "{\"steps\":[]}");
    saveCodingAgentSnapshot(db, "a", "plan", "{\"steps\":[]}");
    saveCodingAgentSnapshot(db, "a", "changes", "{\"files\":[]}");
    saveCodingAgentSnapshot(db, "a", "plan", "{\"steps\":[1]}");
    expect(codingAgentProgress(db, "a")).toEqual({ seq: 3, dropped: 0, plan: "{\"steps\":[1]}", changes: "{\"files\":[]}" });
  });

  it("goes with its run when the run is deleted", () => {
    open("a");
    open("b");
    for (const run of ["a", "b"]) {
      entry(run, "tool:1", { run });
      saveCodingAgentSnapshot(db, run, "plan", "{}");
    }
    db.prepare("DELETE FROM coding_agent_runs WHERE run_id = ?").run("a");
    expect(read("a")).toEqual([]);
    expect(codingAgentProgress(db, "a")).toEqual({ seq: 0, dropped: 0 });
    expect(read("b")).toHaveLength(1);
    expect(codingAgentProgress(db, "b").plan).toBe("{}");
  });

  it("is added to a database that already holds runs, which have nothing reported", () => {
    db = openDatabase({ path: ":memory:" });
    migrate(db, MIGRATIONS.filter(({ version }) => version < 59));
    open("earlier");
    expect(migrate(db).applied).toEqual([59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71]);
    expect(recentCodingAgentRuns(db, "node_1", { limit: 10 }).map(({ runId }) => runId)).toEqual(["earlier"]);
    expect(read("earlier")).toEqual([]);
  });

  it("lists this node's open runs first, then the latest that ended", () => {
    open("old", 1);
    open("new", 2);
    open("running", 3);
    open("elsewhere", 4, { nodeId: "node_2" });
    open("other", 5, { conversationId: "conv_2" });
    endCodingAgentRun(db, "new", "succeeded", at(6));
    endCodingAgentRun(db, "old", "failed", at(7));
    const ids = (filter: Parameters<typeof recentCodingAgentRuns>[2]) => recentCodingAgentRuns(db, "node_1", filter).map(({ runId }) => runId);
    expect(ids({ limit: 10 })).toEqual(["other", "running", "old", "new"]);
    expect(ids({ conversationId: "conv_1", limit: 2 })).toEqual(["running", "old"]);
  });
});
