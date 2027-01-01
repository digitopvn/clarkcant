import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Locator, type Page, expect } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * Controls that narrow the rows of a composed surface, as a person uses them: picked, emptied, reloaded and seen from a
 * second screen. What only a browser can say is whether a control and the rows beside it ever tell different stories.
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

const BOOKS = {
  data: { books: { rows: [
    { id: "b1", name: "Số đỏ", genre: "Tiểu thuyết", stars: 5, done: true, pages: 250 },
    { id: "b2", name: "Đất rừng phương Nam", genre: "Tiểu thuyết", stars: 4, done: false, pages: 300 },
    { id: "b3", name: "Tôi thấy hoa vàng", genre: "Truyện dài", stars: 5, done: true, pages: 378 },
    { id: "b4", name: "Nghĩ giàu làm giàu", genre: "Kỹ năng", stars: null, done: false, pages: 400 },
  ] } },
  title: "Sách của tôi",
  state: {
    genre: { type: "string", initial: "" }, stars: { type: "string", initial: "" }, left: { type: "string", initial: "" },
    words: { type: "string", initial: "" }, picked: { type: "string-list", initial: [] },
  },
  tables: [{ key: "books", label: "Sách", columns: [
    { key: "name", label: "Tên sách", type: "text" }, { key: "genre", label: "Thể loại", type: "text" },
    { key: "stars", label: "Số sao", type: "number" }, { key: "done", label: "Đã đọc", type: "boolean" },
    { key: "pages", label: "Số trang", type: "number" },
  ], roles: { label: "name" } }],
  layout: { kind: "stack", children: [
    { kind: "grid", columns: 2, children: [
      { kind: "widget", widget: "canvas.search@1", props: { label: "Tìm sách" }, on: [{ event: "query.change", steps: [{ op: "select-field", key: "words", field: "query" }] }] },
      { kind: "widget", widget: "canvas.choice@1", props: { kind: "select", label: "Thể loại", options: ["Tiểu thuyết", "Truyện dài", "Kỹ năng"].map((value) => ({ value, label: value })) },
        on: [{ event: "choice.change", steps: [{ op: "select-field", key: "genre", field: "value" }] }] },
      { kind: "widget", widget: "canvas.choice@1", props: { kind: "select", label: "Số sao", options: [{ value: "4", label: "4 sao" }, { value: "5", label: "5 sao" }] },
        on: [{ event: "choice.change", steps: [{ op: "select-field", key: "stars", field: "value" }] }] },
      { kind: "widget", widget: "canvas.choice@1", props: { kind: "toggle", label: "Chỉ sách chưa đọc" },
        on: [{ event: "choice.change", steps: [{ op: "map-field", key: "left", field: "value", map: { true: "false", false: "" } }] }] },
    ] },
    { kind: "widget", widget: "canvas.table@1", rows: "books", props: { title: "Danh sách", selection: "multi" },
      on: [{ event: "row.select", steps: [{ op: "select-field", key: "picked", field: "rowIds" }] }],
      feed: [{ op: "query", key: "words" }, { op: "filter-equals", field: "genre", key: "genre" }, { op: "filter-equals", field: "stars", key: "stars" }, { op: "filter-equals", field: "done", key: "left" }] },
    { kind: "widget", widget: "canvas.bar@1", rows: { table: "books", value: "pages" }, props: { title: "Số trang các sách đã chọn" }, feed: [{ op: "filter-equals", field: "id", key: "picked" }] },
  ] },
};

const liveSurface = (page: Page): Locator => page.locator("[data-pin-live]").last().locator("[data-ownership='owner'] [data-surface-composition]");

async function composed(page: Page, books: unknown = BOOKS): Promise<Locator> {
  const before = await page.locator("[data-layout-root]").count();
  const composer = page.locator("[data-composer='true']");
  await composer.fill(`bố cục JSON ${JSON.stringify(books)}`);
  await composer.press("Enter");
  await expect(page.locator("[data-layout-root]"), "the proposal compiled").toHaveCount(before + 1, { timeout: 30_000 });
  await page.locator("[data-open-live]").last().click();
  await expect(liveSurface(page)).toBeVisible({ timeout: 30_000 });
  return liveSurface(page);
}

const names = (surface: Locator) => surface.locator("[data-slot='table'] tbody tr");
const kept = (page: Page) => page.waitForResponse((answer) => answer.request().method() === "POST" && ACTION_ROUTE.test(answer.url()));

test("a control that is emptied shows every row again, here and after a reload", async ({ page }, testInfo) => {
  await openApp(page);
  const live = await composed(page);
  await expect(names(live)).toHaveCount(4);
  const genre = live.getByLabel("Thể loại", { exact: true });
  let answered = kept(page);
  await genre.selectOption("Tiểu thuyết");
  await answered;
  await expect(names(live)).toHaveCount(2);
  answered = kept(page);
  await genre.selectOption({ index: 0 });
  await answered;
  await expect(names(live)).toHaveCount(4);

  // A number and a yes or no are chosen by the words a choice carries.
  await live.getByLabel("Số sao", { exact: true }).selectOption("5");
  await expect(names(live)).toHaveCount(2);
  await live.getByLabel("Số sao", { exact: true }).selectOption({ index: 0 });
  answered = kept(page);
  await live.getByLabel("Chỉ sách chưa đọc").click();
  await expect(names(live)).toHaveCount(2);
  await expect(names(live).first()).toContainText("Đất rừng phương Nam");
  await answered;
  await page.reload();
  if (await page.locator("[data-pin-live]").count() === 0) await page.locator("[data-open-live]").last().click();
  // The page that went away held the view; the one that replaced it can be used at once.
  await expect(liveSurface(page)).toBeVisible({ timeout: 15_000 });
  await expect(names(liveSurface(page))).toHaveCount(2);
  // The switch says what the table does: it is still on.
  await expect(liveSurface(page).getByLabel("Chỉ sách chưa đọc")).toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath("filters-390.png"), fullPage: false });
});

test("a control emptied in the message a surface was made in shows every row again", async ({ page }) => {
  await openApp(page);
  const before = await page.locator("[data-layout-root]").count();
  const composer = page.locator("[data-composer='true']");
  await composer.fill(`bố cục JSON ${JSON.stringify(BOOKS)}`);
  await composer.press("Enter");
  await expect(page.locator("[data-layout-root]")).toHaveCount(before + 1, { timeout: 30_000 });
  const written = page.locator("[data-surface-composition]").last();
  const genre = written.getByLabel("Thể loại", { exact: true });
  await expect(names(written)).toHaveCount(4);
  await genre.selectOption("Tiểu thuyết");
  await expect(names(written)).toHaveCount(2);
  await genre.selectOption({ index: 0 });
  await expect(genre).toHaveValue("");
  await expect(names(written)).toHaveCount(4);
});

test("a filter changed on one screen is what the control on the other screen shows", async ({ page, context }) => {
  await openApp(page);
  const live = await composed(page);
  const conversation = await page.evaluate(() => window.sessionStorage.getItem("cc_conversation"));
  const other = await context.newPage();
  await other.setViewportSize({ width: 390, height: 844 });
  await openApp(other);
  await other.evaluate((id) => window.sessionStorage.setItem("cc_conversation", id as string), conversation);
  await other.reload();
  if (await other.locator("[data-pin-live]").count() === 0) await other.locator("[data-open-live]").last().click();
  const second = other.locator("[data-pin-live]").last().locator("[data-ownership='elsewhere'] [data-surface-composition]");
  await expect(names(second)).toHaveCount(4, { timeout: 30_000 });

  await live.getByLabel("Thể loại", { exact: true }).selectOption("Kỹ năng");
  await expect(names(second)).toHaveCount(1, { timeout: 15_000 });
  await expect(second.getByLabel("Thể loại", { exact: true })).toHaveValue("Kỹ năng");
  await live.getByLabel("Thể loại", { exact: true }).selectOption({ index: 0 });
  await expect(names(second)).toHaveCount(4, { timeout: 15_000 });
  await expect(second.getByLabel("Thể loại", { exact: true })).toHaveValue("");

  await live.getByLabel("Tìm sách").fill("rừng");
  await expect(names(second)).toHaveCount(1, { timeout: 15_000 });
  await expect(second.getByLabel("Tìm sách")).toHaveValue("rừng");
});

test("a pick longer than other parts can follow is said, not dropped in silence", async ({ page }) => {
  const genres = ["Tiểu thuyết", "Truyện dài", "Kỹ năng"];
  // Every value a control offers has to be in some row, or the layout does not compile.
  const rows = Array.from({ length: 51 }, (_, index) => ({ id: `m${String(index)}`, name: `Sách ${String(index)}`, genre: genres[index % 3], stars: 4 + (index % 2), done: index % 2 === 0, pages: 100 + index }));
  const many = structuredClone(BOOKS) as { data: { books: { rows: unknown[] } }; layout: { children: { widget?: string; props?: Record<string, unknown> }[] } };
  many.data.books.rows = rows;
  const table = many.layout.children.find((part) => part.widget === "canvas.table@1")!;
  table.props = { ...table.props, pageSize: 100 };
  await openApp(page);
  const live = await composed(page, many);
  await expect(names(live)).toHaveCount(51);

  await live.locator("[data-table-select-page]").check();
  await expect(live.locator("[data-pick-overfull]")).toBeVisible();

  await live.locator("[data-table-select-row='m0']").uncheck();
  await expect(live.locator("[data-pick-overfull]")).toHaveCount(0);
});
