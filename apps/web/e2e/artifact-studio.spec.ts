import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Download, type FrameLocator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { closePageAfterEach } from "./close-page.ts";
import { type OwnNode, startOwnNode } from "./own-node.ts";

/**
 * The design canvas, slides and dashboard as things the person makes, against a real node of the journey's own: Clark
 * draws through the actions the host bound, the person edits with the keyboard, what was made comes back after a reload
 * and is listed in the library, and it can be presented and exported.
 */

test.setTimeout(150_000);
// These journeys choose the stage themselves and work on it with the chat closed.
test.use({ viewport: { width: 1440, height: 900 }, stageChat: "closed" });

const DIRECTORY = join(import.meta.dirname, "fixtures", "directory.json");
/** Where review pictures go, when somebody asks for them. */
const SHOTS = process.env["CC_REVIEW_SHOTS"];

let node: OwnNode;
test.beforeEach(async () => {
  node = await startOwnNode("artifact-studio", { CC_DIRECTORY_INDEX: DIRECTORY });
});
test.afterEach(async () => {
  await node.stop();
});
closePageAfterEach();

const composer = (page: Page) => page.locator("[data-composer='true']");
const frameOf = (page: Page): FrameLocator => page.frameLocator("[data-pin-live] [data-widget-frame] iframe");
const libraryItems = (page: Page) => page.locator("[data-artifact-library] [data-library-item]");

async function say(page: Page, text: string): Promise<void> {
  // A message sent while a reply is still being written stays in the composer. What the last one drew may be on screen
  // before its turn is over.
  await expect(page.locator("[data-stop]")).toHaveCount(0, { timeout: 30_000 });
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function api(method: string, path: string, body: unknown): Promise<void> {
  const answer = await fetch(`${node.origin}${path}`, {
    method,
    headers: { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(answer.status, `${method} ${path}`).toBe(200);
}

async function install(packageId: string): Promise<void> {
  const directory = JSON.parse(readFileSync(DIRECTORY, "utf8")) as { packageId: string; version: string; digest: string }[];
  const entry = directory.find((candidate) => candidate.packageId === packageId);
  await api("POST", "/packages/install", { packageId, version: entry?.version, localDigest: entry?.digest });
}

async function open(page: Page): Promise<void> {
  await api("PUT", "/preferences/experience.shell", { value: "stage" });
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

async function saveFromHost(page: Page): Promise<Download> {
  const prompt = page.locator("[data-artifact-prompt='export']");
  await expect(prompt).toBeVisible();
  const download = page.waitForEvent("download");
  await prompt.locator("[data-artifact-save]").click();
  return download;
}

/** A review picture in each theme, when pictures were asked for. */
async function shoot(page: Page, name: string): Promise<void> {
  if (SHOTS === undefined) return;
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-cc-theme"))).toBe(colorScheme);
    // The frame takes the new appearance over its own channel, a moment after the page.
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `${name}-${colorScheme}.png`), animations: "disabled" });
  }
}

test("a design canvas: Clark draws frames and a variant, the person edits with the keyboard, and it comes back", async ({ page }) => {
  await install("com.clarkcant.reference.studio");
  await open(page);
  await say(page, "vẽ canvas mẫu");
  await expect(page.locator("[data-open-live]").last()).toBeVisible({ timeout: 30_000 });
  await openLive(page);
  const canvas = frameOf(page);
  await expect(canvas.locator("[data-frame]")).toHaveCount(3, { timeout: 30_000 });
  await expect(canvas.locator("[data-canvas-meta]")).toContainText("bản 1");

  // Two of the three announced layers arrive: the progress shown is that count, and the second call finishes it.
  await say(page, "vẽ biến thể tối hơn");
  await expect(canvas.locator("[data-drawing-progress]")).toContainText("lớp 2 / 3", { timeout: 30_000 });
  await shoot(page, "design-drawing");
  await say(page, "vẽ nốt biến thể");
  await expect(canvas.locator("[data-drawing-progress]")).toHaveCount(0, { timeout: 30_000 });
  await expect(canvas.locator("[data-frame]")).toHaveCount(4);
  await say(page, "ghim bình luận mẫu");
  await expect(canvas.locator("[data-pin-comment]")).toHaveCount(1, { timeout: 30_000 });

  // Keyboard only: reach a frame by name, move it, and see the new position in its field.
  const second = canvas.getByRole("button", { name: /^Khung Chọn giọng, 390 nhân 844/ }).first();
  await second.focus();
  await second.press("Enter");
  const x = canvas.locator("[data-field='x']");
  const before = Number(await x.inputValue());
  await second.press("Shift+ArrowRight");
  await second.press("ArrowRight");
  await expect(x).toHaveValue(String(before + 11));
  await expect(canvas.locator("[data-canvas-status]")).toHaveAttribute("data-canvas-status", "saved");

  // A text layer is reached and changed from the keyboard too.
  const heading = canvas.getByRole("button", { name: "Chữ: Chọn giọng nói" }).first();
  await heading.focus();
  await heading.press("Enter");
  await canvas.locator("[data-field='text']").fill("Chọn giọng đọc");
  await canvas.locator("[data-field='text']").press("Tab");
  await expect(canvas.getByRole("button", { name: "Chữ: Chọn giọng đọc" })).toBeVisible();
  await shoot(page, "design-selected");

  await canvas.locator("[data-canvas-present]").click();
  // Presenting starts at the frame in hand, the second one.
  await expect(canvas.locator("[data-present-count]")).toHaveText("2 / 4");
  await canvas.locator("[data-present-next]").press("ArrowRight");
  await expect(canvas.locator("[data-present-count]")).toHaveText("3 / 4");
  await shoot(page, "design-present");
  await canvas.locator("[data-present-exit]").click();

  // The frame only asks: the host's own Save As is what the person confirms.
  await canvas.locator("[data-canvas-export-frame]").click();
  const file = await saveFromHost(page);
  // The host names the file; a headless browser without a UTF-8 locale may not report a name with accents itself.
  await expect(page.locator("[data-artifact-prompt='notice']")).toContainText("Chọn giọng.png");
  expect(readFileSync(await file.path()).subarray(1, 4).toString()).toBe("PNG");

  // The same frame as SVG: shapes, with its words still text.
  await canvas.locator("[data-canvas-export-format]").selectOption("svg");
  await canvas.locator("[data-canvas-export-frame]").click();
  const vector = readFileSync(await (await saveFromHost(page)).path(), "utf8");
  expect(vector.startsWith("<svg ")).toBe(true);
  expect(vector).toContain("Chọn giọng đọc</tspan>");

  await reload(page);
  const again = frameOf(page);
  await expect(again.locator("[data-frame]")).toHaveCount(4, { timeout: 30_000 });
  await expect(again.getByRole("button", { name: "Chữ: Chọn giọng đọc" })).toBeVisible();
  await expect(again.locator("[data-pin-comment]")).toHaveCount(1);

  await say(page, "mở thiết kế của tôi");
  await expect(libraryItems(page).filter({ hasText: "Onboarding · mobile" })).toHaveCount(1, { timeout: 20_000 });
});

test("slides: Clark writes a deck, the person edits it with the keyboard, presents and exports it", async ({ page }) => {
  await install("com.clarkcant.reference.studio");
  await open(page);
  await say(page, "soạn slide mẫu");
  await expect(page.locator("[data-open-live]").last()).toBeVisible({ timeout: 30_000 });
  await openLive(page);
  const deck = frameOf(page);
  await expect(deck.locator("[data-slide]")).toHaveCount(3, { timeout: 30_000 });
  await expect(deck.locator("[data-deck-meta]")).toContainText("3 trang · bản 1");

  await say(page, "thêm slide mẫu");
  await expect(deck.locator("[data-slide]")).toHaveCount(4, { timeout: 30_000 });
  await expect(deck.getByRole("button", { name: "Trang 3: Bước tiếp theo" })).toBeVisible();

  // Keyboard only: walk the slides with the arrows, then change the title of the one in hand.
  const first = deck.getByRole("button", { name: "Trang 1: Orb Stage" });
  await first.focus();
  await first.press("Enter");
  await first.press("ArrowDown");
  await expect(deck.getByRole("button", { name: "Trang 2: Vì sao" })).toBeFocused();
  const title = deck.locator("[data-field='title']");
  await title.fill("Vì sao đổi");
  await title.press("Tab");
  // Saving draws the panel again; the keyboard must stay on the field the Tab went to.
  await expect(deck.locator("[data-field='body']")).toBeFocused();
  await expect(deck.getByRole("button", { name: "Trang 2: Vì sao đổi" })).toBeVisible();
  await expect(deck.locator("[data-deck-status]")).toHaveAttribute("data-deck-status", "saved");
  await shoot(page, "slides-editor");

  await deck.locator("[data-deck-present]").click();
  await expect(deck.locator("[data-present-count]")).toHaveText("2 / 4");
  await deck.getByRole("dialog").press("ArrowRight");
  await expect(deck.locator("[data-present-count]")).toHaveText("3 / 4");
  await shoot(page, "slides-present");
  await deck.getByRole("dialog").press("Escape");
  await expect(deck.locator("[data-deck-present]")).toBeFocused();

  await deck.locator("[data-deck-export-pdf]").click();
  const file = await saveFromHost(page);
  await expect(page.locator("[data-artifact-prompt='notice']")).toContainText("Ra mắt Orb Stage.pdf");
  const bytes = readFileSync(await file.path());
  expect(bytes.subarray(0, 8).toString()).toBe("%PDF-1.4");
  expect(bytes.toString("latin1")).toContain("/Count 4");

  await reload(page);
  const again = frameOf(page);
  await expect(again.getByRole("button", { name: "Trang 2: Vì sao đổi" })).toBeVisible({ timeout: 30_000 });
  await expect(again.locator("[data-slide]")).toHaveCount(4);

  await say(page, "mở slide của tôi");
  await expect(libraryItems(page).filter({ hasText: "Ra mắt Orb Stage" })).toHaveCount(1, { timeout: 20_000 });
  await shoot(page, "slides-library");
});

test("slides: a button pressed straight after typing in a field gets that one press", async ({ page }) => {
  await install("com.clarkcant.reference.studio");
  await open(page);
  await say(page, "soạn slide mẫu");
  await openLive(page);
  const deck = frameOf(page);
  await expect(deck.locator("[data-slide]")).toHaveCount(3, { timeout: 30_000 });

  // The field is saved as the pointer goes down on the button, which must still be there when it comes up.
  await deck.locator("[data-field='title']").fill("Mở đầu mới");
  await deck.locator("[data-add-slide]").click();
  await expect(deck.locator("[data-slide]")).toHaveCount(4);
  await expect(deck.getByRole("button", { name: "Trang 1: Mở đầu mới" })).toBeVisible();

  await deck.locator("[data-field='body']").fill("Một dòng vừa gõ");
  await deck.locator("[data-deck-present]").click();
  await expect(deck.locator("[data-present-count]")).toHaveText("2 / 4");
  await expect(deck.getByRole("dialog").getByRole("img")).toHaveAttribute("aria-label", /Một dòng vừa gõ/u);
  await deck.locator("[data-present-exit]").click();

  // A copy is made of the slide as it reads now, not as it was drawn before the typing.
  await deck.locator("[data-field='title']").fill("Bản gốc để nhân đôi");
  await deck.locator("[data-duplicate]").click();
  await expect(deck.getByRole("button", { name: /: Bản gốc để nhân đôi$/u })).toHaveCount(2);
});

test("a design canvas: what was typed in a field is kept by the next press, on a button or on the canvas", async ({ page }) => {
  await install("com.clarkcant.reference.studio");
  await open(page);
  await say(page, "vẽ canvas mẫu");
  await openLive(page);
  const canvas = frameOf(page);
  await expect(canvas.locator("[data-frame]")).toHaveCount(3, { timeout: 30_000 });

  await canvas.getByRole("button", { name: /^Khung Chọn giọng, 390 nhân 844/u }).first().click();
  await canvas.locator("[data-field='name']").fill("Khung vừa đặt tên");
  await canvas.locator("[data-canvas-present]").click();
  await expect(canvas.locator("[data-present-count]")).toHaveText("2 / 3");
  await canvas.locator("[data-present-exit]").click();
  await expect(canvas.getByRole("button", { name: /^Khung Khung vừa đặt tên,/u })).toBeVisible();

  // Pressing on the canvas itself keeps what was typed too.
  await canvas.locator("[data-field='name']").fill("Tên gõ rồi bấm lên canvas");
  await canvas.getByRole("button", { name: "Chữ: Chọn giọng nói" }).first().click();
  await expect(canvas.getByRole("button", { name: /^Khung Tên gõ rồi bấm lên canvas,/u })).toBeVisible();
});

/** A composed surface with a chart over figures the person stated: what Clark makes when asked for a dashboard. */
const SALES = {
  title: "Doanh thu quý 4",
  data: { sales: { rows: [
    { id: "t10", month: "Tháng 10", revenue: 120 },
    { id: "t11", month: "Tháng 11", revenue: 168 },
    { id: "t12", month: "Tháng 12", revenue: 214 },
  ] } },
  tables: [{ key: "sales", label: "Doanh thu", columns: [{ key: "month", label: "Tháng", type: "text" }, { key: "revenue", label: "Doanh thu", type: "number" }], roles: { label: "month" } }],
  layout: { kind: "stack", children: [
    { kind: "widget", widget: "canvas.bar@1", rows: { table: "sales", value: "revenue" }, props: { title: "Doanh thu theo tháng" } },
    { kind: "widget", widget: "canvas.table@1", rows: "sales", props: { title: "Bảng doanh thu" } },
  ] },
};

test("a dashboard: a composed chart is presented, taken away as CSV, asked to update, and found again", async ({ page }) => {
  await open(page);
  await say(page, `bố cục JSON ${JSON.stringify(SALES)}`);
  await expect(page.locator("[data-open-live]").last()).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-open-live]").last().click();
  const tools = page.locator("[data-pin-live] [data-dashboard-tools]");
  await expect(tools).toBeVisible({ timeout: 30_000 });

  const download = page.waitForEvent("download");
  await tools.locator("[data-dashboard-export]").click();
  const csv = readFileSync(await (await download).path(), "utf8").slice(1);
  expect(csv).toBe("Tháng,Doanh thu\r\nTháng 10,120\r\nTháng 11,168\r\nTháng 12,214\r\n");

  await tools.locator("[data-dashboard-present]").click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.hasAttribute("data-dashboard-host") ?? false)).toBe(true);
  await expect(tools.locator("[data-dashboard-present]")).toHaveText("Dừng trình chiếu");
  await shoot(page, "dashboard-present");
  await tools.locator("[data-dashboard-present]").click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);

  // Asking for new figures only drafts the sentence: the person sends it.
  await tools.locator("[data-dashboard-update]").click();
  await expect(composer(page)).toHaveValue("Cập nhật số liệu cho dashboard “Doanh thu quý 4” từ nguồn của nó.");
  await shoot(page, "dashboard");
  await composer(page).fill("");

  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await say(page, "mở dashboard của tôi");
  await expect(libraryItems(page).filter({ hasText: "Doanh thu quý 4" })).toHaveCount(1, { timeout: 20_000 });
  await shoot(page, "dashboard-library");
});
