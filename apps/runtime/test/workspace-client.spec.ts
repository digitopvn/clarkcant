import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { newSceneItemId, webSceneDraftStorage, createSceneStore, createWorkspaceApi } from "../../../packages/conversation-client/src/workspace/index.ts";
import type { SceneStore, SceneStoreOptions, SceneStoreState, TextStorage } from "../../../packages/conversation-client/src/workspace/index.ts";
import type { CommandId, SceneItem, SceneItemId, WorkspaceClientId } from "@clarkcant/contracts";
import { allRows, createBackup } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/**
 * The client's scene store against the real node routes and database, with only the wire between them made to fail: two
 * screens of one person, one of them often out of reach.
 */

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let clock: string;
const open: SceneStore[] = [];

function boot(): void {
  services = bootNodeServices({ dataDir: dir, label: "workspace client test node" });
  deps = { services, now: () => clock as never };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-workspace-client-"));
  clock = "2026-12-01T09:00:00.000Z";
  boot();
});
afterEach(async () => {
  for (const store of open.splice(0)) store.close();
  vi.useRealTimers();
  services.runtime.close();
  await removeTestDirectory(dir);
});

interface Screen {
  store: SceneStore;
  /** The network between this screen and the node. */
  wire: {
    online: boolean;
    loseReplies: boolean;
    token: string;
    sent: string[];
    /** Answers to paths containing `holds` wait for this. */
    held: Promise<void> | undefined;
    holds: string;
  };
  scene(): NonNullable<SceneStoreState["scene"]>;
  item(itemId: string): SceneItem;
}

function screen(name: string, options: Partial<SceneStoreOptions> = {}): Screen {
  const wire: Screen["wire"] = { online: true, loseReplies: false, token: services.runtime.identity.localToken, sent: [], held: undefined, holds: "" };
  const api = createWorkspaceApi(async (method, path, body) => {
    if (!wire.online) throw new TypeError("fetch failed");
    wire.sent.push(`${method} ${path}`);
    const [pathname = "", search = ""] = path.split("?");
    const response = await handleRequest(deps, {
      method,
      path: pathname,
      query: Object.fromEntries(new URLSearchParams(search)),
      headers: { authorization: `Bearer ${wire.token}` },
      body: body === undefined ? "" : JSON.stringify(body),
    });
    if (path.includes(wire.holds)) await wire.held;
    if (wire.loseReplies) throw new TypeError("the connection was reset");
    const answer = JSON.parse(JSON.stringify(response.body)) as { code?: string; message?: string };
    if (response.status >= 400) throw Object.assign(new Error(answer.message), { status: response.status, code: answer.code });
    return answer;
  });
  const store = createSceneStore({ api, clientId: `client_${name}` as WorkspaceClientId, now: () => new Date(clock), ...options });
  open.push(store);
  const scene = () => {
    const shown = store.getState().scene;
    if (shown === null) throw new Error("the scene has not been read");
    return shown;
  };
  return {
    store,
    wire,
    scene,
    item: (itemId) => {
      const item = scene().items.find((entry) => entry.itemId === itemId);
      if (item === undefined) throw new Error(`${itemId} is not on the scene`);
      return item;
    },
  };
}

const place = { target: { kind: "note" }, position: { x: 0, y: 0 }, size: { width: 200, height: 100 } } as const;

/** Two screens that both show one note. */
async function twoScreens(): Promise<{ desktop: Screen; tablet: Screen; itemId: SceneItemId }> {
  const desktop = screen("desktop");
  const tablet = screen("tablet");
  const itemId = newSceneItemId();
  await desktop.store.refresh();
  desktop.store.dispatch({ type: "item.add", itemId, ...place, title: "Trip", note: "Book the train" });
  await desktop.store.flush();
  await tablet.store.refresh();
  return { desktop, tablet, itemId };
}

function memoryStorage(): TextStorage & { waiting(): unknown[] } {
  const kept = new Map<string, string>();
  return {
    waiting: () => [...kept.values()].flatMap((text) => {
      const { drafts, refused } = JSON.parse(text) as { drafts: unknown[]; refused: unknown[] };
      return [...drafts, ...refused];
    }),
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
}

describe("an edit made on a screen", () => {
  it("shows at once, and is on the other screen after it catches up", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    const before = desktop.scene().revision;
    expect(desktop.store.dispatch({ type: "item.move", itemId, position: { x: 40, y: 50 } })).toMatchObject({ ok: true });
    expect(desktop.item(itemId).position).toEqual({ x: 40, y: 50 });
    expect(desktop.store.getState()).toMatchObject({ unsent: 1, scene: { revision: before } });
    await desktop.store.flush();
    expect(desktop.store.getState()).toMatchObject({ unsent: 0, status: "live", scene: { revision: before + 1 } });
    expect(tablet.item(itemId).position).toEqual({ x: 0, y: 0 });
    await tablet.store.refresh();
    expect(tablet.scene()).toEqual(desktop.scene());
    expect(tablet.wire.sent.at(-1)).toContain("/changes?after=");
  });

  it("is refused before it leaves when it is not one, or the scene has not been read", async () => {
    const early = screen("early");
    expect(early.store.dispatch({ type: "item.add", itemId: newSceneItemId(), ...place })).toMatchObject({ ok: false, code: "NOT_READY" });
    const { desktop, itemId } = await twoScreens();
    expect(desktop.store.dispatch({ type: "item.rename", itemId, title: "two\nlines" })).toMatchObject({ ok: false, code: "INVALID_EDIT" });
    expect(desktop.store.getState().unsent).toBe(0);
  });

  it("follows this screen's own earlier edits without meeting them as somebody else's", async () => {
    const { desktop, itemId } = await twoScreens();
    let reply = (): void => undefined;
    desktop.wire.held = new Promise<void>((resolve) => { reply = resolve; });
    desktop.store.dispatch({ type: "item.rename", itemId, title: "One" });
    const flushed = desktop.store.flush();
    await vi.waitFor(() => expect(allRows(services.runtime.db, "SELECT command_id FROM scene_commands")).toHaveLength(2));
    // The node has the first, and the second is made before its revision is known here.
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Two" });
    expect(desktop.store.getState().unsent).toBe(2);
    reply();
    await flushed;
    expect(desktop.item(itemId).title).toBe("Two");
    expect(desktop.scene().conflicts).toEqual([]);
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Three" });
    await desktop.store.flush();
    expect(desktop.item(itemId).title).toBe("Three");
    expect(desktop.scene().conflicts).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT command_id FROM scene_commands")).toHaveLength(4);
  });

  it("leaves however soon after the last answer it is made", async () => {
    const { desktop, itemId } = await twoScreens();
    for (let turns = 0; turns < 8; turns += 1) {
      desktop.store.dispatch({ type: "item.rename", itemId, title: `First ${turns}` });
      await new Promise<void>((resolve) => {
        const stop = desktop.store.subscribe(() => {
          if (desktop.store.getState().unsent > 0) return;
          stop();
          let left = turns;
          const later = (): void => {
            if (left > 0) queueMicrotask(later);
            else {
              desktop.store.dispatch({ type: "item.rename", itemId, title: `Second ${turns}` });
              resolve();
            }
            left -= 1;
          };
          later();
        });
      });
      await vi.waitFor(() => expect(desktop.store.getState().unsent, `${turns} turns later`).toBe(0));
    }
    expect(desktop.item(itemId).title).toBe("Second 7");
  });

  it("does not take an item away with a draft that came while this screen's own edit was on its way", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    const phone = screen("phone");
    await phone.store.refresh();
    desktop.store.dispatch({ type: "note.edit", itemId, note: "Book the bus" });
    await desktop.store.flush();
    await tablet.store.refresh();
    phone.store.dispatch({ type: "note.edit", itemId, note: "Book the night train" });
    await phone.store.flush();

    let reply = (): void => undefined;
    tablet.wire.held = new Promise<void>((resolve) => { reply = resolve; });
    tablet.store.dispatch({ type: "item.rename", itemId, title: "Travel" });
    const flushed = tablet.store.flush();
    await vi.waitFor(() => expect(allRows(services.runtime.db, "SELECT command_id FROM scene_commands")).toHaveLength(4));
    tablet.store.dispatch({ type: "item.remove", itemId });
    reply();
    await flushed;
    expect(tablet.item(itemId)).toMatchObject({ title: "Travel", note: "Book the bus" });
    expect(tablet.scene().conflicts.map(({ field, drafts }) => [field, drafts[0]?.value])).toEqual([["note", "Book the night train"], ["removed", true]]);
  });

  it("from an editor left open keeps what arrived meanwhile", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    const opened = tablet.scene().revision;
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Trip to Huế" });
    await desktop.store.flush();
    await tablet.store.refresh();
    expect(tablet.item(itemId).title).toBe("Trip to Huế");
    tablet.store.dispatch({ type: "item.rename", itemId, title: "Trip by train" }, { baseRevision: opened });
    expect(tablet.item(itemId).title).toBe("Trip to Huế");
    // The conflict is on screen before the node has answered, and the answer is the same conflict.
    const guessed = tablet.scene().conflicts;
    expect(guessed).toMatchObject([{ field: "title", current: "Trip to Huế", drafts: [{ value: "Trip by train" }] }]);
    await tablet.store.flush();
    expect(tablet.scene().conflicts.map(({ conflictId, drafts }) => [conflictId, drafts[0]?.commandId])).toEqual(
      guessed.map(({ conflictId, drafts }) => [conflictId, drafts[0]?.commandId]),
    );
  });
});

describe("a tablet edits offline while a desktop goes on", () => {
  it("merges the note, keeps both titles, and settles them once without repeating anything", async () => {
    const { desktop, tablet, itemId } = await twoScreens();

    tablet.wire.online = false;
    tablet.store.dispatch({ type: "note.edit", itemId, note: "Book the night train" });
    await tablet.store.flush();
    expect(tablet.store.getState()).toMatchObject({ status: "offline", unsent: 1, problem: { code: "UNREACHABLE" } });
    expect(tablet.item(itemId).note).toBe("Book the night train");
    desktop.store.dispatch({ type: "item.pin", itemId, pinned: true });

    tablet.store.dispatch({ type: "item.rename", itemId, title: "Trip to Huế" });
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Trip to Hội An" });
    await desktop.store.flush();

    tablet.wire.online = true;
    await tablet.store.refresh();
    await desktop.store.refresh();
    for (const each of [desktop, tablet]) {
      expect(each.item(itemId)).toMatchObject({ note: "Book the night train", pinned: true, title: "Trip to Hội An" });
      expect(each.scene().conflicts).toMatchObject([
        { field: "title", current: "Trip to Hội An", drafts: [{ clientId: expect.stringMatching(/^client_tablet-[0-9a-f]{16}$/), value: "Trip to Huế" }] },
      ]);
    }

    const [onDesktop] = desktop.scene().conflicts;
    const [onTablet] = tablet.scene().conflicts;
    if (onDesktop === undefined || onTablet === undefined) throw new Error("no conflict");
    const draft = onTablet.drafts[0]?.commandId ?? "";
    expect(await tablet.store.resolve(onTablet, { use: "draft", commandId: draft as never })).toEqual({ ok: true });
    expect(tablet.item(itemId).title).toBe("Trip to Huế");
    expect(await desktop.store.resolve(onDesktop, { use: "current" })).toMatchObject({ ok: false, code: "CONFLICT_ALREADY_RESOLVED" });
    await desktop.store.refresh();
    expect(desktop.scene()).toEqual(tablet.scene());
    expect(desktop.scene()).toMatchObject({ conflicts: [], items: [{ title: "Trip to Huế", note: "Book the night train", pinned: true }] });

    // Coming back again and again adds nothing.
    const { revision } = tablet.scene();
    await tablet.store.refresh();
    await desktop.store.refresh();
    expect(tablet.scene().revision).toBe(revision);
    expect(allRows(services.runtime.db, "SELECT command_id FROM scene_commands")).toHaveLength(6);
  });

  it("refuses to settle a conflict that is no longer the one shown", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    const { revision } = tablet.scene();
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Desktop" });
    await desktop.store.flush();
    tablet.store.dispatch({ type: "item.rename", itemId, title: "Tablet" }, { baseRevision: revision });
    await tablet.store.flush();
    const [shown] = tablet.scene().conflicts;
    if (shown === undefined) throw new Error("no conflict");
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Desktop again" });
    await desktop.store.flush();
    await tablet.store.refresh();
    expect(await tablet.store.resolve(shown, { use: "current" })).toMatchObject({ ok: false, code: "CONFLICT_CHANGED" });
    expect(tablet.scene().conflicts).toMatchObject([{ current: "Desktop again", drafts: [{ value: "Tablet" }] }]);
  });

  it("takes a fresh snapshot after being away longer than changes are kept, and still sends what was written", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    tablet.wire.online = false;
    tablet.store.dispatch({ type: "note.edit", itemId, note: "Written on the beach" });
    clock = "2027-02-01T09:00:00.000Z";
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Later" });
    await desktop.store.flush();
    clock = "2027-04-01T09:00:00.000Z";
    desktop.store.dispatch({ type: "item.pin", itemId, pinned: true });
    await desktop.store.flush();
    tablet.wire.online = true;
    tablet.wire.sent.length = 0;
    await tablet.store.refresh();
    expect(tablet.wire.sent.map((request) => request.replace(/scene_[^/?]+/, "S").replace(/\.[0-9a-f]{32}$/, ".…"))).toEqual([
      "GET /workspace/scenes/S/changes?after=1.…", "GET /workspace/scenes/S", "POST /workspace/scenes/S/commands",
    ]);
    expect(tablet.item(itemId)).toMatchObject({ title: "Later", note: "Written on the beach", pinned: true });
  });
});

describe("a reply that never arrives", () => {
  it("does not make an edit twice, or show a conflict that is not there", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    const seen: number[] = [];
    tablet.store.subscribe(() => seen.push(tablet.store.getState().scene?.conflicts.length ?? 0));
    const added = newSceneItemId();
    tablet.wire.loseReplies = true;
    tablet.store.dispatch({ type: "item.add", itemId: added, ...place });
    tablet.store.dispatch({ type: "item.rename", itemId, title: "From the tablet" });
    await tablet.store.flush();
    expect(tablet.store.getState()).toMatchObject({ status: "offline", unsent: 2 });
    // The node has it, and somebody has already gone on from there.
    await desktop.store.refresh();
    expect(desktop.item(itemId).title).toBe("From the tablet");
    desktop.store.dispatch({ type: "item.rename", itemId, title: "And from the desktop" });
    await desktop.store.flush();

    tablet.wire.loseReplies = false;
    await tablet.store.refresh();
    expect(tablet.scene()).toEqual(desktop.scene());
    expect(tablet.scene().items).toHaveLength(2);
    expect(tablet.store.getState()).toMatchObject({ status: "live", unsent: 0, refused: [] });
    expect(new Set(seen)).toEqual(new Set([0]));
  });

  it("does not let the next edit write over what was read since and is not on screen yet", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    // Draws what it is given, as a page does.
    tablet.store.subscribe(() => tablet.store.getState());
    tablet.wire.loseReplies = true;
    tablet.store.dispatch({ type: "item.rename", itemId, title: "From the tablet" });
    await tablet.store.flush();
    await desktop.store.refresh();
    desktop.store.dispatch({ type: "note.edit", itemId, note: "Written on the desktop" });
    await desktop.store.flush();

    tablet.wire.loseReplies = false;
    let reply = (): void => undefined;
    tablet.wire.held = new Promise<void>((resolve) => { reply = resolve; });
    tablet.wire.holds = "/commands";
    tablet.wire.sent.length = 0;
    const back = tablet.store.refresh();
    await vi.waitFor(() => expect(tablet.wire.sent.at(-1)).toContain("/commands"));
    // The node has said what the desktop wrote; the person still looks at the note as it was.
    expect(tablet.item(itemId).note).toBe("Book the train");
    tablet.store.dispatch({ type: "note.edit", itemId, note: "Written on the tablet" });
    reply();
    await back;
    await tablet.store.flush();
    expect(tablet.item(itemId).note).toBe("Written on the desktop");
    expect(tablet.scene().conflicts).toMatchObject([{ field: "note", drafts: [{ value: "Written on the tablet" }] }]);
  });

  it("does not settle a conflict twice", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    const { revision } = tablet.scene();
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Desktop" });
    await desktop.store.flush();
    tablet.store.dispatch({ type: "item.rename", itemId, title: "Tablet" }, { baseRevision: revision });
    await tablet.store.flush();
    const [shown] = tablet.scene().conflicts;
    if (shown === undefined) throw new Error("no conflict");
    const choice = { use: "text", text: "Both" } as const;
    tablet.wire.loseReplies = true;
    // Only the choice's own reply is lost: nothing is waiting, so nothing else is asked first.
    expect(await tablet.store.resolve(shown, choice)).toMatchObject({ ok: false, code: "OFFLINE" });
    tablet.wire.loseReplies = false;
    expect(await tablet.store.resolve(shown, choice)).toEqual({ ok: true });
    expect(tablet.item(itemId).title).toBe("Both");
    expect(await tablet.store.resolve(shown, { use: "current" })).toMatchObject({ ok: false, code: "CONFLICT_ALREADY_RESOLVED" });
    expect(allRows(services.runtime.db, "SELECT command_id FROM scene_commands WHERE kind = 'conflict.resolve'")).toHaveLength(1);
  });

  it("is tried again by itself", async () => {
    const { tablet, itemId } = await twoScreens();
    vi.useFakeTimers();
    tablet.wire.online = false;
    tablet.store.dispatch({ type: "item.rename", itemId, title: "Waiting" });
    await tablet.store.flush();
    expect(tablet.store.getState().status).toBe("offline");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tablet.store.getState().status).toBe("offline");
    tablet.wire.online = true;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(tablet.store.getState()).toMatchObject({ status: "live", unsent: 0, problem: null });
  });
});

describe("a screen that reloads", () => {
  it("sends what it had not, once, whether or not the first try arrived", async () => {
    const { tablet, desktop, itemId } = await twoScreens();
    tablet.store.close();
    const storage = memoryStorage();
    const drafts = () => webSceneDraftStorage(storage, "drafts");
    const before = screen("tablet", { drafts: drafts() });
    await before.store.refresh();
    const added = newSceneItemId();
    before.wire.loseReplies = true;
    before.store.dispatch({ type: "item.add", itemId: added, ...place });
    before.store.dispatch({ type: "item.rename", itemId: added, title: "Packing" });
    await before.store.flush();
    before.store.dispatch({ type: "item.rename", itemId: added, title: "Packing list" });
    before.store.dispatch({ type: "note.edit", itemId, note: "Window seat" });
    before.store.close();
    services.runtime.close();
    boot();

    const after = screen("tablet", { drafts: drafts() });
    expect(after.store.getState()).toMatchObject({ status: "loading", unsent: 4, scene: null });
    await after.store.refresh();
    expect(after.store.getState()).toMatchObject({ status: "live", unsent: 0, refused: [], scene: { conflicts: [] } });
    expect(after.item(added).title).toBe("Packing list");
    expect(after.item(itemId).note).toBe("Window seat");
    expect(after.scene().items).toHaveLength(2);
    expect(storage.waiting()).toEqual([]);
    desktop.wire.token = after.wire.token;
    await desktop.store.refresh();
    expect(desktop.scene()).toEqual(after.scene());
  });

  it("looks where it was looking, and no other screen does", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    vi.useFakeTimers();
    tablet.store.setView({ camera: { x: 30, y: 40 }, zoom: 2 });
    tablet.store.setView({ selection: [itemId], focusItemId: itemId });
    tablet.store.setView({ zoom: 0 });
    await vi.advanceTimersByTimeAsync(500);
    const view = { camera: { x: 30, y: 40 }, zoom: 2, selection: [itemId], focusItemId: itemId };
    expect(tablet.store.getState().view).toMatchObject(view);
    expect(tablet.wire.sent.filter((request) => request.startsWith("PUT"))).toHaveLength(1);
    const reloaded = screen("tablet");
    await reloaded.store.refresh();
    expect(reloaded.store.getState().view).toMatchObject(view);
    await desktop.store.refresh();
    expect(desktop.store.getState().view).toMatchObject({ camera: { x: 0, y: 0 }, zoom: 1, selection: [] });
    // What leaves the scene leaves the selection.
    reloaded.store.dispatch({ type: "item.remove", itemId });
    expect(reloaded.store.getState().view).toMatchObject({ selection: [], focusItemId: null });
  });

  it("saves a view that was still settling as it closes", async () => {
    const { tablet } = await twoScreens();
    tablet.store.setView({ zoom: 3 });
    tablet.store.close();
    await vi.waitFor(() => expect(allRows(services.runtime.db, "SELECT document FROM scene_view_states")).toHaveLength(1));
  });
});

/** A duplicated browser tab starts with the id of the first, and so do two tabs of a host that keeps its id for the device. */
describe("two pages open with one id", () => {
  const note = (text: string, itemId = newSceneItemId()) => ({ type: "item.add", itemId, ...place, note: text }) as const;

  it("both keep what they wrote against a newer note", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    const copy = screen("tablet");
    await copy.store.refresh();
    desktop.store.dispatch({ type: "note.edit", itemId, note: "Book the bus" });
    await desktop.store.flush();
    tablet.store.dispatch({ type: "note.edit", itemId, note: "Book the night train" });
    await tablet.store.flush();
    copy.store.dispatch({ type: "note.edit", itemId, note: "Book a sleeper" });
    await copy.store.flush();
    const held = () => copy.scene().conflicts.flatMap((conflict) => conflict.drafts.map((draft) => draft.value));
    expect(held()).toEqual(["Book the night train", "Book a sleeper"]);
    // Going on from the newer note settles this page's own draft and leaves the other page's.
    copy.store.dispatch({ type: "note.edit", itemId, note: "Book the bus or a sleeper" });
    await copy.store.flush();
    expect(held()).toEqual(["Book the night train"]);
  });

  it("both keep what they wrote offline, in one place", async () => {
    const { desktop, itemId } = await twoScreens();
    const storage = memoryStorage();
    const pages = ["One", "Two"].map(() => screen("tablet", { drafts: webSceneDraftStorage(storage, "drafts") }));
    for (const page of pages) await page.store.refresh();
    for (const [index, page] of pages.entries()) {
      page.wire.online = false;
      page.store.dispatch({ type: "note.edit", itemId, note: `Page ${index}` });
      page.store.dispatch(note(`Added on page ${index}`));
      await page.store.flush();
    }
    for (const page of pages) page.store.close();

    const after = screen("tablet", { drafts: webSceneDraftStorage(storage, "drafts") });
    await after.store.refresh();
    expect(after.store.getState()).toMatchObject({ status: "live", unsent: 0, refused: [] });
    expect(after.scene().items.map((item) => item.note)).toEqual(["Page 0", "Added on page 0", "Added on page 1"]);
    // Neither page had seen the other's note, so it is a question and not the later one's to overwrite.
    expect(after.scene().conflicts).toMatchObject([{ field: "note", current: "Page 0", drafts: [{ value: "Page 1" }] }]);
    expect(storage.waiting()).toEqual([]);
    await desktop.store.refresh();
    expect(desktop.scene()).toEqual(after.scene());
  });

  it("one goes on without forgetting what the other has waiting, or bringing back what it has sent", async () => {
    const { itemId } = await twoScreens();
    const storage = memoryStorage();
    const first = screen("tablet", { drafts: webSceneDraftStorage(storage, "drafts") });
    await first.store.refresh();
    first.wire.online = false;
    first.store.dispatch(note("Waiting on the first page"));
    await first.store.flush();
    // Opened while the first still waits: it takes the edit over, and the same edit from both is one edit.
    const second = screen("tablet", { drafts: webSceneDraftStorage(storage, "drafts") });
    await second.store.refresh();
    expect(second.scene().items.map((item) => item.note)).toEqual(["Book the train", "Waiting on the first page"]);
    first.store.dispatch({ type: "item.rename", itemId, title: "Also waiting" });
    second.store.dispatch({ type: "item.pin", itemId, pinned: true });
    await second.store.flush();
    first.store.close();

    const after = screen("tablet", { drafts: webSceneDraftStorage(storage, "drafts") });
    await after.store.refresh();
    expect(after.item(itemId)).toMatchObject({ title: "Also waiting", pinned: true });
    expect(after.scene().items).toHaveLength(2);
    expect(after.store.getState()).toMatchObject({ unsent: 0, refused: [] });
    expect(storage.waiting()).toEqual([]);
  });

  it("neither calls an edit refused that the other has sent", async () => {
    const { desktop, itemId } = await twoScreens();
    const storage = memoryStorage();
    const first = screen("tablet", { drafts: webSceneDraftStorage(storage, "drafts") });
    await first.store.refresh();
    first.wire.online = false;
    // Known to be away, so neither edit has been tried yet.
    await first.store.refresh();
    first.store.dispatch(note("Waiting on the first page"));
    first.store.dispatch({ type: "note.edit", itemId, note: "Also waiting" });
    const second = screen("tablet", { drafts: webSceneDraftStorage(storage, "drafts") });
    await second.store.refresh();
    desktop.store.dispatch({ type: "item.pin", itemId, pinned: true });
    await desktop.store.flush();
    // The first page sends the same edits, judged from the newer scene it reads on the way.
    first.wire.online = true;
    await first.store.refresh();
    for (const page of [first, second]) {
      await page.store.refresh();
      expect(page.store.getState()).toMatchObject({ status: "live", unsent: 0, refused: [], scene: { conflicts: [] } });
    }
    expect(first.scene().items.map((item) => item.note)).toEqual(["Also waiting", "Waiting on the first page"]);
    expect(first.scene()).toEqual(second.scene());
  });

  it("keep both wordings when one changes an edit the other has already sent", async () => {
    const { itemId } = await twoScreens();
    const storage = memoryStorage();
    const first = screen("tablet", { drafts: webSceneDraftStorage(storage, "drafts") });
    await first.store.refresh();
    first.wire.online = false;
    await first.store.refresh();
    first.store.dispatch({ type: "note.edit", itemId, note: "Book the bus" });
    const second = screen("tablet", { drafts: webSceneDraftStorage(storage, "drafts") });
    await second.store.refresh();
    first.store.dispatch({ type: "note.edit", itemId, note: "Book the night bus" });
    first.wire.online = true;
    await first.store.refresh();
    expect(first.store.getState()).toMatchObject({ status: "live", unsent: 0, refused: [] });
    expect(first.scene().conflicts).toMatchObject([{ field: "note", current: "Book the bus", drafts: [{ value: "Book the night bus" }] }]);
  });
});

/** The node counts on from the backup, so it gives the revisions these screens hold to other changes. */
describe("a node that went back to a backup and has moved on", () => {
  const backup = () => createBackup({ db: services.runtime.db, destination: join(dir, "backup"), now: () => clock });
  function goBack(...screens: Screen[]): void {
    services.runtime.close();
    for (const ending of ["-wal", "-shm"]) rmSync(join(dir, `node.sqlite${ending}`), { force: true });
    copyFileSync(join(dir, "backup", "backup.sqlite"), join(dir, "node.sqlite"));
    boot();
    for (const { wire } of screens) wire.token = services.runtime.identity.localToken;
  }

  /** The tablet is one edit ahead of the backup; after it, the same number is another edit and the scene goes on from there. */
  async function divergence() {
    const { desktop, tablet, itemId } = await twoScreens();
    backup();
    tablet.store.dispatch({ type: "note.edit", itemId, note: "Only in what the backup does not have" });
    await tablet.store.flush();
    goBack(desktop, tablet);
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Named after the restore" });
    desktop.store.dispatch({ type: "item.add", itemId: newSceneItemId(), ...place });
    await desktop.store.flush();
    expect(desktop.scene().revision).toBeGreaterThan(tablet.scene().revision);
    return { desktop, tablet, itemId };
  }

  it("shows a screen that was ahead what is there now", async () => {
    const { desktop, tablet } = await divergence();
    await tablet.store.refresh();
    expect(tablet.scene().items).toEqual(desktop.scene().items);
  });

  it("does not let that screen's next edit replace one it never saw", async () => {
    const { desktop, tablet, itemId } = await divergence();
    tablet.store.dispatch({ type: "item.rename", itemId, title: "Named on the tablet" });
    await tablet.store.flush();
    await desktop.store.refresh();
    expect(desktop.item(itemId)).toMatchObject({ title: "Named after the restore", note: "Book the train" });
    expect(desktop.scene().conflicts).toMatchObject([{ field: "title", drafts: [{ value: "Named on the tablet" }] }]);
    expect(tablet.scene().items).toEqual(desktop.scene().items);
  });

  it("sends what was written offline meanwhile, and asks only where somebody has written something else", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    backup();
    tablet.store.dispatch({ type: "item.move", itemId, position: { x: 5, y: 5 } });
    await tablet.store.flush();
    tablet.wire.online = false;
    const added = newSceneItemId();
    tablet.store.dispatch({ type: "note.edit", itemId, note: "Book the night train" });
    tablet.store.dispatch({ type: "item.rename", itemId, title: "Named on the tablet" });
    tablet.store.dispatch({ type: "item.add", itemId: added, ...place, title: "Packing" });
    tablet.store.dispatch({ type: "note.edit", itemId: added, note: "Socks" });
    await tablet.store.flush();
    goBack(desktop, tablet);
    for (const title of ["One", "Two", "Three"]) {
      desktop.store.dispatch({ type: "item.rename", itemId, title });
      await desktop.store.flush();
    }
    tablet.wire.online = true;
    await tablet.store.refresh();
    expect(tablet.store.getState()).toMatchObject({ status: "live", unsent: 0, refused: [] });
    expect(tablet.item(itemId)).toMatchObject({ title: "Three", note: "Book the night train", position: { x: 0, y: 0 } });
    expect(tablet.item(added)).toMatchObject({ title: "Packing", note: "Socks" });
    expect(tablet.scene().conflicts).toMatchObject([{ field: "title", current: "Three", drafts: [{ value: "Named on the tablet" }] }]);
    await desktop.store.refresh();
    expect(desktop.scene().items).toEqual(tablet.scene().items);
  });

  it("does an edit once whose reply was lost as it went back, whichever side of the backup it fell on", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    const [before, lost] = [newSceneItemId(), newSceneItemId()];
    tablet.wire.loseReplies = true;
    tablet.store.dispatch({ type: "item.add", itemId: before, ...place, title: "In the backup" });
    await tablet.store.flush();
    backup();
    tablet.store.dispatch({ type: "item.add", itemId: lost, ...place, title: "Not in it" });
    tablet.store.dispatch({ type: "item.rename", itemId, title: "Not in it either" });
    await tablet.store.refresh();
    goBack(desktop, tablet);
    desktop.store.dispatch({ type: "item.pin", itemId, pinned: true });
    await desktop.store.flush();
    tablet.wire.loseReplies = false;
    await tablet.store.refresh();
    expect(tablet.store.getState()).toMatchObject({ status: "live", unsent: 0, refused: [], scene: { conflicts: [] } });
    expect(tablet.scene().items.map((item) => item.title)).toEqual(["Not in it either", "In the backup", "Not in it"]);
  });

  it("does not show as done what an earlier page wrote on a scene that is gone, before the node has said", async () => {
    const { desktop, itemId } = await twoScreens();
    const storage = memoryStorage();
    const open = () => screen("phone", { drafts: webSceneDraftStorage(storage, "drafts") });
    const before = open();
    backup();
    for (const x of [1, 2, 3]) desktop.store.dispatch({ type: "item.move", itemId, position: { x, y: 0 } });
    desktop.store.dispatch({ type: "item.pin", itemId, pinned: true });
    await desktop.store.flush();
    await before.store.refresh();
    before.wire.online = false;
    before.store.dispatch({ type: "note.edit", itemId, note: "Written on the train" });
    before.store.close();
    goBack(desktop);
    await desktop.store.refresh();
    desktop.store.dispatch({ type: "note.edit", itemId, note: "Written after the restore" });
    desktop.store.dispatch({ type: "item.add", itemId: newSceneItemId(), ...place });
    desktop.store.dispatch({ type: "item.add", itemId: newSceneItemId(), ...place });
    await desktop.store.flush();

    const after = open();
    const shown: unknown[] = [];
    after.store.subscribe(() => shown.push(after.store.getState().scene?.items[0]?.note));
    await after.store.refresh();
    // By its number the scene it was written on is newer than the note there now, which its writer never saw.
    expect(shown).not.toContain("Written on the train");
    expect(after.scene().conflicts).toMatchObject([{ field: "note", current: "Written after the restore", drafts: [{ value: "Written on the train" }] }]);
  });

  /** An editor stays open through all of it, or is put back by a page that reloads, and hands in the number it was opened at. */
  it.each([["on one page", false], ["across a reload", true]])("does not mistake what an editor was opened on, %s", async (_name, reload) => {
    const { desktop, itemId } = await twoScreens();
    const storage = memoryStorage();
    const open = () => screen("phone", { drafts: webSceneDraftStorage(storage, "drafts") });
    let phone = open();
    await phone.store.refresh();
    backup();
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Lost" });
    await desktop.store.flush();
    await phone.store.refresh();
    const opened = phone.scene().revision;
    const reopen = async () => {
      if (reload) {
        phone.store.close();
        phone = open();
      }
      await phone.store.refresh();
    };
    await reopen();
    // Nothing has happened since: it writes over what it was opened on.
    phone.store.dispatch({ type: "item.rename", itemId, title: "Seen, and changed" }, { baseRevision: opened });
    await phone.store.flush();
    expect(phone.scene()).toMatchObject({ items: [{ title: "Seen, and changed" }], conflicts: [] });

    goBack(desktop, phone);
    await desktop.store.refresh();
    desktop.store.dispatch({ type: "item.rename", itemId, title: "Named after the restore" });
    await desktop.store.flush();
    expect(allRows(services.runtime.db, "SELECT revision FROM workspace_scenes")).toEqual([{ revision: opened }]);
    // The same number to the node, and never to the editor.
    await reopen();
    expect(phone.scene().revision).toBeGreaterThan(opened);
    phone.store.dispatch({ type: "item.rename", itemId, title: "From the editor" }, { baseRevision: opened });
    await phone.store.flush();
    expect(phone.scene()).toMatchObject({
      items: [{ title: "Named after the restore" }], conflicts: [{ field: "title", drafts: [{ value: "From the editor" }] }],
    });
  });

  it.each([["having read the scene since", true], ["knowing nothing of it", false]])(
    "does not take an item away by a choice made before it, %s, though the conflict has the same id and revision", async (_name, refresh) => {
      const { desktop, tablet, itemId } = await twoScreens();
      const write = async (note: string) => {
        tablet.store.dispatch({ type: "note.edit", itemId, note });
        await tablet.store.flush();
      };
      desktop.wire.online = false;
      desktop.store.dispatch({ type: "item.remove", itemId });
      await write("Seat 1");
      desktop.wire.online = true;
      await desktop.store.refresh();
      backup();
      await write("Seat 12");
      await desktop.store.refresh();
      const [shown] = desktop.scene().conflicts;
      if (shown === undefined) throw new Error("the removal met nothing");
      goBack(desktop, tablet);
      await tablet.store.refresh();
      await write("Seat 30, and the only place it is written down");
      expect(tablet.scene().conflicts).toMatchObject([{ field: "removed", conflictId: shown.conflictId, revision: shown.revision }]);
      if (refresh) await desktop.store.refresh();

      const remove = { use: "draft", commandId: shown.drafts[0]?.commandId as CommandId } as const;
      expect(await desktop.store.resolve(shown, remove)).toMatchObject({ ok: false, code: "CONFLICT_CHANGED" });
      expect(desktop.item(itemId).note).toBe("Seat 30, and the only place it is written down");
      const [now] = desktop.scene().conflicts;
      if (now === undefined) throw new Error("the conflict is gone");
      expect(await desktop.store.resolve(now, remove)).toEqual({ ok: true });
      expect(desktop.scene().items).toEqual([]);
    },
  );
});

describe("an edit the node refuses", () => {
  it("is set aside with what was written while the rest go on, and can be made again", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    desktop.store.dispatch({ type: "item.remove", itemId });
    await desktop.store.flush();
    tablet.store.dispatch({ type: "item.move", itemId, position: { x: 1, y: 1 } });
    const other = newSceneItemId();
    tablet.store.dispatch({ type: "item.add", itemId: other, ...place });
    await tablet.store.flush();
    expect(tablet.scene().items.map((item) => item.itemId)).toEqual([other]);
    const [refused] = tablet.store.getState().refused;
    expect(refused).toMatchObject({ code: "ITEM_REMOVED", edit: { type: "item.move", position: { x: 1, y: 1 } } });
    expect(tablet.store.retry(refused?.commandId ?? "")).toMatchObject({ ok: true });
    await tablet.store.flush();
    const again = tablet.store.getState().refused;
    expect(again).toMatchObject([{ code: "ITEM_REMOVED" }]);
    expect(again[0]?.commandId).not.toBe(refused?.commandId);
    tablet.store.dismiss(again[0]?.commandId ?? "");
    expect(tablet.store.getState().refused).toEqual([]);
  });

  it("does not throw edits away when the node no longer knows this screen", async () => {
    const { tablet, itemId } = await twoScreens();
    const { token } = tablet.wire;
    tablet.wire.token = "not-the-token";
    tablet.store.dispatch({ type: "item.rename", itemId, title: "Signed out" });
    await tablet.store.flush();
    expect(tablet.store.getState()).toMatchObject({ status: "refused", unsent: 1, refused: [] });
    tablet.store.dispatch({ type: "note.edit", itemId, note: "Still here" });
    tablet.wire.token = token;
    await tablet.store.refresh();
    expect(tablet.store.getState()).toMatchObject({ status: "live", unsent: 0, problem: null });
    expect(tablet.item(itemId)).toMatchObject({ title: "Signed out", note: "Still here" });
  });
});

describe("a layout", () => {
  it("is undone from another screen, leaving what was moved since", async () => {
    const { desktop, tablet, itemId } = await twoScreens();
    const second = newSceneItemId();
    desktop.store.dispatch({ type: "item.add", itemId: second, ...place });
    desktop.store.dispatch({
      type: "layout.apply",
      placements: [{ itemId, position: { x: 500, y: 0 } }, { itemId: second, position: { x: 800, y: 0 } }],
    });
    await desktop.store.flush();
    await tablet.store.refresh();
    tablet.store.dispatch({ type: "item.move", itemId: second, position: { x: 7, y: 7 } });
    expect(tablet.store.undoLayout()).toMatchObject({ ok: true });
    await tablet.store.flush();
    expect(tablet.item(itemId).position).toEqual({ x: 0, y: 0 });
    expect(tablet.item(second).position).toEqual({ x: 7, y: 7 });
    expect(tablet.store.undoLayout()).toMatchObject({ ok: false });
  });
});
