import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type APIRequestContext, type Locator, type Page, type TestInfo, expect } from "@playwright/test";
import { placedCard, test } from "./layout-journeys.ts";

/**
 * Tools composed over tables a person can change: a timeline, a survey, a set of candidates.
 *
 * Each surface is proposed through the composed view a model's `show_view` uses, with rows and calculations in the
 * proposal and nothing in the client that knows what a scene or a site is. What only a browser can say is whether one
 * edit works the same by keyboard, pointer, typing and conversation, whether every part follows it at once, and whether
 * the node kept it.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") throw new Error("CC_E2E_NODE_PORT is not set; run this suite through playwright.config.ts");
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const ACTION_ROUTE = /\/widgets\/[^/]+\/actions$/u;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("no local token");
  return parsed.localToken;
}

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function say(page: Page, text: string): Promise<void> {
  const composer = page.locator("[data-composer='true']");
  await composer.waitFor();
  await composer.fill(text);
  await composer.press("Enter");
}

const liveSurface = (page: Page): Locator => page.locator("[data-pin-live]").last().locator("[data-ownership='owner'] [data-surface-composition]");

/** Propose a surface and open its current view, the one that can be changed. */
async function composed(page: Page, proposal: Record<string, unknown>): Promise<{ inline: Locator; live: Locator }> {
  const before = await page.locator("[data-layout-root]").count();
  await say(page, `bố cục JSON ${JSON.stringify(proposal)}`);
  await expect(page.locator("[data-layout-root]"), "the proposal compiled").toHaveCount(before + 1, { timeout: 30_000 });
  const inline = await placedCard(page, "[data-layout-root]", before);
  await page.locator("[data-open-live]").last().click();
  const live = liveSurface(page);
  await expect(live).toBeVisible({ timeout: 30_000 });
  return { inline, live };
}

/** What the fixture model answered in the conversation, which an open view may cover. */
async function answers(page: Page): Promise<string[]> {
  const conversation = await page.evaluate(() => window.sessionStorage.getItem("cc_conversation"));
  const read = await page.request.get(`${GATEWAY}/conversations/${conversation ?? ""}/timeline`, { headers: { authorization: `Bearer ${token()}` } });
  const { messages } = (await read.json()) as { messages: { blocks: { type: string; content?: string }[] }[] };
  return messages.flatMap((message) => message.blocks.flatMap((block) => (block.content?.startsWith("Fixture: tui gọi edit_view") === true ? [block.content] : [])));
}

/** Say an edit in the conversation; the fixture model makes the call and the real tool runs it. */
async function sayEdit(page: Page, call: Record<string, unknown>): Promise<string> {
  const before = (await answers(page)).length;
  await say(page, `sửa bản xem JSON ${JSON.stringify(call)}`);
  await expect.poll(async () => (await answers(page)).length, { timeout: 30_000 }).toBe(before + 1);
  return (await answers(page))[before] ?? "";
}

const edits = (page: Page) => page.waitForResponse((answer) => answer.request().method() === "POST" && ACTION_ROUTE.test(answer.url()));
const horizontalOverflow = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const total = (surface: Locator, name: string): Locator => surface.locator(`[data-details-item="${name}"]`);

/** Close the owning view, so a reload claims it at once instead of waiting for the lease to run out. */
async function closeLive(page: Page): Promise<void> {
  const released = page.waitForResponse((answer) => answer.request().method() === "DELETE" && answer.url().endsWith("/live-owner"));
  await page.locator("[data-close-live]").last().click();
  expect((await released).status()).toBe(200);
}

const scenes = (extra: Record<string, unknown> = {}) => ({
  key: "scenes", label: "Cảnh", origin: "file", source: "phan-canh.csv", rowId: "id",
  columns: [
    { key: "name", label: "Tên cảnh", type: "text" },
    { key: "duration", label: "Độ dài", type: "number", unit: "s", min: 0.5, step: 0.5, required: true },
    { key: "rate", label: "Giá mỗi giây", type: "number", unit: "USD" },
    { key: "cost", label: "Chi phí", type: "number", unit: "USD", calculate: { op: "multiply", args: [{ field: "duration" }, { field: "rate" }] } },
  ],
  roles: { label: "name", interval: { start: "start", duration: "duration", arrange: "packed" } },
  totals: [{ label: "Tổng chi phí", total: "sum", of: "cost" }, { label: "Tổng độ dài", total: "sum", of: "duration" }],
  ...extra,
});

const FILM = {
  title: "Kế hoạch quay",
  data: {
    scenes: { rows: [
      { id: "s1", name: "Mở đầu", start: 0, duration: 8, rate: 40 },
      { id: "s2", name: "Chợ sớm", start: 8, duration: 12, rate: 55 },
      { id: "s3", name: "Kết", start: 20, duration: 6, rate: 30 },
    ] },
    voice: { rows: [
      { id: "v1", line: "Lời dẫn mở đầu", scene: "s1", start: 0, duration: 7 },
      { id: "v2", line: "Tiếng chợ", scene: "s2", start: 8, duration: 11 },
    ] },
  },
  state: { scene: { type: "string", initial: "" } },
  tables: [
    scenes(),
    {
      key: "voice", label: "Âm thanh", origin: "user", rowId: "id",
      roles: { label: "line", interval: { start: "start", duration: "duration", arrange: "free" } },
      follows: [{ table: "scenes", by: "scene", fields: ["start", "duration"], label: "Không còn khớp cảnh" }],
    },
  ],
  gaps: [{
    id: "render", need: "Dựng thành phim hoàn chỉnh",
    extension: { name: "Trình dựng phim", does: "Ghép các cảnh thành một tệp video", reach: ["các đoạn phim bạn chọn"] },
    manual: { step: "Xuất kế hoạch rồi dựng trong phần mềm của bạn" },
  }],
  layout: { kind: "stack", children: [
    { kind: "widget", widget: "canvas.track@1", rows: ["scenes", "voice"], props: { title: "Dải phim" }, on: [{ event: "track.select", steps: [{ op: "select-field", key: "scene", field: "selectedId" }] }] },
    { kind: "widget", widget: "canvas.table@1", rows: { table: "scenes", fields: ["name", "duration", "rate", "cost"] }, props: { title: "Bảng cảnh" } },
    { kind: "widget", widget: "canvas.details@1", rows: "scenes", props: { title: "Tổng" } },
  ] },
};

const item = (live: Locator, id: string): Locator => live.locator(`[data-track-item="${id}"]`);

test("a film's timeline is worked from the keyboard alone: time, cost and the audio that no longer fits follow, and undo survives a reload", async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const { inline, live } = await composed(page, FILM);
  await expect(total(live, "Tổng chi phí")).toContainText("1.160", { timeout: 15_000 });
  await page.screenshot({ path: testInfo.outputPath("timeline-open.png"), fullPage: true });

  // Reached with Tab, never touched with a pointer again.
  await live.locator("[data-composition-undo]").focus();
  for (let presses = 0; presses < 8 && !(await item(live, "s1").evaluate((element) => element === document.activeElement)); presses += 1) await page.keyboard.press("Tab");
  await expect(item(live, "s1")).toBeFocused();
  expect(await item(live, "s1").evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe("none");

  // Longer: the length, everything after it, the cost and the audio that was recorded for it.
  const kept = edits(page);
  await page.keyboard.down("Shift");
  for (let step = 0; step < 4; step += 1) await page.keyboard.press("ArrowRight");
  await page.keyboard.up("Shift");
  expect((await kept).status()).toBe(200);
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "10");
  await expect(item(live, "s2")).toHaveAttribute("data-start", "10");
  await expect(item(live, "s3")).toHaveAttribute("data-start", "22");
  await expect(total(live, "Tổng chi phí")).toContainText("1.240");
  await expect(item(live, "v1")).toHaveAttribute("data-stale", "true");
  await expect(item(live, "v2")).toHaveAttribute("data-stale", "true");
  await expect(live.locator("[data-composition-said]")).toContainText("2 dòng không còn khớp");
  // The audio was not moved for the person; it only says that it no longer fits.
  await expect(item(live, "v2")).toHaveAttribute("data-start", "8");
  await expect(item(live, "s1")).toBeFocused();

  // Moved: end to end, a scene changes places with its neighbour, and the focus stays on it.
  await page.keyboard.press("ArrowRight");
  await expect(item(live, "s2")).toHaveAttribute("data-start", "0");
  await expect(item(live, "s1")).toHaveAttribute("data-start", "12");
  await expect(item(live, "s1")).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("timeline-edited.png"), fullPage: true });

  // Undo is a button like any other, and presses that ran together are one step.
  await live.locator("[data-composition-undo]").focus();
  await page.keyboard.press("Enter");
  await expect(item(live, "s1")).toHaveAttribute("data-start", "0");
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "10");

  // The transcript still shows the plan as it was when it was drawn, and says where to change it.
  await expect(item(inline, "s1")).toHaveAttribute("data-duration", "8");
  await expect(inline.locator("..").locator("[data-composition-history]")).toBeVisible();

  await page.waitForLoadState("networkidle");
  await closeLive(page);
  await page.reload();
  await page.locator("[data-open-live]").last().click();
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "10", { timeout: 20_000 });
  await live.locator("[data-composition-undo]").focus();
  await page.keyboard.press("Enter");
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "8");
  await expect(total(live, "Tổng chi phí")).toContainText("1.160");
  await expect(live.locator("[data-stale='true']")).toHaveCount(0);
  await live.locator("[data-composition-redo]").focus();
  await page.keyboard.press("Enter");
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "10");
});

test("dragging shows what would follow, letting go keeps it as one step, and Escape does not", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const { live } = await composed(page, FILM);
  let writes = 0;
  page.on("request", (sent) => { if (sent.method() === "POST" && ACTION_ROUTE.test(sent.url()) && JSON.stringify(sent.postDataJSON()).includes('"move"')) writes += 1; });
  const drag = async (target: Locator, by: number, end: boolean) => {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (box === null) throw new Error("nothing to drag");
    const x = end ? box.x + box.width - 3 : box.x + box.width / 2;
    await page.mouse.move(x, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(x + by, box.y + box.height / 2, { steps: 12 });
  };
  await drag(item(live, "s3"), 90, true);
  await expect(item(live, "s3")).toHaveAttribute("data-dragging", "true");
  const drafted = Number(await item(live, "s3").getAttribute("data-duration"));
  expect(drafted).toBeGreaterThan(6);
  await expect(total(live, "Tổng chi phí")).toContainText(new Intl.NumberFormat("vi").format(980 + drafted * 30));
  await page.screenshot({ path: testInfo.outputPath("timeline-drag.png"), fullPage: true });
  expect(writes).toBe(0);
  await page.keyboard.press("Escape");
  await expect(item(live, "s3")).toHaveAttribute("data-duration", "6");
  await page.mouse.up();
  await expect(item(live, "s3")).toHaveAttribute("data-duration", "6");
  expect(writes).toBe(0);
  // The view is still open: Escape gave up the drag and nothing else.
  await expect(live).toBeVisible();

  const kept = edits(page);
  await drag(item(live, "s3"), 90, true);
  await page.mouse.up();
  expect((await kept).status()).toBe(200);
  await expect(item(live, "s3")).toHaveAttribute("data-duration", String(drafted));
  expect(writes).toBe(1);

  // Audio lies free: dragging it moves it in time and leaves the scenes where they are.
  const moved = edits(page);
  await drag(item(live, "v1"), 120, false);
  await page.mouse.up();
  expect((await moved).status()).toBe(200);
  expect(Number(await item(live, "v1").getAttribute("data-start"))).toBeGreaterThan(0);
  await expect(item(live, "s1")).toHaveAttribute("data-start", "0");
  await live.locator("[data-composition-undo]").click();
  await expect(item(live, "v1")).toHaveAttribute("data-start", "0");
});

test("a change made on rows somebody else had just changed is said with its words, and one press makes it on the newest ones", async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const { live } = await composed(page, FILM);
  const cell = (id: string) => live.locator(`[data-cell="${id}"]`);
  // Another client's edit reaches the node a moment before this page's own does, on the same revision.
  let slipped = false;
  await page.route(ACTION_ROUTE, async (route) => {
    const sent = route.request();
    if (!slipped && sent.method() === "POST") {
      slipped = true;
      const body = sent.postDataJSON() as Record<string, unknown>;
      const first = await request.post(sent.url(), {
        headers: { authorization: `Bearer ${token()}` },
        data: { ...body, invocationId: "inv_another_client", input: { edit: { kind: "set", table: "scenes", row: "s1", cells: { name: "Bình minh", rate: 50 } } } },
      });
      expect(first.status()).toBe(200);
    }
    await route.continue();
  });
  await cell("s1.name").locator(".cc-cell-value").press("Enter");
  await cell("s1.name").locator("input").fill("Sương sớm trên bến");
  const late = edits(page);
  await cell("s1.name").locator("input").press("Enter");
  expect((await late).status()).toBe(409);

  const unkept = live.locator("[data-composition-unkept]");
  await expect(unkept).toBeVisible({ timeout: 15_000 });
  await expect(unkept).toContainText("vừa được đổi ở nơi khác");
  await expect(unkept.locator("[data-unkept-value]")).toHaveText("Tên cảnh: đang là “Bình minh”, bạn sửa thành “Sương sớm trên bến”");
  // The other client's change stands, everything that follows from it too, and nothing says the later one was done.
  await expect(cell("s1.name")).toContainText("Bình minh");
  await expect(total(live, "Tổng chi phí")).toContainText("1.240");
  await expect(live.locator("[data-composition-said]")).toHaveText("");
  await page.screenshot({ path: testInfo.outputPath("unkept.png"), fullPage: true });

  const again = edits(page);
  await unkept.locator("[data-unkept-again]").press("Enter");
  expect((await again).status()).toBe(200);
  await expect(unkept).toHaveCount(0);
  await expect(cell("s1.name")).toContainText("Sương sớm trên bến");
  await expect(total(live, "Tổng chi phí")).toContainText("1.240");
  await expect(live.locator("[data-composition-undo]")).toBeFocused();
  // One step back is the other client's name, not the one before both.
  await page.keyboard.press("Enter");
  await expect(cell("s1.name")).toContainText("Bình minh");
});

test("a view taller than the window scrolls by wheel to its end, with the conversation and the composer still on screen", async ({ page }) => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await openApp(page);
    const { live } = await composed(page, FILM);
    const composer = page.locator("[data-composer='true']");
    await expect(composer).toBeInViewport({ ratio: 1 });
    expect((await page.locator(".cc-scroll").boundingBox())?.height ?? 0, "room for what Clark answers").toBeGreaterThan(100);
    const end = live.locator("[data-composition-rules] > summary");
    await expect(end).not.toBeInViewport();
    const box = await page.locator("[data-pin-live]").last().boundingBox();
    if (box === null) throw new Error("no open view");
    await page.mouse.move(box.x + box.width / 2, box.y + 12);
    await page.mouse.wheel(0, 5_000);
    await expect(end).toBeInViewport();
    await expect(composer).toBeInViewport({ ratio: 1 });
    await end.click();
    await closeLive(page);
  }
});

test("an undo waiting behind a change that never reached the node takes back nothing else", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const { live } = await composed(page, FILM);
  const kept = edits(page);
  await item(live, "s1").focus();
  await page.keyboard.press("Shift+ArrowRight");
  expect((await kept).status()).toBe(200);
  await page.waitForLoadState("networkidle");

  let drop!: () => void;
  const held = new Promise<void>((resolve) => { drop = resolve; });
  let sent = 0;
  await page.route(ACTION_ROUTE, async (route) => {
    // The key also selects the item, which is not a change of the tables.
    const { input } = route.request().postDataJSON() as { input: Record<string, unknown> };
    if ("event" in input) return route.fallback();
    sent += 1;
    if (sent > 1) return route.fallback();
    await held;
    return route.abort("connectionfailed");
  });
  await item(live, "s2").focus();
  await page.keyboard.press("Shift+ArrowRight");
  await expect(item(live, "s2")).toHaveAttribute("data-duration", "12.5");
  await expect.poll(() => sent).toBe(1);
  await live.locator("[data-composition-undo]").press("Enter");
  await expect(item(live, "s2")).toHaveAttribute("data-duration", "12");
  drop();
  await expect(page.locator("[data-live-notice]")).toBeVisible({ timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  await expect(item(live, "s1"), "the step before it is the person's own and stays").toHaveAttribute("data-duration", "8.5");
  await expect(item(live, "s2")).toHaveAttribute("data-duration", "12");
  expect(sent).toBe(1);

  // Pressed again on what is there now, it takes back that step.
  await live.locator("[data-composition-undo]").press("Enter");
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "8");
  await page.waitForLoadState("networkidle");
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "8");
});

test("a value changed and then changed back while the node cannot be reached stays the person's last one", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const { live } = await composed(page, FILM);
  const cell = live.locator('[data-cell="s1.duration"]');
  await expect(cell.locator(".cc-cell-value")).toContainText("8");

  let drop!: () => void;
  const held = new Promise<void>((resolve) => { drop = resolve; });
  let sent = 0;
  const node = /\/widgets\/[^/]+\/(?:actions|live)$/u;
  await page.route(node, async (route) => {
    if (route.request().method() === "GET") return route.abort("connectionfailed");
    sent += 1;
    if (sent === 1) await held;
    return route.abort("connectionfailed");
  });
  const write = async (value: string): Promise<void> => {
    await cell.locator(".cc-cell-value").press("Enter");
    await cell.locator("input").fill(value);
    await cell.locator("input").press("Enter");
    await expect(cell.locator(".cc-cell-value")).toContainText(value);
  };
  await write("7");
  await expect.poll(() => sent).toBe(1);
  await write("8");
  drop();
  await expect.poll(() => sent).toBe(2);

  const unkept = page.locator("[data-pin-live]").last().locator("[data-composition-unkept]");
  await expect(unkept.locator("[data-unkept-value]")).toHaveText(/^Độ dài: “8\D*”$/u);

  // Reachable again, after a reload: the node holds what the person last wrote, so nothing older is offered.
  await page.unroute(node);
  await page.reload();
  await page.locator("[data-open-live]").last().click();
  await expect(liveSurface(page)).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState("networkidle");
  await expect(liveSurface(page).locator('[data-cell="s1.duration"] .cc-cell-value')).toContainText("8");
  await expect(liveSurface(page).locator("[data-composition-unkept]")).toHaveCount(0);
});

test("in its own window, an undo waiting behind a refused change does not take back what somebody else changed meanwhile", async ({ page, request, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  await composed(page, FILM);
  const instanceRef = await page.locator("[data-live-instance]").last().getAttribute("data-live-instance");
  const conversation = await page.evaluate(() => window.sessionStorage.getItem("cc_conversation"));
  await page.waitForLoadState("networkidle");
  await closeLive(page);
  const headers = { authorization: `Bearer ${token()}` };
  const widget = `${GATEWAY}/conversations/${conversation ?? ""}/widgets/${instanceRef ?? ""}`;
  const ownerToken = "own-window-0001-0001-000000000001";
  expect((await request.post(`${widget}/live-owner`, { headers, data: { ownerToken, surface: "detached", leaseMs: 90_000 } })).status()).toBe(200);
  interface Live { revision: number; bindings: { actionBindingId: string; bindingDigest: string; label: string }[]; data: { document: { tables: Record<string, { id: string; cells: Record<string, unknown> }[]> } } }
  const read = async (): Promise<Live> => {
    const { conversationId: _conversation, ...live } = (await (await request.get(`${widget}/live`, { headers })).json()) as Live & { conversationId: string };
    return live;
  };
  const initial = await read();
  const digests = new Map(initial.bindings.map((binding) => [binding.actionBindingId, binding.bindingDigest]));
  let names = 0;
  const press = (sent: { actionBindingId: string; expectedRevision: number; input: unknown }) => request.post(`${widget}/actions`, {
    headers: { ...headers, "x-clarkcant-surface": "composer" },
    data: { actionBindingId: sent.actionBindingId, expectedRevision: sent.expectedRevision, input: sent.input, instanceId: instanceRef, expectedBindingDigest: digests.get(sent.actionBindingId), invocationId: `own-window-${String((names += 1))}-${String(Date.now())}` },
  });
  const statuses: number[] = [];
  let answer!: () => void;
  const held = new Promise<void>((resolve) => { answer = resolve; });
  const detached = await context.newPage();
  await detached.exposeFunction("__read", async () => ({ ok: true, live: await read() }));
  await detached.exposeFunction("__press", async (intent: { actionBindingId: string; expectedRevision: number; input: unknown }) => {
    const change = typeof intent.input === "object" && intent.input !== null && !("event" in intent.input);
    if (change && statuses.length === 0) {
      // Somebody else changes another row first, so this one is refused.
      expect((await press({ ...intent, input: { edit: { kind: "set", table: "scenes", row: "s3", cells: { name: "Bến tàu" } } } })).status()).toBe(200);
    }
    const reply = await press(intent);
    if (change) statuses.push(reply.status());
    if (change && statuses.length === 1) await held;
    const body = (await reply.json()) as { revision?: number; error?: { code?: string }; code?: string };
    return reply.ok() ? { ok: true, result: { revision: body.revision } } : { ok: false, code: body.error?.code ?? body.code, refused: "refused" };
  });
  await detached.addInitScript((bootstrap) => {
    const host = window as unknown as { __read: () => Promise<unknown>; __press: (intent: unknown) => Promise<unknown> };
    (window as unknown as { clarkcantDetached: unknown }).clarkcantDetached = { bootstrap: async () => ({ ok: true, bootstrap }), compositionRead: () => host.__read(), intent: (intent: unknown) => host.__press(intent) };
  }, { instanceRef, live: initial, widgetKind: "widget", title: FILM.title });
  await detached.goto("/?detached=1");
  await item(detached.locator("main"), "s1").focus();
  await detached.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => statuses).toEqual([409]);
  await detached.locator("[data-composition-undo]").press("Enter");
  answer();
  await expect(detached.locator("[data-detached-notice]")).toBeVisible({ timeout: 15_000 });
  await expect(item(detached.locator("main"), "s3")).toContainText("Bến tàu");
  expect((await read()).data.document.tables.scenes?.map((row) => [row.cells.name, row.cells.duration])).toEqual([["Mở đầu", 8], ["Chợ sớm", 12], ["Bến tàu", 6]]);
  expect(statuses).toEqual([409]);
  await detached.close();
  await request.delete(`${widget}/live-owner`, { headers, data: { ownerToken } });
});

test("two screens show the same tables: one edits, the other follows, and it goes on from there when the first closes", async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const first = await context.newPage();
  await openApp(first);
  const { live } = await composed(first, FILM);
  const conversation = await first.evaluate(() => window.sessionStorage.getItem("cc_conversation"));
  const second = await context.newPage();
  await openApp(second);
  await second.evaluate((id) => window.sessionStorage.setItem("cc_conversation", id as string), conversation);
  await second.reload();
  const other = second.locator("[data-pin-live]").last();
  if (await other.count() === 0) await second.locator("[data-open-live]").last().click();
  const reading = other.locator("[data-ownership='elsewhere'] [data-surface-composition]");
  await expect(reading).toBeVisible({ timeout: 30_000 });
  await expect(reading.locator("[data-composition-bar]")).toHaveAttribute("data-editable", "false");
  await expect(reading.locator("[data-composition-undo]")).toHaveCount(0);

  const kept = edits(first);
  await item(live, "s1").focus();
  await first.keyboard.press("Shift+ArrowRight");
  expect((await kept).status()).toBe(200);
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "8.5");
  await expect(item(reading, "s1"), "the screen that only reads shows the newer rows").toHaveAttribute("data-duration", "8.5", { timeout: 20_000 });
  await second.screenshot({ path: testInfo.outputPath("second-screen.png"), fullPage: true });

  await first.waitForLoadState("networkidle");
  await closeLive(first);
  // Closing the view unpins it for the conversation, so the other screen's view goes with it, and opens again as its own.
  await expect(second.locator("[data-pin-live]")).toHaveCount(0, { timeout: 20_000 });
  // Then the first screen itself goes. Pins are shared, so one still here would get the view the second opens and could
  // claim it first: whichever claims first owns it, not whoever asked.
  await first.close();
  await second.locator("[data-open-live]").last().click();
  const taken = other.locator("[data-ownership='owner'] [data-surface-composition]");
  await expect(taken).toBeVisible({ timeout: 45_000 });
  await expect(item(taken, "s1")).toHaveAttribute("data-duration", "8.5");
  const mine = edits(second);
  await item(taken, "s2").focus();
  await second.keyboard.press("Shift+ArrowRight");
  expect((await mine).status()).toBe(200);
  await expect(taken.locator("[data-composition-unkept]")).toHaveCount(0);
  await expect(item(taken, "s1")).toHaveAttribute("data-duration", "8.5");
  await expect(item(taken, "s2")).toHaveAttribute("data-duration", "12.5");
  await context.close();
});

test("a change said in words waits with every row before and after, and is applied, undone and used again", async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const { live } = await composed(page, FILM);
  const shorten = { name: "Rút ngắn mỗi cảnh 10%", table: "scenes", set: [{ field: "duration", to: { op: "multiply", args: [{ field: "duration" }, 0.9] } }] };
  const answer = await sayEdit(page, { action: "propose", edit: { kind: "transform", transform: shorten, save: true } });
  expect(answer).toContain("Nothing has moved yet");

  // The open view shows Clark's proposal without being opened again.
  const proposal = live.locator("[data-composition-proposal]");
  await expect(proposal).toBeVisible({ timeout: 15_000 });
  await expect(proposal.locator("[data-preview-row]").first()).toBeVisible();
  await expect(proposal.locator('[data-preview-row="s1"] [data-preview-cell="duration"]')).toContainText("8 s → 7,2 s");
  await expect(proposal.locator('[data-preview-row="s2"] [data-preview-cell="duration"]')).toContainText("12 s → 10,8 s");
  await expect(proposal.locator('[data-preview-row="s3"] [data-preview-cell="duration"]')).toContainText("6 s → 5,4 s");
  await expect(proposal.locator('[data-preview-row="v1"] [data-preview-stale]')).toContainText("Không còn khớp cảnh");
  await expect(proposal.locator('[data-preview-total="Tổng chi phí"]')).toContainText("1.160 USD → 1.044 USD");
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "8");
  await proposal.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("transform-preview.png"), fullPage: true });

  await proposal.locator("[data-proposal-apply]").press("Enter");
  await expect(proposal).toHaveCount(0);
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "7.2");
  await expect(total(live, "Tổng chi phí")).toContainText("1.044");
  await live.locator("[data-composition-undo]").click();
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "8");
  await expect(total(live, "Tổng chi phí")).toContainText("1.160");

  // Built by hand, by the same rules, for part of the rows.
  await live.locator("[data-composition-rules] > summary").click();
  await live.locator("[data-build='amount']").fill("50");
  await live.locator("[data-build='by']").selectOption("rate");
  await live.locator("[data-build='test']").selectOption("at-least");
  await live.locator("[data-build='against']").fill("40");
  await live.locator("[data-build-preview]").click();
  await expect(proposal.locator("[data-preview-row='s1']")).toContainText("8 s → 4 s");
  await expect(proposal.locator("[data-preview-row='s3'] [data-preview-cell='duration']")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("transform-built.png"), fullPage: true });
  await proposal.locator("[data-proposal-discard]").click();
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "8");

  // Something that is no operation here is refused in words Clark can use, and nothing moves.
  const refused = await sayEdit(page, { action: "edit", edit: { kind: "transform", transform: { name: "x", table: "scenes", set: [{ field: "length", to: { field: "duration" } }] } } });
  expect(refused).toContain("Nothing was changed");
  expect(refused).toContain("length");
  const code = await sayEdit(page, { action: "edit", edit: { kind: "transform", transform: { name: "x", table: "scenes", set: [{ field: "duration", to: { op: "eval", args: ["process.exit()"] } }] } } });
  expect(code).toContain("Nothing was changed");
  await expect(item(live, "s1")).toHaveAttribute("data-duration", "8");
});

test("what cannot be done here keeps the rest working and offers two ways on, neither of which installs anything", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const { live } = await composed(page, FILM);
  const gap = live.locator("[data-gap='render']");
  await expect(gap).toContainText("Dựng thành phim hoàn chỉnh");
  const others: string[] = [];
  page.on("request", (sent) => { if (sent.method() === "POST" && !ACTION_ROUTE.test(sent.url())) others.push(new URL(sent.url()).pathname); });
  const asked = edits(page);
  await gap.locator("[data-gap-pick='extension']").click();
  expect((await asked).status()).toBe(200);
  await expect(gap.locator("[data-gap-proposal]")).toContainText("Trình dựng phim");
  await expect(gap.locator("[data-gap-proposal]")).toContainText("các đoạn phim bạn chọn");
  await expect(gap.locator("[data-gap-proposal]")).toContainText("Chưa cài gì cả");
  await gap.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("gap-extension.png"), fullPage: true });
  await gap.locator("[data-gap-pick='manual']").click();
  const step = gap.locator("[data-gap-manual] textarea");
  await expect(step).toHaveValue("Xuất kế hoạch rồi dựng trong phần mềm của bạn");
  await step.fill("Gửi bảng cảnh cho người dựng phim");
  const written = edits(page);
  await step.blur();
  expect((await written).status()).toBe(200);
  const done = edits(page);
  await gap.locator("[data-gap-done]").check();
  expect((await done).status()).toBe(200);
  await closeLive(page);
  await page.reload();
  await page.locator("[data-open-live]").last().click();
  await expect(gap.locator("[data-gap-manual] textarea")).toHaveValue("Gửi bảng cảnh cho người dựng phim", { timeout: 20_000 });
  await expect(gap.locator("[data-gap-done]")).toBeChecked();
  expect(others.filter((path) => /package|install|extension|marketplace/iu.test(path))).toEqual([]);
});

async function importPicture(request: APIRequestContext, page: Page, testInfo: TestInfo, name: string, colour: string): Promise<string> {
  const altText = `${name} (${String(testInfo.repeatEachIndex)}.${String(testInfo.retry)})`;
  // A real picture with a shape in it, so a crop and a thumbnail are of something.
  const dataBase64 = await page.evaluate((fill) => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    const pen = canvas.getContext("2d");
    if (pen === null) throw new Error("no canvas");
    pen.fillStyle = fill;
    pen.fillRect(0, 0, 320, 200);
    pen.fillStyle = "#fff";
    pen.beginPath();
    pen.arc(110, 90, 46, 0, Math.PI * 2);
    pen.fill();
    return canvas.toDataURL("image/png").split(",")[1] ?? "";
  }, colour);
  const uploaded = await request.post(`${GATEWAY}/images`, { headers: { authorization: `Bearer ${token()}` }, data: { dataBase64, mimeType: "image/png", altText } });
  expect(uploaded.ok()).toBe(true);
  return altText;
}

test("a survey keeps a place nobody gave off the map, ranks by a rule said in words and lets its table be edited", async ({ page, request }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const terraces = await importPicture(request, page, testInfo, "Ruộng bậc thang", "#3a7d44");
  const pier = await importPicture(request, page, testInfo, "Bến thuyền", "#2f5d8a");
  const { live } = await composed(page, {
    title: "Khảo sát thực địa",
    data: { sites: { rows: [
      { id: "n1", name: "Ruộng Mù Cang", photo: terraces, lon: 104.08, lat: 21.85, cost: 300, visitors: 60 },
      { id: "n2", name: "Bến Ninh Kiều", photo: pier, lon: 105.79, lat: 10.03, cost: 200, visitors: 80 },
      { id: "n3", name: "Xưởng gốm", photo: null, lon: null, lat: null, cost: 90, visitors: 10 },
    ] } },
    tables: [{
      key: "sites", label: "Địa điểm", origin: "user", rowId: "id",
      columns: [
        { key: "name", label: "Tên", type: "text" }, { key: "photo", label: "Ảnh", type: "picture" },
        { key: "lon", label: "Kinh độ", type: "number", min: -180, max: 180 }, { key: "lat", label: "Vĩ độ", type: "number", min: -90, max: 90 },
        { key: "cost", label: "Chi phí", type: "number", unit: "USD" }, { key: "visitors", label: "Lượt khách", type: "number", origin: "assumed" },
      ],
      roles: { label: "name", picture: "photo", place: { longitude: "lon", latitude: "lat" } },
      totals: [{ label: "Tổng chi phí", total: "sum", of: "cost" }],
    }],
    layout: { kind: "stack", children: [
      { kind: "widget", widget: "canvas.map@1", rows: "sites", props: { title: "Bản đồ" } },
      { kind: "widget", widget: "canvas.gallery@1", rows: "sites", props: { title: "Ảnh" } },
      { kind: "widget", widget: "canvas.table@1", rows: { table: "sites", fields: ["name", "cost", "visitors"] }, props: { title: "Chi phí từng nơi" } },
      { kind: "widget", widget: "canvas.details@1", rows: "sites" },
      { kind: "widget", widget: "canvas.sketch@1", props: { title: "Lộ trình bạn muốn", examples: ["Đi từ bắc vào nam", "Gần nhất trước"] } },
    ] },
  });
  await expect(live.locator("[data-map-shape]")).toHaveCount(2, { timeout: 20_000 });
  const unplaced = live.locator("[data-slot='map'] [data-unplaced]");
  await expect(unplaced).toHaveAttribute("data-unplaced", "1");
  await expect(unplaced.locator("[data-unplaced-row='n3']")).toContainText("chưa có toạ độ");
  await expect(live.locator("[data-slot='pictures'] [data-unplaced-row='n3']")).toContainText("chưa có ảnh");
  await expect(live.locator("[data-slot='pictures'] img").first()).toHaveAttribute("src", /^blob:/u, { timeout: 15_000 });
  // The guests were Clark's guess: each one says so where it is drawn, and the parts drawn from given values say nothing.
  await expect(live.locator("[data-part-assumed]")).toHaveCount(0);
  await expect(live.locator("[data-cell='n1.visitors'] [data-origin='assumed']")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("survey.png"), fullPage: true });

  // The person gives the place it was missing, and it gets its pin then and not before.
  await unplaced.locator("[data-unplaced-row='n3'] summary").click();
  await unplaced.locator("[data-row-field='sites.lon']").fill("105,9");
  await unplaced.locator("[data-row-field='sites.lon']").press("Enter");
  await unplaced.locator("[data-row-field='sites.lat']").fill("20,97");
  await unplaced.locator("[data-row-field='sites.lat']").press("Enter");
  await expect(live.locator("[data-map-shape]")).toHaveCount(3);

  // A number typed into the table reaches the total; one the column cannot hold is said beside it.
  const names = () => live.locator("[data-slot='table'] tbody tr[data-row-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id")));
  const cost = live.locator("[data-cell='n1.cost']");
  await cost.locator(".cc-cell-value").press("Enter");
  await cost.locator("input").fill("nhiều lắm");
  await cost.locator("input").press("Enter");
  await expect(cost.locator("[role='alert']")).toHaveText("Cần một con số.");
  // Typed the way the table shows it: a full stop marks thousands here.
  await cost.locator("input").fill("1.160");
  await cost.locator("input").press("Enter");
  await expect(total(live, "Tổng chi phí")).toContainText("1.450");
  await cost.locator(".cc-cell-value").press("Enter");
  await cost.locator("input").fill("360");
  await cost.locator("input").press("Enter");
  await expect(total(live, "Tổng chi phí")).toContainText("650");
  await expect(cost.locator(".cc-cell-value")).toBeFocused();

  // The rule is said, not built: cost for each visitor. Only the order moves.
  const ranked = await sayEdit(page, { action: "edit", edit: { kind: "rank", table: "sites", rank: { by: { op: "divide", args: [{ field: "cost" }, { field: "visitors" }] }, order: "asc", label: "Rẻ nhất cho mỗi khách" } } });
  expect(ranked).toContain("Done");
  await expect.poll(names).toEqual(["n2", "n1", "n3"]);
  await expect(total(live, "Tổng chi phí")).toContainText("650");
  await expect(live.locator("[data-map-shape]")).toHaveCount(3);
  await expect(live.locator("[data-composition-undo]")).toHaveAttribute("aria-label", /Rẻ nhất cho mỗi khách/u);

  // Where the values came from, and which of them Clark chose.
  await live.locator("[data-composition-rules] > summary").click();
  await expect(live.locator("[data-build='field']")).toHaveValue("cost");
  await expect(live.locator("[data-rank='sites']")).toHaveValue("said");
  await expect(live.locator("[data-source-table='sites']")).toHaveAttribute("data-origin", "user");
  await expect(live.locator("[data-source-assumed]")).toContainText("Lượt khách");

  // An optional drawing, an example, or words: any one of them, in any order.
  const sketch = live.locator("[data-widget-role='sketch']");
  await sketch.locator("[data-sketch-example='Đi từ bắc vào nam']").click();
  const area = sketch.locator("[data-sketch-strokes]");
  await area.scrollIntoViewIfNeeded();
  const box = await area.boundingBox();
  if (box === null) throw new Error("nowhere to draw");
  await page.mouse.move(box.x + 40, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 120, { steps: 10 });
  const drawn = edits(page);
  await page.mouse.up();
  expect((await drawn).status()).toBe(200);
  await expect(area).toHaveAttribute("data-sketch-strokes", "1");
  await page.screenshot({ path: testInfo.outputPath("survey-edited.png"), fullPage: true });
  const read = await sayEdit(page, { action: "read" });
  expect(read).toContain("Đi từ bắc vào nam");
});

test("dates written in words of the person's own stay days: sorted, counted, typed and asked about, and dollars are never added to đồng", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const { live } = await composed(page, {
    title: "Lịch đặt phòng",
    data: { stays: { rows: [
      { id: "r1", room: "Sen", from: "3/4/2026", to: "5/4/2026", price: 40, ship: 500000 },
      { id: "r2", room: "Mai", from: "28 tháng 2 năm 2026", to: "2/3/2026", price: 55, ship: 200000 },
      { id: "r3", room: "Cúc", from: "2026-03-15", to: "18/3/2026", price: 30, ship: 0 },
    ] } },
    tables: [{
      key: "stays", label: "Đặt phòng", origin: "user", rowId: "id",
      columns: [
        { key: "room", label: "Phòng", type: "text" }, { key: "from", label: "Nhận phòng", type: "date" }, { key: "to", label: "Trả phòng" },
        { key: "nights", label: "Số đêm", type: "number", calculate: { op: "days-between", args: [{ field: "from" }, { field: "to" }] } },
        { key: "price", label: "Giá", type: "number", unit: "USD" }, { key: "ship", label: "Phí xe", type: "number", unit: "đ" },
      ],
      roles: { label: "room" }, rank: { by: { field: "from" }, order: "asc", label: "Sớm nhất trước" },
      totals: [{ label: "Tổng số đêm", total: "sum", of: "nights" }],
    }],
    layout: { kind: "stack", children: [
      { kind: "widget", widget: "canvas.table@1", rows: { table: "stays", fields: ["room", "from", "to", "nights", "price", "ship"] }, props: { title: "Đặt phòng" } },
      { kind: "widget", widget: "canvas.details@1", rows: "stays" },
    ] },
  });
  const order = () => live.locator("[data-slot='table'] tbody tr[data-row-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id")));
  const from = live.locator("[data-cell='r1.from']");
  await expect(from).toContainText("3 thg 4, 2026");
  expect(await order()).toEqual(["r2", "r3", "r1"]);
  await expect(live.locator("[data-cell='r2.nights']")).toContainText("2");
  await expect(total(live, "Tổng số đêm")).toContainText("7");

  // Typed the way it is said here, a day goes to its place in the order and the nights follow.
  await from.locator(".cc-cell-value").press("Enter");
  await from.locator("input").fill("hôm nào đó");
  await from.locator("input").press("Enter");
  await expect(from.locator("[role='alert']")).toBeVisible();
  await from.locator("input").fill("1/2/2026");
  await from.locator("input").press("Enter");
  await expect(from).toContainText("1 thg 2, 2026");
  await expect.poll(order).toEqual(["r1", "r2", "r3"]);
  await expect(live.locator("[data-cell='r1.nights']")).toContainText("63");
  await page.screenshot({ path: testInfo.outputPath("dates.png"), fullPage: true });

  // Amounts in two currencies are not added, whoever asks, and the answer says which two.
  const added = await sayEdit(page, { action: "edit", edit: { kind: "transform", transform: { name: "Gộp phí xe", table: "stays", set: [{ field: "price", to: { op: "add", args: [{ field: "price" }, { field: "ship" }] } }] } } });
  expect(added).toMatch(/Not done: .*"price" in USD and "ship" in đ/u);
  await expect(live.locator("[data-cell='r1.price']")).toContainText("40");
  const converted = await sayEdit(page, { action: "edit", edit: { kind: "transform", transform: { name: "Gộp phí xe", table: "stays", set: [{ field: "price", to: { op: "add", args: [{ field: "price" }, { op: "divide", args: [{ field: "ship" }, 25000] }] } }] } } });
  expect(converted).toContain("Done");
  await expect(live.locator("[data-cell='r1.price']")).toContainText("60");

  // The same table read in English: the day keeps its meaning, and one that English writes two ways is asked about.
  await closeLive(page);
  await page.addInitScript(() => localStorage.setItem("cc.locale", "en"));
  await page.reload();
  await page.locator("[data-open-live]").last().click();
  await expect(from).toContainText("Feb 1, 2026", { timeout: 30_000 });
  await from.locator(".cc-cell-value").press("Enter");
  await from.locator("input").fill("5/6/2026");
  await from.locator("input").press("Enter");
  await expect(from.locator("[data-which-day]")).toHaveText(["Jun 5, 2026", "May 6, 2026"]);
  await page.screenshot({ path: testInfo.outputPath("which-day.png"), fullPage: true });
  await from.locator("[data-which-day='2026-05-06']").click();
  await expect(from).toContainText("May 6, 2026");
  await expect.poll(order).toEqual(["r2", "r3", "r1"]);
});

test("candidates are chosen, left out, put in order and cropped before anything is made, by pointer, keyboard or words", async ({ page, request }, testInfo) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  const chair = await importPicture(request, page, testInfo, "Mèo trên ghế", "#7d3a5e");
  const yard = await importPicture(request, page, testInfo, "Mèo ngoài sân", "#6b6b2f");
  const { live } = await composed(page, {
    title: "Ý bạn là ảnh nào?",
    data: { shots: { rows: [
      { id: "p1", name: "Mèo trên ghế", photo: chair, crop: null, use: null, line: "Ánh sáng ấm" },
      { id: "p2", name: "Mèo ngoài sân", photo: yard, crop: null, use: null, line: "Nắng gắt" },
    ] } },
    tables: [{
      key: "shots", label: "Ảnh ứng viên", origin: "file", rowId: "id",
      columns: [
        { key: "name", label: "Ảnh", type: "text", editable: false }, { key: "photo", label: "Tệp", type: "picture" }, { key: "crop", label: "Khung cắt", type: "crop" },
        { key: "use", label: "Dùng", type: "boolean" }, { key: "line", label: "Mô tả", type: "text" },
      ],
      roles: { label: "name", picture: "photo", crop: "crop", note: "line", choose: { field: "use", mode: "many" } },
    }],
    layout: { kind: "stack", children: [{ kind: "widget", widget: "canvas.picks@1", rows: "shots", props: { title: "Ảnh ứng viên" } }] },
  });
  const card = (id: string) => live.locator(`[data-pick="${id}"]`);
  await expect(card("p1").locator("img")).toHaveAttribute("src", /^blob:/u, { timeout: 15_000 });
  await card("p1").locator("[data-pick-choose]").click();
  await expect(card("p1")).toHaveAttribute("data-chosen", "true");
  // Said instead of pressed, and the open view follows.
  await sayEdit(page, { action: "edit", edit: { kind: "choose", table: "shots", row: "p2", chosen: false } });
  await expect(card("p2")).toHaveAttribute("data-chosen", "false");
  await expect(card("p1")).toHaveAttribute("data-chosen", "true");
  await page.screenshot({ path: testInfo.outputPath("picks-phone.png"), fullPage: true });

  await card("p1").locator("summary").click();
  await card("p1").locator("[data-crop-start]").click();
  const frame = card("p1").locator("[data-crop-handle]");
  await frame.focus();
  for (let step = 0; step < 5; step += 1) await page.keyboard.press("ArrowRight");
  await expect(card("p1").locator("[data-crop]")).toHaveAttribute("data-crop", "0.15,0.1,0.8,0.8");
  const corner = await card("p1").locator("[data-crop-corner]").boundingBox();
  if (corner === null) throw new Error("no corner");
  const kept = edits(page);
  await page.mouse.move(corner.x + corner.width - 6, corner.y + corner.height - 6);
  await page.mouse.down();
  await page.mouse.move(corner.x - 40, corner.y - 40, { steps: 8 });
  await page.mouse.up();
  expect((await kept).status()).toBe(200);
  const crop = (await card("p1").locator("[data-crop]").getAttribute("data-crop"))?.split(",").map(Number) ?? [];
  expect(crop[0]).toBe(0.15);
  expect(crop[2]).toBeLessThan(0.8);
  await page.screenshot({ path: testInfo.outputPath("picks-crop.png"), fullPage: true });
  await card("p1").locator("[data-pick-move='later']").press("Enter");
  await expect.poll(() => live.locator("[data-pick]").evaluateAll((cards) => cards.map((entry) => entry.getAttribute("data-pick")))).toEqual(["p2", "p1"]);
  // The choice, the crop and the order are what Clark reads before it does anything.
  const read = await sayEdit(page, { action: "read" });
  expect(read).toContain("0.15,0.1");
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  for (const target of [card("p1").locator("[data-pick-choose]"), card("p1").locator("[data-pick-leave]")]) expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(32);
});

test("a time filter, photos and notes work together, and changing one of them keeps the filter, the choice and every edit", async ({ page, request }, testInfo) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openApp(page);
  const morning = await importPicture(request, page, testInfo, "Sáng sớm", "#8a5a2f");
  const noon = await importPicture(request, page, testInfo, "Buổi trưa", "#2f8a7d");
  const dusk = await importPicture(request, page, testInfo, "Chiều muộn", "#5a2f8a");
  const { live } = await composed(page, {
    title: "Nhật ký một ngày",
    data: {
      photos: { rows: [
        { id: "a", name: "Sáng sớm", photo: morning, hour: 6 }, { id: "b", name: "Buổi trưa", photo: noon, hour: 12 }, { id: "c", name: "Chiều muộn", photo: dusk, hour: 17 },
      ] },
      notes: { rows: [
        { id: "k1", text: "Sương còn dày", hour: 6 }, { id: "k2", text: "Bóng gắt", hour: 12 }, { id: "k3", text: "Màu đẹp nhất", hour: 17 },
      ] },
    },
    state: { from: { type: "number", initial: 0 } },
    tables: [
      { key: "photos", label: "Ảnh", origin: "file", rowId: "id", columns: [{ key: "name", label: "Ảnh", type: "text" }, { key: "photo", label: "Tệp", type: "picture" }, { key: "hour", label: "Giờ", type: "number", unit: "h" }], roles: { label: "name", picture: "photo" } },
      { key: "notes", label: "Ghi chú", origin: "user", rowId: "id", roles: { label: "text" }, columns: [{ key: "text", label: "Ghi chú", type: "text" }, { key: "hour", label: "Giờ", type: "number", unit: "h" }] },
    ],
    layout: { kind: "stack", children: [
      { kind: "widget", widget: "canvas.input@1", props: { label: "Từ giờ", kind: "slider", min: 0, max: 24, step: 1 }, on: [{ event: "input.change", steps: [{ op: "select-field", key: "from", field: "value" }] }] },
      { kind: "widget", widget: "canvas.gallery@1", rows: "photos", props: { title: "Ảnh trong ngày" }, feed: [{ op: "filter-range", field: "hour", key: "from", side: "from" }] },
      { kind: "widget", widget: "canvas.table@1", rows: "notes", props: { title: "Ghi chú" }, feed: [{ op: "filter-range", field: "hour", key: "from", side: "from" }] },
    ] },
  });
  const notes = () => live.locator("[data-section-id='table-1'] tbody tr[data-row-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id")));
  const pictures = live.locator("[data-section-id='pictures-1'] img");
  await expect(pictures).toHaveCount(3, { timeout: 15_000 });
  // What tells the rows apart is not something a person reads.
  await expect(live.locator("[data-section-id='table-1'] thead")).toContainText("Giờ");
  await expect(live.locator("[data-section-id='table-1'] thead")).not.toContainText("id");
  await page.screenshot({ path: testInfo.outputPath("journal.png"), fullPage: true });
  const slider = live.getByRole("slider", { name: "Từ giờ" });
  await slider.focus();
  for (let hour = 0; hour < 10; hour += 1) await page.keyboard.press("ArrowRight");
  await expect(pictures).toHaveCount(2);
  await expect.poll(notes).toEqual(["k2", "k3"]);

  // Three edits of three kinds, then one part is exchanged.
  const cell = live.locator("[data-cell='k2.text']");
  await cell.locator(".cc-cell-value").click();
  await cell.locator("input").fill("Bóng gắt, nên che bớt");
  await cell.locator("input").press("Enter");
  await live.locator("[data-composition-rules] > summary").click();
  await live.locator("[data-rank='notes']").selectOption("hour desc");
  await expect.poll(notes).toEqual(["k3", "k2"]);
  await sayEdit(page, { action: "edit", edit: { kind: "set", table: "photos", row: "c", cells: { name: "Hoàng hôn" } } });
  // The next change is made on what is on screen, so Clark's has to be there first; one made on older rows is refused.
  await expect(live.locator("[data-section-id='pictures-1']")).toContainText("Hoàng hôn", { timeout: 15_000 });
  await live.locator("[data-part-widget='table-1']").selectOption("canvas.list@1");
  await expect(live.locator("[data-section-id='table-1'] [data-widget-role='list'], [data-section-id='table-1'] [data-list-item]").first()).toBeVisible({ timeout: 15_000 });
  const list = live.locator("[data-section-id='table-1'] [data-list-item]");
  await expect(list).toHaveCount(2);
  await expect(list.first()).toContainText("Màu đẹp nhất");
  await expect(list.nth(1)).toContainText("Bóng gắt, nên che bớt");
  await expect(slider).toHaveValue("10");
  await expect(pictures).toHaveCount(2);
  await expect(live.locator("[data-section-id='pictures-1']")).toContainText("Hoàng hôn");
  await page.screenshot({ path: testInfo.outputPath("journal-exchanged.png"), fullPage: true });
  await live.locator("[data-composition-undo]").click();
  await expect.poll(notes).toEqual(["k3", "k2"]);
  await expect(cell).toContainText("Bóng gắt, nên che bớt");
});

test.describe("on a phone, by touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("the timeline scrolls by itself, its controls are large enough and the fields set the same values", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await openApp(page);
    const { live } = await composed(page, FILM);
    await item(live, "s2").tap();
    const fields = live.locator("[data-track-selected='s2']");
    await expect(fields).toBeVisible();
    const duration = fields.locator("[data-row-field='scenes.duration']");
    await duration.fill("9");
    const kept = edits(page);
    await duration.press("Enter");
    expect((await kept).status()).toBe(200);
    await expect(item(live, "s3")).toHaveAttribute("data-start", "17");
    await expect(item(live, "v2")).toHaveAttribute("data-stale", "true");
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    for (const target of [live.locator("[data-composition-undo]"), item(live, "s1"), duration, live.locator("[data-row-remove]").first()]) {
      expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: testInfo.outputPath("timeline-phone.png"), fullPage: true });
    // Put in another place without dragging, and the row it is about stays chosen.
    await fields.locator("[data-track-place='earlier']").tap();
    await expect(item(live, "s2")).toHaveAttribute("data-start", "0");
    await expect(item(live, "s1")).toHaveAttribute("data-start", "9");
    await expect(fields.locator("[data-track-place='earlier']")).toHaveAttribute("aria-disabled", "true");
    await live.locator("[data-composition-undo]").tap();
    await expect(item(live, "s1")).toHaveAttribute("data-start", "0");
    // The audio is said to fit again by the person, and only then stops saying it does not.
    await item(live, "v2").tap();
    await live.locator("[data-track-selected='v2'] [data-stale-sync='v2']").tap();
    await expect(item(live, "v2")).not.toHaveAttribute("data-stale", "true");
  });
});
