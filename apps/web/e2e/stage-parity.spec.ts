import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * What a person could do in the classic layout and can do on the stage: keep using a result while asking the next thing,
 * put it on the canvas, act on words selected in it, say which project the next message is about, read the status line,
 * and answer a question without meeting an internal id.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set; run this through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

/** Matched by the model fixture, which answers it with plain text and no card or effect. */
const MESSAGE = "thử audio giả lập";
const FIXTURE_REPLY = "Fixture đã nhận câu bạn nói";
const REPORT = "báo cáo doanh thu";
const REPORT_TITLE = "Doanh thu theo tỉnh";
const CHART = "đặt biểu đồ vùng";

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string") throw new Error("no local token");
  return parsed.localToken;
}

async function chooseLayout(request: APIRequestContext, layout: "classic" | "stage"): Promise<void> {
  const response = await request.put(`${GATEWAY}/preferences/experience.shell`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { value: layout },
  });
  expect(response.ok()).toBe(true);
}

async function openStage(page: Page, request: APIRequestContext, size = { width: 1440, height: 900 }): Promise<void> {
  await page.setViewportSize(size);
  await chooseLayout(request, "stage");
  await page.route("**/suggestions", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }),
  );
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
}

/** Sends a message and waits for its turn to be on the screen with its reply, so the next one starts a turn of its own. */
async function say(page: Page, text: string, reply?: string): Promise<void> {
  await page.locator("[data-composer]").fill(text);
  await page.locator("[data-composer]").press("Enter");
  await expect(page.locator('[data-role="user"]').last()).toContainText(text, { timeout: 15_000 });
  if (reply !== undefined) await expect(page.locator('[data-role="assistant"]').last()).toContainText(reply, { timeout: 20_000 });
}

const cards = (page: Page) => page.locator("[data-stage-result]");

// The node is shared with every other journey, which expects the classic layout.
test.afterEach(async ({ request }) => {
  await chooseLayout(request, "classic");
});

test("a follow-up keeps the newest result usable until a later turn makes something new", async ({ page, request }) => {
  await openStage(page, request);
  await say(page, REPORT);
  const report = cards(page).filter({ hasText: REPORT_TITLE });
  await expect(report).toBeVisible({ timeout: 20_000 });

  await say(page, MESSAGE, FIXTURE_REPLY);
  await expect(report).toBeVisible();
  // Its own turn's words are in the drawer; the stage holds the current turn's.
  await expect(page.locator('[data-role="user"]')).toHaveCount(1);
  await say(page, `${MESSAGE} lần hai`, FIXTURE_REPLY);
  await expect(report).toBeVisible();

  // With no room beside the Orb the same result is a row above the current turn.
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(cards(page)).toHaveCount(0);
  await expect(page.locator(".cc-timeline .cc-card-title", { hasText: REPORT_TITLE })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });

  await say(page, CHART);
  await expect(cards(page).locator("[data-put-on-canvas]").first()).toBeVisible({ timeout: 20_000 });
  await expect(report).toHaveCount(0);
});

test("the open canvas covers the Orb, its cards and the step chips", async ({ page, request }) => {
  await openStage(page, request);
  await say(page, "tự chạy lệnh");
  await expect(page.locator("[data-stage-steps]")).toBeVisible({ timeout: 30_000 });
  await say(page, CHART);
  const put = cards(page).locator("[data-put-on-canvas]").first();
  await expect(put).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".cc-onstage-orb")).toBeVisible();
  await put.click();

  const canvas = page.locator("[data-canvas='true']");
  await expect(canvas).toBeVisible();
  for (const chat of ["closed", "open"] as const) {
    if (chat === "open") await page.locator("[data-stage-chat-toggle]").click();
    await expect(page.locator(".cc-shell")).toHaveAttribute("data-stage-chat", chat);
    await expect(page.locator(".cc-onstage-orb")).toBeHidden();
    await expect(page.locator("[data-stage-result]").filter({ visible: true })).toHaveCount(0);
    await expect(page.locator("[data-stage-steps]").filter({ visible: true })).toHaveCount(0);
  }
});

test("words selected in a result card can be attached to the next message", async ({ page, request }) => {
  await openStage(page, request);
  await say(page, REPORT);
  const title = cards(page).locator(".cc-card-title", { hasText: REPORT_TITLE });
  await expect(title).toBeVisible({ timeout: 20_000 });

  await title.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  const menu = page.locator("[data-selection-menu]");
  await expect(menu).toBeVisible();
  await expect(menu.locator("[data-selection-action='explain']")).toBeVisible();
  await menu.locator("[data-selection-action='attach']").click();
  await expect(page.locator("[data-composer]")).toHaveValue(new RegExp(REPORT_TITLE));
});

test("the header's project pill lists the node's projects and puts the chosen one in the message", async ({ page, request }) => {
  await openStage(page, request);
  const pill = page.locator("[data-stage-project]");
  await expect(pill).toBeVisible({ timeout: 15_000 });
  await pill.focus();
  await page.keyboard.press("Enter");
  const list = page.locator("[data-stage-projects]");
  await expect(list.locator("[data-project='demo-app']")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(pill).toBeFocused();

  // Tab past the last project leaves the list, which closes behind the focus.
  await page.keyboard.press("Enter");
  await list.locator("[data-project]:not(:disabled)").last().focus();
  await page.keyboard.press("Tab");
  await expect(list).toHaveCount(0);
  await expect(pill).toHaveAttribute("aria-expanded", "false");

  await pill.click();
  await list.locator("[data-project='demo-app']").click();
  await expect(page.locator("[data-composer]")).toHaveValue("@demo-app ");
  await expect(page.locator("[data-composer]")).toBeFocused();
  await expect(pill).toContainText("demo-app");

  // Sent, the message is what names the project from then on.
  await say(page, "@demo-app xem giúp tôi");
  await expect(pill).toContainText("demo-app");
});

test("the status line is folded away on the stage and shown in the drawer", async ({ page, request }) => {
  // The fixture node runs no model, so the node's answer is given one; everything else in it is the node's own.
  await page.route("**/node", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: { ...body, model: { provider: "deepseek", id: "deepseek-v4-flash", maxWallClockMs: 300_000, maxTokens: 32_000 } } });
  });
  await openStage(page, request);
  const statusline = page.locator("[data-statusline='true']");
  const details = page.locator("[data-stage-details]");
  await expect(details).toBeVisible({ timeout: 15_000 });
  await expect(statusline).toBeHidden();
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(statusline).toBeVisible();
  await expect(statusline).toContainText("deepseek-v4-flash");
  await details.click();
  await expect(statusline).toBeHidden();

  await page.locator("[data-stage-chat-toggle]").click();
  await expect(statusline).toBeVisible();
  await expect(details).toHaveCount(0);
});

test("an answered question shows the person's words and no internal id", async ({ page, request }) => {
  await openStage(page, request);
  await say(page, "hỏi tôi");
  const card = page.locator("[data-host-card='question']");
  await card.getByRole("button", { name: /Dự án khác/ }).click({ timeout: 20_000 });
  const mine = page.locator('[data-role="user"]').last();
  await expect(mine).toContainText("Dự án khác", { timeout: 15_000 });
  await expect(mine).not.toContainText("q_");
  // The card stays while its answer is handled, saying it was answered.
  await expect(card).toHaveAttribute("data-answered", "true");
});

test("a change in a card beside the Orb wraps rather than running out of sight", async ({ page, request }) => {
  await openStage(page, request);
  await say(page, "đặt bản diff");
  const card = cards(page).filter({ has: page.locator(".cc-diff-line") });
  await expect(card.locator(".cc-diff-line").first()).toBeVisible({ timeout: 20_000 });
  // Every changed line ends inside the card: nothing of it is left to scroll to sideways.
  const cutOff = await card.evaluate((element) => {
    const edge = element.getBoundingClientRect().right;
    return [...element.querySelectorAll(".cc-diff-line > :last-child")].filter((text) => text.getBoundingClientRect().right > edge).length;
  });
  expect(cutOff).toBe(0);
});

test("while talking, the words being heard and Clark's reply are read on the stage above the voice bar", async ({ page, request }) => {
  const HEARING = "đặt cho tui một biểu đồ";
  // The fixture only ever sends finished sentences, so its transcript frames are replaced by one still being heard.
  // The turn the node runs for what was said is untouched, and so is the reply it writes into the conversation.
  await page.routeWebSocket(/\/voice(?:\?|$)/u, (socket) => {
    const node = socket.connectToServer();
    node.onMessage((message) => {
      const transcript = typeof message === "string" && message.includes('"type":"transcript"');
      socket.send(transcript ? JSON.stringify({ type: "transcript", role: "user", text: HEARING, final: false }) : message);
    });
  });
  await openStage(page, request);
  await page.locator('[data-voice-open="true"]').click();
  await expect(page.locator('.cc-voice-scrim[data-voice-collapsed="true"]')).toBeVisible();
  const heard = page.locator("[data-stage-hearing]");
  await expect(heard).toContainText(HEARING, { timeout: 20_000 });
  await expect(heard).toBeInViewport({ ratio: 1 });
  const reply = page.locator('[data-role="assistant"]').last();
  await expect(reply).toContainText(FIXTURE_REPLY, { timeout: 20_000 });
  await expect(reply).toBeInViewport();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(heard).toBeInViewport({ ratio: 1 });
  await expect(reply).toBeInViewport();
  await page.locator("[data-voice-end]").click();
});

/** A long conversation written straight into the node's store, rows of uneven height the way a chat's are. */
async function seedLongHistory(request: APIRequestContext, count: number): Promise<string> {
  const response = await request.post(`${GATEWAY}/conversations`, { headers: { authorization: `Bearer ${token()}` }, data: { title: "long" } });
  const { conversationId } = (await response.json()) as { conversationId: string };
  const db = new DatabaseSync(join(DATA_DIR, "node.sqlite"));
  try {
    const insert = db.prepare(
      `INSERT INTO messages (message_id, conversation_id, role, author_node_id, task_id, delivery, document, sequence, created_at)
       VALUES (?, ?, ?, 'node_e2e_fixture', NULL, 'accepted', ?, ?, ?)`,
    );
    db.exec("BEGIN");
    for (let sequence = 1; sequence <= count; sequence += 1) {
      const messageId = `msg_stage_long_${conversationId}_${String(sequence)}`;
      const role = sequence % 2 === 1 ? "user" : "assistant";
      const createdAt = new Date(Date.UTC(2026, 9, 1, 0, 0, sequence)).toISOString();
      const content = `Tin nhắn số ${String(sequence)}. ${"Một đoạn dài để hàng này cao hơn những hàng khác. ".repeat(sequence % 7 === 0 ? 12 : sequence % 3)}`.trim();
      insert.run(messageId, conversationId, role,
        JSON.stringify({ messageId, conversationId, role, authorNodeId: "node_e2e_fixture", delivery: "accepted", createdAt, blocks: [{ type: "text", format: "markdown", content }] }),
        sequence, createdAt);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return conversationId;
}

test("the chat drawer opens on the newest message of a long history", async ({ page, request }) => {
  const conversationId = await seedLongHistory(request, 300);
  await openStage(page, request);
  await page.evaluate((id) => window.sessionStorage.setItem("cc_conversation", id), conversationId);
  await page.reload();
  const newest = page.locator(`[data-row-id="msg_stage_long_${conversationId}_300"]`);
  await expect(newest).toContainText("Tin nhắn số 300.", { timeout: 20_000 });
  await page.locator("[data-stage-chat-toggle]").click();
  await expect(newest).toBeInViewport({ ratio: 1 });
});
