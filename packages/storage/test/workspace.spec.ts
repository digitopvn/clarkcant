import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  SCENE_ORIGIN,
  WORKSPACE_LIMITS,
  instantSchema,
  sceneCommandSchema,
  sceneCursor,
  type Instant,
  type SceneCommandOutcome,
  type SceneCursor,
  type SceneEdit,
  type SceneSnapshot,
} from "@clarkcant/contracts";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import {
  DatabaseIsNewerError,
  MIGRATIONS,
  activeGrants,
  allRows,
  appendMessage,
  applySceneCommands,
  checkRestoreCompatibility,
  closeDatabase,
  createBackup,
  createConversation,
  createPin,
  currentSchemaVersion,
  deleteConversationRows,
  ensureDefaultWorkspace,
  getArtifact,
  getConversation,
  getKeptResourceReference,
  getTask,
  getWidgetInstance,
  keepResourceReference,
  listKeptResourceReferences,
  listPins,
  messagesSince,
  migrate,
  openDatabase,
  readSceneChanges,
  readSceneSnapshot,
  readSceneView,
  resolveStoredSceneConflict,
  revokeKeptResourceReference,
  transaction,
  upsertArtifact,
  upsertGrant,
  upsertTask,
  upsertWidgetInstance,
  verifyBackup,
  writeSceneView,
  type Database,
} from "../src/index.ts";

const AT = instantSchema.parse("2026-12-01T09:00:00.000Z");
const after = (days: number): Instant => instantSchema.parse(new Date(Date.parse(AT) + days * 86_400_000).toISOString());
const NODE = "node_home";
const OWNER = "prin_owner";
const SCENE = "scene_main";
const scope = { sceneId: SCENE, ownerPrincipalId: OWNER };
const desktop = "client_desktop" as never;
const tablet = "client_tablet" as never;
const id = (name: string) => `sitem_${name}` as never;

let dir: string;
let db: Database;
let counter = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-workspace-store-"));
  db = open();
});
afterEach(async () => {
  closeDatabase(db);
  await removeTestDirectory(dir);
});

function open(path = join(dir, "node.sqlite")): Database {
  const database = openDatabase({ path });
  migrate(database);
  ensureDefaultWorkspace(database, { homeNodeId: NODE, ownerPrincipalId: OWNER, workspaceId: "ws_main", sceneId: SCENE, at: AT });
  return database;
}

function snapshot(): SceneSnapshot {
  const read = readSceneSnapshot(db, scope);
  if (read === undefined) throw new Error("the scene is missing");
  return read;
}

function send(edit: SceneEdit, options: { base?: SceneCursor; clientId?: never; commandId?: string; at?: Instant } = {}): SceneCommandOutcome {
  const command = sceneCommandSchema.parse({
    v: 1,
    commandId: options.commandId ?? `cmd_${(counter += 1)}`,
    base: options.base ?? snapshot().cursor,
    ...edit,
  });
  const result = applySceneCommands(db, { ...scope, nodeId: NODE, clientId: options.clientId ?? desktop, at: options.at ?? AT, commands: [command] });
  if (!result.ok) throw new Error(result.code);
  const [outcome] = result.outcomes;
  if (outcome === undefined) throw new Error("no outcome");
  return outcome;
}

const add = (name: string, extra: object = {}): SceneEdit => ({
  type: "item.add",
  itemId: id(name),
  target: { kind: "note" },
  position: { x: 0, y: 0 },
  size: { width: 200, height: 100 },
  ...extra,
});
const rename = (name: string, title: string): SceneEdit => ({ type: "item.rename", itemId: id(name), title });

/** Every row of every scene table, to show that something changed nothing. */
const rows = () =>
  ["workspace_scenes", "scene_items", "scene_groups", "scene_conflicts", "scene_commands", "scene_revisions"].map((table) => allRows(db, `SELECT * FROM ${table}`));

describe("a scene kept before its histories were", () => {
  it("is read, edited and asked again after the upgrade, and a screen that was open reads it afresh", () => {
    const old = openDatabase({ path: join(dir, "old.sqlite") });
    migrate(old, MIGRATIONS.filter((migration) => migration.version < 52));
    ensureDefaultWorkspace(old, { homeNodeId: NODE, ownerPrincipalId: OWNER, workspaceId: "ws_main", sceneId: SCENE, at: AT });
    old.prepare("UPDATE workspace_scenes SET revision = 7 WHERE scene_id = ?").run(SCENE);
    closeDatabase(db);
    db = old;
    migrate(db);

    const upgraded = snapshot();
    expect(upgraded.revision).toBe(7);
    expect(readSceneChanges(db, { ...scope, after: sceneCursor(7, "0".repeat(32)) })).toMatchObject({ ok: false, code: "CURSOR_EXPIRED" });
    expect(send(add("later")).status).toBe("applied");
    expect(readSceneChanges(db, { ...scope, after: upgraded.cursor })).toMatchObject({ ok: true });
    // A scene nobody had touched has no history to give.
    expect(allRows(db, "SELECT revision FROM scene_revisions ORDER BY revision")).toEqual([{ revision: 7 }, { revision: 8 }]);
  });

  it("is still read and edited after an earlier build opened it meanwhile and changed the scene", () => {
    send(add("a"));
    const held = snapshot().cursor;
    // What a build from before the histories does with an edit: the item and the scene move on, and nothing says why.
    db.prepare("UPDATE scene_items SET document = json_set(document, '$.title', 'Written there', '$.revision', 2), revision = 2 WHERE scene_id = ?").run(SCENE);
    db.prepare("UPDATE workspace_scenes SET revision = 2 WHERE scene_id = ?").run(SCENE);

    const back = snapshot();
    expect(back).toMatchObject({ revision: 2, items: [{ title: "Written there" }] });
    expect(snapshot().cursor).toBe(back.cursor);
    expect(readSceneChanges(db, { ...scope, after: held })).toMatchObject({ ok: true, delta: { cursor: back.cursor, items: [{ title: "Written there" }] } });
    expect(send(rename("a", "Written here"))).toMatchObject({ status: "applied", revision: 3 });
    expect(readSceneChanges(db, { ...scope, after: back.cursor })).toMatchObject({ ok: true, delta: { items: [{ title: "Written here" }] } });
  });
});

describe("the default workspace", () => {
  it("is made once, and is not there for another principal", () => {
    const again = ensureDefaultWorkspace(db, { homeNodeId: NODE, ownerPrincipalId: OWNER, workspaceId: "ws_other", sceneId: "scene_other", at: after(1) });
    expect(again).toMatchObject({ workspaceId: "ws_main", defaultSceneId: SCENE, homeNodeId: NODE });
    expect(readSceneSnapshot(db, { sceneId: SCENE, ownerPrincipalId: "prin_other" })).toBeUndefined();
    expect(readSceneChanges(db, { sceneId: SCENE, ownerPrincipalId: "prin_other", after: SCENE_ORIGIN })).toEqual({ ok: false, code: "SCENE_UNKNOWN" });
  });

  it("is written by its home node alone", () => {
    const refused = applySceneCommands(db, {
      ...scope, nodeId: "node_elsewhere", clientId: desktop, at: AT,
      commands: [sceneCommandSchema.parse({ v: 1, commandId: "cmd_x", base: SCENE_ORIGIN, ...add("a") })],
    });
    expect(refused).toEqual({ ok: false, code: "AUTHORITY_HELD_ELSEWHERE", homeNodeId: NODE });
    expect(snapshot().items).toEqual([]);
  });
});

describe("a command id", () => {
  it("answers with its first outcome when it is sent again, and changes nothing", () => {
    const first = send(add("a"), { commandId: "cmd_add", base: SCENE_ORIGIN });
    send(rename("a", "Moved on"));
    const before = rows();
    expect(send(add("a"), { commandId: "cmd_add", base: SCENE_ORIGIN })).toEqual(first);
    expect(rows()).toEqual(before);
  });

  it("answers a repeated conflict or refusal the same way too", () => {
    send(add("a"));
    const base = snapshot().cursor;
    send(rename("a", "Desktop"));
    const held = send(rename("a", "Tablet"), { base, clientId: tablet, commandId: "cmd_held" });
    const refused = send({ type: "item.move", itemId: id("none"), position: { x: 1, y: 1 } }, { base, commandId: "cmd_refused" });
    const before = rows();
    expect(send(rename("a", "Tablet"), { base, clientId: tablet, commandId: "cmd_held" })).toEqual(held);
    expect(send({ type: "item.move", itemId: id("none"), position: { x: 1, y: 1 } }, { base, commandId: "cmd_refused" })).toEqual(refused);
    expect(rows()).toEqual(before);
  });

  it("answers the same whatever the edit was judged against: two pages may each have sent it on the scene they held", () => {
    send(add("a", { title: "Trip" }));
    const older = snapshot().cursor;
    send({ type: "item.pin", itemId: id("a"), pinned: true });
    const edit = { type: "item.rename", itemId: id("a"), title: "Trip to Huế" } as const;
    const first = send(edit, { base: snapshot().cursor, commandId: "cmd_both" });
    send({ type: "item.rename", itemId: id("a"), title: "Family trip" });
    expect(send(edit, { base: older, commandId: "cmd_both" })).toEqual(first);
    expect(snapshot()).toMatchObject({ items: [{ title: "Family trip" }], conflicts: [] });
  });

  it("is refused for different content, and for another screen", () => {
    send(add("a"), { commandId: "cmd_add", base: SCENE_ORIGIN });
    expect(send(add("b"), { commandId: "cmd_add", base: SCENE_ORIGIN })).toMatchObject({ status: "rejected", code: "IDEMPOTENCY_KEY_REUSED" });
    expect(send(add("a"), { commandId: "cmd_add", base: SCENE_ORIGIN, clientId: tablet })).toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    expect(snapshot().items).toHaveLength(1);
  });
});

describe("two screens", () => {
  it("merges different fields and keeps both titles until one is chosen, once", () => {
    send(add("a", { title: "Trip", note: "Book the train" }));
    const base = snapshot().cursor;
    // The desktop moves it, then the tablet's offline note arrives: both survive.
    send({ type: "item.move", itemId: id("a"), position: { x: 80, y: 20 } });
    expect(send({ type: "note.edit", itemId: id("a"), note: "Book the night train" }, { base, clientId: tablet })).toMatchObject({ status: "applied" });
    // Then both rename it.
    send(rename("a", "Trip to Huế"));
    const held = send(rename("a", "Family trip"), { base, clientId: tablet, commandId: "cmd_title" });
    expect(held).toMatchObject({ status: "conflict", conflictIds: ["sconf_title"] });

    const now = snapshot();
    expect(now.items[0]).toMatchObject({ title: "Trip to Huế", note: "Book the night train", position: { x: 80, y: 20 } });
    const [conflict] = now.conflicts;
    expect(conflict).toMatchObject({ current: "Trip to Huế", drafts: [{ value: "Family trip", clientId: "client_tablet" }] });

    const choose = (commandId: string, expectedRevision: number) =>
      resolveStoredSceneConflict(db, {
        ...scope, nodeId: NODE, clientId: tablet, at: AT, conflictId: "sconf_title", commandId, after: snapshot().cursor, expectedRevision,
        choice: { use: "draft", commandId: "cmd_title" as never },
      });
    expect(choose("cmd_early", (conflict?.revision ?? 0) - 1)).toMatchObject({ ok: false, code: "CONFLICT_CHANGED" });
    const settled = choose("cmd_choose", conflict?.revision ?? -1);
    expect(settled).toMatchObject({ ok: true });
    expect(snapshot()).toMatchObject({ conflicts: [], items: [{ title: "Family trip", note: "Book the night train" }] });

    const before = rows();
    expect(choose("cmd_choose", conflict?.revision ?? -1)).toEqual(settled);
    expect(choose("cmd_again", conflict?.revision ?? -1)).toMatchObject({ ok: false, code: "CONFLICT_ALREADY_RESOLVED" });
    expect(rows()).toEqual(before);
  });

  it("keeps the drafts on disk after the choice, for as long as the choice can be replayed", () => {
    send(add("a"));
    const base = snapshot().cursor;
    send(rename("a", "One"));
    send(rename("a", "Two"), { base, clientId: tablet, commandId: "cmd_t" });
    resolveStoredSceneConflict(db, {
      ...scope, nodeId: NODE, clientId: tablet, at: AT, conflictId: "sconf_t", commandId: "cmd_r", after: snapshot().cursor, expectedRevision: snapshot().revision, choice: { use: "current" },
    });
    const [kept] = allRows<{ document: string; closed_revision: number }>(db, "SELECT document, closed_revision FROM scene_conflicts");
    expect(kept?.closed_revision).toBe(snapshot().revision);
    expect(kept?.document).toContain("Two");
  });
});

describe("a conflict that takes over the id of one that is settled", () => {
  it("is found under what it is about now", () => {
    for (const name of ["a", "b", "c"]) send(add(name));
    const base = snapshot().cursor;
    send(rename("c", "Desktop"));
    send(rename("c", "Tablet"), { base, clientId: tablet, commandId: "cmd_x-1" });
    // Seen and written over: the first conflict is settled, and its id is free again.
    send(rename("c", "Both"), { clientId: tablet });
    expect(snapshot().conflicts).toEqual([]);
    const both = (groupId: string): SceneEdit => ({ type: "item.group", itemIds: [id("a"), id("b")], groupId: groupId as never });
    send(both("sgrp_1"));
    send(both("sgrp_2"), { base, clientId: tablet, commandId: "cmd_x" });
    const stored = allRows(db, "SELECT conflict_id, subject_id, field FROM scene_conflicts ORDER BY conflict_id");
    expect(stored).toEqual([
      { conflict_id: "sconf_x", subject_id: "sitem_a", field: "group" },
      { conflict_id: "sconf_x-1", subject_id: "sitem_b", field: "group" },
    ]);
  });
});

describe("changes since a revision", () => {
  it("brings a screen from any retained revision to exactly what a snapshot holds", () => {
    send(add("a"));
    send(add("b"));
    const { cursor } = snapshot();
    send({ type: "item.group", groupId: "sgrp_1" as never, itemIds: [id("a"), id("b")], title: "Plans" });
    send({ type: "layout.apply", placements: [{ itemId: id("a"), position: { x: 9, y: 9 } }] });
    send({ type: "item.remove", itemId: id("b") });
    const read = readSceneChanges(db, { ...scope, after: cursor });
    if (!read.ok) throw new Error(read.code);
    expect(read.delta).toMatchObject({ from: cursor, revision: snapshot().revision, removedItemIds: ["sitem_b"], groups: [{ title: "Plans" }] });
    expect(read.delta.items.map((item) => item.itemId)).toEqual(["sitem_a"]);
    expect(read.delta.lastLayout?.restores).toEqual([{ itemId: "sitem_a", position: { x: 0, y: 0 } }]);
    // Reading is only reading.
    const before = rows();
    readSceneChanges(db, { ...scope, after: SCENE_ORIGIN });
    expect(rows()).toEqual(before);
  });

  it("says a cursor has expired once its changes are past the stated days, and still knows what is there", () => {
    const { cursor: first } = send(add("a"), { base: SCENE_ORIGIN });
    send(add("b"));
    send({ type: "item.remove", itemId: id("b") });
    const old = snapshot();
    send(rename("a", "Later"), { at: after(WORKSPACE_LIMITS.retainedDays + 1) });

    expect(readSceneChanges(db, { ...scope, after: first })).toEqual({ ok: false, code: "CURSOR_EXPIRED", revision: old.revision + 1, retainedFrom: old.revision });
    expect(readSceneChanges(db, { ...scope, after: old.cursor })).toMatchObject({ ok: true, delta: { items: [{ title: "Later" }] } });
    expect(readSceneChanges(db, { ...scope, after: sceneCursor(old.revision + 9, "a".repeat(32)) })).toMatchObject({ ok: false, code: "CURSOR_EXPIRED" });
    expect(allRows(db, "SELECT * FROM scene_commands")).toHaveLength(1);
    expect(allRows(db, "SELECT revision FROM scene_revisions")).toEqual([{ revision: old.revision }, { revision: old.revision + 1 }]);
    expect(allRows(db, "SELECT * FROM scene_items WHERE removed_revision IS NOT NULL")).toHaveLength(0);
    // An addition from before that point might already have happened, so it is not simply done again.
    expect(send(add("c"), { base: SCENE_ORIGIN })).toMatchObject({ status: "rejected", code: "BASE_EXPIRED" });
    // A title from before it is still judged against the title that replaced it.
    expect(send(rename("a", "Earlier"), { base: first, clientId: tablet })).toMatchObject({ status: "conflict" });
  });

  it("keeps no more commands than it says", () => {
    send(add("a"));
    const fill = db.prepare(
      "INSERT INTO scene_commands (scene_id, command_id, kind, client_id, payload_digest, outcome, revision, applied_at) VALUES (?, ?, 'item.move', 'client_x', 'sha256:x', '{}', 1, ?)",
    );
    transaction(db, () => {
      for (let index = 0; index < WORKSPACE_LIMITS.retainedCommands + 20; index += 1) fill.run(SCENE, `cmd_fill_${index}`, AT);
    });
    send(rename("a", "x"));
    expect(allRows(db, "SELECT sequence FROM scene_commands")).toHaveLength(WORKSPACE_LIMITS.retainedCommands);
    expect(snapshot().retainedFrom).toBe(1);
  });

  it("keeps an item that is gone for as long as somebody's words on it are waiting", () => {
    send(add("a", { title: "Trip" }));
    const base = snapshot().cursor;
    send({ type: "item.remove", itemId: id("a") });
    send({ type: "note.edit", itemId: id("a"), note: "Bring the tickets" }, { base, clientId: tablet, commandId: "cmd_t" });
    send(add("b"), { at: after(WORKSPACE_LIMITS.retainedDays + 1) });
    const [conflict] = snapshot().conflicts;
    const result = resolveStoredSceneConflict(db, {
      ...scope, nodeId: NODE, clientId: tablet, at: after(WORKSPACE_LIMITS.retainedDays + 1), conflictId: "sconf_t", commandId: "cmd_r",
      after: snapshot().cursor, expectedRevision: conflict?.revision ?? -1, choice: { use: "draft", commandId: "cmd_t" as never },
    });
    expect(result).toMatchObject({ ok: true });
    expect(snapshot().items.find((item) => item.itemId === "sitem_a")).toMatchObject({ title: "Trip", note: "Bring the tickets" });
  });
});

describe("a scene restored from a backup and edited since", () => {
  const rename = (title: string): SceneEdit => ({ type: "item.rename", itemId: id("a"), title });

  /** A scene that was at revision 4 when it went back to 2, and is at 4 again by another way. */
  function restored(): { shared: SceneCursor; lost: SceneSnapshot } {
    send(add("a", { title: "Trip" }));
    send({ type: "note.edit", itemId: id("a"), note: "Book the train" });
    const shared = snapshot().cursor;
    const backup = join(dir, "backup");
    createBackup({ db, destination: backup, now: () => AT });
    send(rename("Trip to Huế"), { commandId: "cmd_same" });
    send(rename("Family trip"), { base: shared, clientId: tablet, commandId: "cmd_tablet" });
    const lost = snapshot();
    closeDatabase(db);
    const path = join(dir, "restored.sqlite");
    copyFileSync(join(backup, "backup.sqlite"), path);
    db = open(path);
    // The same command id, the same revision, the same moment: only what it says is another.
    send(rename("Trip to Đà Nẵng"), { commandId: "cmd_same" });
    send(rename("Class trip"), { base: shared, clientId: tablet, commandId: "cmd_tablet" });
    expect(snapshot().revision).toBe(lost.revision);
    return { shared, lost };
  }

  it("does not take a number for the scene it had then, and still knows the ones from before the backup", () => {
    const { shared, lost } = restored();
    expect(snapshot().cursor).not.toBe(lost.cursor);
    expect(readSceneChanges(db, { ...scope, after: lost.cursor })).toEqual({ ok: false, code: "CURSOR_EXPIRED", revision: 4, retainedFrom: 0 });
    expect(readSceneChanges(db, { ...scope, after: shared })).toMatchObject({ ok: true, delta: { from: shared, cursor: snapshot().cursor, items: [{ title: "Trip to Đà Nẵng" }] } });
  });

  it("keeps an edit made on the scene it lost beside what is there, and takes one that changes nothing it did not know", () => {
    const { lost } = restored();
    expect(send(rename("Trip to Hội An"), { base: lost.cursor, commandId: "cmd_late" })).toMatchObject({ status: "conflict", conflictIds: ["sconf_tablet"] });
    expect(snapshot()).toMatchObject({
      items: [{ title: "Trip to Đà Nẵng" }],
      conflicts: [{ drafts: [{ value: "Class trip" }, { value: "Trip to Hội An", baseRevision: 0 }] }],
    });
    expect(send({ type: "note.edit", itemId: id("a"), note: "Book the train" }, { base: lost.cursor })).toMatchObject({ status: "applied", changed: false });
    expect(send(add("b"), { base: lost.cursor })).toMatchObject({ status: "applied", changed: true });
  });

  it("does not settle a conflict by a choice made on the one it lost, though the id and revision are the same", () => {
    const { shared, lost } = restored();
    const [conflict] = snapshot().conflicts;
    expect(conflict).toMatchObject({ conflictId: lost.conflicts[0]?.conflictId, revision: lost.conflicts[0]?.revision });
    const settle = (seen: SceneCursor, commandId: string) => resolveStoredSceneConflict(db, {
      ...scope, nodeId: NODE, clientId: desktop, at: AT, conflictId: conflict?.conflictId ?? "", commandId, after: seen,
      expectedRevision: conflict?.revision ?? 0, choice: { use: "draft", commandId: "cmd_tablet" as never },
    });
    expect(settle(lost.cursor, "cmd_r1")).toMatchObject({ ok: false, code: "CONFLICT_CHANGED" });
    // One from before the conflict was there cannot have shown it either.
    expect(settle(shared, "cmd_r2")).toMatchObject({ ok: false, code: "CONFLICT_CHANGED" });
    expect(settle(snapshot().cursor, "cmd_r3")).toMatchObject({ ok: true, resolvedRevision: 5, resolvedCursor: snapshot().cursor });
    expect(snapshot()).toMatchObject({ items: [{ title: "Class trip" }], conflicts: [] });
  });
});

describe("work a scene shows", () => {
  function runningTask(): void {
    createConversation(db, { conversationId: "conv_1", homeNodeId: NODE, at: AT });
    upsertTask(db, {
      taskId: "task_1", conversationId: "conv_1", homeNodeId: NODE, state: "running", revision: 3, goal: "Review the report", createdAt: AT, updatedAt: AT,
    } as never);
  }
  const taskItem = add("task", { target: { kind: "task", nodeId: NODE, taskId: "task_1" } });

  it("goes on after its item is taken away, and nothing about it is written by any scene command", () => {
    runningTask();
    const before = getTask(db, "task_1");
    const commands = () => allRows(db, "SELECT * FROM commands");
    const events = () => allRows(db, "SELECT * FROM events");
    send(taskItem);
    send({ type: "item.remove", itemId: id("task") });
    send(taskItem, { commandId: "cmd_again" });
    readSceneChanges(db, { ...scope, after: SCENE_ORIGIN });
    expect(getTask(db, "task_1")).toEqual(before);
    expect(before?.state).toBe("running");
    expect([commands(), events()]).toEqual([[], []]);
  });

  it("is as it was after a restart, with the same answers to the same commands", () => {
    runningTask();
    const first = send(taskItem, { commandId: "cmd_place", base: SCENE_ORIGIN });
    const base = snapshot().cursor;
    send(rename("task", "Report"));
    send(rename("task", "Review"), { base, clientId: tablet });
    const before = snapshot();
    closeDatabase(db);
    db = open();
    expect(snapshot()).toEqual(before);
    expect(send(taskItem, { commandId: "cmd_place", base: SCENE_ORIGIN })).toEqual(first);
    expect(snapshot()).toEqual(before);
    expect(getTask(db, "task_1")?.state).toBe("running");
  });
});

describe("where a screen is looking", () => {
  const view = (extra: object = {}) =>
    ({ v: 1, camera: { x: 5, y: 6 }, zoom: 0.5, selection: [id("a"), id("b")], focusItemId: id("b"), collapsedGroupIds: [], ...extra }) as never;

  it("is kept for each screen, moves no revision, and is in nothing another screen reads", () => {
    send(add("a"));
    send(add("b"));
    const { revision } = snapshot();
    expect(writeSceneView(db, { ...scope, clientId: "client_desktop", view: view(), at: AT })).toBe(true);
    expect(readSceneView(db, { ...scope, clientId: "client_desktop" })).toEqual({ view: view(), savedAt: AT });
    expect(readSceneView(db, { ...scope, clientId: "client_tablet" })).toMatchObject({ savedAt: null, view: { zoom: 1, selection: [] } });
    expect(snapshot().revision).toBe(revision);
    expect(JSON.stringify([snapshot(), readSceneChanges(db, { ...scope, after: SCENE_ORIGIN })])).not.toMatch(/camera|zoom|selection/);
  });

  it("forgets what has left the scene, and screens past the limit", () => {
    send(add("a"));
    send(add("b"));
    writeSceneView(db, { ...scope, clientId: "client_desktop", view: view(), at: AT });
    send({ type: "item.remove", itemId: id("b") });
    expect(readSceneView(db, { ...scope, clientId: "client_desktop" })?.view).toMatchObject({ selection: ["sitem_a"], focusItemId: null });
    for (let index = 0; index < WORKSPACE_LIMITS.viewsPerScene; index += 1) {
      writeSceneView(db, { ...scope, clientId: `client_${index}`, view: view(), at: after(1 + index) });
    }
    expect(allRows(db, "SELECT client_id FROM scene_view_states")).toHaveLength(WORKSPACE_LIMITS.viewsPerScene);
    expect(readSceneView(db, { ...scope, clientId: "client_desktop" })?.savedAt).toBeNull();
    expect(writeSceneView(db, { sceneId: "scene_none", ownerPrincipalId: OWNER, clientId: "client_1", view: view(), at: AT })).toBe(false);
  });
});

describe("kept references", () => {
  const reference = { v: 1, handle: "rref_1", nodeId: NODE, label: "Q3 report" } as never;

  it("stay until revoked, and go with the conversation they came from", () => {
    createConversation(db, { conversationId: "conv_1", homeNodeId: NODE, at: AT });
    const keep = (handle: string, conversationId: string | undefined) =>
      keepResourceReference(db, {
        reference: { ...(reference as object), handle } as never, ownerPrincipalId: OWNER, resourceId: "task_1", conversationId, at: AT,
      });
    keep("rref_1", "conv_1");
    keep("rref_2", undefined);
    keep("rref_3", undefined);
    expect(revokeKeptResourceReference(db, "rref_3", AT)).toBe(true);
    expect(revokeKeptResourceReference(db, "rref_3", AT)).toBe(false);
    keep("rref_3", undefined);
    expect(getKeptResourceReference(db, "rref_3")?.revokedAt).toBe(AT);
    expect(listKeptResourceReferences(db, OWNER).map((kept) => kept.reference.handle)).toEqual(["rref_2", "rref_1"]);
    transaction(db, () => deleteConversationRows(db, "conv_1"));
    expect(getKeptResourceReference(db, "rref_1")).toBeUndefined();
    expect(getKeptResourceReference(db, "rref_2")).toBeDefined();
  });
});

describe("a database from before workspaces", () => {
  const VERSION = MIGRATIONS.find((migration) => migration.name === "workspace_scenes")?.version ?? 0;
  /** What the previous build knows: every migration before this one. */
  const PREVIOUS = MIGRATIONS.filter((migration) => migration.version < VERSION);
  const grant = {
    grantId: "grant_1", ownerPrincipalId: OWNER, senderNodeId: NODE, receiverNodeId: "node_peer", capabilityRefs: ["calendar.events.list@1"],
    resources: [], allowedDataClasses: ["internal"], expiresAt: after(30), maxDelegationDepth: 1,
  } as never;

  function seed(database: Database): void {
    createConversation(database, { conversationId: "conv_old", homeNodeId: NODE, title: "Old chat", at: AT } as never);
    for (const [index, text] of ["Hello", "Hi, how can I help?"].entries()) {
      appendMessage(database, {
        messageId: `msg_${index}`, conversationId: "conv_old", role: index === 0 ? "user" : "assistant", authorNodeId: NODE, delivery: "final",
        blocks: [{ type: "text", text }], createdAt: AT,
      } as never, index + 1);
    }
    upsertWidgetInstance(database, {
      instanceId: "winst_1", definitionRef: { id: "canvas.chart", version: "1.0.0", packageDigest: `sha256:${"b".repeat(64)}` }, ownerNodeId: NODE,
      ownerPrincipalId: OWNER, revision: 1, presentationRevision: 1, dataRevision: 1, actionBindingRevision: 1, lifecycle: "active",
    } as never, AT);
    createPin(database, { pinId: "pin_1", conversationId: "conv_old", instanceId: "winst_1", displayMode: "compact", position: 0, refreshPolicy: "manual", createdAt: AT });
    upsertGrant(database, grant, AT);
    upsertArtifact(database, {
      artifactId: "art_1", digest: `sha256:${"a".repeat(64)}`, sizeBytes: 12, mimeType: "text/plain", classification: "internal", originNodeId: NODE, createdAt: AT,
    });
  }
  const contents = (database: Database) => ({
    conversation: getConversation(database, "conv_old"),
    messages: messagesSince(database, "conv_old", 0),
    pins: listPins(database, "conv_old"),
    widget: getWidgetInstance(database, "winst_1"),
    grants: activeGrants(database, NODE, AT),
    artifact: getArtifact(database, "art_1"),
  });
  const schemaOf = (database: Database) =>
    allRows<{ name: string; sql: string | null }>(database, "SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name");

  it("keeps its history, pins, permissions and artifacts, and goes back to a build that has never heard of scenes from the backup", () => {
    const path = join(dir, "old.sqlite");
    let old = openDatabase({ path });
    migrate(old, PREVIOUS);
    seed(old);
    const before = contents(old);
    expect(before.messages).toHaveLength(2);
    expect([before.pins, before.grants]).toMatchObject([[{ pinId: "pin_1" }], [{ grantId: "grant_1" }]]);
    const schema = schemaOf(old);
    const backup = join(dir, "before-upgrade");
    const manifest = createBackup({ db: old, destination: backup, now: () => AT });

    // Upgrade, and use what is new.
    expect(migrate(old, MIGRATIONS.filter((migration) => migration.version <= VERSION)).applied).toEqual([VERSION]);
    expect(schemaOf(old).filter((entry) => schema.some((known) => known.name === entry.name)), "scenes alter no table that was there").toEqual(schema);
    migrate(old);
    expect(contents(old)).toEqual(before);
    ensureDefaultWorkspace(old, { homeNodeId: NODE, ownerPrincipalId: OWNER, workspaceId: "ws_1", sceneId: "scene_1", at: AT });
    const placed = applySceneCommands(old, {
      sceneId: "scene_1", ownerPrincipalId: OWNER, nodeId: NODE, clientId: desktop, at: AT,
      commands: [sceneCommandSchema.parse({ v: 1, commandId: "cmd_1", base: SCENE_ORIGIN, ...add("chat", { target: { kind: "conversation", nodeId: NODE, conversationId: "conv_old" } }) })],
    });
    expect(placed).toMatchObject({ ok: true, outcomes: [{ status: "applied" }] });
    closeDatabase(old);

    // The previous build does not run on the upgraded database, and leaves everything in it as it was.
    old = openDatabase({ path });
    expect(() => migrate(old, PREVIOUS)).toThrow(DatabaseIsNewerError);
    expect(contents(old)).toEqual(before);
    expect(allRows(old, "PRAGMA foreign_key_check")).toEqual([]);
    closeDatabase(old);

    // So this build finds the scene where it was left.
    old = openDatabase({ path });
    expect(migrate(old).applied).toEqual([]);
    expect(readSceneSnapshot(old, { sceneId: "scene_1", ownerPrincipalId: OWNER })?.items).toMatchObject([{ target: { conversationId: "conv_old" } }]);
    closeDatabase(old);

    // The backup taken before the upgrade restores for the previous build as it was, and upgrades again for this one.
    expect(verifyBackup(backup)).toMatchObject({ ok: true, schemaVersion: VERSION - 1 });
    expect(checkRestoreCompatibility(manifest, VERSION - 1)).toEqual({ ok: true, action: "none" });
    expect(checkRestoreCompatibility(manifest, VERSION)).toEqual({ ok: true, action: "migrate-forward" });
    const restored = join(dir, "restored.sqlite");
    copyFileSync(join(backup, "backup.sqlite"), restored);
    const back = openDatabase({ path: restored });
    expect(migrate(back, PREVIOUS).applied).toEqual([]);
    expect(currentSchemaVersion(back)).toBe(VERSION - 1);
    expect(contents(back)).toEqual(before);
    closeDatabase(back);
  });

  it("rolls back across the steps that only added tables to a build that has never heard of scenes, and forward again", () => {
    const path = join(dir, "old.sqlite");
    let old = openDatabase({ path });
    migrate(old, PREVIOUS);
    seed(old);
    const before = contents(old);
    // Everything up to the first step an older build cannot live with.
    const raised = MIGRATIONS.find((migration) => migration.version > VERSION && !migration.reversible)?.version ?? Infinity;
    const onlyAdded = MIGRATIONS.filter((migration) => migration.version < raised);
    expect(migrate(old, onlyAdded).applied.length).toBeGreaterThan(1);
    ensureDefaultWorkspace(old, { homeNodeId: NODE, ownerPrincipalId: OWNER, workspaceId: "ws_1", sceneId: "scene_1", at: AT });
    const place = (commandId: string, name: string, base: SceneCursor) => applySceneCommands(old, {
      sceneId: "scene_1", ownerPrincipalId: OWNER, nodeId: NODE, clientId: desktop, at: AT,
      commands: [sceneCommandSchema.parse({ v: 1, commandId, base, ...add(name, { target: { kind: "conversation", nodeId: NODE, conversationId: "conv_old" } }) })],
    });
    expect(place("cmd_1", "chat", SCENE_ORIGIN)).toMatchObject({ ok: true, outcomes: [{ status: "applied" }] });
    closeDatabase(old);

    // The previous build opens it: it applies nothing, reads everything and still writes.
    old = openDatabase({ path });
    expect(migrate(old, PREVIOUS)).toEqual({ from: raised - 1, to: raised - 1, applied: [] });
    expect(contents(old)).toEqual(before);
    createConversation(old, { conversationId: "conv_after", homeNodeId: NODE, at: AT });
    // A build that knew scenes and not their histories changed one while it was in use.
    old.prepare("UPDATE workspace_scenes SET revision = revision + 1 WHERE scene_id = 'scene_1'").run();
    expect(allRows(old, "PRAGMA foreign_key_check")).toEqual([]);
    closeDatabase(old);

    // And back again: the scene is where it was left and takes the next change, beside what the older build wrote.
    old = openDatabase({ path });
    expect(migrate(old, onlyAdded).applied).toEqual([]);
    expect(getConversation(old, "conv_after")).toBeDefined();
    const returned = readSceneSnapshot(old, { sceneId: "scene_1", ownerPrincipalId: OWNER });
    expect(returned?.items).toMatchObject([{ target: { conversationId: "conv_old" } }]);
    expect(place("cmd_2", "again", returned!.cursor)).toMatchObject({ ok: true, outcomes: [{ status: "applied" }] });
    closeDatabase(old);
  });

  it("gains nothing until somebody opens the workspace", () => {
    const fresh = openDatabase({ path: join(dir, "fresh.sqlite") });
    migrate(fresh);
    for (const table of ["workspaces", "workspace_scenes", "scene_items", "kept_resource_references"]) {
      expect(allRows(fresh, `SELECT * FROM ${table}`), table).toEqual([]);
    }
    closeDatabase(fresh);
  });
});
