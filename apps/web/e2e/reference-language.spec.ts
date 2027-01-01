import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type APIRequestContext, type FrameLocator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

/**
 * The reference apps speak the app's language: the one the app is in when the widget mounts, and the one it is changed
 * to while the widget is open. The words live in each package's frame code, so this is a browser journey.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;
const FRAME = "[data-pin-live] [data-widget-frame]";

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") throw new Error("no local token");
  return parsed.localToken;
}

const headers = () => ({ authorization: `Bearer ${token()}` });

/** Installed for this test and removed after it, so other suites find the node's packages as they were. */
async function install(request: APIRequestContext, packageId: string, installed: string[]): Promise<void> {
  // The digest the test directory lists for this reference app (fixtures/directory.json).
  const localDigest = `sha256:${packageId.slice(packageId.lastIndexOf(".") + 1)}-reference-digest`;
  const listed = (await (await request.get(`${GATEWAY}/packages`, { headers: headers() })).json()) as { packages: { packageId: string }[] };
  if (listed.packages.some((entry) => entry.packageId === packageId)) return;
  const answer = await request.post(`${GATEWAY}/packages/install`, {
    headers: headers(),
    data: { packageId, version: "1.0.0", localDigest },
  });
  expect(answer.ok(), `install answered ${String(answer.status())}: ${await answer.text()}`).toBe(true);
  installed.push(packageId);
}

/**
 * Change the app's language from Settings, as a person does. The write to the node is stopped here: the screen changes
 * without it, and a language stored on the shared node would override what other suites choose for their own pages.
 */
async function speakVietnamese(page: Page): Promise<void> {
  await page.route("**/preferences/experience.language", (route) => (route.request().method() === "GET" ? route.continue() : route.abort()));
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-experience").click();
  await page.locator("[data-segmented='language'] [data-segment='vi']").click();
  await expect(page.locator("html")).toHaveAttribute("lang", "vi");
}

const APPS: readonly {
  name: string;
  packageId?: string;
  ask: string;
  words: readonly (readonly [selector: string, english: string, vietnamese: string])[];
}[] = [
  {
    name: "spreadsheet",
    ask: "bảng tính tham chiếu",
    words: [["[data-sheet-import]", "Import CSV/TSV", "Nhập CSV/TSV"]],
  },
  {
    name: "text editor",
    ask: "mở trình soạn thảo văn bản",
    words: [
      ["[data-editor-open]", "Open file", "Mở tệp"],
      ["[data-editor-save]", "Save", "Lưu"],
    ],
  },
  {
    name: "image generator",
    packageId: "com.clarkcant.reference.image-generator",
    ask: "place widget com.clarkcant.reference.image-generator.main@1",
    words: [
      ["[data-image-generate]", "Create image", "Tạo ảnh"],
      ["#image-gallery-heading", "Images made", "Ảnh đã tạo"],
    ],
  },
  {
    name: "media render",
    packageId: "com.clarkcant.reference.media-render",
    ask: "place widget com.clarkcant.reference.media-render.main@1",
    words: [
      ["[data-media-pick]", "Choose a WAV file", "Chọn tệp WAV"],
      ["legend", "Render settings", "Thông số dựng"],
    ],
  },
  {
    name: "connected app",
    packageId: "com.clarkcant.reference.connected-app",
    ask: "widget công việc",
    words: [["[data-tasks-load]", "Load tasks", "Tải công việc"]],
  },
];

for (const app of APPS) {
  test(`the ${app.name} speaks the app's language, and follows it while open`, async ({ page, request }) => {
    test.setTimeout(180_000);
    const installed: string[] = [];
    try {
      if (app.packageId !== undefined) await install(request, app.packageId, installed);
      await page.addInitScript(() => {
        localStorage.setItem("cc_onboarded", "1");
        if (window.top === window && localStorage.getItem("cc.locale") === null) localStorage.setItem("cc.locale", "en");
      });
      await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
      await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
      const composer = page.locator("[data-composer='true']");
      await composer.fill(app.ask);
      await composer.press("Enter");
      const open = page.locator("[data-open-live]").last();
      await expect(open).toBeVisible({ timeout: 30_000 });
      await open.click();
      await expect(page.locator(FRAME)).toHaveAttribute("data-frame-status", "ready", { timeout: 30_000 });
      const widget: FrameLocator = page.frameLocator(`${FRAME} iframe`);
      for (const [selector, english] of app.words) await expect(widget.locator(selector).first()).toHaveText(english, { timeout: 30_000 });

      // The same frame is kept: what follows is the widget being told, not a new one reading the new language.
      await widget.locator("body").evaluate((body) => body.setAttribute("data-same-frame", "true"));
      await speakVietnamese(page);
      for (const [selector, , vietnamese] of app.words) await expect(widget.locator(selector).first()).toHaveText(vietnamese);
      await expect(widget.locator("body[data-same-frame='true']")).toHaveCount(1);
    } finally {
      for (const packageId of installed) {
        await request.post(`${GATEWAY}/packages/${encodeURIComponent(packageId)}/uninstall`, { headers: headers() });
      }
    }
  });
}
