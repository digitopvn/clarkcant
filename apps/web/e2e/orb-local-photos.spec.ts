import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";
import { saysItIsOpen } from "./screens-bench.ts";

test.use({ storageState: { cookies: [], origins: [] } });

async function photo(page: Page, level: number) {
  const encoded = await page.evaluate((shade) => {
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 32;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "rgb(" + shade + ", 100, 65)";
    context.fillRect(0, 0, 48, 32);
    context.fillStyle = "rgb(220, 30, 50)";
    context.fillRect(12, 8, 6, 6);
    return canvas.toDataURL("image/png").split(",")[1]!;
  }, level);
  return { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(encoded, "base64") };
}

function trackTransfers(page: Page) {
  const transfers: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (saysItIsOpen(path)) return;
    if (path.startsWith("/attachments") || (request.method() !== "GET" && request.method() !== "OPTIONS")) {
      transfers.push(path);
    }
  });
  page.on("websocket", (socket) => { if (new URL(socket.url()).pathname === "/voice") transfers.push("voice"); });
  return transfers;
}

async function pasteImage(page: Page, target: string) {
  const image = await photo(page, 64);
  await page.locator(target).evaluate((element, bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(bytes)], "", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, [...image.buffer]);
}

async function refuseFirstExpansion(page: Page, locale: "vi" | "en", url = "/") {
  await page.setViewportSize({ width: 148, height: 148 });
  await page.addInitScript((language) => {
    localStorage.setItem("cc.locale", language);
    const media = navigator.mediaDevices;
    const capture = media.getUserMedia.bind(media);
    media.getUserMedia = (constraints) => {
      document.documentElement.dataset.captureRequested = "true";
      return capture(constraints);
    };
    let expansions = 0;
    const bounds = { x: 0, y: 0, width: 148, height: 148 };
    Object.assign(window, { clarkcant: {
      status: async () => ({ window: { mode: "orb" } }),
      setWindowMode: async (mode: string) => ({ ok: true, mode, bounds, alwaysOnTop: false }),
      setCompactMode: async (action: { type: string }) => {
        if (action.type !== "expand") throw new Error("Unexpected window action");
        document.documentElement.dataset.expansions = String(++expansions);
        return expansions === 1 ? { ok: false, refused: "cannot expand this window" }
          : { ok: true, mode: "normal", bounds: { ...bounds, width: 900, height: 680 }, alwaysOnTop: false };
      },
    } });
  }, locale);
  await page.goto(url);
  await expect(page.locator("[data-desktop-expand]")).toBeFocused();
}

for (const { mimeType, name, from } of [
  { mimeType: "image/jpeg", name: "IMG_0042.jpg", from: "a camera's JPEG" }, { mimeType: "image/webp", name: "bien.webp", from: "a WebP saved from a page" },
]) {
  test(`the first screen opens ${from} for a private edit, not only a PNG`, async ({ page }) => {
    const transfers = trackTransfers(page);
    await page.goto("/");
    const picker = page.locator("[data-local-photos] input[type=file]");
    expect((await picker.getAttribute("accept"))!.split(",")).toContain(mimeType);
    const encoded = await page.evaluate((type) => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 48;
      canvas.getContext("2d")!.fillRect(8, 8, 20, 20);
      return canvas.toDataURL(type).split(",")[1]!;
    }, mimeType);
    const buffer = Buffer.from(encoded, "base64");
    await picker.setInputFiles({ name, mimeType, buffer });
    await expect(page.locator("[data-photo-editor]")).toHaveAttribute("data-photo-source", createHash("sha256").update(buffer).digest("hex"));
    await expect(page.locator("[data-local-photos] [role=alert]")).toHaveCount(0);
    expect(transfers).toEqual([]);
  });
}

test("a refused Orb drop explains how to reopen the private draft by keyboard without retrying", async ({ page }) => {
  const transfers = trackTransfers(page);
  await refuseFirstExpansion(page, "en");
  const orb = page.locator("[data-desktop-expand]");
  const image = await photo(page, 42);
  await orb.evaluate((button, bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(bytes)], "private.png", { type: "image/png" }));
    button.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, [...image.buffer]);
  const alert = page.locator(".cc-desktop-collapsed [role=alert]");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(/draft.*Enter.*photo/i);
  expect(await alert.evaluate((node) => node.scrollHeight <= node.clientHeight)).toBe(true);
  await expect(page.locator("[data-photo-editor]")).toHaveCount(0);
  await expect(orb).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute("data-expansions", "1");
  await page.keyboard.press("Enter");
  await page.setViewportSize({ width: 900, height: 680 });
  await expect(page.locator("[data-local-photos='1']")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-expansions", "2");
  await page.locator("[data-local-edit='0']").press("Enter");
  await expect(page.locator("[data-photo-editor]")).toHaveAttribute("data-photo-source",
    createHash("sha256").update(image.buffer).digest("hex"));
  await expect(page.locator("[data-photo-voice]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator("[data-desktop-compact]").click();
  await expect(orb).toBeFocused();
  await expect(alert).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-capture-requested", "true");
  expect(transfers).toEqual([]);
});

test("a refused Orb paste during a conversation keeps the draft separate from the composer", async ({ page }) => {
  const port = process.env.CC_E2E_NODE_PORT;
  if (!port) throw new Error("Run through playwright.config.ts");
  const identity = JSON.parse(readFileSync(".data/e2e/identity.json", "utf8")) as { localToken: string };
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  await refuseFirstExpansion(page, "vi", "/?token=" + identity.localToken + "&gateway=" + encodeURIComponent("http://127.0.0.1:" + port));
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeAttached();
  const transfers = trackTransfers(page);
  await pasteImage(page, "[data-desktop-expand]");
  const alert = page.locator(".cc-desktop-collapsed [role=alert]");
  await expect(alert).toContainText(/Ảnh nháp.*Enter.*chọn ảnh/);
  expect(await alert.evaluate((node) => node.scrollHeight <= node.clientHeight)).toBe(true);
  await expect(page.locator("html")).toHaveAttribute("data-expansions", "1");
  await page.keyboard.press("Enter");
  await page.setViewportSize({ width: 900, height: 680 });
  await expect(page.locator("[data-local-photos='1']")).toBeVisible();
  await expect(page.locator("[data-attachment-chip]")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-capture-requested", "true");
  expect(transfers.filter((path) => path === "voice" || path.startsWith("/attachments"))).toEqual([]);
});

for (const kind of ["broken", "oversized"] as const) {
  test("a refused Orb paste rejects the " + kind + " PNG without claiming it was kept", async ({ page }) => {
    const transfers = trackTransfers(page);
    await refuseFirstExpansion(page, "vi");
    await page.locator("[data-desktop-expand]").evaluate((button, size) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(size)], "invalid.png", { type: "image/png" }));
      button.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, kind === "broken" ? 16 : 25 * 1024 * 1024 + 1);
    const alert = page.locator(".cc-desktop-collapsed [role=alert]");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/Không thêm.*PNG/);
    await expect(page.locator("html")).toHaveAttribute("data-expansions", "1");
    await page.keyboard.press("Enter");
    await page.setViewportSize({ width: 900, height: 680 });
    await expect(page.locator("[data-local-photos='0']")).toBeVisible();
    await expect(page.locator("[data-local-edit], [data-photo-editor]")).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveAttribute("data-capture-requested", "true");
    expect(transfers).toEqual([]);
  });
}

test("paste on a fresh welcome screen needs no prior click and reload clears private drafts", async ({ page }) => {
  const transfers = trackTransfers(page);
  await page.goto("/");
  await expect(page.locator("[data-onboarding]")).toBeVisible();
  await pasteImage(page, "body");
  await expect(page.locator("[data-photo-editor]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-local-edit]")).toContainText("pasted-");
  await expect(page.locator("[data-local-edit]")).toBeFocused();
  await page.reload();
  await expect(page.locator("[data-local-photos='0']")).toBeVisible();
  await expect(page.locator("[data-local-edit], [data-photo-editor]")).toHaveCount(0);
  expect(transfers).toEqual([]);
});

test("the welcome Orb scrolls with four private photos on a small screen", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 390 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const image = { ...await photo(page, 64), name: "a".repeat(140) + ".png" };
  await page.locator("[data-local-photos] input").setInputFiles(Array(4).fill(image));
  await expect(page.locator("[data-photo-editor]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-local-photos='4']")).toBeVisible();
  const scroller = page.locator(".cc-scroll");
  await expect.poll(() => scroller.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  const centerError = () => page.evaluate(() => {
    const box = document.querySelector(".cc-hero-orb")!.getBoundingClientRect();
    const orb = document.querySelector("canvas.cc-empty-orb")!.getBoundingClientRect();
    return Math.abs((box.top + box.bottom - orb.top - orb.bottom) / 2);
  });
  await expect.poll(centerError).toBeLessThan(3);
  for (const end of [true, false, true]) {
    await scroller.evaluate((node, down) => node.scrollTo({ top: down ? node.scrollHeight : 0, behavior: "instant" }), end);
    if (end) {
      expect(await scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      await expect(page.locator("[data-local-edit='0']")).toBeInViewport();
    }
    await expect.poll(centerError).toBeLessThan(3);
  }
  await page.locator("[data-local-remove='3']").click();
  await expect(page.locator("[data-local-photos='3'] [data-local-pick]")).toBeFocused();
  await page.locator("[data-onboarding-start]").click();
  await expect(page.locator("[data-local-photos='3']")).toBeVisible();
  await page.locator("[data-local-clear]").click();
  await expect(page.locator("[data-local-photos='0'] [data-local-pick]")).toBeFocused();
});

test("with no account and microphone permission denied, a dropped photo exports from the welcome Orb", async ({ page, context }) => {
  await context.grantPermissions([]);
  const transfers = trackTransfers(page);
  const started = Date.now();
  await page.goto("/");
  await expect(page.locator("[data-onboarding]")).toBeVisible();
  expect(await page.evaluate(async () => (await navigator.permissions.query({ name: "microphone" })).state)).toBe("denied");
  const image = await photo(page, 40);
  const hash = createHash("sha256").update(image.buffer).digest("hex");
  const drop = await page.evaluateHandle((bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(bytes)], "photo.png", { type: "image/png" }));
    return transfer;
  }, [...image.buffer]);
  await page.locator(".cc-hero-orb").dispatchEvent("drop", { dataTransfer: drop });
  await drop.dispose();
  await expect(page.locator("[data-photo-editor]")).toHaveAttribute("data-photo-source", hash);
  await expect(page.locator("[data-photo-voice], [data-composer]")).toHaveCount(0);
  await page.locator("[data-photo-brightness]").fill("20");
  const downloaded = page.waitForEvent("download");
  await page.locator("[data-photo-export]").click();
  const file = await downloaded;
  expect(file.suggestedFilename()).not.toBe(image.name);
  const bytes = readFileSync(await file.path());
  const rgb = await page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(data)], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    return [bitmap.width, bitmap.height, ...ctx.getImageData(0, 0, 1, 1).data];
  }, [...bytes]);
  expect(rgb).toEqual([48, 32, 91, 151, 116, 255]);
  console.log("Local first export and pixel check (ms)", Date.now() - started);
  await page.keyboard.press("Escape");
  await page.locator("[data-onboarding-start]").click();
  await expect(page.locator("[data-needs-token]")).toBeVisible();
  await page.locator("[data-local-edit]").click();
  await expect(page.locator("[data-photo-brightness]")).toHaveValue("20");
  await expect(page.locator("[data-photo-editor]")).toHaveAttribute("data-photo-source", hash);
  await page.locator("[data-photo-undo]").click();
  await expect(page.locator("[data-photo-brightness]")).toHaveValue("0");
  expect(transfers).toEqual([]);
});

test("a private region fill and its undo stay with one of two identical drafts through setup", async ({ page }) => {
  const transfers = trackTransfers(page);
  await page.goto("/");
  const file = await photo(page, 40);
  await page.locator("[data-local-photos] input").setInputFiles([file, file]);
  const editor = page.locator("[data-photo-editor]");
  await expect(editor).toBeVisible();
  await expect(editor.locator("[data-photo-voice]")).toHaveCount(0);
  const pixel = () => editor.locator("[data-photo-preview]").evaluate((canvas) =>
    Array.from((canvas as HTMLCanvasElement).getContext("2d")!.getImageData(14, 10, 1, 1).data));
  const original = [220, 30, 50, 255];
  const filled = [40, 100, 65, 255];
  await expect.poll(pixel).toEqual(original);
  await expect(editor.locator("[data-photo-remove]")).toBeVisible();
  await editor.locator("[data-photo-remove]").click();
  for (const [key, value] of Object.entries({ width: 6, height: 6, x: 12, y: 8 })) {
    const input = editor.locator('[data-photo-region="' + key + '"]');
    await input.fill(String(value));
    await input.press("Enter");
  }
  await editor.locator("[data-photo-run]").click();
  await expect(editor.locator("[data-photo-result]")).toBeVisible();
  await expect.poll(pixel).toEqual(original);
  await editor.locator("[data-photo-adopt]").click();
  await expect.poll(pixel).toEqual(filled);
  await page.keyboard.press("Escape");
  await page.locator("[data-onboarding-start]").click();
  await expect(page.locator("[data-needs-token]")).toBeVisible();
  await page.locator("[data-local-edit='1']").click();
  await expect.poll(pixel).toEqual(original);
  await expect(editor.locator("[data-photo-undo]")).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.locator("[data-local-remove='1']").click();
  await page.locator("[data-local-edit='0']").click();
  await expect.poll(pixel).toEqual(filled);
  await editor.locator("[data-photo-undo]").click();
  await expect.poll(pixel).toEqual(original);
  await editor.locator("[data-photo-redo]").click();
  await expect.poll(pixel).toEqual(filled);
  expect(transfers).toEqual([]);
});

test("two identically named local photos retain separate edits during setup and never become conversation attachments", async ({ page }) => {
  const port = process.env.CC_E2E_NODE_PORT;
  if (!port) throw new Error("Run through playwright.config.ts");
  const identity = JSON.parse(readFileSync(".data/e2e/identity.json", "utf8")) as { localToken: string };
  await page.goto("/?token=" + identity.localToken + "&gateway=" + encodeURIComponent("http://127.0.0.1:" + port));
  const transfers = trackTransfers(page);
  const picker = page.locator("[data-local-photos] input");
  const files = [await photo(page, 30), await photo(page, 90)];
  await picker.setInputFiles(files);
  await page.locator("[data-photo-contrast]").fill("18");
  await page.keyboard.press("Escape");
  await page.locator("[data-local-edit='1']").click();
  await expect(page.locator("[data-photo-contrast]")).toHaveValue("0");
  await page.keyboard.press("Escape");
  await picker.setInputFiles([files[0]!, files[0]!, files[0]!]);
  await expect(page.locator("[data-local-photos='2'] [role='alert']")).toBeVisible();
  await page.locator("[data-onboarding-start]").click();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible();
  await expect(page.locator("[data-attachment-chip]")).toHaveCount(0);
  await page.locator("[data-settings='true']").click();
  await expect(page.locator("#cc-tab-ai")).toBeVisible();
  await pasteImage(page, "#cc-tab-ai");
  await expect(page.locator("[data-photo-editor]")).toHaveCount(0);
  await expect(page.locator("[data-local-photos='2']")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.locator("[data-local-edit='0']").click();
  await expect(page.locator("[data-photo-contrast]")).toHaveValue("18");
  await page.keyboard.press("Escape");
  await page.locator("[data-local-remove='0']").click();
  await page.locator("[data-local-edit='0']").click();
  await expect(page.locator("[data-photo-contrast]")).toHaveValue("0");
  await page.keyboard.press("Escape");
  expect(transfers.filter((path) => path === "voice" || path.startsWith("/attachments"))).toEqual([]);

  const composer = page.locator("[data-composer]");
  await composer.fill("Keep this separate");
  await pasteImage(page, "[data-composer]");
  await expect(page.locator("[data-attachment-chip]")).toHaveAttribute("data-attachment-state", "ready");
  await expect(page.locator("[data-local-photos='1']")).toBeVisible();
  await page.locator("[data-local-edit='0']").click();
  await expect(page.locator("[data-photo-editor]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(composer).toHaveValue("Keep this separate");
  await expect(page.locator("[data-attachment-chip]")).toHaveCount(1);
  await composer.press("Enter");
  await expect(page.locator('[data-role="user"] [data-attachment-block]')).toHaveCount(1);
  await expect(page.locator("[data-local-photos='1']")).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-role="user"] [data-attachment-block]')).toHaveCount(1);
  await expect(page.locator("[data-local-edit]")).toHaveCount(0);
});
