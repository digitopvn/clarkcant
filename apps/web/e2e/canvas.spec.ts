import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, type Locator, type Page } from "@playwright/test";

import { STAGE_RUN, test as base } from "./layout-journeys.ts";
import { startOwnNode, type OwnNode } from "./own-node.ts";
import type { Instant, Pin, WidgetInstance } from "@clarkcant/contracts";
import { createPin, upsertWidgetInstance } from "../../../packages/storage/src/repositories/widgets.ts";
import type { SemanticBounds } from "../../../packages/conversation-client/src/canvas/semantic-bounds.ts";

/**
 * The canvas in a real browser, against a node of its own whose model and voice are scripted.
 *
 * Asked here is only what neither a unit test nor the controller's test against the node's routes can answer: whether a
 * running widget survives the way from chat to canvas and back, where the keyboard is, what is drawn over what, and what
 * twenty frames cost. Labels are Vietnamese, the language the page starts in.
 */

const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");
const AT = "2026-12-01T09:00:00.000Z";

/** The canvas's scene, as another screen of the same person would change it. */
interface Seed {
  id: string;
  target?: object;
  title?: string;
  note?: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

interface Bench {
  node: OwnNode;
  page: Page;
  api: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  /** The node's own database, for rows no route creates and for whom a widget's lease belongs to. */
  db: DatabaseSync;
}

const test = base.extend<{ bench: Bench }>({
  bench: async ({ page }, use, info) => {
    const node = await startOwnNode(`canvas ${String(info.workerIndex)}`, { CC_DIRECTORY_INDEX: join(process.cwd(), "apps", "web", "e2e", "fixtures", "directory.json") });
    const db = new DatabaseSync(join(node.dataDir, "node.sqlite"), { timeout: 5_000 });
    const api: Bench["api"] = async (method, path, body) => {
      const response = await fetch(`${node.origin}${path}`, {
        method,
        headers: { authorization: `Bearer ${node.localToken}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`${method} ${path} failed: ${String(response.status)} ${text}`);
      return JSON.parse(text) as never;
    };
    try {
      await use({ node, page, api, db });
    } finally {
      await page.close();
      db.close();
      await node.stop();
    }
  },
});

/** The page's own language and first-run screen are other specs' business; what is counted here is whether it ever asks to listen. */
async function openApp({ page, node }: Bench): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("cc_onboarded", "1");
    const probe = window as unknown as { __listened: number };
    probe.__listened = 0;
    const devices = navigator.mediaDevices as MediaDevices | undefined;
    if (devices === undefined) return;
    const ask = devices.getUserMedia.bind(devices);
    devices.getUserMedia = (constraints) => {
      probe.__listened += 1;
      return ask(constraints);
    };
  });
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
}

const composer = (page: Page): Locator => page.locator("[data-composer='true']");
const canvas = (page: Page): Locator => page.locator("[data-canvas='true']");
const item = (page: Page, id: string): Locator => page.locator(`[data-canvas-item="${id}"]`);
const shoot = async (page: Page, name: string): Promise<void> => {
  mkdirSync(EVIDENCE, { recursive: true });
  // Movement has ended, so two runs give the same picture.
  await page.waitForTimeout(450);
  await page.screenshot({ path: join(EVIDENCE, `canvas-${name}.png`) });
};

async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** Edits from another screen, which holds the scene as it stands. */
let commands = 0;
async function command(bench: Bench, changes: object[]): Promise<void> {
  for (let from = 0; from < changes.length; from += 20) {
    const { scene } = await bench.api<{ scene: { sceneId: string; cursor: string } }>("GET", "/workspace");
    const { outcomes } = await bench.api<{ outcomes: { status: string }[] }>("POST", `/workspace/scenes/${scene.sceneId}/commands`, {
      v: 1, clientId: "client_elsewhere", after: scene.cursor,
      commands: changes.slice(from, from + 20).map((change) => ({ v: 1, commandId: `cmd_seed${String((commands += 1))}`, base: scene.cursor, ...change })),
    });
    expect(outcomes.filter((outcome) => outcome.status !== "applied")).toEqual([]);
  }
}

const seed = (bench: Bench, seeds: Seed[]): Promise<void> =>
  command(bench, seeds.map(({ id, x, y, width = 280, height = 180, target = { kind: "note" }, ...rest }) => ({
    type: "item.add", itemId: `sitem_${id}`, target, position: { x, y }, size: { width, height }, ...rest,
  })));

async function conversation(bench: Bench, title: string): Promise<string> {
  return (await bench.api<{ conversationId: string }>("POST", "/conversations", { title })).conversationId;
}

/** A widget of a conversation's, written the way the node writes one: a turn would make them one at a time. */
function widget({ db, node }: Bench, conversationId: string, name: string, definitionId: string, props: object): object {
  const { nodeId, ownerPrincipalId } = JSON.parse(readFileSync(join(node.dataDir, "identity.json"), "utf8")) as Pick<WidgetInstance, "ownerPrincipalId"> & { nodeId: string };
  const instanceId = `winst_${name}`;
  // SAFETY: ids and an instant this file writes itself; the node reads the rows back through its own contract.
  upsertWidgetInstance(db, {
    instanceId, definitionRef: { id: definitionId, version: "0.1.0", packageDigest: `sha256:${"b".repeat(64)}` }, ownerNodeId: nodeId, ownerPrincipalId, revision: 1, presentationRevision: 1,
    dataRevision: 1, actionBindingRevision: 1, props, dataRefs: [], connectionRefs: [], actionBindingIds: [], lifecycle: "active",
  } as unknown as WidgetInstance, AT as Instant);
  createPin(db, { pinId: `pin_${name}`, conversationId, instanceId, displayMode: "compact", position: 0, refreshPolicy: "manual", createdAt: AT } as unknown as Pin);
  return { kind: "widget", nodeId, instanceId, conversationId };
}

/** The package whose widget runs in a frame, installed the way a person installs it. Without it the widget is one that is off. */
const installFrames = (bench: Bench): Promise<unknown> =>
  bench.api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });

const lease = ({ db }: Bench, instanceId: string): string | undefined =>
  (db.prepare("SELECT owner_token AS token FROM widget_live_owners WHERE instance_id = ?").get(instanceId) as { token: string } | undefined)?.token;

/** The canvas's module for what is on screen, run in the page as another feature would run it. */
async function bounds(page: Page, call: string): Promise<SemanticBounds[]> {
  const source = ["visibility.ts", "canvas/semantic-bounds.ts"]
    .map((file) => stripTypeScriptTypes(readFileSync(join(process.cwd(), "packages/conversation-client/src", file), "utf8")).replace(/^export /gm, "").replace(/^import .*$/gm, ""))
    .join("\n");
  return page.evaluate(`(() => { ${source}\n const root = document.querySelector("[data-canvas-stage]"); return ${call}; })()`);
}

const focused = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const at = document.activeElement;
    return at?.getAttribute("data-canvas-item") ?? at?.getAttribute("data-canvas-row") ?? at?.getAttribute("data-canvas-tool") ?? at?.getAttribute("aria-label") ?? at?.tagName ?? "";
  });

test("a mini-app goes from chat to the canvas, on its own, beside the chat and back without starting again", async ({ bench }) => {
  const { page } = bench;
  await page.setViewportSize({ width: 1440, height: 900 });
  await installFrames(bench);
  await openApp(bench);
  await send(page, "widget cách ly");
  await page.locator("[data-open-live]").last().click();
  const frame = page.locator("[data-widget-frame] iframe");
  const inside = page.frameLocator("[data-widget-frame] iframe");
  await expect(page.locator("[data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  await inside.locator("[data-widget-increment]").click();
  await expect(inside.locator("[data-widget-saved-state='saved']")).toBeVisible();
  const instanceId = (await page.locator("[data-put-on-canvas^='widget:']").last().getAttribute("data-put-on-canvas"))!.slice("widget:".length);
  const owner = lease(bench, instanceId);
  expect(owner).toBeDefined();
  // A mark only this run of the widget's code has. A frame that is loaded again, or a second one, does not have it.
  await (await (await frame.elementHandle())?.contentFrame())?.evaluate(() => void ((window as unknown as { __run: string }).__run = "the first"));
  const same = async (where: string): Promise<void> => {
    await expect(page.locator(where).locator("[data-widget-frame]"), where).toBeVisible();
    await expect(frame, "one frame on the whole page").toHaveCount(1);
    const run = await (await (await frame.elementHandle())?.contentFrame())?.evaluate(() => (window as unknown as { __run?: string }).__run);
    expect(run, where).toBe("the first");
    await expect(inside.locator("[data-widget-count]")).toHaveText("1");
    expect(lease(bench, instanceId), "the same lease").toBe(owner);
  };

  await page.locator("[data-put-on-canvas^='widget:']").last().click();
  await expect(canvas(page)).toHaveAttribute("data-place", "instead");
  await same("[data-canvas-item]");
  await page.locator("[data-canvas-focus]").first().click();
  await expect(page.locator("[data-canvas-item][data-presented]")).toBeVisible();
  await same("[data-canvas-item][data-presented]");
  await shoot(page, "focus");
  await page.locator("[data-canvas-leave]").click();
  await same("[data-canvas-item]");

  await page.keyboard.press("Control+Shift+Backslash");
  await expect(canvas(page)).toHaveAttribute("data-place", "beside");
  await expect(composer(page)).toBeInViewport();
  await same("[data-canvas-item]");
  await shoot(page, "beside");
  await page.locator(`[data-pin-live] [data-bring-to-chat="${instanceId}"]`).click();
  await same("[data-pin-live]");
  await expect(page.locator("[data-canvas-item]")).toContainText("Đang mở trong chat.");
  // Escape pressed on the canvas is the canvas's: the widget open in the chat beside it goes on.
  await page.locator("[data-canvas-item]").focus();
  await page.keyboard.press("Space");
  await expect(page.locator("[data-canvas-chrome='outline']")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-canvas-chrome='outline']")).toHaveCount(0);
  await same("[data-pin-live]");
  await page.locator("[data-canvas-item]").getByRole("button", { name: "Đưa về canvas" }).click();
  await same("[data-canvas-item]");

  await page.keyboard.press("Control+Backslash");
  await expect(canvas(page)).toHaveCount(0);
  await same("[data-pin-live]");
  await inside.locator("[data-widget-increment]").click();
  await expect(inside.locator("[data-widget-count]")).toHaveText("2");
});

test("a mini-app the chat could not take over goes on on the canvas, which says so until the next try", async ({ bench }) => {
  const { page } = bench;
  await page.setViewportSize({ width: 1440, height: 900 });
  await installFrames(bench);
  await openApp(bench);
  await send(page, "widget cách ly");
  await page.locator("[data-put-on-canvas^='widget:']").last().click();
  const frame = page.locator("[data-canvas-item] [data-widget-frame]");
  const inside = page.frameLocator("[data-widget-frame] iframe");
  await expect(frame).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  await inside.locator("[data-widget-increment]").click();
  await expect(inside.locator("[data-widget-count]")).toHaveText("1");
  const toChat = async (): Promise<void> => {
    await page.locator("[data-canvas-more]").first().click();
    await page.locator("[data-menu-entry='chat']").click();
  };

  const pins = /\/conversations\/[^/]+\/pins$/u;
  let failed = 0;
  await page.route(pins, async (route) => {
    failed += 1;
    await (failed === 1 ? route.abort("connectionfailed") : route.fulfill({ status: 503, contentType: "application/json", body: '{"code":"BUSY","message":"busy"}' }));
  });
  const said = page.locator("[data-canvas-said]");
  for (const place of ["instead", "beside"]) {
    if (place === "beside") await page.keyboard.press("Control+Shift+Backslash");
    await expect(canvas(page)).toHaveAttribute("data-place", place);
    await toChat();
    await expect(said).toContainText("Chưa chuyển được");
    await expect(said).toHaveAttribute("data-tone", "warning");
    await expect(canvas(page), "the canvas stays").toHaveAttribute("data-place", place);
    await expect(frame).toHaveAttribute("data-frame-status", "ready");
    await expect(inside.locator("[data-widget-count]"), "and the widget goes on").toHaveText("1");
  }
  await page.waitForTimeout(6_000);
  await expect(said, "it is not gone before it is read").toContainText("Chưa chuyển được");
  await shoot(page, "not-moved");
  expect(failed).toBe(2);

  await page.unroute(pins);
  await toChat();
  await expect(page.locator("[data-pin-live] [data-widget-frame]")).toBeVisible();
  await expect(inside.locator("[data-widget-count]")).toHaveText("1");
  await expect(said).toHaveCount(0);
});

test("opens however it is asked, and closing it cancels nothing and loses nothing", async ({ bench }) => {
  const { page, api, node } = bench;
  await page.setViewportSize({ width: 1440, height: 900 });
  const conversationId = await conversation(bench, "Kế hoạch mở quán");
  await seed(bench, [{ id: "note", title: "Việc cần nhớ", note: "Gọi thợ điện", x: 0, y: 0 }]);
  await openApp(bench);
  // This browser never opened it, and the header says all the same that there is something on it.
  await expect(page.locator("[data-canvas-mark]")).toBeVisible();
  await send(page, "mở canvas");
  await expect(canvas(page)).toBeVisible();
  const close = async (): Promise<void> => {
    await page.keyboard.press("Control+Backslash");
    await expect(canvas(page)).toHaveCount(0);
  };
  await close();

  await page.locator("[data-canvas-mark]").click();
  await expect(item(page, "sitem_note")).toContainText("Gọi thợ điện");
  await close();
  await send(page, "/canvas");
  await expect(canvas(page)).toBeVisible();
  await close();
  await send(page, "mở canvas cạnh chat");
  await expect(canvas(page)).toHaveAttribute("data-place", "beside");
  await page.locator("[data-canvas-tool='beside']").click();
  await expect(canvas(page)).toHaveAttribute("data-place", "instead");
  await close();

  // A long job goes on in the background, half a message is written, and neither notices the canvas.
  await api("POST", "/background-sessions", { conversationId, text: "việc nền dài: đọc lại báo cáo" });
  await expect(page.locator("[data-background-sessions='1']")).toBeVisible({ timeout: 20_000 });
  await composer(page).fill("viết dở");
  const wrote = await composer(page).evaluate((field) => field === document.activeElement);
  expect(wrote).toBe(true);
  await page.keyboard.press("Control+Backslash");
  await expect(canvas(page)).toBeVisible();
  expect(await composer(page).evaluate((field) => field === document.activeElement), "the words being written keep the keyboard").toBe(true);
  await close();
  await expect(composer(page)).toHaveValue("viết dở");
  await expect(page.locator("[data-background-sessions]"), "the job goes on").toHaveAttribute("data-background-sessions", "1");
  await composer(page).fill("");
  // The job itself can stand on the canvas, and says there how it is going.
  await page.locator("[data-background-sessions]").hover();
  await page.locator("[data-put-on-canvas^='work:']").click();
  await expect(page.locator("[data-item-kind='background-work'] [data-canvas-activity='running']")).toBeVisible();
  await close();

  // Spoken, with the scripted recogniser standing in for the provider.
  await fetch(`${node.origin}/voice-fixture/words`, { method: "POST", headers: { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" }, body: JSON.stringify({ words: "mở canvas" }) });
  await page.locator('[data-voice-open="true"]').click();
  await expect(canvas(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("[data-canvas-chrome='number']").first(), "numbered while it is spoken to").toHaveText("1");
});

test("a table on the canvas takes what Clark changes and what the person writes, however far the view goes", async ({ bench }) => {
  const { page, api } = bench;
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(bench);
  await send(page, `bố cục JSON ${JSON.stringify({
    title: "Kế hoạch quay",
    data: { scenes: { rows: [{ id: "s1", name: "Mở đầu", duration: 8 }, { id: "s2", name: "Chợ sớm", duration: 12 }] } },
    tables: [{
      key: "scenes", label: "Cảnh", origin: "user", rowId: "id", roles: { label: "name" },
      columns: [{ key: "name", label: "Tên cảnh", type: "text" }, { key: "duration", label: "Độ dài", type: "number", unit: "s" }],
    }],
    layout: { kind: "stack", children: [{ kind: "widget", widget: "canvas.table@1", rows: { table: "scenes", fields: ["name", "duration"] }, props: { title: "Bảng cảnh" } }] },
  })}`);
  await page.locator("[data-put-on-canvas^='widget:']").last().click({ timeout: 30_000 });
  const table = page.locator("[data-canvas-item] [data-ownership='owner'] [data-surface-composition]");
  const cell = (id: string): Locator => table.locator(`[data-cell="${id}"]`);
  await expect(cell("s1.name")).toContainText("Mở đầu", { timeout: 20_000 });
  const instanceId = (await page.locator("[data-put-on-canvas^='widget:']").last().getAttribute("data-put-on-canvas"))!.slice("widget:".length);
  const kept = async (): Promise<string> => JSON.stringify(await api("GET", `/conversations/${await page.evaluate(() => sessionStorage.getItem("cc_conversation"))}/widgets/${instanceId}/live`));

  // Asked for in the composer under the canvas, and there before the person's own next edit is made on it.
  await send(page, `sửa bản xem JSON ${JSON.stringify({ action: "edit", edit: { kind: "set", table: "scenes", row: "s2", cells: { name: "Chợ nổi" } } })}`);
  await expect(cell("s2.name")).toContainText("Chợ nổi", { timeout: 4_000 });
  await cell("s1.name").locator(".cc-cell-value").click();
  await cell("s1.name").locator("input").fill("Bến sông");
  await page.keyboard.press("Enter");
  await expect.poll(kept).toContain("Bến sông");
  await expect(table.locator("[data-composition-unkept]")).toHaveCount(0);

  // Half a name is written, and the person looks at the whole of the canvas from far away before finishing it.
  await cell("s2.name").locator(".cc-cell-value").click();
  await cell("s2.name").locator("input").fill("Chợ nổi Cái");
  const stage = (await page.locator("[data-canvas-stage]").boundingBox())!;
  await page.mouse.move(stage.x + 60, stage.y + stage.height / 2);
  await page.keyboard.down("Control");
  for (let turn = 0; turn < 8; turn += 1) await page.mouse.wheel(0, 120);
  await page.keyboard.up("Control");
  await page.waitForTimeout(500);
  await expect(page.locator(".cc-canvas-percent")).not.toContainText("100%");
  await expect(cell("s2.name").locator("input")).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(" Răng");
  await page.keyboard.press("Enter");
  await expect.poll(kept).toContain("Chợ nổi Cái Răng");
});

/** A table on the canvas, one value of it changed by hand: what a typed undo is then asked about. */
async function changedTableOnCanvas(bench: Bench) {
  const { page, api } = bench;
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(bench);
  await send(page, `bố cục JSON ${JSON.stringify({
    title: "Kế hoạch quay",
    data: { scenes: { rows: [{ id: "s1", name: "Mở đầu", duration: 8 }] } },
    tables: [{
      key: "scenes", label: "Cảnh", origin: "user", rowId: "id", roles: { label: "name" },
      columns: [{ key: "name", label: "Tên cảnh", type: "text" }, { key: "duration", label: "Độ dài", type: "number", unit: "s" }],
    }],
    layout: { kind: "stack", children: [{ kind: "widget", widget: "canvas.table@1", rows: { table: "scenes", fields: ["name", "duration"] }, props: { title: "Bảng cảnh" } }] },
  })}`);
  await page.locator("[data-put-on-canvas^='widget:']").last().click({ timeout: 30_000 });
  const table = page.locator("[data-canvas-item] [data-ownership='owner'] [data-surface-composition]");
  const cell = table.locator('[data-cell="s1.name"]');
  await expect(cell).toContainText("Mở đầu", { timeout: 20_000 });
  const instanceId = (await page.locator("[data-put-on-canvas^='widget:']").last().getAttribute("data-put-on-canvas"))!.slice("widget:".length);
  /** The value as the node holds it, whether or not the view is drawn. */
  const held = async (): Promise<string> => {
    const conversationId = await page.evaluate(() => sessionStorage.getItem("cc_conversation"));
    const live = await api<{ data: { document: { tables: { scenes: { cells: { name: string } }[] } } } }>("GET", `/conversations/${conversationId ?? ""}/widgets/${instanceId}/live`);
    return live.data.document.tables.scenes[0]?.cells.name ?? "";
  };
  await cell.locator(".cc-cell-value").click();
  await cell.locator("input").fill("Bến sông");
  const kept = page.waitForResponse((answer) => answer.request().method() === "POST" && answer.url().endsWith("/actions"));
  await page.keyboard.press("Enter");
  expect((await kept).status()).toBe(200);
  await expect(cell).toContainText("Bến sông");
  await page.waitForLoadState("networkidle");
  const onCanvas = async (): Promise<number> => (await api<{ scene: { items: unknown[] } }>("GET", "/workspace")).scene.items.length;
  await expect.poll(onCanvas).toBe(1);
  return { table, cell, held, onCanvas };
}

test("a typed undo takes back the last change in a view the canvas no longer draws, and leaves the view where it is", async ({ bench }) => {
  const { page } = bench;
  const { table, held, onCanvas } = await changedTableOnCanvas(bench);
  const stage = (await page.locator("[data-canvas-stage]").boundingBox())!;
  await page.mouse.move(stage.x + 60, stage.y + stage.height - 60);
  for (let turn = 0; turn < 12; turn += 1) await page.mouse.wheel(900, 900);
  await expect(table).toHaveCount(0);

  await send(page, "hoàn tác");
  await expect.poll(held).toBe("Mở đầu");
  await expect(page.locator("[data-canvas-chrome='status']")).toContainText("Đã hoàn tác: sửa");
  expect(await onCanvas()).toBe(1);
});

test("a typed undo the node refuses is not said to be done", async ({ bench }) => {
  const { page } = bench;
  const { cell, held, onCanvas } = await changedTableOnCanvas(bench);
  await page.route(/\/widgets\/[^/]+\/actions$/u, async (route) => {
    const { input } = route.request().postDataJSON() as { input: Record<string, unknown> };
    if (Object.keys(input).length > 0) return route.fallback();
    return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ code: "REVISION_MISMATCH", message: "the instance moved on" }) });
  });

  await send(page, "hoàn tác");
  await expect(page.getByText("Chưa hoàn tác được").first()).toBeVisible();
  await expect(page.getByText("Đã hoàn tác")).toHaveCount(0);
  await expect(cell).toContainText("Bến sông");
  expect(await held()).toBe("Bến sông");
  expect(await onCanvas()).toBe(1);
});

test("things dragged together stay over one another as they were", async ({ bench }) => {
  const { page } = bench;
  // The second lies on the first, and reads before it.
  await seed(bench, [{ id: "under", title: "Dưới", x: 60, y: 60 }, { id: "over", title: "Trên", x: 0, y: 0 }]);
  await openApp(bench);
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator("[data-canvas-item]")).toHaveCount(2);
  await page.keyboard.press("Control+a");
  await expect(page.locator("[data-canvas-chrome='outline']")).toHaveCount(2);
  await page.waitForTimeout(500);
  const from = (await item(page, "sitem_over").boundingBox())!;
  const grip = (await item(page, "sitem_over").locator("[data-canvas-grip]").boundingBox())!;
  await page.mouse.move(grip.x + 30, grip.y + 8);
  await page.mouse.down();
  await page.mouse.move(grip.x + 90, grip.y + 48, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await item(page, "sitem_over").boundingBox())!.x).toBeGreaterThan(from.x + 40);
  const layer = (id: string): Promise<number> => item(page, id).evaluate((element) => Number(getComputedStyle(element).zIndex));
  expect(await layer("sitem_over")).toBeGreaterThan(await layer("sitem_under"));
});

test("a group's name is read and used from far away, with something standing right above it", async ({ bench }) => {
  const { page } = bench;
  await page.setViewportSize({ width: 390, height: 640 });
  await seed(bench, [{ id: "above", title: "Bản kế hoạch", x: 0, y: 0, width: 640, height: 600 }, ...["a", "b"].map((id, index) => ({ id, title: id, x: index * 300, y: 660 })), { id: "far", title: "Xa", x: 1600, y: 0 }]);
  await command(bench, [{ type: "item.group", groupId: "sgrp_kit", itemIds: ["sitem_a", "sitem_b"], title: "Đồ nghề" }]);
  await openApp(bench);
  await page.locator("[data-canvas-mark]").click();
  await page.locator("[data-canvas-tool='overview']").click();
  const name = page.locator("[data-canvas-group] .cc-canvas-title");
  await expect(name).toHaveText("Đồ nghề");
  await page.waitForTimeout(450);
  await shoot(page, "group-far");
  await name.click({ timeout: 5_000 });
  await expect(page.locator("[data-canvas-chrome='outline']")).toHaveCount(2);
});

test("the first message of a conversation does not move what is on the canvas", async ({ bench }) => {
  const { page } = bench;
  await seed(bench, [{ id: "a", title: "Một", x: 0, y: 0 }]);
  await openApp(bench);
  await page.keyboard.press("Control+Backslash");
  await expect(item(page, "sitem_a")).toBeVisible();
  const shell = page.locator(".cc-shell");
  await expect(shell).toHaveAttribute("data-view", "hero");
  // Opening the canvas moves things; what is compared is where they came to rest.
  await page.waitForTimeout(450);
  // The canvas ends where the composer begins, so the composer has to hold its place as the start screen goes.
  const standing = async (): Promise<unknown> => [
    await canvas(page).boundingBox(),
    await item(page, "sitem_a").boundingBox(),
    await page.locator(".cc-composer-wrap").boundingBox(),
  ];
  const before = await standing();
  await send(page, "xin chào");
  await expect(shell).toHaveAttribute("data-view", "conversation");
  // Wait for the reply, which is what redraws the conversation under the canvas and has it measured again.
  await expect(page.locator(".cc-timeline")).toContainText("xin chào");
  await page.waitForTimeout(1000);
  expect(await standing()).toEqual(before);
});

test("a reply that arrives while the canvas is in use moves neither the view nor the keyboard", async ({ bench }) => {
  const { page } = bench;
  await seed(bench, [{ id: "a", title: "Một", x: 0, y: 0 }, { id: "b", title: "Hai", x: 340, y: 0 }]);
  await openApp(bench);
  await send(page, "viết một câu trả lời thật dài");
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator("[data-canvas-reply='writing']")).toBeVisible();
  await item(page, "sitem_b").focus();
  const world = page.locator(".cc-canvas-world");
  const before = await world.getAttribute("style");
  // The reply ends without this page being touched: it is stopped from another screen.
  const { id } = bench.db.prepare("SELECT conversation_id AS id FROM conversations ORDER BY created_at DESC LIMIT 1").get() as { id: string };
  await bench.api("POST", `/conversations/${id}/stop`, {});
  await expect(page.locator("[data-canvas-reply='new']")).toBeVisible({ timeout: 20_000 });
  expect(await focused(page)).toBe("sitem_b");
  expect(await world.getAttribute("style")).toBe(before);
  await page.locator("[data-canvas-reply='new']").getByRole("button", { name: "Mở chat" }).click();
  await expect(canvas(page)).toHaveCount(0);
});

test("twenty frames, six of which cannot run, come back with no more than eight running", async ({ bench }, info) => {
  const { page } = bench;
  await page.setViewportSize({ width: 1440, height: 900 });
  await installFrames(bench);
  const conversationId = await conversation(bench, "Hai mươi khung");
  const kind = (index: number): [string, object] =>
    index % 7 === 3 ? ["com.example.gone.main@1", { title: `Đang tắt ${String(index)}` }] : index % 7 === 5 ? ["canvas.hologram@9", { title: `Bản mới ${String(index)}` }] : ["com.example.frame-widget.main@1", { title: `Khung ${String(index)}` }];
  await seed(bench, Array.from({ length: 20 }, (_, index) => {
    const [definition, props] = kind(index);
    return { id: `f${String(index)}`, target: widget(bench, conversationId, `f${String(index)}`, definition, props), x: (index % 5) * 424, y: Math.floor(index / 5) * 304, width: 400, height: 280 };
  }));
  await openApp(bench);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const heap = async (): Promise<number> => {
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    return (metrics.find((metric) => metric.name === "JSHeapUsedSize")?.value ?? 0) / 1024 / 1024;
  };
  const running = async (): Promise<number> => page.locator("[data-canvas] iframe").count();
  const empty = await heap();
  const from = Date.now();
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator("[data-canvas-item]")).toHaveCount(20);
  const placed = Date.now() - from;
  // All of it is in view and too small to use, so nothing runs until the person goes closer.
  await shoot(page, "twenty-overview");
  expect(await running()).toBe(0);
  const closer = Date.now();
  await page.locator("[data-canvas-tool='zoom-in']").click();
  await page.locator("[data-canvas-tool='zoom-in']").click();
  await expect(page.locator("[data-canvas] [data-frame-status='ready']").first()).toBeVisible({ timeout: 20_000 });
  let most = 0;
  const count = async (): Promise<void> => {
    most = Math.max(most, await running());
  };
  await expect.poll(async () => { await count(); return page.locator("[data-canvas] [data-frame-status='ready']").count(); }, { timeout: 20_000 }).toBeGreaterThanOrEqual(6);
  const ready = Date.now() - closer;
  await shoot(page, "twenty-live");
  const loaded = await heap();

  // Across the whole of it and back, the way a person looks around.
  await page.mouse.move(700, 450);
  for (const [dx, dy] of [[900, 0], [0, 700], [-1800, 0], [0, -1400], [900, 700]] as const) {
    await page.mouse.wheel(dx, dy);
    await page.waitForTimeout(250);
    await count();
  }
  const after = await heap();

  // The page loaded again, with the canvas where it was: the whole way from nothing to widgets that can be used.
  await page.locator("[data-canvas-tool='overview']").click();
  for (let step = 0; step < 2; step += 1) await page.locator("[data-canvas-tool='zoom-in']").click();
  await page.waitForTimeout(700);
  const again = Date.now();
  await page.reload();
  await expect(page.locator("[data-canvas-item]")).toHaveCount(20, { timeout: 20_000 });
  const restored = Date.now() - again;
  await expect.poll(async () => { await count(); return page.locator("[data-canvas] [data-frame-status='ready']").count(); }, { timeout: 20_000 }).toBeGreaterThanOrEqual(6);
  const usable = Date.now() - again;

  await page.locator("[data-canvas-tool='overview']").click();
  // The six that cannot run, and not one that failed on the way.
  await expect(page.locator("[data-canvas-fallback]")).toHaveCount(6);
  expect(most).toBeGreaterThan(0);
  expect(most).toBeLessThanOrEqual(8);
  const measured = `20 frames: placed ${String(placed)} ms after opening; widgets ready ${String(ready)} ms after going closer; page loaded again, all 20 back in ${String(restored)} ms and widgets ready in ${String(usable)} ms; at most ${String(most)} running; page heap ${empty.toFixed(1)} MB before, ${loaded.toFixed(1)} MB with them running, ${after.toFixed(1)} MB after looking around`;
  info.annotations.push({ type: "measured", description: measured });
  console.log(measured);

  // One that is off and one this version cannot draw say so, and are otherwise things like the others.
  for (const [id, words] of [["sitem_f3", "Tiện ích của mục này đang tắt."], ["sitem_f5", "Bản này chưa hiển thị được mục này."]] as const) {
    await item(page, id).focus();
    await page.keyboard.press("Enter");
    await expect(item(page, id)).toContainText(words);
    await expect(item(page, id).locator("iframe")).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(await focused(page)).toBe(id);
  }
});

test("thirty things later, the photo from before is found by asking, and the view is as it was left", async ({ bench }) => {
  const { page } = bench;
  const conversationId = await conversation(bench, "Chuyến đi");
  const photos = ["dalat", "hoian"].map((name, index) => ({ id: name, target: widget(bench, conversationId, name, "canvas.image@1", { alt: name }), title: index === 0 ? "Đà Lạt" : "Hội An", x: index * 344, y: -300 }));
  await seed(bench, [...photos, ...Array.from({ length: 28 }, (_, index) => ({ id: `n${String(index)}`, title: `Ghi chú ${String(index + 1)}`, note: `Dòng ${String(index + 1)}`, x: (index % 7) * 300, y: Math.floor(index / 7) * 200 }))]);
  await openApp(bench);
  await page.keyboard.press("Control+Backslash");
  for (const id of ["sitem_dalat", "sitem_n9", "sitem_n10"]) {
    await item(page, id).focus();
    await page.keyboard.press("Enter");
    await expect(item(page, id)).toHaveAttribute("data-presented", "true");
    await page.keyboard.press("Escape");
  }
  await send(page, "quay lại ảnh hồi nãy");
  await expect(item(page, "sitem_dalat")).toHaveAttribute("data-presented", "true");
  await page.locator("[data-canvas-leave]").click();

  // Search says the same thing from the keyboard, and shows what was open lately before a word is typed.
  await page.keyboard.press("/");
  await expect(page.locator("[data-canvas-found]").first()).toHaveAttribute("data-canvas-found", "sitem_dalat");
  await page.locator("[data-canvas-search]").fill("dong 17");
  await page.keyboard.press("Enter");
  await expect(item(page, "sitem_n16")).toHaveAttribute("data-presented", "true");
  await page.locator("[data-canvas-leave]").click();

  await item(page, "sitem_n16").focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  const world = page.locator(".cc-canvas-world");
  const chosen = page.locator("[data-canvas-chrome='outline']");
  await expect(chosen).toHaveCount(2);
  await page.waitForTimeout(700);
  const view = await world.getAttribute("style");
  await page.reload();
  await expect(canvas(page)).toBeVisible({ timeout: 20_000 });
  await expect(chosen).toHaveCount(2);
  expect(await world.getAttribute("style")).toBe(view);

  // The same things one under another, for whom a map says nothing: arrows walk it in reading order.
  await page.locator("[data-canvas-tool='list']").click();
  await expect(page.locator("[data-canvas-row]")).toHaveCount(30);
  await page.locator("[data-canvas-row]").first().focus();
  await page.keyboard.press("ArrowDown");
  expect(await focused(page)).toBe("sitem_hoian");
  await page.keyboard.press("End");
  expect(await focused(page)).toBe("sitem_n27");
  await shoot(page, "list");
});

test("everything is done from the keyboard, without movement and without a microphone", async ({ bench }) => {
  const { page } = bench;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openApp(bench);
  await page.keyboard.press("Control+Backslash");
  await expect(canvas(page)).toBeVisible();
  await expect(page.getByRole("region", { name: "Canvas" })).toBeVisible();
  expect(await focused(page)).toBe("Canvas");
  // Inside the region a screen reader is told about, wherever the sentence is asked for below.
  const said = page.locator("[data-canvas] [role='status'] [data-canvas-said]");

  // Make two notes, each with words, a name and a place of its own.
  for (const [words, name] of [["Sơn tường", "Việc tuần này"], ["Mua bàn ghế", "Mua sắm"]] as const) {
    // Until the canvas has been read there is nothing to add to, and a button that is off takes no focus.
    await expect(page.locator("[data-canvas-tool='add']")).toBeEnabled();
    await page.locator("[data-canvas-tool='add']").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Ghi chú mới" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-canvas-note]:focus")).toBeVisible();
    await page.keyboard.type(words);
    await page.keyboard.press("Escape");
    await page.keyboard.press("F2");
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-canvas-item]:focus")).toContainText(name);
  }
  const names = page.locator("[data-canvas-item] .cc-canvas-title");
  await expect(names).toHaveText(["Việc tuần này", "Mua sắm"]);
  const focusedBox = async () => (await page.locator("[data-canvas-item]:focus").boundingBox())!;

  const before = await focusedBox();
  await page.keyboard.press("Shift+ArrowRight");
  expect((await focusedBox()).x).toBeGreaterThan(before.x);
  await page.keyboard.press("Control+Shift+ArrowDown");
  expect((await focusedBox()).height).toBeGreaterThan(before.height);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect(await focusedBox()).toEqual(before);

  await page.keyboard.press("Control+a");
  await page.keyboard.press("g");
  await page.keyboard.type("Mở quán");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("group", { name: "Nhóm Mở quán. 2 mục." })).toBeVisible();
  // Its name is over the things in it and never under one, from close by and from far away.
  const uncovered = (): Promise<boolean> =>
    page.locator("[data-canvas-group] .cc-canvas-title").evaluate((name) => {
      const { left, width, bottom } = name.getBoundingClientRect();
      return document.elementFromPoint(left + width / 2, bottom - 2) === name;
    });
  await expect.poll(uncovered).toBe(true);
  await shoot(page, "group");
  for (let step = 0; step < 3; step += 1) await page.keyboard.press("-");
  await page.waitForTimeout(300);
  expect(await uncovered(), "from far away").toBe(true);

  // Removed by mistake and brought back, words and all; the keyboard is never left nowhere.
  await page.locator("[data-canvas-item]").first().focus();
  await page.keyboard.press("Escape");
  await page.locator("[data-canvas-item]").first().focus();
  await page.keyboard.press("Delete");
  await expect(page.locator("[data-canvas-item]")).toHaveCount(1);
  expect(await focused(page)).toMatch(/^sitem_/);
  await expect(said).toContainText("Đã gỡ");
  await page.keyboard.press("Control+z");
  await expect(page.locator("[data-canvas-item]")).toHaveCount(2);
  await expect(page.locator("[data-canvas-note]").filter({ hasText: "Sơn tường" })).toHaveCount(1);

  const moving = await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === "running" && (animation.effect as KeyframeEffect).target?.closest("[data-canvas]") !== null && Number(animation.effect?.getComputedTiming().duration) > 1).length);
  expect(moving, "nothing on the canvas moves by itself").toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __listened: number }).__listened)).toBe(0);
  await page.keyboard.press("Escape");
  await expect(canvas(page)).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
  // One more Escape goes to what was under the canvas. The classic layout has nothing left to close; the stage closes
  // its chat drawer and hands the keyboard to the button that opens it, so it is never left nowhere.
  await page.keyboard.press("Escape");
  await expect(STAGE_RUN ? page.locator("[data-stage-chat-toggle]") : composer(page)).toBeFocused();
});

test("two edits that met are both kept in words, and the keyboard comes back when the question closes", async ({ bench }) => {
  const { page } = bench;
  await seed(bench, [{ id: "list", title: "Đi chợ", note: "sữa", x: 0, y: 0 }]);
  await openApp(bench);
  await page.keyboard.press("Control+Backslash");
  const note = page.locator("[data-canvas-note='sitem_list']");
  await note.click();
  await note.press("End");
  await page.keyboard.type(", trứng");
  await command(bench, [{ type: "note.edit", itemId: "sitem_list", note: "sữa, bánh mì" }]);
  await page.keyboard.press("Escape");
  const review = page.locator("[data-canvas-review]");
  await expect(review).toBeVisible();
  await expect(page.getByRole("dialog"), "it waits to be asked").toHaveCount(0);
  await review.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("sữa, bánh mì");
  await expect(dialog).toContainText("sữa, trứng");
  const over = await composer(page).evaluate((field) => {
    const { left, top, width, height } = field.getBoundingClientRect();
    return document.elementFromPoint(left + width / 2, top + height / 2) === field;
  });
  expect(over, "the composer is under the question").toBe(false);
  await shoot(page, "review");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(review).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.locator("[data-conflict-choice='draft']").click();
  await expect(dialog.locator("[data-canvas-conflict]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(note).toHaveValue("sữa, trứng");
});

test("things keep their names through zoom, and a picture of them has nothing drawn over it", async ({ bench }, info) => {
  const { page } = bench;
  await seed(bench, ["Một", "Hai", "Ba", "Bốn"].map((title, index) => ({ id: `t${String(index)}`, title, note: `Lời ${title}`, x: (index % 2) * 320, y: Math.floor(index / 2) * 220 })));
  await openApp(bench);
  await page.keyboard.press("Control+Backslash");
  await expect(page.locator("[data-canvas-item]")).toHaveCount(4);
  const area = (await page.locator("[data-canvas-stage]").boundingBox())!;
  await page.waitForTimeout(500);
  const plain = await capture(page);

  const near = await bounds(page, "visibleBounds(root, { parts: false })");
  expect(near.map((entry) => [entry.ref, entry.label.includes("Lời") || entry.label !== ""])).toEqual([0, 1, 2, 3].map((index) => [`item:sitem_t${String(index)}`, true]));
  for (const entry of near) {
    const box = (await item(page, entry.id).boundingBox())!;
    expect(Math.abs(box.x - entry.rect.x) + Math.abs(box.y - entry.rect.y)).toBeLessThan(2);
  }

  // A lasso from an empty corner over the left column.
  await page.locator("[data-canvas-tool='lasso']").click();
  const [first, third] = [(await item(page, "sitem_t0").boundingBox())!, (await item(page, "sitem_t2").boundingBox())!];
  await page.mouse.move(first.x - 20, first.y - 20);
  await page.mouse.down();
  await page.mouse.move(third.x + 60, third.y + 60, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator("[data-canvas-chrome='outline']")).toHaveCount(2);
  await shoot(page, "lasso");
  await page.locator("[data-canvas-tool='lasso']").click();
  await item(page, "sitem_t0").focus();
  await page.waitForTimeout(300);
  const chosen = await capture(page);
  if (!chosen.equals(plain)) for (const [name, body] of [["plain", plain], ["chosen", chosen]] as const) writeFileSync(info.outputPath(`${name}.png`), body);
  expect(chosen.equals(plain), "the same picture with two chosen and one focused").toBe(true);
  expect(area.width).toBeGreaterThan(0);

  await page.locator("[data-canvas-tool='zoom-out']").click();
  await page.locator("[data-canvas-tool='zoom-out']").click();
  await page.waitForTimeout(500);
  const far = await bounds(page, "visibleBounds(root, { parts: false })");
  expect(far.map((entry) => entry.ref)).toEqual(near.map((entry) => entry.ref));
  expect(far[0]!.rect.width).toBeLessThan(near[0]!.rect.width);
});

/** The canvas the way an export takes it (`withoutChrome`), down to where the composer's own glow falls on its lower edge. */
async function capture(page: Page): Promise<Buffer> {
  await canvas(page).evaluate((root) => {
    root.setAttribute("data-canvas-capturing", "true");
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const stage = (await page.locator("[data-canvas-stage]").boundingBox())!;
  const picture = await page.screenshot({ clip: { ...stage, height: stage.height - 24 }, animations: "disabled", caret: "hide" });
  await canvas(page).evaluate((root) => root.removeAttribute("data-canvas-capturing"));
  return picture;
}

test.describe("on a tablet held upright", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test("a finger opens, moves and chooses, and beside is not offered where it does not fit", async ({ bench }) => {
    const { page } = bench;
    await seed(bench, ["Một", "Hai", "Ba"].map((title, index) => ({ id: `t${String(index)}`, title, note: `Lời ${title}`, x: 0, y: index * 220 })));
    await openApp(bench);
    await page.locator("[data-canvas-mark]").tap();
    await expect(page.locator("[data-canvas-item]")).toHaveCount(3);
    await expect(page.locator("[data-canvas-tool='beside']")).toHaveCount(0);
    await page.waitForTimeout(500);
    await shoot(page, "tablet");
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });

    const head = async (): Promise<{ x: number; y: number }> => {
      const box = (await item(page, "sitem_t0").locator("[data-canvas-grip]").boundingBox())!;
      return { x: box.x + 60, y: box.y + box.height / 2 };
    };
    const start = await head();
    await touch("touchStart", [start]);
    for (let step = 1; step <= 6; step += 1) await touch("touchMove", [{ x: start.x + step * 6, y: start.y - step * 5 }]);
    await touch("touchEnd", []);
    await expect.poll(async () => Math.round((await head()).x - start.x)).toBeGreaterThan(20);

    const width = async () => (await item(page, "sitem_t1").boundingBox())!.width;
    const before = await width();
    await touch("touchStart", [{ x: 150, y: 400 }, { x: 240, y: 400 }]);
    for (let step = 1; step <= 6; step += 1) await touch("touchMove", [{ x: 150 - step * 8, y: 400 }, { x: 240 + step * 8, y: 400 }]);
    await touch("touchEnd", []);
    expect(await width()).toBeGreaterThan(before * 1.2);

    await page.locator("[data-canvas-tool='list']").tap();
    await page.locator("[data-canvas-row='sitem_t1'] input[type='checkbox']").tap();
    await expect(page.locator("[data-canvas-tool='group']")).toBeVisible();
    await shoot(page, "tablet-list");
    for (const tool of await page.locator("[data-canvas-tool]:visible").all()) expect((await tool.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

test("turned off in Settings there is only the chat, which does everything; turned on again the canvas is as it was", async ({ bench }) => {
  const { page } = bench;
  await page.setViewportSize({ width: 1440, height: 900 });
  await installFrames(bench);
  await seed(bench, [{ id: "kept", title: "Giữ lại", note: "vẫn còn", x: 0, y: 0 }]);
  await openApp(bench);
  await expect(page.locator("[data-canvas-mark]")).toBeVisible();
  await page.keyboard.press("Control+Backslash");
  await expect(item(page, "sitem_kept")).toBeVisible();
  const setting = page.locator("[data-canvas-settings]").getByRole("switch");
  const turn = async (on: boolean): Promise<void> => {
    await page.locator('[data-settings="true"]').click();
    await setting.scrollIntoViewIfNeeded();
    await expect(setting).toBeChecked({ checked: !on });
    await page.locator("[data-canvas-settings] .cc-toggle-track").click();
    await expect(setting).toBeChecked({ checked: on });
    if (!on) await shoot(page, "settings");
    await page.keyboard.press("Escape");
  };
  await turn(false);
  await expect(canvas(page)).toHaveCount(0);
  await expect(page.locator("[data-canvas-mark]")).toHaveCount(0);

  await page.keyboard.press("Control+Backslash");
  await expect(canvas(page)).toHaveCount(0);
  await send(page, "widget cách ly");
  await page.locator("[data-open-live]").last().click();
  await expect(page.locator("[data-pin-live] [data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  await page.frameLocator("[data-pin-live] iframe").locator("[data-widget-increment]").click();
  await expect(page.frameLocator("[data-pin-live] iframe").locator("[data-widget-count]")).toHaveText("1");
  await expect(page.locator("[data-put-on-canvas]")).toHaveCount(0);
  await composer(page).fill("/can");
  await expect(page.locator('[data-reference-option="canvas"]')).toHaveCount(0);
  await composer(page).fill("");
  await send(page, "mở canvas");
  await expect(page.locator(".cc-timeline, [data-intent-notice]").filter({ hasText: "Canvas đang tắt" }).first()).toBeVisible();
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await expect(canvas(page)).toHaveCount(0);

  await turn(true);
  await page.locator("[data-canvas-mark]").click();
  await expect(item(page, "sitem_kept")).toContainText("vẫn còn");
});
