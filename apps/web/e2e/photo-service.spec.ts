import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { startOwnNode } from "./own-node.ts";
import { formatFileSize } from "../../../packages/conversation-client/src/attachments.ts";
import { paintMarked, rgbaPng, startFakeImageService, type FakeImageService } from "../../runtime/src/test-support/fake-image-service.ts";

/**
 * Editing a photo through an image service, in a real browser, against a stand-in service on this machine.
 *
 * The journeys here start a node of their own, because two of the promises are about what a node does when it stops in
 * the middle: nothing is sent a second time, and the result still belongs to the version it was made from. The stand-in
 * lives in this process, so it outlasts every restart and can be asked how often it was really paid. No account, no key
 * of anyone's and no request beyond loopback is involved.
 */

const SHARED_PORT = process.env.CC_E2E_NODE_PORT;
const WEB_PORT = process.env.CC_E2E_WEB_PORT;
if (!SHARED_PORT || !WEB_PORT) throw new Error("Run the photo service journey through playwright.config.ts");
const NODE_PORT = Number(process.env.CC_E2E_PHOTO_SERVICE_NODE_PORT ?? 8886);
const OWN_GATEWAY = `http://127.0.0.1:${String(NODE_PORT)}`;
const KEY = "stand-in-key";

const WIDTH = 480;
const HEIGHT = 320;
/** The "bin": one red block on a flat blue scene. */
const BIN = { x: 300, y: 180, width: 60, height: 80 };
const BLUE = [40, 100, 160, 255];
const RED = [200, 30, 30, 255];
const GREEN = [20, 180, 40, 255];

function scene(): { name: string; mimeType: string; buffer: Buffer } {
  const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const inBin = x >= BIN.x && x < BIN.x + BIN.width && y >= BIN.y && y < BIN.y + BIN.height;
      pixels.set(inBin ? RED : BLUE, (y * WIDTH + x) * 4);
    }
  }
  return { name: "bai-bien.png", mimeType: "image/png", buffer: rgbaPng(WIDTH, HEIGHT, pixels) };
}
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** What the preview, or a PNG that was exported, shows inside the bin and beside it. Nothing while the photo is read. */
async function shown(page: Page, exported?: Buffer): Promise<{ bin: number[]; sky: number[] } | undefined> {
  return page.evaluate(async ({ encoded, bin }) => {
    let canvas = document.querySelector<HTMLCanvasElement>("[data-photo-preview]");
    if (encoded) {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))], { type: "image/png" }));
      canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d")!.drawImage(image, 0, 0);
    }
    const context = canvas?.getContext("2d");
    if (!context) return undefined;
    const at = (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data];
    return { bin: at(bin.x + 20, bin.y + 20), sky: at(20, 20) };
  }, { encoded: exported?.toString("base64"), bin: BIN });
}

/** The colour a brightness step makes of one that was there before. */
const lit = (color: number[], brightness: number): number[] =>
  color.map((value, channel) => channel === 3 ? value : Math.max(0, Math.min(255, Math.round(value + brightness * 255 / 100))));

function tokenIn(dataDir: string): string {
  const { localToken } = JSON.parse(readFileSync(join(dataDir, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof localToken !== "string" || !localToken) throw new Error("No local token");
  return localToken;
}

async function open(page: Page, gateway: string, token: string): Promise<void> {
  await page.goto(`/?token=${token}&gateway=${encodeURIComponent(gateway)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function attach(page: Page, gateway: string): Promise<{ attachmentId: string; conversationId: string; digest: string }> {
  const source = scene();
  const uploaded = page.waitForResponse((r) => r.url() === `${gateway}/attachments` && r.request().method() === "POST");
  await page.locator("[data-attachment-input]").setInputFiles(source);
  const response = await uploaded;
  const { attachmentRef } = await response.json() as { attachmentRef: { attachmentId: string } };
  const { conversationId } = response.request().postDataJSON() as { conversationId: string };
  await expect(page.locator("[data-attachment-chip]")).toHaveAttribute("data-attachment-state", "ready");
  return { attachmentId: attachmentRef.attachmentId, conversationId, digest: sha256(source.buffer) };
}

async function type(page: Page, text: string): Promise<void> {
  const composer = page.locator("[data-composer]");
  await composer.fill(text);
  await composer.press("Enter");
}

async function markBin(editor: Locator, { x, y, width, height } = BIN): Promise<void> {
  for (const [key, value] of Object.entries({ width, height, x, y })) {
    const input = editor.locator(`[data-photo-region="${key}"]`);
    await input.fill(String(value));
    await input.press("Enter");
    await expect(input).toHaveValue(String(value));
  }
}

test("with no image service set up, a typed command brightens at once and says what the removal still needs", async ({ page }) => {
  const token = tokenIn(join(process.cwd(), ".data", "e2e"));
  const gateway = `http://127.0.0.1:${SHARED_PORT}`;
  await open(page, gateway, token);
  const { attachmentId } = await attach(page, gateway);
  await type(page, "Làm sáng ảnh này, xoá thùng rác bên cạnh");

  const editor = page.locator("[data-photo-editor]");
  await expect(editor).toHaveAttribute("data-photo-editor", attachmentId);
  await expect(editor.locator("[data-photo-brightness]")).toHaveValue("10");
  await expect.poll(() => shown(page)).toEqual({ bin: lit(RED, 10), sky: lit(BLUE, 10) });
  await expect(page.locator("[data-composer]")).toHaveValue("");
  await expect(page.locator('[data-role="user"]')).toHaveCount(0);

  const service = editor.locator('[data-photo-service="no-key"]');
  await expect(service).toContainText("Chưa có dịch vụ ảnh nào sẵn sàng");
  await expect(service).toContainText("Black Forest Labs");
  // The rest of the request is not lost: the area can still be filled on this device, for free.
  await markBin(editor);
  await editor.locator("[data-photo-run]").click();
  await editor.locator("[data-photo-result] [data-photo-adopt]").click();
  await expect.poll(() => shown(page)).toEqual({ bin: lit(BLUE, 10), sky: lit(BLUE, 10) });

  // The way to set it up is one press, and the photo's versions are still there afterwards.
  await editor.locator("[data-photo-remove]").click();
  await editor.locator("[data-photo-service-settings]").click();
  await expect(page.locator('[data-photo-edits-settings="true"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("[data-photo-edit]").click();
  await expect.poll(() => shown(page)).toEqual({ bin: lit(BLUE, 10), sky: lit(BLUE, 10) });
});

test("beside a screenshot, words that do not name the photo reach Clark", async ({ page }) => {
  const gateway = `http://127.0.0.1:${SHARED_PORT}`;
  await open(page, gateway, tokenIn(join(process.cwd(), ".data", "e2e")));
  await attach(page, gateway);
  await type(page, "Tăng độ tương phản");
  await expect(page.locator('[data-role="user"]').last()).toContainText("Tăng độ tương phản");
  await expect(page.locator("[data-photo-editor]")).toHaveCount(0);
});

test("a photo held in a signed-in browser waits for its upload, then is edited through the service there", async ({ browser }) => {
  test.setTimeout(120_000);
  const service = await startFakeImageService({ render: (submission) => paintMarked(submission, GREEN, [1, 2, 3, 255]) });
  const node = await startOwnNode("home-server", { CC_IMAGE_EDIT_FIXTURE: "1", CC_IMAGE_EDIT_FIXTURE_ORIGIN: service.origin });
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    const { links } = (await node.cli("web", "code")) as { links: string[] };
    await page.goto(links[0]!);
    const start = page.locator("[data-onboarding-start]");
    await expect(start.or(page.locator("[data-composer]"))).toBeVisible({ timeout: 20_000 });
    if (await start.isVisible()) await start.click();
    const uploads: string[] = [];
    page.on("request", (request) => { if (request.method() === "POST") uploads.push(new URL(request.url()).pathname); });

    const source = scene();
    await page.locator("[data-attachment-input]").setInputFiles(source);
    await expect(page.locator("[data-attachment-chip]")).toHaveAttribute("data-attachment-state", "local");
    await type(page, "Làm sáng ảnh này, xoá thùng rác bên cạnh");
    // Neither uploaded nor sent to Clark as a message: the person is told what the edit waits for.
    await expect(page.locator("[data-photo-choose]")).toContainText("Ảnh này chưa được tải lên");
    await expect(page.locator("[data-composer]")).toHaveValue("Làm sáng ảnh này, xoá thùng rác bên cạnh");
    expect(uploads.filter((path) => path === "/attachments" || path.endsWith("/messages"))).toEqual([]);

    await page.locator("[data-transfer-upload]").click();
    await expect(page.locator("[data-attachment-chip]")).toHaveAttribute("data-attachment-state", "ready");
    await page.locator("[data-photo-edit]").click();
    const editor = page.locator("[data-photo-editor]");
    await expect(editor.locator("[data-photo-brightness]")).toHaveValue("10");
    await editor.locator("[data-photo-service-settings]").click();
    const settings = page.locator('[data-photo-edits-settings="true"]');
    await settings.locator("[data-photo-edits-key]").fill(KEY);
    await settings.locator("[data-photo-edits-save-key]").click();
    await expect(settings.locator('[data-photo-edits-key="saved"]')).toHaveValue("");
    await page.keyboard.press("Escape");

    await page.locator("[data-photo-edit]").click();
    await editor.locator("[data-photo-remove]").click();
    await markBin(editor);
    // Two presses in one breath are one paid request.
    await editor.locator("[data-photo-service-allow]").dblclick();
    await editor.locator("[data-photo-result] [data-photo-adopt]").click();
    await expect.poll(() => shown(page)).toEqual({ bin: GREEN, sky: lit(BLUE, 10) });
    await editor.locator("[data-photo-undo]").click();
    await expect.poll(() => shown(page)).toEqual({ bin: lit(RED, 10), sky: lit(BLUE, 10) });
    expect(service.submissions).toHaveLength(1);
    await expect(page.locator('[data-role="user"]')).toHaveCount(0);

    // Nothing of the key or the picture is in what the node printed.
    expect(node.output()).toContain("listening on");
    expect(node.output()).not.toContain(KEY);
    expect(node.output()).not.toContain(service.submissions[0]!.image.toString("base64").slice(0, 60));

    // Over plain http from another computer a page has no digest of its own. The editor works it out and opens as usual.
    const insecure = await context.newPage();
    await insecure.addInitScript(() => {
      Object.defineProperty(window, "isSecureContext", { value: false });
      Object.defineProperty(Crypto.prototype, "subtle", { value: undefined });
    });
    await insecure.goto(node.origin);
    await insecure.locator("[data-photo-edits-open]").first().click();
    await expect(insecure.locator("[data-photo-editor] [data-photo-preview]")).toBeVisible();
    await expect(insecure.locator("[data-photo-error]")).toHaveCount(0);
  } finally {
    await context.close();
    await node.stop();
    await service.close();
  }
});

test.describe("with a service", () => {
  test.describe.configure({ mode: "serial", timeout: 150_000 });
  let dataDir: string;
  let service: FakeImageService;
  let node: ChildProcess | undefined;

  async function startNode(): Promise<void> {
    const blank = ["GEMINI_API_KEY", "TYPESAFE_API_KEY", "OPENROUTER_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLARKCANT_DECISION_PROVIDER"];
    const child = spawn(process.execPath, [
      "apps/runtime/src/main.ts", "--data-dir", dataDir, "--port", String(NODE_PORT), "--label", "photo-service-node", "--no-env-file",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ...Object.fromEntries(blank.map((name) => [name, ""])),
        CC_VOICE_FIXTURE: "1",
        CC_MODEL_FIXTURE: "1",
        CC_SESSION_FIXTURE: "1",
        CC_IMAGE_EDIT_FIXTURE: "1",
        CC_IMAGE_EDIT_FIXTURE_ORIGIN: service.origin,
        CC_OFFICIAL_MARKETPLACE: "off",
        CC_APP_ORIGIN: `http://127.0.0.1:${WEB_PORT!}`,
      },
      stdio: "ignore",
    });
    node = child;
    await expect.poll(async () => {
      if (child.exitCode !== null) throw new Error(`the node stopped with ${String(child.exitCode)}`);
      return (await fetch(`${OWN_GATEWAY}/health`).catch(() => undefined))?.status;
    }, { timeout: 30_000 }).toBe(200);
  }

  /** Killed, not asked: a node that crashes gets no chance to write down what it was doing. */
  async function killNode(): Promise<void> {
    const child = node;
    node = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await gone;
  }

  const authorized = () => ({ authorization: `Bearer ${tokenIn(dataDir)}` });
  const api = async (path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> => fetch(`${OWN_GATEWAY}${path}`, {
    method: init.method ?? "GET",
    headers: { ...authorized(), ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  async function expectOriginalKept(attachmentId: string, digest: string): Promise<void> {
    const stored = await api(`/attachments/${encodeURIComponent(attachmentId)}/content`);
    expect(stored.status).toBe(200);
    expect(sha256(new Uint8Array(await stored.arrayBuffer()))).toBe(digest);
  }
  type Kept = {
    requestId: string; state: string; decision: string; providerRequestId?: string; inputDigest: string;
    source: { revisionId: string; digest: string }; transformations: { kind: string }[]; region: object; retryOf?: string;
  };
  const keptEdits = async (attachmentId: string): Promise<Kept[]> =>
    ((await (await api(`/image-edits?attachment=${encodeURIComponent(attachmentId)}`)).json()) as { edits: Kept[] }).edits;

  test.beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "clarkcant-photo-service-"));
    // It redraws the whole picture, as a real one does, so what it changed outside the mark must not reach the photo.
    service = await startFakeImageService({ render: (submission) => paintMarked(submission, GREEN, [1, 2, 3, 255]) });
    await startNode();
  });
  test.afterAll(async () => {
    await killNode();
    await service.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  test.beforeEach(async ({ page }) => {
    service.outcome = "ready";
    service.onSubmit = "accept";
    service.submissions.length = 0;
    await open(page, OWN_GATEWAY, tokenIn(dataDir));
  });

  test("a spoken edit brightens, a result that arrives late stays its own version, and one request is paid for once", async ({ page }) => {
    const { attachmentId, conversationId, digest } = await attach(page, OWN_GATEWAY);
    const editor = page.locator("[data-photo-editor]");

    await test.step("the key is entered once, in Settings", async () => {
      await page.locator("[data-photo-edit]").click();
      await editor.locator("[data-photo-remove]").click();
      await editor.locator("[data-photo-service-settings]").click();
      const settings = page.locator('[data-photo-edits-settings="true"]');
      await settings.locator("[data-photo-edits-key]").fill(KEY);
      await settings.locator("[data-photo-edits-save-key]").click();
      await expect(settings.locator('[data-photo-edits-key="saved"]')).toHaveValue("");
      await expect(settings.getByRole("switch")).not.toBeChecked();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await page.locator("[data-photo-edit]").click();
    });

    await test.step("one spoken sentence brightens the photo and asks where the object is", async () => {
      const scripted = await page.request.post(`${OWN_GATEWAY}/voice-fixture/words`, {
        headers: authorized(), data: { words: "Làm sáng ảnh này, xoá thùng rác bên cạnh" },
      });
      expect(scripted.status()).toBe(200);
      await editor.locator("[data-photo-voice]").press("Enter");
      await expect(editor.locator("[data-photo-voice-notice]")).toContainText("Độ sáng 10. Khoanh sát vật thể", { timeout: 30_000 });
      await expect(editor.locator("[data-photo-brightness]")).toHaveValue("10");
      await markBin(editor);
    });

    const boundary = editor.locator('[data-photo-service="offer"]');
    await test.step("before the first send, the host says what leaves, to whom and at what price", async () => {
      await expect(boundary).toContainText("bai-bien.png");
      await expect(boundary).toContainText("Bản sửa 1");
      await expect(boundary).toContainText("Black Forest Labs");
      await expect(boundary).toContainText("gửi toàn bộ “Bản sửa 1”, 480 × 320, tệp PNG");
      await expect(boundary).toContainText(`Gửi tới ${new URL(service.origin).host}: ảnh trên và vị trí vùng đã khoanh. Không gửi tên tệp, lời của bạn`);
      await expect(boundary).toContainText("Giá niêm yết khoảng");
      expect(service.submissions).toHaveLength(0);
      await page.screenshot({ path: test.info().outputPath("boundary.png") });
    });

    service.outcome = "hold";
    const asked = await editor.getAttribute("data-photo-revision");
    await boundary.locator("[data-photo-service-allow]").click();
    const working = editor.locator('[data-photo-service-phase="working"]');
    await expect(working).toContainText("Bạn cứ chỉnh tiếp");
    await expect(working).toHaveAttribute("data-photo-input", asked!);
    await expect.poll(() => service.submissions.length).toBe(1);
    const requestId = await working.getAttribute("data-photo-service-request");

    await test.step("the photo is edited, a task finishes and a message arrives while the service works", async () => {
      await editor.locator("[data-photo-brightness]").fill("-20");
      const task = await api("/background-sessions", { method: "POST", body: { conversationId, text: "sửa lỗi trong kho mã" } });
      expect(task.status).toBe(202);
      const message = await api(`/conversations/${conversationId}/messages`, { method: "POST", body: { text: "chào Clark" } });
      expect(message.ok).toBe(true);
      await expect.poll(async () => JSON.stringify(await (await api(`/conversations/${conversationId}/timeline`)).json()), { timeout: 20_000 })
        .toContain("việc nền đã xong");
      // Closing and opening the editor again is a change of focus too.
      await page.keyboard.press("Escape");
      await expect(editor).toBeHidden();
      await expect(page.locator('[data-photo-edits-state="working"]')).toBeVisible();
      await page.locator("[data-photo-edit]").click();
    });
    await expect(working).toHaveAttribute("data-photo-input", asked!);
    const later = await editor.getAttribute("data-photo-revision");
    expect(later).not.toBe(asked);

    service.outcome = "ready";
    const result = editor.locator("[data-photo-result]");
    await expect(result).toHaveAttribute("data-photo-input", asked!, { timeout: 15_000 });
    await expect(result).toHaveAttribute("data-photo-result", requestId!);
    await test.step("the late result is compared beside the current version, which it did not replace", async () => {
      await expect(result.locator("[data-photo-service-late]")).toContainText("Bản sửa 1");
      await expect(result.locator("[data-photo-service-charge]")).toHaveAttribute("data-photo-service-charge", "reported");
      await expect(editor).toHaveAttribute("data-photo-revision", later!);
      expect(await shown(page)).toEqual({ bin: lit(RED, -20), sky: lit(BLUE, -20) });
      await result.locator("[data-photo-view-result]").click();
      // Made from the brighter version it was asked for, with nothing the service redrew outside the mark.
      await expect.poll(() => shown(page)).toEqual({ bin: GREEN, sky: lit(BLUE, 10) });
      await page.screenshot({ path: test.info().outputPath("late-result.png") });
      await result.locator("[data-photo-view-result]").click();
      await expect.poll(() => shown(page)).toEqual({ bin: lit(RED, -20), sky: lit(BLUE, -20) });
    });

    await test.step("adopting is explicit, and undoing says that it refunds nothing", async () => {
      await result.locator("[data-photo-adopt]").click();
      await expect(editor).toHaveAttribute("data-photo-revision", requestId!);
      await expect.poll(() => shown(page)).toEqual({ bin: GREEN, sky: lit(BLUE, 10) });
      await editor.locator("[data-photo-undo]").click();
      await expect(editor).toHaveAttribute("data-photo-revision", later!);
      await expect.poll(() => shown(page)).toEqual({ bin: lit(RED, -20), sky: lit(BLUE, -20) });
      await expect(editor.getByText("Hoàn tác không hoàn lại phí dịch vụ đã tính")).toBeVisible();
      await expect.poll(async () => (await keptEdits(attachmentId))[0]?.decision).toBe("open");
      await editor.locator("[data-photo-redo]").click();
      await expect.poll(async () => (await keptEdits(attachmentId))[0]?.decision).toBe("adopted");
    });

    await test.step("the export is a copy with the result in it", async () => {
      const [copy] = await Promise.all([page.waitForEvent("download"), editor.locator("[data-photo-export]").click()]);
      expect(copy.suggestedFilename()).toBe("bai-bien-edited.png");
      expect(await shown(page, readFileSync(await copy.path()))).toEqual({ bin: GREEN, sky: lit(BLUE, 10) });
      await expect.poll(async () => (await keptEdits(attachmentId))[0]?.decision).toBe("exported");
    });

    await test.step("after a reload and a restart the original, the record and the bill are what they were", async () => {
      const before = await keptEdits(attachmentId);
      await page.reload();
      await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
      await killNode();
      await startNode();
      await expectOriginalKept(attachmentId, digest);
      expect(await keptEdits(attachmentId)).toEqual(before);
      expect(before).toMatchObject([{
        requestId, state: "ready", providerRequestId: service.submissions[0]!.id, region: BIN,
        source: { revisionId: asked, digest: `sha256:${digest}` },
        inputDigest: `sha256:${sha256(service.submissions[0]!.image)}`,
        transformations: [{ kind: "adjust", brightness: 10, contrast: 0 }],
      }]);
      expect(service.submissions).toHaveLength(1);
      expect(service.submissions[0]!.key).toBe(KEY);
    });
  });

  test("a node that dies while the service works finds the same request again and offers its result", async ({ page }) => {
    const { attachmentId, digest } = await attach(page, OWN_GATEWAY);
    await type(page, "làm sáng ảnh này và xóa thùng rác");
    const editor = page.locator("[data-photo-editor]");
    await expect(editor.locator("[data-photo-brightness]")).toHaveValue("10");
    await markBin(editor);
    service.outcome = "hold";
    // Allowed in the journey before this one: a second edit is one press, with no question.
    await expect(editor.locator('[data-photo-service="allowed"]')).toContainText("Black Forest Labs");
    await editor.locator("[data-photo-service-send]").click();
    await expect.poll(() => service.submissions.length).toBe(1);
    await expect.poll(async () => (await keptEdits(attachmentId))[0]?.providerRequestId).toBe(service.submissions[0]!.id);

    await killNode();
    await expect(editor.locator('[data-photo-service-phase="working"]')).toContainText("tạm mất kết nối", { timeout: 15_000 });
    await startNode();
    await page.reload();
    await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });

    // The page forgot the photo. The node did not, and the service is still working on the one request.
    const row = page.locator("[data-photo-edits-item]").filter({ hasText: "bai-bien.png" });
    await expect(row).toHaveAttribute("data-photo-edits-state", "working", { timeout: 15_000 });
    // The conversation does not call the outcome unknown while the node is finding it out.
    await expect(page.locator("[data-role]")).toHaveCount(0);
    service.outcome = "ready";
    await expect(row).toHaveAttribute("data-photo-edits-state", "ready", { timeout: 15_000 });
    await row.locator("[data-photo-edits-open]").click();
    await expect(editor.locator("[data-photo-brightness]")).toHaveValue("10");
    await expect.poll(() => shown(page)).toEqual({ bin: lit(RED, 10), sky: lit(BLUE, 10) });
    await editor.locator("[data-photo-result] [data-photo-adopt]").click();
    await expect.poll(() => shown(page)).toEqual({ bin: GREEN, sky: lit(BLUE, 10) });
    await expect.poll(async () => (await keptEdits(attachmentId))[0]?.decision).toBe("adopted");

    // Not exported yet, so another reload still leads back to the version in use.
    await page.reload();
    await expect(row).toHaveAttribute("data-photo-edits-state", "adopted", { timeout: 15_000 });
    await row.locator("[data-photo-edits-open]").click();
    await expect.poll(() => shown(page)).toEqual({ bin: GREEN, sky: lit(BLUE, 10) });
    await page.keyboard.press("Escape");
    await page.screenshot({ path: test.info().outputPath("unfinished.png") });
    await row.locator("[data-photo-edits-discard]").click();
    await expect(row).toHaveCount(0);

    expect(service.submissions).toHaveLength(1);
    await expectOriginalKept(attachmentId, digest);
  });

  test("by keyboard on a narrow screen, a lost answer is never sent again until the person chooses to pay again", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => localStorage.setItem("cc.locale", "en"));
    await page.reload();
    await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
    const { attachmentId, digest } = await attach(page, OWN_GATEWAY);
    await type(page, "Remove the trash can from this photo");
    const editor = page.locator("[data-photo-editor]");
    await markBin(editor);
    service.onSubmit = "drop";
    const send = editor.locator("[data-photo-service-send]");
    await expect(send).toHaveText("Remove with FLUX Erase");
    // Disabled until the copy that would be sent is ready, and a disabled button takes no focus.
    await expect(send).toBeEnabled();
    await send.focus();
    await page.keyboard.press("Enter");

    const unknown = editor.locator('[data-photo-service-phase="unknown"]');
    await expect(unknown).toHaveAttribute("data-photo-service-reason", "no-answer", { timeout: 20_000 });
    await expect(unknown).toContainText("won’t send it again by itself");
    await expect(unknown).toContainText("may have charged");
    // The pressed button is gone. Focus stayed with the photo's tools, one Tab from what can be done now.
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest("[data-photo-editor]") !== null)).toBe(true);
    await expect(unknown.locator("[data-photo-service-check]")).toHaveCount(0);

    await page.reload();
    const row = page.locator("[data-photo-edits-item]");
    await expect(row).toHaveAttribute("data-photo-edits-state", "unknown", { timeout: 15_000 });
    expect(service.submissions).toHaveLength(1);
    await row.locator("[data-photo-edits-open]").focus();
    await page.keyboard.press("Enter");
    const again = unknown.locator("[data-photo-service-again]");
    await expect(again).toHaveText("Send again (may charge again)");
    await page.screenshot({ path: test.info().outputPath("unknown-narrow.png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    service.onSubmit = "accept";
    for (let presses = 0; presses < 20 && !(await again.evaluate((button) => button === document.activeElement)); presses++) {
      await page.keyboard.press("Tab");
    }
    await expect(again).toBeFocused();
    expect(await again.evaluate((button) => getComputedStyle(button).outlineStyle)).not.toBe("none");
    expect(await editor.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
    await page.keyboard.press("Enter");

    const result = editor.locator("[data-photo-result]");
    await expect(result).toContainText("FLUX Erase finished", { timeout: 15_000 });
    expect(service.submissions).toHaveLength(2);
    const [retry, first] = await keptEdits(attachmentId);
    expect(retry).toMatchObject({ state: "ready", retryOf: first!.requestId });
    expect(first).toMatchObject({ state: "unknown", decision: "discarded" });
    await result.locator("[data-photo-discard]").press("Enter");
    await expect(result).toHaveCount(0);
    await expect(editor.locator("[data-photo-remove]")).toBeVisible();
    await expect.poll(() => shown(page)).toEqual({ bin: RED, sky: BLUE });
    await expectOriginalKept(attachmentId, digest);
  });

  /** What the preview shows at a place given as a share of its width and height. */
  const near = async (page: Page, x: number, y: number, color: number[]): Promise<void> => {
    await expect.poll(async () => {
      const seen = await page.locator("[data-photo-preview]").evaluate((canvas: HTMLCanvasElement, at) =>
        [...canvas.getContext("2d")!.getImageData(Math.floor(at.x * canvas.width), Math.floor(at.y * canvas.height), 1, 1).data], { x, y });
      // A JPEG gives back almost, and not exactly, the color that was put in.
      return Math.max(...seen.map((value, channel) => Math.abs(value - color[channel]!)));
    }).toBeLessThanOrEqual(6);
  };
  /** The key is saved, and sending was agreed to before or not. */
  const setUp = async (allowed: boolean) => {
    const { offer: { id: provider, boundary } } = await (await api("/image-edits/provider")).json() as { offer: { id: string; boundary: string } };
    expect((await api("/image-edits/key", { method: "PUT", body: { provider, value: KEY } })).ok).toBe(true);
    const saved = await api("/preferences/images.editProvider", { method: "PUT", body: { value: allowed ? { provider, boundary } : null } });
    expect(saved.ok, await saved.text()).toBe(true);
  };

  test("a camera's JPEG goes to the service as a copy, exactly the one that was shown and agreed to", async ({ page }) => {
    await setUp(false);
    const { name, buffer } = scene();
    // The same scene as a camera held on its side writes it, so upright it is 320 by 480 and the bin is at the left.
    const jpeg = Buffer.from(await page.evaluate(async (png) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: "image/png" }));
      const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
      canvas.getContext("2d")!.drawImage(image, 0, 0);
      return canvas.toDataURL("image/jpeg", 1).split(",")[1]!;
    }, buffer.toString("base64")), "base64");
    const note = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), Buffer.from("49492a00080000000100120103000100000006000000000000000000", "hex")]);
    const head = Buffer.from([0xff, 0xe1, 0, note.length + 2]);
    const photo = Buffer.concat([jpeg.subarray(0, 2), head, note, jpeg.subarray(2)]);
    const upright = { x: HEIGHT - BIN.y - BIN.height, y: BIN.x, width: BIN.height, height: BIN.width };
    const uploaded = page.waitForResponse((r) => r.url() === `${OWN_GATEWAY}/attachments` && r.request().method() === "POST");
    await page.locator("[data-attachment-input]").setInputFiles({ name: name.replace("png", "jpg"), mimeType: "image/jpeg", buffer: photo });
    const { attachmentRef: { attachmentId } } = await (await uploaded).json() as { attachmentRef: { attachmentId: string } };
    await expect(page.locator("[data-attachment-chip]")).toHaveAttribute("data-attachment-state", "ready");
    await type(page, "Làm sáng ảnh này, xoá thùng rác bên cạnh");
    const editor = page.locator("[data-photo-editor]");
    await expect(editor.locator("[data-photo-size]")).toHaveText("320 × 480");
    await markBin(editor, upright);

    const offer = editor.locator('[data-photo-service="offer"]');
    const allow = offer.locator("[data-photo-service-allow]");
    const said = editor.locator('[data-photo-service="allowed"]');
    await test.step("the question says that a copy leaves, to whom, how large it is and what it may cost", async () => {
      await expect(allow).toBeEnabled();
      await expect(offer).toContainText("Ảnh bai-bien.jpg: gửi một bản sao PNG tui tạo từ toàn bộ “Bản sửa 1”, 320 × 480,");
      await expect(offer).toContainText(`Gửi tới ${new URL(service.origin).host}: ảnh trên`);
      await expect(offer).toContainText("Giá niêm yết khoảng");
      await page.screenshot({ path: test.info().outputPath("copy-offer.png") });
    });

    await test.step("a photo that changes while the agreement is saved is not sent", async () => {
      let release: () => void = () => undefined;
      const changed = new Promise<void>((resolve) => { release = resolve; });
      await page.route("**/preferences/images.editProvider", async (route) => {
        await changed;
        await route.continue();
      });
      await allow.click();
      await editor.locator("[data-photo-brightness]").fill("30");
      release();
      await expect(editor.getByText("đã đổi sau khi bạn bấm gửi, nên tui chưa gửi gì")).toBeVisible();
      await page.unroute("**/preferences/images.editProvider");
      await editor.locator("[data-photo-undo]").click();
      expect(service.submissions).toHaveLength(0);
    });

    await test.step("a copy that does not fit the attached photo is refused by the computer, in plain words", async () => {
      await page.route("**/image-edits", async (route) => {
        const { source: { copy: _copy, ...source }, ...request } = route.request().postDataJSON() as { source: { copy?: object } };
        await route.continue({ postData: JSON.stringify({ ...request, source }) });
      });
      // What was agreed to stands, so it is not asked for a second time.
      await said.locator("[data-photo-service-send]").click();
      const refused = editor.locator('[data-photo-service-code="IMAGE_EDIT_SOURCE_MISMATCH"]');
      await expect(refused).toContainText("không khớp với ảnh đã đính kèm, nên tui chưa gửi gì");
      await page.unroute("**/image-edits");
      expect(service.submissions).toHaveLength(0);
      await refused.locator("[data-photo-service-mark]").click();
    });

    await test.step("what is sent is the copy whose size was shown", async () => {
      const send = said.locator("[data-photo-service-send]");
      await expect(send).toBeEnabled();
      await expect(said).toContainText(`Gửi tới Black Forest Labs (${new URL(service.origin).host}): một bản sao PNG tui tạo từ toàn bộ “Bản sửa 1”`);
      const words = await said.innerText();
      await send.click();
      await expect.poll(() => service.submissions.length).toBe(1);
      const { image } = service.submissions[0]!;
      expect(words).toContain(formatFileSize(image.length));
      expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([320, 480]);
      await editor.locator("[data-photo-result] [data-photo-adopt]").click();
      await near(page, 0.3, 0.7, GREEN);
      await near(page, 0.9, 0.1, lit(BLUE, 10));
    });

    await test.step("the record names the copy and the original, and a reload leads back to the edited photo", async () => {
      const edits = async () => ((await (await api(`/image-edits?attachment=${encodeURIComponent(attachmentId)}&copies=1`)).json()) as { edits: Kept[] }).edits;
      await expect.poll(async () => (await edits())[0]?.decision).toBe("adopted");
      expect((await edits())[0]).toMatchObject({
        state: "ready", inputDigest: `sha256:${sha256(service.submissions[0]!.image)}`,
        source: { digest: `sha256:${sha256(photo)}`, copy: { from: "image/jpeg" } },
      });
      await page.reload();
      const row = page.locator("[data-photo-edits-item]").filter({ hasText: "bai-bien.jpg" });
      await expect(row).toHaveAttribute("data-photo-edits-state", "adopted", { timeout: 15_000 });
      await row.locator("[data-photo-edits-open]").click();
      await near(page, 0.3, 0.7, GREEN);
      await editor.locator("[data-photo-undo]").click();
      await near(page, 0.3, 0.7, lit(RED, 10));
      await expectOriginalKept(attachmentId, sha256(photo));
      await page.keyboard.press("Escape");
      await row.locator("[data-photo-edits-discard]").click();
      await expect(row).toHaveCount(0);
      expect(service.submissions).toHaveLength(1);
    });
  });

  test("of a photo larger than the service takes, only the part around the mark is sent and comes back in its place", async ({ page }) => {
    await setUp(true);
    const [width, height] = [2400, 2000];
    const bin = { x: 2000, y: 1500, width: 100, height: 100 };
    const pixels = new Uint8Array(width * height * 4);
    for (let at = 0; at < pixels.length; at += 4) pixels.set(BLUE, at);
    for (let y = bin.y; y < bin.y + bin.height; y++) for (let x = bin.x; x < bin.x + bin.width; x++) pixels.set(RED, (y * width + x) * 4);
    await page.locator("[data-attachment-input]").setInputFiles({ name: "rong.png", mimeType: "image/png", buffer: rgbaPng(width, height, pixels) });
    await expect(page.locator("[data-attachment-chip]")).toHaveAttribute("data-attachment-state", "ready");
    await type(page, "Xoá thùng rác trong ảnh này");
    const editor = page.locator("[data-photo-editor]");
    await expect(editor.locator('[data-photo-service="mark-first"]')).toContainText("Hãy khoanh vật thể trước");
    await markBin(editor, bin);
    const said = editor.locator('[data-photo-service="allowed"]');
    await expect(said).toContainText("một bản sao PNG chỉ gồm phần 2000 × 2000 quanh vùng khoanh của “Ảnh gốc”");
    await said.locator("[data-photo-service-send]").click();
    await expect.poll(() => service.submissions.length).toBe(1);
    const { image } = service.submissions[0]!;
    expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([2000, 2000]);
    const result = editor.locator("[data-photo-result]");
    await expect(result).toBeVisible({ timeout: 30_000 });
    // Meanwhile it is discarded on another screen that has the photo open. It is still here, and only here.
    const requestId = await result.getAttribute("data-photo-result");
    expect((await api(`/image-edits/${requestId!}/decision`, { method: "POST", body: { decision: "discarded" } })).ok).toBe(true);
    await result.locator("[data-photo-adopt]").click();
    await expect(editor.getByText("chỉ còn trong cửa sổ này")).toBeVisible();
    await expect(editor.locator("[data-photo-size]")).toHaveText("2400 × 2000");
    await near(page, 2050 / width, 1550 / height, GREEN);
    // Neither what lies beyond the part nor what the service redrew around the mark is touched.
    for (const [x, y] of [[100, 100], [1900, 1550], [2050, 1650]] as const) await near(page, x / width, y / height, BLUE);

    // Cut to a square, only what is still shown would leave.
    await editor.locator("[data-photo-square]").click();
    await editor.locator("[data-photo-remove]").click();
    await expect(said).toContainText("toàn bộ “Bản sửa 2”, 2000 × 2000, tệp PNG");
    expect(service.submissions).toHaveLength(1);
  });
});
