import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import type { SavedToolFile } from "@clarkcant/contracts";

import { savedToolDigest } from "../../../packages/core/src/installed-saved-tools.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { FIRST_QUOTE_TRACES, SECOND_QUOTE_CSV, SECOND_ZONES_CSV, quoteMiniApp } from "../../../apps/runtime/src/test-support/quote-mini-app.ts";
import { FIRST_PROJECT_TRACES, SECOND_PROJECT_CSV, surveyMiniApp } from "../../../apps/runtime/src/test-support/survey-mini-app.ts";
import { closePageAfterEach } from "./close-page.ts";
import { type OwnNode, startOwnNode } from "./own-node.ts";

/**
 * A mini-app kept as a tool and used again for another client, in a browser and against real nodes.
 *
 * The first client's survey is in Vietnamese and in đồng; the second client's data has other column names in another
 * order, in English and in euros. Each client has a node of its own, started from the real entry point, and the only thing
 * that passes from one to the other is the file a person exports. What was carried over is then looked for in everything
 * the second node keeps. The layout is proposed by the fixture model, not by a real one.
 */

test.setTimeout(180_000);

/** Rows of the second client, none of which may travel in a file either. */
const SECOND_PROJECT_TRACES = ["Hotel Aurora", "Train 131", "Van rental", "Porto depot", "Braga plant", "1,240.50", "1240.5", "-8.611", "41.149"];

const nodes: OwnNode[] = [];
async function start(label: string, language: "vi" | "en"): Promise<OwnNode> {
  const node = await startOwnNode(label);
  nodes.push(node);
  const answer = await fetch(`${node.origin}/preferences/experience.language`, {
    method: "PUT", headers: { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" }, body: JSON.stringify({ value: language }),
  });
  expect(answer.status).toBe(200);
  return node;
}
test.afterEach(async () => {
  await Promise.all(nodes.splice(0).map((node) => node.stop()));
});
closePageAfterEach();

async function open(page: Page, node: OwnNode, language: "vi" | "en"): Promise<void> {
  await page.addInitScript((locale) => {
    localStorage.setItem("cc_onboarded", "1");
    localStorage.setItem("cc.locale", locale);
  }, language);
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
}

async function say(page: Page, text: string): Promise<void> {
  const composer = page.locator("[data-composer='true']");
  await composer.fill(text);
  await composer.press("Enter");
}

const button = (page: Page, name: string): Locator => page.locator(`[data-saved-tool-button="${name}"]`).first();
const note = (page: Page): Locator => page.locator("[data-saved-tool-note]");
const field = (page: Page, input: string, key: string): Locator => page.locator(`[data-saved-tool-input="${input}"] [data-saved-tool-field="${key}"]`);

/** The survey in the first client's conversation, saved as a tool through the button under it. */
async function saveSurvey(page: Page): Promise<void> {
  await say(page, `bố cục JSON ${JSON.stringify(surveyMiniApp)}`);
  await page.locator("[data-save-as-tool]").last().click({ timeout: 40_000 });
  await expect(page.locator("[data-saved-tool-save]")).toBeVisible();
  await expect(page.locator("[data-saved-tool-heading]")).toBeFocused();
  await button(page, "save").click();
  await expect(note(page)).toBeVisible();
}

async function exportTool(page: Page): Promise<{ name: string; text: string }> {
  const [download] = await Promise.all([page.waitForEvent("download"), button(page, "export").click()]);
  return { name: download.suggestedFilename(), text: readFileSync(await download.path(), "utf8") };
}

/** Everything the node keeps: every row of its database as text, and every other file in its directory as bytes. */
function kept(node: OwnNode): string {
  const text: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.name.endsWith(".sqlite")) {
        const db = new DatabaseSync(path, { readOnly: true });
        for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%'").all() as { name: string }[]) {
          text.push(JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()));
        }
        db.close();
      } else if (entry.isFile()) text.push(readFileSync(path).toString("utf8"));
    }
  };
  visit(node.dataDir);
  return text.join("\n");
}
/** How many rows every table of the node holds, but for the saved tools themselves: messages, runs, effects, widgets, all of it. */
function rowsOutsideTools(node: OwnNode): Record<string, number> {
  const rows: Record<string, number> = {};
  for (const file of readdirSync(node.dataDir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".sqlite"))) {
    const db = new DatabaseSync(join(node.dataDir, file), { readOnly: true });
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'saved_tool%' AND name NOT LIKE '%fts%'").all() as { name: string }[]) {
      rows[`${file}:${name}`] = (db.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n;
    }
    db.close();
  }
  return rows;
}
const tracesIn = (text: string, traces: readonly string[]): string[] => traces.filter((trace) => text.includes(trace));

/** Reaches a control with Tab alone, as somebody without a pointer does. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 150; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the control");
}
async function pressKey(page: Page, target: Locator, key = "Enter"): Promise<void> {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

test("a replacement currency needs its own conversion even with the same column names", async ({ page }) => {
  const node = await start("rates", "en");
  await open(page, node, "en");
  await saveSurvey(page);
  await button(page, "use").click();
  const box = page.locator("[data-saved-tool-data] textarea");
  const csv = "Date,Amount,Site code,Expense item,Site name,Longitude,Latitude\n2027-02-10,€12,porto,Hotel,Porto depot,-8.611,41.149";
  await box.fill(csv);
  await button(page, "match").click();
  const place = field(page, "data-2", "place");
  await place.getByRole("combobox").selectOption("Site code");
  await expect(place.locator("[data-saved-tool-issue]")).toHaveCount(0);
  const cost = field(page, "data-2", "cost");
  const unit = cost.locator('[data-saved-tool-unit-choice="cost"]');
  await unit.locator("select").selectOption("rate");
  await unit.locator("input").fill("27000");
  await button(page, "rate").click();
  await expect(cost).toContainText("324,000");
  await expect(page.locator('[data-saved-tool-readiness="ready"]')).toBeVisible();
  await expect(button(page, "open")).toBeEnabled();
  await box.fill(csv.replace("€12", "$12"));
  await button(page, "match").click();
  await expect(cost.locator('[data-saved-tool-issue="unit-conflict"]')).toContainText("USD");
  await expect(unit.locator("select")).toHaveValue("");
  await expect(cost).not.toContainText("324,000");
  await expect(button(page, "open")).toHaveAttribute("aria-disabled", "true");
});

test("switching tables retires the old conversion and blank-row controls until the latest preview arrives", async ({ page }) => {
  const node = await start("switch rates", "en");
  await open(page, node, "en");
  await saveSurvey(page);
  await button(page, "use").click();
  await button(page, "add-table").click();
  const boxes = page.locator("[data-saved-tool-data] textarea");
  const csv = [
    "Date,Amount,Site code,Expense item,Site name,Longitude,Latitude",
    "2027-02-10,€12,porto,Hotel,Porto depot,-8.611,41.149",
    "2027-02-11,,braga,Train,Braga plant,-8.429,41.545",
  ].join("\n");
  await boxes.first().fill(csv);
  await boxes.last().fill(csv.replace("€12", "$12"));
  await button(page, "match").click();
  const expenses = page.locator('[data-saved-tool-input="data-2"]');
  const source = expenses.locator(".cc-saved-tool-source-choice select");
  if (await source.inputValue() !== "data-1") await source.selectOption("data-1");
  const cost = field(page, "data-2", "cost");
  const conflict = cost.locator('[data-saved-tool-issue="unit-conflict"]');
  const unit = cost.locator('[data-saved-tool-unit-choice="cost"]');
  const skip = expenses.getByRole("checkbox");
  await expect(conflict).toContainText("EUR");
  await expect(skip).toBeVisible();
  await unit.locator("select").selectOption("rate");
  await unit.locator("input").fill("27000");
  await expect(button(page, "rate")).toBeEnabled();

  // Keep all three real requests in flight, including a return to the previously displayed table.
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const previews = "**/saved-tools/*/preview";
  await page.route(previews, async (route) => {
    await pending;
    await route.continue();
  });
  try {
    for (const sourceId of ["data-2", "data-1", "data-2"]) {
      const sent = page.waitForRequest(previews);
      await source.selectOption(sourceId);
      await sent;
      await expect(source).toHaveValue(sourceId);
      await expect(button(page, "rate")).toHaveCount(0);
      await expect(skip).toHaveCount(0);
      await expect(expenses.locator("[data-saved-tool-field]")).toHaveCount(0);
      await expect(button(page, "open")).toHaveAttribute("aria-disabled", "true");
    }
  } finally {
    release();
  }
  await expect(conflict).toContainText("USD");
  await expect(unit.locator("select")).toHaveValue("");
  await expect(skip).not.toBeChecked();
  await expect(cost).not.toContainText("324,000");
  await expect(button(page, "open")).toHaveAttribute("aria-disabled", "true");
  await page.unroute(previews);
});

test("a survey made for one client is opened for another by keyboard, with its columns matched, its currency asked about and nothing of the first client carried over", async ({ page, browser }, testInfo) => {
  const first = await start("first client", "vi");
  await open(page, first, "vi");
  await saveSurvey(page);
  await expect(page.locator("[data-saved-tools] h3")).toHaveText("Khảo sát hiện trường");
  await page.screenshot({ path: testInfo.outputPath("saved.png") });
  const file = await exportTool(page);
  await expect(note(page)).toContainText(file.name);
  expect(tracesIn(file.text, FIRST_PROJECT_TRACES)).toEqual([]);
  expect(tracesIn(file.text, [first.localToken, first.dataDir, "conv_", "principal", "/tmp/"])).toEqual([]);
  // Closing goes back to the button the tool was saved with.
  await page.locator("[data-widget-library-close]").click();
  await expect(page.locator("[data-save-as-tool]").last()).toBeFocused();

  const second = await start("second client", "en");
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const other = await context.newPage();
  await open(other, second, "en");
  await tabTo(other, other.locator("[data-composer='true']"));
  await other.keyboard.type("/tools");
  await other.keyboard.press("Enter");
  const library = other.getByRole("dialog", { name: "Saved tools" });
  await expect(library.locator("[data-saved-tools-empty]")).toBeVisible();

  const chooseFile = async (name: string, content: { name: string; text: string }): Promise<void> => {
    const [chooser] = await Promise.all([other.waitForEvent("filechooser"), pressKey(other, button(other, name))]);
    await chooser.setFiles({ name: content.name, mimeType: "application/octet-stream", buffer: Buffer.from(content.text) });
    // Reading the file takes a moment, and until its text is here there is nothing to press "match" for.
    if (name === "data") await expect(library.locator("[data-saved-tool-data] textarea")).toHaveValue(content.text);
  };
  await chooseFile("import", file);
  await expect(other.locator('[data-saved-tool-import="ok"]')).toContainText("In this file: “Khảo sát hiện trường”");
  await other.screenshot({ path: testInfo.outputPath("import.png") });
  await pressKey(other, button(other, "import-confirm"));
  await expect(note(other)).toHaveText("Imported “Khảo sát hiện trường”. It has no data and no permission yet.");
  await expect(library.locator("[data-saved-tool-needs]")).toContainText("It asks for no permission.");

  await pressKey(other, button(other, "use"));
  await expect(library.getByRole("heading", { name: "Give “Khảo sát hiện trường” data" })).toBeFocused();
  await chooseFile("data", { name: "porto.csv", text: SECOND_PROJECT_CSV });
  await pressKey(other, button(other, "match"));
  const cost = field(other, "data-2", "cost");
  await expect(cost).toHaveAttribute("data-saved-tool-column", "Amount (EUR)");
  await expect(cost.locator('[data-saved-tool-issue="unit-conflict"]')).toHaveText(
    "The tool uses VND and this column is in EUR. The numbers are not converted for you.",
  );
  await expect(button(other, "open")).toHaveAttribute("aria-disabled", "true");
  await other.screenshot({ path: testInfo.outputPath("conflict.png"), fullPage: true });
  // Pressing it anyway opens nothing.
  await pressKey(other, button(other, "open"));
  await expect(library).toBeVisible();

  // Three things wait for the person, and each is one press away: two columns could be the name of a place, two its code,
  // and the currency is another one. Nothing was picked for them.
  const waiting = library.locator('[data-saved-tool-fit] [data-saved-tool-button="go-to-field"]');
  await expect(waiting).toHaveCount(3);
  await expect(field(other, "data-1", "label").locator('[data-saved-tool-issue="several"]')).toHaveText(
    "These columns fit equally well: Expense item, Site name. Choose one, or choose to use none.",
  );
  const answer = async (input: string, key: string, column: string): Promise<void> => {
    const row = field(other, input, key);
    await other.locator("[data-saved-tool-heading]").focus();
    await pressKey(other, waiting.first());
    await expect(row.getByRole("combobox")).toBeFocused();
    await other.keyboard.type(column);
    await expect(row).toHaveAttribute("data-saved-tool-column", column);
    await expect(row).toContainText("your choice");
    await expect(row.getByRole("combobox")).toBeFocused();
  };
  await answer("data-1", "label", "Site name");
  await answer("data-2", "place", "Site code");
  await expect(waiting).toHaveCount(1);
  await tabTo(other, other.locator('[data-saved-tool-unit-choice="cost"] select'));
  await other.keyboard.press("ArrowDown");
  await expect(library.locator('[data-saved-tool-readiness="ready"]')).toBeVisible();
  await other.screenshot({ path: testInfo.outputPath("ready.png"), fullPage: true });

  await tabTo(other, library.getByLabel("Variant name"));
  await other.keyboard.press("ControlOrMeta+A");
  await other.keyboard.type("Porto survey");
  await other.keyboard.press("Enter");
  await expect(note(other)).toContainText("Saved the variant “Porto survey”. The original tool did not change");
  await expect(library.getByText("Variant of “Khảo sát hiện trường”")).toBeVisible();
  await expect(cost).toHaveCount(0);

  // The variant knows the columns and the currency, so the same table needs no question, and opening is one press.
  await pressKey(other, button(other, "use"));
  await chooseFile("data", { name: "porto.csv", text: SECOND_PROJECT_CSV });
  await pressKey(other, button(other, "match"));
  await expect(library.locator('[data-saved-tool-readiness="ready"]')).toBeVisible();
  await expect(library.locator("[data-saved-tool-issue]")).toHaveCount(0);
  await pressKey(other, button(other, "open"));
  await expect(library).toBeHidden();
  const view = other.locator("[data-layout-root]").last();
  await expect(view).toBeVisible();
  await expect(view).toContainText("Hotel Aurora");
  await expect(view).toContainText("Porto depot");
  await expect(view).toContainText("EUR");
  await expect(view).not.toContainText("₫");
  await view.scrollIntoViewIfNeeded();
  await other.screenshot({ path: testInfo.outputPath("opened.png"), fullPage: true });

  const everything = kept(second);
  expect(tracesIn(everything, SECOND_PROJECT_TRACES)).not.toEqual([]);
  expect(tracesIn(everything, [...FIRST_PROJECT_TRACES, first.localToken, first.dataDir])).toEqual([]);

  // What leaves again holds neither client's rows, and the first tool is still the one that was imported.
  await say(other, "/tools porto survey");
  await expect(library.getByRole("heading", { name: "Porto survey" })).toBeVisible();
  const variant = await exportTool(other);
  expect(tracesIn(variant.text, [...FIRST_PROJECT_TRACES, ...SECOND_PROJECT_TRACES, "porto.csv", second.localToken])).toEqual([]);
  await library.getByRole("button", { name: "Back to saved tools" }).click();
  await library.locator("[data-saved-tool-open]", { hasText: "Khảo sát hiện trường" }).last().click();
  // The words that describe it follow the second node's language; the tool itself is what the first node wrote.
  const toolOf = (text: string): unknown => {
    const { name, title, inputs, composition, fills, options, components } = (JSON.parse(text) as SavedToolFile).tool;
    return { name, title, inputs, composition, fills, options, components };
  };
  expect(toolOf((await exportTool(other)).text)).toEqual(toolOf(file.text));
  await context.close();
});

test("tables a person changed are kept as a tool, and opened on another client's rows they can still be changed, totalled and taken back", async ({ page, browser }, testInfo) => {
  const first = await start("first client", "vi");
  await open(page, first, "vi");
  await say(page, `bố cục JSON ${JSON.stringify(quoteMiniApp)}`);
  const surfaceOf = async (shown: Page): Promise<Locator> => {
    await shown.locator("[data-open-live]").last().click({ timeout: 40_000 });
    const surface = shown.locator("[data-pin-live]").last().locator("[data-ownership='owner'] [data-surface-composition]");
    await expect(surface).toBeVisible({ timeout: 30_000 });
    return surface;
  };
  const type = async (surface: Locator, cell: string, value: string): Promise<void> => {
    const target = surface.locator(`[data-cell="${cell}"]`);
    await target.locator(".cc-cell-value").press("Enter");
    await target.locator("input").fill(value);
    await target.locator("input").press("Enter");
    await expect(target.locator("input")).toHaveCount(0);
  };
  const total = (surface: Locator): Locator => surface.locator('[data-details-item="Tổng cộng"]');
  const own = await surfaceOf(page);
  await expect(total(own)).toContainText("2.732.500");
  await type(own, "r1.item", "Tiệc nhà Trang");
  await type(own, "r1.price", "777000");
  await expect(total(own)).toContainText("4.313.500");
  await page.locator("[data-close-live]").last().click();

  await page.locator("[data-save-as-tool]").last().click();
  // Two of the options are what the rows hold, so each is kept only because the person says so.
  const repeats = page.locator("[data-saved-tool-repeats] [data-saved-tool-word]");
  await expect(repeats).toHaveCount(2);
  for (const word of await repeats.all()) await word.getByRole("checkbox").check();
  await page.screenshot({ path: testInfo.outputPath("save-tables.png"), fullPage: true });
  await button(page, "save").click();
  await expect(note(page)).toBeVisible();
  const file = await exportTool(page);
  expect(tracesIn(file.text, [...FIRST_QUOTE_TRACES, first.localToken, first.dataDir])).toEqual([]);

  const second = await start("second client", "vi");
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const other = await context.newPage();
  await open(other, second, "vi");
  await say(other, "/tools");
  const pick = async (press: Locator, name: string, text: string): Promise<void> => {
    const [chooser] = await Promise.all([other.waitForEvent("filechooser"), press.click()]);
    await chooser.setFiles({ name, mimeType: "application/octet-stream", buffer: Buffer.from(text) });
  };
  await pick(button(other, "import"), file.name, file.text);
  await button(other, "import-confirm").click();
  await button(other, "use").click();
  const source = other.locator("[data-saved-tool-source]");
  await button(other, "add-table").click();
  await pick(source.first().locator('[data-saved-tool-button="data"]'), "bao-gia-moi.csv", SECOND_QUOTE_CSV);
  // Every column fits, and still the tool cannot open: two rows go by one name. That is said in the person's language.
  await pick(source.last().locator('[data-saved-tool-button="data"]'), "phi-giao-trung.csv", "Mã kho,Tên kho,Phí (VND)\nq1,Kho Một,1000\nq1,Kho Hai,2000");
  await button(other, "match").click();
  const reasons = other.locator("[data-saved-tool-reasons]");
  await expect(reasons).toContainText("có hai dòng cùng tên “q1”");
  await expect(other.locator("[data-saved-tool-data]")).not.toContainText("two rows");
  await expect(other.locator('[data-saved-tool-readiness="open"]')).toContainText("Chưa có gì được mở");
  await reasons.scrollIntoViewIfNeeded();
  await other.screenshot({ path: testInfo.outputPath("cannot-open.png") });
  await pick(source.last().locator('[data-saved-tool-button="data"]'), "phi-giao.csv", SECOND_ZONES_CSV);
  await expect(source.last().locator("textarea")).toHaveValue(SECOND_ZONES_CSV);
  // The answer is slow, so the choices below are made on the mapping of the files before this one. They are about the
  // new files all the same, and the tool still opens.
  await other.route("**/saved-tools/*/preview", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await route.continue();
  });
  await button(other, "match").click();
  await expect(field(other, "data-1", "item")).toHaveAttribute("data-saved-tool-column", "Món hàng");
  await expect(field(other, "data-1", "quantity")).toHaveAttribute("data-saved-tool-column", "SL");
  await expect(field(other, "data-2", "fee")).toHaveAttribute("data-saved-tool-column", "Phí (VND)");
  // A choice made while two files are given is about the file it was made in.
  await field(other, "data-2", "name").getByRole("combobox").selectOption("Mã kho");
  await expect(field(other, "data-2", "name")).toHaveAttribute("data-saved-tool-column", "Mã kho");
  await expect(field(other, "data-2", "name")).toContainText("bạn chọn");
  await field(other, "data-2", "name").getByRole("combobox").selectOption("Tên kho");
  await expect(field(other, "data-2", "name")).toHaveAttribute("data-saved-tool-column", "Tên kho");
  await expect(other.locator('[data-saved-tool-readiness="ready"]')).toBeVisible();
  await other.unroute("**/saved-tools/*/preview");
  await other.screenshot({ path: testInfo.outputPath("match-tables.png"), fullPage: true });
  await button(other, "open").click();
  await expect(other.locator("[data-saved-tool-data]")).toHaveCount(0);

  const surface = await surfaceOf(other);
  // 4 × 120.000 + 20.000 and 10 × 80.000 + 20.000; the cancelled line costs nothing.
  await expect(total(surface)).toContainText("1.320.000");
  await expect(surface.locator('[data-cell="r1.item"]')).toContainText("Bàn tròn");
  await type(surface, "r1.quantity", "5");
  await expect(total(surface)).toContainText("1.440.000");
  await expect(surface.locator('[data-cell="r1.cost"]')).toContainText("620.000");
  await other.screenshot({ path: testInfo.outputPath("changed-tables.png"), fullPage: true });
  await surface.locator("[data-composition-undo]").click();
  await expect(total(surface)).toContainText("1.320.000");
  await expect(surface.locator('[data-cell="r1.quantity"]')).toContainText("4");
  expect(tracesIn(kept(second), [...FIRST_QUOTE_TRACES, first.localToken, first.dataDir])).toEqual([]);
  await context.close();
});

test("“save this as a tool” is about the mini-app that is open or chosen, whether it is typed, spoken or pressed", async ({ page }) => {
  const node = await start("this one", "vi");
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, node, "vi");
  await say(page, `bố cục JSON ${JSON.stringify(surveyMiniApp)}`);
  await expect(page.locator("[data-save-as-tool]")).toHaveCount(1, { timeout: 40_000 });
  await page.locator("[data-put-on-canvas^='widget:']").last().click();
  const onCanvas = page.locator("[data-canvas-item]");
  await expect(onCanvas).toHaveCount(1);
  await page.keyboard.press("Control+Shift+Backslash");
  await expect(page.locator("[data-canvas='true']")).toHaveAttribute("data-place", "beside");
  await say(page, `bố cục JSON ${JSON.stringify(quoteMiniApp)}`);
  await expect(page.locator("[data-save-as-tool]").last()).toBeVisible({ timeout: 40_000 });

  /** What the form is about, then out of it with nothing saved. */
  const asked = async (): Promise<string> => {
    await expect(page.locator("[data-saved-tool-save]")).toBeVisible({ timeout: 20_000 });
    const name = await page.locator("[data-saved-tool-name]").inputValue();
    await button(page, "cancel").click();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-saved-tool-save]")).toHaveCount(0);
    return name;
  };
  // Nothing is chosen: the newest, as before.
  await say(page, "lưu cái này thành công cụ");
  expect(await asked()).toBe(quoteMiniApp.title);

  // Chosen on the canvas, the older one is "this".
  await onCanvas.locator(".cc-canvas-title").click();
  await expect(page.locator("[data-canvas-chrome='outline']")).toHaveCount(1);
  await say(page, "lưu cái này thành công cụ");
  expect(await asked()).toBe(surveyMiniApp.title);
  await say(page, "/tools save");
  expect(await asked()).toBe(surveyMiniApp.title);
  // A press is about the one it is under, whatever else is chosen.
  await page.locator("[data-save-as-tool]").last().click();
  expect(await asked()).toBe(quoteMiniApp.title);

  // Open on its own, said aloud.
  await page.locator("[data-canvas-focus]").first().click();
  await expect(page.locator("[data-canvas-item][data-presented]")).toBeVisible();
  await fetch(`${node.origin}/voice-fixture/words`, { method: "POST", headers: { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" }, body: JSON.stringify({ words: "lưu cái này thành công cụ" }) });
  await page.locator('[data-voice-open="true"]').click();
  expect(await asked()).toBe(surveyMiniApp.title);
});

test("“save this as a tool” is about what the canvas shows, not about a mini-app open in the chat it covers", async ({ page }) => {
  const node = await start("covered", "vi");
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, node, "vi");
  await say(page, `bố cục JSON ${JSON.stringify(quoteMiniApp)}`);
  await expect(page.locator("[data-save-as-tool]")).toHaveCount(1, { timeout: 40_000 });
  const put = page.locator("[data-put-on-canvas^='widget:']").last();
  const quote = String(await put.getAttribute("data-put-on-canvas"));
  await put.click();
  const onCanvas = page.locator("[data-canvas-item]");
  await expect(onCanvas).toHaveCount(1);
  // Back to the chat, where it stands open.
  await page.locator("[data-canvas-more]").first().click();
  await page.locator("[data-menu-entry='chat']").click();
  await expect(page.locator("[data-pin-live]")).toBeVisible();
  await say(page, `bố cục JSON ${JSON.stringify(surveyMiniApp)}`);
  await expect(put).not.toHaveAttribute("data-put-on-canvas", quote, { timeout: 40_000 });
  await put.click();
  await expect(onCanvas).toHaveCount(2);
  await expect(page.locator("[data-canvas='true']")).toHaveAttribute("data-place", "instead");

  await onCanvas.filter({ hasText: surveyMiniApp.title }).locator(".cc-canvas-title").first().click();
  await expect(page.locator("[data-canvas-chrome='outline']")).toHaveCount(1);
  await say(page, "lưu cái này thành công cụ");
  await expect(page.locator("[data-saved-tool-save]")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("[data-saved-tool-name]")).toHaveValue(surveyMiniApp.title);
});

test("a tool is changed, compared and restored after the node restarts, then opened in a new conversation from the widget library", async ({ page }, testInfo) => {
  const node = await start("one client", "vi");
  await open(page, node, "vi");
  await saveSurvey(page);
  await button(page, "edit").click();
  await page.locator("[data-saved-tool-edit]").getByLabel("Tên", { exact: true }).fill("Khảo sát kho");
  await page.screenshot({ path: testInfo.outputPath("edit.png") });
  await button(page, "save-edit").click();
  await expect(note(page)).toHaveText("Đã lưu thành phiên bản 2.");
  await expect(page.locator("[data-saved-tools] h3")).toHaveText("Khảo sát kho");

  await node.restart();
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  // By way of the widget library, whose first filter it is.
  await page.locator("[data-composer='true']").waitFor();
  await say(page, "mở thư viện widget");
  await page.locator("[data-saved-tools-facet]").click();
  await page.locator("[data-saved-tool-open]").click();
  await page.locator("[data-saved-tool-history] > summary").click();
  await page.locator('[data-saved-tool-history-version="1"] [data-saved-tool-button="compare"]').click();
  await expect(page.locator('[data-saved-tool-change="name"]')).toHaveText("Tên: “Khảo sát hiện trường” thành “Khảo sát kho”");
  await page.locator("[data-saved-tool-diff]").scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("history.png") });
  const before = rowsOutsideTools(node);
  expect(before[Object.keys(before).find((name) => name.endsWith(":messages")) ?? ""]).toBeGreaterThan(0);
  await page.locator('[data-saved-tool-history-version="1"] [data-saved-tool-button="restore"]').click();
  await expect(note(page)).toHaveText("Đã đưa nội dung phiên bản 1 trở lại thành phiên bản 3.");
  await button(page, "undo").click();
  await expect(page.locator("[data-saved-tools] h3")).toHaveText("Khảo sát kho");
  // Going back and forth between versions changes the tool alone: nothing is said, run or sent again.
  expect(rowsOutsideTools(node)).toEqual(before);

  // Deleting is taken back where it was done, and the keyboard is on the button that takes it back.
  await button(page, "delete").click();
  await expect(button(page, "undelete")).toBeFocused();
  await expect(page.locator("[data-saved-tools-empty]")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-saved-tool-open]")).toHaveCount(1);

  // Two tools whose names both hold what was asked for: neither opens, and the person says which.
  await page.locator("[data-saved-tool-open]").click();
  await button(page, "clone").click();
  await expect(page.locator("[data-saved-tools] h3")).toHaveText("Khảo sát kho (bản sao)");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-widget-library]")).toBeHidden();
  await say(page, "mở công cụ khảo sát");
  const question = page.getByRole("heading", { name: "Bạn muốn mở công cụ nào cho “khảo sát”?" });
  await expect(question).toBeFocused();
  await expect(page.locator("[data-saved-tool-open]")).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("which-one.png"), animations: "disabled" });
  await page.locator("[data-saved-tool-open]", { hasText: "bản sao" }).click();
  await expect(page.locator("[data-saved-tools] h3")).toHaveText("Khảo sát kho (bản sao)");
  await page.locator("[data-widget-library-back]").click();
  await page.locator("[data-widget-library-search]").fill("BAN SAO");
  await expect(page.locator("[data-saved-tool-open]")).toHaveCount(1);
  await page.locator("[data-widget-library-search]").fill("hoá đơn");
  await expect(page.locator("[data-saved-tools-no-match]")).toBeVisible();
  await page.locator("[data-widget-library-close]").click();

  // Another client on the same node: a new conversation, which starts from the data given to it and from nothing else.
  await say(page, "/new");
  await expect(page.locator("[data-layout-root]")).toHaveCount(0);
  await say(page, "/tools khảo sát kho");
  await button(page, "use").click();
  const box = page.locator("[data-saved-tool-data] textarea");
  await box.fill(SECOND_PROJECT_CSV);
  // Escape in the box leaves the box, and what was pasted stays.
  await box.press("Escape");
  await expect(box).toHaveValue(SECOND_PROJECT_CSV);
  await button(page, "match").click();
  await field(page, "data-1", "label").getByRole("combobox").selectOption("Site name");
  await field(page, "data-2", "place").getByRole("combobox").selectOption("Site code");
  const conflict = page.locator('[data-saved-tool-unit-choice="cost"]');
  await conflict.locator("select").selectOption("rate");
  await expect(button(page, "open")).toHaveAttribute("aria-disabled", "true");
  await conflict.getByLabel("1 EUR bằng bao nhiêu VND?").fill("27000");
  await button(page, "rate").click();
  await expect(page.locator('[data-saved-tool-readiness="ready"]')).toBeVisible();
  await expect(field(page, "data-2", "cost")).toContainText("1,240.50 → 33.493.500");
  await page.screenshot({ path: testInfo.outputPath("rate.png"), fullPage: true });
  await button(page, "open").click();
  const view = page.locator("[data-layout-root]").last();
  await expect(view).toContainText("Hotel Aurora");
  await expect(view).toContainText("₫");
  const conversation = await page.evaluate(() => sessionStorage.getItem("cc_conversation"));
  const timeline = await fetch(`${node.origin}/conversations/${String(conversation)}/timeline`, { headers: { authorization: `Bearer ${node.localToken}` } });
  expect(timeline.status).toBe(200);
  const shown = await timeline.text();
  expect(shown).toContain("Porto depot");
  expect(tracesIn(shown, FIRST_PROJECT_TRACES)).toEqual([]);
});

test("a title typed while another screen took a part out is saved on the part it was typed for", async ({ page }) => {
  const node = await start("one client", "vi");
  await open(page, node, "vi");
  await saveSurvey(page);
  const toolId = await page.locator("[data-saved-tool]").getAttribute("data-saved-tool");
  await button(page, "edit").click();
  await page.locator("[data-saved-tool-words] summary").click();
  const title = (section: number): Locator => page.locator(`[data-saved-tool-word="/composition/sections/${String(section)}/props/title"] input`);
  await title(3).fill("Từng ngày");
  const headers = { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" };
  const elsewhere = await fetch(`${node.origin}/saved-tools/${toolId ?? ""}/versions`, { method: "POST", headers, body: JSON.stringify({ expectedVersion: 1, leaveOut: ["map-1"] }) });
  expect(elsewhere.status, await elsewhere.text()).toBe(200);
  await button(page, "save-edit").click();
  await expect(page.locator("[data-saved-tool-error]")).toContainText("Chưa ghi gì cả");
  await expect(title(2)).toHaveValue("Từng ngày");
  await expect(title(1)).toHaveValue("Chi phí khảo sát");
  await button(page, "save-edit").click();
  await expect(note(page)).toHaveText("Đã lưu thành phiên bản 3.");
  const { recipe } = (await (await fetch(`${node.origin}/saved-tools/${toolId ?? ""}`, { headers })).json()) as { recipe: { composition: { sections: { props: { title?: string; label?: string } }[] } } };
  expect(recipe.composition.sections.map(({ props }) => props.title ?? props.label)).toEqual(["Địa điểm", "Chi phí khảo sát", "Từng ngày"]);
});

test("files that were changed, are too large or come from a newer version import nothing, and a tool with a missing part goes on without it or with another one on a phone", async ({ page }, testInfo) => {
  const node = await start("one client", "en");
  await open(page, node, "en");
  await saveSurvey(page);
  const file = JSON.parse((await exportTool(page)).text) as SavedToolFile;
  await page.setViewportSize({ width: 320, height: 720 });
  await page.locator("[data-widget-library-back]").click();

  const pick = async (text: string): Promise<Locator> => {
    await page.locator('[data-saved-tool-file="import"]').setInputFiles({ name: "tool.json", mimeType: "application/json", buffer: Buffer.from(text) });
    return page.locator("[data-saved-tool-import]");
  };
  const requests: string[] = [];
  page.on("request", (request) => { if (!request.url().startsWith(node.origin)) requests.push(request.url()); });
  const changed = await pick(JSON.stringify({ ...file, tool: { ...file.tool, name: "Khảo sát khác" } }));
  await expect(changed.locator('[data-saved-tool-refused="changed"]')).toContainText("was changed after it was exported");
  await expect((await pick("x".repeat(600_000))).locator('[data-saved-tool-refused="too-large"]')).toBeVisible();
  await expect((await pick("{ not a tool")).locator('[data-saved-tool-refused="not-json"]')).toBeVisible();
  const script = { ...file.tool, name: "<img src=https://example.test/a.png onerror=alert(1)>" };
  await expect(await pick(JSON.stringify({ ...file, tool: script, digest: savedToolDigest(script) }))).toHaveAttribute("data-saved-tool-import", "unsafe");
  await page.screenshot({ path: testInfo.outputPath("unsafe-phone.png") });
  const newer = await pick(JSON.stringify({ ...file, schemaVersion: 9 }));
  await expect(newer).toHaveAttribute("data-saved-tool-import", "newer-version");
  await expect(newer).toContainText("written by a newer version of Clark");
  await expect(button(page, "import-confirm")).toHaveCount(0);
  await expect(page.locator("[data-saved-tool-open]")).toHaveCount(1);
  expect(requests).toEqual([]);

  // The same tool drawn with a chart this node does not have, as after its package was removed or withdrawn.
  const gone = JSON.parse(JSON.stringify(file.tool).replaceAll("canvas.bar@1", "canvas.gone@1")) as SavedToolFile["tool"];
  await expect(await pick(JSON.stringify({ ...file, tool: gone, digest: savedToolDigest(gone) }))).toHaveAttribute("data-saved-tool-import", "ok");
  await button(page, "import-confirm").click();
  await expect(page.locator('[data-saved-tool-status="needs-replacement"]')).toBeVisible();
  await expect(page.locator("[data-saved-tool-missing-part]")).toContainText("canvas.gone@1");
  await expect(button(page, "use")).toHaveCount(0);
  await expect(button(page, "replace")).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator("[data-saved-tool-still-works]")).toContainText("Still works: ");
  await expect(page.locator("[data-saved-tool-still-works]")).not.toContainText("Chi phí theo ngày");
  await page.locator("[data-saved-tool-missing]").scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("missing-phone.png") });
  const choices = page.locator("[data-saved-tool-missing-part] select");
  // Without the part, what is left can be used at once. The part comes back with an undo.
  await choices.selectOption({ label: "Leave this part out of the tool" });
  await button(page, "replace").click();
  await expect(note(page)).toHaveText("Saved as version 2.");
  await expect(button(page, "use")).toBeVisible();
  await expect(page.locator("[data-saved-tool-missing]")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("left-out-phone.png") });
  await page.locator("[data-saved-tool-history] > summary").click();
  await button(page, "undo").click();
  await expect(page.locator('[data-saved-tool-status="needs-replacement"]')).toBeVisible();
  // A stand-in goes by the name the widget library gives it in the reader's language, not by its id.
  await choices.selectOption({ label: "Use Bar chart instead" });
  await button(page, "replace").click();
  await expect(note(page)).toHaveText("Saved as version 4.");
  await button(page, "use").click();
  await page.locator("[data-saved-tool-data] textarea").fill(SECOND_PROJECT_CSV);
  await button(page, "match").click();
  await expect(field(page, "data-2", "cost").locator('[data-saved-tool-issue="unit-conflict"]')).toBeVisible();
  await field(page, "data-2", "cost").scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("match-phone.png") });
  const overflow = await page.evaluate(() => {
    const body = document.querySelector(".cc-widget-library-body");
    return [document.documentElement.scrollWidth - document.documentElement.clientWidth, body === null ? -1 : body.scrollWidth - body.clientWidth];
  });
  expect(overflow).toEqual([0, 0]);
});

test("the file that finishes reading last cannot replace a later paste or file choice", async ({ page }) => {
  const node = await start("slow files", "vi");
  await open(page, node, "vi");
  await saveSurvey(page);
  await page.locator("[data-widget-library-close]").click();
  await say(page, "/tools khảo sát");
  await button(page, "use").click();
  const file = page.locator("[data-saved-tool-file='data']");
  const box = page.locator("[data-saved-tool-data] textarea");
  // Delay the bytes of the first file until after the next edit. Both files use the browser's own reader.
  const pickSlow = () => file.evaluate((input: HTMLInputElement) => {
    const slow = new File(["name,note\nOld,First"], "first.csv");
    const release = new Promise<void>((resolve) => window.addEventListener("finish-file", () => resolve(), { once: true }));
    const read = slow.arrayBuffer.bind(slow);
    slow.arrayBuffer = async () => {
      const contents = await read();
      await release;
      return contents;
    };
    const files = new DataTransfer();
    files.items.add(slow);
    input.files = files.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const finish = () => page.evaluate(async () => {
    window.dispatchEvent(new Event("finish-file"));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await pickSlow();
  await box.fill(SECOND_PROJECT_CSV);
  await finish();
  await expect(box).toHaveValue(SECOND_PROJECT_CSV);
  await pickSlow();
  await file.setInputFiles({ name: "second.csv", mimeType: "text/csv", buffer: Buffer.from("name,note\nNew,Second") });
  await expect(box).toHaveValue("name,note\nNew,Second");
  await finish();
  await expect(box).toHaveValue("name,note\nNew,Second");
  await expect(page.locator("[data-saved-tool-source] label").first()).toContainText("second.csv");
});

test("data pasted past what a tool reads at once is all kept, and is not read until it fits", async ({ page }) => {
  const node = await start("one client", "vi");
  await open(page, node, "vi");
  await saveSurvey(page);
  await page.locator("[data-widget-library-close]").click();
  await say(page, "/tools khảo sát");
  await button(page, "use").click();
  const box = page.locator("[data-saved-tool-data] textarea");
  // Few long lines: a browser takes minutes to insert tens of thousands of short ones.
  const table = `name,note\n${`Porto depot,${"x".repeat(20_000)}\n`.repeat(27)}`;
  await box.fill(table);

  await expect.poll(async () => (await box.inputValue()).length).toBe(table.length);
  await expect(box).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("[data-saved-tool-too-long]")).toContainText("524.288");
  await expect(button(page, "match")).toHaveAttribute("aria-disabled", "true");

  await box.fill(SECOND_PROJECT_CSV);
  await expect(page.locator("[data-saved-tool-too-long]")).toHaveCount(0);
  await expect(button(page, "match")).not.toHaveAttribute("aria-disabled", "true");
});

/** A view whose code and diagram carry their own content, beside a table whose rows are asked for again. */
const releaseMiniApp = {
  title: "Release",
  data: { builds: { columns: ["build", "minutes"], rows: [{ build: "a1", minutes: 4 }, { build: "a2", minutes: 6 }] } },
  layout: { kind: "stack", children: [
    { kind: "widget", widget: "canvas.table@1", props: { datasetRef: "builds" } },
    { kind: "widget", widget: "canvas.code@1", props: { title: "Setup", language: "sh", code: "pnpm install --kept-setup" } },
    { kind: "widget", widget: "canvas.diagram@1", props: { title: "Flow", nodes: [{ id: "a", label: "Unkept step" }, { id: "b", label: "Ship" }], edges: [{ from: "a", to: "b" }] } },
  ] },
};

test("a part with its own content goes with a tool only when the person keeps it, and never into its file", async ({ page }, testInfo) => {
  const node = await start("own content", "en");
  await open(page, node, "en");
  await say(page, `bố cục JSON ${JSON.stringify(releaseMiniApp)}`);
  await page.locator("[data-save-as-tool]").last().click({ timeout: 40_000 });
  const form = page.locator("[data-saved-tool-save]");
  await expect(form.locator("[data-saved-tool-content]")).toHaveCount(2);
  const setup = form.getByRole("checkbox", { name: "Keep “Setup” with what it shows now" });
  await expect(setup).not.toBeChecked();
  await setup.check();
  await expect(form.locator("[data-saved-tool-content]").first()).toContainText("--kept-setup");
  await page.screenshot({ path: testInfo.outputPath("keep.png"), fullPage: true });
  await button(page, "save").click();
  await expect(note(page)).toBeVisible();
  await expect(page.locator("[data-saved-tool-kept-content]")).toBeVisible();
  const file = await exportTool(page);
  expect(tracesIn(file.text, ["--kept-setup", "Unkept step", "Setup"])).toEqual([]);

  await button(page, "use").click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "data").click()]);
  const next = "build,minutes\nb1,9";
  await chooser.setFiles({ name: "next.csv", mimeType: "text/csv", buffer: Buffer.from(next) });
  await expect(page.locator("[data-saved-tool-data] textarea")).toHaveValue(next);
  await button(page, "match").click();
  await expect(page.locator('[data-saved-tool-readiness="ready"]')).toBeVisible();
  await button(page, "open").click();
  await page.locator("[data-widget-library-close]").click({ timeout: 2_000 }).catch(() => undefined);
  const opened = page.locator("[data-surface-composition]").last();
  await expect(opened).toContainText("--kept-setup", { timeout: 30_000 });
  await expect(opened).toContainText("b1");
  await expect(opened).not.toContainText("Unkept step");
  await page.screenshot({ path: testInfo.outputPath("opened.png"), fullPage: true });
});

/** A view whose cards carry what they show, so a tool made from it fills them from the data it is given. */
const statusMiniApp = {
  title: "Build report",
  layout: { kind: "stack", children: [
    { kind: "widget", widget: "canvas.status@1", props: { title: "Build", label: "Passing", tone: "success", detail: "All checks green" } },
    { kind: "widget", widget: "canvas.details@1", props: { title: "Owner", items: [{ label: "Lead", value: "Ann" }] } },
    { kind: "widget", widget: "canvas.progress@1", props: { title: "Coverage", label: "Lines", value: 61, max: 100 } },
    { kind: "widget", widget: "canvas.timeline@1", props: { title: "Events", entries: [{ id: "a", at: "2026-12-01", title: "Kickoff" }] } },
  ] },
};

test("cards filled from the person's data say so, not that Clark stated them", async ({ page }, testInfo) => {
  const node = await start("own data", "en");
  await open(page, node, "en");
  await say(page, `bố cục JSON ${JSON.stringify(statusMiniApp)}`);
  await page.locator("[data-save-as-tool]").last().click({ timeout: 40_000 });
  await button(page, "save").click();
  await expect(note(page)).toBeVisible();
  // What Clark drew is still said to be Clark's.
  const drawn = page.locator("[data-surface-composition]").first();
  await expect(drawn.locator("[data-status-stated-at]").first()).toContainText("As Clark stated");

  await button(page, "use").click();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), button(page, "data").click()]);
  const next = "label,detail,value,max,at,title\nFailing,Two checks red,44,90,2026-12-20,Release";
  await chooser.setFiles({ name: "next.csv", mimeType: "text/csv", buffer: Buffer.from(next) });
  await expect(page.locator("[data-saved-tool-data] textarea")).toHaveValue(next);
  await button(page, "match").click();
  await page.screenshot({ path: testInfo.outputPath("match.png"), fullPage: true });
  await expect(page.locator('[data-saved-tool-readiness="ready"]')).toBeVisible();
  await button(page, "open").click();
  await page.locator("[data-widget-library-close]").click({ timeout: 2_000 }).catch(() => undefined);
  const opened = page.locator("[data-surface-composition]").last();
  await expect(opened).toContainText("Two checks red", { timeout: 30_000 });
  await expect(opened).toContainText("Release");
  // The status, the progress and the timeline are the person's file now; only the details never named a source.
  await expect(opened.locator("[data-status-given]")).toHaveText(["From your data", "From your data", "From your data"]);
  await expect(opened).not.toContainText("As Clark stated");
  await opened.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("opened.png") });
  await page.reload();
  await expect(page.locator("[data-surface-composition]").last().locator("[data-status-given]")).toHaveCount(3, { timeout: 30_000 });
});

test("a tool published as a package is offered after install, added by one press, and is then the person's own", async ({ page }) => {
  const workspace = mkdtempSync(join(tmpdir(), "clark-tool-journey-"));
  const directory = process.env["CC_DIRECTORY_INDEX"];
  try {
    // The author's side, with the real command line: an exported file becomes a package and its directory entry.
    const root = join(workspace, "site-survey");
    const exported = join(import.meta.dirname, "..", "..", "..", "packages", "widget-cli", "test", "fixtures", "site-survey.clark-tool.json");
    const clark = (...args: string[]): void => {
      execFileSync(process.execPath, [join(import.meta.dirname, "..", "..", "..", "packages", "widget-cli", "src", "main.ts"), "widget", ...args], { stdio: "pipe" });
    };
    clark("init", root, "--from-tool", exported);
    clark("publish", root, "--source", "local");
    const entry = JSON.parse(readFileSync(join(root, "dist", "directory-entry.json"), "utf8")) as { packageId: string; version: string; digest: string };
    const index = join(workspace, "directory.json");
    writeFileSync(index, JSON.stringify([entry]));

    // The other person's node, which lists that directory.
    process.env["CC_DIRECTORY_INDEX"] = index;
    const node = await start("Khách hàng cài gói", "en");
    const headers = { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" };
    const installed = await fetch(`${node.origin}/packages/install`, {
      method: "POST", headers, body: JSON.stringify({ packageId: entry.packageId, version: entry.version, localDigest: entry.digest }),
    });
    expect(installed.ok, await installed.text()).toBe(true);

    await open(page, node, "en");
    await say(page, "/tools");
    const library = page.getByRole("dialog", { name: "Saved tools" });
    await expect(library.locator("[data-saved-tools-empty]")).toBeVisible();
    const offers = library.locator("[data-saved-tool-offers]");
    await expect(offers.getByRole("heading", { name: "From your packages" })).toBeVisible();
    await expect(offers).toContainText("Khảo sát hiện trường");
    await pressKey(page, offers.getByRole("button", { name: "Add “Khảo sát hiện trường”" }));
    await expect(library.getByRole("heading", { name: "Khảo sát hiện trường" })).toBeVisible();

    await library.getByRole("button", { name: "Back to saved tools" }).click();
    await expect(library.locator("[data-saved-tool-open]")).toHaveCount(1);
    await expect(library.locator("[data-saved-tool-offer]")).toHaveCount(0);
  } finally {
    if (directory === undefined) delete process.env["CC_DIRECTORY_INDEX"];
    else process.env["CC_DIRECTORY_INDEX"] = directory;
    await removeTestDirectory(workspace);
  }
});
