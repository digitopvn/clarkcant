import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (!NODE_PORT) throw new Error("Run the photo journey through playwright.config.ts");
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  const { localToken } = JSON.parse(readFileSync(join(process.cwd(), ".data", "e2e", "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof localToken !== "string" || !localToken) throw new Error("No local token");
  return localToken;
}

test.beforeEach(async ({ page }) => {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
});

/** Larger than both the chip thumbnail and the editor preview. The sun has a translucent centre and clear rim. */
async function landscape(page: Page, sky = "rgb(40, 100, 160)") {
  const png = await page.evaluate((color) => {
    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = 1024;
    const context = canvas.getContext("2d")!;
    context.fillStyle = color;
    context.fillRect(0, 0, 2048, 512);
    context.fillStyle = "rgb(205, 80, 30)";
    context.fillRect(0, 512, 2048, 512);
    context.beginPath();
    context.arc(500, 380, 80, 0, Math.PI * 2);
    context.globalCompositeOperation = "destination-out";
    context.fill();
    context.globalCompositeOperation = "source-over";
    context.fillStyle = "rgba(255, 255, 255, 0.5)";
    context.beginPath();
    context.arc(500, 380, 55, 0, Math.PI * 2);
    context.fill();
    return canvas.toDataURL("image/png").split(",")[1]!;
  }, sky);
  return { name: "scene.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") };
}

/** Probe the same source coordinates on the preview and on a fresh decode of the browser's download. */
async function pixels(page: Page, download?: Buffer) {
  return page.evaluate(async (encoded) => {
    const canvas = encoded ? document.createElement("canvas") : document.querySelector<HTMLCanvasElement>("[data-photo-preview]")!;
    const context = canvas.getContext("2d")!;
    if (encoded) {
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      canvas.width = image.width;
      canvas.height = image.height;
      context.drawImage(image, 0, 0);
      image.close();
    }
    const at = (x: number, y: number) => Array.from(context.getImageData(
      Math.floor(x * canvas.width / 2048), Math.floor(y * canvas.height / 1024), 1, 1,
    ).data);
    return {
      size: [canvas.width, canvas.height],
      inside: [at(256, 256), at(1023, 639)],
      outside: [at(255, 256), at(256, 255), at(1024, 639), at(1023, 640)],
      sun: [at(500, 380), at(570, 380)],
    };
  }, download?.toString("base64"));
}

const sky = [40, 100, 160, 255];
const ground = [205, 80, 30, 255];
const original = {
  size: [1024, 512],
  inside: [sky, ground],
  outside: [sky, sky, ground, ground],
  sun: [[255, 255, 255, 128], [0, 0, 0, 0]],
};

function watchTransfers(page: Page) {
  const transfers: string[] = [];
  page.on("request", (request) => {
    const { pathname, protocol } = new URL(request.url());
    if ((protocol === "http:" || protocol === "https:") && request.method() !== "OPTIONS" &&
      (request.method() !== "GET" || pathname.startsWith("/attachments/"))) transfers.push(pathname);
  });
  return transfers;
}

async function expectStoredOriginal(attachmentId: string, digest: string) {
  // Chromium may discard the response body after creating the image blob. Read the stored bytes independently.
  const stored = await fetch(`${GATEWAY}/attachments/${encodeURIComponent(attachmentId)}/content`, {
    headers: { authorization: `Bearer ${token()}` },
  });
  expect(stored.status).toBe(200);
  expect(stored.headers.get("content-type")).toBe("image/png");
  expect(createHash("sha256").update(new Uint8Array(await stored.arrayBuffer())).digest("hex")).toBe(digest);
}

test("a typed photo edit compares and exports a full-size region adjustment while the original goes to chat", async ({ page }) => {
  const source = await landscape(page);
  const digest = createHash("sha256").update(source.buffer).digest("hex");
  const uploaded = page.waitForResponse((r) => r.url() === `${GATEWAY}/attachments` && r.request().method() === "POST");
  await page.locator("[data-attachment-input]").setInputFiles(source);
  const { attachmentRef } = await (await uploaded).json() as { attachmentRef: { attachmentId: string; sha256: string } };
  expect(attachmentRef.sha256).toBe(`sha256:${digest}`);
  await expect(page.locator("[data-attachment-chip]")).toHaveAttribute("data-attachment-state", "ready");

  const transfers = watchTransfers(page);
  const composer = page.locator("[data-composer]");
  await composer.fill("Chỉnh ảnh này");
  await composer.press("Enter");
  const editor = page.getByRole("dialog", { name: "Chỉnh ảnh" }).locator("[data-photo-editor]");
  await expect(editor).toHaveAttribute("data-photo-editor", attachmentRef.attachmentId);
  await expect(editor).toHaveAttribute("data-photo-source", digest);
  await expect(editor.locator("[data-photo-preview]")).toBeVisible();
  await expect.poll(() => pixels(page)).toEqual(original);

  for (const [key, value] of Object.entries({ width: 768, height: 384, x: 256, y: 256 })) {
    const input = editor.locator(`[data-photo-region="${key}"]`);
    await input.fill(String(value));
    await input.press("Enter");
    await expect(input).toHaveValue(String(value));
  }
  await editor.locator("[data-photo-brightness]").fill("20");
  const bright = { ...original, inside: [[91, 151, 211, 255], [255, 131, 81, 255]] };
  await expect.poll(() => pixels(page)).toEqual(bright);
  await editor.locator("[data-photo-contrast]").fill("25");
  const adjusted = { ...original, inside: [[69, 144, 219, 255], [255, 119, 57, 255]] };
  await expect.poll(() => pixels(page)).toEqual(adjusted);
  await editor.locator("[data-photo-compare]").click();
  await expect.poll(() => pixels(page)).toEqual(original);
  await editor.locator("[data-photo-compare]").click();
  await expect.poll(() => pixels(page)).toEqual(adjusted);
  await editor.locator("[data-photo-undo]").click();
  await expect.poll(() => pixels(page)).toEqual(bright);
  await editor.locator("[data-photo-redo]").click();
  await expect.poll(() => pixels(page)).toEqual(adjusted);
  await editor.locator("[data-photo-full]").click();
  const [lightSky, lightGround] = adjusted.inside;
  await expect.poll(async () => (await pixels(page)).outside).toEqual([lightSky, lightSky, lightGround, lightGround]);
  await editor.locator("[data-photo-undo]").click();
  await expect.poll(() => pixels(page)).toEqual(adjusted);

  // Observe the real encoder while it runs, even when it completes between Playwright commands.
  const save = editor.locator("[data-photo-export]");
  await save.focus();
  const focusDuringExport = await save.evaluateHandle((button) => ({
    observed: new Promise<boolean>((resolve) => {
      const observer = new MutationObserver(() => {
        if (button.getAttribute("aria-busy") !== "true") return;
        observer.disconnect();
        const retained = document.activeElement === button;
        const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
        button.dispatchEvent(tab);
        resolve(retained && tab.defaultPrevented && document.activeElement === button.closest("[role=dialog]")?.querySelector("header button"));
      });
      observer.observe(button, { attributes: true, attributeFilter: ["aria-busy"] });
    }),
  }));
  const [copy] = await Promise.all([page.waitForEvent("download"), save.press("Enter")]);
  expect(await focusDuringExport.evaluate(({ observed }) => observed)).toBe(true);
  expect(copy.suggestedFilename()).toBe("scene-edited.png");
  const bytes = readFileSync(await copy.path());
  expect(bytes.subarray(0, 8)).toEqual(source.buffer.subarray(0, 8));
  expect(await pixels(page, bytes)).toEqual({ ...adjusted, size: [2048, 1024] });
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("");
  expect(transfers, "local edits need no message, upload, provider request or second read").toEqual([]);

  await composer.fill("Xem ảnh gốc");
  await composer.press("Enter");
  const block = page.locator("[data-attachment-block]");
  await expect(block).toHaveAttribute("data-attachment-id", attachmentRef.attachmentId);
  await expect.poll(() => block.locator("[data-attachment-image]").evaluate((img) =>
    [(img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight])).toEqual([2048, 1024]);
  await expectStoredOriginal(attachmentRef.attachmentId, digest);
});

/** The fixture transcribes only after it receives a second of audio from Chromium's microphone. */
async function startPhotoVoice(page: Page, words: string) {
  const scripted = await page.request.post(`${GATEWAY}/voice-fixture/words`, {
    headers: { authorization: `Bearer ${token()}` }, data: { words },
  });
  expect(scripted.status()).toBe(200);
  const mic = page.locator("[data-photo-editor] [data-photo-voice]");
  const authKeys: string[][] = [];
  const results: string[] = [];
  const connected = page.waitForEvent("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/voice") return false;
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string") return;
      // Keep only field names. A failed assertion must never print the credential.
      const frame = JSON.parse(payload) as { type: string; photoEdit?: object };
      if (frame.type === "auth") authKeys.push(Object.keys(frame).sort(), Object.keys(frame.photoEdit ?? {}).sort());
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      const frame = JSON.parse(payload) as { type: string; edit: { kind: string } };
      if (frame.type === "photo-edit") results.push(frame.edit.kind);
    });
    return true;
  });
  const [socket] = await Promise.all([connected, mic.press("Enter")]);
  await Promise.all([
    expect(mic).toHaveAttribute("aria-pressed", "true"),
    socket.waitForEvent("framesent", {
      predicate: ({ payload }) => Buffer.isBuffer(payload) && payload.length > 0, timeout: 15_000,
    }),
  ]);
  expect(authKeys).toEqual([["photoEdit", "token", "type"], ["revision", "version"]]);
  return {
    mic,
    async expectEnded(result?: "adjust" | "clarify") {
      await expect.poll(() => socket.isClosed(), { timeout: 20_000 }).toBe(true);
      await expect(mic).toHaveAttribute("aria-pressed", "false");
      expect(results).toEqual(result ? [result] : []);
    },
  };
}

test("one spoken adjustment stays with the selected preview and a mixed request leaves it unchanged", async ({ page }) => {
  const source = await landscape(page);
  const digest = createHash("sha256").update(source.buffer).digest("hex");
  const draft = "Giữ câu hỏi này cho lần sau";
  const composer = page.locator("[data-composer]");
  await composer.fill(draft);
  await page.locator("[data-attachment-input]").setInputFiles([await landscape(page, "rgb(90, 30, 70)"), source]);
  const edit = page.locator('[data-attachment-chip][data-attachment-state="ready"] [data-photo-edit]');
  await expect(edit).toHaveCount(2);
  const transfers = watchTransfers(page);
  await edit.nth(1).click();
  const editor = page.locator("[data-photo-editor]");
  await expect(editor).toHaveAttribute("data-photo-source", digest);
  const id = await editor.getAttribute("data-photo-editor");
  if (!id) throw new Error("The preview has no attachment id");
  await expect.poll(() => pixels(page)).toEqual(original);

  const adjustment = await startPhotoVoice(page, "Làm sáng ảnh này.");
  await adjustment.expectEnded("adjust");
  await expect(editor.locator("[data-photo-brightness]")).toHaveValue("10");
  const lighterSky = [66, 126, 186, 255];
  const lighterGround = [231, 106, 56, 255];
  const brighter = { ...original, inside: [lighterSky, lighterGround], outside: [lighterSky, lighterSky, lighterGround, lighterGround] };
  await expect.poll(() => pixels(page)).toEqual(brighter);

  const mixed = await startPhotoVoice(page, "Làm sáng ảnh này, xoá thùng rác bên cạnh");
  await mixed.expectEnded("clarify");
  await expect(editor.locator('[data-photo-voice-notice][role="status"]')).toContainText("Hãy nói một lệnh");
  expect(await pixels(page)).toEqual(brighter);
  const undo = editor.locator("[data-photo-undo]");
  await undo.click();
  await expect.poll(() => pixels(page)).toEqual(original);
  await expect(undo).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(edit.nth(1)).toBeFocused();
  await expect(composer).toHaveValue(draft);
  await expect(page.locator('[data-role="user"], [data-role="assistant"]')).toHaveCount(0);
  expect(transfers, "speech must not send chat, upload or fetch the photo again").toEqual([]);
  await expectStoredOriginal(id, digest);
});

test("stopping the microphone or changing the selection ends capture without a spoken edit", async ({ page }) => {
  await page.locator("[data-attachment-input]").setInputFiles(await landscape(page));
  await page.locator("[data-photo-edit]").click();
  const editor = page.locator("[data-photo-editor]");
  const undo = editor.locator("[data-photo-undo]");
  const stopped = await startPhotoVoice(page, "Làm sáng ảnh này.");
  await stopped.mic.click();
  await stopped.expectEnded();
  await expect(undo).toBeDisabled();

  const changed = await startPhotoVoice(page, "Làm sáng ảnh này.");
  const width = editor.locator('[data-photo-region="width"]');
  await width.fill("768");
  await width.press("Enter");
  await changed.expectEnded();
  await expect(width).toHaveValue("768");
  await expect(editor.locator("[data-photo-brightness]")).toHaveValue("0");
  expect(await pixels(page)).toEqual(original);
  await undo.click();
  await expect(width).toHaveValue("2048");
  await expect(undo).toBeDisabled();
});

test("Escape leaves a reply running and a slider drag belongs only to the chosen same-name photo", async ({ page }) => {
  const first = await landscape(page);
  const second = await landscape(page, "rgb(90, 30, 70)");
  const composer = page.locator("[data-composer]");
  await composer.fill("viết một câu trả lời thật dài");
  await composer.press("Enter");
  const reply = page.locator('[data-role="assistant"]').last();
  await expect(reply).toContainText("Đoạn 3.", { timeout: 15_000 });
  const draft = "Giữ câu hỏi này cho lần sau";
  await composer.fill(draft);
  await page.locator("[data-attachment-input]").setInputFiles([first, second]);
  const edit = page.locator('[data-attachment-chip="scene.png"][data-attachment-state="ready"] [data-photo-edit]');
  await expect(edit).toHaveCount(2);
  await edit.nth(1).press("Enter");
  const editor = page.locator("[data-photo-editor]");
  await expect(editor.locator("[data-photo-preview]")).toBeVisible();
  await expect.poll(async () => (await pixels(page)).inside[0]).toEqual([90, 30, 70, 255]);

  const brightness = editor.locator("[data-photo-brightness]");
  await brightness.scrollIntoViewIfNeeded();
  const box = await brightness.boundingBox();
  if (!box) throw new Error("The brightness control is not visible");
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, y, { steps: 8 });
  await page.mouse.up();
  const level = await brightness.inputValue();
  expect(Number(level)).toBeGreaterThan(0);
  await editor.locator("[data-photo-undo]").click();
  await expect(brightness).toHaveValue("0");
  await editor.locator("[data-photo-redo]").click();
  await expect(brightness).toHaveValue(level);
  await page.keyboard.press("Escape");
  await expect(edit.nth(1)).toBeFocused();
  await expect(composer).toHaveValue(draft);
  const pieces = async () => (await reply.textContent())?.match(/Đoạn \d+\./gu)?.length ?? 0;
  await expect.poll(pieces).toBeGreaterThan(await pieces());
  await page.locator("[data-stop]").click();
  await expect(page.locator("[data-send]")).toBeVisible();

  await edit.first().click();
  await expect(brightness).toHaveValue("0");
  await expect.poll(() => pixels(page)).toEqual(original);
  await expect(editor.locator("[data-photo-undo]")).toBeDisabled();
  await page.keyboard.press("Escape");
  await edit.nth(1).click();
  await expect(brightness).toHaveValue(level);
  await page.keyboard.press("Escape");
  await expect(composer).toHaveValue(draft);
});

test("a narrow composer keeps an ambiguous edit local and maps a drag to source pixels", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const first = await landscape(page);
  const second = await landscape(page, "rgb(90, 30, 70)");
  await page.locator("[data-attachment-input]").setInputFiles([first, second]);
  const edit = page.locator("[data-photo-edit]");
  await expect(edit).toHaveCount(2);
  const composer = page.locator("[data-composer]");
  await composer.fill("Edit this photo");
  await composer.press("Enter");
  await expect(page.locator("[data-photo-choose]")).toBeVisible();
  await expect(page.locator("[data-photo-editor]")).toHaveCount(0);
  await expect(page.locator("[data-attachment-block]")).toHaveCount(0);
  await expect(composer).toHaveValue("Edit this photo");
  await edit.first().click();
  const editor = page.locator("[data-photo-editor]");
  await expect(editor).toHaveAttribute("data-photo-source", createHash("sha256").update(first.buffer).digest("hex"));
  const canvas = editor.locator("[data-photo-preview]");
  await canvas.scrollIntoViewIfNeeded();
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error("The image is not visible");
  await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + bounds.height * 0.75, { steps: 4 });
  await page.mouse.up();
  for (const [key, expected] of Object.entries({ x: 410, y: 256, width: 1024, height: 512 })) {
    const value = Number(await editor.locator(`[data-photo-region="${key}"]`).inputValue());
    expect(Math.abs(value - expected)).toBeLessThanOrEqual(Math.ceil(2048 / bounds.width) + 1);
  }
  await editor.locator("[data-photo-undo]").click();
  await expect(editor.locator("[data-photo-region=width]")).toHaveValue("2048");
  expect(await editor.evaluate((root) => root.scrollWidth <= root.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(edit.first()).toBeFocused();
});

test("animated and truncated PNGs stay attached with an explanation and no export", async ({ page }) => {
  // A single pixel alternating red and blue every 100 ms. Check the animation independently of the editor.
  const animation = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAABAAAA" +
    "AQAAAAAAAAAAAAEACgAAWn8w0AAAABBJREFUeAEBBQD6/wD/AAD/BQAB//pciNEAAAAaZmNUTAAAAAEAAAABAAAAAQAAAAAA" +
    "AAAAAAEACgAAwQzaBAAAABRmZEFUAAAAAngBAQUA+v8AAAD//wMCAf98LiDJAAAAAElFTkSuQmCC", "base64",
  );
  const frames = await page.evaluate(async (bytes) => {
    const decoder = new ImageDecoder({ data: new Uint8Array(bytes), type: "image/png" });
    try {
      await decoder.tracks.ready;
      return decoder.tracks.selectedTrack?.frameCount;
    } finally {
      decoder.close();
    }
  }, [...animation]);
  expect(frames).toBe(2);
  // A complete PNG signature and IHDR pass the node's type check, but no pixels follow.
  await page.locator("[data-attachment-input]").setInputFiles([
    { name: "motion.png", mimeType: "image/png", buffer: animation },
    { name: "truncated.png", mimeType: "image/png", buffer: animation.subarray(0, 33) },
  ]);
  for (const name of ["motion.png", "truncated.png"]) {
    const chip = page.locator(`[data-attachment-chip="${name}"]`);
    const edit = chip.locator("[data-photo-edit]");
    await edit.click();
    const editor = page.getByRole("dialog", { name: "Chỉnh ảnh" });
    await expect(editor.locator("[data-photo-error]")).toContainText("PNG");
    await expect(editor.locator("[data-photo-export]:enabled")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(edit).toBeFocused();
    await expect(chip).toHaveAttribute("data-attachment-state", "ready");
  }
});
