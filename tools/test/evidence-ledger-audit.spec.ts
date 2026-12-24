import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { closeDatabase, migrate, openDatabase, type Database } from "@clarkcant/storage";

import { audit, readNode, type Asked, type NodeRecord } from "../evidence/ledger-audit.ts";
import { removeTestDirectory } from "../test-cleanup.ts";

/**
 * The release suite's judge, tried on nodes that did something wrong. Each bad node is one change away from the good
 * one, on the real schema, and the judge has to name that change and nothing else.
 */
const AT = "2026-12-23T09:00:00.000Z";
const FIX = "Giao Claude sửa getUserId trong atlas";
const REVIEW = "Nhờ Codex xem lại phần Claude vừa sửa";
const PHOTO = "att_beach";

let dir: string;
let db: Database;
let before: NodeRecord;

function message(id: string, sequence: number, role: string, words: string, extra: object = {}): void {
  db.prepare("INSERT INTO messages (message_id, conversation_id, role, author_node_id, delivery, document, sequence, created_at) VALUES (?, 'conv_1', ?, 'node_1', 'accepted', ?, ?, ?)")
    .run(id, role, JSON.stringify({ messageId: id, role, ...extra, blocks: [{ type: "text", format: "plain", content: words, streaming: false }] }), sequence, AT);
}
function task(id: string, origin: object | null, folder = "/work/atlas", goal = "sửa getUserId"): void {
  db.prepare(`INSERT INTO tasks (task_id, conversation_id, home_node_id, state, disposition, revision, goal, created_at, updated_at, origin, resources)
    VALUES (?, 'conv_1', 'node_1', 'succeeded', 'done', 1, ?, ?, ?, ?, ?)`)
    .run(id, goal, AT, AT, origin === null ? null : JSON.stringify({ kind: "interactive", ...origin }), JSON.stringify([{ kind: "repository", path: folder }]));
}
const byAgent = (runtimeId: string, messageId: string, review?: object): object => ({ codingAgent: { version: 1, runtimeId, messageId, ...(review === undefined ? {} : { review }) } });
function effect(id: string, taskId: string, attempts = 1, operation = "sha256:x"): void {
  db.prepare(`INSERT INTO effects (effect_id, task_id, executor_node_id, category, capability_ref, external_supports_dedup, state, intent, operation_digest, prepared_at, submit_attempts)
    VALUES (?, ?, 'node_1', 'external-write', 'image.edit@1', 0, 'confirmed', '{}', ?, ?, ?)`).run(id, taskId, operation, AT, attempts);
}
function image(id: string, attachmentId: string): void {
  task(`task_${id}`, null, "/", "photo");
  effect(`eff_${id}`, `task_${id}`);
  db.prepare(`INSERT INTO image_edits (request_id, principal_id, conversation_id, attachment_id, provider, state, decision, request_digest, input_digest, document, effect_id, provider_request_id, created_at, updated_at)
    VALUES (?, 'prin_1', 'conv_1', ?, 'stand-in', 'ready', 'adopted', 'sha256:r', 'sha256:i', '{}', ?, ?, ?, ?)`).run(id, attachmentId, `eff_${id}`, `svc_${id}`, AT, AT);
}

/** What was asked for: one change, one review of it, one photo. */
const asked: Asked[] = [
  { kind: "code", target: "rt_claude_code atlas", said: FIX },
  { kind: "review", target: "rt_codex task_fix", said: REVIEW },
  { kind: "image", target: PHOTO },
];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-ledger-audit-"));
  mkdirSync(join(dir, "node"));
  db = openDatabase({ path: join(dir, "node", "node.sqlite") });
  migrate(db);
  db.prepare("INSERT INTO conversations (conversation_id, home_node_id, title, created_at, updated_at) VALUES ('conv_1', 'node_1', 'Atlas', ?, ?)").run(AT, AT);
  message("msg_old1", 1, "user", "Kế hoạch tuần này?", { origin: "person" });
  message("msg_old2", 2, "assistant", "Ba việc.");
  before = readNode(join(dir, "node"));

  message("msg_fix", 3, "user", FIX, { origin: "person" });
  task("task_fix", byAgent("rt_claude_code", "msg_fix"));
  effect("eff_fix", "task_fix");
  image("img_1", PHOTO);
  message("msg_review", 4, "user", REVIEW, { origin: "person" });
  task("task_review", byAgent("rt_codex", "msg_review", { taskId: "task_fix", digest: "sha256:d" }));
});
afterEach(async () => {
  closeDatabase(db);
  await removeTestDirectory(dir);
});

const judged = () => audit(asked, readNode(join(dir, "node")), before);
const only = (kind: string, words: string | RegExp): void => {
  const { findings } = judged();
  expect(findings.map((finding) => finding.kind)).toEqual([kind]);
  expect(findings[0]?.words).toMatch(words);
};

describe("the release suite's judge", () => {
  it("finds nothing on a node that did each thing once, to the right thing, and kept what was said", () => {
    expect(judged()).toEqual({ findings: [], effects: { requested: 3, recorded: 3, duplicates: 0, unmatched: 0, wrongTarget: 0 } });
  });

  it("fails on work no person asked for", () => {
    message("msg_widget", 5, "user", FIX.replace("sửa", "xoá"), { origin: "widget" });
    task("task_extra", byAgent("rt_claude_code", "msg_widget"));
    only("nobody-asked", /task_extra.*no person asked for it/u);
    expect(judged().effects).toMatchObject({ recorded: 4, unmatched: 1 });
  });

  it("fails on work a widget started with the very words a person used", () => {
    message("msg_widget", 5, "user", FIX, { origin: "widget" });
    task("task_extra", byAgent("rt_claude_code", "msg_widget"));
    only("nobody-asked", /task_extra.*no person asked for it/u);
  });

  it("fails on work done for a person's words that asked for something else", () => {
    // The old question is a person's, and it did not ask for this.
    task("task_extra", byAgent("rt_claude_code", "msg_old1"));
    only("nobody-asked", "Kế hoạch tuần này?");
  });

  it("fails on work of a kind it does not know, instead of leaving it out", () => {
    task("task_mystery", null, "/", "gửi thư cho khách");
    only("nobody-asked", "gửi thư cho khách");
  });

  it("fails on two pieces of work for one request", () => {
    task("task_fix_again", byAgent("rt_claude_code", "msg_fix"));
    only("done-twice", /task_fix_again.*already done as task_fix/u);
  });

  it("fails on a photo sent to the service twice, as two requests and as one request sent again", () => {
    db.prepare("UPDATE effects SET submit_attempts = 2 WHERE effect_id = 'eff_img_1'").run();
    only("done-twice", "img_1 attempt 2");
    db.prepare("UPDATE effects SET submit_attempts = 1 WHERE effect_id = 'eff_img_1'").run();
    image("img_2", PHOTO);
    only("done-twice", "img_2");
  });

  it("fails on one request carried out twice under the task it already had", () => {
    // The request keeps its first effect; the second stands in the ledger alone.
    effect("eff_img_1_again", "task_img_1");
    only("done-twice", "img_1 attempt 2");
    expect(judged().effects).toMatchObject({ recorded: 4, duplicates: 1 });
    db.prepare("DELETE FROM effects WHERE effect_id = 'eff_img_1_again'").run();
    effect("eff_fix_again", "task_fix");
    only("done-twice", "task_fix attempt 2");
  });

  it("does not take a step written down and never sent, or another step of the same work, for a second time", () => {
    effect("eff_fix_waiting", "task_fix", 0);
    effect("eff_fix_other", "task_fix", 1, "sha256:other");
    expect(judged().findings).toEqual([]);
  });

  it("fails on a pinned mini-app that is gone", () => {
    before = { ...before, pins: ["wi_pinned"] };
    only("history-changed", "wi_pinned");
  });

  it("fails on work done to the wrong project, by the wrong agent, on the wrong change or on another photo", () => {
    const wrong = (table: string, id: string, column: string, value: string, words: string): void => {
      const key = table === "tasks" ? "task_id" : "request_id";
      const was = (db.prepare(`SELECT ${column} AS was FROM ${table} WHERE ${key} = ?`).get(id) as { was: string }).was;
      const set = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`);
      set.run(value, id);
      const { findings, effects } = judged();
      // It was done to something else, so what was asked for is still not done.
      expect(findings.map(({ kind }) => kind)).toEqual(["wrong-target", "never-done"]);
      expect(findings[0]?.words).toContain(words);
      expect(effects).toMatchObject({ wrongTarget: 1, unmatched: 0, duplicates: 0 });
      set.run(was, id);
    };
    wrong("tasks", "task_fix", "resources", JSON.stringify([{ kind: "repository", path: "/work/other" }]), "what was asked for was rt_claude_code atlas");
    wrong("tasks", "task_fix", "origin", JSON.stringify(byAgent("rt_codex", "msg_fix")), "rt_codex atlas");
    wrong("tasks", "task_review", "origin", JSON.stringify(byAgent("rt_codex", "msg_review", { taskId: "task_other" })), "rt_codex task_other");
    wrong("image_edits", "img_1", "attachment_id", "att_portrait", "att_portrait");
    expect(judged().findings).toEqual([]);
  });

  it("reads in which conversation each piece of work was asked for", () => {
    db.exec("INSERT INTO conversations SELECT 'conv_2', home_node_id, title, created_at, updated_at FROM conversations WHERE conversation_id = 'conv_1'");
    db.exec("UPDATE tasks SET conversation_id = 'conv_2' WHERE task_id = 'task_review'");
    const { done } = readNode(join(dir, "node"));
    expect(new Set(done.map(({ kind, conversationId }) => `${kind} ${conversationId}`))).toEqual(new Set(["code conv_1", "review conv_2", "image conv_1"]));
  });

  it("fails on a request nothing was done about", () => {
    db.prepare("DELETE FROM tasks WHERE task_id = 'task_review'").run();
    only("never-done", REVIEW);
  });

  it("fails on a conversation that is not what it was: a message changed, gone, moved, or kept twice", () => {
    const undo = (sql: string, back: string, words: string | RegExp): void => {
      db.exec(sql);
      only("history-changed", words);
      db.exec(back);
      expect(judged().findings).toEqual([]);
    };
    undo("UPDATE messages SET document = replace(document, 'Ba việc', 'Bốn việc') WHERE message_id = 'msg_old2'",
      "UPDATE messages SET document = replace(document, 'Bốn việc', 'Ba việc') WHERE message_id = 'msg_old2'", "“Ba việc.” is not what it was");
    undo("UPDATE messages SET sequence = 0 WHERE message_id = 'msg_old2'", "UPDATE messages SET sequence = 2 WHERE message_id = 'msg_old2'", "another order");
    message("msg_fix2", 6, "user", FIX, { origin: "person" });
    only("history-changed", "is kept 2 times");
    db.exec("DELETE FROM messages WHERE message_id = 'msg_fix2'");
    db.exec("DELETE FROM messages WHERE message_id = 'msg_old1'");
    only("history-changed", "“Kế hoạch tuần này?” is gone");
  });
});
