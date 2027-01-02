import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type FrameLocator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { closePageAfterEach } from "./close-page.ts";
import { type OwnNode, startOwnNode } from "./own-node.ts";

/**
 * The document editor and the spreadsheet as things the person makes, each in the package's own frame against a real
 * node of the journey's own: Clark comments, rewrites and fills through the actions the host bound to the instance, the
 * person keeps or undoes, what was written comes back after a reload, and the library lists one card for each.
 *
 * Clark's side is the fixture model. It works from what the host read from the widget, so a change that lands on the
 * paragraph or column the person selected shows that the selection reached the model.
 */

test.setTimeout(180_000);

const DIRECTORY = join(import.meta.dirname, "fixtures", "directory.json");
const PARAGRAPH = "Bản beta 0.9 sẽ được phát hành";

let node: OwnNode;
test.beforeEach(async () => {
  node = await startOwnNode("artifact-docs", { CC_DIRECTORY_INDEX: DIRECTORY });
});
test.afterEach(async () => {
  await node.stop();
});
closePageAfterEach();

const composer = (page: Page) => page.locator("[data-composer='true']");
const frameOf = (page: Page): FrameLocator => page.frameLocator("[data-pin-live] [data-widget-frame] iframe");
const libraryItems = (page: Page) => page.locator("[data-artifact-library] [data-library-item]");

async function say(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function install(packageId: string): Promise<void> {
  const directory = JSON.parse(readFileSync(DIRECTORY, "utf8")) as { packageId: string; version: string; digest: string }[];
  const entry = directory.find((candidate) => candidate.packageId === packageId);
  expect(entry, `${packageId} is in the directory fixture`).toBeDefined();
  const answer = await fetch(`${node.origin}/packages/install`, {
    method: "POST",
    headers: { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" },
    body: JSON.stringify({ packageId, version: entry?.version, localDigest: entry?.digest }),
  });
  expect(answer.status).toBe(200);
}

async function open(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("cc_onboarded", "1");
    localStorage.setItem("cc.locale", "vi");
  });
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
}

/** Opens the newest widget's live view, unless a reload already brought it back. */
async function openLive(page: Page): Promise<void> {
  if ((await page.locator("[data-pin-live]").count()) === 0) await page.locator("[data-open-live]").last().click();
  await expect(page.locator("[data-pin-live] [data-widget-frame][data-frame-status='ready']")).toBeVisible({ timeout: 20_000 });
}

async function reload(page: Page): Promise<void> {
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await openLive(page);
}

/** Resolves once the node holds a description from the widget that says `part`, which is what Clark then reads. */
function described(page: Page, part: string): Promise<unknown> {
  return page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith("/semantic") &&
      (response.request().postData() ?? "").includes(part) &&
      response.ok(),
    { timeout: 30_000 },
  );
}

/** The lines of a PDF's text layer, read through the map it gives from codes to characters. */
function textLayer(pdf: Buffer): string {
  const source = pdf.toString("latin1");
  const characters = new Map<string, string>();
  for (const block of source.matchAll(/beginbfchar\n([\s\S]*?)\nendbfchar/g)) {
    for (const [, code, units] of (block[1] ?? "").matchAll(/<([0-9A-F]{4})> <([0-9A-F]+)>/g)) {
      characters.set(code!, String.fromCharCode(...(units!.match(/.{4}/g) ?? []).map((unit) => Number.parseInt(unit, 16))));
    }
  }
  return [...source.matchAll(/<([0-9A-F]+)> Tj/g)]
    .map((line) => (line[1]?.match(/.{4}/g) ?? []).map((code) => characters.get(code) ?? "?").join(""))
    .join("\n");
}

test("a document: Clark comments and rewrites a passage, Undo restores it, and it is saved as one library card", async ({ page }) => {
  await install("com.clarkcant.reference.text-editor");
  await open(page);
  await say(page, "đặt tài liệu mẫu");
  await expect(page.locator("[data-open-live]").last()).toBeVisible({ timeout: 30_000 });
  await openLive(page);

  const doc = frameOf(page);
  await expect(doc.locator("[data-doc-save='saved']")).toBeVisible({ timeout: 20_000 });
  const paragraph = doc.locator("[data-block]").filter({ hasText: PARAGRAPH });
  const selected = described(page, '"currentBlock":"b5"');
  await paragraph.click();
  await selected;

  await say(page, "bình luận đoạn này");
  await expect(doc.locator("[data-comment]")).toHaveCount(1, { timeout: 30_000 });

  await say(page, "rút gọn đoạn này");
  await expect(doc.locator("[data-doc-change]")).toBeVisible({ timeout: 30_000 });
  await expect(doc.locator("[data-doc-before]")).toContainText(PARAGRAPH);
  // The comment was written against the old words, and says so while they are replaced.
  await expect(doc.locator("[data-anchor='stale']")).toHaveCount(1);

  await doc.locator("[data-doc-undo-change]").click();
  await expect(doc.locator("[data-doc-change]")).toHaveCount(0);
  await expect(doc.locator("[data-anchor='stale']")).toHaveCount(0);
  await expect(paragraph).toBeVisible();

  await doc.locator("[data-doc-add]").click();
  await doc.locator("[data-doc-source]").fill("Ghi chú **thêm** bằng tay.");
  await doc.locator("[data-doc-done]").click();
  await expect(doc.locator("[data-doc-save='saved']")).toBeVisible({ timeout: 20_000 });

  await reload(page);
  await expect(doc.locator("[data-block]").filter({ hasText: "Ghi chú thêm bằng tay." })).toBeVisible({ timeout: 20_000 });
  await expect(doc.locator("[data-comment]")).toHaveCount(1);

  // A sheet the person picks goes in as a table that says where it came from, and can be drawn as a chart.
  await doc.locator("[data-doc-insert-sheet]").click();
  const pick = page.locator("[data-artifact-prompt='pick']");
  await expect(pick).toBeVisible();
  await pick.locator("input[type='file']").setInputFiles({
    name: "chi-phí.csv",
    mimeType: "text/csv",
    buffer: Buffer.from('Nhà cung cấp,Chi phí\nGemini,"412,60"\nDeepSeek,"96,30"\n'),
  });
  await expect(doc.locator("table").filter({ hasText: "DeepSeek" })).toBeVisible({ timeout: 20_000 });
  await expect(doc.locator("[data-block]").filter({ hasText: "Chép từ “chi-phí.csv”" })).toBeVisible();
  await doc.locator("[data-block]").filter({ hasText: "DeepSeek" }).focus();
  await doc.locator("[data-doc-chart-toggle]").press("Enter");
  await expect(doc.locator("[data-doc-chart]")).toContainText("412,60");

  // Exporting goes through the host's Save As, which a browser answers with its own download.
  const exportedAs = async (kind: "md" | "pdf" | "docx"): Promise<{ name: string; bytes: Buffer }> => {
    await doc.locator("[data-doc-export]").click();
    await doc.locator(`[data-doc-export-${kind}]`).click();
    const prompt = page.locator("[data-artifact-prompt='export']");
    await expect(prompt).toBeVisible({ timeout: 20_000 });
    const download = page.waitForEvent("download");
    const answered = page.waitForResponse((response) => response.url().endsWith("/export") && response.request().method() === "POST");
    await prompt.locator("[data-artifact-save]").click();
    const saved = await download;
    // The name is read from what the node sent: a machine without a UTF-8 locale has Chromium call an accented one "download".
    const disposition = (await answered).headers()["content-disposition"] ?? "";
    await expect(prompt).toHaveCount(0);
    return { name: decodeURIComponent(/filename\*=UTF-8''([^;]+)/u.exec(disposition)?.[1] ?? ""), bytes: readFileSync(await saved.path()) };
  };
  const markdown = (await exportedAs("md")).bytes.toString("utf8");
  expect(markdown).toContain("# Kế hoạch ra mắt beta 0.9");
  expect(markdown).toContain("Ghi chú **thêm** bằng tay.");
  expect(markdown).toContain("```chart");

  const pdf = await exportedAs("pdf");
  expect(pdf.name).toMatch(/\.pdf$/);
  expect(pdf.bytes.subarray(0, 5).toString()).toBe("%PDF-");
  const words = textLayer(pdf.bytes);
  expect(words).toContain("Kế hoạch ra mắt beta 0.9");
  expect(words).toContain("Ghi chú thêm bằng tay.");
  expect(words).toContain("412,60");

  const word = await exportedAs("docx");
  expect(word.name).toMatch(/\.docx$/);
  // Its parts are stored as they are, so the text is in the file as written, beside the chart's picture.
  expect(word.bytes.includes(Buffer.from("Ghi chú "))).toBe(true);
  expect(word.bytes.includes(Buffer.from("Nhà cung cấp"))).toBe(true);
  expect(word.bytes.includes(Buffer.from("word/media/chart1.png"))).toBe(true);

  // Each version is a file of its own on the node; the library shows the document, not its versions.
  await page.locator("[data-pin-live] [data-close-live]").click();
  await expect(page.locator("[data-pin-live]")).toHaveCount(0);
  await say(page, "/library");
  await expect(libraryItems(page)).toHaveCount(1, { timeout: 20_000 });
  await expect(libraryItems(page).first()).toHaveAttribute("data-library-kind", "document");
  await expect(libraryItems(page).first()).toContainText("Kế hoạch ra mắt beta 0.9");

  // The card goes to where the document is in the conversation, and it opens as it was left.
  await libraryItems(page).first().click();
  await expect(page.locator("[data-artifact-library]")).toBeHidden();
  await expect(page.locator("[data-widget-instance]").last()).toBeInViewport();
  await openLive(page);
  await expect(doc.locator("[data-block]").filter({ hasText: "Ghi chú thêm bằng tay." })).toBeVisible({ timeout: 20_000 });

  // From another conversation the card goes back to the one holding the document, and pins nothing there.
  await page.locator("[data-pin-live] [data-close-live]").click();
  await expect(page.locator("[data-pin-id]")).toHaveCount(0);
  await say(page, "/new");
  await expect(page.locator("[data-widget-instance]")).toHaveCount(0, { timeout: 20_000 });
  await say(page, "/library");
  await libraryItems(page).first().click();
  await expect(page.locator("[data-artifact-library]")).toBeHidden();
  await expect(page.locator("[data-widget-instance]").first()).toBeInViewport({ timeout: 20_000 });
  await expect(page.locator("[data-open-live]").first()).toBeVisible();
  await expect(page.locator("[data-pin-id]")).toHaveCount(0);
});

test("a document: a sheet that would not fit is refused, and nothing at the end is lost", async ({ page }) => {
  await install("com.clarkcant.reference.text-editor");
  await open(page);
  await say(page, "đặt tài liệu mẫu");
  await expect(page.locator("[data-open-live]").last()).toBeVisible({ timeout: 30_000 });
  await openLive(page);
  const doc = frameOf(page);
  await expect(doc.locator("[data-doc-save='saved']")).toBeVisible({ timeout: 20_000 });

  const pick = page.locator("[data-artifact-prompt='pick']");
  const choose = async (button: string, name: string, mimeType: string, content: string): Promise<void> => {
    await doc.locator(button).click();
    await expect(pick).toBeVisible();
    await pick.locator("input[type='file']").setInputFiles({ name, mimeType, buffer: Buffer.from(content) });
  };
  // One block short of the most a document holds; a sheet goes in as two, its table and where it came from.
  const paragraphs = Array.from({ length: 598 }, (_, at) => `Đoạn ${String(at + 1)}.`);
  await choose("[data-doc-open]", "dài.md", "text/markdown", [...paragraphs, "Đoạn cuối."].join("\n\n"));
  await expect(doc.locator("[data-block]")).toHaveCount(599, { timeout: 30_000 });
  await choose("[data-doc-insert-sheet]", "chi-phí.csv", "text/csv", "Nhà cung cấp,Chi phí\nGemini,412\n");

  await expect(doc.locator("[data-doc-status='refused']")).toContainText("600", { timeout: 20_000 });
  await expect(doc.locator("[data-block]")).toHaveCount(599);
  await expect(doc.locator("[data-block]").last()).toContainText("Đoạn cuối.");
});

test("a document: a save that another window got in front of keeps what was typed, to be saved again", async ({ page, context }) => {
  await install("com.clarkcant.reference.text-editor");
  await open(page);
  await say(page, "đặt tài liệu mẫu");
  await expect(page.locator("[data-open-live]").last()).toBeVisible({ timeout: 30_000 });
  await openLive(page);
  const doc = frameOf(page);
  await expect(doc.locator("[data-doc-save='saved']")).toBeVisible({ timeout: 20_000 });

  const otherPage = await context.newPage();
  await open(otherPage);
  await otherPage.getByRole("button", { name: /Mở lại cuộc trò chuyện gần nhất/u }).click();
  await openLive(otherPage);
  const other = frameOf(otherPage);
  await expect(other.locator("[data-doc-save='saved']")).toBeVisible({ timeout: 20_000 });

  const block = (frame: FrameLocator, text: string) => frame.locator("[data-block]").filter({ hasText: text });
  const addIn = async (frame: FrameLocator, text: string): Promise<void> => {
    await frame.locator("[data-doc-add]").click();
    await frame.locator("[data-doc-source]").fill(text);
    await frame.locator("[data-doc-done]").click();
    await expect(block(frame, text)).toBeVisible({ timeout: 20_000 });
  };

  // Typed here and not yet saved, while the other window saves a paragraph of its own.
  await block(doc, PARAGRAPH).dblclick();
  await doc.locator("[data-doc-source]").fill("Câu viết ở cửa sổ một.");
  await addIn(other, "Đoạn thêm ở cửa sổ hai.");

  await doc.locator("[data-doc-done]").click();
  await expect(doc.locator("[data-doc-status='conflict']")).toBeVisible({ timeout: 20_000 });
  await expect(doc.locator("[data-doc-source]")).toHaveValue("Câu viết ở cửa sổ một.");
  await expect(block(doc, "Đoạn thêm ở cửa sổ hai.")).toBeVisible();
  await doc.locator("[data-doc-done]").click();
  await expect(block(doc, "Câu viết ở cửa sổ một.")).toBeVisible({ timeout: 20_000 });
  await expect(block(doc, "Đoạn thêm ở cửa sổ hai.")).toBeVisible();
  await expect(doc.locator("[data-doc-editor]")).toHaveCount(0);

  // The paragraph being edited is rewritten elsewhere: the typed text goes in beside it, not over it.
  await otherPage.reload();
  await openLive(otherPage);
  await block(other, "Câu viết ở cửa sổ một.").dblclick();
  await block(doc, "Câu viết ở cửa sổ một.").dblclick();
  await doc.locator("[data-doc-source]").fill("Cửa sổ một sửa câu này.");
  await other.locator("[data-doc-source]").fill("Cửa sổ hai đã sửa câu này.");
  await other.locator("[data-doc-done]").click();
  await expect(block(other, "Cửa sổ hai đã sửa câu này.")).toBeVisible({ timeout: 20_000 });

  await doc.locator("[data-doc-done]").click();
  await expect(doc.locator("[data-doc-status='conflict']")).toBeVisible({ timeout: 20_000 });
  await expect(doc.locator("[data-doc-source]")).toHaveValue("Cửa sổ một sửa câu này.");
  await doc.locator("[data-doc-done]").click();
  await expect(block(doc, "Cửa sổ một sửa câu này.")).toBeVisible({ timeout: 20_000 });
  await expect(block(doc, "Cửa sổ hai đã sửa câu này.")).toBeVisible();

  // A comment that is refused stays in its box too.
  await otherPage.reload();
  await openLive(otherPage);
  await addIn(other, "Thêm một đoạn nữa.");
  await doc.locator("[data-doc-new-comment]").fill("Lời nhắn chưa gửi được.");
  await doc.locator("[data-doc-add-comment]").click();
  // Refused: the document is read again, which brings in the other window's paragraph.
  await expect(block(doc, "Thêm một đoạn nữa.")).toBeVisible({ timeout: 20_000 });
  await expect(doc.locator("[data-comment]")).toHaveCount(0);
  await expect(doc.locator("[data-doc-new-comment]")).toHaveValue("Lời nhắn chưa gửi được.");
  await doc.locator("[data-doc-add-comment]").click();
  await expect(doc.locator("[data-comment]")).toContainText("Lời nhắn chưa gửi được.", { timeout: 20_000 });
  await otherPage.close();
});

test.describe("the closed stage", () => {
  test.use({ stageChat: "closed" });

  test("on the stage, the library opens the chat where an earlier document is, from this conversation or another",async ({ page }) => {
    await install("com.clarkcant.reference.text-editor");
    const chosen = await fetch(`${node.origin}/preferences/experience.shell`, {
      method: "PUT",
      headers: { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" },
      body: JSON.stringify({ value: "stage" }),
    });
    expect(chosen.status).toBe(200);
    await open(page);
    const shell = page.locator(".cc-shell");
    await expect(shell).toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
    const widget = page.locator('[data-widget-instance][data-widget-definition^="com.clarkcant.reference.text-editor.document"]');
    await say(page, "đặt tài liệu mẫu");
    await expect(widget).toHaveCount(1, { timeout: 30_000 });
    // A later turn that makes something else leaves the document behind the closed chat. Words alone would keep it on
    // the stage.
    await say(page, "đặt thẻ trạng thái");
    await expect(widget).toHaveCount(0, { timeout: 30_000 });

    await say(page, "/library");
    await libraryItems(page).first().click();
    await expect(shell).toHaveAttribute("data-stage-chat", "open");
    await expect(widget.first()).toBeInViewport({ timeout: 20_000 });
    await expect(page.locator("[data-pin-id]")).toHaveCount(0);

    await say(page, "/new");
    await expect(widget).toHaveCount(0, { timeout: 20_000 });
    await say(page, "/library");
    await libraryItems(page).first().click();
    await expect(page.locator("[data-artifact-library]")).toBeHidden();
    await expect(widget.first()).toBeInViewport({ timeout: 20_000 });
    await expect(page.locator("[data-pin-id]")).toHaveCount(0);
  });
});

test("a spreadsheet: Clark fills a column from another sheet, the person undoes or keeps it, and it comes back", async ({ page }) => {
  await install("com.clarkcant.reference.spreadsheet");
  await open(page);
  await say(page, "place widget com.clarkcant.reference.spreadsheet.main@1");
  await expect(page.locator("[data-open-live]").last()).toBeVisible({ timeout: 30_000 });
  await openLive(page);

  const sheet = frameOf(page);
  await expect(sheet.locator("#root[data-widget-ready='true']")).toBeVisible({ timeout: 20_000 });
  const cell = (name: string) => sheet.locator(`.cell[data-cell='${name}']`);
  const type = async (entries: [string, string][]): Promise<void> => {
    for (const [name, value] of entries) {
      await cell(name).click();
      await page.keyboard.type(value);
      await page.keyboard.press("Enter");
    }
  };

  await type([["A1", "Provider"], ["B1", "Token"], ["C1", "Chi phí"], ["A2", "Gemini"], ["B2", "184"], ["A3", "DeepSeek"], ["B3", "42"]]);
  await sheet.locator("[data-sheet-add]").click();
  await sheet.locator("[data-sheet-tab='1']").dblclick();
  await sheet.locator("[data-sheet-rename]").fill("Giá");
  await sheet.locator("[data-sheet-rename]").press("Enter");
  await type([["A1", "Provider"], ["B1", "Giá"], ["A2", "Gemini"], ["B2", "2.25"], ["A3", "DeepSeek"], ["B3", "2"]]);
  await sheet.locator("[data-sheet-tab='0']").click();
  const selected = described(page, '"activeCell":"C2"');
  await cell("C2").click();
  await selected;

  // A filter left on would hide what Clark fills: it is closed so every filled cell can be kept or undone.
  await sheet.locator("[data-sheet-filter-toggle]").click();
  await say(page, "điền cột này");
  await expect(sheet.locator("[data-sheet-fill]")).toBeVisible({ timeout: 30_000 });
  await expect(sheet.locator("[data-sheet-filter]")).toBeHidden();
  await expect(cell("C2")).toHaveText("414");
  await expect(cell("C3")).toHaveText("84");
  await sheet.locator("[data-sheet-undo-fill]").click();
  await expect(cell("C2")).toHaveText("");
  await expect(sheet.locator("[data-sheet-fill]")).toBeHidden();

  await say(page, "điền cột này");
  await expect(cell("C2")).toHaveText("414", { timeout: 30_000 });
  const kept = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/state") && response.ok(),
  );
  await sheet.locator("[data-sheet-keep]").click();
  await expect(sheet.locator("[data-sheet-fill]")).toBeHidden();
  await kept;

  await reload(page);
  await expect(cell("C3")).toHaveText("84", { timeout: 20_000 });
  await expect(sheet.getByRole("tab")).toHaveText(["Trang 1", "Giá"]);

  await say(page, "/library");
  await expect(libraryItems(page)).toHaveCount(1, { timeout: 20_000 });
  await expect(libraryItems(page).first()).toHaveAttribute("data-library-kind", "spreadsheet");
});

test("a filtered sheet hides rows without touching them, and Clark's note beside it stays until dismissed", async ({ page }) => {
  await install("com.clarkcant.reference.spreadsheet");
  await open(page);
  await say(page, "place widget com.clarkcant.reference.spreadsheet.main@1");
  await expect(page.locator("[data-open-live]").last()).toBeVisible({ timeout: 30_000 });
  await openLive(page);

  const sheet = frameOf(page);
  await expect(sheet.locator("#root[data-widget-ready='true']")).toBeVisible({ timeout: 20_000 });
  const cell = (name: string) => sheet.locator(`.cell[data-cell='${name}']`);
  for (const [name, value] of [["A1", "Tên"], ["B1", "Số"], ["A2", "An"], ["B2", "10"], ["A3", "Bình"], ["B3", "30"], ["A4", "Anh"], ["B4", "5"]] as const) {
    await cell(name).click();
    await page.keyboard.type(value);
    await page.keyboard.press("Enter");
  }

  await cell("A2").click();
  await sheet.locator("[data-sheet-filter-toggle]").click();
  await expect(sheet.locator("[data-sheet-filter-text]")).toBeFocused();
  await sheet.locator("[data-sheet-filter-text]").fill("an");
  await expect(sheet.locator("[data-sheet-filter-count]")).toContainText("Đang hiện 2/3 hàng.");
  await expect(cell("A3")).toHaveCount(0);

  // The cursor steps over the hidden row, and Delete over a range leaves what is hidden as it was.
  await cell("B2").click();
  await page.keyboard.press("ArrowDown");
  await expect(sheet.locator("[data-sheet-address]")).toHaveText("B4");
  await cell("B2").click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Delete");
  await expect(cell("B2")).toHaveText("");
  await expect(cell("B4")).toHaveText("");
  await sheet.locator("[data-sheet-filter-text]").press("Escape");
  await expect(sheet.locator("[data-sheet-filter]")).toBeHidden();
  await expect(sheet.locator("[data-sheet-filter-toggle]")).toBeFocused();
  await expect(cell("B3")).toHaveText("30");

  await say(page, "ghi lại điều bạn để ý");
  const note = sheet.locator("[data-sheet-noticed]");
  await expect(note).toContainText("Fixture: hàng Bình lớn hơn hàng An", { timeout: 30_000 });
  await note.locator("[data-sheet-noticed-show]").click();
  await expect(sheet.locator("[data-sheet-address]")).toContainText("B2:B3");

  await reload(page);
  await expect(note).toContainText("Fixture: hàng Bình", { timeout: 30_000 });
  await note.locator("[data-sheet-noticed-dismiss]").click();
  await expect(note).toBeHidden();
});
