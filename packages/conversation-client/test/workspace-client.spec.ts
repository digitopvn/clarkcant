import {
  SCENE_ORIGIN,
  WORKSPACE_LIMITS,
  revisionOfCursor,
  sceneCursor,
  type SceneCommandRequest,
  type SceneEdit,
  type SceneItemId,
  type SceneSnapshot,
  type WorkspaceClientId,
} from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { GatewayClient } from "../src/api.ts";
import { replaceableDraft, webSceneDraftStorage, type SceneDraft, type StoredSceneDrafts } from "../src/workspace/scene-drafts.ts";
import { ShownScenes, mergeShownScenes } from "../src/workspace/shown-scenes.ts";
import {
  WorkspaceAnswerError,
  createSceneStore,
  createWorkspaceApi,
  newSceneGroupId,
  newSceneItemId,
  workspaceClientId,
  type WorkspaceRequest,
} from "../src/workspace/index.ts";

/**
 * The client's side of the workspace alone: what it makes of answers it did not expect, and what it keeps. The same
 * store against the node's real routes is in `apps/runtime/test/workspace-client.spec.ts`.
 */

const at = "2026-12-01T09:00:00.000Z";
const revisions = (revision: number) => ({ title: revision, note: revision, position: revision, size: revision, order: revision, group: revision, pinned: revision });
const item = (name: string, more: object = {}) => ({
  itemId: `sitem_${name}`, target: { kind: "note" }, title: name, note: null, position: { x: 0, y: 0 }, size: { width: 10, height: 10 }, z: 1,
  groupId: null, pinned: false, revision: 1, fieldRevisions: revisions(1), createdAt: at, updatedAt: at, ...more,
});
/** One letter for each history. */
const cursor = (revision: number, history = "a") => sceneCursor(revision, history.repeat(32));
const snapshot = (more: object = {}) => ({
  v: 1, sceneId: "scene_1", workspaceId: "ws_1", revision: 1, cursor: cursor(1), retainedFrom: 0, items: [item("a")], groups: [], conflicts: [], lastLayout: null, ...more,
});
const workspace = { v: 1, workspaceId: "ws_1", homeNodeId: "node_1", defaultSceneId: "scene_1", createdAt: at };
const refusal = (status: number, code: string) => Object.assign(new Error(code), { status, code });

describe("reading the node's answers", () => {
  const answering = (answer: unknown) => createWorkspaceApi(() => Promise.resolve(answer));

  it("ignores a field it does not know, and names an item it cannot show instead of guessing at it", async () => {
    const newer = item("hologram", { target: { kind: "hologram", nodeId: "node_1" } });
    const answer = { workspace: { ...workspace, colour: "blue" }, scene: snapshot({ items: [item("a", { rotation: 4 }), newer], weather: "sunny" }) };
    const { workspace: read, scene, unreadableItemIds } = await answering(answer).open();
    expect(read).toEqual(workspace);
    expect(scene.items.map((entry) => entry.itemId)).toEqual(["sitem_a"]);
    expect(scene.items[0]).not.toHaveProperty("rotation");
    expect(unreadableItemIds).toEqual(["sitem_hologram"]);
  });

  it("stops showing an item that changed into one it cannot show", async () => {
    const delta = {
      v: 1, sceneId: "scene_1", from: cursor(1), revision: 2, cursor: cursor(2), retainedFrom: 0, items: [item("a", { target: { kind: "hologram" } })],
      removedItemIds: [], groups: [], removedGroupIds: [], conflicts: [], closedConflictIds: [],
    };
    expect(await answering(delta).changes("scene_1", cursor(1))).toMatchObject({ delta: { items: [], removedItemIds: ["sitem_a"] }, unreadableItemIds: ["sitem_a"] });
  });

  it("says so when the answer is not one", async () => {
    for (const answer of [undefined, [], "ok", {}, { workspace, scene: snapshot({ revision: "two" }) }, { workspace, scene: snapshot({ cursor: 1 }) }]) {
      await expect(answering(answer).open()).rejects.toBeInstanceOf(WorkspaceAnswerError);
    }
    const reference = { v: 1, handle: "rref_1", approvedBy: "nobody" };
    await expect(answering({ reference, kept: true }).references.keep("rref_1")).rejects.toBeInstanceOf(WorkspaceAnswerError);
  });

  it("goes through the gateway client with its token, and a refusal keeps its code", async () => {
    const asked: [string, RequestInit | undefined][] = [];
    const client = new GatewayClient({
      baseUrl: "http://node.test",
      token: "token",
      fetchImpl: ((url: string, init?: RequestInit) => {
        asked.push([url, init]);
        return Promise.resolve(Response.json({ code: "REFERENCE_REVOKED", message: "it was revoked" }, { status: 410 }));
      }) as typeof fetch,
    });
    await expect(client.workspace.references.revoke("rref_a/b")).rejects.toMatchObject({ status: 410, code: "REFERENCE_REVOKED" });
    expect(asked[0]?.[0]).toBe("http://node.test/workspace/references/rref_a%2Fb");
    expect(asked[0]?.[1]).toMatchObject({ method: "DELETE", headers: { authorization: "Bearer token" } });
    expect(asked[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("a node that will not read a request", () => {
  /** An older node: it refuses a whole request for one command it has not heard of. */
  function olderNode() {
    const applied: string[] = [];
    let requests = 0;
    const request: WorkspaceRequest = (_method, path, body) => {
      if (path === "/workspace") return Promise.resolve({ workspace, scene: snapshot({ revision: 0, cursor: SCENE_ORIGIN, items: [] }) });
      if (path.includes("/views/")) return Promise.resolve({ view: { v: 1, camera: { x: 0, y: 0 }, zoom: 1, selection: [], focusItemId: null, collapsedGroupIds: [] }, savedAt: null });
      if (!path.endsWith("/commands")) return Promise.reject(refusal(404, "NOT_FOUND"));
      requests += 1;
      const { commands, after } = body as SceneCommandRequest;
      if (commands.some((command) => command.type === "item.pin")) return Promise.reject(refusal(400, "INVALID_SCHEMA"));
      applied.push(...commands.map((command) => command.type));
      const revision = revisionOfCursor(after);
      const outcomes = commands.map(({ commandId }) => ({ commandId, status: "applied", revision, cursor: after, changed: false, skippedItemIds: [] }));
      const delta = { v: 1, sceneId: "scene_1", from: after, revision, cursor: after, retainedFrom: 0, items: [], removedItemIds: [], groups: [], removedGroupIds: [], conflicts: [], closedConflictIds: [] };
      return Promise.resolve({ outcomes, revision, delta });
    };
    return { api: createWorkspaceApi(request), applied, requests: () => requests };
  }

  it("holds up only the edit it does not know", async () => {
    const node = olderNode();
    const store = createSceneStore({ api: node.api, clientId: "client_1" as WorkspaceClientId });
    await store.refresh();
    const itemId = "sitem_a" as SceneItemId;
    const edits: SceneEdit[] = [
      { type: "item.rename", itemId, title: "One" }, { type: "item.pin", itemId, pinned: true }, { type: "note.edit", itemId, note: "Two" },
    ];
    for (const edit of edits) store.dispatch(edit);
    await store.flush();
    expect(node.applied).toEqual(["item.rename", "note.edit"]);
    expect(store.getState()).toMatchObject({ status: "live", unsent: 0, refused: [{ code: "INVALID_SCHEMA", edit: { type: "item.pin" } }] });
    expect(node.requests()).toBe(4);
    store.close();
  });

  it("gets a long queue in requests it accepts", async () => {
    const node = olderNode();
    const store = createSceneStore({ api: node.api, clientId: "client_1" as WorkspaceClientId });
    await store.refresh();
    const long = "x".repeat(WORKSPACE_LIMITS.noteMaxChars);
    for (let index = 0; index < 120; index += 1) store.dispatch({ type: "note.edit", itemId: newSceneItemId(), note: "ngắn" });
    for (let index = 0; index < 80; index += 1) store.dispatch({ type: "note.edit", itemId: newSceneItemId(), note: long.replaceAll("x", "ế") });
    await store.flush();
    expect(node.applied).toHaveLength(200);
    // Two requests of 50, then the rest by size: 24 kB of note each, under half a megabyte a request.
    expect(node.requests()).toBeGreaterThan(5);
    store.close();
  });

  it("has a limit to how much can wait", async () => {
    const node = olderNode();
    const store = createSceneStore({ api: node.api, clientId: "client_1" as WorkspaceClientId });
    await store.refresh();
    const results = Array.from({ length: 1_001 }, () => store.dispatch({ type: "item.remove", itemId: newSceneItemId() }));
    expect(results.at(-2)).toMatchObject({ ok: true });
    expect(results.at(-1)).toMatchObject({ ok: false, code: "QUEUE_FULL" });
    store.close();
  });
});

describe("drafts", () => {
  const draft = (edit: object, sent = false): SceneDraft =>
    ({ command: { v: 1, commandId: "cmd_1", base: SCENE_ORIGIN, ...edit }, clientId: "client_1", madeAt: 0, seenFrom: 0, sent }) as unknown as SceneDraft;
  const move = (name: string) => ({ type: "item.move", itemId: `sitem_${name}`, position: { x: 1, y: 1 } });
  const edit = (value: object) => value as SceneEdit;

  it("become one for one part, and only while nothing after them depends on the first", () => {
    expect(replaceableDraft([draft(move("a")), draft(move("b"))], edit(move("a")))).toBe(0);
    expect(replaceableDraft([draft(move("a"), true)], edit(move("a")))).toBe(-1);
    expect(replaceableDraft([draft(move("a")), draft({ type: "item.group", itemIds: ["sitem_a"], groupId: "sgrp_1" })], edit(move("a")))).toBe(-1);
    expect(replaceableDraft([draft(move("a"))], edit({ type: "item.resize", itemId: "sitem_a", size: { width: 1, height: 1 } }))).toBe(-1);
    expect(replaceableDraft([draft({ type: "item.reorder", itemId: "sitem_a", to: "forward" })], edit({ type: "item.reorder", itemId: "sitem_a", to: "forward" }))).toBe(-1);
  });

  it("survive a storage that is full, blocked or holds something else", () => {
    const blocked = () => { throw new Error("blocked"); };
    const storage = webSceneDraftStorage({ getItem: blocked, setItem: blocked, removeItem: blocked }, "drafts");
    expect(storage.load()).toBeUndefined();
    expect(() => storage.save({ drafts: [], refused: [] })).not.toThrow();
    const holding = (value: string) => webSceneDraftStorage({ getItem: () => value, setItem: blocked, removeItem: blocked }, "drafts").load();
    expect(holding("{not json")).toBeUndefined();
    const good = { v: 1, commandId: "cmd_1", base: cursor(3), ...move("a") };
    const kept = holding(JSON.stringify({
      drafts: [{ command: good, clientId: "client_1", madeAt: 7, sent: true }, { command: { ...good, type: "item.explode" }, clientId: "client_1" }, null],
      refused: [{ commandId: "cmd_2", edit: move("b"), code: "ITEM_REMOVED", message: "gone" }, { commandId: "cmd_3" }],
      seen: [{ number: 3, cursor: cursor(3) }, { number: "4", cursor: cursor(4) }, { number: 5, cursor: "5" }],
    }));
    expect(kept).toEqual({
      drafts: [{ command: good, clientId: "client_1", madeAt: 7, sent: true }],
      refused: [{ commandId: "cmd_2", edit: move("b"), code: "ITEM_REMOVED", message: "gone" }],
      seen: [{ number: 3, cursor: cursor(3) }],
    });
  });
});

describe("pages that share a storage", () => {
  const kept = new Map<string, string>();
  const open = () => webSceneDraftStorage({ getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value), removeItem: (key) => void kept.delete(key) }, "drafts");
  const draft = (commandId: string, madeAt: number) => ({
    command: { v: 1, commandId, base: SCENE_ORIGIN, type: "note.edit", itemId: "sitem_a", note: commandId }, clientId: "client_1", madeAt, sent: false,
  }) as unknown as StoredSceneDrafts["drafts"][number];
  const refused = { commandId: "cmd_old", edit: { type: "note.edit", itemId: "sitem_a", note: "cmd_old" } as SceneEdit, code: "ITEM_REMOVED", message: "gone" };

  it("leave what waits there in the order it was written, though one still holds words the other has changed since", () => {
    kept.clear();
    const [first, second] = [open(), open()];
    first.save({ drafts: [draft("cmd_old", 1)], refused: [] });
    second.load();
    first.save({ drafts: [draft("cmd_new", 2)], refused: [] });
    second.save({ drafts: [draft("cmd_old", 1), draft("cmd_other", 3)], refused: [] });
    const waiting = () => open().load()?.drafts.map(({ command }) => command.commandId);
    expect(waiting()).toEqual(["cmd_old", "cmd_new", "cmd_other"]);
    first.save({ drafts: [draft("cmd_new", 2), draft("cmd_last", 4)], refused: [] });
    expect(waiting()).toEqual(["cmd_new", "cmd_other", "cmd_last"]);
  });

  it("do not clear away what the other was refused because they had it waiting too", () => {
    kept.clear();
    const [first, second] = [open(), open()];
    first.save({ drafts: [draft("cmd_old", 1)], refused: [] });
    second.load();
    first.save({ drafts: [], refused: [refused] });
    second.save({ drafts: [], refused: [] });
    expect(open().load()?.refused).toEqual([refused]);
    first.save({ drafts: [], refused: [] });
    expect(open().load()?.refused).toEqual([]);
  });
});

describe("the numbers a host knows scenes by", () => {
  it("are the node's revisions until it gives one out again, and then go on from the last", () => {
    const scenes = new ShownScenes();
    expect([3, 5].map((revision) => scenes.numberOf(cursor(revision)))).toEqual([3, 5]);
    expect(scenes.numberOf(cursor(5))).toBe(5);
    // The node went back to revision 3 and has made others since.
    expect([5, 6].map((revision) => scenes.numberOf(cursor(revision, "b")))).toEqual([6, 7]);
    expect(scenes.numberOf(cursor(40, "b"))).toBe(40);
    expect(scenes.at(5)).toEqual({ cursor: cursor(5), revision: 5 });
    expect(scenes.at(6)).toEqual({ cursor: cursor(5, "b"), revision: 5 });
    // One never given out: the last scene before it, so that no more is taken as seen than was.
    expect(scenes.at(4)).toEqual({ cursor: cursor(3), revision: 3 });
    expect(scenes.at(2)).toEqual({ cursor: SCENE_ORIGIN, revision: 0 });
  });

  it("outlive the page, and one that two pages gave to different scenes stands for neither", () => {
    const [first, second] = [new ShownScenes(), new ShownScenes()];
    for (const scenes of [first, second]) scenes.numberOf(cursor(5));
    first.numberOf(cursor(6));
    second.numberOf(cursor(6, "b"));
    second.numberOf(cursor(9, "b"));
    const reopened = new ShownScenes(mergeShownScenes(first.kept(), second.kept()));
    expect([5, 6, 9].map((number) => reopened.at(number).cursor)).toEqual([cursor(5), SCENE_ORIGIN, cursor(9, "b")]);
    expect(reopened.numberOf(cursor(6))).toBe(10);
  });

  it("say of a scene from an earlier history that nothing the node holds now was seen on it, and which came first", () => {
    const scenes = new ShownScenes();
    for (const revision of [3, 5]) scenes.numberOf(cursor(revision));
    const moved = scenes.startOver();
    scenes.numberOf(cursor(4, "b"));
    const [older, newer, now] = [3, 5, 6].map((number) => scenes.at(number).revision);
    expect([older, newer]).toEqual([moved(3), moved(5)]);
    expect(older).toBeLessThan(newer ?? 0);
    expect(newer).toBeLessThan(0);
    expect(now).toBe(4);
  });
});

describe("a screen's id", () => {
  it("is made once and read back, and a storage that is blocked still gives one", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: () => undefined };
    const first = workspaceClientId(storage);
    expect(workspaceClientId(storage)).toBe(first);
    kept.set("clarkcant.workspace.client", "not an id");
    expect(workspaceClientId(storage)).not.toBe(first);
    const blocked = () => { throw new Error("blocked"); };
    expect(workspaceClientId({ getItem: blocked, setItem: blocked, removeItem: blocked })).toMatch(/^client_[0-9a-f]{32}$/);
    expect(new Set([newSceneItemId(), newSceneItemId(), newSceneGroupId()]).size).toBe(3);
  });
});

/** The fixture is what the contract says a snapshot is, so the tests above fail for the reason they name. */
it("the fixture snapshot is a real one", async () => {
  const read = await createWorkspaceApi(() => Promise.resolve(snapshot())).snapshot("scene_1");
  expect(read.scene).toEqual(snapshot() as unknown as SceneSnapshot);
});
