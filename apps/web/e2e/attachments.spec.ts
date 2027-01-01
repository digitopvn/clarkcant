import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { ATTACHMENT_LIMITS } from "@clarkcant/contracts";

import { closePageAfterEach } from "./close-page.ts";
import { holdVoiceAudio } from "./hold-voice-audio.ts";

closePageAfterEach();

/**
 * Attaching files, in a real browser.
 *
 * This is the half a person sees: the chip, the refusal, the send, and the timeline afterwards — including
 * after a reload, which is what separates an attachment that was stored from one that was merely on screen.
 *
 * What this file deliberately does **not** claim is that a file's content reaches the model. The fixture
 * model runs `composeFromIntent` before the model turn and never sees the assembled prompt, so no browser
 * assertion could settle it. That evidence is `apps/runtime/test/attachment-in-turn.spec.ts`, at the adapter
 * seam where the prompt is observable; the two files are the two halves and neither stands alone.
 *
 * Every file here is fabricated on the spot. Nothing reads from disk, so the suite does not depend on a
 * fixture that could be edited later to make it pass.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") {
    throw new Error("the node's identity file has no local token");
  }
  return parsed.localToken;
}

/** Open the app against the node this run started. The token is never logged or screenshotted. */
async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator("[data-composer]")).toBeVisible();
}

/** A one-pixel PNG. Small enough to embed, real enough that a browser decodes it and reports a width. */
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

const TEXT = { name: "ghi-chu.md", mimeType: "text/markdown", buffer: Buffer.from("# Ghi chú\nnội dung thử.\n") };
const IMAGE = { name: "anh.png", mimeType: "image/png", buffer: Buffer.from(PNG_BASE64, "base64") };

/**
 * A PDF with one line of text, built here rather than committed as a binary.
 *
 * The journey is about the node reading a PDF, and a fixture that can be read at a glance is one that can be corrected
 * at a glance. The content stream is uncompressed so the text is visible in this file.
 */
const PDF = {
  name: "tai-lieu.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.from(
    [
      "%PDF-1.4",
      "4 0 obj << /Length 44 >>",
      "stream",
      "BT (Noi dung trong PDF) Tj ET",
      "endstream",
      "endobj",
      "trailer << /Root 1 0 R >>",
      "%%EOF",
    ].join("\n"),
    "latin1",
  ),
};

/**
 * A file over the ceiling, built once for the whole file.
 *
 * Allocating and sending 26 MB is the slowest thing here, and two tests need it; making the buffer a shared
 * constant means the cost is paid once. Nothing is ever uploaded for it — the client refuses it from the
 * size alone — so the bytes never cross the wire.
 */
const OVERSIZED = {
  name: "to.txt",
  mimeType: "text/plain",
  buffer: Buffer.alloc(ATTACHMENT_LIMITS.maxBytes + 1024, 65),
};

async function attach(page: Page, files: readonly { name: string; mimeType: string; buffer: Buffer }[]): Promise<void> {
  await page.locator("[data-attachment-input]").setInputFiles([...files]);
}

function chips(page: Page) {
  return page.locator("[data-attachment-chip]");
}

async function send(page: Page, text: string): Promise<void> {
  await expect(page.locator('[data-attachment-chip][data-attachment-state="checking"]')).toHaveCount(0);
  await page.locator("[data-composer]").click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

test("the attach button is enabled and offers a file input", async ({ page }) => {
  await openApp(page);

  await expect(page.locator("[data-attachment-input]")).toHaveCount(1);

  const button = page.locator('button[aria-label="Đính kèm"]');
  await expect(button).toBeEnabled();
  // The old button said the feature did not exist. A disabled control that still explains itself is what a
  // person would find and believe, so both halves are asserted rather than just the enabled state.
  await expect(button).not.toHaveAttribute("disabled", "");
  await expect(button).not.toHaveAttribute("title", "Chưa hỗ trợ đính kèm");

  // And the button opens the picker rather than nothing.
  await expect(button).toHaveAttribute("data-attachment-open", "true");
});

test("two attached files show chips with name, size and state", async ({ page }) => {
  mkdirSync(EVIDENCE, { recursive: true });
  await openApp(page);
  await attach(page, [TEXT, IMAGE]);

  await expect(chips(page)).toHaveCount(2);
  await expect(chips(page).nth(0)).toHaveAttribute("data-attachment-state", "ready");
  await expect(chips(page).nth(1)).toHaveAttribute("data-attachment-state", "ready");
  await expect(chips(page).nth(0)).toContainText("ghi-chu.md");
  await expect(chips(page).nth(1)).toContainText("anh.png");
  // A size a person reads: a number with a unit, not a raw byte count. Asserted as a shape rather than by
  // repeating the formatter's rules here, so the test says "this is a size" without becoming a second copy of
  // the code that decides what a size looks like.
  await expect(chips(page).nth(0).locator(".cc-chip-size")).toHaveText(/^\d+(\.\d+)? (B|KB|MB|GB)$/);
  await expect(chips(page).nth(1).locator(".cc-chip-size")).toHaveText(/^\d+(\.\d+)? (B|KB|MB|GB)$/);

  // Captured while composing, in the dark theme the design is drawn in first.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: join(EVIDENCE, "attachment-01-composer-dark.png") });
});

test("sending stores one attachment block per file in the timeline", async ({ page }) => {
  await openApp(page);
  await attach(page, [TEXT, IMAGE]);
  await expect(chips(page)).toHaveCount(2);
  await send(page, "xem hai tệp này");

  // Two blocks, one per file, in the message the person sent. Counted from the node's own timeline rather
  // than from the screen's optimistic view: the send replaces that view with what was stored.
  await expect(page.locator("[data-attachment-block]")).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator("[data-attachment-block][data-attachment-kind='image']")).toHaveCount(1);
});

/**
 * The issue's acceptance criterion for this feature, in one journey.
 *
 * "Attach two files, send, and the agent answers using the file's content" is what the issue asks the browser suite
 * to show, and the reload is the other half of it. The model here is the node's fixture, so what this proves is the
 * pipeline rather than a model's judgement: the file reached the node, the node made its content readable, and the
 * answer carries it. The fixture reads through the same helpers the turn's prompt and the `read_attachment` tool use,
 * which is what makes this the production wiring with the provider substituted rather than a second path.
 */
test("the agent answers using the content of an attached file", async ({ page }) => {
  await openApp(page);
  await attach(page, [TEXT, IMAGE]);
  await expect(chips(page)).toHaveCount(2);

  await send(page, "đọc giúp tui tệp này");

  // The text file's content is "# Ghi chú\nnội dung thử.\n". That marker is the part nothing but the file could
  // produce, which is what makes this a claim about the content rather than about the reply's shape.
  await expect(page.locator('[data-role="assistant"]').last()).toContainText("nội dung thử", { timeout: 20_000 });

  // The other half of the criterion: both attachments are still in the timeline after a reload.
  await page.reload();
  await expect(page.locator("[data-composer]")).toBeVisible();
  await expect(page.locator("[data-attachment-block]")).toHaveCount(2, { timeout: 20_000 });
});

/**
 * A PDF's content reaching the agent, which is the half of the issue's criterion that was still not met.
 *
 * A PDF is the one binary format whose text this node can recover without a provider or a dependency, so "the agent
 * receives the content" is met for it rather than deferred. The fixture reads it through the same extractor the tool
 * and the turn's prompt use.
 */
test("the agent answers using the content of an attached pdf", async ({ page }) => {
  await openApp(page);
  await attach(page, [PDF]);
  await expect(chips(page)).toHaveCount(1);

  await send(page, "đọc giúp tui tệp pdf này");

  // The words inside the PDF's content stream, which nothing but reading the file could produce.
  await expect(page.locator('[data-role="assistant"]').last()).toContainText("Noi dung trong PDF", {
    timeout: 20_000,
  });
});

test("an upload still checking keeps the draft and selected file until a later send", async ({ page }) => {
  let finishUpload!: () => void;
  const uploadGate = new Promise<void>((resolve) => { finishUpload = resolve; });
  const startedUpload = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === "/attachments");
  await page.route("**/attachments", async (route) => { await uploadGate; await route.continue(); });
  let messageWrites = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/messages\/stream$/.test(new URL(request.url()).pathname)) messageWrites += 1;
  });
  try {
    await openApp(page);
    await attach(page, [PDF]);
    await startedUpload;
    await expect(chips(page)).toHaveAttribute("data-attachment-state", "checking");
    const composer = page.locator("[data-composer]");
    await composer.fill("đọc giúp tui tệp pdf này");
    await composer.press("Enter");
    await expect(page.locator("[data-send]")).toBeDisabled();
    await expect(composer).toHaveValue("đọc giúp tui tệp pdf này");
    await expect(chips(page)).toHaveCount(1);
    expect(messageWrites).toBe(0);
    finishUpload();
    await expect(chips(page)).toHaveAttribute("data-attachment-state", "ready");
    await expect(page.locator("[data-send]")).toBeEnabled();
    await composer.press("Enter");
    await expect(page.locator('[data-role="assistant"]').last()).toContainText("Noi dung trong PDF");
    await expect(page.locator("[data-attachment-block]")).toHaveCount(1);
    await expect(chips(page)).toHaveCount(0);
    expect(messageWrites).toBe(1);
  } finally {
    finishUpload();
  }
});

test("the attachments are still in the timeline after a reload", async ({ page }) => {
  await openApp(page);
  await attach(page, [TEXT, IMAGE]);
  await send(page, "rồi tải lại xem");
  await expect(page.locator("[data-attachment-block]")).toHaveCount(2, { timeout: 20_000 });

  // A reload with no conversation in memory: everything drawn afterwards comes from the stored message, which
  // is the whole reason the ref is on the block rather than in the tab's state.
  await page.reload();
  await expect(page.locator("[data-composer]")).toBeVisible();
  await expect(page.locator("[data-attachment-block]")).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator("[data-attachment-block]").nth(1)).toContainText("anh.png");
});

test("speaking about four screenshots stores the corrected order once and preserves the draft", async ({ page }) => {
  await openApp(page);
  const draft = "Keep this as a separate typed request";
  await page.locator("[data-composer]").fill(draft);
  const files = [];
  for (const [index, name] of ["z.png", "c.png", "a.png", "b.png"].entries()) {
    const buffer = await page.screenshot({ clip: { x: 360, y: 80 + 100 * index, width: 560, height: 200 + 8 * index } });
    files.push({ name, mimeType: "image/png", buffer });
  }
  let finishUpload!: () => void;
  const uploadGate = new Promise<void>((resolve) => { finishUpload = resolve; });
  await page.route("**/attachments", async (route) => { await uploadGate; await route.continue(); }, { times: 1 });
  const transfers: string[] = [];
  page.on("request", (request) => {
    if (/^\/attachments(?:\/|$)/u.test(new URL(request.url()).pathname) && request.method() !== "OPTIONS") {
      transfers.push(request.method());
    }
  });
  const speak = page.locator('[data-voice-attachments-open="true"]');
  const previews = chips(page).locator("img");
  let original: string[];
  try {
    await attach(page, files);
    await expect(page.locator('[data-attachment-state="checking"]')).toHaveCount(4);
    await expect(speak).toBeDisabled();
    await expect.poll(() => previews.evaluateAll((nodes) => nodes.map((node) =>
      node instanceof HTMLImageElement ? [node.naturalWidth, node.naturalHeight] : [])))
      .toEqual([[144, 51], [144, 53], [144, 56], [144, 58]]);
    original = await previews.evaluateAll((nodes) => nodes.map((node) => (node as HTMLImageElement).src));
    expect(original.every((url) => url.startsWith("blob:"))).toBe(true);
    const later = page.getByRole("button", { name: "Đưa z.png ra sau" });
    await later.press("Enter");
    await expect(later).toBeFocused();
    await expect(chips(page).nth(1)).toHaveAttribute("data-attachment-chip", "z.png");
  } finally {
    finishUpload();
  }
  await expect(page.locator('[data-attachment-chip][data-attachment-state="ready"]')).toHaveCount(4);
  const earlier = page.getByRole("button", { name: "Đưa b.png lên trước" });
  await earlier.press("Space");
  await expect(earlier).toBeFocused();
  await expect(earlier).toHaveAccessibleDescription("Vị trí 3 trong 4 tệp");
  await expect(page.locator('[data-attachment-chips] [role="status"]')).toContainText("b.png · Vị trí 3 trong 4 tệp");
  const ordered = ["c.png", "z.png", "b.png", "a.png"];
  await expect(chips(page).locator(".cc-chip-name")).toHaveText(ordered);
  expect(await previews.evaluateAll((nodes) => nodes.map((node) => (node as HTMLImageElement).src)))
    .toEqual([original[1], original[0], original[3], original[2]]);
  await expect(speak).toHaveAttribute("aria-description", ordered.join(", "));
  await expect(speak).toBeEnabled();
  expect(transfers).toEqual(["POST", "POST", "POST", "POST"]);
  mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(EVIDENCE, "attachment-order.png"), animations: "disabled" });
  await speak.press("Enter");
  const receipt = page.locator('[data-voice-attachments="used"]');
  await expect(receipt).toBeVisible({ timeout: 20_000 });
  await expect(receipt).toContainText(ordered.join(", "));
  await page.screenshot({ path: join(EVIDENCE, "voice-four-screenshots.png"), fullPage: true });
  await page.locator("[data-voice-end]").click();
  await expect(chips(page)).toHaveCount(0);
  await expect(page.locator("[data-composer]")).toHaveValue(draft);
  await page.reload();
  const turns = page.locator('[data-role="user"]').filter({ has: page.locator("[data-attachment-block]") });
  await expect(turns).toHaveCount(1, { timeout: 15_000 });
  await expect(turns).not.toContainText(draft);
  const blocks = turns.locator("[data-attachment-block]");
  await expect(blocks).toHaveCount(4);
  for (const [index, name] of ordered.entries()) {
    await expect(blocks.nth(index)).toContainText(name);
    await expect.poll(() => blocks.nth(index).locator("img").evaluate((image) =>
      image instanceof HTMLImageElement ? [image.naturalWidth, image.naturalHeight] : []))
      .toEqual([560, 200 + 8 * files.findIndex((file) => file.name === name)]);
  }
});

for (const input of ["mouse", "keyboard", "touch"] as const) {
  test(`a pending ${input} correction keeps all files when speech ends before release`, async ({ page }) => {
    const whilePaused = await holdVoiceAudio(page);
    await openApp(page);
    const draft = "Keep my typed question";
    await page.locator("[data-composer]").fill(draft);
    await attach(page, [TEXT, IMAGE]);
    await page.getByRole("button", { name: "Chọn tệp khi nói" }).click();
    const picker = page.getByRole("group", { name: /Trong khi nói/u });
    const correction = picker.getByRole("button", { name: IMAGE.name, exact: true });
    const touch = input === "touch" ? await page.context().newCDPSession(page) : undefined;
    await whilePaused(async () => {
      await picker.getByRole("button", { name: TEXT.name, exact: true }).click();
      if (touch) {
        const box = (await correction.boundingBox())!;
        await touch.send("Input.dispatchTouchEvent", {
          type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
        });
      } else if (input === "mouse") {
        await correction.hover();
        await page.mouse.down();
      } else {
        await correction.focus();
        await page.keyboard.down("Space");
      }
      await expect(correction).toHaveAttribute("aria-pressed", "false");
    });
    // Native click follows release. Wait for the node's proposal with the second button still held.
    const result = page.locator('[data-voice-attachments="used"], [data-voice-attachments="kept"]');
    await expect(result).toHaveCount(1, { timeout: 20_000 });
    if (touch) await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    else if (input === "mouse") await page.mouse.up();
    else await page.keyboard.up("Space");
    expect(await result.getAttribute("data-voice-attachments")).toBe("kept");
    await expect(page.getByText(/Lựa chọn đã thay đổi/u)).toBeVisible();
    await page.locator("[data-voice-end]").click();
    await expect(chips(page).locator(".cc-chip-name")).toHaveText([TEXT.name, IMAGE.name]);
    await expect(page.locator("[data-composer]")).toHaveValue(draft);
    await page.reload();
    await expect(page.locator("[data-composer]")).toBeVisible();
    await expect(page.locator('[data-role="user"] [data-attachment-block]')).toHaveCount(0);
  });
}

test("choosing files while speaking keeps only the corrected picks when the pointer finishes elsewhere", async ({ page }) => {
  const whilePaused = await holdVoiceAudio(page);
  await openApp(page);
  const draft = "Keep my typed question";
  await page.locator("[data-composer]").fill(draft);
  const files = [];
  for (const [index, name] of ["C.png", "B.png", "D.png", "A.png"].entries()) {
    const buffer = await page.screenshot({ clip: { x: 30, y: 50, width: 280, height: 100 + index * 10 } });
    files.push({ name, mimeType: "image/png", buffer });
  }
  await attach(page, files);
  const previews = chips(page).locator("img");
  await expect(previews).toHaveCount(4);
  const original = await previews.evaluateAll((images) => images.map((img) => (img as HTMLImageElement).src));
  await page.getByRole("button", { name: "Chọn tệp khi nói" }).click();
  const picker = page.getByRole("group", { name: /Trong khi nói/u });
  const file = (name: string) => picker.getByRole("button", { name, exact: true });
  await whilePaused(async () => {
    await expect(file("A.png")).toBeEnabled();
    await file("A.png").click();
    await file("D.png").press("Enter");
    await expect(file("D.png")).toHaveAttribute("aria-pressed", "true");
    await file("D.png").press("Space");
    await file("B.png").click();
    // Moving focus or releasing outside the pressed button cancels activation without a correction.
    await file("D.png").focus();
    await page.keyboard.down("Space");
    await file("B.png").focus();
    await page.keyboard.up("Space");
    await file("D.png").hover();
    await page.mouse.down();
    await file("C.png").hover();
    await page.mouse.up();
    await expect(file("C.png")).toHaveAttribute("aria-pressed", "false");
    await expect(file("D.png")).toHaveAttribute("aria-pressed", "false");
    await expect(file("A.png")).toHaveAccessibleDescription("Vị trí 1 trong 2 tệp");
    await expect(file("B.png")).toHaveAccessibleDescription("Vị trí 2 trong 2 tệp");
    expect(await picker.locator("img").evaluateAll((images) => images.map((img) => (img as HTMLImageElement).src)))
      .toEqual(original);
    await expect(page.locator("[data-voice-transcript]")).toHaveCount(0);
    mkdirSync(EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(EVIDENCE, "voice-picks.png"), animations: "disabled" });
  });
  const receipt = page.locator('[data-voice-attachments="used"]');
  await expect(receipt.locator("bdi")).toHaveText("A.png, B.png", { timeout: 20_000 });
  await expect(picker).toHaveCount(0);
  await expect(page.locator("[data-voice-end]")).toBeFocused();
  await page.locator("[data-voice-end]").click();
  await expect(chips(page).locator(".cc-chip-name")).toHaveText(["C.png", "D.png"]);
  await expect(page.locator("[data-composer]")).toHaveValue(draft);
  await page.reload();
  const turns = page.locator('[data-role="user"]').filter({ has: page.locator("[data-attachment-block]") });
  await expect(turns).toHaveCount(1, { timeout: 15_000 });
  const blocks = turns.locator("[data-attachment-block]");
  await expect(blocks).toHaveCount(2);
  await expect(blocks.nth(0)).toContainText("A.png");
  await expect(blocks.nth(1)).toContainText("B.png");
});

test.describe("touch with reduced motion", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });

  test("eight voice choices stay reachable by keyboard and touch with a long filename", async ({ page }) => {
    const whilePaused = await holdVoiceAudio(page);
    await openApp(page);
    const longName = `screen-${"abcdefg".repeat(24)}.png`;
    const files = Array.from({ length: 7 }, (_, index) => ({
      ...TEXT, name: `note-${index}.md`, buffer: Buffer.from(`# Note ${index}`),
    }));
    await attach(page, [...files, { ...IMAGE, name: longName }]);
    await page.getByRole("button", { name: "Chọn tệp khi nói" }).tap();
    const picker = page.getByRole("group", { name: /Trong khi nói/u });
    const buttons = picker.getByRole("button");
    const last = buttons.last();
    await whilePaused(async () => {
      await expect(buttons).toHaveCount(8);
      await expect(buttons.first()).toBeEnabled();
      await expect(buttons.first()).toBeFocused();
      await buttons.first().press("Space");
      await last.tap();
      await expect(last).toHaveAccessibleName(longName);
      await expect(last).toHaveAccessibleDescription("Vị trí 2 trong 2 tệp");
      await expect(last).toBeInViewport({ ratio: 1 });
      expect(await buttons.evaluateAll((nodes) => nodes.every((node) =>
        node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().height >= 44))).toBe(true);
      for (const control of ["mute", "minimize", "end", "type-instead"]) {
        await expect(page.locator(`[data-voice-${control}]`)).toBeInViewport({ ratio: 1 });
      }
      mkdirSync(EVIDENCE, { recursive: true });
      await page.screenshot({ path: join(EVIDENCE, "voice-picks-touch.png") });
    });
    await expect(page.locator('[data-voice-attachments="used"] bdi')).toHaveText(`note-0.md, ${longName}`, { timeout: 20_000 });
    await page.locator("[data-voice-end]").tap();
    await expect(chips(page)).toHaveCount(6);
  });

  test("an animated file has a still preview and keeps every original frame when sent", async ({ page }) => {
    // Keep the actual bytes handed to the browser. The app's policy allows blob images but forbids fetching their URLs.
    type Observed = Window & { imageBlobs?: Map<string, Blob> };
    await page.addInitScript(() => {
      const images = new Map<string, Blob>();
      (window as Observed).imageBlobs = images;
      const create = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (object) => {
        const url = create(object);
        if (object instanceof Blob) images.set(url, object);
        return url;
      };
    });
    await openApp(page);
    // Two one-pixel frames alternating red and blue every 100 ms.
    const buffer = Buffer.from(
      "R0lGODlhAQABAIAAAP8AAAAA/yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAQABAAACAkQBACH5BAAKAAAALAAAAAABAAEAAAICTAEAOw==",
      "base64",
    );
    const inspect = async (image: Element) => {
      const blob = (window as Observed).imageBlobs?.get((image as HTMLImageElement).src);
      if (!blob) throw new Error("No local image for this preview");
      const data = await blob.arrayBuffer();
      const decoder = new ImageDecoder({ data, type: blob.type });
      try {
        await decoder.tracks.ready;
        return { frames: decoder.tracks.selectedTrack?.frameCount, bytes: [...new Uint8Array(data)] };
      } finally {
        decoder.close();
      }
    };
    await attach(page, [{ name: "colour.gif", mimeType: "image/gif", buffer }]);
    const preview = await chips(page).locator("img").evaluate(inspect);
    await send(page, "xem ảnh này");
    const sent = await page.locator("[data-attachment-image]").evaluate(inspect);
    expect(sent).toEqual({ frames: 2, bytes: [...buffer] });
    expect(preview.frames).toBe(1);
  });

  test("moving a file to the front keeps it in view and sends the typed request in that order", async ({ page }) => {
    await openApp(page);
    const buffer = await page.screenshot({ clip: { x: 15, y: 110, width: 360, height: 200 } });
    await attach(page, [TEXT, { ...IMAGE, buffer }]);
    await expect(chips(page).locator("img")).toHaveCount(1);
    const earlier = page.getByRole("button", { name: "Đưa anh.png lên trước" });
    await expect(earlier).toBeInViewport({ ratio: 1 });
    const box = await earlier.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    await earlier.tap();
    await expect(earlier).toBeDisabled();
    await expect(earlier).toBeInViewport({ ratio: 1 });
    await expect(chips(page).first()).toHaveAttribute("data-attachment-chip", IMAGE.name);
    mkdirSync(EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(EVIDENCE, "attachment-touch.png") });
    await send(page, "xem hai tệp này");
    const blocks = page.locator("[data-attachment-block]");
    await expect(blocks).toHaveCount(2, { timeout: 20_000 });
    await expect(blocks.first()).toContainText(IMAGE.name);
    await expect(blocks.last()).toContainText(TEXT.name);
  });
});

test("an ordinary voice session leaves unsent files in the composer", async ({ page }) => {
  await openApp(page);
  await attach(page, [TEXT]);
  await expect(chips(page)).toHaveAttribute("data-attachment-state", "ready");
  await page.locator('[data-voice-open="true"]').click();
  await expect(page.locator(".cc-voice")).toContainText("audio giả lập từ thiết bị micro", { timeout: 20_000 });
  await expect(page.locator("[data-voice-attachments]")).toHaveCount(0);
  await page.locator("[data-voice-end]").click();
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page)).toContainText("ghi-chu.md");
  await expect(page.locator('[data-role="user"]')).toBeVisible();
  await expect(page.locator("[data-attachment-block]")).toHaveCount(0);
});

test("the image attachment renders as an image after reload", async ({ page }) => {
  mkdirSync(EVIDENCE, { recursive: true });
  await openApp(page);
  await attach(page, [IMAGE]);
  await send(page, "ảnh này hiện ra chứ");
  await expect(page.locator("[data-attachment-block]")).toHaveCount(1, { timeout: 20_000 });
  await page.reload();

  const image = page.locator("[data-attachment-image='true']");
  await expect(image).toBeVisible({ timeout: 20_000 });
  // A real decode, not a frame with nothing in it: the bytes travelled through the authenticated route and
  // arrived as a blob URL the browser understands. A revoked or empty `src` measures zero here.
  const width = await image.evaluate((node) => (node as HTMLImageElement).naturalWidth);
  expect(width).toBeGreaterThan(0);

  await page.locator('[data-settings="true"]').click();
  await page.locator('[data-theme-choice="light"]').click();
  await page.keyboard.press("Escape");
  await page.screenshot({ path: join(EVIDENCE, "attachment-02-timeline-light.png") });
});

test("an oversized file is refused on the chip with a stated reason", async ({ page }) => {
  await openApp(page);
  await attach(page, [OVERSIZED]);

  const chip = chips(page).first();
  await expect(chip).toHaveAttribute("data-attachment-state", "failed");
  // In the person's language, and it names the number, so the person can act on it rather than guess.
  await expect(chip).toContainText(`vượt quá giới hạn ${ATTACHMENT_LIMITS.maxBytes / 1_048_576} MB`);
  // Still on screen with a way to remove it: a chip that vanished would look like a click that did nothing.
  await expect(page.locator("[data-attachment-remove]").first()).toBeVisible();
});

test("a declined type is refused before any request is made", async ({ page }) => {
  let uploads = 0;
  await page.route("**/attachments", async (route) => {
    uploads += 1;
    await route.continue();
  });

  await openApp(page);
  await attach(page, [
    { name: "chay.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("MZ") },
    { name: "hinh.txt", mimeType: "text/plain", buffer: Buffer.from("dữ liệu") },
  ]);

  await expect(chips(page).nth(0)).toHaveAttribute("data-attachment-state", "failed");
  await expect(chips(page).nth(1)).toHaveAttribute("data-attachment-state", "ready");
  // The claim is about the request, not about the chip: a refusal that still uploaded the executable, to have
  // the node refuse it, would have put the file on the network for nothing.
  expect(uploads).toBe(1);

  await page.unroute("**/attachments");
});

test("a chip can be removed before sending", async ({ page }) => {
  await openApp(page);
  await attach(page, [TEXT, IMAGE]);
  await expect(chips(page)).toHaveCount(2);

  const preview = chips(page).locator("img");
  await expect(preview).toHaveAttribute("src", /^blob:/u);
  const url = await preview.evaluate((image) => (image as HTMLImageElement).src);
  const readable = () => page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    return image.decode().then(() => true, () => false);
  }, url);
  expect(await readable()).toBe(true);
  await page.locator("[data-attachment-remove]").first().click();
  await expect(chips(page)).toHaveCount(1);
  await expect(preview).toHaveAttribute("src", url);
  await expect(page.locator("[data-attachment-remove]")).toBeFocused();

  await page.locator("[data-attachment-remove]").first().click();
  await expect(chips(page)).toHaveCount(0);
  await expect(page.locator("[data-composer]")).toBeFocused();
  await expect.poll(readable).toBe(false);

  // Nothing was sent, so nothing is in the timeline: removing a chip has to mean the file is not attached.
  await send(page, "không gửi tệp nào");
  await expect(page.locator("[data-attachment-block]")).toHaveCount(0);
});

test("a pasted image becomes a chip", async ({ page }) => {
  await openApp(page);

  // A paste from a clipboard is a file with a type and no name at all, which is the case the name derivation
  // exists for. The event is built inside the page as a real `ClipboardEvent`: `dispatchEvent` with a
  // `clipboardData` init makes an `Event` that happens to carry a property, and a handler reading
  // `clipboardData.files` deserves to be exercised by the shape a browser actually produces.
  await page.evaluate((base64: string) => {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([bytes], "", { type: "image/png" }));
    const target = document.querySelector("[data-composer-drop]");
    if (target === null) throw new Error("the composer has no drop target");
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dataTransfer, bubbles: true, cancelable: true }));
  }, PNG_BASE64);

  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page).first()).toHaveAttribute("data-attachment-state", "ready");
  await expect(chips(page).first()).toContainText("pasted-");
  await expect(chips(page).first()).toContainText(".png");
});

test("a chip whose upload failed is not sent with the message", async ({ page }) => {
  await openApp(page);
  await attach(page, [TEXT, OVERSIZED]);
  await expect(chips(page).nth(0)).toHaveAttribute("data-attachment-state", "ready");
  await expect(chips(page).nth(1)).toHaveAttribute("data-attachment-state", "failed");

  await send(page, "chỉ gửi tệp hợp lệ");

  // One block, for the file that was stored. The refused file keeps its chip and its explanation, and the
  // message that went out carries neither its bytes nor a reference to them.
  await expect(page.locator("[data-attachment-block]")).toHaveCount(1, { timeout: 20_000 });
  await expect(page.locator("[data-attachment-block]").first()).toContainText("ghi-chu.md");
  await expect(chips(page)).toHaveCount(1);
  await expect(chips(page).first()).toHaveAttribute("data-attachment-state", "failed");
});

test("a file kept for every message is not sent again by Enter on an empty composer", async ({ page }) => {
  await openApp(page);
  await attach(page, [TEXT]);
  await chips(page).first().locator('[data-attachment-pin="off"]').click();
  await expect(chips(page).first().locator('[data-attachment-pin="on"]')).toBeVisible();

  await expect(page.locator("[data-send]")).toBeDisabled();
  await page.locator("[data-composer]").press("Enter");
  await expect(page.locator('[data-role="user"]')).toHaveCount(0);

  // With words it goes, and it stays for the next message.
  await send(page, "gửi kèm tệp đã giữ");
  await expect(page.locator("[data-attachment-block]")).toHaveCount(1, { timeout: 20_000 });
  await expect(chips(page)).toHaveCount(1);
});
