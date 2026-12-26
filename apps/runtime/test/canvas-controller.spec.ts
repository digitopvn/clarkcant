import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CanvasChangeStep, SceneItem, SceneItemId, WorkspaceClientId } from "@clarkcant/contracts";
import { createConversation, createPin, recordWorkRun, upsertArtifact, upsertTask, upsertWidgetInstance } from "@clarkcant/storage";

import { createCanvasController, type CanvasController, type CanvasControllerDeps } from "../../../packages/conversation-client/src/canvas/canvas-controller.ts";
import type { CanvasResult } from "../../../packages/conversation-client/src/canvas/canvas-results.ts";
import { storageOr } from "../../../packages/conversation-client/src/canvas/canvas-state.ts";
import { LIVE_LIMIT, LIVE_ZOOM } from "../../../packages/conversation-client/src/canvas/live-budget.ts";
import { MESSAGES_CANVAS_CHANGE_VI } from "../../../packages/conversation-client/src/i18n/messages-canvas-change.ts";
import { MESSAGES_CANVAS_VI } from "../../../packages/conversation-client/src/i18n/messages-canvas.ts";
import { MESSAGES_COMPOSITION_VI } from "../../../packages/conversation-client/src/i18n/messages-composition.ts";
import { createViewChanges } from "../../../packages/conversation-client/src/canvas/view-changes.ts";
import { fakeView } from "../../../packages/conversation-client/test/canvas/fake-view-node.ts";
import { createWorkspaceApi, type TextStorage, type WorkspaceApi } from "../../../packages/conversation-client/src/workspace/index.ts";
import { GatewayError } from "../../../packages/conversation-client/src/api.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/** What the canvas does when asked, against the node's real routes and database: one person, on one or two screens. */

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let clock: number;
const open: CanvasController[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-canvas-"));
  clock = Date.parse("2026-12-01T09:00:00.000Z");
  services = bootNodeServices({ dataDir: dir, label: "canvas test node" });
  deps = { services, now: () => new Date((clock += 1000)).toISOString() as never };
  createConversation(services.runtime.db, { conversationId: "conv_1", homeNodeId: services.runtime.identity.nodeId, at: moment(), title: "Kế hoạch mở quán" });
});
afterEach(async () => {
  for (const controller of open.splice(0)) controller.dispose();
  services.runtime.close();
  await removeTestDirectory(dir);
});

const moment = () => new Date(clock).toISOString() as never;
const vi_: Readonly<Record<string, string>> = { ...MESSAGES_CANVAS_VI, ...MESSAGES_CANVAS_CHANGE_VI, ...MESSAGES_COMPOSITION_VI };

interface Screen {
  canvas: CanvasController;
  api: WorkspaceApi;
  wire: { online: boolean };
  tab: TextStorage;
  device: TextStorage;
  latest: { result: CanvasResult | undefined };
  items(): readonly SceneItem[];
  titled(title: string): SceneItem;
  synced(): Promise<void>;
}

function screen(name: string, storage: { tab?: TextStorage; device?: TextStorage; views?: CanvasControllerDeps["views"] } = {}): Screen {
  const wire = { online: true };
  const latest: Screen["latest"] = { result: undefined };
  const { tab = storageOr(() => undefined), device = storageOr(() => undefined), views } = storage;
  const api = createWorkspaceApi(async (method, path, body) => {
    if (!wire.online) throw new TypeError("fetch failed");
    const [pathname = "", search = ""] = path.split("?");
    const response = await handleRequest(deps, {
      method,
      path: pathname,
      query: Object.fromEntries(new URLSearchParams(search)),
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
      body: body === undefined ? "" : JSON.stringify(body),
    });
    const answer = JSON.parse(JSON.stringify(response.body)) as { code?: string; message?: string };
    if (response.status >= 400) throw Object.assign(new Error(answer.message), { status: response.status, code: answer.code });
    return answer;
  });
  const canvas = createCanvasController({
    api, clientId: `client_${name}` as WorkspaceClientId, tab, device, text: () => (key) => vi_[key] ?? key, latestResult: () => latest.result, now: () => new Date((clock += 1000)), ...(views === undefined ? {} : { views }),
  });
  open.push(canvas);
  const items = () => canvas.getState().store?.scene?.items ?? [];
  return {
    canvas, api, wire, tab, device, latest, items,
    titled: (title) => {
      const item = items().find((entry) => entry.title === title);
      if (item === undefined) throw new Error(`${title} is not on the canvas`);
      return item;
    },
    synced: () => vi.waitFor(() => expect(canvas.getState().store).toMatchObject({ status: "live", unsent: 0 })),
  };
}

/** A screen with the canvas open, which has read the scene. */
async function opened(name = "desktop", storage: Parameters<typeof screen>[1] = {}): Promise<Screen> {
  const made = screen(name, storage);
  made.canvas.setArea({ width: 1200, height: 800 });
  made.canvas.open();
  await made.synced();
  return made;
}

let counter = 0;
const DIGEST = `sha256:${"c".repeat(64)}`;
function photo(title: string): CanvasResult {
  const artifactId = `art_${String((counter += 1))}`;
  upsertArtifact(services.runtime.db, {
    artifactId, digest: DIGEST, sizeBytes: 12, mimeType: "image/png", classification: "internal", originNodeId: services.runtime.identity.nodeId, blobPath: `blobs/${artifactId}`, createdAt: moment(),
  } as never);
  return { thing: { kind: "artifact", artifactId, revision: DIGEST }, title };
}

function widget(title: string): CanvasResult {
  const { db, identity } = services.runtime;
  const instanceId = `winst_${String((counter += 1))}`;
  upsertWidgetInstance(db, {
    instanceId, definitionRef: { id: "canvas.table@1", version: "1.0.0", packageDigest: `sha256:${"b".repeat(64)}` }, ownerNodeId: identity.nodeId, ownerPrincipalId: identity.ownerPrincipalId,
    revision: 1, presentationRevision: 1, dataRevision: 1, actionBindingRevision: 1, props: {}, dataRefs: [], connectionRefs: [], actionBindingIds: [], lifecycle: "active",
  }, moment());
  createPin(db, { pinId: `pin_${instanceId}`, conversationId: "conv_1", instanceId, displayMode: "compact", position: 0, refreshPolicy: "manual", createdAt: moment() });
  return { thing: { kind: "widget", instanceId, conversationId: "conv_1" }, title };
}

async function withNotes(on: Screen, ...titles: string[]): Promise<void> {
  for (const title of titles) {
    on.canvas.addNote();
    const added = on.items().at(-1)!;
    on.canvas.writeNote(added.itemId, `lời của ${title}`);
    on.canvas.keepNote(added.itemId);
    on.canvas.rename("item", added.itemId, title, false);
  }
  await on.synced();
}

describe("putting things on the canvas", () => {
  it("adds a result once, however often it is asked for, and says where it is", async () => {
    const { canvas, items, latest, synced } = await opened();
    latest.result = widget("Doanh thu");
    expect(await canvas.run({ kind: "canvas.add" })).toBe(vi_["canvas.said.added"]);
    expect(await canvas.run({ kind: "canvas.add" })).toBe("“Doanh thu” đã có trên canvas.");
    await synced();
    expect(items()).toHaveLength(1);
    expect(canvas.holds(latest.result.thing)).toBe(true);
  });

  it("puts down files, tasks and background work under their own identity, and nothing over anything else", async () => {
    const { db, identity } = services.runtime;
    const { nodeId } = identity;
    upsertTask(db, { taskId: "task_1", conversationId: "conv_1", homeNodeId: nodeId, state: "running", revision: 1, goal: "Tìm mặt bằng", createdAt: moment(), updatedAt: moment() } as never);
    recordWorkRun(db, { workId: "work_1", nodeId, kind: "background", title: "Đọc báo cáo", requestText: "đọc báo cáo quý", nodeBootId: "boot_1", state: "running", effectful: false, attempt: 0, startedAt: moment() } as never);
    const { canvas, items, synced } = await opened();
    const things: CanvasResult[] = [
      photo("Mặt tiền"),
      { thing: { kind: "task", taskId: "task_1" } },
      { thing: { kind: "background-work", workId: "work_1" } },
      { thing: { kind: "conversation", conversationId: "conv_1" } },
    ];
    for (const thing of things) await canvas.put(thing);
    await synced();
    expect(items().map((item) => item.target.kind)).toEqual(["artifact", "task", "background-work", "conversation"]);
    expect(canvas.getState().store?.refused).toEqual([]);
    const boxes = items().map((item) => ({ ...item.position, ...item.size }));
    for (const [index, a] of boxes.entries()) for (const b of boxes.slice(index + 1)) expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height).toBe(false);
  });

  it("answers in a sentence when there is nothing to add, and when the node cannot be reached", async () => {
    const { canvas } = await opened();
    await expect(canvas.run({ kind: "canvas.add" })).rejects.toThrow(vi_["canvas.problem.noResult"]);
    const away = screen("away");
    away.wire.online = false;
    await expect(away.canvas.run({ kind: "canvas.overview" })).rejects.toThrow(vi_["canvas.problem.away"]);
  });
});

describe("arranging and taking it back", () => {
  it("undoes each move, arrangement, grouping and removal, newest first", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba");
    const { canvas, titled, items, synced } = on;
    const at = () => Object.fromEntries(items().map((item) => [item.title, item.position]));
    const before = at();

    canvas.move([titled("Một").itemId], 900, 40);
    canvas.arrange();
    canvas.group([titled("Hai").itemId, titled("Ba").itemId], { rename: false });
    canvas.remove([titled("Hai").itemId]);
    await synced();
    expect(items().map((item) => item.title)).toEqual(["Một", "Ba"]);

    expect(canvas.undo()).toBe(true);
    expect(titled("Hai")).toMatchObject({ note: "lời của Hai", groupId: titled("Ba").groupId });
    expect(canvas.undo()).toBe(true);
    expect(items().every((item) => item.groupId === null)).toBe(true);
    expect(canvas.undo()).toBe(true);
    expect(at()["Một"]).toEqual({ x: before["Một"]!.x + 900, y: before["Một"]!.y + 40 });
    expect(canvas.undo()).toBe(true);
    expect(at()).toEqual(before);
    for (const title of ["Một", "Hai", "Ba"]) expect(titled(title).note).toBe(`lời của ${title}`);
    await synced();
    expect(canvas.getState().store?.refused).toEqual([]);
  });

  it("brings back what was removed last, though something else was changed since", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai");
    const { canvas, titled, items } = on;
    await expect(canvas.run({ kind: "canvas.undo", canvasRemoval: true })).rejects.toThrow(vi_["canvas.said.nothingRemoved"]);
    canvas.remove([titled("Hai").itemId]);
    canvas.move([titled("Một").itemId], 900, 40);
    const moved = titled("Một").position;

    expect(await canvas.run({ kind: "canvas.undo", canvasRemoval: true })).toBe(vi_["canvas.said.undone"]);
    expect(items().map((item) => item.title).sort()).toEqual(["Hai", "Một"]);
    expect(titled("Một").position, "the move made after the removal stays").toEqual(moved);
  });

  it("takes back what a sentence did, and what was meant instead goes in its place", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba");
    const { canvas, titled, items, synced } = on;
    const titles = () => items().map((item) => item.title);

    await canvas.run({ kind: "canvas.remove", canvasItemIds: [titled("Một").itemId] });
    expect(await canvas.run({ kind: "canvas.undo" })).toBe(vi_["canvas.said.undone"]);
    expect(titles().sort()).toEqual(["Ba", "Hai", "Một"]);

    await canvas.run({ kind: "canvas.remove", canvasItemIds: [titled("Hai").itemId] });
    await canvas.run({ kind: "canvas.remove", canvasItemIds: [titled("Ba").itemId], canvasInstead: true });
    await synced();
    expect(titles()).toContain("Hai");
    expect(titles()).not.toContain("Ba");
    // Moved by hand since: that is not what the sentence did, so it stays.
    const { position } = titled("Hai");
    canvas.move([titled("Hai").itemId], 50, 0);
    await canvas.run({ kind: "canvas.focus", canvasItemId: titled("Hai").itemId, canvasInstead: true });
    expect(titled("Hai").position).toEqual({ x: position.x + 50, y: position.y });
    expect(titles()).toContain("Ba");
  });

  it("still takes back what a sentence did when the page was loaded again before the correction", async () => {
    const before = await opened();
    await withNotes(before, "Một", "Hai", "Ba");
    await before.canvas.run({ kind: "canvas.remove", canvasItemIds: [before.titled("Một").itemId] });
    await before.synced();
    before.canvas.dispose();

    const { canvas, titled, items, synced } = await opened("desktop", before);
    await canvas.run({ kind: "canvas.remove", canvasItemIds: [titled("Hai").itemId], canvasInstead: true });
    await synced();
    expect(items().map((item) => item.title).sort()).toEqual(["Ba", "Một"]);
  });

  it("does again what was taken back, until something new is done", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba");
    const { canvas, titled, items, synced } = on;
    const picture = () => items().map((item) => [item.title, item.note, item.position, item.size, item.pinned, items().filter((other) => other.groupId !== null && other.groupId === item.groupId).map((other) => other.title).sort()]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const steps: (() => unknown)[] = [
      () => canvas.move([titled("Một").itemId], 900, 40),
      () => canvas.resize(titled("Hai").itemId, { width: 500, height: 400 }),
      () => canvas.arrange(),
      () => canvas.group([titled("Hai").itemId, titled("Ba").itemId], { rename: false }),
      () => canvas.rename("item", titled("Một").itemId, "Mốt"),
      () => canvas.pin([titled("Hai").itemId], true),
      () => canvas.remove([titled("Hai").itemId, titled("Mốt").itemId]),
      () => canvas.ungroup([titled("Ba").itemId]),
      () => (canvas.writeNote(titled("Ba").itemId, "viết lại"), canvas.keepNote(titled("Ba").itemId)),
    ];
    const pictures = [picture()];
    for (const step of steps) {
      step();
      pictures.push(picture());
    }
    for (const round of [1, 2]) {
      for (const [at] of steps.entries()) {
        expect(canvas.undo(), `round ${String(round)}, taking back step ${String(steps.length - at)}`).toBe(true);
        expect(picture()).toEqual(pictures[steps.length - at - 1]);
      }
      for (const [at] of steps.entries()) {
        expect(canvas.redo(), `round ${String(round)}, step ${String(at + 1)} again`).toBe(true);
        expect(picture()).toEqual(pictures[at + 1]);
      }
      expect(canvas.redo()).toBe(false);
      expect(canvas.getState().said?.text).toBe(vi_["canvas.said.nothingToRedo"]);
    }
    await synced();
    expect(canvas.getState().store?.refused).toEqual([]);

    canvas.undo();
    expect(canvas.getState().redoable).toBe(true);
    canvas.addNote();
    expect(canvas.getState().redoable).toBe(false);
  });

  it("puts back what was removed as the same thing: still chosen, still the way back, and in the group it was in", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba");
    const { canvas, titled, items, synced } = on;
    const [one, two, three] = [titled("Một").itemId, titled("Hai").itemId, titled("Ba").itemId];
    canvas.group([one, two], { rename: false });
    const { groupId } = titled("Hai");
    canvas.rename("group", groupId!, "Đi chơi");
    canvas.focus(two);
    canvas.focus(three);
    canvas.leaveFocus();
    canvas.select([one, two]);
    await synced();

    canvas.remove([one, two]);
    await synced();
    expect(canvas.getState().store?.view.selection).toEqual([]);
    expect(canvas.undo()).toBe(true);
    await synced();

    expect(items().map((item) => item.itemId).sort()).toEqual([one, two, three].sort());
    expect(titled("Hai").groupId).toBe(groupId);
    expect(canvas.getState().store?.scene?.groups).toMatchObject([{ groupId, title: "Đi chơi" }]);
    expect([...(canvas.getState().store?.view.selection ?? [])].sort()).toEqual([one, two].sort());
    canvas.focus(three);
    expect(canvas.back()).toBe(true);
    expect(canvas.getState().store?.view.focusItemId).toBe(two);
    expect(canvas.getState().store?.refused).toEqual([]);
    expect(canvas.redo(), "and it can be removed again").toBe(true);
    expect(items().map((item) => item.title)).toEqual(["Ba"]);
  });

  it("still takes back a removal after the page was loaded again, and does it again", async () => {
    const before = await opened();
    await withNotes(before, "Một", "Hai");
    before.canvas.move([before.titled("Hai").itemId], 700, 0);
    const { position } = before.titled("Hai");
    before.canvas.remove([before.titled("Hai").itemId]);
    await before.synced();
    before.canvas.dispose();

    const after = screen("desktop", before);
    expect(after.canvas.getState().undoable).toBe(true);
    expect(after.canvas.undo(), "nothing is given up on before the scene is there").toBe(false);
    after.canvas.setArea({ width: 1200, height: 800 });
    after.canvas.open();
    await after.synced();
    expect(after.canvas.undo()).toBe(true);
    expect(after.titled("Hai")).toMatchObject({ note: "lời của Hai", position });
    await after.synced();
    after.canvas.dispose();

    const again = await opened("desktop", before);
    expect(again.canvas.undo(), "the step before it still names the note").toBe(true);
    expect(again.titled("Hai").position.x).toBe(position.x - 700);
    expect(again.canvas.redo()).toBe(true);
    expect(again.canvas.redo()).toBe(true);
    expect(again.items().map((item) => item.title)).toEqual(["Một"]);
    await again.synced();
    expect(again.canvas.getState().store?.refused).toEqual([]);
  });

  it("carries out what is asked in words: undo, redo, ungroup, and a nearer or a further view", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai");
    const { canvas, titled, items } = on;
    canvas.remove([titled("Hai").itemId]);
    expect(await canvas.run({ kind: "canvas.undo" })).toBe(vi_["canvas.said.undone"]);
    expect(items()).toHaveLength(2);
    expect(await canvas.run({ kind: "canvas.redo" })).toBe(vi_["canvas.said.redone"]);
    expect(items()).toHaveLength(1);
    await expect(canvas.run({ kind: "canvas.redo" })).rejects.toThrow(vi_["canvas.said.nothingToRedo"]);

    canvas.select([titled("Một").itemId]);
    await expect(canvas.run({ kind: "canvas.ungroup" })).rejects.toThrow(vi_["canvas.problem.nothingGrouped"]);
    await canvas.run({ kind: "canvas.group" });
    await canvas.run({ kind: "canvas.ungroup" });
    expect(titled("Một").groupId).toBeNull();

    await canvas.run({ kind: "canvas.overview" });
    const [position, before] = [titled("Một").position, canvas.camera()];
    await canvas.run({ kind: "canvas.view", canvasView: "in" });
    expect(canvas.camera().zoom).toBeGreaterThan(before.zoom);
    for (let at = 0; at < 20; at += 1) await canvas.run({ kind: "canvas.view", canvasView: "in" }).catch(() => undefined);
    await expect(canvas.run({ kind: "canvas.view", canvasView: "in" })).rejects.toThrow(vi_["canvas.problem.nearest"]);
    await canvas.run({ kind: "canvas.overview" });
    const { x } = canvas.camera();
    await canvas.run({ kind: "canvas.view", canvasView: "out" });
    await canvas.run({ kind: "canvas.view", canvasView: "out" });
    await expect((async () => {
      for (let at = 0; at < 20; at += 1) await canvas.run({ kind: "canvas.view", canvasView: "left" });
    })(), "it stops while something is still in view").rejects.toThrow(vi_["canvas.problem.nothingThere"]);
    expect(canvas.camera().x).toBeLessThanOrEqual(x);
    expect(titled("Một").position, "only the view moves").toEqual(position);
  });

  it("takes back a change made inside a view when the words came after it, and its own once that is the newer", async () => {
    const tab = storageOr(() => undefined);
    const changes = createViewChanges(() => tab);
    const view = fakeView(() => changes);
    const on = await opened("desktop", { tab, views: { changes, node: view.node } });
    await withNotes(on, "Một");
    view.byHand(7);
    expect(await on.canvas.run({ kind: "canvas.undo" })).toMatch(/^Đã hoàn tác: sửa .+\.$/u);
    expect(view.lengthOfSecondScene()).toBe(10);
    expect(on.items(), "the canvas is as it was").toHaveLength(1);
    expect(await on.canvas.run({ kind: "canvas.redo" })).toMatch(/^Đã làm lại: sửa .+\.$/u);
    expect(view.lengthOfSecondScene()).toBe(7);

    // Refused by the node: nothing is said to be done, and the canvas does not take something of its own back instead.
    view.fail(new GatewayError(409, "CONFLICT", "no"));
    await expect(on.canvas.run({ kind: "canvas.undo" })).rejects.toThrow(vi_["composition.undo.refused"]);
    expect(on.items()).toHaveLength(1);
    expect(view.lengthOfSecondScene()).toBe(7);

    // What the canvas did after the change in the view comes first.
    await withNotes(on, "Hai");
    expect(await on.canvas.run({ kind: "canvas.undo" })).toBe(vi_["canvas.said.undone"]);
    expect(view.lengthOfSecondScene()).toBe(7);
  });

  it("takes nothing back on another canvas, or from words that are not its own", async () => {
    const tab = storageOr(() => undefined);
    const on = await opened("desktop", { tab });
    await withNotes(on, "Một");
    on.canvas.dispose();
    const kept = JSON.parse(tab.getItem("clarkcant.canvas.history") ?? "{}") as Record<string, unknown>;
    tab.setItem("clarkcant.canvas.history", JSON.stringify({ ...kept, sceneId: "scene_other" }));
    const other = await opened("desktop", { tab });
    expect(other.canvas.undo()).toBe(false);
    expect(other.titled("Một").note).toBe("lời của Một");
    other.canvas.dispose();
    for (const words of ["{", "null", "[]", JSON.stringify({ version: 1 }), JSON.stringify({ ...kept, version: 9 })]) {
      tab.setItem("clarkcant.canvas.history", words);
      expect((await opened("desktop", { tab })).canvas.getState().undoable, words).toBe(false);
    }
  });

  it("does not take back what somebody changed since", async () => {
    const desktop = await opened();
    await withNotes(desktop, "Chung");
    const tablet = await opened("tablet");
    const { itemId } = desktop.titled("Chung");
    desktop.canvas.move([itemId], 100, 0);
    await desktop.synced();
    tablet.canvas.refresh();
    await vi.waitFor(() => expect(tablet.titled("Chung").position).toEqual(desktop.titled("Chung").position));
    tablet.canvas.move([itemId], 0, 300);
    await tablet.synced();
    desktop.canvas.refresh();
    await vi.waitFor(() => expect(desktop.titled("Chung").position).toEqual(tablet.titled("Chung").position));
    expect(desktop.canvas.undo()).toBe(false);
    expect(desktop.canvas.getState().said?.text).toBe(vi_["canvas.said.changedSince"]);
    expect(desktop.titled("Chung").position).toEqual(tablet.titled("Chung").position);
  });

  it("does not make a second copy of something whose removal another screen's newer words kept", async () => {
    const here = await opened("desktop");
    await withNotes(here, "Danh sách", "Khác");
    const { itemId } = here.titled("Danh sách");
    const there = await opened("laptop");
    there.canvas.writeNote(itemId, "viết thêm ở máy kia");
    there.canvas.keepNote(itemId);
    await there.synced();

    here.canvas.remove([itemId]);
    await here.synced();
    expect(here.titled("Danh sách").note, "the removal waits to be looked at").toBe("viết thêm ở máy kia");
    expect(here.canvas.undo()).toBe(false);
    await here.synced();
    expect(here.items().map((item) => item.title)).toEqual(["Danh sách", "Khác"]);
  });

  it("does not take away a thing it added once somebody else has written in it, the first time or again", async () => {
    const desktop = await opened();
    await withNotes(desktop, "Khách mời");
    const { itemId } = desktop.titled("Khách mời");
    const tablet = await opened("tablet");
    tablet.canvas.writeNote(itemId, "Chú Bảy, cô Tư");
    tablet.canvas.keepNote(itemId);
    await tablet.synced();
    desktop.canvas.refresh();
    await vi.waitFor(() => expect(desktop.titled("Khách mời").note).toBe("Chú Bảy, cô Tư"));
    for (let step = 0; step < 4; step += 1) desktop.canvas.undo();
    await desktop.synced();
    expect(desktop.items().map((item) => item.note)).toEqual(["Chú Bảy, cô Tư"]);
  });

  it("taken back offline leaves what another screen did meanwhile", async () => {
    const desktop = await opened();
    await withNotes(desktop, "Khách mời");
    const { itemId, position } = desktop.titled("Khách mời");
    const tablet = await opened("tablet");
    tablet.wire.online = false;
    tablet.canvas.move([itemId], 500, 0);
    tablet.canvas.undo();
    desktop.canvas.move([itemId], 0, 300);
    await desktop.synced();
    tablet.wire.online = true;
    tablet.canvas.refresh();
    await tablet.synced();
    expect(tablet.titled("Khách mời").position).toEqual({ x: position.x, y: position.y + 300 });
  });

  it("takes back bringing a thing to the front or sending it behind, and leaves the others as they were", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba");
    const order = () => on.items().map((item) => item.title);
    const before = order();
    on.canvas.raise(on.titled("Một").itemId, "front");
    expect(order()).toEqual(["Hai", "Ba", "Một"]);
    expect(on.canvas.undo()).toBe(true);
    expect(order()).toEqual(before);
    expect(on.canvas.redo()).toBe(true);
    expect(order()).toEqual(["Hai", "Ba", "Một"]);
    on.canvas.raise(on.titled("Một").itemId, "back");
    expect(order()).toEqual(before);
    expect(on.canvas.undo()).toBe(true);
    expect(order()).toEqual(["Hai", "Ba", "Một"]);
  });

  it("brings several to the front or sends them behind for Clark as one step, keeping their order among themselves", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba");
    const order = () => on.items().map((item) => item.title);
    const ids = (...titles: string[]) => titles.map((title) => on.titled(title).itemId);
    await on.canvas.run({ kind: "canvas.change", canvasSteps: [{ do: "front", items: ids("Một", "Hai") }] });
    expect(order()).toEqual(["Ba", "Một", "Hai"]);
    await on.canvas.run({ kind: "canvas.change", canvasSteps: [{ do: "back", items: ids("Một", "Hai") }] });
    expect(order()).toEqual(["Một", "Hai", "Ba"]);
    expect(on.canvas.undo()).toBe(true);
    expect(order()).toEqual(["Ba", "Một", "Hai"]);
    expect(on.canvas.undo()).toBe(true);
    expect(order()).toEqual(["Một", "Hai", "Ba"]);
  });

  it("takes back a move and the lift that came with it as one step", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai");
    const before = on.titled("Một").position;
    on.canvas.asOne(() => {
      on.canvas.move([on.titled("Một").itemId], 300, 0);
      on.canvas.raise(on.titled("Một").itemId, "front");
    });
    expect(on.items().map((item) => item.title)).toEqual(["Hai", "Một"]);
    expect(on.canvas.undo()).toBe(true);
    expect(on.titled("Một").position).toEqual(before);
    expect(on.items().map((item) => item.title)).toEqual(["Một", "Hai"]);
  });

  it("moves nothing that is pinned and says why", async () => {
    const on = await opened();
    await withNotes(on, "Ghim");
    const { itemId, position } = on.titled("Ghim");
    on.canvas.pin([itemId], true);
    expect(on.canvas.move([itemId], 50, 50)).toBe(false);
    expect(on.canvas.getState().said?.text).toBe(vi_["canvas.said.pinnedStays"]);
    expect(on.titled("Ghim").position).toEqual(position);
  });
});

describe("what Clark is asked to do on the canvas", () => {
  const boxes = (on: Screen) => Object.fromEntries(on.items().map((item) => [item.title ?? "", { ...item.position, ...item.size }]));
  const picture = (on: Screen) => on.items().map((item) => [item.itemId, item.title, item.note, item.position, item.size, item.pinned, item.groupId]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const asked = (on: Screen, ...canvasSteps: CanvasChangeStep[]) => on.canvas.run({ kind: "canvas.change", canvasSteps });

  it("clears the canvas at once, says how many things and how to get them back, and one undo brings all of them back", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba");
    const before = picture(on);
    expect(await asked(on, { do: "remove", items: on.items().map((item) => item.itemId) })).toBe("Tôi đã dọn 3 thứ khỏi canvas. Nói “hoàn tác” để lấy lại.");
    expect(on.items()).toEqual([]);
    // Clark's reply says what was done. The canvas only offers the way back.
    expect(on.canvas.getState().said).toMatchObject({ text: vi_["canvas.change.ok"], undoable: true });
    await on.synced();
    await on.canvas.run({ kind: "canvas.undo" });
    await on.synced();
    expect(picture(on)).toEqual(before);
    expect(on.canvas.getState().store?.refused).toEqual([]);
    await on.canvas.run({ kind: "canvas.redo" });
    expect(on.items()).toEqual([]);
  });

  it("puts back what was removed under whatever lay above it", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba", "Bốn");
    const order = () => [...on.items()].sort((a, b) => a.z - b.z).map((item) => item.title);
    on.canvas.remove([on.titled("Một").itemId, on.titled("Ba").itemId]);
    await on.synced();
    on.canvas.undo();
    expect(order()).toEqual(["Một", "Hai", "Ba", "Bốn"]);
    await on.synced();
    expect(order()).toEqual(["Một", "Hai", "Ba", "Bốn"]);
    expect(on.canvas.getState().store?.refused).toEqual([]);
  });

  it("keeps the whole removal to take back again when only part of it could be sent back", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba", "Khác");
    const other = on.titled("Khác").itemId;
    const gone = ["Một", "Hai", "Ba"].map((title) => on.titled(title).itemId);
    on.wire.online = false;
    // Fill what may wait for the node, so that the removal fits and only one thing fits back.
    for (let at = 0; (on.canvas.getState().store?.unsent ?? 0) < 996; at += 1) {
      if (at % 2 === 0) on.canvas.group([other], { rename: false });
      else on.canvas.ungroup([other]);
    }
    on.canvas.remove(gone);
    on.canvas.undo();
    expect(on.items()).toHaveLength(2);
    on.wire.online = true;
    on.canvas.refresh();
    await on.synced();
    on.canvas.undo();
    await on.synced();
    expect(on.items().map((item) => item.title).sort()).toEqual(["Ba", "Hai", "Khác", "Một"]);
  }, 240_000);

  it("does several kinds of things in the order they were asked for, as one step, and tells all of it once", async () => {
    const on = await opened();
    await withNotes(on, "Bảng giá", "Ảnh núi", "Ảnh biển", "Nháp");
    const { canvas, titled } = on;
    canvas.arrange();
    canvas.pin([titled("Nháp").itemId], true);
    await on.synced();
    const before = picture(on);
    const [price, hill, sea, draft] = ["Bảng giá", "Ảnh núi", "Ảnh biển", "Nháp"].map((title) => titled(title).itemId) as [SceneItemId, SceneItemId, SceneItemId, SceneItemId];
    const note = "sitem_note_from_clark" as SceneItemId;

    expect(await asked(on,
      { do: "rename", item: price, name: "Ngân sách" },
      { do: "group", items: [hill, sea], name: "Đi chơi" },
      { do: "note", item: note, text: "mua sữa", beside: price },
      { do: "pin", items: [note] },
      { do: "remove", items: [draft] },
      { do: "view", view: "all" },
    )).toBe("Tôi đã đổi tên “Bảng giá” thành “Ngân sách”, gom 2 thứ thành nhóm “Đi chơi”, viết một ghi chú lên canvas, ghim “mua sữa”, bỏ “Nháp” khỏi canvas và cho bạn thấy cả canvas. Nói “hoàn tác” để trở lại như cũ.");
    await on.synced();
    const after = picture(on);
    expect(titled("Ngân sách").itemId).toBe(price);
    expect(canvas.getState().store?.scene?.groups).toMatchObject([{ title: "Đi chơi" }]);
    expect(on.items().find((item) => item.itemId === note)).toMatchObject({ note: "mua sữa", pinned: true });
    expect(on.items().some((item) => item.itemId === draft)).toBe(false);

    expect(canvas.undo(), "all of it goes back at once").toBe(true);
    expect(picture(on)).toEqual(before);
    expect(canvas.redo()).toBe(true);
    expect(picture(on)).toEqual(after);
    expect(canvas.getState().store?.scene?.groups).toMatchObject([{ title: "Đi chơi" }]);
    await on.synced();
    expect(canvas.getState().store?.refused).toEqual([]);
  });

  it("moves things one place that way, past everything, or next to another thing, and never over one that stays", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba");
    const { canvas, titled } = on;
    canvas.arrange();
    const overlapping = () => on.items().some((item, at) => on.items().slice(at + 1).some((other) => item.position.x < other.position.x + other.size.width && other.position.x < item.position.x + item.size.width && item.position.y < other.position.y + other.size.height && other.position.y < item.position.y + item.size.height));

    let was = boxes(on);
    expect(await asked(on, { do: "move", items: [titled("Một").itemId], to: "left" })).toContain("dời “Một” sang trái");
    expect(boxes(on)["Một"]!.x).toBeLessThan(was["Một"]!.x);
    expect(boxes(on)["Một"]!.y).toBe(was["Một"]!.y);

    was = boxes(on);
    expect(await asked(on, { do: "move", items: [titled("Một").itemId, titled("Hai").itemId], to: "down", far: true })).toContain("dời 2 thứ xuống dưới");
    expect(Math.min(boxes(on)["Một"]!.y, boxes(on)["Hai"]!.y)).toBeGreaterThan(was["Ba"]!.y + was["Ba"]!.height);
    expect(boxes(on)["Một"]!.x - boxes(on)["Hai"]!.x, "they keep their places among each other").toBe(was["Một"]!.x - was["Hai"]!.x);

    expect(await asked(on, { do: "move", items: [titled("Ba").itemId], beside: titled("Một").itemId, to: "left" })).toContain("dời “Ba” tới cạnh “Một”");
    const { Một: one, Ba: three } = boxes(on);
    expect(three!.x + three!.width).toBeLessThanOrEqual(one!.x);
    expect(three!.y).toBe(one!.y);
    expect(overlapping()).toBe(false);
  });

  it("makes things larger and smaller by as much as was asked, and leaves what is that way already", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai");
    const { canvas, titled } = on;
    const { size } = titled("Một");
    expect(await asked(on, { do: "size", items: [titled("Một").itemId], times: 2 })).toContain("làm “Một” to hơn");
    expect(titled("Một").size).toEqual({ width: size.width * 2, height: size.height * 2 });
    expect(await asked(on, { do: "size", items: [titled("Một").itemId], times: 0.5 })).toContain("làm “Một” nhỏ lại");
    expect(titled("Một").size).toEqual(size);
    canvas.pin([titled("Hai").itemId], true);
    const undoable = canvas.getState().undoable;
    expect(await asked(on, { do: "pin", items: [titled("Hai").itemId] })).toBe("Mọi thứ trên canvas đã như vậy rồi nên tôi không đổi gì.");
    expect(canvas.getState()).toMatchObject({ undoable, said: { undoable: false } });
  });

  it("does nothing at all when one of the things is not there, or when a part of it cannot be sent", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai");
    const before = picture(on);
    const gone = "sitem_gone" as SceneItemId;
    await expect(asked(on, { do: "remove", items: [on.titled("Một").itemId] }, { do: "pin", items: [gone] })).rejects.toThrow(vi_["canvas.problem.notFound"]);
    expect(picture(on)).toEqual(before);
    // A name the scene refuses, after a part that went through.
    await expect(asked(on, { do: "remove", items: [on.titled("Một").itemId] }, { do: "rename", item: on.titled("Hai").itemId, name: "x\u0007" })).rejects.toThrow(vi_["canvas.said.refused"]);
    expect(picture(on)).toEqual(before);
  });

  it("opens one thing and removes another, and says so when there is nothing more to see that way", async () => {
    const on = await opened();
    await withNotes(on, "Bảng giá", "Ghi chú");
    const { canvas, titled } = on;
    const price = titled("Bảng giá").itemId;
    expect(await asked(on, { do: "open", item: price }, { do: "remove", items: [titled("Ghi chú").itemId] })).toBe("Tôi đã mở “Bảng giá” và bỏ “Ghi chú” khỏi canvas. Nói “hoàn tác” để lấy lại.");
    expect(canvas.getState().store?.view.focusItemId).toBe(price);
    expect(canvas.undo()).toBe(true);
    expect(canvas.getState().store?.view.focusItemId, "it goes on showing what was opened").toBe(price);
    canvas.leaveFocus();
    canvas.remove([price]);
    canvas.undo();
    expect(canvas.getState().store?.view.focusItemId ?? null).toBeNull();
    for (let nearer = 0; nearer < 20; nearer += 1) canvas.zoomBy(2);
    expect(await asked(on, { do: "pin", items: [price] }, { do: "view", view: "in" })).toBe(`Tôi đã ghim “Bảng giá”. ${vi_["canvas.problem.nearest"] ?? ""} Nói “hoàn tác” để trở lại như cũ.`);
    await expect(asked(on, { do: "view", view: "in" })).rejects.toThrow(vi_["canvas.problem.nearest"]);
  });
});

describe("words", () => {
  it("being written survive closing the canvas and coming back to the page", async () => {
    const first = await opened();
    first.canvas.addNote();
    const { itemId } = first.items()[0]!;
    await first.synced();
    first.canvas.writeNote(itemId, "Gọi cho mẹ");
    const again = await opened("desktop", first);
    expect(again.canvas.getState().notes.get(itemId)?.text).toBe("Gọi cho mẹ");
    again.canvas.close();
    await vi.waitFor(() => expect(again.items()[0]?.note).toBe("Gọi cho mẹ"));
    expect(again.canvas.getState().notes.size).toBe(0);
  });

  it("written here while another screen wrote too are both kept, for the person to choose", async () => {
    const desktop = await opened();
    await withNotes(desktop, "Danh sách");
    const { itemId } = desktop.titled("Danh sách");
    const tablet = await opened("tablet");
    desktop.canvas.writeNote(itemId, "sữa, trứng");
    tablet.canvas.writeNote(itemId, "sữa, bánh mì");
    tablet.canvas.keepNote(itemId);
    await tablet.synced();
    desktop.canvas.keepNote(itemId);
    await desktop.synced();
    const [conflict] = desktop.canvas.getState().store?.scene?.conflicts ?? [];
    expect(conflict).toMatchObject({ field: "note", current: "sữa, bánh mì", drafts: [{ value: "sữa, trứng" }] });
    const [mine] = conflict!.drafts;
    expect(mine?.clientId.startsWith("client_desktop-"), "the review says whose words these are").toBe(true);
    expect(await desktop.canvas.resolve(conflict!, { use: "draft", commandId: mine!.commandId })).toMatchObject({ ok: true });
    expect(desktop.titled("Danh sách").note).toBe("sữa, trứng");
  });

  it("written while the node was away are sent once it is back", async () => {
    const on = await opened();
    await withNotes(on, "Xa");
    const { itemId } = on.titled("Xa");
    on.wire.online = false;
    on.canvas.writeNote(itemId, "viết lúc mất mạng");
    on.canvas.keepNote(itemId);
    await vi.waitFor(() => expect(on.canvas.getState().store).toMatchObject({ status: "offline", unsent: 1 }));
    expect(on.titled("Xa").note).toBe("viết lúc mất mạng");
    on.wire.online = true;
    on.canvas.refresh();
    await on.synced();
    const other = await opened("tablet");
    expect(other.titled("Xa").note).toBe("viết lúc mất mạng");
  });

  it("written on a note another screen removes meanwhile are kept beside the removal, not dropped with it", async () => {
    const desktop = await opened("desktop");
    await withNotes(desktop, "Danh sách", "Khác");
    const { itemId } = desktop.titled("Danh sách");
    const laptop = await opened("laptop");
    desktop.canvas.writeNote(itemId, "mười dòng chưa kịp giữ");
    laptop.canvas.remove([itemId]);
    await laptop.synced();

    // The note goes from under the person's hands, with no more keys pressed and without the field being left.
    desktop.canvas.refresh();
    const { canvas } = desktop;
    await vi.waitFor(() => expect(canvas.getState().store?.scene?.conflicts).toHaveLength(1));
    expect(JSON.stringify(canvas.getState().store?.scene?.conflicts)).toContain("mười dòng chưa kịp giữ");
    expect(canvas.getState().notes.size).toBe(0);
  });

  it("past what a note holds are said to be left out", async () => {
    const { canvas, items, synced } = await opened();
    canvas.addNote();
    const { itemId } = items()[0]!;
    canvas.writeNote(itemId, "a".repeat(8_000));
    expect(canvas.getState().said?.text ?? "").not.toContain("8.000");
    canvas.writeNote(itemId, "a".repeat(8_001));
    expect(canvas.getState().notes.get(itemId)?.text).toHaveLength(8_000);
    expect(canvas.getState().said?.text).toContain("8.000");
    canvas.keepNote(itemId);
    await synced();
    expect(items()[0]?.note).toHaveLength(8_000);
  });
});

describe("finding the way back", () => {
  it("finds the photo from before among thirty things, goes back to where the person was, and folds what is idle", async () => {
    const on = await opened();
    const { canvas, items, synced } = on;
    await withNotes(on, ...Array.from({ length: 28 }, (_, index) => `Ghi chú ${String(index + 1)}`));
    for (const name of ["Đà Lạt", "Hội An"]) await canvas.put(photo(name));
    await synced();
    // Neither is called a photo: that they are photos is what the node says each of them shows.
    await vi.waitFor(() => expect(canvas.getState().contents.size).toBe(30));
    const [first, second] = [on.titled("Đà Lạt"), on.titled("Hội An")];
    canvas.focus(first.itemId);
    canvas.focus(second.itemId);
    const notes = items().filter((item) => item.target.kind === "note").map((item) => item.itemId);
    canvas.focus(notes[3]!);

    // The last one they had open, and from it the one before that.
    expect(await canvas.run({ kind: "canvas.focus", canvasQuery: "ảnh hồi nãy" })).toBe("Đang mở “Hội An”.");
    expect(await canvas.run({ kind: "canvas.focus", canvasQuery: "ảnh hồi nãy" })).toBe("Đang mở “Đà Lạt”.");
    expect(await canvas.run({ kind: "canvas.back" })).toBe("Đang mở “Hội An”.");
    await expect(canvas.run({ kind: "canvas.focus", canvasQuery: "con khủng long" })).rejects.toThrow(vi_["canvas.problem.notFound"]);
    expect(canvas.search("")[0]?.title).toBe("Hội An");
    canvas.leaveFocus();

    const pinned = notes[20]!;
    canvas.pin([pinned], true);
    canvas.group(notes.slice(18, 24), { rename: false });
    canvas.group([first.itemId, second.itemId], { rename: false });
    const place = items().find((item) => item.itemId === pinned)?.position;
    canvas.foldInactive();
    await synced();
    const { view } = canvas.getState().store!;
    expect(view.collapsedGroupIds).toEqual([items().find((item) => item.itemId === pinned)?.groupId]);
    expect(canvas.order()).toContain(pinned);
    expect(canvas.order()).not.toContain(notes[19]);
    expect(items().find((item) => item.itemId === pinned)?.position).toEqual(place);
  });

  it("restores the view, the selection and the open item on the same screen", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba");
    on.canvas.look({ x: 123, y: 45, zoom: 0.8 });
    on.canvas.select([on.titled("Một").itemId, on.titled("Ba").itemId]);
    on.canvas.focus(on.titled("Hai").itemId);
    await on.synced();
    const left = { camera: { x: 123, y: 45 }, zoom: 0.8, selection: [on.titled("Một").itemId, on.titled("Ba").itemId], focusItemId: on.titled("Hai").itemId };
    // The page goes, the way it does when it is loaded again, and the node has what it said last.
    on.canvas.dispose();
    const { sceneId } = on.canvas.getState().store!.scene!;
    await vi.waitFor(async () => expect((await on.api.view(sceneId, "client_desktop")).view).toMatchObject(left));
    const again = await opened("desktop", on);
    expect(again.canvas.getState().store?.view).toMatchObject(left);
  });

  it("goes back from the first thing that was opened to the canvas it was opened from", async () => {
    await withNotes(await opened(), "Một", "Hai");
    // On a screen that has not had any of them open yet.
    const on = await opened("tablet");
    const [one, two] = ["Một", "Hai"].map((title) => on.titled(title).itemId);
    on.canvas.focus(one!);
    on.canvas.focus(two!);
    await on.canvas.run({ kind: "canvas.back" });
    expect(on.canvas.getState().store?.view.focusItemId).toBe(one);
    await on.canvas.run({ kind: "canvas.back" });
    expect(on.canvas.getState().store?.view.focusItemId).toBeNull();
    expect(on.canvas.getState().said?.text).toBe(vi_["canvas.said.backToAll"]);
  });

  it("chooses by number and by name, with an exception, and undoes the choice", async () => {
    const on = await opened();
    await withNotes(on, "Một", "Hai", "Ba", "Bốn", "Năm");
    const order = on.canvas.order();
    on.canvas.select([order[0]!]);
    expect(await on.canvas.run({ kind: "canvas.select", canvasQuery: "2 đến 5 trừ 3" })).toBe("Đã chọn 3 mục.");
    expect(on.canvas.getState().store?.view.selection).toEqual([order[1], order[3], order[4]]);
    on.canvas.undo();
    expect(on.canvas.getState().store?.view.selection).toEqual([order[0]]);
  });
});

describe("widgets that run", () => {
  it("stay within the limit with twenty on the canvas, and the one shown on its own is always among them", async () => {
    const on = await opened();
    for (let index = 0; index < 20; index += 1) await on.canvas.put(widget(`Khung ${String(index + 1)}`));
    await on.synced();
    on.canvas.look({ ...on.items()[0]!.position, zoom: 0.5 });
    await vi.waitFor(() => expect(on.canvas.getState().contents.size).toBe(20));
    expect(on.canvas.getState().live.size).toBeLessThanOrEqual(LIVE_LIMIT);
    const last = on.titled("Khung 20").itemId;
    on.canvas.focus(last);
    expect(on.canvas.getState().live.has(last)).toBe(true);
    expect(on.canvas.getState().live.size).toBeLessThanOrEqual(LIVE_LIMIT);
    on.canvas.close();
    expect(on.canvas.getState().live.size).toBe(0);
  });

  it("do not start on the way to the first look at the whole, which is too far away to use one", async () => {
    const before = await opened("elsewhere");
    for (let index = 0; index < 20; index += 1) {
      const item = await before.canvas.put(widget(`Khung ${String(index + 1)}`)).then(() => before.items().at(-1)!);
      before.canvas.move([item.itemId], (index % 5) * 424 - item.position.x, Math.floor(index / 5) * 304 - item.position.y);
      before.canvas.resize(item.itemId, { width: 400, height: 280 });
    }
    await before.synced();

    // What is on it is known here before the canvas is opened, and only an open canvas has a size.
    const here = screen("here");
    here.canvas.glance();
    await vi.waitFor(() => expect(here.canvas.getState().contents.size).toBe(20));
    let most = 0;
    here.canvas.subscribe(() => (most = Math.max(most, here.canvas.getState().live.size)));
    here.canvas.open();
    here.canvas.setArea({ width: 1440, height: 730 });
    await here.synced();
    expect(here.canvas.camera().zoom).toBeLessThan(LIVE_ZOOM.enter);
    expect(here.canvas.camera().zoom, "far enough for none to start, near enough for one that runs to go on").toBeGreaterThan(LIVE_ZOOM.leave);
    expect(most).toBe(0);

    here.canvas.zoomBy(1.5);
    expect(here.canvas.getState().live.size).toBeGreaterThan(0);
  });

  it("are drawn in one place: handed to the chat beside the canvas, and back", async () => {
    const on = await opened();
    const shared = widget("Doanh thu");
    const { instanceId } = shared.thing as { instanceId: string };
    await on.canvas.put(shared);
    await on.synced();
    await vi.waitFor(() => expect(on.canvas.getState().live.size).toBe(1));

    on.canvas.showInChat(instanceId);
    expect(on.canvas.getState().live.size, "over the chat there is nowhere else to show it").toBe(1);
    on.canvas.setPlace("beside");
    on.canvas.setRoomy(true);
    on.canvas.showInChat(instanceId);
    expect(on.canvas.widgetsOf("conv_1")).toEqual([]);
    on.canvas.bringBack(instanceId);
    expect(on.canvas.widgetsOf("conv_1")).toEqual([instanceId]);

    on.canvas.showInChat(instanceId);
    on.canvas.setRoomy(false);
    expect(on.canvas.widgetsOf("conv_1"), "the chat went out of sight").toEqual([instanceId]);
  });
});

describe("a screen that never opened the canvas", () => {
  it("learns that another screen put something on it, without opening it or looking when it is turned off", async () => {
    const desktop = await opened("desktop");
    await withNotes(desktop, "Gọi thợ điện");

    const off = screen("tablet");
    off.canvas.setOffered(false);
    off.canvas.glance();
    expect(off.canvas.getState().store).toBeUndefined();

    const phone = screen("phone");
    expect(phone.canvas.getState().known).toBe(0);
    phone.canvas.glance();
    await vi.waitFor(() => expect(phone.canvas.getState().known).toBe(1));
    expect(phone.canvas.getState().open).toBe(false);
  });
});

describe("a canvas the person turned off", () => {
  it("closes with everything kept, opens for nothing, and is as it was when it is turned on again", async () => {
    const on = await opened();
    await withNotes(on, "Giữ lại");
    const { itemId } = on.titled("Giữ lại");
    on.canvas.writeNote(itemId, "chưa viết xong");
    on.canvas.setOffered(false);
    expect(on.canvas.getState()).toMatchObject({ open: false, offered: false });
    await vi.waitFor(() => expect(on.titled("Giữ lại").note).toBe("chưa viết xong"));

    on.canvas.open();
    await on.canvas.put(widget("Không được mở"));
    await expect(on.canvas.run({ kind: "canvas.open" })).rejects.toThrow(vi_["canvas.problem.off"]);
    expect(on.canvas.getState().open).toBe(false);
    const reloaded = screen("desktop", on);
    expect(reloaded.canvas.getState().offered, "before the node is asked").toBe(false);

    on.canvas.setOffered(true);
    on.canvas.open();
    await on.synced();
    expect(on.items().map((item) => item.title)).toEqual(["Giữ lại"]);
  });

  it("says so when the node will not take something, and does not go on showing it", async () => {
    const on = await opened();
    await on.canvas.put({ thing: { kind: "task", taskId: "task_that_is_gone" } });
    await on.synced();
    expect(on.items()).toEqual([]);
    expect(on.canvas.getState().store?.refused).toMatchObject([{ code: "TARGET_UNKNOWN", edit: { type: "item.add" } }]);
  });

  it("says that beside the chat needs a wider window, and still opens", async () => {
    const on = screen("narrow");
    expect(await on.canvas.run({ kind: "canvas.open", canvasPlace: "beside" })).toBe(vi_["canvas.said.narrow"]);
    expect(on.canvas.getState()).toMatchObject({ open: true, place: "beside" });
    on.canvas.setRoomy(true);
    expect(await on.canvas.run({ kind: "canvas.open", canvasPlace: "beside" })).toBeUndefined();
  });
});

describe("the first look", () => {
  const AREA = { width: 1200, height: 800 };
  async function filled(): Promise<void> {
    const desktop = await opened("first");
    await withNotes(desktop, "Một", "Hai", "Ba", "Bốn", "Năm", "Sáu");
  }
  const orders: [string, (on: Screen) => void | Promise<void>][] = [
    ["opened before it knew of anything", (on) => { on.canvas.open(); on.canvas.setArea(AREA); }],
    ["glanced at, then opened at once", (on) => { on.canvas.glance(); on.canvas.open(); on.canvas.setArea(AREA); }],
    ["glanced at, then opened later", async (on) => { on.canvas.glance(); await vi.waitFor(() => expect(on.canvas.getState().known).toBe(6)); on.canvas.open(); on.canvas.setArea(AREA); }],
    ["given its size only after the things arrived", async (on) => { on.canvas.open(); await on.synced(); on.canvas.setArea(AREA); }],
  ];
  it.each(orders)("has everything in view when the canvas is %s", async (name, start) => {
    await filled();
    const on = screen(`look_${String(orders.findIndex(([entry]) => entry === name))}`);
    await start(on);
    await on.synced();
    const { camera, zoom } = on.canvas.getState().store!.view;
    for (const { position, size } of on.items()) {
      const [left, top] = [(position.x - camera.x) * zoom + AREA.width / 2, (position.y - camera.y) * zoom + AREA.height / 2];
      expect(left).toBeGreaterThanOrEqual(0);
      // Clear of the tools over the top edge and the zoom over the bottom one.
      expect(top).toBeGreaterThanOrEqual(60);
      expect(left + size.width * zoom).toBeLessThanOrEqual(AREA.width);
      expect(top + size.height * zoom).toBeLessThanOrEqual(AREA.height - 52);
    }
  });
});
