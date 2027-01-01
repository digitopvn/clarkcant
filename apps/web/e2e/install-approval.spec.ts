import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { inTranscript, test } from "./layout-journeys.ts";

/**
 * An install the person's execution mode asks about, decided in the inbox.
 *
 * The runtime's own tests cover what the decision route refuses (a changed listing, a forged digest, an expired or
 * repeated decision, a machine surface); this covers what only a browser can: that pressing Install in the marketplace
 * under a mode that asks first says where the decision waits and leads there, that the inbox shows the package, the
 * version and what it asks for, and that Approve installs while Deny leaves what is installed as it was.
 *
 * The node is shared by every spec in the run and keeps its preferences, so the mode this spec sets is put back after
 * each test. An installed package offers no Install on its listing, and whether it is installed depends on which specs
 * ran before, so each test removes it first and compares what is installed before and after.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const PACKAGE = "com.acme.dashboard";
const POLICY_KEY = "execution.policy";

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string") throw new Error("no local token");
  return parsed.localToken;
}

const headers = () => ({ authorization: `Bearer ${token()}` });

async function storedPolicy(request: APIRequestContext): Promise<Record<string, unknown>> {
  const listed = (await (await request.get(`${GATEWAY}/preferences`, { headers: headers() })).json()) as {
    preferences: { key: string; value: unknown }[];
  };
  const policy = listed.preferences.find((entry) => entry.key === POLICY_KEY)?.value;
  if (typeof policy !== "object" || policy === null) throw new Error("the node reports no execution policy");
  return policy as Record<string, unknown>;
}

async function writePolicy(request: APIRequestContext, value: Record<string, unknown>): Promise<void> {
  const written = await request.put(`${GATEWAY}/preferences/${POLICY_KEY}`, { headers: headers(), data: { value } });
  expect(written.ok(), await written.text()).toBe(true);
}

/** The active generation of the package, as the node lists it: its version and when it became active. */
async function installed(request: APIRequestContext): Promise<string[]> {
  const listed = (await (await request.get(`${GATEWAY}/packages`, { headers: headers() })).json()) as {
    packages: { packageId: string; version: string; activatedAt: string }[];
  };
  return listed.packages.filter((entry) => entry.packageId === PACKAGE).map((entry) => `${entry.version}@${entry.activatedAt}`);
}

let previousPolicy: Record<string, unknown> | undefined;

test.beforeEach(async ({ request }) => {
  if ((await installed(request)).length > 0) {
    const removed = await request.post(`${GATEWAY}/packages/${encodeURIComponent(PACKAGE)}/uninstall`, { headers: headers() });
    expect(removed.ok(), `uninstall answered ${String(removed.status())}: ${await removed.text()}`).toBe(true);
  }
  previousPolicy = await storedPolicy(request);
  // Asks before anything is written locally, which is the category an install is decided in.
  await writePolicy(request, { ...previousPolicy, rules: [{ effectCategory: "local-write", decision: "ask" }] });
});

test.afterEach(async ({ request }) => {
  if (previousPolicy !== undefined) await writePolicy(request, previousPolicy);
});

/** Press Install on the listing and follow the chip to the inbox item it waits as. */
async function askFromMarketplace(page: Page): Promise<{ approvalId: string }> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  const composer = page.locator("[data-composer='true']");
  await composer.waitFor();
  await composer.fill("tìm gói");
  await composer.press("Enter");

  const listed = page.locator(`[data-marketplace-package='${PACKAGE}']`).last();
  await expect(listed).toBeVisible({ timeout: 20_000 });
  await listed.locator("[data-install-package]").click();

  // Where the decision waits is said beside the button, and nothing claims it was installed.
  const waitingState = listed.locator("[data-install-state='approval-required']");
  await expect(waitingState).toBeVisible({ timeout: 20_000 });
  await expect(waitingState).toContainText("Hộp thư");
  await expect(waitingState).toContainText("chưa cài gì");
  const chip = listed.locator("[data-install-open-inbox]");
  const approvalId = await chip.getAttribute("data-install-open-inbox");
  if (approvalId === null || approvalId === "") throw new Error("the waiting install names no approval");

  await chip.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator('[data-inbox-panel="ready"]')).toBeVisible({ timeout: 20_000 });
  const item = dialog.locator(`[data-inbox-waiting-key="install-approval:${approvalId}"]`);
  await expect(item).toBeVisible();
  // The chip leads to this item, not merely to the inbox.
  await expect(item).toHaveAttribute("data-inbox-target", "true");
  await expect(item).toContainText("Cài Dashboard 1.0.0?");
  await expect(item.locator("[data-inbox-install-permissions]")).toContainText("Không xin quyền nào");
  await expect(item.locator("[data-inbox-install-source]")).toContainText("Nguồn liệt kê: ");
  return { approvalId };
}

test("Deny leaves what is installed as it was", async ({ page, request }) => {
  const before = await installed(request);
  const { approvalId } = await askFromMarketplace(page);
  const dialog = page.getByRole("dialog");

  await dialog.locator(`[data-inbox-deny="${approvalId}"]`).click();
  const status = dialog.locator('[data-inbox-status="done"]');
  await expect(status).toContainText("Đã từ chối", { timeout: 20_000 });
  await expect(status).toContainText("Dashboard 1.0.0");
  await expect(dialog.locator(`[data-inbox-waiting-key="install-approval:${approvalId}"]`)).toHaveCount(0);
  expect(await installed(request)).toEqual(before);
});

test("Approve installs exactly the version that was asked about", async ({ page, request }) => {
  const before = await installed(request);
  const { approvalId } = await askFromMarketplace(page);
  const dialog = page.getByRole("dialog");

  await dialog.locator(`[data-inbox-install-approve="${approvalId}"]`).click();
  const status = dialog.locator('[data-inbox-status="done"]');
  await expect(status).toContainText("Đã cài Dashboard 1.0.0", { timeout: 30_000 });
  await expect(dialog.locator(`[data-inbox-waiting-key="install-approval:${approvalId}"]`)).toHaveCount(0);
  const after = await installed(request);
  expect(after).toHaveLength(1);
  expect(after[0]).toMatch(/^1\.0\.0@/);
  expect(after).not.toEqual(before);
});

test("A capability gap asks once in the inbox, and the conversation goes on after the answer", async ({ page, request }) => {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  const composer = page.locator("[data-composer='true']");
  await composer.fill("thêm khả năng vẽ biểu đồ");
  await composer.press("Enter");
  await expect(inTranscript(page).getByText("Đã hỏi người dùng trong hộp thư")).toBeVisible({ timeout: 20_000 });
  expect(await installed(request)).toEqual([]);

  const inbox = (await (await request.get(`${GATEWAY}/inbox`, { headers: headers() })).json()) as {
    waiting: { kind: string; approvalId?: string; gapRequest?: { goal: string } }[];
  };
  const asked = inbox.waiting.find((item) => item.kind === "install-approval" && item.gapRequest !== undefined);
  if (asked?.approvalId === undefined) throw new Error("the gap raised no install question");

  // The inbox is opened from the keyboard and the question answered there.
  await composer.fill("mở hộp thư");
  await composer.press("Enter");
  const dialog = page.getByRole("dialog");
  const item = dialog.locator(`[data-inbox-waiting-key="install-approval:${asked.approvalId}"]`);
  await expect(item.locator("[data-inbox-install-gap]")).toContainText("Vẽ biểu đồ cho dự án", { timeout: 20_000 });
  await dialog.locator(`[data-inbox-install-approve="${asked.approvalId}"]`).press("Enter");
  await expect(dialog.locator('[data-inbox-status="done"]')).toContainText("Đã cài Dashboard 1.0.0", { timeout: 30_000 });
  expect((await installed(request))[0]).toMatch(/^1\.0\.0@/);
  // The conversation goes on by itself, without the request being said again.
  await dialog.press("Escape");
  const resumed = page.locator('[data-host-written="host-continuation"]');
  await expect(resumed).toHaveCount(1, { timeout: 30_000 });
  // The turn it opened answered under that line.
  await expect(resumed.locator("xpath=following::article[1]")).toBeVisible();
});
