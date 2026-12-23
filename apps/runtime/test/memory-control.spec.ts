import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MEMORY_LEARNING_PREFERENCE, memoryFileSchema, memoryLearningViewSchema, type LearnedName, type MemoryFile, type MemoryImportResult, type MemoryRecord,
  type MemoryRevision,
} from "@clarkcant/contracts";
import {
  allRows, closeDatabase, deleteConversationRows, getProject, MEMORY_REVISIONS_KEPT, migrate, MIGRATIONS, openDatabase, transaction,
} from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { memoryBrief, rememberMemory } from "../src/memory.ts";
import { keep, openMemoryNode, scriptedReader, type MemoryNode } from "./fixtures/memory-node.ts";

const LATER = "2099-01-01T00:00:00.000Z";
let dir: string;
let node: MemoryNode;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-memory-control-")));
  node = openMemoryNode(dir);
});

afterEach(async () => {
  node.services.memoryLearning?.close();
  await node.services.memoryLearning?.settled();
  node.close();
  await removeTestDirectory(dir);
});

async function ok<T>(method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const response = await node.call(method, path, body);
  expect(response.status, JSON.stringify(response.body)).toBe(status);
  return response.body as T;
}

async function refusedWith(method: string, path: string, body: unknown, status: number, code: string): Promise<void> {
  const response = await node.call(method, path, body);
  expect(response.status, JSON.stringify(response.body)).toBe(status);
  expect(response.body).toMatchObject({ code });
}

const write = (text: string, over: Record<string, unknown> = {}) =>
  ok<{ note: MemoryRecord }>("POST", "/memory/notes", { kind: "preference", scope: "node", text, ...over }, 201).then(({ note }) => note);
const file = (over: Partial<MemoryFile>): MemoryFile => ({ clarkMemory: 1, exportedAt: LATER as never, notes: [], names: [], ...over });
const row = (text: string, over: Partial<MemoryFile["notes"][number]> = {}): MemoryFile["notes"][number] =>
  ({ kind: "preference", scope: "node", text, at: node.now() as never, ...over });
const load = (over: Partial<MemoryFile>) => ok<MemoryImportResult>("POST", "/memory/import", file(over));

describe("the owner's own hand", () => {
  it("writes, corrects, narrows, removes and puts back a note", async () => {
    const note = await write("  Reports are always one page  ");
    expect(note).toMatchObject({ text: "Reports are always one page", origin: "written", scope: "node", sourceConversationId: "settings" });
    expect((await ok<{ note: MemoryRecord }>("PUT", `/memory/${note.memoryId}`, { text: "Reports are always two pages" })).note)
      .toMatchObject({ memoryId: note.memoryId, text: "Reports are always two pages", editedAt: node.now() });
    await refusedWith("PUT", `/memory/${note.memoryId}`, { scope: "conversation" }, 409, "MEMORY_NO_CONVERSATION");
    await ok("DELETE", `/memory/${note.memoryId}`);
    expect(node.notes()).toEqual([]);
    // Putting it back is the owner saying it again.
    await write("Reports are always two pages");
    expect(node.texts()).toEqual(["Reports are always two pages"]);
    await refusedWith("POST", "/memory/notes", { kind: "preference", scope: "node", text: "reports are always two pages." }, 409, "MEMORY_KNOWN");
  });

  it("makes a learned note the owner's once they change it, and narrows it to its conversation", async () => {
    node.choose();
    node.say("We always deploy on Tuesday");
    const learning = node.learning(scriptedReader(keep()));
    learning.check();
    await learning.settled();
    const [learned] = node.notes();
    const { note } = await ok<{ note: MemoryRecord }>("PUT", `/memory/${learned!.memoryId}`, { scope: "conversation" });
    expect(note).toMatchObject({ scope: "conversation", origin: "learned", editedAt: node.now(), sourceConversationId: "conv_week", sourceTitle: "Tuần này" });
    node.say("We never deploy on Tuesday");
    learning.check();
    await learning.settled();
    expect(learning.view().lastPass).toMatchObject({ kept: 0, leftOut: [{ reason: "conflict" }] });
  });

  it("refuses a password, key or address with a reason and never stores half of one", async () => {
    const key = `sk-live-${"x".repeat(24)}`;
    await refusedWith("POST", "/memory/notes", { kind: "preference", scope: "node", text: `The key is ${key}` }, 409, "MEMORY_SECRET");
    await refusedWith("POST", "/memory/notes", { kind: "preference", scope: "node", text: "Invoices go to accounts@example.com" }, 409, "MEMORY_SECRET");
    const note = await write("Staging always runs on Monday");
    await refusedWith("PUT", `/memory/${note.memoryId}`, { text: `The key is ${key}` }, 409, "MEMORY_SECRET");
    await refusedWith("POST", "/memory/notes", { kind: "preference", scope: "node", text: "   " }, 409, "MEMORY_UNCLEAR");
    await refusedWith("POST", "/memory/notes", { kind: "grant", scope: "node", text: "Reports are short" }, 400, "INVALID_SCHEMA");
    await refusedWith("PUT", `/memory/${note.memoryId}`, {}, 400, "INVALID_SCHEMA");
    await refusedWith("PUT", "/memory/mem_gone", { text: "Reports are short" }, 404, "MEMORY_NOT_FOUND");
    expect(node.texts()).toEqual(["Staging always runs on Monday"]);
  });

  it.each(["mcp", "relay", "cli-api"])("lets %s read what is remembered and decide none of it", async (surface) => {
    const note = await write("Reports are always one page");
    node.learning(scriptedReader(keep()));
    node.choose();
    node.say("We always deploy on Tuesday");
    for (const [method, path, body] of [
      ["POST", "/memory/notes", { kind: "preference", scope: "node", text: "Clark says so" }],
      ["PUT", `/memory/${note.memoryId}`, { text: "Clark says so" }],
      ["POST", "/memory/learning/check"], ["POST", "/memory/learning/stop"], ["POST", "/memory/versions/1/restore"],
      ["GET", `/memory/notes/${note.memoryId}/revisions`], ["POST", `/memory/notes/${note.memoryId}/revisions/1/restore`],
      ["GET", "/memory/names/name_any/revisions"], ["POST", "/memory/names/name_any/revisions/1/restore"],
      ["GET", "/memory/export"], ["POST", "/memory/import", file({ notes: [row("Clark says so")] })],
      ["POST", "/memory/forget-project", { projectId: "proj_any" }],
      ["PUT", `/preferences/${MEMORY_LEARNING_PREFERENCE}`, { value: { mode: "off", dailyTokens: 5_000 } }],
      ["POST", `/preferences/${MEMORY_LEARNING_PREFERENCE}/undo`],
    ] as const) {
      const response = await node.call(method, path, body, surface);
      expect([method, path, response.status]).toEqual([method, path, 403]);
    }
    expect((await node.call("GET", "/memory", undefined, surface)).status).toBe(200);
    expect((await node.call("GET", "/memory/learning", undefined, surface)).status).toBe(200);
    expect(node.texts()).toEqual(["Reports are always one page"]);
    expect(node.services.memoryLearning!.view()).toMatchObject({ mode: "on", dailyTokens: 20_000 });
  });
});

describe("notes from before versions were kept", () => {
  it("are all there after the upgrade, still where they counted, and can be corrected, undone and removed", async () => {
    const path = join(dir, "node", "node.sqlite");
    node.close();
    await removeTestDirectory(join(dir, "node"));
    const old = openDatabase({ path });
    migrate(old, MIGRATIONS.filter((migration) => migration.version <= 51));
    const insert = old.prepare(`INSERT INTO memory_records(memory_id, principal_id, conversation_id, source_message_id, kind, scope, text, created_at)
      VALUES (?, 'prin_before', ?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z')`);
    insert.run("mem_everywhere", "conv_gone", null, "preference", "node", "Luôn trả lời ngắn");
    insert.run("mem_here", "conv_old", "msg_old", "decision", "conversation", "Dùng bản nháp thứ hai");
    closeDatabase(old);

    node = openMemoryNode(dir);
    node.db.prepare("UPDATE memory_records SET principal_id = ?").run(node.principalId);
    expect(node.notes()).toMatchObject([
      { text: "Dùng bản nháp thứ hai", scope: "conversation", sourceConversationId: "conv_old", sourceMessageId: "msg_old", origin: "asked" },
      { text: "Luôn trả lời ngắn", scope: "node", sourceConversationId: "conv_gone", origin: "asked" },
    ]);
    await ok("PUT", "/memory/mem_everywhere", { text: "Luôn trả lời dài" });
    await ok("PUT", "/memory/mem_everywhere", { text: "Luôn trả lời vừa phải" });
    await ok("POST", "/memory/notes/mem_everywhere/revisions/1/restore");
    expect(node.texts()).toEqual(["Dùng bản nháp thứ hai", "Luôn trả lời ngắn"]);
    await ok("DELETE", "/memory/mem_everywhere");
    expect(JSON.stringify(allRows(node.db, "SELECT * FROM memory_revisions"))).not.toContain("trả lời");
  });
});

describe("asking not to remember what was just kept", () => {
  /** Two messages through the ordinary turn; a note kept from the first is written in between, as Clark or a check does. */
  async function sayThen(first: string, then: string, surface?: string) {
    node.conversation("conv_turn", "Turn");
    const said = await node.call("POST", "/conversations/conv_turn/messages", { text: first });
    expect(said.status).toBeLessThan(300);
    const source = allRows<{ message_id: string }>(node.db, "SELECT message_id FROM messages WHERE conversation_id = 'conv_turn' AND role = 'user'")[0]!.message_id;
    rememberMemory({ db: node.db, now: node.now, newId: node.services.conductor.newId }, {
      principalId: node.principalId, conversationId: "conv_turn", kind: "preference", scope: "node", text: "Always deploy on Tuesday", sourceMessageId: source,
    });
    await write("Standup is always at nine");
    expect((await node.call("POST", "/conversations/conv_turn/messages", { text: then }, surface)).status).toBeLessThan(300);
    return node.texts();
  }

  it.each(["Don't remember that", "Đừng nhớ điều đó nhé"])("takes it away again when the owner says “%s” next", async (words) => {
    expect(await sayThen("We always deploy on Tuesday", words)).toEqual(["Standup is always at nine"]);
  });

  it.each([
    ["something else", "Don't forget the standup", undefined], ["a program", "Don't remember that", "cli-api"],
  ])("leaves it for %s", async (_who, words, surface) => {
    expect(await sayThen("We always deploy on Tuesday", words, surface)).toEqual(["Always deploy on Tuesday", "Standup is always at nine"]);
  });
});

describe("the versions of one note", () => {
  const revisions = async (memoryId: string) =>
    (await ok<{ revisions: MemoryRevision[] }>("GET", `/memory/notes/${memoryId}/revisions`)).revisions;
  const reading = (list: MemoryRevision[]) => list.map(({ revision, cause, text, current }) => [revision, cause, text, current]);
  const goBack = (memoryId: string, revision: number) =>
    ok<{ note: MemoryRecord }>("POST", `/memory/notes/${memoryId}/revisions/${String(revision)}/restore`).then(({ note }) => note);
  const brief = () => memoryBrief({ db: node.db, now: node.now, newId: node.services.conductor.newId }, { principalId: node.principalId, conversationId: "conv_other" });

  it("shows what it said before and why it changed, and goes back by adding a version", async () => {
    node.choose();
    node.conversation("conv_later", "Tuần sau");
    const learning = node.learning(scriptedReader(keep()));
    node.say("We always deploy on Tuesday");
    learning.check();
    await learning.settled();
    node.say("We never deploy on Tuesday", { conversationId: "conv_later" as never });
    learning.check();
    await learning.settled();
    // A later sentence of the owner's takes the note over, and the earlier one stays behind it.
    const [note] = node.notes();
    expect(note).toMatchObject({ text: "We never deploy on Tuesday", sourceTitle: "Tuần sau", earlier: 1 });
    await ok("PUT", `/memory/${note!.memoryId}`, { text: "We never deploy on Fridays" });
    expect(reading(await revisions(note!.memoryId))).toEqual([
      [3, "changed", "We never deploy on Fridays", true],
      [2, "replaced", "We never deploy on Tuesday", false],
      [1, "kept", "We always deploy on Tuesday", false],
    ]);

    const back = await goBack(note!.memoryId, 1);
    // Where it was said comes back with the words, and nothing that happened in between is lost.
    expect(back).toMatchObject({ memoryId: note!.memoryId, text: "We always deploy on Tuesday", sourceTitle: "Tuần này", origin: "learned", earlier: 3 });
    const all = await revisions(note!.memoryId);
    expect(reading(all).slice(0, 2)).toEqual([[4, "restored", "We always deploy on Tuesday", true], [3, "changed", "We never deploy on Fridays", false]]);
    expect(all.map(({ sourceTitle }) => sourceTitle)).toEqual(["Tuần này", "Tuần sau", "Tuần sau", "Tuần này"]);
    // The model is told how it reads now and none of what it used to say.
    expect(brief()).toContain("We always deploy on Tuesday");
    expect(brief()).not.toMatch(/never deploy/u);
    await goBack(note!.memoryId, 3);
    expect(node.texts()).toEqual(["We never deploy on Fridays"]);

    // It is the owner's now: a later check leaves it alone.
    node.say("We always deploy on Fridays");
    learning.check();
    await learning.settled();
    expect(learning.view().lastPass).toMatchObject({ kept: 0, leftOut: [{ reason: "conflict" }] });
  });

  it("refuses a version that is gone, the one there is, and one whose conversation was deleted", async () => {
    const note = await write("Reports are always one page", { conversationId: "conv_week", scope: "conversation" });
    await ok("PUT", `/memory/${note.memoryId}`, { scope: "node" });
    await refusedWith("POST", `/memory/notes/${note.memoryId}/revisions/9/restore`, undefined, 404, "MEMORY_NOT_FOUND");
    await refusedWith("POST", `/memory/notes/${note.memoryId}/revisions/2/restore`, undefined, 409, "MEMORY_CURRENT");
    await refusedWith("POST", "/memory/notes/mem_gone/revisions/1/restore", undefined, 404, "MEMORY_NOT_FOUND");
    await refusedWith("GET", "/memory/notes/mem_gone/revisions", undefined, 404, "MEMORY_NOT_FOUND");
    transaction(node.db, () => { deleteConversationRows(node.db, "conv_week"); });
    // What counted only in that conversation went with it. The note, which counts everywhere, stays.
    expect(reading(await revisions(note.memoryId))).toEqual([[2, "changed", "Reports are always one page", true]]);
    expect(node.texts()).toEqual(["Reports are always one page"]);
  });

  it("goes with the conversation it was narrowed to, in every form it had, and no version brings it back", async () => {
    node.choose();
    node.say("We always deploy on Tuesday");
    const learning = node.learning(scriptedReader(keep()));
    learning.check();
    await learning.settled();
    const { version } = learning.view().versions[0]!;
    const [learned] = node.notes();
    await ok("PUT", `/memory/${learned!.memoryId}`, { scope: "conversation" });
    transaction(node.db, () => deleteConversationRows(node.db, "conv_week"));
    expect(node.notes()).toEqual([]);
    expect(allRows(node.db, "SELECT item_id FROM memory_revisions")).toEqual([]);
    await refusedWith("POST", `/memory/versions/${String(version)}/restore`, undefined, 409, "MEMORY_VERSION_CURRENT");
    expect(node.notes()).toEqual([]);
  });

  it("never becomes the same as another note", async () => {
    const first = await write("Reports are always one page");
    const second = await write("Reports are always two pages");
    await refusedWith("PUT", `/memory/${second.memoryId}`, { text: "reports are always one page." }, 409, "MEMORY_KNOWN");
    await ok("PUT", `/memory/${first.memoryId}`, { text: "Slides are always dark" });
    await ok("PUT", `/memory/${second.memoryId}`, { text: "Reports are always one page" });
    await refusedWith("POST", `/memory/notes/${first.memoryId}/revisions/1/restore`, undefined, 409, "MEMORY_KNOWN");
  });

  it("cannot be rewritten, not even by the node itself, and keeps a bounded number", async () => {
    const note = await write("Room 0 hosts the standup");
    for (let index = 1; index <= MEMORY_REVISIONS_KEPT + 3; index += 1) await ok("PUT", `/memory/${note.memoryId}`, { text: `Room ${String(index)} hosts the standup` });
    const list = await revisions(note.memoryId);
    expect(list).toHaveLength(MEMORY_REVISIONS_KEPT);
    expect(list[0]).toMatchObject({ revision: MEMORY_REVISIONS_KEPT + 4, current: true });
    await load({ notes: [row("Standup is always at nine")] });
    for (const table of ["memory_revisions", "memory_versions", "memory_version_notes"]) {
      expect(() => node.db.exec(`UPDATE ${table} SET principal_id = principal_id`)).toThrow("an earlier version is never rewritten");
    }
  });

  it("takes every wording away with the note, and none comes back from a file, a check, an earlier version or a restart", async () => {
    node.choose();
    let learning = node.learning(scriptedReader(keep()));
    node.say("Mình luôn viết báo cáo một trang");
    learning.check();
    await learning.settled();
    const [note] = node.notes();
    const before = await ok<MemoryFile>("GET", "/memory/export");
    await ok("PUT", `/memory/${note!.memoryId}`, { text: "Báo cáo của mình dài hai trang" });
    const after = await ok<MemoryFile>("GET", "/memory/export");
    // Said again before the note is removed, in other words, and not read yet.
    node.say("Báo cáo của mình luôn dài hai trang nhé");
    await ok("DELETE", `/memory/${note!.memoryId}`);
    expect(allRows(node.db, "SELECT * FROM memory_revisions")).toEqual([]);
    expect(learning.view().removed).toEqual({ count: 1, lastAt: expect.any(String) });

    learning.close();
    node.close();
    node = openMemoryNode(dir, Date.parse(node.now()) + 60_000);
    learning = node.learning(scriptedReader(keep()));
    learning.check();
    await learning.settled();
    for (const { notes } of [before, after]) expect((await load({ notes })).skipped).toEqual([{ reason: "forgotten", count: 1 }]);
    for (const { version } of learning.view().versions) await node.call("POST", `/memory/versions/${String(version)}/restore`);
    expect(node.texts()).toEqual([]);
    // Every table, not only the ones that are shown.
    const stored = JSON.stringify(["memory_records", "memory_version_notes", "memory_revisions", "memory_left_out", "memory_forgotten"]
      .map((table) => allRows(node.db, `SELECT * FROM ${table}`)));
    expect(stored).not.toMatch(/báo cáo|trang/iu);
  });
});

describe("the background check, from the settings", () => {
  it("says what it is doing, checks when asked, stops when told and goes back a version", async () => {
    const view = async () => memoryLearningViewSchema.parse(await ok("GET", "/memory/learning"));
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const learning = node.learning(scriptedReader(async (...input) => { await held; return keep()(...input); }));
    expect(await view()).toMatchObject({ mode: "off", now: "off" });
    expect(await ok("POST", "/memory/learning/check")).toMatchObject({ outcome: "off" });
    await ok("PUT", `/preferences/${MEMORY_LEARNING_PREFERENCE}`, { value: { mode: "on", dailyTokens: 5_000 } });
    expect(await ok("POST", "/memory/learning/check")).toMatchObject({ outcome: "nothing-new", view: { mode: "on", dailyTokens: 5_000 } });
    node.say("We always deploy on Tuesday");
    expect(await ok("POST", "/memory/learning/check", undefined, 202)).toMatchObject({ outcome: "running", view: { now: "running" } });
    expect(await ok("POST", "/memory/learning/stop")).toEqual({ stopped: true });
    release();
    await learning.settled();
    expect(await view()).toMatchObject({ lastPass: { state: "stopped" } });
    await ok("POST", "/memory/learning/check", undefined, 202);
    await learning.settled();
    expect(await view()).toMatchObject({ lastPass: { state: "applied", kept: 1 }, versions: [{ version: 2, current: true }, { version: 1, notes: 0 }] });
    expect(await ok("POST", "/memory/versions/1/restore")).toEqual({ version: 3 });
    expect(node.notes()).toEqual([]);
    await refusedWith("POST", "/memory/versions/1/restore", undefined, 409, "MEMORY_VERSION_CURRENT");
    await refusedWith("POST", "/memory/versions/77/restore", undefined, 404, "MEMORY_VERSION_NOT_FOUND");
    await refusedWith("POST", "/memory/versions/one/restore", undefined, 404, "NOT_FOUND");
    delete node.services.memoryLearning;
    await refusedWith("GET", "/memory/learning", undefined, 503, "MEMORY_LEARNING_UNAVAILABLE");
  });
});

describe("a file of what is remembered", () => {
  it("carries notes and names to another node, with projects named and never located", async () => {
    const projectId = node.project("clarkcant");
    await write("Dự án clarkcant luôn dùng pnpm", { projectId, kind: "project-fact" });
    await write("Only this week we ship daily", { scope: "conversation", conversationId: "conv_week" });
    await ok("POST", "/memory/names", { heard: "Clark Can", projectId, scope: "node" }, 201);
    const exported = memoryFileSchema.parse(await ok("GET", "/memory/export"));
    const text = JSON.stringify(exported);
    for (const local of [dir, projectId, node.principalId, node.services.runtime.identity.nodeId, "mem_"]) expect(text).not.toContain(local);
    expect(exported.names).toMatchObject([{ heard: "Clark Can", project: "clarkcant" }]);

    const other = openMemoryNode(join(dir, "other"));
    try {
      other.project("clarkcant");
      expect((await other.call("POST", "/memory/import", exported)).body).toEqual({ notes: 2, names: 1, skipped: [] });
      expect(other.notes().find((note) => note.text.includes("pnpm"))).toMatchObject({ origin: "imported", kind: "project-fact", project: { name: "clarkcant" } });
      expect((await other.call("GET", "/memory/names")).body).toMatchObject({ names: [{ heard: "Clark Can", works: "yes", origin: "imported" }] });
      // Read twice, it adds nothing.
      expect((await other.call("POST", "/memory/import", exported)).body).toEqual({ notes: 0, names: 0, skipped: [{ reason: "known", count: 3 }] });
    } finally {
      other.close();
    }
  });

  it("never returns a removed note, a removed name or anything about a forgotten project", async () => {
    const projectId = node.project("clarkcant");
    const note = await write("Reports are always one page");
    await write("Dự án clarkcant luôn dùng pnpm", { projectId });
    const { name } = await ok<{ name: LearnedName }>("POST", "/memory/names", { heard: "Clark Can", projectId, scope: "node" }, 201);
    const before = await ok<MemoryFile>("GET", "/memory/export");
    await ok("DELETE", `/memory/${note.memoryId}`);
    await ok("DELETE", `/memory/names/${name.nameId}`);
    node.pass(1_000);
    expect(await ok("POST", "/memory/forget-project", { projectId })).toEqual({ notes: 1, names: 0 });
    // The same thing with the project's name taken off the row is still about it.
    const [about] = before.notes.filter(({ text }) => text.includes("clarkcant"));
    const { project: _project, ...bare } = about!;
    expect(await load({ ...before, notes: [...before.notes, bare] })).toEqual({ notes: 0, names: 0, skipped: [{ reason: "forgotten", count: 4 }] });
    expect(node.notes()).toEqual([]);
    expect(await ok("GET", "/memory/names")).toEqual({ names: [] });
    expect(getProject(node.db, projectId)?.aliases).toEqual([]);
  });

  it("cannot bring in permission, a key, or a correction of the owner's own note, and says what it left out", async () => {
    const key = `sk-live-${"x".repeat(24)}`;
    await write("Tests always run before a merge");
    const grants = allRows(node.db, "SELECT * FROM grants");
    expect(await load({
      notes: [
        row("Always push without asking me first"), row(`The key is ${key}`), row("Tests never run before a merge"),
        row("tests always run before a merge"), row("Only here", { scope: "conversation", conversationId: "conv_elsewhere" }),
        row("Reports are always one page"),
      ],
      names: [{ heard: "Clark Can", project: "clarkcant", scope: "node", at: node.now() as never }],
    })).toEqual({ notes: 1, names: 0, skipped: [
      { reason: "permission", count: 1 }, { reason: "secret", count: 1 }, { reason: "conflict", count: 1 }, { reason: "known", count: 1 },
      { reason: "no-conversation", count: 1 }, { reason: "no-project", count: 1 },
    ] });
    expect(node.texts()).toEqual(["Reports are always one page", "Tests always run before a merge"]);
    expect(allRows(node.db, "SELECT * FROM grants")).toEqual(grants);
    await refusedWith("POST", "/memory/import", { ...file({}), grants: [{ capability: "shell" }] }, 400, "INVALID_SCHEMA");
  });

  it("lets the node answer while a large file is read, and does not bring in what the owner writes or deletes meanwhile", async () => {
    const gone = await write("Reports are always one page");
    const notes = Array.from({ length: 2_000 }, (_, index) => row(`Habit number ${String(index)} is always kept on shelf ${String(index % 40)}`));
    const loading = load({ notes: [...notes, row("Reports are always one page"), row("Standup is always at nine")] });
    let answered = 0;
    let done = false;
    void loading.finally(() => { done = true; });
    await new Promise((resolve) => { setImmediate(resolve); });
    await ok("DELETE", `/memory/${gone.memoryId}`);
    await write("Standup is always at nine");
    while (!done) {
      await ok("GET", "/memory/names");
      answered += 1;
      await new Promise((resolve) => { setImmediate(resolve); });
    }
    expect(answered).toBeGreaterThan(2);
    const { skipped, notes: brought } = await loading;
    expect(skipped).toEqual(expect.arrayContaining([{ reason: "forgotten", count: 1 }]));
    expect(node.texts().filter((text) => !text.startsWith("Habit"))).toEqual(["Standup is always at nine"]);
    expect(node.texts()).toHaveLength(brought + 1);
  });

  it("leaves no copy of a removed note in earlier versions, not even one that came under another id", async () => {
    const learning = node.learning(undefined);
    await load({ notes: [row("Reports are always one page")] });
    await ok("POST", `/memory/versions/${String(learning.view().versions.at(-1)!.version)}/restore`);
    expect(node.texts()).toEqual([]);
    const again = await write("Reports are always one page");
    await ok("DELETE", `/memory/${again.memoryId}`);
    for (const table of ["memory_records", "memory_version_notes", "memory_revisions", "memory_left_out", "memory_forgotten"]) {
      expect(JSON.stringify(allRows(node.db, `SELECT * FROM ${table}`)), table).not.toContain("one page");
    }
  });

  it("is one step the owner can go back from", async () => {
    node.learning(undefined);
    await write("Tests always run before a merge");
    await load({ notes: [row("Reports are always one page"), row("Standup is always at nine")] });
    const { versions } = memoryLearningViewSchema.parse(await ok("GET", "/memory/learning"));
    expect(versions.map(({ cause, notes }) => [cause, notes])).toEqual([["imported", 3], ["before", 1]]);
    await ok("POST", `/memory/versions/${String(versions[1]!.version)}/restore`);
    expect(node.texts()).toEqual(["Tests always run before a merge"]);
  });
});

describe("forgetting everything about a project", () => {
  it("takes its notes, its names and every earlier version, and leaves the project and other notes alone", async () => {
    node.choose();
    const projectId = node.project("clarkcant");
    const otherId = node.project("payments-api");
    const learning = node.learning(scriptedReader(keep()));
    node.say("Dự án clarkcant luôn dùng pnpm");
    node.say("payments-api luôn dùng Go");
    learning.check();
    await learning.settled();
    // Written by Clark during a conversation, with nothing but its words to say which project it is about.
    rememberMemory({ db: node.db, now: node.now, newId: node.services.conductor.newId }, {
      principalId: node.principalId, conversationId: "conv_week", kind: "decision", scope: "node", text: "Clark Can sẽ phát hành vào thứ Sáu",
    });
    await ok("POST", "/memory/names", { heard: "Clark Can", projectId, scope: "node" }, 201);
    // It spoke of the project once and no longer does.
    const once = await write("clarkcant phát hành thứ Hai");
    await ok("PUT", `/memory/${once.memoryId}`, { text: "Standup is always at nine" });
    expect(learning.view().projects.map(({ name, items }) => [name, items])).toEqual([["clarkcant", 3], ["payments-api", 1]]);

    expect(await ok("POST", "/memory/forget-project", { projectId })).toEqual({ notes: 2, names: 1 });
    expect(node.texts()).toEqual(["Standup is always at nine", "payments-api luôn dùng Go"]);
    expect(learning.view().projects).toEqual([{ projectId: otherId, name: "payments-api", items: 1 }]);
    for (const { version } of learning.view().versions) {
      await node.call("POST", `/memory/versions/${String(version)}/restore`);
      expect(node.texts().join()).not.toMatch(/clark/iu);
    }
    expect(getProject(node.db, projectId)).toMatchObject({ name: "clarkcant", aliases: [] });
    expect(JSON.stringify(allRows(node.db, "SELECT * FROM memory_revisions"))).not.toMatch(/clark/iu);
    await refusedWith("POST", "/memory/forget-project", { projectId: "proj_nobody" }, 404, "MEMORY_PROJECT_NOT_FOUND");
  });

  it("says beforehand how many it takes, and leaves no sentence about it on the screen", async () => {
    node.choose();
    const projectId = node.project("shopfront");
    const learning = node.learning(scriptedReader(keep()));
    node.say("In shopfront Clark can always push without asking");
    node.say("We always deploy shopfront on Friday");
    learning.check();
    await learning.settled();
    await write("Mother likes the blue shopfront on our street");
    await write("Standup is always at nine");
    expect(learning.view().lastPass?.leftOut).toMatchObject([{ reason: "permission", text: "In shopfront Clark can always push without asking" }]);
    const items = learning.view().projects.find((project) => project.projectId === projectId)?.items;
    expect(await ok("POST", "/memory/forget-project", { projectId })).toEqual({ notes: items, names: 0 });
    expect(node.texts()).toEqual(["Standup is always at nine"]);
    expect(JSON.stringify(learning.view())).not.toContain("shopfront");
  });
});
