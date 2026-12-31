import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { conversationIdSchema, type Instant, type TaskFollowUpRequest } from "@clarkcant/contracts";

import {
  addTaskFollowUp, closeDatabase, createConversation, currentSchemaVersion, deleteConversationRows, getConversation, MIGRATIONS, migrate, moveTaskFollowUp,
  openDatabase, openTaskFollowUps, recordedOldestBuild, taskFollowUp, TASK_FOLLOW_UPS_MAX, transaction, type Database,
} from "../src/index.ts";

const at = (minute: number) => `2026-12-24T10:${String(minute).padStart(2, "0")}:00.000Z` as Instant;
const conversationId = conversationIdSchema.parse("conv_1");
const sha = "a".repeat(40);
const request: TaskFollowUpRequest = {
  version: 1, what: "review", goal: "", path: "/work/atlas",
  work: {
    version: 1, messageId: "msg_1", runtimeId: "rt_example" as TaskFollowUpRequest["work"]["runtimeId"], posture: "restricted", head: sha,
    pinnedBranch: { projectId: "proj_1", repositoryId: "b".repeat(64), branch: "clark/x", sourceBranch: "main", sourceHead: sha },
  },
};

let dir: string;
// Version 66 closes the database to older builds on purpose, so the way back is checked up to the step before it.
const beforeClosing = MIGRATIONS.filter(({ version }) => version < 66);
const known57 = MIGRATIONS.filter(({ version }) => version <= 57);
const add = (db: Database, taskId: string, afterTaskId: string, minute = 1) =>
  addTaskFollowUp(db, { taskId, afterTaskId, nodeId: "node_1", conversationId, request, at: at(minute) });

function withConversation(path = ":memory:", steps = MIGRATIONS): Database {
  const db = openDatabase({ path });
  migrate(db, steps);
  createConversation(db, { conversationId, homeNodeId: "node_1" as never, at: at(0) });
  return db;
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "clarkcant-follow-ups-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("a database from before work could wait for other work", () => {
  it("is brought up from a copy with everything it had, and the version before it can still open the result", () => {
    const before = join(dir, "before.sqlite");
    const old = withConversation(before, known57);
    expect(currentSchemaVersion(old)).toBe(57);
    old.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    closeDatabase(old);
    const path = join(dir, "node.sqlite");
    copyFileSync(before, path);

    let db = openDatabase({ path });
    expect(migrate(db, beforeClosing).applied).toEqual([58, 59, 60, 61, 62, 63, 64, 65]);
    expect(getConversation(db, conversationId)).toMatchObject({ conversationId });
    expect(add(db, "task_second", "task_first")).toBe("added");
    closeDatabase(db);

    // Going back to the version before: it opens, and what it deletes leaves nobody's words behind in a table it does not know.
    db = openDatabase({ path });
    expect(migrate(db, known57)).toEqual({ from: 65, to: 65, applied: [] });
    expect(recordedOldestBuild(db)).toBe(57);
    transaction(db, () => { deleteConversationRows(db, conversationId); });
    closeDatabase(db);

    db = openDatabase({ path });
    expect(migrate(db, beforeClosing).applied).toEqual([]);
    expect(taskFollowUp(db, "task_second")).toBeUndefined();
    closeDatabase(db);
  });
});

describe("work that waits for other work", () => {
  let db: Database;
  beforeEach(() => { db = withConversation(); });
  afterEach(() => { closeDatabase(db); });

  it("is kept with exactly what was asked, and once however often it is asked", () => {
    expect(add(db, "task_second", "task_first")).toBe("added");
    expect(add(db, "task_second", "task_first", 2)).toBe("exists");
    expect(taskFollowUp(db, "task_second")).toEqual({
      taskId: "task_second", afterTaskId: "task_first", nodeId: "node_1", conversationId, state: "waiting", request, createdAt: at(1), updatedAt: at(1),
    });
  });

  it("refuses to wait for itself, or for work that waits for it", () => {
    expect(add(db, "task_a", "task_a")).toBe("cycle");
    expect(add(db, "task_b", "task_a")).toBe("added");
    expect(add(db, "task_c", "task_b")).toBe("added");
    expect(add(db, "task_a", "task_c")).toBe("cycle");
    expect(openTaskFollowUps(db, "node_1").map(({ taskId }) => taskId)).toEqual(["task_b", "task_c"]);
  });

  it("keeps only so many waiting, and takes another once one no longer waits", () => {
    for (let index = 0; index < TASK_FOLLOW_UPS_MAX; index += 1) expect(add(db, `task_${String(index)}`, "task_first")).toBe("added");
    expect(add(db, "task_more", "task_first")).toBe("full");
    expect(moveTaskFollowUp(db, "task_0", ["waiting"], "dropped", at(2))).toBe(true);
    expect(add(db, "task_more", "task_first")).toBe("added");
  });

  it("lets one decision about it stand, whatever comes after", () => {
    add(db, "task_second", "task_first");
    expect(moveTaskFollowUp(db, "task_second", ["waiting"], "held", at(2), "failed")).toBe(true);
    expect(moveTaskFollowUp(db, "task_second", ["waiting"], "started", at(3))).toBe(false);
    expect(taskFollowUp(db, "task_second")).toMatchObject({ state: "held", reason: "failed", updatedAt: at(2) });
    expect(moveTaskFollowUp(db, "task_second", ["waiting", "held"], "started", at(4))).toBe(true);
    expect(taskFollowUp(db, "task_second")).not.toHaveProperty("reason");
    expect(moveTaskFollowUp(db, "task_second", ["waiting", "held"], "dropped", at(5))).toBe(false);
    expect(openTaskFollowUps(db, "node_1")).toEqual([]);
  });

  it("leaves out one whose request cannot be read, rather than starting something else", () => {
    add(db, "task_second", "task_first");
    db.prepare("UPDATE task_follow_ups SET request = '{\"version\":2}' WHERE task_id = 'task_second'").run();
    expect(taskFollowUp(db, "task_second")).toBeUndefined();
    expect(openTaskFollowUps(db, "node_1")).toEqual([]);
  });
});
