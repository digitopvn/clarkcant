import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";

import {
  abandonCodingAgentRuns, closeDatabase, codingAgentRun, codingAgentRunForTask, codingAgentRunsFor, endCodingAgentRun, migrate,
  noteCodingAgentRun, openCodingAgentRun, openDatabase, type Database,
} from "../src/index.ts";
import { MIGRATIONS } from "../src/migrate.ts";

let db: Database;
const at = (minute: number) => `2026-12-23T10:${String(minute).padStart(2, "0")}:00.000Z` as Instant;

function open(runId: string, overrides: Partial<Parameters<typeof openCodingAgentRun>[1]> = {}): void {
  openCodingAgentRun(db, {
    runId, taskId: `task_${runId}`, nodeId: "node_1", conversationId: "conv_1", runtimeId: "rt_example", runtimeName: "Example",
    posture: "restricted", checkoutTaskId: `task_${runId}`, startedAt: at(1), ...overrides,
  });
}

beforeEach(() => {
  db = openDatabase({ path: ":memory:" });
  migrate(db);
});
afterEach(() => { closeDatabase(db); });

describe("runs of installed coding agents", () => {
  it("keeps the runs a database already had, and what holds for them, when a run may also work freely in its copy", () => {
    db = openDatabase({ path: ":memory:" });
    migrate(db, MIGRATIONS.filter(({ version }) => version <= 51));
    open("ended", { posture: "full-access", nativeSessionId: "session-1", runtimeVersion: "2.1.0" });
    endCodingAgentRun(db, "ended", "succeeded", at(2));
    open("still-open", { checkoutTaskId: "task_copy" });
    const before = ["ended", "still-open"].map((runId) => codingAgentRun(db, runId));
    expect(() => { open("free", { posture: "own-copy" }); }).toThrow(/CHECK/u);

    expect(migrate(db).applied).toContain(52);
    expect(["ended", "still-open"].map((runId) => codingAgentRun(db, runId))).toEqual(before);
    open("free", { posture: "own-copy" });
    expect(codingAgentRun(db, "free")?.posture).toBe("own-copy");
    expect(() => { open("second", { checkoutTaskId: "task_copy" }); }).toThrow(/UNIQUE/u);
    expect(() => { open("wrong", { posture: "everything" as "restricted" }); }).toThrow(/CHECK/u);
  });

  it("lets one open run have a working copy, and the next one only after it ended", () => {
    open("a", { checkoutTaskId: "task_copy" });
    expect(() => { open("b", { checkoutTaskId: "task_copy" }); }).toThrow(/UNIQUE/u);
    // Another node's working copy of the same name is another working copy.
    open("c", { checkoutTaskId: "task_copy", nodeId: "node_2" });
    endCodingAgentRun(db, "a", "succeeded", at(2));
    open("d", { checkoutTaskId: "task_copy" });
    expect(codingAgentRun(db, "d")?.state).toBe("starting");
  });

  it("keeps what an ended run was, whatever arrives after it", () => {
    open("a");
    noteCodingAgentRun(db, "a", { state: "running", nativeSessionId: "session-1", runtimeVersion: "2.0.0" });
    noteCodingAgentRun(db, "a", { state: "stop-requested" });
    expect(codingAgentRun(db, "a")).toMatchObject({ state: "stop-requested", nativeSessionId: "session-1", runtimeVersion: "2.0.0" });
    endCodingAgentRun(db, "a", "stopped", at(2));
    endCodingAgentRun(db, "a", "succeeded", at(3));
    noteCodingAgentRun(db, "a", { state: "running", nativeSessionId: "session-2" });
    expect(codingAgentRun(db, "a")).toMatchObject({ state: "stopped", endedAt: at(2), nativeSessionId: "session-1" });
  });

  it("writes down as unknown only the runs this node left open", () => {
    open("a");
    open("b");
    open("c", { nodeId: "node_2" });
    endCodingAgentRun(db, "a", "succeeded", at(2));
    expect(abandonCodingAgentRuns(db, "node_1", at(3))).toBe(1);
    expect(["a", "b", "c"].map((id) => codingAgentRun(db, id)?.state)).toEqual(["succeeded", "unknown", "starting"]);
    expect(abandonCodingAgentRuns(db, "node_1", at(4))).toBe(0);
  });

  it("reads a conversation's runs newest first, and refuses a posture it does not know", () => {
    open("a");
    open("b", { startedAt: at(5) });
    open("c", { conversationId: "conv_2", startedAt: at(6) });
    expect(codingAgentRunsFor(db, "conv_1").map(({ runId }) => runId)).toEqual(["b", "a"]);
    expect(codingAgentRunsFor(db, "conv_1", 1)).toHaveLength(1);
    expect(codingAgentRunForTask(db, "task_a")?.runId).toBe("a");
    expect(() => { open("d", { posture: "everything" as never }); }).toThrow(/CHECK/u);
  });
});
