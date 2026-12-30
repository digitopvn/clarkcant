import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

import { expect, type Page } from "@playwright/test";

import { createDesktopContext } from "../../desktop/src/desktop-context.mjs";

/**
 * A desktop for a journey in Chromium, with the real service from the desktop's main process behind the page.
 *
 * Its grants, handles, expiry and capture checks are the real ones. Only the operating system is played: which text or
 * files are selected, which windows there are, what the person answers in a system dialog. That the system itself does
 * what is played here is the Electron smoke's to prove.
 */

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (!NODE_PORT) throw new Error("CC_E2E_NODE_PORT is not set; run this suite through playwright.config.ts");
export const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function chunk(name: string, data: Buffer): Buffer {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(name, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

/** A real grey picture of the size asked for. */
export function png(width: number, height: number, shade = 120): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const rows = Buffer.alloc((width + 1) * height, shade);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

const EDITOR = {
  id: "77", app: "Editor", title: "notes.txt", bounds: { x: 10, y: 10, width: 320, height: 200 }, frame: { x: 10, y: 10, width: 320, height: 200 },
  minimized: false, own: false, sensitive: false,
};

/** A desktop whose system is played by `world`, with the real service between it and the page. */
export async function openDesktop(page: Page, folder: string, options: {
  grants?: string[]; ttlMs?: number; kind?: string; locale?: "en" | "vi";
  /** Open the page on a node of the journey's own instead of the suite's. */
  open?: () => Promise<void>;
} = {}) {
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
    const heard: Record<string, Set<(payload: unknown) => void>> = { "desktop:contextChanged": new Set(), "desktop:contextCollected": new Set(), "desktop:away": new Set() };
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
    scope.clarkcant = { setCompactMode: async () => ({ ok: false, refused: "not in this test" }), onAway: listen("desktop:away"), desktopContext };
  }, options.locale ?? "en");
  await (options.open?.() ?? openApp(page, options.locale));
  return { world, context };
}

/** Lock the computer or unlock it, in the words the desktop's main process has for it. */
export const lock = (page: Page, away: boolean) =>
  page.evaluate((value) => {
    (window as unknown as { __publish: (name: string, payload: unknown) => void }).__publish("desktop:away", { version: 1, away: value });
  }, away);

export const token = (): string => (JSON.parse(readFileSync(join(process.cwd(), ".data", "e2e", "identity.json"), "utf8")) as { localToken: string }).localToken;

/** Settings follows the language saved on the node over the page's own, and every spec shares that node. */
export async function setNodeLanguage(page: Page, value: "en" | "vi"): Promise<void> {
  const answer = await page.request.put(`${GATEWAY}/preferences/experience.language`, { headers: { authorization: `Bearer ${token()}` }, data: { value } });
  expect(answer.ok()).toBe(true);
}

export async function openApp(page: Page, locale: "en" | "vi" = "en"): Promise<void> {
  await setNodeLanguage(page, locale);
  await page.route("**/suggestions?language=*", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }));
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}
