import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { openVoiceScreen, test } from "./layout-journeys.ts";

import { closePageAfterEach } from "./close-page.ts";
import { holdVoiceAudio } from "./hold-voice-audio.ts";

closePageAfterEach();

/**
 * Minimize and full screen in the desktop window's own chrome.
 *
 * The window is frameless, so these buttons stand in for the ones a title bar would have. The shell's half (a real
 * window entering and leaving full screen) is proven by the Electron smoke. What this suite proves is the client's
 * half, against a stand-in bridge shaped like the preload's:
 *
 * - the buttons appear only when the shell has both verbs;
 * - they work from the keyboard;
 * - the chrome shows what the window reported, including a change the OS made on its own;
 * - a refusal is shown rather than swallowed;
 * - saying "phóng to toàn màn hình" reaches the same verb as the button.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  const path = join(DATA_DIR, "identity.json");
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") {
    throw new Error(`no local token in ${path}`);
  }
  return parsed.localToken;
}

type BridgeShape = "current" | "older" | "refusing" | "refuse-expand" | "delayed-expand" | "delayed-return" | "delayed-fullscreen" | "tiny-normal" | "narrow-normal";

/**
 * A stand-in for the preload bridge, installed before the client loads.
 *
 * It answers the way the main process does, with the window's state after the call. It also records every call on
 * `window.__windowCalls`, and keeps the push callback on `window.__pushWindowState` so a test can play the OS.
 * There is no `getSession`, so the client takes its session from the URL like any other suite.
 */
async function installBridge(page: Page, shape: BridgeShape): Promise<void> {
  await page.addInitScript((kind: BridgeShape) => {
    const scope = window as unknown as Record<string, unknown>;
    const calls: unknown[] = [];
    const expansions: Array<(accepted: boolean) => void> = [];
    scope.__windowCalls = calls;
    scope.__releaseExpand = (accepted = true) => expansions.shift()?.(accepted);
    const bridge: Record<string, unknown> = {
      setCompactMode: async (action: unknown) => {
        calls.push(["setCompactMode", action]);
        const compact = (action as { type: string }).type === "enter-compact";
        if (kind === "refuse-expand" && !compact) return { ok: false, refused: "cannot expand this window" };
        if (kind === "delayed-expand" && !compact) {
          const allowed = await new Promise<boolean>((resolve) => expansions.push(resolve));
          if (!allowed) return { ok: false, refused: "cannot expand this window" };
          // publishWindowMode sends the settled state before answering the renderer.
          (scope.__pushWindowState as (payload: unknown) => void)({ ok: true, mode: "normal", fullScreen: false, minimized: false });
        }
        const size = compact ? { width: 68, height: 56 }
          : kind === "tiny-normal" ? { width: 148, height: 148 }
          : kind === "narrow-normal" ? { width: 320, height: 360 }
          : { width: 1100, height: 760 };
        return {
          ok: true, mode: compact ? "compact" : "normal", alwaysOnTop: false,
          bounds: { x: 0, y: 0, ...size },
        };
      },
    };
    if (kind !== "older") {
      bridge.onNotificationClicked = (callback: () => void) => {
        scope.__notificationClicked = callback;
        return () => { scope.__notificationClicked = undefined; };
      };
      bridge.setWindowMode = async (mode: string) => {
        calls.push(["setWindowMode", mode]);
        if (kind === "refusing") return { ok: false, refused: "the Orb is unavailable" };
        if (kind === "delayed-return" && !scope.__releaseReturn) {
          await new Promise<void>((resolve) => { scope.__releaseReturn = resolve; });
          (scope.__pushWindowState as (payload: unknown) => void)({ ok: true, mode, fullScreen: false, minimized: false });
        }
        return { ok: true, mode, bounds: { x: 0, y: 0, width: 148, height: 148 }, alwaysOnTop: false };
      };
      bridge.minimizeWindow = async () => {
        calls.push(["minimizeWindow"]);
        if (kind === "refusing") return { ok: false, refused: "this window cannot be minimized" };
        return { ok: true, fullScreen: false, minimized: true };
      };
      bridge.setFullScreen = async (value: unknown) => {
        calls.push(["setFullScreen", value]);
        const outcome = kind === "delayed-fullscreen"
          ? await new Promise<string>((resolve) => { scope.__releaseFullScreen = resolve; })
          : kind === "refusing" ? "refused" : "accepted";
        if (outcome === "refused") return { ok: false, refused: "this window cannot go full screen" };
        // The desktop's bounded wait can also finish with the old flag still set.
        // Entering fullscreen from the Orb restores the normal window first.
        const state = {
          ok: true, fullScreen: outcome === "accepted" && value === true, minimized: false,
          ...(kind === "delayed-return" && value === true ? { mode: "normal" } : {}),
        };
        // The main process pushes the same state from the window's own enter/leave events.
        (scope.__pushWindowState as ((payload: unknown) => void) | undefined)?.(state);
        return state;
      };
      bridge.onWindowStateChanged = (callback: (payload: unknown) => void) => {
        scope.__pushWindowState = callback;
        return () => {
          scope.__pushWindowState = undefined;
        };
      };
    }
    scope.clarkcant = bridge;
  }, shape);
}

async function openApp(page: Page, compactPreview = false): Promise<void> {
  await page.route("**/suggestions?language=*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }),
  );
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}${compactPreview ? "&cc-compact=1" : ""}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function windowCalls(page: Page): Promise<unknown[]> {
  return await page.evaluate(() => (window as unknown as { __windowCalls: unknown[] }).__windowCalls);
}

async function releaseExpand(page: Page, accepted = true): Promise<void> {
  await page.evaluate((allowed) => (window as unknown as { __releaseExpand: (ok: boolean) => void }).__releaseExpand(allowed), accepted);
}

async function pushMode(page: Page, mode: "compact" | "orb" | "normal", fullScreen = false): Promise<void> {
  await page.evaluate((state) => {
    const push = (window as unknown as { __pushWindowState: (payload: unknown) => void }).__pushWindowState;
    push({ ok: true, minimized: false, ...state });
  }, { mode, fullScreen });
}

const minimize = (page: Page) => page.locator('[data-desktop-minimize="true"]');
const fullScreen = (page: Page) => page.locator('[data-desktop-fullscreen="true"]');

test("a plain browser draws no window chrome at all", async ({ page }) => {
  await openApp(page);
  await expect(page.locator('[data-desktop-chrome="true"]')).toHaveCount(0);
});

test("an older shell keeps its chrome but gets no minimize or full screen button", async ({ page }) => {
  await installBridge(page, "older");
  await openApp(page);
  await expect(page.locator('[data-desktop-chrome="true"]')).toBeVisible();
  await expect(minimize(page)).toHaveCount(0);
  await expect(fullScreen(page)).toHaveCount(0);
  await page.locator("[data-desktop-compact]").click();
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "compact");
  await page.setViewportSize({ width: 68, height: 56 });
  await page.locator("[data-desktop-expand]").click();
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
  expect(await windowCalls(page)).toEqual([["setCompactMode", { type: "enter-compact" }], ["setCompactMode", { type: "expand" }]]);
});

for (const screen of ["welcome", "disconnected"] as const) {
  test(`the Orb restores keyboard focus on the ${screen} screen`, async ({ page }) => {
    await installBridge(page, "current");
    if (screen === "welcome") await page.addInitScript(() => localStorage.removeItem("cc_onboarded"));
    await page.goto("/");
    const content = page.locator(screen === "welcome" ? "[data-onboarding-start]" : "[data-needs-token]");
    await expect(content).toBeVisible();
    const shrink = page.locator("[data-desktop-compact]");
    await shrink.press("Enter");
    const restore = page.locator("[data-desktop-expand]");
    await expect(restore).toBeFocused();
    await expect(content).toBeHidden();
    await restore.press("Space");
    await expect(content).toBeVisible();
    await expect(shrink).toBeFocused();
  });
}

test("the silent Orb restores the same draft and uploaded file without asking for a microphone", async ({ page }) => {
  let voiceSockets = 0;
  page.on("websocket", (socket) => { if (new URL(socket.url()).pathname === "/voice") voiceSockets += 1; });
  await installBridge(page, "current");
  // The browser-only preview flag must have no authority to start desktop capture.
  await openApp(page, true);
  const composer = page.locator("[data-composer]");
  await composer.fill("Bản nháp chưa gửi");
  await page.locator("[data-attachment-input]").setInputFiles({
    name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("keep this file"),
  });
  const chip = page.locator('[data-attachment-chip="draft.txt"]');
  await expect(chip).toHaveAttribute("data-attachment-state", "ready");
  const conversation = await page.evaluate(() => sessionStorage.getItem("cc_conversation"));
  expect(conversation).toBeTruthy();
  const collapse = page.locator("[data-desktop-compact]");
  await expect(collapse).toHaveAccessibleName(/Orb/);
  await collapse.press("Enter");
  const shell = page.locator(".cc-shell");
  await expect(shell).toHaveAttribute("data-window-mode", "orb");
  await page.setViewportSize({ width: 148, height: 148 });
  await expect(composer).toBeHidden();
  const restore = page.locator("[data-desktop-expand]");
  await expect(restore.locator("canvas[data-orb]")).toBeInViewport({ ratio: 1 });
  await expect(restore).toBeFocused();
  await page.keyboard.press("Space");
  await expect(shell).toHaveAttribute("data-window-mode", "normal");
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Bản nháp chưa gửi");
  await expect(chip).toHaveAttribute("data-attachment-state", "ready");
  expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBe(conversation);
  expect(voiceSockets).toBe(0);
  expect(await windowCalls(page)).toEqual([["setWindowMode", "orb"], ["setCompactMode", { type: "expand" }]]);
});

// The Orb's own window, and the voice bar's once nothing is spoken, which is also the only small one of an older shell.
for (const [shape, width, height] of [["current", 148, 148], ["older", 68, 56]] as const) {
  test(`the silent Orb says how many things its tray holds in a window of ${String(width)} by ${String(height)}`, async ({ page }) => {
    await installBridge(page, shape);
    await openApp(page);
    const files = ["mot.txt", "hai.txt"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) }));
    await page.locator("[data-attachment-input]").setInputFiles(files);
    await expect(page.locator('[data-attachment-chip][data-attachment-state="ready"]')).toHaveCount(2);
    await page.locator("[data-desktop-compact]").press("Enter");
    await page.setViewportSize({ width, height });
    const count = page.locator("[data-desktop-tray-count]");
    const orb = page.locator("[data-desktop-expand]");
    await expect(count).toBeInViewport({ ratio: 1 });
    await expect(count).toHaveText("Khay ngữ cảnh: 2 mục");
    await expect(orb).toHaveAccessibleDescription("Khay ngữ cảnh: 2 mục");
    await page.screenshot({ path: test.info().outputPath("silent-orb.png") });
    const covered = await page.locator(".cc-desktop-collapsed button:not([data-desktop-expand])").evaluateAll((buttons, seen) =>
      buttons.filter((button) => {
        const box = button.getBoundingClientRect();
        return box.left < seen!.x + seen!.width && box.right > seen!.x && box.top < seen!.y + seen!.height && box.bottom > seen!.y;
      }).length, await count.boundingBox());
    expect(covered, "it covers no other button").toBe(0);
    // In the smaller one it lies on the Orb, and a press on it is a press on the Orb.
    const at = (await count.boundingBox())!;
    await (shape === "older" ? page.mouse.click(at.x + 8, at.y + at.height - 2) : orb.press("Enter"));
    await expect(orb).toHaveCount(0);
    await page.setViewportSize({ width: 1100, height: 760 });
    await page.locator("[data-attachment-remove]").first().click();
    await page.locator("[data-attachment-remove]").first().click();
    await page.locator("[data-desktop-compact]").press("Enter");
    await expect(orb).toBeVisible();
    await expect(count).toHaveText("");
  });
}

test("a question about another screen opens the small voice window, which has no room for it", async ({ page }) => {
  await installBridge(page, "current");
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  let phoneTalks = false;
  await page.route("**/workspace/screens/*", async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    const response = await route.fetch();
    const answer = await response.json() as { others: unknown[] };
    const phone = { shape: "phone", attended: true, conversationId: null, voice: true, seenAt: new Date().toISOString() };
    await route.fulfill({ response, json: { ...answer, others: phoneTalks ? [phone] : [] } });
  });
  await openApp(page);
  await page.locator("button[data-voice-open]").click();
  const again = page.locator("[data-voice-try-again]");
  await expect(again).toBeVisible();
  await page.locator("[data-desktop-compact]").press("Enter");
  await page.setViewportSize({ width: 148, height: 148 });
  phoneTalks = true;
  await again.press("Enter");
  await expect.poll(() => windowCalls(page)).toContainEqual(["setCompactMode", { type: "expand" }]);
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(page.locator("[data-screens-notice='asking']")).toBeVisible();
  await expect(again, "nothing started").toBeVisible();
});

test("the silent Orb opens Settings by keyboard and returns focus without starting capture", async ({ page }) => {
  let voiceSockets = 0;
  page.on("websocket", (socket) => { if (new URL(socket.url()).pathname === "/voice") voiceSockets += 1; });
  await installBridge(page, "current");
  await openApp(page);
  const composer = page.locator("[data-composer]");
  await composer.fill("Bản nháp chưa gửi");
  await page.locator("[data-desktop-compact]").press("Enter");
  await page.setViewportSize({ width: 148, height: 148 });
  await expect(page.locator("[data-desktop-expand]")).toBeFocused();
  await page.keyboard.press("Tab");
  const settings = page.getByRole("button", { name: "Cài đặt", exact: true });
  await expect(settings).toBeFocused();
  await expect(settings).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Space");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(composer).toBeHidden();
  await expect(page.locator(".cc-modal-head button")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#cc-tab-experience")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#cc-tab-ai")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "orb");
  await page.setViewportSize({ width: 148, height: 148 });
  await expect(settings).toBeFocused();
  await page.locator("[data-desktop-expand]").click();
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Bản nháp chưa gửi");
  expect(voiceSockets).toBe(0);
  expect(await windowCalls(page)).toEqual([
    ["setWindowMode", "orb"], ["setCompactMode", { type: "expand" }],
    ["setWindowMode", "orb"], ["setCompactMode", { type: "expand" }],
  ]);
});

test("the Orb offers the canvas once something is on it, after Settings and beside it, and opens it", async ({ page }) => {
  await installBridge(page, "current");
  await openApp(page);
  await page.locator("[data-desktop-compact]").press("Enter");
  await page.setViewportSize({ width: 148, height: 148 });
  await expect(page.locator("[data-desktop-settings]")).toBeVisible();
  await expect(page.locator("[data-desktop-canvas]"), "an empty canvas nobody asked for is not offered").toHaveCount(0);

  await page.evaluate(() => localStorage.setItem("clarkcant.canvas.known", "2"));
  await page.reload();
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.locator("[data-desktop-compact]").press("Enter");
  await page.setViewportSize({ width: 148, height: 148 });
  await expect(page.locator("[data-desktop-expand]")).toBeFocused();
  const boxes = [];
  for (const control of ["[data-desktop-settings]", "[data-desktop-canvas]"]) {
    await page.keyboard.press("Tab");
    await expect(page.locator(control)).toBeFocused();
    await expect(page.locator(control)).toBeInViewport({ ratio: 1 });
    boxes.push((await page.locator(control).boundingBox())!);
  }
  const [settings, canvas] = boxes;
  expect(canvas!.x + canvas!.width).toBeLessThanOrEqual(settings!.x);
  await page.keyboard.press("Enter");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(page.locator("[data-canvas='true']")).toBeVisible();
  await expect(page.locator("[data-composer]")).toBeVisible();
});

test("a notification keeps the inbox in front when the Orb Settings click answers late", async ({ page }) => {
  await installBridge(page, "current");
  await openApp(page);
  await page.locator("[data-desktop-compact]").click();
  const inbox = page.locator('[data-inbox-panel="ready"]');
  await page.route("**/app-intents", async (route) => {
    const response = await route.fetch();
    await pushMode(page, "normal");
    await page.evaluate(() => (window as unknown as { __notificationClicked: () => void }).__notificationClicked());
    await expect(inbox).toBeVisible();
    await route.fulfill({ response });
  }, { times: 1 });
  const lateGear = page.waitForResponse((response) => response.url().endsWith("/app-intents") &&
    response.request().postDataJSON()?.kind === "settings.open");
  await page.locator("[data-desktop-settings]").click();
  await (await lateGear).finished();
  await expect(page.locator("[data-intent-notice]")).toContainText("Đã bỏ qua yêu cầu mở Cài đặt");
  await expect(inbox).toBeVisible();
  await expect(page.locator("#cc-tab-experience")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-composer]")).toBeVisible();
});

test("a notification opened during a slow Orb expansion keeps the inbox in front", async ({ page }) => {
  await installBridge(page, "delayed-expand");
  await openApp(page);
  await page.locator("[data-desktop-compact]").click();
  await page.locator("[data-desktop-settings]").click();
  await expect.poll(() => windowCalls(page)).toContainEqual(["setCompactMode", { type: "expand" }]);
  // The native notification restores the window before sending the click. Its restore
  // can settle before an older mode request finishes reading back the compositor state.
  await pushMode(page, "normal");
  await page.evaluate(() => (window as unknown as { __notificationClicked: () => void }).__notificationClicked());
  const inbox = page.locator('[data-inbox-panel="ready"]');
  await expect(inbox).toBeVisible();
  await releaseExpand(page);
  await expect(page.locator(".cc-shell")).not.toHaveAttribute("data-settings-window", "true");
  await expect(inbox).toBeVisible();
  await expect(page.locator("#cc-tab-experience")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-composer]")).toBeVisible();
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
});

/** Presses the voice button. On the stage that starts as the command bar, so the voice screen these use is opened. */
async function startVoice(page: Page): Promise<void> {
  await page.locator("button[data-voice-open]").click();
  await openVoiceScreen(page);
}

async function pressSettingsAsWindowCollapses(page: Page): Promise<void> {
  // A header press can still be waiting for its intent when the shell collapses.
  await page.locator("[data-voice-minimize]").click();
  await page.route("**/app-intents", async (route) => {
    const response = await route.fetch();
    await pushMode(page, "orb");
    await route.fulfill({ response });
  }, { times: 1 });
  await page.locator("[data-settings]").click();
  await expect.poll(() => windowCalls(page)).toContainEqual(["setCompactMode", { type: "expand" }]);
}

test("a newer spoken return to the conversation cancels a pending Settings opening", async ({ page, request }) => {
  const whilePaused = await holdVoiceAudio(page);
  await installBridge(page, "delayed-expand");
  await openApp(page);
  await scriptVoice(request, "quay lại cuộc trò chuyện");
  await startVoice(page);
  await whilePaused(() => pressSettingsAsWindowCollapses(page));
  await expect(page.locator("[data-voice-transcript-agent]")).toContainText("Tui quay lại cuộc trò chuyện", { timeout: 20_000 });
  await page.locator("[data-voice-mute]").click();
  await releaseExpand(page);
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
  await expect(page.locator("[data-composer]")).toBeAttached();
  await expect(page.locator("[data-modal]")).toHaveCount(0);
  await page.locator("[data-voice-end]").click();
  await expect(page.locator("[data-composer]")).toBeVisible();
});

function listenForVoiceIntent(page: Page, kind: string) {
  let heard = false;
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/voice") return;
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      const frame = JSON.parse(payload) as { type: string; decision?: { intent?: { kind: string } } };
      if (frame.type === "app-intent" && frame.decision?.intent?.kind === kind) heard = true;
    });
  });
  return () => expect.poll(() => heard, { timeout: 20_000, intervals: [50] }).toBe(true);
}

async function speakDuringReturn(page: Page, request: APIRequestContext, words = "mở settings", kind = "settings.open"): Promise<void> {
  const whilePaused = await holdVoiceAudio(page);
  await installBridge(page, "delayed-return");
  await openApp(page);
  const heard = listenForVoiceIntent(page, kind);
  await scriptVoice(request, words);
  await startVoice(page);
  await whilePaused(async () => {
    await pressSettingsAsWindowCollapses(page);
    await page.locator("[data-modal] [data-voice-reply-sound]").click();
    await page.keyboard.press("Escape");
    await expect.poll(() => windowCalls(page)).toContainEqual(["setWindowMode", "orb"]);
  });
  await heard();
  // The fixture repeats the utterance. Only this request should affect the window.
  await page.locator("[data-voice-mute]").click();
}

test("a spoken reopening waits for the previous return to the Orb", async ({ page, request }) => {
  await speakDuringReturn(page, request);
  await page.evaluate(() => (window as unknown as { __releaseReturn: () => void }).__releaseReturn());
  await expect.poll(() => windowCalls(page)).toEqual([
    ["setCompactMode", { type: "expand" }], ["setWindowMode", "orb"], ["setCompactMode", { type: "expand" }],
  ]);
  await expect(page.locator("#cc-tab-experience")).toBeVisible();
  await expect(page.locator("[data-modal] [data-voice-reply-sound]")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-modal] [data-voice-mute]")).toHaveAttribute("data-muted", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-voice-minimize]")).toBeFocused();
  await page.locator("[data-voice-minimize]").click();
  await expect(page.locator("[data-modal]")).toHaveCount(0);
  await page.locator("[data-voice-end]").click();
});

test("a notification supersedes the spoken reopening during a slow return to the Orb", async ({ page, request }) => {
  await speakDuringReturn(page, request);
  await pushMode(page, "normal");
  await page.evaluate(() => (window as unknown as { __notificationClicked: () => void }).__notificationClicked());
  const inbox = page.locator('[data-inbox-panel="ready"]');
  await expect(inbox).toBeVisible();
  await page.evaluate(() => (window as unknown as { __releaseReturn: () => void }).__releaseReturn());
  await expect.poll(async () => (await windowCalls(page))[2]).toEqual(["setCompactMode", { type: "expand" }]);
  await expect(inbox).toBeVisible();
  await expect(page.locator("#cc-tab-experience")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator("[data-voice-end]").click();
  await expect(page.locator("[data-composer]")).toBeVisible();
});

async function speakWhileSettingsOpen(page: Page, request: APIRequestContext, shape: BridgeShape, words: string): Promise<void> {
  const whilePaused = await holdVoiceAudio(page);
  await installBridge(page, shape);
  await openApp(page);
  await scriptVoice(request, words);
  await startVoice(page);
  await whilePaused(async () => {
    await pressSettingsAsWindowCollapses(page);
    if (shape === "delayed-expand") await releaseExpand(page);
    await expect(page.locator("#cc-tab-experience")).toBeVisible();
  });
}

test("an explicit spoken return from open Settings keeps the conversation in the normal window", async ({ page, request }) => {
  await speakWhileSettingsOpen(page, request, "current", "quay lại cuộc trò chuyện");
  await expect(page.locator("[data-modal]")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator(".cc-shell")).not.toHaveAttribute("data-settings-window", "true");
  expect(await windowCalls(page)).toEqual([["setCompactMode", { type: "expand" }]]);
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
  await expect(page.locator("[data-settings]")).toBeVisible();
  await expect(page.locator("[data-voice-minimize]")).toBeFocused();
  await page.locator("[data-voice-end]").click();
  await expect(page.locator("[data-composer]")).toBeVisible();
});

test("an explicit spoken expansion keeps the window open after Settings closes", async ({ page, request }) => {
  await speakWhileSettingsOpen(page, request, "current", "mở rộng cửa sổ");
  await expect.poll(async () => (await windowCalls(page))[1], { timeout: 20_000 }).toEqual(["setCompactMode", { type: "expand" }]);
  await page.locator("[data-modal] [data-voice-mute]").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".cc-shell")).not.toHaveAttribute("data-settings-window", "true");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
  await expect(page.locator("[data-voice-minimize]")).toBeFocused();
  await page.locator("[data-voice-end]").click();
  await expect(page.locator("[data-composer]")).toBeVisible();
});

for (const outcome of ["accepted", "refused", "repeated"] as const) {
  test(`dismissing Settings waits for a spoken expansion that is ${outcome}`, async ({ page, request }) => {
    await speakWhileSettingsOpen(page, request, "delayed-expand", "mở rộng cửa sổ");
    const expand = ["setCompactMode", { type: "expand" }];
    const commands = outcome === "repeated" ? [expand, expand, expand] : [expand, expand];
    await expect.poll(() => windowCalls(page), { timeout: 20_000, intervals: [50] }).toEqual(commands);
    await page.locator("[data-modal] [data-voice-mute]").click();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-modal]")).toHaveCount(0);
    expect(await windowCalls(page)).toEqual(commands);
    if (outcome === "repeated") {
      // A refusal of the first spoken request must not restore the Orb over the next one.
      await releaseExpand(page, false);
      await expect(page.locator("[data-intent-notice]")).toHaveText("cannot expand this window");
      expect(await windowCalls(page)).toEqual(commands);
    }
    const accept = outcome !== "refused";
    await releaseExpand(page, accept);
    const shell = page.locator(".cc-shell");
    await expect(shell).not.toHaveAttribute("data-settings-window", "true");
    await expect(shell).toHaveAttribute("data-window-mode", accept ? "normal" : "orb");
    if (!accept) await expect(page.getByRole("alert")).toHaveText("cannot expand this window");
    expect(await windowCalls(page)).toEqual(accept ? commands : [...commands, ["setWindowMode", "orb"]]);
    await expect(page.locator("[data-voice-minimize]")).toBeFocused();
    await expect(page.locator("[data-voice-mute]")).toHaveAttribute("data-muted", "true");
    await page.locator("[data-voice-end]").click();
  });
}

for (const mode of ["fullscreen", "expand"] as const) {
  test(`a spoken ${mode} request waits for an earlier automatic return`, async ({ page, request }) => {
    const fullscreen = mode === "fullscreen";
    await speakDuringReturn(page, request, fullscreen ? "phóng to toàn màn hình" : "mở rộng cửa sổ", `window.${mode}`);
    const expand = ["setCompactMode", { type: "expand" }];
    const commands = [expand, ["setWindowMode", "orb"]];
    expect(await windowCalls(page)).toEqual(commands);
    await page.evaluate(() => (window as unknown as { __releaseReturn: () => void }).__releaseReturn());
    await expect.poll(() => windowCalls(page)).toEqual([...commands, fullscreen ? ["setFullScreen", true] : expand]);
    await expect(fullScreen(page)).toHaveAttribute("aria-pressed", String(fullscreen));
    await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
    await expect(page.locator("[data-voice-mute]")).toHaveAttribute("data-muted", "true");
    await page.locator("[data-voice-end]").click();
  });
}

test("a spoken compact request takes priority over a pending notification restore", async ({ page, request }) => {
  const whilePaused = await holdVoiceAudio(page);
  await installBridge(page, "delayed-return");
  await openApp(page);
  const heard = listenForVoiceIntent(page, "window.minimal");
  await scriptVoice(request, "thu về thanh voice");
  await startVoice(page);
  await whilePaused(async () => {
    await pressSettingsAsWindowCollapses(page);
    await expect(page.locator("#cc-tab-experience")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(() => windowCalls(page)).toContainEqual(["setWindowMode", "orb"]);
    await pushMode(page, "normal");
    await page.evaluate(() => (window as unknown as { __notificationClicked: () => void }).__notificationClicked());
    await expect(page.locator('[data-inbox-panel="ready"]')).toBeVisible();
  });
  const compact = ["setCompactMode", { type: "enter-compact" }];
  await heard();
  expect(await windowCalls(page)).toEqual([["setCompactMode", { type: "expand" }], ["setWindowMode", "orb"]]);
  await page.evaluate(() => (window as unknown as { __releaseReturn: () => void }).__releaseReturn());
  await expect.poll(async () => (await windowCalls(page))[2]).toEqual(compact);
  await expect(page.locator(".cc-shell")).not.toHaveAttribute("data-settings-window", "true");
  expect(await windowCalls(page)).toEqual([["setCompactMode", { type: "expand" }], ["setWindowMode", "orb"], compact]);
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "compact");
  await page.locator("[data-voice-end]").click();
});

test("a newer full-screen change survives dismissing Settings opened from the Orb", async ({ page }) => {
  await installBridge(page, "current");
  await openApp(page);
  await page.locator("[data-desktop-compact]").click();
  await page.locator("[data-desktop-settings]").click();
  await expect(page.locator("#cc-tab-experience")).toBeVisible();
  // The desktop keeps the named mode normal when the OS enters full screen.
  await pushMode(page, "normal", true);
  await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-modal]")).toHaveCount(0);
  await expect(page.locator("[data-composer]")).toBeFocused();
  await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "true");
  expect(await windowCalls(page)).toEqual([["setWindowMode", "orb"], ["setCompactMode", { type: "expand" }]]);
});

for (const outcome of ["accepted", "refused", "unchanged"] as const) {
  test(`dismissing Settings waits for a spoken fullscreen request that is ${outcome}`, async ({ page, request }) => {
    await speakWhileSettingsOpen(page, request, "delayed-fullscreen", "phóng to toàn màn hình");
    const commands = [["setCompactMode", { type: "expand" }], ["setFullScreen", true]];
    await expect.poll(() => windowCalls(page), { timeout: 20_000, intervals: [50] }).toEqual(commands);
    await page.locator("[data-modal] [data-voice-mute]").click();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-modal]")).toHaveCount(0);
    expect(await windowCalls(page)).toEqual(commands);
    await page.evaluate((answer) => (window as unknown as { __releaseFullScreen: (result: string) => void }).__releaseFullScreen(answer), outcome);
    const shell = page.locator(".cc-shell");
    await expect(shell).not.toHaveAttribute("data-settings-window", "true");
    if (outcome === "accepted") {
      await expect(shell).toHaveAttribute("data-window-mode", "normal");
      await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("[data-voice-minimize]")).toBeFocused();
      expect(await windowCalls(page)).toEqual(commands);
    } else {
      await expect(shell).toHaveAttribute("data-window-mode", "orb");
      await expect(page.getByRole("alert")).toContainText(outcome === "refused" ? "this window cannot go full screen" : "Không xác nhận được lệnh");
      expect(await windowCalls(page)).toEqual([...commands, ["setWindowMode", "orb"]]);
    }
    await expect(page.locator("[data-voice-mute]")).toHaveAttribute("data-muted", "true");
    await page.locator("[data-voice-end]").click();
  });
}

test("a spoken taskbar minimization reports a shell refusal without resizing", async ({ page, request }) => {
  await installBridge(page, "refusing");
  await openApp(page);
  await scriptVoice(request, "thu nhỏ cửa sổ xuống thanh tác vụ");
  await page.locator("button[data-voice-open]").click();
  await expect.poll(() => windowCalls(page), { timeout: 20_000, intervals: [50] }).toEqual([["minimizeWindow"]]);
  await page.locator("[data-voice-mute]").click();
  await expect(page.locator("[data-intent-notice]")).toHaveText("this window cannot be minimized");
  await expect(page.locator("[data-intent-notice]")).toBeVisible();
  await page.locator("[data-voice-end]").click();
  expect(await windowCalls(page)).toEqual([["minimizeWindow"]]);
});

test("a refused expansion leaves the Orb usable and no hidden Settings behind", async ({ page }) => {
  await installBridge(page, "refuse-expand");
  await openApp(page);
  await page.locator("[data-desktop-compact]").click();
  await page.setViewportSize({ width: 148, height: 148 });
  const settings = page.locator("[data-desktop-settings]");
  await settings.click();
  await expect(page.getByRole("alert")).toHaveText("cannot expand this window");
  await expect(settings).toBeFocused();
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "orb");
  await expect(page.locator("[data-modal]")).toHaveCount(0);
  await pushMode(page, "normal");
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(page.locator("[data-composer]")).toBeFocused();
  await expect(page.locator("[data-modal]")).toHaveCount(0);
});

test("a refused Orb stays in the same window with the draft visible", async ({ page }) => {
  await installBridge(page, "refusing");
  await openApp(page);
  await page.locator("[data-composer]").fill("Keep this");
  await page.locator("[data-desktop-compact]").click();
  await expect(page.locator(".cc-desktop-problem")).toHaveText("the Orb is unavailable");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
  await expect(page.locator("[data-composer]")).toHaveValue("Keep this");
});

test("native compact and Orb changes preserve one muted voice session and End keeps it closed", async ({ page }) => {
  let voiceSockets = 0;
  page.on("websocket", (socket) => { if (new URL(socket.url()).pathname === "/voice") voiceSockets += 1; });
  await installBridge(page, "current");
  await openApp(page);
  await page.locator('button[data-voice-open="true"]').click();
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  const mute = page.locator("[data-voice-mute]");
  const expand = page.locator("[data-voice-minimize]");
  const end = page.locator("[data-voice-end]");
  await pushMode(page, "compact");
  await page.setViewportSize({ width: 68, height: 56 });
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "compact");
  for (const control of [mute, expand, end]) await expect(control).toBeInViewport({ ratio: 1 });
  await mute.click();
  await expect(mute).toHaveAttribute("data-muted", "true");
  await pushMode(page, "orb");
  await page.setViewportSize({ width: 148, height: 148 });
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "orb");
  await expand.click();
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(page.locator(".cc-voice-scrim")).toHaveAttribute("data-voice-collapsed", "false");
  await expect(mute).toHaveAttribute("data-muted", "true");
  await pushMode(page, "compact");
  await page.setViewportSize({ width: 68, height: 56 });
  await end.click();
  await expect(page.locator("[data-desktop-expand]")).toBeFocused();
  await pushMode(page, "normal");
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(page.locator("[data-composer]")).toBeFocused();
  await expect(page.locator("[data-voice-state]")).toHaveCount(0);
  expect(voiceSockets).toBe(1);
});

test("full screen and back from the keyboard, showing what the window reported", async ({ page }) => {
  await installBridge(page, "current");
  await openApp(page);

  await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "false");
  await expect(fullScreen(page)).toHaveAttribute("aria-label", "Phóng to cửa sổ ra toàn màn hình");

  await fullScreen(page).focus();
  await page.keyboard.press("Enter");
  await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "true");
  await expect(fullScreen(page)).toHaveAttribute("aria-label", "Thoát toàn màn hình, trả cửa sổ về kích thước cũ");
  await expect(page.locator('[data-desktop-mode="fullscreen"]')).toBeVisible();
  // Focus stays on the control that was used, so the same key takes the window back.
  await expect(fullScreen(page)).toBeFocused();

  await page.keyboard.press("Space");
  await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "false");

  await minimize(page).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => windowCalls(page)).toEqual([["setFullScreen", true], ["setFullScreen", false], ["minimizeWindow"]]);
});

test("a change the OS made on its own is reflected without anybody clicking", async ({ page }) => {
  await installBridge(page, "current");
  await openApp(page);
  await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "false");

  await page.evaluate(() => {
    const push = (window as unknown as { __pushWindowState?: (payload: unknown) => void }).__pushWindowState;
    push?.({ ok: true, fullScreen: true, minimized: false });
  });
  await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "true");
  expect(await windowCalls(page)).toEqual([]);
});

test("a shell that refuses full screen says so and the button does not pretend", async ({ page }) => {
  await installBridge(page, "refusing");
  await openApp(page);

  await fullScreen(page).click();
  await expect(page.locator(".cc-desktop-problem")).toHaveText("this window cannot go full screen");
  await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "false");
});

/**
 * A bridge whose `status` answer is held until the test releases it, saying whether this desktop can keep the window on
 * top. Native Wayland says it cannot, and the pin must then never be offered, not even for the moment before the answer.
 */
async function installPinBridge(page: Page, pinnable: boolean): Promise<void> {
  await page.addInitScript((canPin: boolean) => {
    const scope = window as unknown as Record<string, unknown>;
    let release: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    scope.__releaseStatus = () => release();
    scope.clarkcant = {
      onWindowStateChanged: (listener: (payload: unknown) => void) => {
        scope.__pushWindowState = listener;
        return () => { scope.__pushWindowState = undefined; };
      },
      setCompactMode: async () => ({ ok: true, mode: "normal", bounds: { x: 0, y: 0, width: 1100, height: 760 }, alwaysOnTop: false }),
      status: async () => {
        await answered;
        return { ok: true, window: { mode: "normal", alwaysOnTop: false, fullScreen: false, pinnable: canPin } };
      },
    };
  }, pinnable);
}

const pin = (page: Page) => page.locator('[data-desktop-pin="true"]');
const pinSlot = (page: Page) => page.locator('[data-desktop-pin-pending="true"]');

async function releaseStatus(page: Page): Promise<void> {
  await page.evaluate(() => (window as unknown as { __releaseStatus: () => void }).__releaseStatus());
}

test("a desktop that cannot keep the window on top never shows a pin, not even before the shell answers", async ({ page }) => {
  await installPinBridge(page, false);
  await openApp(page);
  await expect(page.locator('[data-desktop-chrome="true"]')).toBeVisible();

  // Before the answer: the pin's place is held, invisible and out of the keyboard's reach.
  await expect(pin(page)).toHaveCount(0);
  await expect(pinSlot(page)).toHaveCount(1);
  await expect(pinSlot(page)).toBeHidden();
  await expect(pinSlot(page)).toHaveAttribute("aria-hidden", "true");

  await releaseStatus(page);
  await expect(pinSlot(page)).toHaveCount(0);
  await expect(pin(page)).toHaveCount(0);
});

test("a desktop that can pin shows the pin once the shell has answered", async ({ page }) => {
  await installPinBridge(page, true);
  await openApp(page);
  await expect(pinSlot(page)).toHaveCount(1);
  await releaseStatus(page);
  await expect(pin(page)).toBeVisible();
  await expect(pinSlot(page)).toHaveCount(0);
});

test("a late startup snapshot cannot reopen a window collapsed by a newer host event", async ({ page }) => {
  await installPinBridge(page, true);
  await openApp(page);
  await pushMode(page, "orb");
  await expect(page.locator("[data-desktop-expand]")).toBeFocused();
  await releaseStatus(page);
  // The pin state from the same reply is still used after an external restore.
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "orb");
  await pushMode(page, "normal");
  await expect(pin(page)).toBeVisible();
  await expect(page.locator("[data-composer]")).toBeFocused();
});

/**
 * Script what the fixture voice provider will hear next. With `seconds` the words are said once, after that much audio;
 * without it, again after every second of audio.
 */
async function scriptVoice(request: APIRequestContext, words: string, seconds?: number): Promise<void> {
  const response = await request.post(`${GATEWAY}/voice-fixture/words`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { words, seconds },
  });
  expect(response.status()).toBe(200);
}

async function askOrbForSettings(page: Page, request: APIRequestContext, shape: BridgeShape = "current") {
  let voiceSockets = 0;
  page.on("websocket", (socket) => { if (new URL(socket.url()).pathname === "/voice") voiceSockets += 1; });
  const whilePaused = await holdVoiceAudio(page);
  await installBridge(page, shape);
  await openApp(page);
  await page.locator("[data-suggestion]").first().click();
  await expect(page.locator('[data-role="user"]')).toHaveCount(1);
  await page.locator("[data-composer]").fill("Keep this draft");
  // Asked once. Heard again after the host shrinks the window, it would rightly open Settings a second time.
  await scriptVoice(request, "mở settings", 1);
  await startVoice(page);
  await whilePaused(async () => {
    await pushMode(page, "orb");
    await page.setViewportSize({ width: 148, height: 148 });
    await expect(page.locator("[data-voice-minimize]")).toBeFocused();
    await expect(page.locator("[data-voice-transcript]")).toHaveCount(0);
  });
  return () => voiceSockets;
}

test("normal mode with unusably small bounds returns to the live Orb with a reason", async ({ page, request }) => {
  const voiceSockets = await askOrbForSettings(page, request, "tiny-normal");
  const refusal = page.getByRole("alert");
  await expect(refusal).toContainText("Cửa sổ quá nhỏ", { timeout: 20_000 });
  await refusal.click({ trial: true });
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "orb");
  await expect(page.locator("[data-modal]")).toHaveCount(0);
  await page.locator("[data-voice-mute]").click();
  await page.locator("[data-voice-end]").click();
  await expect(page.locator("[data-desktop-expand]")).toBeFocused();
  expect(voiceSockets()).toBe(1);
});

test("a narrow normal window still fits the Settings tabs and voice controls", async ({ page, request }) => {
  await askOrbForSettings(page, request, "narrow-normal");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal", { timeout: 20_000 });
  await page.setViewportSize({ width: 320, height: 360 });
  await page.locator("[data-modal] [data-voice-mute]").click();
  for (const control of ["#cc-tab-experience", "[data-voice-mute]", "[data-voice-reply-sound]", "[data-voice-end]"]) {
    await expect(page.locator(control)).toBeInViewport({ ratio: 1 });
    await page.locator(control).click({ trial: true });
  }
  await page.locator("[data-voice-end]").click();
});

test("a rejected spoken expansion shows the reason over the voice bar and leaves End reachable", async ({ page, request }) => {
  await askOrbForSettings(page, request, "refuse-expand");
  const refusal = page.getByRole("alert");
  await expect(refusal).toHaveText("cannot expand this window", { timeout: 20_000 });
  await refusal.click({ trial: true });
  await expect(page.locator("[data-modal]")).toHaveCount(0);
  await page.locator("[data-voice-end]").click();
  await expect(page.locator("[data-desktop-expand]")).toBeFocused();
});

test("ending capture in Settings keeps the panel usable and returns to a silent Orb", async ({ page, request }) => {
  const voiceSockets = await askOrbForSettings(page, request);
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal", { timeout: 20_000 });
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.locator("[data-modal] [data-voice-end]").click();
  await expect(page.locator(".cc-modal-head button")).toBeFocused();
  await expect(page.locator("[data-voice-state]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "orb");
  await expect(page.locator("[data-desktop-settings]")).toBeFocused();
  expect(voiceSockets()).toBe(1);
});

test("passing from Settings to the Widget Library keeps focus inside the new dialog", async ({ page, request }) => {
  await askOrbForSettings(page, request);
  await expect(page.locator("#cc-tab-experience")).toBeVisible({ timeout: 20_000 });
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.locator("[data-modal] [data-voice-mute]").click();
  await page.locator("#cc-tab-extensions").click();
  await page.locator('[data-widget-library-open="browse"]').click();
  await expect(page.locator('[data-widget-library="true"]')).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "orb");
  await expect(page.locator("[data-voice-minimize]")).toBeFocused();
  await expect(page.locator("[data-voice-mute]")).toHaveAttribute("data-muted", "true");
  await page.locator("[data-voice-end]").click();
});

test("a refused automatic return leaves keyboard focus in the live voice session", async ({ page, request }) => {
  const voiceSockets = await askOrbForSettings(page, request, "refusing");
  await expect(page.locator("#cc-tab-experience")).toBeVisible({ timeout: 20_000 });
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.locator("[data-modal] [data-voice-mute]").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".cc-desktop-problem")).toHaveText("the Orb is unavailable");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
  await expect(page.locator("[data-voice-minimize]")).toBeFocused();
  await expect(page.locator("[data-voice-mute]")).toHaveAttribute("data-muted", "true");
  await page.keyboard.press("Tab");
  await expect(page.locator("[data-voice-end]")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-composer]")).toHaveValue("Keep this draft");
  expect(voiceSockets()).toBe(1);
});

test("a host change to compact while Settings is open returns focus to the live session", async ({ page, request }) => {
  const voiceSockets = await askOrbForSettings(page, request);
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal", { timeout: 20_000 });
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.locator("[data-modal] [data-voice-mute]").click();
  await pushMode(page, "compact");
  await page.setViewportSize({ width: 68, height: 56 });
  await expect(page.locator("[data-modal]")).toHaveCount(0);
  await expect(page.locator("[data-voice-minimize]")).toBeFocused();
  await expect(page.locator("[data-voice-mute]")).toHaveAttribute("data-muted", "true");
  await page.locator("[data-voice-end]").click();
  expect(await windowCalls(page)).toEqual([["setCompactMode", { type: "expand" }]]);
  expect(voiceSockets()).toBe(1);
});

test("asking the Orb for Settings opens usable tabs and returns to the same voice session", async ({ page, request }) => {
  const voiceSockets = await askOrbForSettings(page, request);
  const tab = page.locator("#cc-tab-experience");
  await expect(tab).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "normal");
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(tab).toBeInViewport({ ratio: 1 });
  const mute = page.locator("[data-voice-mute]");
  const sound = page.locator("[data-modal] [data-voice-reply-sound]");
  await expect(sound).toBeInViewport({ ratio: 1 });
  await sound.press("Space");
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect(mute).toHaveAttribute("data-muted", "false");
  await page.locator("[data-modal] [data-voice-mute]").click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await expect(mute).toHaveAttribute("data-muted", "true");
  await expect(page.locator("[data-composer]")).toBeHidden();
  await page.locator("#cc-tab-control").click();
  await expect(page.locator("#cc-tab-control")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "orb");
  await page.setViewportSize({ width: 148, height: 148 });
  await expect(page.locator("[data-voice-minimize]")).toBeFocused();
  await expect(mute).toHaveAttribute("data-muted", "true");
  await page.locator("[data-voice-end]").click();
  await page.locator("[data-desktop-expand]").click();
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(page.locator("[data-composer]")).toHaveValue("Keep this draft");
  await expect(page.locator('[data-role="user"]').first()).toBeVisible();
  expect(voiceSockets()).toBe(1);
});

test("saying “phóng to toàn màn hình” reaches the same verb as the button", async ({ page, request }) => {
  await installBridge(page, "current");
  await openApp(page);
  await page.locator("[data-suggestion]").first().click();
  await expect(page.locator('[data-role="user"]')).toHaveCount(1, { timeout: 15_000 });

  await scriptVoice(request, "phóng to toàn màn hình");
  await startVoice(page);
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });

  await expect(page.getByText("Tui phóng to cửa sổ ra toàn màn hình").first()).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => windowCalls(page), { timeout: 20_000 }).toContainEqual(["setFullScreen", true]);
  await expect(fullScreen(page)).toHaveAttribute("aria-pressed", "true");
});

test("the voice screen leaves the window's own buttons uncovered and working", async ({ page }) => {
  await installBridge(page, "current");
  await holdVoiceAudio(page);
  await openApp(page);
  await startVoice(page);
  await expect(page.locator('.cc-voice-scrim[data-voice-collapsed="false"]')).toBeVisible();
  const covered = await page.locator(".cc-desktop-chrome button:visible").evaluateAll((buttons) =>
    buttons.filter((button) => {
      const box = button.getBoundingClientRect();
      return !button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }).map((button) => button.getAttribute("aria-label")));
  expect(covered).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("voice-below-title-strip.png") });
  await minimize(page).click();
  await expect.poll(() => windowCalls(page)).toContainEqual(["minimizeWindow"]);
  await page.locator("[data-desktop-compact]").click();
  await expect(page.locator(".cc-shell")).toHaveAttribute("data-window-mode", "compact");
  await page.setViewportSize({ width: 68, height: 56 });
  // The compact window is the voice bar itself, with no strip above it.
  await expect.poll(async () => (await page.locator(".cc-voice-scrim").boundingBox())?.y).toBe(0);
});
