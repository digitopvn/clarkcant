import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type APIRequestContext, type Locator, type Page, type Route } from "@playwright/test";
import { placedCard, test } from "./layout-journeys.ts";

/**
 * Widgets on one surface that affect one another through state the node holds.
 *
 * The surface is proposed through the composed view a model's `show_view` uses: a choice writes which series a line
 * chart plots, a search box writes the query a table is narrowed by. What only a browser can say is whether a person's
 * pick changes the widget it feeds at once, whether the live surface keeps it across a reload because the node applied
 * it, and whether the transcript still shows the surface as it was captured.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const ACTION_ROUTE = /\/widgets\/[^/]+\/actions$/u;
const LIVE_ROUTE = /\/widgets\/[^/]+\/live$/u;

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

/** Ask for the fixture's linked surface and return the newest one the transcript holds. */
async function linked(page: Page): Promise<Locator> {
  const before = await page.locator("[data-layout-root]").count();
  await say(page, "bố cục có liên kết");
  await expect(page.locator("[data-layout-root]")).toHaveCount(before + 1, { timeout: 30_000 });
  return placedCard(page, "[data-layout-root]", before);
}

/**
 * A real task row created this week, through a turn, so the chart and the table have figures on the live surface: a
 * period with no work at all is shown as missing there, which is the honest outcome but not the one under test.
 */
async function withATask(page: Page): Promise<void> {
  await say(page, "cho tôi một task dài");
  await expect(page.locator("[data-host-card='task-progress']").last()).toBeVisible({ timeout: 20_000 });
}

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test("dragging a duration previews named calculations and undo preserves an independent edit after reload", async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  const image = await page.screenshot();
  const uploaded = await request.post(`${GATEWAY}/images`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { dataBase64: image.toString("base64"), mimeType: "image/png", altText: "First frame" },
  });
  expect(uploaded.ok()).toBe(true);
  const input = (kind: string, label: string, key: string, previous: string) => ({
    kind: "widget", widget: "canvas.input@1", props: { label, kind, min: 1, max: 9, step: 1 },
    on: [{ event: "input.change", steps: [{ op: "adjust", key, previous }] }],
  });
  const start = (initial: number) => ({ type: "number", initial });
  // Only the proposal is supplied by the test. The imported PNG, its length, both edits and the reload are real.
  const proposal = {
    title: "Opening sequence",
    state: { duration: start(5), oldDuration: start(5), copies: start(1), oldCopies: start(1) },
    layout: { kind: "stack", children: [
      { kind: "widget", widget: "canvas.image@1", props: {} },
      input("slider", "Seconds", "duration", "oldDuration"),
      input("number", "Copies", "copies", "oldCopies"),
      { kind: "widget", widget: "canvas.details@1", props: { title: "Estimate", items: [
        { label: "Rate", value: "3 USD/s" }, { label: "Frame size", value: `${String(image.length)} B` },
      ] }, feed: [
        { op: "scale", key: "duration", label: "Shot cost", factor: 3, unit: "USD" },
        { op: "compare", key: "duration", label: "Audio", expected: 5, equal: "In sync", different: "Out of sync" },
        { op: "scale", key: "copies", label: "Storage", factor: image.length, unit: "B" },
      ] },
    ] },
  };
  await say(page, "bố cục JSON " + JSON.stringify(proposal));
  const inline = page.locator("[data-layout-root]").last();
  const result = (surface: Locator, name: string) => surface.locator(`[data-calculated-item="${name}"] strong`);
  const slider = (surface: Locator) => surface.getByRole("slider", { name: "Seconds" });
  const apply = (surface: Locator) => surface.getByRole("button", { name: "Áp dụng", exact: true });
  await expect(result(inline, "Shot cost")).toHaveText("15 USD", { timeout: 25_000 });
  let writes = 0;
  page.on("request", (sent) => { if (sent.method() === "POST" && ACTION_ROUTE.test(sent.url())) writes += 1; });
  await slider(inline).press("ArrowRight");
  await apply(inline).click();
  await expect(result(inline, "Shot cost")).toHaveText("18 USD");
  expect(writes).toBe(0);
  await page.locator("[data-open-live]").last().click();
  const live = page.locator("[data-pin-live]").last().locator("[data-ownership='owner'] [data-surface-composition]");
  await expect(slider(live)).toHaveValue("5", { timeout: 20_000 });
  await expect(result(live, "Audio")).toHaveText("In sync");
  await slider(live).scrollIntoViewIfNeeded();
  const bounds = await slider(live).boundingBox();
  if (!bounds) throw new Error("missing duration control");
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 2, y, { steps: 8 });
  await page.mouse.up();
  const preview = live.locator("[data-adjustment-preview]").first();
  await expect(preview).toContainText("15 USD → 27 USD");
  await expect(preview).toContainText("In sync → Out of sync");
  await expect(result(live, "Shot cost")).toHaveText("15 USD");
  expect(writes).toBe(0);
  await apply(live).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("adjustment-preview.png") });
  const persisted = () => page.waitForResponse((response) => response.request().method() === "POST" && ACTION_ROUTE.test(response.url()));
  const first = persisted();
  await apply(live).click();
  const response = await first;
  expect(response.status()).toBe(200);
  expect((response.request().postDataJSON() as { input: unknown }).input).toEqual({ event: "input.change", payload: { value: 9 } });
  await expect(result(live, "Audio")).toHaveText("Out of sync");
  const copies = live.getByRole("spinbutton", { name: "Copies" });
  await copies.fill("30");
  await expect(apply(live)).toBeDisabled();
  await copies.press("Escape");
  await expect(copies).toHaveValue("1");
  expect(writes).toBe(1);
  await copies.fill("2");
  const second = persisted();
  await copies.press("Enter");
  expect((await second).status()).toBe(200);
  // Closing the owning view releases the lease. A hard reload alone can leave the old page in control until expiry.
  const released = page.waitForResponse((answer) => answer.request().method() === "DELETE" && answer.url().endsWith("/live-owner"));
  await page.locator("[data-close-live]").last().click();
  expect((await released).status()).toBe(200);
  await page.reload();
  await page.locator("[data-open-live]").last().click();
  await expect(slider(live)).toHaveValue("9", { timeout: 20_000 });
  await expect(result(live, "Audio")).toHaveText("Out of sync");
  await expect(result(live, "Shot cost")).toHaveText("27 USD");
  await expect(copies).toHaveValue("2");
  const third = persisted();
  await live.getByRole("button", { name: "Hoàn tác về 5" }).click();
  expect((await third).status()).toBe(200);
  await expect(slider(live)).toHaveValue("5");
  await expect(result(live, "Audio")).toHaveText("In sync");
  await expect(result(live, "Shot cost")).toHaveText("15 USD");
  await expect(result(live, "Storage")).toHaveText(`${new Intl.NumberFormat("vi").format(image.length * 2)} B`);
  await expect(result(inline, "Shot cost")).toHaveText("15 USD");
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  expect(writes).toBe(3);
  await result(live, "Storage").scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("adjustment-undo.png") });
  await page.reload();
  const restored = page.locator("[data-pin-live]").last().locator("[data-surface-composition]");
  await expect(slider(restored)).toHaveValue("5", { timeout: 20_000 });
  await expect(restored.getByRole("spinbutton", { name: "Copies" })).toHaveValue("2");
  await expect(result(restored, "Audio")).toHaveText("In sync");
});

/**
 * The table shows the rows a search finds, and no other. It follows the search box when the browser has time to, after the
 * node has been told, so on a busy computer every row is still there for a while.
 */
const narrowedTo = (rows: Locator, query: string): Promise<void> =>
  expect
    .poll(async () => {
      const shown = await rows.allTextContents();
      return shown.length > 0 && shown.every((row) => row.toLowerCase().includes(query.toLowerCase()));
    }, { timeout: 15_000 })
    .toBe(true);

test("a choice switches the chart's series and a search narrows the table, and the live surface keeps both", async ({ page, request }, testInfo) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  await withATask(page);
  const inline = await linked(page);

  // The transcript draws the surface as it started: the chart plots the series the state starts at.
  await expect(inline.locator("[data-slot='trend'] [data-chart-series]")).toHaveAttribute("data-chart-series", "completed", { timeout: 15_000 });
  await expect(inline.getByRole("radio", { name: "Việc xong" })).toBeChecked();

  // The current view: a pin that claims the live instance.
  await page.locator("[data-open-live]").last().click();
  const pin = page.locator("[data-pin-live]").last();
  const live = pin.locator("[data-surface-composition]");
  await expect(live).toBeVisible({ timeout: 30_000 });
  const series = live.locator("[data-slot='trend'] [data-chart-series]");
  await expect(series).toHaveAttribute("data-chart-series", "completed");

  // Picking another series changes the chart at once, and the node is told the event, not the value the page computed.
  const pressed = page.waitForRequest((sent) => sent.method() === "POST" && ACTION_ROUTE.test(sent.url()));
  await live.getByRole("radio", { name: "Việc tạo" }).click();
  await expect(series).toHaveAttribute("data-chart-series", "created");
  // Named as the person picked it, not by the column it reads.
  await expect(series).toHaveText("Đang hiển thị: Việc tạo");
  const press = await pressed;
  const body = press.postDataJSON() as { input: unknown };
  expect(body.input).toEqual({ event: "choice.change", payload: { value: "created" } });
  const answered = await press.response();
  expect(answered?.status()).toBe(200);

  // Typing in the search box narrows the table beside it.
  const table = live.locator("[data-slot='table']");
  const rows = table.locator("tbody tr[data-row-id]");
  await expect(rows.first()).toBeVisible({ timeout: 15_000 });
  expect(await rows.count()).toBeGreaterThan(1);
  const firstCell = ((await rows.first().locator("td").first().textContent()) ?? "").trim();
  expect(firstCell).not.toBe("");
  const searched = page.waitForRequest(
    (sent) => sent.method() === "POST" && ACTION_ROUTE.test(sent.url()) && JSON.stringify(sent.postDataJSON()).includes("query.change"),
  );
  const search = live.locator("[data-slot='search'] [data-search-input]");
  await search.pressSequentially(firstCell);
  await search.press("Enter");
  await searched;
  await narrowedTo(rows, firstCell);
  await pin.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("graph-live-desktop.png") });

  // What an agent turn would read is the node's own values, bounded and typed.
  const liveRoute = press.url().replace(/\/actions$/u, "/live");
  await expect
    .poll(async () => {
      const read = await request.get(liveRoute, { headers: { authorization: `Bearer ${token()}` } });
      return ((await read.json()) as { semanticState?: { values?: unknown } }).semanticState?.values;
    })
    .toEqual({ metric: "created", query: firstCell });

  // The transcript keeps what it captured.
  await expect(inline.locator("[data-slot='trend'] [data-chart-series]")).toHaveAttribute("data-chart-series", "completed");
  await expect(inline.getByRole("radio", { name: "Việc xong" })).toBeChecked();

  // Reloaded, the live surface shows what the node kept: the series, the pick, the query and the rows it narrows to.
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  const again = page.locator("[data-pin-live]").last().locator("[data-surface-composition]");
  await expect(again).toBeVisible({ timeout: 30_000 });
  await expect(again.locator("[data-slot='trend'] [data-chart-series]")).toHaveAttribute("data-chart-series", "created", { timeout: 15_000 });
  await expect(again.getByRole("radio", { name: "Việc tạo" })).toBeChecked();
  await expect(again.locator("[data-slot='search'] [data-search-input]")).toHaveValue(firstCell);
  const kept = again.locator("[data-slot='table'] tbody tr[data-row-id]");
  await narrowedTo(kept, firstCell);

  // Narrow: the choice, the search box, the chart and the table stack, and nothing is wider than the screen.
  await page.setViewportSize({ width: 375, height: 812 });
  await again.scrollIntoViewIfNeeded();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  const radio = again.locator("[data-slot='choice'] label").first();
  expect((await radio.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: testInfo.outputPath("graph-live-mobile.png") });
});

test("the transcript's copy can be explored on the page, and nothing is sent", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page);
  const inline = await linked(page);
  let sent = 0;
  page.on("request", (sentRequest) => {
    if (sentRequest.method() === "POST" && /\/widgets\//u.test(sentRequest.url())) sent += 1;
  });
  const series = inline.locator("[data-slot='trend'] [data-chart-series]");
  await expect(series).toHaveAttribute("data-chart-series", "completed", { timeout: 15_000 });
  await inline.getByRole("radio", { name: "Việc xong" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(inline.getByRole("radio", { name: "Việc tạo" })).toBeChecked();
  await expect(series).toHaveAttribute("data-chart-series", "created");
  await inline.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("graph-history-explored.png") });
  expect(sent).toBe(0);
});

/** One pixel, as a PNG: what is under test is that a reference the node minted is drawn, not the picture. */
const ONE_PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

test("a picture picked in a composed gallery reaches the carousel beside it, the surface's state and inspect_ui", async ({ page, request }, testInfo) => {
  test.setTimeout(150_000);
  // The pictures are imported through the production route, so the layout shows what the node holds, not fixture data.
  for (const altText of ["Bến cảng lúc sáng", "Cánh đồng lúa chín"]) {
    const uploaded = await request.post(`${GATEWAY}/images`, {
      headers: { authorization: `Bearer ${token()}` },
      data: { dataBase64: ONE_PIXEL_PNG, mimeType: "image/png", altText },
    });
    expect(uploaded.ok()).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  const before = await page.locator("[data-layout-root]").count();
  await say(page, "bố cục ảnh");
  await expect(page.locator("[data-layout-root]")).toHaveCount(before + 1, { timeout: 30_000 });

  await page.locator("[data-open-live]").last().click();
  const live = page.locator("[data-pin-live]").last().locator("[data-surface-composition]");
  await expect(live).toBeVisible({ timeout: 30_000 });
  const gallery = live.locator("[data-section-id='pictures-1']");
  const carousel = live.locator("[data-section-id='pictures-2'] [data-carousel-index]");
  await expect(gallery.locator("img[data-image-ref]").first()).toHaveAttribute("src", /^blob:/u, { timeout: 15_000 });
  await expect(carousel).toHaveAttribute("data-carousel-index", "0");

  // Chosen from the keyboard: the node is told the event with the index the gallery stores, and the carousel follows.
  const choice = gallery.locator(".cc-gallery-select").nth(1);
  const pressed = page.waitForRequest(
    (sent) => sent.method() === "POST" && ACTION_ROUTE.test(sent.url()) && JSON.stringify(sent.postDataJSON()).includes("media.select"),
  );
  // Reached with Tab from the picture before it, so the ring drawn is the keyboard's, not a pointer's.
  await gallery.locator(".cc-gallery-select").first().focus();
  await page.keyboard.press("Tab");
  await expect(choice).toBeFocused();
  expect(await choice.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe("none");
  await page.keyboard.press("Enter");
  const press = await pressed;
  expect((press.postDataJSON() as { input: unknown }).input).toEqual({ event: "media.select", payload: { selectedIndex: 1 } });
  expect((await press.response())?.status()).toBe(200);
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await expect(carousel).toHaveAttribute("data-carousel-index", "1");

  // The surface's own state holds the pick, which is what a turn reads. It holds the stored value, counted from 0: the
  // second picture is `picture: 1`. Only a media widget's own semantic summary counts from 1 (`selectedNumber`).
  const liveRoute = press.url().replace(/\/actions$/u, "/live");
  await expect
    .poll(async () => {
      const read = await request.get(liveRoute, { headers: { authorization: `Bearer ${token()}` } });
      return ((await read.json()) as { semanticState?: { values?: unknown } }).semanticState?.values;
    })
    .toEqual({ picture: 1 });
  await say(page, "kiểm tra giao diện");
  const inspection = page.locator("[data-role='assistant']").last();
  await expect(inspection).toContainText("picture: 1", { timeout: 20_000 });

  // Reloaded, both leaves draw the picture the node kept.
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  const again = page.locator("[data-pin-live]").last().locator("[data-surface-composition]");
  await expect(again).toBeVisible({ timeout: 30_000 });
  await expect(again.locator("[data-section-id='pictures-2'] [data-carousel-index]")).toHaveAttribute("data-carousel-index", "1", { timeout: 15_000 });
  await expect(again.locator("[data-section-id='pictures-1'] .cc-gallery-select").nth(1)).toHaveAttribute("aria-pressed", "true");

  // A phone's width in both themes: the theme the page applied is read back, and nothing scrolls sideways.
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-cc-theme"))).toBe(colorScheme);
    await again.scrollIntoViewIfNeeded();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath(`graph-pictures-390-${colorScheme}.png`) });
  }
});

/**
 * Sends a survey request and returns its snapshot, ready to be pressed. `recorded` is how many the conversation holds
 * already: they are painted after the app says it is ready. `pictures` is how many this one draws.
 */
async function surveyHistory(page: Page, request = "bố cục bản đồ", recorded = 0, pictures = 0): Promise<Locator> {
  await openApp(page);
  const snapshots = page.locator("[data-widget-instance][data-snapshot]").filter({ has: page.locator("[data-layout-root] [data-map-viewport]") });
  await expect.poll(() => snapshots.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(recorded);
  const before = await snapshots.count();
  await say(page, request);
  await expect(snapshots).toHaveCount(before + 1, { timeout: 30_000 });
  const history = snapshots.last();
  const images = history.locator("img[data-image-ref]");
  await expect(images).toHaveCount(pictures, { timeout: 15_000 });
  await expect.poll(() => images.evaluateAll((all) => all.every((img) => (img as HTMLImageElement).naturalHeight > 0))).toBe(true);
  await readNewest(page);
  return history;
}

/**
 * Go to the newest turn, as a reader does before pressing something above it.
 *
 * A reply that grows after it lands does not pull the view down, yet the reader still counts as following it until they
 * scroll up. Scrolling to a control from there is a move down, so the next read of the transcript takes the view to the
 * bottom, possibly between aiming a press and making it. From the bottom the way to the control is up, which stops the
 * following. The two frames let the transcript see the reader at the bottom first.
 */
async function readNewest(page: Page): Promise<void> {
  await expect
    .poll(() => page.locator(".cc-scroll").evaluate(async (view) => {
      view.scrollTo({ top: view.scrollHeight, behavior: "instant" });
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      return view.scrollHeight - view.scrollTop - view.clientHeight;
    }))
    .toBeLessThan(1);
}

async function openSurvey(page: Page, history: Locator) {
  await history.locator("[data-open-live]").click();
  const pin = page.locator("[data-pin-live]").last();
  await expect(pin.locator("[data-ownership='owner']")).toBeVisible({ timeout: 30_000 });
  const live = pin.locator("[data-surface-composition]");
  const viewport = live.getByRole("region", { name: "Bản đồ: Điểm khảo sát" });
  await expect(viewport).toBeVisible({ timeout: 30_000 });
  return { pin, live, viewport };
}

/**
 * Delete the imports with these descriptions. A layout names a picture by its description, so it must name one import,
 * and a try that failed (or an earlier repeat) leaves its own on the node every try shares.
 */
async function forgetImports(request: APIRequestContext, altTexts: readonly string[]): Promise<void> {
  const headers = { authorization: `Bearer ${token()}` };
  const { images } = (await (await request.get(`${GATEWAY}/images`, { headers })).json()) as { images: { alt: string; url: string }[] };
  for (const left of images.filter((image) => altTexts.includes(image.alt))) {
    expect((await request.delete(GATEWAY + left.url, { headers })).status()).toBe(200);
  }
}

const costs = (surface: Locator): Locator => surface.locator("[data-section-id='list-1'] [data-list-item]");

/**
 * Handle only the next matching request, and let later ones through.
 *
 * The handler stays registered on purpose. One that removes itself turns interception off just as the page sends its
 * next request, and that request can then be left without an answer.
 */
async function handleNext(page: Page, url: RegExp, handle: (route: Route) => Promise<void>): Promise<void> {
  let used = false;
  await page.route(url, async (route) => {
    if (used) return route.fallback();
    used = true;
    await handle(route);
  });
}

/** Pause one real request until the test has made the next choice. */
async function holdNext(page: Page, url: RegExp) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await handleNext(page, url, async (route) => {
    await held;
    await route.continue();
  });
  return { release, started: page.waitForRequest(url) };
}

test.describe("a map linked to survey costs", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });

  test("history explores locally and the live map keeps the latest pick without hiding unmapped expenses", async ({ page, request }, testInfo) => {
    test.setTimeout(120_000);
    const history = await surveyHistory(page);
    const unmapped = (surface: Locator): Locator => surface.getByRole("list", { name: "Chưa có tọa độ" }).locator("[data-list-item]");
    const sent: unknown[] = [];
    page.on("request", (press) => {
      if (press.method() === "POST" && ACTION_ROUTE.test(press.url())) sent.push((press.postDataJSON() as { input: unknown }).input);
    });

    // Touch can explore the snapshot. The third expense has no coordinates and gets no pin.
    await expect(history.locator("[data-map-tiles='off']")).toBeVisible();
    await expect(history.locator("[data-map-shape]")).toHaveCount(2);
    await expect(costs(history)).toHaveCount(2);
    await history.locator("[data-map-select='hanoi']").tap();
    await expect(costs(history)).toHaveText([/Vé tàu.*350\.000 ₫/u]);
    await expect(unmapped(history)).toHaveText([/In tài liệu/u]);
    expect(sent).toEqual([]);

    const { live, viewport } = await openSurvey(page, history);
    await expect(costs(live)).toHaveCount(2);
    const zoom = Number(await viewport.getAttribute("data-map-zoom"));
    await viewport.press("+");
    await expect(live.locator("[data-map-status]")).toContainText(`mức phóng ${String(zoom + 1)}.`);
    expect(sent).toEqual([]);

    // Hold the first write until the second pick has already filtered the list.
    const first = await holdNext(page, ACTION_ROUTE);
    try {
      await viewport.press("n");
      await first.started;
      await expect(costs(live)).toHaveText([/Vé tàu/u]);
      await viewport.press("n");
      await expect(live.locator("[data-map-select='danang']")).toHaveAttribute("aria-pressed", "true");
      await expect(costs(live)).toHaveText([/Thuê xe.*250\.000 ₫/u]);
      await expect(unmapped(live)).toHaveText([/In tài liệu/u]);
    } finally {
      first.release();
    }
    const liveRoute = (await first.started).url().replace(/\/actions$/u, "/live");
    const stored = async (): Promise<unknown> => {
      const read = await request.get(liveRoute, { headers: { authorization: `Bearer ${token()}` } });
      return ((await read.json()) as { semanticState?: { values?: unknown } }).semanticState?.values;
    };
    await expect.poll(stored).toEqual({ place: "danang" });
    expect(sent).toEqual([
      { event: "map.select", payload: { selectedId: "hanoi" } },
      { event: "map.select", payload: { selectedId: "danang" } },
    ]);

    // Clear while this page holds the lease. The first Escape must leave the expanded pin open.
    await viewport.press("Escape");
    await expect(costs(live)).toHaveCount(2);
    await expect.poll(stored).toEqual({ place: "" });
    expect(sent.at(-1)).toEqual({ event: "map.select", payload: { selectedId: "" } });
    await live.locator("[data-map-select='danang']").tap();
    await expect.poll(stored).toEqual({ place: "danang" });

    // Reload can leave the previous page's lease active. Even a read-only pin must restore the node's pick.
    await page.reload();
    await expect(live.locator("[data-map-shape='danang']")).toHaveAttribute("data-selected", "true", { timeout: 30_000 });
    await expect(viewport).toHaveAttribute("data-map-zoom", String(zoom));
    await expect(costs(live)).toHaveText([/Thuê xe/u]);
    await expect(unmapped(live)).toHaveText([/In tài liệu/u]);
    await expect(costs(history)).toHaveCount(2);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: testInfo.outputPath("graph-map-390.png") });
  });

  test("the imported survey screenshots, map and costs follow one choice across reload", async ({ page, request }, testInfo) => {
    test.setTimeout(120_000);
    await forgetImports(request, ["Khảo sát Hà Nội", "Khảo sát Đà Nẵng"]);
    // Capture the real map twice. The newest import comes second in the requested order.
    const source = await surveyHistory(page);
    for (const [key, city] of [["hanoi", "Hà Nội"], ["danang", "Đà Nẵng"]] as const) {
      await source.locator(`[data-map-select='${key}']`).tap();
      const map = source.locator("[data-map-viewport]");
      await expect(map.locator(`[data-map-shape='${key}']`)).toHaveAttribute("data-selected", "true");
      const dataBase64 = (await map.screenshot()).toString("base64");
      const imported = await request.post(`${GATEWAY}/images`, {
        headers: { authorization: `Bearer ${token()}` },
        data: { dataBase64, mimeType: "image/png", altText: `Khảo sát ${city}` },
      });
      expect(imported.ok()).toBe(true);
    }

    const history = await surveyHistory(page, "bố cục bản đồ ảnh", 1, 2);
    const savedRows = (view: Locator) => view.locator("[data-slot=table][data-availability=cached] tbody tr");
    await expect(savedRows(history)).toHaveText([/Vé tàu.*350\.000 ₫/u, /Thuê xe.*250\.000 ₫/u]);

    // This carousel has exactly one stored import. Next can select it again after the map clears it.
    const carousel = history.locator(".cc-carousel");
    const next = carousel.getByRole("button", { name: "Ảnh sau" });
    await history.locator("[data-map-select='hanoi']").tap();
    await expect(carousel.locator("img")).toHaveAttribute("alt", "Khảo sát Hà Nội");
    await history.locator("[data-map-viewport]").press("Escape");
    await expect(carousel.locator("img")).toHaveCount(0);
    await next.press("Enter");
    await expect(carousel).toHaveAttribute("data-carousel-index", "0");
    await expect(next).toBeFocused();
    await expect(next).toBeDisabled();
    await expect(costs(history)).toHaveText([/Vé tàu/u]);

    const { live, viewport } = await openSurvey(page, history);
    const pictures = live.locator(".cc-gallery-select");
    const chosen = live.locator(".cc-gallery-select[aria-pressed='true']");
    await expect(pictures).toHaveCount(2, { timeout: 15_000 });
    await expect(pictures.first()).toHaveAccessibleName("Khảo sát Hà Nội");
    await expect(chosen).toHaveCount(0);
    const posted = () => page.waitForResponse((response) => ACTION_ROUTE.test(response.url()) && response.request().method() === "POST");
    const pick = posted();
    await pictures.last().press("Enter");
    expect((await pick).status()).toBe(200);
    await expect(live.locator("[data-map-select='danang']")).toHaveAttribute("aria-pressed", "true");
    await expect(costs(live)).toHaveText([/Thuê xe/u]);
    await expect(chosen).toHaveAccessibleName("Khảo sát Đà Nẵng");
    await expect(savedRows(live)).toHaveText([/Thuê xe.*250\.000 ₫/u]);
    const clear = posted();
    await viewport.press("Escape");
    expect((await clear).status()).toBe(200);
    await expect(chosen).toHaveCount(0);
    await expect(costs(live)).toHaveCount(2);
    await expect(savedRows(live)).toHaveCount(2);
    const back = posted();
    await live.locator("[data-map-select='hanoi']").tap();
    expect((await back).status()).toBe(200);
    await expect(chosen).toHaveAccessibleName("Khảo sát Hà Nội");

    await page.reload();
    await expect(chosen).toHaveAccessibleName("Khảo sát Hà Nội", { timeout: 30_000 });
    await expect(savedRows(live)).toHaveText([/Vé tàu.*350\.000 ₫/u]);
    await expect(costs(live)).toHaveText([/Vé tàu/u]);
    await expect(live.getByRole("list", { name: "Chưa có tọa độ" })).toContainText("In tài liệu");
    await expect(live.locator("[data-map-shape]")).toHaveCount(2);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await chosen.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("graph-survey-pictures-390.png") });
    await live.getByRole("list", { name: "Chưa có tọa độ" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("graph-survey-costs-390.png") });
  });

  test("a cleared photo stays cleared for a shared city and a carousel can pass a removed import", async ({ page, request }) => {
    const source = await surveyHistory(page);
    const map = source.locator("[data-map-viewport]");
    const headers = { authorization: `Bearer ${token()}` };
    let toRemove = "";
    const photos = [["hanoi", "Hà Nội gần"], ["danang", "Đà Nẵng gần"], ["hanoi", "Hà Nội xa"]] as const;
    await forgetImports(request, photos.map(([, altText]) => altText));
    for (const [key, altText] of photos) {
      await source.locator(`[data-map-select='${key}']`).tap();
      if (altText === "Hà Nội xa") await map.press("-");
      const imported = await request.post(`${GATEWAY}/images`, {
        headers, data: { dataBase64: (await map.screenshot()).toString("base64"), mimeType: "image/png", altText },
      });
      expect(imported.status()).toBe(201);
      if (key === "danang") toRemove = ((await imported.json()) as { image: { url: string } }).image.url;
    }
    const history = await surveyHistory(page, "bố cục bản đồ nhiều ảnh", 0, 3);
    const pressed = history.locator(".cc-gallery-select[aria-pressed='true']");
    await history.getByRole("button", { name: "Hà Nội xa" }).tap();
    await expect(pressed).toHaveAccessibleName("Hà Nội xa");
    const viewport = history.locator("[data-map-viewport]");
    await viewport.press("Escape");
    await expect(pressed).toHaveCount(0);
    await history.locator("[data-map-select='hanoi']").tap();
    await expect(costs(history)).toHaveText([/Vé tàu/u]);
    await expect(pressed).toHaveCount(0);

    await test.step("only a definite refusal restores the last accepted photo for the same city", async () => {
      const { live, pin } = await openSurvey(page, history);
      const chosen = live.locator(".cc-gallery-select[aria-pressed='true']");
      const saved = page.waitForResponse(LIVE_ROUTE);
      const original = page.waitForRequest(ACTION_ROUTE);
      await live.getByRole("button", { name: "Hà Nội xa" }).tap();
      expect((await saved).status()).toBe(200);
      await expect(chosen).toHaveAccessibleName("Hà Nội xa");

      for (const next of ["Hà Nội gần", "Đà Nẵng gần", "clear"]) {
        const pick = await holdNext(page, ACTION_ROUTE);
        const refused = page.waitForResponse(ACTION_ROUTE);
        const refreshed = page.waitForResponse(LIVE_ROUTE);
        try {
          if (next === "clear") {
            await live.locator("[data-map-viewport]").press("Escape");
            await expect(chosen).toHaveCount(0);
          } else {
            await live.getByRole("button", { name: next }).tap();
            await expect(chosen).toHaveAccessibleName(next);
          }
          const press = await pick.started;
          // Another client saves the original picture again, making the pending pick or clear stale.
          const other = await request.post(press.url(), {
            headers,
            data: {
              ...((await original).postDataJSON() as Record<string, unknown>),
              expectedRevision: (press.postDataJSON() as { expectedRevision: number }).expectedRevision,
              invocationId: randomUUID(),
            },
          });
          expect(other.status()).toBe(200);
        } finally {
          pick.release();
        }
        expect((await refused).status()).toBe(409);
        expect((await refreshed).status()).toBe(200);
        await expect(pin.locator("[data-live-notice]")).toBeVisible();
        await expect(chosen).toHaveAccessibleName("Hà Nội xa");
        await expect(costs(live)).toHaveText([/Vé tàu/u]);
      }

      // The next write really lands. Without its reply, the saved city alone cannot confirm either photo.
      await handleNext(page, ACTION_ROUTE, async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort();
      });
      const afterLoss = page.waitForResponse(LIVE_ROUTE);
      await live.getByRole("button", { name: "Hà Nội gần" }).tap();
      expect((await afterLoss).status()).toBe(200);
      await expect(chosen).toHaveCount(0);
      await expect(costs(live)).toHaveText([/Vé tàu/u]);
      await pin.locator("[data-close-live]").tap();
      await expect(pin).toHaveCount(0);
    });

    expect(toRemove).toMatch(/^\/images\//u);
    expect((await request.delete(GATEWAY + toRemove, { headers })).status()).toBe(200);
    await page.reload();
    await expect(history.locator(".cc-gallery-select")).toHaveCount(2, { timeout: 15_000 });
    await history.locator("[data-map-select='danang']").tap();
    const carousel = history.locator(".cc-carousel");
    await expect(carousel).toHaveAttribute("data-carousel-index", "1");
    await expect(carousel.locator("img")).toHaveCount(0);
    const previous = carousel.locator(".cc-carousel-controls button").first();
    await previous.press("Enter");
    await expect(previous).toBeFocused();
    await expect(previous).toBeDisabled();
    await expect(carousel).toHaveAttribute("data-carousel-index", "0");
    await expect(carousel.locator("img")).toHaveAttribute("alt", "Hà Nội gần");
    await expect(costs(history)).toHaveText([/Vé tàu/u]);

    // A live read can replace only the carousel while the gallery still has a different picture.
    const { live, viewport: liveMap } = await openSurvey(page, history);
    const region = live.locator("[data-section-id='pictures-2']");
    const ref = await region.locator("img").getAttribute("data-image-ref");
    if (!ref) throw new Error("no remaining carousel picture");
    const reading = await holdNext(page, LIVE_ROUTE);
    try {
      await liveMap.press("Escape");
      await reading.started;
      const next = region.getByRole("button", { name: "Ảnh sau" });
      await next.focus();
      await expect(next).toBeFocused();
      expect((await request.delete(`${GATEWAY}/images/${ref}`, { headers })).status()).toBe(200);
    } finally {
      reading.release();
    }
    await expect(region).toHaveAttribute("data-availability", "missing");
    await expect(region.locator("summary")).toBeFocused();
    await expect(live.locator(".cc-gallery-select")).toHaveAccessibleName("Hà Nội xa");
  });

  test("clearing a shared city filter also clears the specific station picked on the map", async ({ page }) => {
    const history = await surveyHistory(page, "bố cục bản đồ nhóm");
    const station = history.locator("[data-map-select='station']");
    await station.tap();
    await expect(station).toHaveAttribute("aria-pressed", "true");
    await expect(costs(history)).toHaveText([/Vé tàu/u]);
    const city = history.locator("[data-search-input]");
    await city.fill("hanoi");
    await city.press("Enter");
    await expect(station).toHaveAttribute("aria-pressed", "true");
    await city.clear();
    await city.press("Enter");
    await expect(costs(history)).toHaveCount(2);
    await expect(station).toHaveAttribute("aria-pressed", "false");
    await expect(history.locator("[data-map-shape][data-selected='true']")).toHaveCount(0);
  });

  test("a refresh for the first pick cannot move the keyboard back while the second write is pending", async ({ page }) => {
    const { live, viewport } = await openSurvey(page, await surveyHistory(page));
    const firstRead = await holdNext(page, LIVE_ROUTE);
    await viewport.press("n");
    await firstRead.started;
    const secondWrite = await holdNext(page, ACTION_ROUTE);
    try {
      await viewport.press("n");
      await expect(costs(live)).toHaveText([/Thuê xe/u]);
      firstRead.release();
      await secondWrite.started;
      await expect(live.locator("[data-map-select='danang']")).toHaveAttribute("aria-pressed", "true");
      await expect(costs(live)).toHaveText([/Thuê xe/u]);
      await expect(viewport).toBeFocused();
      await viewport.press("n");
      await expect(costs(live)).toHaveText([/Vé tàu/u]);
    } finally {
      firstRead.release();
      secondWrite.release();
    }
    const finalRead = await page.waitForResponse(LIVE_ROUTE);
    expect((await finalRead.json() as { semanticState: { values: unknown } }).semanticState.values).toEqual({ place: "hanoi" });
  });

  test("a stale pick restores the same saved place and costs without resetting the camera", async ({ page, request }) => {
    const { pin, live, viewport } = await openSurvey(page, await surveyHistory(page));
    const saved = page.waitForResponse(LIVE_ROUTE);
    await viewport.press("n");
    const read = await saved;
    await viewport.press("-");
    const zoom = await viewport.getAttribute("data-map-zoom");
    const pick = await holdNext(page, ACTION_ROUTE);
    const refused = page.waitForResponse(ACTION_ROUTE);
    try {
      await viewport.press("n");
      const press = await pick.started;
      await expect(costs(live)).toHaveText([/Thuê xe/u]);
      // A second client chooses the same saved location again. Only the revision changes.
      const other = await request.post(press.url(), {
        headers: { authorization: `Bearer ${token()}` },
        data: {
          ...(press.postDataJSON() as Record<string, unknown>),
          invocationId: randomUUID(),
          input: { event: "map.select", payload: { selectedId: "hanoi" } },
        },
      });
      expect(other.status()).toBe(200);
      expect((await other.json() as { revision: number }).revision).toBeGreaterThan((await read.json() as { revision: number }).revision);
    } finally {
      pick.release();
    }
    expect((await refused).status()).toBe(409);
    await expect(pin.locator("[data-live-notice]")).toBeVisible();
    await expect(live.locator("[data-map-select='hanoi']")).toHaveAttribute("aria-pressed", "true");
    await expect(costs(live)).toHaveText([/Vé tàu/u]);
    await expect(viewport).toHaveAttribute("data-map-zoom", zoom ?? "");
    await expect(viewport).toBeFocused();
  });
});

test("a graph the node cannot check is refused in the conversation, with the reason, and nothing is drawn", async ({ page }) => {
  test.setTimeout(60_000);
  await openApp(page);
  const before = await page.locator("[data-layout-root]").count();
  await say(page, "bố cục liên kết sai");
  const reply = page.locator("[data-role='assistant']").last();
  await expect(reply).toContainText('names state "chart", which the graph does not declare', { timeout: 20_000 });
  await expect(reply).toContainText("canvas.metrics@1 reads nothing from a graph");
  await expect(page.locator("[data-layout-root]")).toHaveCount(before);
});
