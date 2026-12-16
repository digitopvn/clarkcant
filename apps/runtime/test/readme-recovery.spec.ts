import { createHash } from "node:crypto";

import { digestSchema, nowInstant, type EffectRecord } from "@clarkcant/contracts";
import { CONTROLLED_CODE_TASK } from "@clarkcant/project-work";
import {
  closeDatabase, conversationHasUnsettledWork, createConversation, deleteConversationRows, effectsForTask, migrate,
  oneRow, openDatabase, transaction, upsertEffect, upsertTask, type Database,
} from "@clarkcant/storage";
import { afterEach, beforeEach, expect, it } from "vitest";

import { readReadmeRecovery, recordReadmeRecovery } from "../src/readme-recovery.ts";

const original = {
  before: "\uFEFF# Bản gốc\r\n\r\nPrivate project notes.\r\n",
  recoveryDigest: digestSchema.parse("sha256:" + "b".repeat(64)),
};
let db: Database;
beforeEach(() => {
  db = openDatabase({ path: ":memory:" });
  migrate(db);
});
afterEach(() => closeDatabase(db));

function draft(id: string) {
  const at = nowInstant();
  const taskId = `task_${id}`;
  const conversationId = `conv_${id}`;
  createConversation(db, { conversationId, homeNodeId: "node_1", at });
  upsertTask(db, {
    taskId, conversationId, homeNodeId: "node_1", executionNodeId: "node_1",
    state: "succeeded", revision: 4, goal: "Add images", createdAt: at, updatedAt: at,
  });
  const effect: EffectRecord = {
    effectId: `eff_${id}`, taskId, runId: `run_${id}`, executorNodeId: "node_1",
    category: "local-write", capabilityRef: CONTROLLED_CODE_TASK.ref, intent: "Add images",
    operationDigest: "sha256:" + "a".repeat(64), externalSupportsDedup: false,
    state: "submitted", preparedAt: at, submittedAt: at, submitAttempts: 1,
  };
  return { effect, taskId, conversationId };
}

function submit(effect: EffectRecord) {
  transaction(db, () => {
    upsertEffect(db, effect);
    recordReadmeRecovery(db, effect, original);
  });
}

it("saves exact original bytes privately and rolls back a conflicting Apply", () => {
  const { effect, taskId } = draft("one");
  expect(() => recordReadmeRecovery(db, effect, original)).toThrow("Apply transaction");
  submit(effect);
  expect(() => submit({ ...effect, effectId: "eff_next" })).toThrow();
  expect(effectsForTask(db, taskId)).toEqual([effect]);
  expect(readReadmeRecovery(db, taskId)).toEqual({
    ...original, runId: effect.runId, effectId: effect.effectId, operationDigest: effect.operationDigest,
  });
});

it("refuses malformed data, changed content and an original moved to a different task", () => {
  const { effect, taskId } = draft("one");
  submit(effect);
  const row = oneRow<{ document_id: string; body: string; etag: string }>(db,
    "SELECT document_id, body, etag FROM conditional_documents")!;
  const other = draft("two");
  submit(other.effect);
  db.prepare("UPDATE conditional_documents SET body = ?, etag = ? WHERE document_id <> ?")
    .run(row.body, row.etag, row.document_id);
  expect(readReadmeRecovery(db, other.taskId)).toBeUndefined();
  db.prepare("UPDATE conditional_documents SET body = ? WHERE document_id = ?")
    .run(row.body.replace("Private", "Altered"), row.document_id);
  expect(readReadmeRecovery(db, taskId)).toBeUndefined();
  for (const body of ["{", row.body.replace('"version":1', '"version":2')]) {
    db.prepare("UPDATE conditional_documents SET body = ?, etag = ? WHERE document_id = ?")
      .run(body, createHash("sha256").update(body).digest("hex"), row.document_id);
    expect(readReadmeRecovery(db, taskId)).toBeUndefined();
  }
});

it.each(["effect_id", "run_id", "operation_digest"])("refuses a changed Apply %s", (column) => {
  const { effect, taskId } = draft("one");
  submit(effect);
  db.prepare(`UPDATE effects SET ${column} = ?`).run("changed");
  expect(readReadmeRecovery(db, taskId)).toBeUndefined();
});

it("deletes only the original belonging to the removed conversation", () => {
  const removed = draft("one");
  const kept = draft("one_more");
  for (const { effect } of [removed, kept]) {
    submit(effect);
    upsertEffect(db, { ...effect, state: "confirmed" });
  }
  transaction(db, () => deleteConversationRows(db, removed.conversationId));
  expect(db.prepare("SELECT document_id FROM conditional_documents").all()).toHaveLength(1);
  expect(readReadmeRecovery(db, removed.taskId)).toBeUndefined();
  expect(readReadmeRecovery(db, kept.taskId)).toMatchObject(original);
});

it("keeps a completed task's conversation while a later write has an unknown outcome", () => {
  const { effect, conversationId } = draft("one");
  upsertEffect(db, { ...effect, state: "unknown" });
  expect(conversationHasUnsettledWork(db, conversationId)).toBe(true);
  expect(() => transaction(db, () => deleteConversationRows(db, conversationId))).toThrow("unsettled work");
  upsertEffect(db, { ...effect, state: "failed" });
  expect(conversationHasUnsettledWork(db, conversationId)).toBe(false);
});
