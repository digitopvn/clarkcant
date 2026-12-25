import { EventEmitter } from "node:events";

import { beforeEach, describe, expect, it } from "vitest";

import { isPrivateAddress as privateToTheNode } from "../../runtime/src/exposure.ts";
import { createOtherHomes, isPrivateAddress, partitionOf, readHomeAddress } from "../src/other-homes.mjs";

/**
 * Clark on another computer: which addresses are opened, and what the window that shows one may do.
 *
 * Electron is played here, so what is proved is what the app asks Electron for and what it answers a page. That Electron
 * then keeps it is the desktop smoke's to prove (`other-homes-smoke.mjs`).
 */

type Permit = (contents: unknown, permission: string, answer: (allowed: boolean) => void, details: unknown) => void;
type Check = (contents: unknown, permission: string, origin: string, details: unknown) => boolean;
type OpenHandler = (details: { url: string }) => { action: string };

class FakePage extends EventEmitter {
  loaded: string[] = [];
  closed = false;
  reloaded = 0;
  openHandler: OpenHandler | undefined;
  loadURL = async (url: string): Promise<void> => void this.loaded.push(url);
  setWindowOpenHandler = (handler: OpenHandler): void => void (this.openHandler = handler);
  isDestroyed = (): boolean => this.closed;
  close = (): void => void (this.closed = true);
  focus = (): void => undefined;
  reload = (): void => void (this.reloaded += 1);
}

interface WindowOptions {
  title: string;
  webPreferences: Record<string, unknown>;
}

class FakeWindow extends EventEmitter {
  page = new FakePage();
  gone = false;
  minimized = false;
  focused = 0;
  contentView = { addChildView: (): void => undefined };
  options: WindowOptions;
  constructor(options: WindowOptions) {
    super();
    this.options = options;
  }
  loadURL = (url: string): Promise<void> => this.page.loadURL(url);
  getContentBounds = () => ({ x: 0, y: 0, width: 1100, height: 760 });
  isDestroyed = (): boolean => this.gone;
  isMinimized = (): boolean => this.minimized;
  restore = (): void => void (this.minimized = false);
  focus = (): void => void (this.focused += 1);
  close = (): void => {
    this.gone = true;
    this.emit("closed");
  };
}

class FakeView {
  webContents = new FakePage();
  bounds: unknown;
  options: { webPreferences: Record<string, unknown> };
  constructor(options: { webPreferences: Record<string, unknown> }) {
    this.options = options;
  }
  setBounds = (bounds: unknown): void => void (this.bounds = bounds);
}

interface Asked {
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
}

const NOT_SIGNED_IN = '{"signedIn":false,"protocol":{"min":1,"max":1}}';

function desktop() {
  const windows: FakeWindow[] = [];
  const views: FakeView[] = [];
  const sessions = new Map<string, { permit?: Permit; check?: Check; device?: () => boolean; cleared: number }>();
  const asked: Asked[] = [];
  const external: string[] = [];
  const saved: unknown[] = [];
  const world = {
    /** What an address answers when it is looked at. */
    answer: (async () => new Response(NOT_SIGNED_IN)) as (url: string, init: RequestInit) => Promise<Response>,
    /** Which button the person presses. */
    press: 0,
    stored: undefined as unknown,
  };
  const session = {
    fromPartition(name: string) {
      const kept = sessions.get(name) ?? { cleared: 0 };
      sessions.set(name, kept);
      return {
        name,
        fetch: (url: string, init: RequestInit) => world.answer(url, init),
        setPermissionRequestHandler: (handler: Permit) => void (kept.permit = handler),
        setPermissionCheckHandler: (handler: Check) => void (kept.check = handler),
        setDevicePermissionHandler: (handler: () => boolean) => void (kept.device = handler),
        clearStorageData: async () => void (kept.cleared += 1),
        clearCache: async () => undefined,
      };
    },
  };
  const homes = createOtherHomes({
    electron: {
      BrowserWindow: class extends FakeWindow {
        constructor(options: WindowOptions) {
          super(options);
          windows.push(this);
        }
      },
      WebContentsView: class extends FakeView {
        constructor(options: { webPreferences: Record<string, unknown> }) {
          super(options);
          views.push(this);
        }
      },
      session,
      dialog: {
        showMessageBox: async (_window: unknown, question: Asked) => {
          asked.push(question);
          return { response: world.press };
        },
      },
    },
    openExternal: async (url: string) => void external.push(url),
    settings: {
      load: () => world.stored,
      save: (settings: unknown) => {
        world.stored = settings;
        saved.push(settings);
      },
    },
    platform: "linux",
  });
  return { homes, world, windows, views, sessions, asked, external, saved };
}

const HOME = "https://clark.example.com";
const LINK = `${HOME}/#signin=ABCD-EFGH-JKMN-PQRS`;
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("the address of another home", () => {
  it.each([
    ["https://clark.example.com", HOME, `${HOME}/`],
    ["  clark.example.com ", HOME, `${HOME}/`],
    [LINK, HOME, LINK],
    // Only where it is and the code are read; a page's own path or query goes no further.
    ["https://clark.example.com/settings?from=x#elsewhere", HOME, `${HOME}/`],
    ["100.64.0.9:8765", "http://100.64.0.9:8765", "http://100.64.0.9:8765/"],
    ["http://192.168.1.20:8765/", "http://192.168.1.20:8765", "http://192.168.1.20:8765/"],
    ["localhost:8765", "http://localhost:8765", "http://localhost:8765/"],
    ["http://[fd7a::1]:8765", "http://[fd7a::1]:8765", "http://[fd7a::1]:8765/"],
  ])("reads %s", (typed, origin, url) => {
    expect(readHomeAddress(typed)).toEqual({ ok: true, origin, url });
  });

  it("opens plain http only for this computer or a private address", () => {
    for (const open of ["http://clark.example.com", "http://203.0.113.7:8765", "http://8.8.8.8", "http://[2001:db8::1]"]) {
      expect(readHomeAddress(open), open).toEqual({ ok: false, refused: "encryption" });
    }
  });

  it("is refused when it is no address, names a person, or would open something else", () => {
    const bad = ["", "   ", "my server", "file:///home/x", "javascript:alert(1)", "data:text/html,x", "https://me:pw@clark.example.com", "ftp://x.example", 7, undefined, `https://${"a".repeat(3000)}`];
    for (const typed of bad) expect(readHomeAddress(typed), String(typed)).toEqual({ ok: false, refused: "address" });
  });

  it("calls the same addresses private as the node that would be listening there", () => {
    const addresses = [
      "10.0.0.1", "127.0.0.9", "172.15.0.1", "172.16.0.1", "172.31.255.1", "172.32.0.1", "192.168.0.1", "192.169.0.1", "100.63.0.1", "100.64.0.1",
      "100.127.0.1", "100.128.0.1", "169.254.1.1", "8.8.8.8", "::1", "fd00::1", "fc00::1", "fe80::1", "febf::1", "fec0::1", "2001:db8::1",
      "::ffff:10.0.0.1", "::ffff:8.8.8.8", "example.com",
    ];
    for (const address of addresses) expect(isPrivateAddress(address), address).toBe(privateToTheNode(address));
  });
});

describe("the window that shows another home", () => {
  let at: ReturnType<typeof desktop>;
  const only = <T>(list: readonly T[]): T => {
    expect(list).toHaveLength(1);
    return list[0] as T;
  };
  beforeEach(() => {
    at = desktop();
  });

  it("has no preload and no Node, keeps its own storage, and says which computer it shows", async () => {
    expect(await at.homes.open({ address: LINK, locale: "vi" })).toEqual({ ok: true, homes: [{ origin: HOME, open: true }] });
    const view = only(at.views);
    expect(view.options.webPreferences).toMatchObject({
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, allowRunningInsecureContent: false,
    });
    expect(view.options.webPreferences).not.toHaveProperty("preload");
    expect(view.options.webPreferences["session"]).toMatchObject({ name: partitionOf(HOME) });
    expect(partitionOf(HOME)).toMatch(/^persist:home-/);
    expect(partitionOf(HOME)).not.toBe(partitionOf(`${HOME}:8443`));
    expect(view.webContents.loaded).toEqual([LINK]);

    const window = only(at.windows);
    expect(window.options.title).toBe("Clark trên clark.example.com");
    expect(window.options.webPreferences).toMatchObject({ javascript: false, sandbox: true });
    expect(window.options.webPreferences).not.toHaveProperty("preload");
    // The strip is the window's own document, above the page and not under it.
    expect(decodeURIComponent(only(window.page.loaded))).toContain("<p>Clark trên <strong>clark.example.com</strong></p>");
    expect(view.bounds).toEqual({ x: 0, y: 30, width: 1100, height: 730 });
    // A page cannot rename the window.
    let kept = false;
    window.emit("page-title-updated", { preventDefault: () => (kept = true) });
    expect(kept).toBe(true);
  });

  it("remembers the address and never the code, and forgetting it erases the sign-in", async () => {
    await at.homes.open({ address: LINK, locale: "en" });
    await at.homes.open({ address: "100.64.0.9:8765", locale: "en" });
    expect(at.world.stored).toEqual({ version: 1, homes: ["http://100.64.0.9:8765", HOME] });
    expect(JSON.stringify(at.saved)).not.toContain("ABCD");

    expect(await at.homes.forget(HOME)).toEqual({ ok: true, homes: [{ origin: "http://100.64.0.9:8765", open: true }] });
    expect(at.windows[0]?.gone).toBe(true);
    // The page is closed with its window, so nothing goes on being said or listened to.
    expect(at.views[0]?.webContents.closed).toBe(true);
    expect(at.sessions.get(partitionOf(HOME))?.cleared).toBe(1);
  });

  it("offers nothing from a settings file that would be refused today", () => {
    for (const stored of [undefined, "x", { homes: "x" }]) {
      at.world.stored = stored;
      expect(at.homes.list()).toEqual({ ok: true, homes: [] });
    }
    at.world.stored = { homes: ["http://clark.example.com", "file:///home", HOME, HOME, `${HOME}/path`, 3] };
    expect(at.homes.list()).toEqual({ ok: true, homes: [{ origin: HOME, open: false }] });
  });

  const failing = (message: string) => async (): Promise<Response> => {
    throw new Error(message);
  };
  const saying = (body: string, status = 200) => async (): Promise<Response> => new Response(body, { status });
  it.each([
    ["certificate", "a certificate nobody vouches for", failing("net::ERR_CERT_AUTHORITY_INVALID")],
    ["certificate", "something that is not TLS", failing("net::ERR_SSL_PROTOCOL_ERROR")],
    ["unreachable", "nothing listening", failing("net::ERR_CONNECTION_REFUSED")],
    ["notClark", "a move to another address", failing("Attempted to redirect, but redirect policy was 'error'")],
    ["notClark", "somebody's site", saying("<html>welcome</html>")],
    ["notClark", "another program's answer", saying('{"code":"SOMETHING"}', 404)],
    ["notClark", "an empty answer", saying("null")],
  ])("is not opened, and says %s, for %s", async (refused, _what, answer) => {
    at.world.answer = answer;
    expect(await at.homes.open({ address: HOME, locale: "en" })).toEqual({ ok: false, refused });
    expect(at.windows).toEqual([]);
    expect(at.saved).toEqual([]);
  });

  it("is opened for a Clark that refuses this address or is too old, whose own page says what to do", async () => {
    for (const code of ["HOST_REFUSED", "UNAUTHENTICATED"]) {
      at = desktop();
      at.world.answer = saying(JSON.stringify({ code }), 403);
      expect((await at.homes.open({ address: HOME, locale: "en" })).ok).toBe(true);
    }
  });

  it("asks the address without the code, and follows it nowhere else", async () => {
    const looked: [string, RequestInit][] = [];
    at.world.answer = async (url, init) => {
      looked.push([url, init]);
      return new Response(NOT_SIGNED_IN);
    };
    await at.homes.open({ address: LINK, locale: "en" });
    const [url, init] = only(looked);
    expect(url).toBe(`${HOME}/web-session`);
    expect(init.redirect).toBe("error");
  });

  it("stays at its address: a link elsewhere is offered to the browser, and only if the person says so", async () => {
    await at.homes.open({ address: HOME, locale: "en" });
    const page = only(at.views).webContents;
    let stopped = 0;
    const event = { preventDefault: () => (stopped += 1) };
    page.emit("will-navigate", event, `${HOME}/other`);
    page.emit("will-redirect", event, `${HOME}/other`, false, true);
    expect(stopped).toBe(0);

    at.world.press = 1;
    page.emit("will-navigate", event, "https://evil.example/");
    await settle();
    // The same beginning is not the same address.
    page.emit("will-navigate", event, `${HOME}.evil.example/`);
    await settle();
    page.emit("will-redirect", event, "https://evil.example/", false, true);
    await settle();
    expect(stopped).toBe(3);
    expect(page.openHandler?.({ url: "https://docs.example/page" })).toEqual({ action: "deny" });
    await settle();
    expect(at.external).toEqual([]);
    expect(at.asked.at(-1)?.message).toBe("Open docs.example in your browser?");

    at.world.press = 0;
    page.openHandler?.({ url: "https://docs.example/page" });
    await settle();
    expect(at.external).toEqual(["https://docs.example/page"]);
    page.openHandler?.({ url: "mailto:a@docs.example?subject=Hi&attach=/etc/passwd" });
    await settle();
    expect(at.asked.at(-1)?.message).toBe("Open your mail program to write this email?");
    expect(at.external).toEqual(["https://docs.example/page", "mailto:a@docs.example?subject=Hi"]);
    // What is not an https address or a mail link is not even asked about.
    const before = at.asked.length;
    for (const url of ["file:///home/x", "clarkcant://x", "javascript:alert(1)"]) page.openHandler?.({ url });
    await settle();
    expect(at.asked).toHaveLength(before);
  });

  it("gives the page nothing of this computer, and the microphone only when the person agrees", async () => {
    await at.homes.open({ address: HOME, locale: "en" });
    const { permit, check, device } = at.sessions.get(partitionOf(HOME)) ?? {};
    const request = (permission: string, details: Record<string, unknown> = {}): Promise<boolean> =>
      new Promise((resolve) => permit?.(undefined, permission, resolve, { requestingUrl: `${HOME}/`, ...details }));
    for (const permission of ["geolocation", "notifications", "display-capture", "clipboard-read", "openExternal", "midi", "hid", "serial", "usb", "fileSystem", "unknown"]) {
      expect(await request(permission), permission).toBe(false);
      expect(check?.(undefined, permission, HOME, {}), permission).toBe(false);
    }
    expect(device?.()).toBe(false);
    expect(await request("clipboard-sanitized-write")).toBe(true);
    expect(await request("media", { mediaTypes: ["video"] })).toBe(false);
    expect(await request("media", { mediaTypes: ["audio", "video"] })).toBe(false);
    expect(at.asked).toEqual([]);

    const listening = (): boolean | undefined => check?.(undefined, "media", HOME, { mediaType: "audio" });
    at.world.press = 1;
    expect(await request("media", { mediaTypes: ["audio"] })).toBe(false);
    expect(listening()).toBe(false);
    at.world.press = 0;
    expect(await request("media", { mediaTypes: ["audio"], requestingUrl: "https://evil.example/" })).toBe(false);
    expect(await request("media", { mediaTypes: ["audio"] })).toBe(true);
    expect(listening()).toBe(true);
    expect(at.asked).toHaveLength(2);
    // A new window is a new question.
    only(at.windows).close();
    expect(listening()).toBe(false);
  });

  it("never takes Enter for a yes to what the other computer's page asks, and hands it no certificate of this one", async () => {
    await at.homes.open({ address: HOME, locale: "en" });
    const page = only(at.views).webContents;
    at.world.press = 1;
    page.openHandler?.({ url: "https://docs.example/page" });
    await settle();
    await new Promise((resolve) => at.sessions.get(partitionOf(HOME))?.permit?.(undefined, "media", resolve, { requestingUrl: `${HOME}/`, mediaTypes: ["audio"] }));
    expect(at.asked.map((question) => question.buttons[question.defaultId])).toEqual(["No", "No"]);

    let prevented = false;
    let handed: unknown[] | undefined;
    page.emit("select-client-certificate", { preventDefault: () => (prevented = true) }, `${HOME}/`, [{ subjectName: "mine" }], (...chosen: unknown[]) => (handed = chosen));
    expect(prevented).toBe(true);
    expect(handed).toEqual([]);
  });

  it("forgets nothing when it is named no address", async () => {
    for (const given of [undefined, 1, { origin: HOME }, "not an address"]) {
      expect(await at.homes.forget(given as never), String(given)).toEqual({ ok: false, refused: "address" });
    }
  });

  it("says when the other computer is lost, and never offers to go on past a bad certificate", async () => {
    await at.homes.open({ address: HOME, locale: "en" });
    const page = only(at.views).webContents;
    page.emit("did-fail-load", {}, -3, "ERR_ABORTED", `${HOME}/`, true);
    page.emit("did-fail-load", {}, -106, "ERR_INTERNET_DISCONNECTED", `${HOME}/frame`, false);
    await settle();
    expect(at.asked).toEqual([]);
    page.emit("did-fail-load", {}, -106, "ERR_INTERNET_DISCONNECTED", `${HOME}/`, true);
    await settle();
    expect(page.loaded).toEqual([`${HOME}/`, `${HOME}/`]);
    at.world.press = 1;
    page.emit("did-fail-load", {}, -202, "ERR_CERT_AUTHORITY_INVALID", `${HOME}/`, true);
    await settle();
    expect(at.asked.at(-1)).toMatchObject({ message: "Can't open Clark on clark.example.com", buttons: ["Try again", "Close"] });
    expect(at.asked.at(-1)?.detail).toContain("certificate");
    expect(only(at.windows).gone).toBe(true);
  });

  it("is brought forward instead of opened twice, and signs in again with a new link", async () => {
    await at.homes.open({ address: HOME, locale: "en" });
    const window = only(at.windows);
    window.minimized = true;
    // An address that is open is not asked again whether it is there.
    at.world.answer = failing("net::ERR_CONNECTION_REFUSED");
    await at.homes.open({ address: HOME, locale: "en" });
    expect([only(at.windows).minimized, window.focused]).toEqual([false, 1]);
    await at.homes.open({ address: LINK, locale: "en" });
    expect(only(at.views).webContents.loaded).toEqual([`${HOME}/`, LINK]);
  });

  it("picks no Bluetooth device for a page, which Electron would do by itself", async () => {
    const world = desktop();
    await world.homes.open({ address: HOME, locale: "en" });
    const page = world.views[0]?.webContents;
    let prevented = false;
    let picked: unknown;
    page?.emit("select-bluetooth-device", { preventDefault: () => (prevented = true) }, [{ deviceId: "watch" }], (device: string) => (picked = device));
    expect([prevented, picked]).toEqual([true, ""]);
  });

  it("starts an open page again for a new sign-in link it only moved to, and not one that loaded anew", async () => {
    const world = desktop();
    await world.homes.open({ address: HOME, locale: "en" });
    const page = world.views[0]?.webContents;
    await world.homes.open({ address: LINK, locale: "en" });
    expect(page?.loaded.at(-1)).toBe(LINK);
    page?.emit("did-navigate-in-page");
    expect(page?.reloaded).toBe(1);

    await world.homes.open({ address: LINK, locale: "en" });
    page?.emit("did-navigate");
    page?.emit("did-navigate-in-page");
    expect(page?.reloaded).toBe(1);
  });

  it("reloads the page and not the strip", async () => {
    await at.homes.open({ address: HOME, locale: "en" });
    const page = only(at.views).webContents;
    let taken = 0;
    const press = (input: Record<string, unknown>): boolean =>
      page.emit("before-input-event", { preventDefault: () => (taken += 1) }, { type: "keyDown", control: false, meta: false, ...input });
    press({ key: "r" });
    press({ key: "r", control: true });
    press({ key: "F5" });
    press({ key: "R", meta: true, type: "keyUp" });
    expect([page.reloaded, taken]).toEqual([2, 2]);
  });
});
