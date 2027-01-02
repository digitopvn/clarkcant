import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * The page's one event stream, in a real browser: an idle conversation asks nothing on a timer, what another surface
 * writes appears without a reload, and without the stream the page asks as it used to.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set; run this suite through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  return (JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken: string }).localToken;
}

const auth = (): { authorization: string } => ({ authorization: `Bearer ${token()}` });

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

/** Every event socket this page opens to the node. */
function watchSockets(page: Page): string[] {
  const opened: string[] = [];
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname === "/ws") opened.push(socket.url());
  });
  return opened;
}

/** Every request this page makes to the node, by path. */
function watchNode(page: Page): string[] {
  const asked: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === GATEWAY && request.method() === "GET") asked.push(url.pathname);
  });
  return asked;
}

const POLLED = /^\/(inbox|inbox\/summary|work|background-sessions|terminals|preferences|readiness)$|\/timeline$/u;

test("an idle conversation holds one stream, asks nothing on a timer and shows what is written elsewhere", async ({ page }) => {
  const asked = watchNode(page);
  const sockets = watchSockets(page);
  await openApp(page);
  await page.locator("[data-composer]").fill("chào bạn");
  await page.locator("[data-send]").click();
  await expect(page.locator("[data-composer]")).toHaveValue("");
  const conversationId = await page.evaluate(() => window.sessionStorage.getItem("cc_conversation"));
  const id = conversationId ?? (await page.evaluate(() => Object.values(window.sessionStorage).find((value) => String(value).startsWith("conv_"))));
  expect(id).toBeTruthy();

  // Let the turn and what it wrote settle.
  await page.waitForTimeout(8_000);
  const before = asked.length;
  await page.waitForTimeout(12_000);
  expect(asked.slice(before).filter((path) => POLLED.test(path))).toEqual([]);
  expect(sockets).toHaveLength(1);
  expect(asked.filter((path) => path === "/events")).toEqual([]);

  // Another surface: the same node, a request this page did not make.
  const words = `viết từ nơi khác ${String(Date.now())}`;
  const sent = await page.request.post(`${GATEWAY}/conversations/${String(id)}/messages`, { headers: auth(), data: { text: words } });
  expect(sent.ok()).toBe(true);
  await expect(page.getByText(words).first()).toBeVisible({ timeout: 10_000 });
});

test("asks on a timer while there is no stream, and stops once there is one", async ({ page }) => {
  let refused = true;
  let subscribed = false;
  await page.routeWebSocket((url) => url.pathname === "/ws", (socket) => {
    if (refused) {
      void socket.close();
      return;
    }
    const server = socket.connectToServer();
    server.onMessage((message) => {
      if (String(message).includes('"subscribed"')) subscribed = true;
      socket.send(message);
    });
  });
  const asked = watchNode(page);
  await openApp(page);
  const summaries = (): number => asked.filter((path) => path === "/inbox/summary").length;
  await expect.poll(summaries, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);

  refused = false;
  await expect.poll(() => subscribed, { timeout: 45_000 }).toBe(true);
  await page.waitForTimeout(3_000);
  const before = summaries();
  await page.waitForTimeout(12_000);
  expect(summaries() - before).toBe(0);
});

test("an approval decided elsewhere settles in the open conversation and the inbox mark", async ({ page }) => {
  await openApp(page);
  await page.locator("[data-composer]").fill("chạy lệnh thử");
  await page.locator("[data-send]").click();
  const card = page.locator('[data-host-card="approval"][data-decision="pending"]').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  const approvalId = await card.getAttribute("data-approval-id");

  const inbox = (await (await page.request.get(`${GATEWAY}/inbox`, { headers: auth() })).json()) as {
    waiting: { approvalId?: string; conversationId?: string; operationDigest?: string }[];
  };
  const item = inbox.waiting.find((entry) => entry.approvalId === approvalId);
  expect(item).toBeDefined();
  const mark = page.locator("[data-inbox-mark]");
  const waiting = Number(await mark.getAttribute("data-inbox-waiting"));
  const decided = await page.request.post(`${GATEWAY}/conversations/${String(item?.conversationId)}/approvals/${String(approvalId)}/decide`, {
    headers: auth(),
    data: { decision: "denied", digest: item?.operationDigest },
  });
  expect(decided.ok()).toBe(true);

  const settled = page.locator(`[data-approval-id="${String(approvalId)}"]`).first();
  await expect(settled).toContainText("đã từ chối", { timeout: 10_000 });
  await expect(settled.locator("[data-approve]")).toHaveCount(0);
  await expect.poll(async () => Number(await mark.getAttribute("data-inbox-waiting")), { timeout: 10_000 }).toBeLessThan(Math.max(1, waiting));
});

test("seven pages of one browser still reach the node, and all of them hear it", async ({ context }) => {
  // More pages than the six HTTP/1.1 connections a browser allows one origin.
  test.setTimeout(120_000);
  const pages: Page[] = [];
  const sockets: string[][] = [];
  for (let count = 0; count < 7; count += 1) {
    const page = await context.newPage();
    sockets.push(watchSockets(page));
    await openApp(page);
    pages.push(page);
  }
  const first = pages[0] as Page;

  // A plain request from a page is answered while all seven streams are held.
  const answered = await first.evaluate(
    async ([url, bearer]) => (await fetch(`${String(url)}/inbox/summary`, { headers: { authorization: `Bearer ${String(bearer)}` }, signal: AbortSignal.timeout(5_000) })).status,
    [GATEWAY, token()],
  );
  expect(answered).toBe(200);
  const last = pages.at(-1) as Page;
  await last.locator("[data-composer]").fill("trang thứ bảy");
  await last.locator("[data-send]").click();
  await expect(last.locator("[data-composer]")).toHaveValue("");
  await expect(last.getByText("trang thứ bảy").first()).toBeVisible({ timeout: 15_000 });
  for (const opened of sockets) expect(opened).toHaveLength(1);
  for (const page of pages) await page.close();
});

test("an approval decided elsewhere leaves the open inbox", async ({ page }) => {
  await openApp(page);
  await page.locator("[data-composer]").fill("chạy lệnh thử");
  await page.locator("[data-send]").click();
  const card = page.locator('[data-host-card="approval"][data-decision="pending"]').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  const approvalId = await card.getAttribute("data-approval-id");

  await page.locator("[data-inbox-mark]").click();
  const panel = page.locator('[data-inbox-panel="ready"]');
  await expect(panel).toBeVisible({ timeout: 10_000 });
  const deny = panel.locator(`[data-inbox-deny="${String(approvalId)}"]`);
  await expect(deny).toBeVisible();

  const inbox = (await (await page.request.get(`${GATEWAY}/inbox`, { headers: auth() })).json()) as {
    waiting: { approvalId?: string; conversationId?: string; operationDigest?: string }[];
  };
  const item = inbox.waiting.find((entry) => entry.approvalId === approvalId);
  const decided = await page.request.post(`${GATEWAY}/conversations/${String(item?.conversationId)}/approvals/${String(approvalId)}/decide`, {
    headers: auth(),
    data: { decision: "denied", digest: item?.operationDigest },
  });
  expect(decided.ok()).toBe(true);

  await expect(deny).toHaveCount(0, { timeout: 10_000 });
  // The list moved under the pointer, so presses are held until it has stood long enough to be read.
  const settling = page.locator('[data-inbox-settling="true"]');
  await expect(settling).toBeVisible();
  await expect(settling).toHaveCount(0, { timeout: 5_000 });
  await expect(panel).toBeVisible();
});
