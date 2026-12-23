import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

import { expect, test, type Page } from "@playwright/test";

import { createDesktopContext } from "../../desktop/src/desktop-context.mjs";

/**
 * Bringing things in from the rest of the desktop, as the person meets it.
 *
 * The service behind the page here is the real one from the desktop's main process: its grants, handles, expiry and
 * capture checks. Only the operating system is played — which text is selected, which windows there are, what the person
 * answers in a system dialog. That the system itself does what is played here is the Electron smoke's to prove.
 */

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (!NODE_PORT) throw new Error("CC_E2E_NODE_PORT is not set; run this suite through playwright.config.ts");
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function chunk(name: string, data: Buffer): Buffer {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(name, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

/** A real grey picture of the size asked for. */
function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const rows = Buffer.alloc((width + 1) * height, 120);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

let folder: string;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "desktop-context-e2e-"));
});
test.afterEach(async ({ page }) => {
  rmSync(folder, { recursive: true, force: true });
  await setNodeLanguage(page, "vi");
});

const EDITOR = {
  id: "77", app: "Editor", title: "notes.txt", bounds: { x: 10, y: 10, width: 320, height: 200 }, frame: { x: 10, y: 10, width: 320, height: 200 },
  minimized: false, own: false, sensitive: false,
};

/** A desktop whose system is played by `world`, with the real service between it and the page. */
async function openDesktop(page: Page, options: { grants?: string[]; ttlMs?: number; kind?: string; locale?: "en" | "vi" } = {}) {
  const world = {
    agree: true as boolean | (() => Promise<boolean>),
    asked: [] as string[],
    looked: 0,
    selection: { ok: true, source: { app: "Files" }, files: [] as string[], folders: 0, virtual: 0, text: "" } as Record<string, unknown>,
    chosen: [] as string[],
    /** The system's own "take this picture?" dialog. */
    confirm: (_signal: AbortSignal): Promise<boolean> => Promise.resolve(true),
    pressed: undefined as (() => void) | undefined,
  };
  const context = createDesktopContext({
    clientId: "desktop-e2e",
    kind: options.kind ?? "windows",
    settings: {
      load: () => ({ version: 1, grants: Object.fromEntries((options.grants ?? []).map((grant) => [grant, true])) }),
      save: () => undefined,
    },
    // SAFETY: the four questions the service asks a system, answered from `world`.
    createSystem: () => ({
      inventory: async () => ({ ok: true, plane: "px", windows: [EDITOR], monitors: [{ x: 0, y: 0, width: 800, height: 600 }] }),
      selection: async () => {
        world.looked += 1;
        return world.selection;
      },
      probe: async () => undefined,
      known: () => ({ inventory: "ok" }),
    }) as never,
    permissions: () => ({}),
    screen: {
      displays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 }, scaleFactor: 1, rotation: 0 }],
      picture: async () => {
        const picture = (width: number, height: number): never =>
          ({ width, height, crop: (area: { width: number; height: number }) => picture(area.width, area.height), png: () => png(width, height) }) as never;
        return picture(800, 600);
      },
      conceal: () => () => undefined,
      confirm: (_details: unknown, signal: AbortSignal) => world.confirm(signal),
      pick: async () => ({ refused: "OVERLAY_UNAVAILABLE" }) as never,
      settleMs: 1,
    },
    askGrant: async (grant) => {
      world.asked.push(grant);
      return typeof world.agree === "function" ? world.agree() : world.agree;
    },
    askUncover: async (apps) => {
      world.asked.push(`uncover ${apps.join(", ")}`);
      return typeof world.agree === "function" ? world.agree() : world.agree;
    },
    openFiles: async () => world.chosen,
    openFolder: async () => folder,
    saveAs: async () => join(folder, "saved.txt"),
    writeFile: async (path, bytes) => writeFileSync(path, bytes),
    shortcut: { register: (_accelerator, pressed) => ((world.pressed = pressed), true), unregister: () => (world.pressed = undefined) },
    summonShell: () => undefined,
    publish: (channel, payload) =>
      void page.evaluate(([name, value]) => (window as unknown as { __publish?: (name: unknown, value: unknown) => void }).__publish?.(name, value), [channel, payload] as const).catch(() => undefined),
    ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
  });

  await page.exposeFunction("__desk", async (method: string, ...args: unknown[]) => {
    const service = context as unknown as Record<string, (...args: unknown[]) => unknown>;
    switch (method) {
      // The two calls the preload shapes on the way: one object for a grant, and paths the page never sees for files.
      case "setGrant":
        return context.setGrant({ grant: args[0], on: args[1] } as never);
      case "adoptFiles":
        // A picture that is only in the clipboard has no path, which here is one no file was written for.
        return context.adoptFiles((args[0] as string[]).map((name) => (existsSync(join(folder, name)) ? join(folder, name) : "")));
      default:
        return service[method]!(...args);
    }
  });
  await page.addInitScript((locale) => {
    localStorage.setItem("cc.locale", locale);
    const scope = window as unknown as Record<string, unknown> & { __desk: (...args: unknown[]) => Promise<unknown> };
    const heard: Record<string, Set<(payload: unknown) => void>> = { "desktop:contextChanged": new Set(), "desktop:contextCollected": new Set() };
    scope.__publish = (name: string, payload: unknown) => heard[name]?.forEach((callback) => callback(payload));
    const listen = (name: string) => (callback: (payload: unknown) => void) => {
      heard[name]!.add(callback);
      return () => heard[name]!.delete(callback);
    };
    const methods = [
      "status", "setGrant", "setShortcut", "setExcludedApps", "chooseScreenshotFolder", "forgetScreenshotFolder", "items", "collectSelection", "pickFiles",
      "recentScreenshots", "preview", "attach", "save", "release", "targets", "captureRegion", "pickRegion", "stop",
    ];
    const desktopContext: Record<string, unknown> = {
      ...Object.fromEntries(methods.map((method) => [method, (...args: unknown[]) => scope.__desk(method, ...args)])),
      adoptFiles: (files: File[]) => scope.__desk("adoptFiles", files.map((file) => file.name)),
      onChanged: listen("desktop:contextChanged"),
      onCollected: listen("desktop:contextCollected"),
    };
    scope.clarkcant = { setCompactMode: async () => ({ ok: false, refused: "not in this test" }), desktopContext };
  }, options.locale ?? "en");
  await openApp(page, options.locale);
  return { world, context };
}

const token = (): string => (JSON.parse(readFileSync(join(process.cwd(), ".data", "e2e", "identity.json"), "utf8")) as { localToken: string }).localToken;

/** Settings follows the language saved on the node over the page's own, and every spec shares that node. */
async function setNodeLanguage(page: Page, value: "en" | "vi"): Promise<void> {
  const answer = await page.request.put(`${GATEWAY}/preferences/experience.language`, { headers: { authorization: `Bearer ${token()}` }, data: { value } });
  expect(answer.ok()).toBe(true);
}

async function openApp(page: Page, locale: "en" | "vi" = "en"): Promise<void> {
  await setNodeLanguage(page, locale);
  await page.route("**/suggestions", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }));
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function openControl(page: Page): Promise<void> {
  await page.locator('[data-settings="true"]').click();
  await page.locator("#cc-tab-control").click();
}

const tray = (page: Page) => page.locator("[data-desk]");
const item = (page: Page) => page.locator("[data-desk-item]");
const refusal = (page: Page) => page.locator("[data-desk] [data-desk-refused]");
const chips = (page: Page) => page.locator("[data-attachment-chip]");

test("a browser has nothing to bring in, and Settings says so for each of the five powers", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cc.locale", "en"));
  await openApp(page);
  await expect(tray(page)).toHaveCount(0);
  await openControl(page);
  const section = page.locator('[data-desk-settings="none"]');
  await section.scrollIntoViewIfNeeded();
  await expect(section).toContainText("open in a browser");
  await expect(section.locator('[role="switch"]')).toHaveCount(0);
  await section.locator("summary").click();
  await expect(section.locator('[data-desk-capability][data-state="unsupported"]')).toHaveCount(5);
});

test("each permission is turned on by itself, by the system's dialog, and a no leaves it off", async ({ page }) => {
  const { world } = await openDesktop(page);
  await expect(tray(page)).toHaveCount(0);
  await openControl(page);
  const toggle = (grant: string) => page.locator(`[data-toggle="desk-${grant}"] input`);
  for (const grant of ["read", "capture", "storage", "export"]) await expect(toggle(grant)).not.toBeChecked();
  await expect(toggle("input")).toBeDisabled();
  await expect(page.locator('[data-toggle-blocked="desk-input"]')).toContainText("does not control the pointer");
  await expect(page.locator("[data-desk-shortcut]")).toContainText("See what I point at");

  world.agree = false;
  await toggle("read").focus();
  await page.keyboard.press("Space");
  await expect(page.locator('[data-desk-settings] [data-desk-refused="DECLINED"]')).toBeVisible();
  await expect(toggle("read")).not.toBeChecked();

  world.agree = true;
  await page.keyboard.press("Space");
  await expect(toggle("read")).toBeChecked();
  for (const grant of ["capture", "storage", "export"]) await expect(toggle(grant)).not.toBeChecked();
  expect(world.asked).toEqual(["read", "read"]);
  await expect(page.locator("[data-desk-shortcut]")).toHaveCount(0);

  await page.locator("[data-desk-excluded-name]").fill("Bank");
  await page.locator("[data-desk-excluded-name]").press("Enter");
  await expect(page.locator('[data-desk-excluded="Bank"]')).toBeVisible();
  // Taking it back asks nobody.
  await toggle("read").press("Space");
  await expect(toggle("read")).not.toBeChecked();
  expect(world.asked).toEqual(["read", "read"]);
  // Letting Clark look at an app again is asked by the system's dialog, and a no keeps the app on the list.
  world.agree = false;
  await page.locator('[data-desk-excluded="Bank"] button').press("Enter");
  await expect(page.locator('[data-desk-settings] [data-desk-refused="DECLINED"]')).toBeVisible();
  await expect(page.locator('[data-desk-excluded="Bank"]')).toBeVisible();
  world.agree = true;
  await page.locator('[data-desk-excluded="Bank"] button').press("Enter");
  await expect(page.locator('[data-desk-excluded="Bank"]')).toHaveCount(0);
  expect(world.asked).toEqual(["read", "read", "uncover Bank", "uncover Bank"]);
  expect(world.looked).toBe(0);
});

test("the summon key brings in the selection, and it reaches the message only when it is attached", async ({ page }) => {
  const { world } = await openDesktop(page, { grants: ["read"] });
  await expect(tray(page)).toHaveAttribute("data-desk", "0");
  expect(world.looked).toBe(0);
  world.selection = { ok: true, source: { app: "Editor", windowTitle: "notes.txt" }, files: [], folders: 0, virtual: 0, text: "a line the person selected" };
  await page.locator("[data-composer]").fill("What does this mean?");
  world.pressed?.();
  await expect(item(page)).toHaveCount(1);
  expect(world.looked).toBe(1);
  await expect(page.locator("[data-desk-status]")).toHaveText("Brought in 1.");
  await expect(item(page)).toContainText("from Editor");
  await expect(tray(page)).not.toContainText("a line the person selected");
  await expect(page.locator("[data-composer]")).toHaveValue("What does this mean?");
  await expect(chips(page)).toHaveCount(0);

  await page.locator("[data-desk-preview]").press("Enter");
  await expect(item(page)).toContainText("a line the person selected");
  // Attaching stores a copy and shows it to a model, so it needs both of those permissions and no other brings them.
  await expect(page.locator("[data-desk-attach]")).toHaveCount(0);
  for (const grant of ["storage", "export"]) {
    await page.locator(`[data-desk-needed] [data-desk-turn-on="${grant}"]`).press("Enter");
    // The button is gone once the permission is on. The keyboard stays in the tray and does not start over at the top.
    await expect(page.locator(`[data-desk-turn-on="${grant}"]`)).toHaveCount(0);
    await expect(page.locator("[data-desk-toggle]")).toBeFocused();
  }
  expect(world.asked).toEqual(["storage", "export"]);
  await page.locator("[data-desk-attach]").press("Enter");
  await expect(chips(page)).toHaveAttribute("data-attachment-state", "ready");
  await expect(page.locator("[data-composer]")).toHaveValue("What does this mean?");

  await page.locator("[data-desk-remove]").press("Enter");
  await expect(item(page)).toHaveCount(0);
  await expect(page.locator("[data-desk-toggle]")).toBeFocused();
  await expect(chips(page)).toHaveCount(1);
});

test("a file that changed after it was brought in is not attached, and the person is told what to do", async ({ page }) => {
  const { world } = await openDesktop(page, { grants: ["read", "storage", "export"], locale: "vi" });
  const path = join(folder, "report.txt");
  writeFileSync(path, "first");
  world.chosen = [path];
  await page.locator("[data-desk-toggle]").press("Enter");
  await page.locator("[data-desk-files]").press("Enter");
  await expect(item(page)).toContainText("report.txt");
  await expect(tray(page)).not.toContainText(folder);
  writeFileSync(path, "second, and longer");
  await page.locator("[data-desk-attach]").press("Enter");
  await expect(refusal(page)).toHaveAttribute("data-desk-refused", "SOURCE_CHANGED");
  await expect(refusal(page)).toContainText("Tệp đã thay đổi");
  await expect(chips(page)).toHaveCount(0);
  await expect(item(page)).toHaveCount(0);
});

test("a file whose upload fails is not said to be with the message, and the reason its chip gives is said", async ({ page }) => {
  const { world } = await openDesktop(page, { grants: ["read", "storage", "export"] });
  const path = join(folder, "report.txt");
  writeFileSync(path, "hello");
  world.chosen = [path];
  await page.locator("[data-desk-toggle]").press("Enter");
  await page.locator("[data-desk-files]").press("Enter");
  await expect(item(page)).toContainText("report.txt");
  let refusing = true;
  await page.route("**/attachments", (route) =>
    refusing && route.request().method() === "POST"
      ? route.fulfill({ status: 507, contentType: "application/json", body: JSON.stringify({ code: "STORAGE_FULL", message: "The disk is full." }) })
      : route.continue());
  await page.locator("[data-desk-attach]").press("Enter");
  await expect(page.locator("[data-desk-not-attached]")).toHaveText("“report.txt” is not with your message. The disk is full.");
  await expect(page.locator("[data-desk-not-attached]")).toHaveAttribute("role", "alert");
  await expect(page.locator("[data-desk-status]")).toBeEmpty();
  await expect(chips(page)).toHaveAttribute("data-attachment-state", "failed");
  // Still in the tray, so it can be tried again.
  refusing = false;
  await page.locator("[data-desk-attach]").press("Enter");
  await expect(page.locator("[data-desk-status]")).toHaveText("“report.txt” is now with the message you are writing.");
  await expect(page.locator("[data-desk-not-attached]")).toHaveCount(0);
});

test("a picture pasted on the tray that is only in the clipboard is sent to the message box in plain words", async ({ page }) => {
  await openDesktop(page, { grants: ["read"] });
  await tray(page).evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  });
  await expect(refusal(page)).toHaveAttribute("data-desk-refused", "NO_FILE_BEHIND");
  await expect(refusal(page)).toContainText("Paste it into the message box instead");
  await expect(item(page)).toHaveCount(0);
  await expect(chips(page)).toHaveCount(0);
});

test("files dropped on the tray wait there instead of being uploaded", async ({ page }) => {
  await openDesktop(page, { grants: ["read"] });
  writeFileSync(join(folder, "dropped.txt"), "hello");
  await tray(page).evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["hello"], "dropped.txt", { type: "text/plain" }));
    element.dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }));
  });
  await expect(item(page)).toContainText("dropped.txt");
  await expect(chips(page)).toHaveCount(0);
});

test("a picture of a window is taken from the keyboard, after the person agrees, and can be stopped", async ({ page }) => {
  const { world } = await openDesktop(page, { grants: ["capture"] });
  await page.locator("[data-desk-toggle]").press("Enter");
  // No frame can be drawn over this screen, and the refusal names the way that works.
  await page.locator("[data-desk-area]").press("Enter");
  await expect(refusal(page)).toHaveAttribute("data-desk-refused", "OVERLAY_UNAVAILABLE");
  await page.locator("[data-desk-targets]").press("Enter");
  const window = page.locator("[data-desk-window]");
  await expect(window).toHaveText("Editor – notes.txt");
  await expect(refusal(page)).toHaveCount(0);

  world.confirm = (signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(false)));
  await window.press("Enter");
  await page.locator("[data-desk-stop]").press("Enter");
  await expect(refusal(page)).toHaveAttribute("data-desk-refused", "STOPPED");
  await expect(page.locator("[data-desk-stop]")).toHaveCount(0);
  await expect(page.locator("[data-desk-toggle]")).toBeFocused();
  await expect(item(page)).toHaveCount(0);

  world.confirm = () => Promise.resolve(true);
  await window.press("Enter");
  await expect(item(page)).toContainText("320 × 200");
  await expect(page.locator("[data-desk-toggle]")).toBeFocused();
  await expect(item(page)).toContainText("from Editor");
  await page.locator("[data-desk-preview]").press("Enter");
  await expect.poll(() => page.locator("img.cc-desk-preview").evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight])).toEqual([320, 200]);
});

test("what was brought in goes away by itself when its time is up, without the desktop being looked at again", async ({ page }) => {
  const { world } = await openDesktop(page, { grants: ["read"], ttlMs: 2_500 });
  world.selection = { ok: true, source: { app: "Editor" }, files: [], folders: 0, virtual: 0, text: "soon gone" };
  await page.locator("[data-desk-toggle]").click();
  await page.locator("[data-desk-selection]").click();
  await expect(item(page)).toHaveCount(1);
  await expect(item(page)).toHaveCount(0);
  await expect(tray(page)).toHaveAttribute("data-desk", "0");
  expect(world.looked).toBe(1);
});

test("on Wayland the tray says what does not work there and keeps the ways that do", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openDesktop(page, { grants: ["read", "capture"], kind: "wayland" });
  await page.locator("[data-desk-toggle]").click();
  await expect(page.locator("[data-desk-selection], [data-desk-area], [data-desk-targets]")).toHaveCount(0);
  await expect(page.locator("[data-desk-blocked]").first()).toContainText("Wayland tells an app nothing");
  await expect(page.locator("[data-desk-files]")).toBeVisible();
  // The newest picture of the folder the person approves the first time they ask.
  writeFileSync(join(folder, "Screenshot.png"), png(8, 8));
  await page.locator("[data-desk-screenshots]").click();
  await expect(item(page)).toContainText("Screenshot.png");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
