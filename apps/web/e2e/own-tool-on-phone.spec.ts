import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { closePageAfterEach } from "./close-page.ts";
import { type OwnNode, startOwnNode } from "./own-node.ts";

/**
 * A tool one person makes up out of two lists, changes, keeps, and opens again on a phone with other lists.
 *
 * The phone's lists name their columns in other words, write days first and money the European way in another currency,
 * and carry no ids. The fixture model proposes the layout; every value below comes from the real node.
 */

test.setTimeout(180_000);

const BUDGET = {
  title: "Chi tiêu nhà mình",
  data: {
    spent: { rows: [
      { id: "s1", what: "Gạo", kind: "Ăn uống", day: "2026-12-02", amount: 200000 },
      { id: "s2", what: "Vé xe", kind: "Đi lại", day: "2026-12-05", amount: 90000 },
      { id: "s3", what: "Tiệc cuối tuần", kind: "Ăn uống", day: "2026-12-06", amount: 450000 },
    ] },
    kinds: { rows: [{ id: "k1", kind: "Ăn uống", limit: 500000 }, { id: "k2", kind: "Đi lại", limit: 300000 }] },
  },
  state: { kind: { type: "string", initial: "" } },
  tables: [
    { key: "kinds", label: "Hạng mục", columns: [
      { key: "kind", label: "Hạng mục", type: "text" }, { key: "limit", label: "Mức tối đa", type: "number", unit: "đ" },
      { key: "used", label: "Đã chi", type: "number", unit: "đ", calculate: { total: "sum", of: "amount", from: "spent", matching: { theirs: "kind", mine: "kind" } } },
      { key: "left", label: "Còn lại", type: "number", unit: "đ", calculate: { op: "subtract", args: [{ field: "limit" }, { field: "used" }] } },
    ], roles: { label: "kind" } },
    { key: "spent", label: "Khoản chi", columns: [
      { key: "what", label: "Khoản", type: "text" }, { key: "kind", label: "Thuộc hạng mục", type: "text" },
      { key: "day", label: "Ngày", type: "date" }, { key: "amount", label: "Số tiền", type: "number", unit: "đ" },
    ], roles: { label: "what" }, totals: [{ label: "Tổng chi", total: "sum", of: "amount" }] },
  ],
  layout: { kind: "stack", children: [
    { kind: "widget", widget: "canvas.details@1", rows: "spent", props: { title: "Tổng" } },
    { kind: "widget", widget: "canvas.table@1", rows: { table: "kinds", fields: ["kind", "limit", "used", "left"] }, props: { title: "Theo hạng mục" } },
    { kind: "widget", widget: "canvas.bar@1", rows: { table: "spent", value: "amount", group: "kind" }, props: { title: "Tiền theo hạng mục" } },
    { kind: "widget", widget: "canvas.search@1", props: { label: "Tìm khoản chi" }, on: [{ event: "query.change", steps: [{ op: "select-field", key: "kind", field: "query" }] }] },
    { kind: "widget", widget: "canvas.table@1", rows: { table: "spent", fields: ["what", "kind", "day", "amount"] }, props: { title: "Từng khoản" }, feed: [{ op: "query", key: "kind" }] },
  ] },
};

const nodes: OwnNode[] = [];
test.afterEach(async () => {
  await Promise.all(nodes.splice(0).map((node) => node.stop()));
});
closePageAfterEach();

async function open(page: Page, node: OwnNode): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("cc_onboarded", "1");
    localStorage.setItem("cc.locale", "vi");
  });
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
}
async function say(page: Page, text: string): Promise<void> {
  await page.locator("[data-composer='true']").fill(text);
  await page.locator("[data-composer='true']").press("Enter");
}
async function live(page: Page): Promise<Locator> {
  await page.locator("[data-open-live]").last().click({ timeout: 40_000 });
  const surface = page.locator("[data-pin-live]").last().locator("[data-ownership='owner'] [data-surface-composition]");
  await expect(surface).toBeVisible({ timeout: 30_000 });
  return surface;
}
const button = (page: Page, name: string): Locator => page.locator(`[data-saved-tool-button="${name}"]`).first();
const total = (surface: Locator): Locator => surface.locator('[data-details-item="Tổng chi"]');

test("a tool made up from two lists is changed, kept, and used on a phone with other lists", async ({ page, browser }, testInfo) => {
  const node = await startOwnNode("budget");
  nodes.push(node);
  await open(page, node);
  await say(page, `bố cục JSON ${JSON.stringify(BUDGET)}`);
  const surface = await live(page);
  await expect(total(surface)).toContainText("740.000");

  const amount = surface.locator('[data-cell="s2.amount"]');
  await amount.locator(".cc-cell-value").press("Enter");
  await amount.locator("input").fill("350000");
  await amount.locator("input").press("Enter");
  await expect(total(surface)).toContainText("1.000.000");
  await expect(surface.locator('[data-cell="k2.left"]')).toContainText("-50.000");
  await surface.locator("[data-composition-undo]").click();
  await expect(total(surface)).toContainText("740.000");
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await expect(total(page.locator("[data-pin-live]"))).toContainText("740.000", { timeout: 30_000 });
  // The view came back by itself, so asking for it again leads to it.
  await page.locator("[data-open-live]").last().click();
  await expect(page.locator("[data-pin-live] [data-close-live]")).toBeFocused();
  await expect(page.getByText("already pinned")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("desktop.png"), fullPage: true });
  await page.locator("[data-close-live]").last().click();

  await page.locator("[data-save-as-tool]").last().click();
  await expect(page.locator("[data-saved-tool-save]")).toBeVisible();
  for (const word of await page.locator("[data-saved-tool-repeats] [data-saved-tool-word]").all()) await word.getByRole("checkbox").check();
  await button(page, "save").click();
  await expect(page.locator("[data-saved-tool-note]")).toBeVisible();

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "dark" });
  const phone = await context.newPage();
  await open(phone, node);
  await say(phone, "/tools");
  await phone.locator("[data-saved-tool-open]", { hasText: "Chi tiêu nhà mình" }).click();
  await button(phone, "use").click();
  const pick = async (press: Locator, name: string, text: string): Promise<void> => {
    const [chooser] = await Promise.all([phone.waitForEvent("filechooser"), press.click()]);
    await chooser.setFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
  };
  const source = phone.locator("[data-saved-tool-source]");
  await button(phone, "add-table").click();
  await pick(source.first().locator('[data-saved-tool-button="data"]'), "ngan-sach.csv", "Nhóm;Trần chi\nPhòng ở;1.500,00 €\nĂn uống;400,50 €\n");
  await pick(source.last().locator('[data-saved-tool-button="data"]'), "chuyen-di.csv",
    "Nội dung;Nhóm;Ngày chi;Tiền\nKhách sạn;Phòng ở;25/12/2026;1.234,56 €\nPhở;Ăn uống;26/12/2026;12,50 €\nCà phê;Ăn uống;27/12/2026;4,00 €\n");
  await expect(source.last().locator("textarea")).toHaveValue(/Cà phê/u);
  await button(phone, "match").click();
  await expect(phone.locator("[data-saved-tool-mapping]")).toBeVisible();
  const input = (name: string): Locator => phone.locator("[data-saved-tool-input]", { has: phone.getByRole("heading", { name, exact: true }) });
  await input("Hạng mục").locator(".cc-saved-tool-source-choice select").selectOption({ label: "ngan-sach.csv" });
  await input("Khoản chi").locator(".cc-saved-tool-source-choice select").selectOption({ label: "chuyen-di.csv" });
  // Nothing is converted: each amount stays as written, in the currency it was written in.
  await expect(input("Hạng mục").locator("[data-saved-tool-unit-choice] select")).toBeVisible();
  for (const name of ["Hạng mục", "Khoản chi"]) await input(name).locator("[data-saved-tool-unit-choice] select").selectOption({ label: "Giữ nguyên số, ghi là EUR" });
  await expect(input("Khoản chi")).toContainText("Mã dòng");
  await input("Khoản chi").scrollIntoViewIfNeeded();
  await phone.screenshot({ path: testInfo.outputPath("phone-match.png") });
  await expect(phone.locator('[data-saved-tool-readiness="ready"]')).toBeVisible();
  await button(phone, "open").click();

  const opened = await live(phone);
  await expect(total(opened)).toContainText("1.251,06");
  await expect(total(opened)).toContainText("EUR");
  await expect(opened).toContainText("265,44");
  await expect(opened).toContainText("384");
  await expect(opened).not.toContainText("Gạo");
  expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await phone.screenshot({ path: testInfo.outputPath("phone-top.png") });
  await opened.locator("[data-slot='table']").last().scrollIntoViewIfNeeded();
  await phone.screenshot({ path: testInfo.outputPath("phone-table.png") });
  await opened.getByLabel("Tìm khoản chi").fill("ăn uống");
  await expect(opened).not.toContainText("Khách sạn");
  await expect(opened.getByText("Phở")).toBeVisible();
  await context.close();
});
