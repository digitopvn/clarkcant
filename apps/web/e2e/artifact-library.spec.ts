import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { surveyMiniApp } from "../../../apps/runtime/src/test-support/survey-mini-app.ts";
import { closePageAfterEach } from "./close-page.ts";
import { type OwnNode, startOwnNode } from "./own-node.ts";

/**
 * The library of what the person and Clark made, opened the way a person asks for it, against a real node of this
 * journey's own. A file is added and a tool is saved first; the library must then show those and nothing else.
 */

test.setTimeout(180_000);

let node: OwnNode;
test.beforeEach(async () => {
  // Without the editors the app ships, so what the library offers follows only what this journey adds.
  node = await startOwnNode("artifact-library", { CC_BUILTIN_PACKAGES: "off" });
});
test.afterEach(async () => {
  await node.stop();
});
closePageAfterEach();

const library = (page: Page) => page.locator("[data-artifact-library]");
const composer = (page: Page) => page.locator("[data-composer='true']");

async function open(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem("cc_onboarded", "1");
    localStorage.setItem("cc.locale", "vi");
  });
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
}

async function say(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const answer = await fetch(`${node.origin}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(answer.status).toBeLessThan(300);
  return (await answer.json()) as T;
}

/** A spreadsheet file a message carried, in a conversation of its own. */
async function addCosts(): Promise<void> {
  const { conversationId } = await post<{ conversationId: string }>("/conversations", { title: "Chi phí" });
  const { attachmentRef } = await post<{ attachmentRef: { attachmentId: string } }>("/attachments", {
    conversationId,
    filename: "chi-phi.csv",
    mime: "text/csv",
    contentBase64: Buffer.from("Hạng mục,Số tiền\nMáy chủ,1200\nTên miền,30\n").toString("base64"),
  });
  await post(`/conversations/${conversationId}/messages`, { text: "giữ giúp tôi", attachmentIds: [attachmentRef.attachmentId] });
}

test("it opens by saying so, says when there is nothing, and offers to create only what can be made", async ({ page }) => {
  await open(page);
  await say(page, "mở tài liệu của tôi");

  await expect(library(page)).toBeVisible({ timeout: 20_000 });
  await expect(library(page).getByRole("searchbox")).toBeFocused();
  await expect(library(page).getByText("Chưa có gì ở đây.", { exact: false })).toBeVisible();
  // No spreadsheet or text editor widget is installed on this node, so neither is offered. A dashboard and a small app are
  // made of parts every node has.
  await expect(library(page).locator("[data-library-create]")).toHaveCount(2);
  for (const kind of ["dashboard", "mini-app"]) await expect(library(page).locator(`[data-library-create="${kind}"]`)).toBeVisible();
  await expect(library(page).locator("[data-library-item]")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(library(page)).toBeHidden();

  // The tile writes the sentence and leaves sending it to the person.
  await say(page, "/library");
  await expect(library(page)).toBeVisible({ timeout: 20_000 });
  await library(page).locator('[data-library-create="mini-app"]').click();
  await expect(library(page)).toBeHidden();
  await expect(composer(page)).toHaveValue("Tạo và lưu một công cụ nhỏ để ");
  await expect(composer(page)).toBeFocused();
});

test("it lists a file and a saved tool, filters and searches them, and opens each", async ({ page }) => {
  await addCosts();
  await open(page);
  await say(page, `bố cục JSON ${JSON.stringify(surveyMiniApp)}`);
  await page.locator("[data-save-as-tool]").last().click({ timeout: 40_000 });
  await page.locator('[data-saved-tool-button="save"]').first().click();
  await expect(page.locator("[data-saved-tool-note]")).toBeVisible();
  await page.locator("[data-widget-library-close]").click();

  await say(page, "/library");
  await expect(library(page)).toBeVisible({ timeout: 20_000 });
  const cards = library(page).locator("[data-library-item]");
  // The file, the saved tool, and the composed view it was saved from, which holds a chart and so is a dashboard.
  await expect(cards).toHaveCount(3);
  await expect(library(page).locator('[data-library-kind="dashboard"]')).toHaveCount(1);
  const file = library(page).locator('[data-library-kind="spreadsheet"]');
  const tool = library(page).locator('[data-library-kind="mini-app"]');
  // The card's picture is the file's own rows.
  await expect(file.locator("td").filter({ hasText: "Máy chủ" })).toBeVisible();

  await library(page).locator('[data-library-filter="spreadsheet"]').click();
  await expect(cards).toHaveCount(1);
  await library(page).locator('[data-library-filter="spreadsheet"]').press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(cards).toHaveCount(3);

  await library(page).getByRole("searchbox").fill("khong co gi ten nay");
  await expect(cards).toHaveCount(0);
  await library(page).getByRole("searchbox").fill("chi-phi");
  await expect(cards).toHaveCount(1);
  // Words only inside the file find it too, and the card says that is why it is there.
  await library(page).getByRole("searchbox").fill("ten mien");
  await expect(file).toContainText("Có trong nội dung");

  await library(page).getByRole("searchbox").fill("");
  await expect(cards).toHaveCount(3);
  const sort = library(page).getByRole("combobox", { name: "Sắp xếp" });
  await sort.selectOption("name");
  await expect(cards).toHaveCount(3);
  await expect.poll(async () => {
    const titles = await library(page).locator(".cc-library-card-title").allTextContents();
    return titles.join() === [...titles].sort((a, b) => a.localeCompare(b, "vi")).join();
  }).toBe(true);
  await library(page).getByRole("searchbox").fill("chi-phi");
  await expect(cards).toHaveCount(1);

  await file.click();
  await expect(library(page).locator("[data-library-view] td").filter({ hasText: "Tên miền" })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent("download"), library(page).locator("[data-library-download]").click()]);
  expect(download.suggestedFilename()).toBe("chi-phi.csv");
  await page.keyboard.press("Escape");
  await expect(file).toBeFocused();

  await library(page).getByRole("searchbox").fill("");
  await tool.click();
  await expect(library(page)).toBeHidden();
  await expect(page.locator("[data-saved-tool-heading]")).toBeVisible();
});

test("a file of a package's kind that opens by asking still shows its preview and Download", async ({ page }) => {
  // The node's answer is stood in for: what is under test is what a card of such a kind lets the person reach.
  await page.route("**/library*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        kinds: [{ id: "ledger", names: { en: "Ledger", vi: "Sổ cái" }, icon: "sheet", count: 1, open: { type: "prompt", prompt: { en: "Open {title}", vi: "Mở {title} trong sổ cái" } } }],
        items: [{ itemId: "attachment:att_1", kindId: "ledger", title: "so.json", updatedAt: "2026-12-20T09:00:00.000Z", sizeBytes: 2, target: { source: "attachment", attachmentId: "att_1", mimeType: "application/json", conversationId: "conv_1" } }],
        total: 1,
        truncated: false,
        problems: [{ packageId: "com.example.ledger", code: "wildcard-type", kindId: "books", message: "artifact kind books: detail" }],
      }),
    }),
  );
  await page.route("**/attachments/att_1**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await open(page);
  await say(page, "/library");
  await expect(library(page)).toBeVisible({ timeout: 20_000 });
  // A kind left out is said in the person's language, not in the package reader's words.
  await expect(library(page).locator('[data-library-problem="wildcard-type"]')).toHaveText("com.example.ledger: loại “books” đòi cả một nhóm kiểu tệp thay vì nêu từng kiểu.");

  await library(page).locator('[data-library-item="attachment:att_1"]').click();
  await expect(library(page).locator("[data-library-view]")).toBeVisible();
  await expect(library(page).locator("[data-library-download]")).toBeVisible();
  await expect(composer(page)).toHaveValue("");
  await library(page).getByRole("button", { name: "Dùng với Sổ cái" }).click();
  await expect(library(page)).toBeHidden();
  await expect(composer(page)).toHaveValue("Mở so.json trong sổ cái");
});
