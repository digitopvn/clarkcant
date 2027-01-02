import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * The page of a document part and the hidden series of a chart part, in a composed surface, are kept by the node, so a
 * reload draws the surface as the person left it.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set; run this suite through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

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

const liveSurface = (page: Page): Locator => page.locator("[data-pin-live]").last().locator("[data-ownership='owner'] [data-surface-composition]");

test("a composed surface keeps the document page and the hidden series through a reload", async ({ page }) => {
  test.setTimeout(120_000);
  await openApp(page);
  const uploaded = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/attachments");
  const report = Buffer.from("Một dòng của báo cáo.\n".repeat(300), "utf8");
  await page.locator("[data-attachment-input]").setInputFiles([{ name: "bao-cao.txt", mimeType: "text/plain", buffer: report }]);
  const { attachmentRef } = (await (await uploaded).json()) as { attachmentRef: { attachmentId: string } };
  await expect(page.locator('[data-attachment-chip][data-attachment-state="ready"]')).toHaveCount(1, { timeout: 15_000 });
  await say(page, "ghi chú cuộc họp");
  await expect(page.getByText("Tui đọc tệp bạn gửi").last()).toBeVisible({ timeout: 20_000 });

  const proposal = {
    data: { sales: { columns: ["month", "revenue", "cost"], rows: [{ month: "Jan", revenue: 10, cost: 4 }, { month: "Feb", revenue: 14, cost: 6 }] } },
    layout: {
      kind: "stack",
      children: [
        { kind: "widget", widget: "canvas.document@1", props: { attachmentId: attachmentRef.attachmentId } },
        { kind: "widget", widget: "canvas.area@1", props: { datasetRef: "sales", x: "month", y: ["revenue", "cost"] } },
      ],
    },
  };
  await say(page, `bố cục JSON ${JSON.stringify(proposal)}`);
  await expect(page.locator("[data-layout-root]")).toHaveCount(1, { timeout: 30_000 });
  await page.locator("[data-open-live]").last().click();
  const live = liveSurface(page);
  await expect(live).toBeVisible({ timeout: 30_000 });

  const written = () => page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/actions") && response.ok());
  const document = live.locator("[data-document-page]");
  const turned = written();
  await live.locator("[data-document-turn='next']").click();
  await turned;
  await expect(document).toHaveAttribute("data-document-page", "1");
  const hidden = written();
  const cost = live.locator("button[data-series='cost']");
  await cost.click();
  await hidden;
  await expect(cost).toHaveAttribute("aria-pressed", "false");

  // A turn the node did not keep is undrawn: the part goes back to the page the node holds.
  await page.route("**/widgets/*/actions", (route) => route.fulfill({ status: 409, contentType: "application/json", body: "{}" }), { times: 1 });
  const refused = page.waitForResponse((response) => response.url().endsWith("/actions") && response.status() === 409);
  await live.locator("[data-document-turn='next']").click();
  await refused;
  await expect(document).toHaveAttribute("data-document-page", "1");

  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await expect(liveSurface(page)).toBeVisible({ timeout: 30_000 });
  await expect(liveSurface(page).locator("[data-document-page]")).toHaveAttribute("data-document-page", "1");
  await expect(liveSurface(page).locator("button[data-series='cost']")).toHaveAttribute("aria-pressed", "false");
});
