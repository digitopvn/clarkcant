import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createSceneStore, createWorkspaceApi, newSceneItemId, webSceneDraftStorage } from "../../../packages/conversation-client/src/workspace/index.ts";
import type { SceneStore, WorkspaceRequest } from "../../../packages/conversation-client/src/workspace/index.ts";
import type {
  SceneCommandRequest, SceneCommandResponse, SceneConflict, SceneEdit, SceneGroup, SceneItem, SceneItemId, SceneSnapshot, WorkspaceClientId, WorkspaceView,
} from "@clarkcant/contracts";
import { allRows, closeDatabase, createBackup, migrate, openDatabase, type Database } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { handleWorkspaceRoutes, type WorkspaceRouteDeps } from "../src/routes/workspace.ts";

/**
 * Three screens editing one scene at random while replies are lost, pages reload and the node goes back to a backup.
 *
 * Whatever happens, three things hold. Nothing on the node is written over by somebody who had not been shown it. No
 * edit goes missing: each is on the node, in a conflict, listed as refused, given up for a newer one by the page that
 * made it, or was done and then lost with what the backup does not have. And once everybody is back, all of them show
 * exactly what the node holds.
 *
 * Every run follows from its seed: nothing here waits for a clock, a disk or a network.
 */

const RUNS = 25;
const STEPS = 90;
const AT = "2026-12-01T09:00:00.000Z";
const IDENTITY = { nodeId: "node_random", ownerPrincipalId: "prin_random" };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-scene-random-"));
  // A screen that is away tries again by itself after a while. Here it is told when.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  vi.useRealTimers();
  await removeTestDirectory(dir);
});

/** Mulberry32: small, and the same on every machine. */
function randomOf(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const below = (limit: number): number => Math.floor(next() * limit);
  return { below, chance: (share: number): boolean => next() < share, pick: <T>(from: readonly T[]): T | undefined => from[below(from.length)] };
}

/** Items have an order on screen. Conflicts and groups have none. */
const byId = (entries: readonly (SceneConflict | SceneGroup)[]) =>
  new Map(entries.map((entry) => ["conflictId" in entry ? entry.conflictId : entry.groupId, entry]));

const ticks = async (count: number): Promise<void> => {
  for (let index = 0; index < count; index += 1) await Promise.resolve();
};

type Part = "title" | "note" | "position";
const PARTS: readonly Part[] = ["title", "note", "position"];
const valueOf = (item: SceneItem, part: Part): string => JSON.stringify(item[part]);

/** An edit somebody made, and for each part it writes over, everything they knew to be there. */
interface Made {
  commandId: string;
  page: Page;
  itemId: string;
  /** What it writes. Never the same twice, so a value says which edit it came from. */
  writes: Partial<Record<Part, string>>;
  knew: Partial<Record<Part, ReadonlySet<string>>>;
}

interface Page {
  store: SceneStore;
  device: Device;
  online: boolean;
  /** The conflict a person is settling, with the item as it was on screen. */
  settling: { conflict: SceneConflict; item: SceneItem | undefined } | undefined;
  /** What they have chosen in conflicts so far, by item. */
  chosen: { itemId: string; value: string }[];
  /** What was waiting in the browser when it opened. It shows that as its own, so what is written here follows it. */
  found: ReadonlySet<string>;
  /** An editor left open on an item's note, and what was known to be there when it opened. */
  editor: { itemId: SceneItemId; revision: number; knew: ReadonlySet<string> } | undefined;
}
interface Device {
  clientId: WorkspaceClientId;
  stored: Map<string, string>;
}

async function run(seed: number, path: string) {
  const random = randomOf(seed);
  let db: Database = openDatabase({ path });
  migrate(db);

  const made = new Map<string, Made>();
  /** Edits done in a history the node no longer has, whose maker was told so. */
  const told = new Set<string>();
  const gone = new Set<string>();
  const givenUp = new Set<string>();
  const problems: string[] = [];
  const counts = { edits: 0, conflicts: 0, lostReplies: 0, reloads: 0, restores: 0, settled: 0 };
  let words = 0;

  const ask = (method: string, pathAndQuery: string, body?: unknown) => {
    const [pathname = "", search = ""] = pathAndQuery.split("?");
    const response = handleWorkspaceRoutes({
      services: { runtime: { db, identity: IDENTITY } } as unknown as WorkspaceRouteDeps["services"],
      request: { method, path: pathname, query: Object.fromEntries(new URLSearchParams(search)), headers: {}, body: body === undefined ? "" : JSON.stringify(body) },
      segments: pathname.split("/").filter((segment) => segment !== ""),
      at: () => AT,
    });
    if (response === undefined) throw new Error(`no route for ${method} ${pathname}`);
    return { status: response.status, body: JSON.parse(JSON.stringify(response.body)) as unknown };
  };
  const onNode = (): SceneSnapshot => (ask("GET", "/workspace").body as WorkspaceView).scene;
  const logged = (): Map<string, string> =>
    new Map(allRows<{ command_id: string; outcome: string }>(db, "SELECT command_id, outcome FROM scene_commands").map((row) => [row.command_id, row.outcome]));

  /* What the node does with a request, watched from beside it. */

  function commandsWatched(path: string, body: SceneCommandRequest) {
    const [before, already] = [new Map(onNode().items.map((item) => [item.itemId as string, item])), logged()];
    const answer = ask("POST", path, body);
    if (answer.status !== 200) return answer;
    const there = new Map([...before].map(([itemId, item]) => [itemId, Object.fromEntries(PARTS.map((part) => [part, valueOf(item, part)]))]));
    for (const outcome of (answer.body as SceneCommandResponse).outcomes) {
      const edit = made.get(outcome.commandId);
      if (edit === undefined || already.has(outcome.commandId)) continue;
      if (outcome.status === "conflict") counts.conflicts += 1;
      if (outcome.status !== "applied" || !outcome.changed) continue;
      const item = there.get(edit.itemId) ?? {};
      for (const part of PARTS) {
        const [had, knew] = [item[part], edit.knew[part]];
        if (had !== undefined && knew !== undefined && !knew.has(had)) {
          problems.push(`${outcome.commandId} wrote over ${part} ${had}, which its maker had not been shown (they knew ${[...knew].join()})`);
        }
      }
      there.set(edit.itemId, { ...item, ...edit.writes });
    }
    return answer;
  }

  function resolutionWatched(page: Page, path: string, body: unknown) {
    const before = onNode();
    const answer = ask("POST", path, body);
    const after = new Map(onNode().items.map((item) => [item.itemId, item]));
    for (const item of before.items) {
      const [now, { conflict, item: shown } = {}] = [after.get(item.itemId), page.settling];
      const changed = PARTS.filter((part) => now === undefined || valueOf(now, part) !== valueOf(item, part));
      if (now === undefined && (shown === undefined || shown.title !== item.title || shown.note !== item.note)) {
        problems.push(`a choice took away ${item.itemId} as it was not shown`);
      }
      if (now !== undefined && changed.some((part) => part !== "position" && JSON.stringify(conflict?.current) !== valueOf(item, part))) {
        problems.push(`a choice wrote over ${changed.join()} of ${item.itemId}, which was not what it was shown against`);
      }
    }
    return answer;
  }

  /* Screens. */

  const devices: [Device, Device] = [
    { clientId: "client_desktop" as WorkspaceClientId, stored: new Map() },
    { clientId: "client_tablet" as WorkspaceClientId, stored: new Map() },
  ];
  const kept = (device: Device, what: "drafts" | "refused"): Record<string, unknown>[] =>
    (JSON.parse(device.stored.get("scene") ?? "{}") as Record<string, Record<string, unknown>[] | undefined>)[what] ?? [];
  const waiting = (device: Device) => new Set(kept(device, "drafts").map((draft) => (draft["command"] as { commandId: string }).commandId));
  /** While it is not over yet, a request can fail to leave, and an answer to come back. */
  let trouble = 0.15;

  function openPage(device: Device): Page {
    const request: WorkspaceRequest = async (method, path, body) => {
      await ticks(random.below(4));
      if (!page.online || random.chance(trouble / 2)) throw new TypeError("fetch failed");
      const answer = path.endsWith("/commands")
        ? commandsWatched(path, body as SceneCommandRequest)
        : path.endsWith("/resolve") ? resolutionWatched(page, path, body) : ask(method, path, body);
      await ticks(random.below(6));
      if (random.chance(trouble)) {
        counts.lostReplies += 1;
        throw new TypeError("the connection was reset");
      }
      if (answer.status >= 400) {
        const { code, message } = answer.body as { code: string; message: string };
        throw Object.assign(new Error(message), { status: answer.status, code });
      }
      if (path.endsWith("/commands")) for (const { commandId } of (answer.body as SceneCommandResponse).outcomes) told.add(commandId);
      return answer.body;
    };
    const storage = {
      getItem: (key: string) => device.stored.get(key) ?? null,
      setItem: (key: string, value: string) => void device.stored.set(key, value),
      removeItem: (key: string) => void device.stored.delete(key),
    };
    const found = waiting(device);
    const page: Page = {
      store: createSceneStore({ api: createWorkspaceApi(request), clientId: device.clientId, drafts: webSceneDraftStorage(storage, "scene"), now: () => new Date(AT) }),
      device, online: true, settling: undefined, chosen: [], found, editor: undefined,
    };
    return page;
  }
  // The second and third are two tabs of one browser: one id, one storage.
  const pages = [openPage(devices[0]), openPage(devices[1]), openPage(devices[1])];

  /* What people do. */

  /** What was written or chosen there from this screen, and what that was written over. */
  const own = (page: Page, itemId: string, part: Part): string[] => [
    ...page.chosen.filter((choice) => choice.itemId === itemId).map((choice) => choice.value),
    ...[...made.values()]
      .filter((other) => (other.page === page || page.found.has(other.commandId)) && other.itemId === itemId)
      .flatMap((other) => [...(other.writes[part] === undefined ? [] : [other.writes[part]]), ...(other.knew[part] ?? [])]),
  ];

  function known(page: Page, itemId: string, part: Part): string[] {
    const shown = page.store.getState().scene?.items.find((item) => item.itemId === itemId);
    return [...(shown === undefined ? [] : [valueOf(shown, part)]), ...own(page, itemId, part)];
  }

  function edit(page: Page, change: SceneEdit & { itemId: SceneItemId }, writes: Made["writes"], over: readonly Part[], editor?: Page["editor"]): void {
    const knew = Object.fromEntries(
      over.map((part) => [part, new Set(editor === undefined ? known(page, change.itemId, part) : [...editor.knew, ...own(page, change.itemId, part)])]),
    );
    const before = waiting(page.device);
    const result = page.store.dispatch(change, editor === undefined ? {} : { baseRevision: editor.revision });
    if (!result.ok) return;
    counts.edits += 1;
    made.set(result.commandId, { commandId: result.commandId, page, itemId: change.itemId, writes, knew });
    const after = waiting(page.device);
    for (const commandId of before) if (!after.has(commandId)) givenUp.add(commandId);
  }

  function somethingWritten(page: Page): void {
    const items = page.store.getState().scene?.items ?? [];
    const item = random.pick(items);
    words += 1;
    if (item === undefined || random.chance(0.12)) {
      const itemId = newSceneItemId();
      const [title, note, position] = [`Title ${String(words)}`, `Note ${String(words)}`, { x: words, y: 0 }];
      edit(page, { type: "item.add", itemId, target: { kind: "note" }, position, size: { width: 100, height: 100 }, title, note },
        { title: JSON.stringify(title), note: JSON.stringify(note), position: JSON.stringify(position) }, []);
      return;
    }
    const { itemId } = item;
    const { editor } = page;
    if (editor !== undefined && random.chance(0.5)) {
      page.editor = undefined;
      const note = `From an editor ${String(words)}`;
      edit(page, { type: "note.edit", itemId: editor.itemId, note }, { note: JSON.stringify(note) }, ["note"], editor);
    } else if (random.chance(0.06)) edit(page, { type: "item.remove", itemId }, {}, ["title", "note"]);
    else if (random.chance(0.25)) {
      const position = { x: words, y: 1 };
      edit(page, { type: "item.move", itemId, position }, { position: JSON.stringify(position) }, ["position"]);
    } else if (random.chance(0.5)) {
      const title = `Title ${String(words)}`;
      edit(page, { type: "item.rename", itemId, title }, { title: JSON.stringify(title) }, ["title"]);
    } else {
      const note = `Note ${String(words)}`;
      edit(page, { type: "note.edit", itemId, note }, { note: JSON.stringify(note) }, ["note"]);
    }
  }

  function editorOpened(page: Page): void {
    const { scene } = page.store.getState();
    const item = random.pick(scene?.items ?? []);
    if (scene !== null && item !== undefined) page.editor = { itemId: item.itemId, revision: scene.revision, knew: new Set(known(page, item.itemId, "note")) };
  }

  async function conflictSettled(page: Page): Promise<void> {
    const { scene } = page.store.getState();
    const conflict = random.pick(scene?.conflicts ?? []);
    if (conflict === undefined || page.settling !== undefined) return;
    const draft = random.pick<SceneConflict["drafts"][number]>(conflict.drafts);
    page.settling = { conflict, item: scene?.items.find((item) => item.itemId === conflict.subject.id) };
    if (draft !== undefined) page.chosen.push({ itemId: conflict.subject.id, value: JSON.stringify(draft.value) });
    // Now and then the scene moves on while they are thinking about it.
    if (random.chance(0.3)) await page.store.refresh();
    const answer = await page.store.resolve(conflict, draft === undefined || random.chance(0.3) ? { use: "current" } : { use: "draft", commandId: draft.commandId });
    if (answer.ok) counts.settled += 1;
    page.settling = undefined;
  }

  function reloaded(index: number): void {
    const page = pages[index];
    if (page === undefined || page.settling !== undefined) return;
    page.store.close();
    counts.reloads += 1;
    const next = openPage(page.device);
    // A host puts an editor back where it was, with the number it was opened at.
    next.editor = page.editor;
    pages[index] = next;
    void next.store.refresh();
  }

  const backup = join(path, "..", `backup-${String(seed)}`);
  function wentBack(): void {
    const before = logged();
    closeDatabase(db);
    for (const ending of ["", "-wal", "-shm"]) rmSync(`${path}${ending}`, { force: true });
    copyFileSync(join(backup, "backup.sqlite"), path);
    db = openDatabase({ path });
    migrate(db);
    counts.restores += 1;
    const after = logged();
    for (const commandId of before.keys()) if (!after.has(commandId)) gone.add(commandId);
  }

  /* The run. */

  await Promise.all(pages.map((page) => page.store.refresh()));
  const [backedUpAt, restoredAt] = [Math.floor(STEPS * 0.3) + random.below(15), Math.floor(STEPS * 0.55) + random.below(15)];
  for (let step = 0; step < STEPS; step += 1) {
    if (step === backedUpAt) createBackup({ db, destination: backup, now: () => AT });
    if (step === restoredAt) wentBack();
    const index = random.below(pages.length);
    const page = pages[index];
    if (page === undefined) continue;
    const what = random.below(100);
    if (what < 48) somethingWritten(page);
    else if (what < 56) editorOpened(page);
    else if (what < 65) void page.store.refresh();
    else if (what < 71) page.online = !page.online;
    else if (what < 88) void conflictSettled(page);
    else if (what < 93) reloaded(index);
    else await page.store.flush();
    await ticks(random.below(12));
  }

  // Everybody comes back, and what a closed page left behind is sent by the next one to open.
  trouble = 0;
  for (const page of pages) page.online = true;
  await Promise.all(pages.map((page) => page.store.refresh()));
  for (const device of devices) pages.push(openPage(device));
  for (let round = 0; round < 3; round += 1) for (const page of pages) await page.store.refresh();

  const { items, groups, conflicts, revision } = onNode();
  for (const [index, page] of pages.entries()) {
    const { scene, status, unsent, problem } = page.store.getState();
    if (status !== "live" || unsent > 0) problems.push(`screen ${String(index)} is ${status} with ${String(unsent)} waiting: ${JSON.stringify(problem)}`);
    const shown = { items: scene?.items, groups: byId(scene?.groups ?? []), conflicts: byId(scene?.conflicts ?? []) };
    if (!isDeepStrictEqual(shown, { items, groups: byId(groups), conflicts: byId(conflicts) })) {
      problems.push(`screen ${String(index)} does not show what is on the node`);
    }
  }
  const done = logged();
  const refused = new Map(devices.flatMap((device) => kept(device, "refused").map((entry) => [entry["commandId"], entry["code"]])));
  for (const { commandId, writes } of made.values()) {
    const outcome = done.get(commandId);
    if (outcome === undefined && !givenUp.has(commandId) && !(gone.has(commandId) && told.has(commandId))) {
      problems.push(`${commandId} (${JSON.stringify(writes)}) went missing`);
    }
    if (outcome !== undefined && (JSON.parse(outcome) as { status: string }).status === "rejected" && !refused.has(commandId)) {
      problems.push(`${commandId} (${JSON.stringify(writes)}) was refused and nobody was told`);
    }
  }
  for (const [commandId, code] of refused) {
    if (code !== "ITEM_UNKNOWN" && code !== "ITEM_REMOVED") problems.push(`${String(commandId)} was refused with ${String(code)}`);
  }
  for (const page of pages) page.store.close();
  closeDatabase(db);
  return { problems, counts: { ...counts, revision } };
}

it("nothing unseen is written over, no edit goes missing and all screens agree, whatever is lost on the way", async () => {
  const total = { edits: 0, conflicts: 0, lostReplies: 0, reloads: 0, restores: 0, settled: 0, revision: 0 };
  const problems: string[] = [];
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const result = await run(seed, join(dir, `node-${String(seed)}.sqlite`));
    problems.push(...result.problems.map((problem) => `run ${String(seed)}: ${problem}`));
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += result.counts[key];
  }
  expect(problems).toEqual([]);
  // The runs are worth something only if all of it happened.
  expect(total.restores).toBe(RUNS);
  for (const key of ["edits", "conflicts", "lostReplies", "reloads", "settled"] as const) expect(total[key], key).toBeGreaterThan(RUNS / 5);
});
