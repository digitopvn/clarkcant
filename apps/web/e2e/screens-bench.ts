import { expect, type Browser, type BrowserContext, type BrowserContextOptions, type Locator, type Page } from "@playwright/test";

import type { OwnNode } from "./own-node.ts";

/**
 * One person's desktop, phone and tablet, each a browser of its own signed in to the same node.
 *
 * They are emulated: the size, the finger instead of a mouse and the way a phone lays a page out are Chromium's own.
 * What a real phone's browser, keyboard and audio do is not seen here.
 */
export const PHONE = { width: 390, height: 844 } as const;
export const TABLET = { width: 1180, height: 820 } as const;
const DESKTOP = { width: 1440, height: 900 } as const;

const SCREENS = {
  desktop: { viewport: DESKTOP },
  phone: { viewport: PHONE, screen: PHONE, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  tablet: { viewport: TABLET, screen: TABLET, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
} as const satisfies Record<string, BrowserContextOptions>;

/** What a page did that a person would hear, or that their microphone light would show. */
export interface Heard {
  microphones: number;
  voices: number;
  notices: { title: string; body: string }[];
}

export interface Screen {
  context: BrowserContext;
  page: Page;
  /** Microphones asked for, sounds started and notices shown outside the page, since it was loaded. */
  heard: () => Promise<Heard>;
  /** Connections it opened to talk over. */
  calls: () => number;
  /** Whether the person is looking at this page. Every page here believes so until told otherwise. */
  look: (at: boolean) => Promise<void>;
}

/** Runs in the page, before anything of the app. */
function watchPage(): void {
  const scope = window as unknown as { __heard: Heard; __looked: boolean; Notification: unknown };
  scope.__heard = { microphones: 0, voices: 0, notices: [] };
  scope.__looked = true;
  document.hasFocus = () => scope.__looked;
  const media = navigator.mediaDevices as MediaDevices | undefined;
  if (media !== undefined) {
    const open = media.getUserMedia.bind(media);
    media.getUserMedia = (asked) => {
      scope.__heard.microphones += 1;
      return open(asked);
    };
  }
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...at: [number?, number?, number?]) {
    scope.__heard.voices += 1;
    start.apply(this, at);
  };
  scope.Notification = class {
    static permission = "granted";
    static requestPermission = (): Promise<string> => Promise.resolve("granted");
    onclick: (() => void) | null = null;
    constructor(title: string, options?: { body?: string }) {
      scope.__heard.notices.push({ title, body: options?.body ?? "" });
    }
    close(): void {
      // Nothing is on any screen.
    }
  };
}

export async function openScreen(browser: Browser, node: OwnNode, kind: keyof typeof SCREENS, options: BrowserContextOptions = {}): Promise<Screen> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, permissions: ["microphone"], ...SCREENS[kind], ...options });
  context.setDefaultTimeout(20_000);
  await context.addInitScript(watchPage);
  const page = await context.newPage();
  let calls = 0;
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname === "/voice") calls += 1;
  });
  const { links } = (await node.cli("web", "code", "--label", kind)) as { links: string[] };
  await page.goto(links[0] ?? "");
  const start = page.locator("[data-onboarding-start]");
  await expect(start.or(composer(page))).toBeVisible({ timeout: 20_000 });
  if (await start.isVisible()) await start.click();
  await expect(composer(page)).toBeVisible();
  return {
    context,
    page,
    heard: () => page.evaluate(() => (window as unknown as { __heard: Heard }).__heard),
    calls: () => calls,
    look: (at) =>
      page.evaluate((looked) => {
        (window as unknown as { __looked: boolean }).__looked = looked;
        window.dispatchEvent(new Event(looked ? "focus" : "blur"));
      }, at),
  };
}

export const composer = (page: Page): Locator => page.locator("[data-composer]");
export const work = (page: Page): Locator => page.locator("[data-phone-work]");
export const canvasMark = (page: Page): Locator => page.locator("[data-canvas-mark]");
export const noteOf = (page: Page, itemId: string): Locator => page.locator(`[data-canvas-item="${itemId}"], [data-phone-thing="${itemId}"]`).locator("[data-canvas-note]");

export async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

export type Api = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** What the owner's own token answers, for looking at what the node holds and for setting a scene. */
export const apiOf = (node: OwnNode): Api => async (method, path, body) => {
  const response = await fetch(`${node.origin}${path}`, {
    method,
    headers: { authorization: `Bearer ${node.localToken}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}: ${text}`);
  return JSON.parse(text) as never;
};

export interface SceneNow {
  sceneId: string;
  cursor: string;
  items: { itemId: string; title: string | null; note: string | null; pinned: boolean; position: { x: number; y: number } }[];
  conflicts: { field: string }[];
}
export const sceneNow = async (api: Api): Promise<SceneNow> => (await api<{ scene: SceneNow }>("GET", "/workspace")).scene;

let commands = 0;
/** Puts notes on the canvas before anybody looks. */
export async function putNotes(api: Api, ...notes: readonly (readonly [id: string, title: string, x: number, y?: number])[]): Promise<void> {
  const { sceneId, cursor } = await sceneNow(api);
  const { outcomes } = await api<{ outcomes: { status: string }[] }>("POST", `/workspace/scenes/${sceneId}/commands`, {
    v: 1,
    clientId: "client_setting",
    after: cursor,
    commands: notes.map(([id, title, x, y = 0]) => ({
      v: 1, commandId: `cmd_setting${String((commands += 1))}`, base: cursor, type: "item.add", itemId: id, target: { kind: "note" }, title, note: `${title}: ghi trên máy tính.`,
      position: { x, y }, size: { width: 280, height: 200 },
    })),
  });
  expect(outcomes.map((outcome) => outcome.status)).toEqual(notes.map(() => "applied"));
}

/** Everything the page keeps in this browser, as one text to look for words in. */
export const keptText = (page: Page): Promise<string> => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));

/**
 * A page saying that it is open, which it does every few seconds. It carries a shape, a conversation's id, three
 * answers of yes or no and the names of notices that just arrived, so a journey that allows no message, upload or
 * started work leaves it out of its count.
 */
export const saysItIsOpen = (pathname: string): boolean => /^\/workspace\/screens\/[^/]+$/u.test(pathname);
