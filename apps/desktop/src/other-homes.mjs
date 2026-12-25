import { createHash } from "node:crypto";
import { isIP } from "node:net";

import { isolatedPreferences, normalizeExternalUrl, reviewBrowserLink } from "./security.mjs";

/**
 * Clark on another computer, in a window of its own.
 *
 * The page in that window comes from the other computer, so this one treats it as a browser treats a site, and no better:
 * no preload and so no bridge, storage of its own per address, no way to another address, and none of what the desktop app
 * does for its own page. A person signs it in with the link or the code any browser uses. It is told apart by a strip this
 * app draws above the page, where the page cannot draw.
 *
 * A certificate this computer does not trust is refused by never answering for it: there is no handler here that could say
 * yes. Plain http is for this computer and for a private address, which is the rule the other end starts by
 * (`apps/runtime/src/exposure.ts`; a test holds the two to each other).
 *
 * Electron is handed in, so what is decided here can be tested without a display.
 */

const STRIP_HEIGHT = 30;
const HOMES_MAX = 20;
const CHECK_TIMEOUT_MS = 10_000;
const ANSWER_MAX_CHARS = 65_536;
const LOAD_ABORTED = -3;
/** What a Clark answers a page that is not signed in, when it does not say `signedIn`: a name it was not given, or an older version. */
const CLARK_REFUSALS = Object.freeze(["HOST_REFUSED", "ORIGIN_REFUSED", "UNAUTHENTICATED"]);

const WORDS = {
  vi: {
    on: "Clark trên {home}",
    lost: "Không mở được Clark trên {home}",
    certificate: "Chứng chỉ của địa chỉ này không đáng tin, nên ClarkCant không mở nó.",
    unreachable: "Máy đó không trả lời. Không có gì ở đó bị thay đổi.",
    again: "Thử lại",
    close: "Đóng",
    link: "Mở {link} trong trình duyệt?",
    mail: "Mở ứng dụng thư để viết thư này?",
    linkFrom: "Clark trên {home} muốn mở địa chỉ này.",
    open: "Mở",
    no: "Không",
    microphone: "Cho Clark trên {home} dùng micro của máy này?",
    microphoneDetail: "Chỉ khi cửa sổ này còn mở. Tiếng bạn nói sẽ được gửi tới máy đó.",
    allow: "Cho phép",
  },
  en: {
    on: "Clark on {home}",
    lost: "Can't open Clark on {home}",
    certificate: "This address's certificate can't be trusted, so ClarkCant doesn't open it.",
    unreachable: "That computer isn't answering. Nothing on it has changed.",
    again: "Try again",
    close: "Close",
    link: "Open {link} in your browser?",
    mail: "Open your mail program to write this email?",
    linkFrom: "Clark on {home} wants to open this address.",
    open: "Open",
    no: "No",
    microphone: "Let Clark on {home} use this computer's microphone?",
    microphoneDetail: "Only while this window is open. What you say is sent to that computer.",
    allow: "Allow",
  },
};

const say = (locale, key, values = {}) =>
  Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), (WORDS[locale] ?? WORDS.en)[key]);

/** An address that is not routable on the public internet, as `isPrivateAddress` in the runtime has it. */
export function isPrivateAddress(address) {
  const plain = address.replace(/^\[|\]$/g, "").replace(/^::ffff:/i, "");
  if (isIP(plain) === 4) {
    const [a = 0, b = 0] = plain.split(".").map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  return isIP(plain) === 6 && (plain === "::1" || /^f[cd]/i.test(plain) || /^fe[89ab]/i.test(plain));
}

const mayBePlain = (hostname) => hostname === "localhost" || isPrivateAddress(hostname);

/**
 * The home an address or a pasted sign-in link names.
 *
 * Only where it is and the one-time code are taken from it. An address without `https://` in front is read as the kind of
 * address it can be: https, or plain http for a private one.
 *
 * @returns {{ ok: true, origin: string, url: string } | { ok: false, refused: "address" | "encryption" }}
 */
export function readHomeAddress(raw) {
  if (typeof raw !== "string" || raw.length > 2_048) return { ok: false, refused: "address" };
  const typed = raw.trim();
  if (typed === "" || /\s/.test(typed)) return { ok: false, refused: "address" };
  try {
    const bare = !/^[a-z][a-z0-9+.-]*:\/\//i.test(typed);
    let url = new URL(bare ? `http://${typed}` : typed);
    if (bare && !mayBePlain(url.hostname)) url = new URL(`https://${typed}`);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username !== "" || url.password !== "") return { ok: false, refused: "address" };
    if (url.protocol === "http:" && !mayBePlain(url.hostname)) return { ok: false, refused: "encryption" };
    const code = /^#signin=[0-9A-Za-z-]{16,40}$/.test(url.hash) ? url.hash : "";
    return { ok: true, origin: url.origin, url: `${url.origin}/${code}` };
  } catch {
    return { ok: false, refused: "address" };
  }
}

/** Where a home's window keeps its sign-in: apart from this app's own page, and from every other home. */
export const partitionOf = (origin) => `persist:home-${createHash("sha256").update(origin).digest("hex").slice(0, 32)}`;

const shortName = (origin) => origin.replace(/^https?:\/\//, "");
const sameOrigin = (target, origin) => {
  try {
    return new URL(target).origin === origin;
  } catch {
    return false;
  }
};
const isCertificateFailure = (text) => /ERR_(CERT|SSL)_/.test(text);

function stripDocument(locale, origin) {
  const [before = "", after = ""] = say(locale, "on").split("{home}");
  const name = shortName(origin).replace(/[&<>"']/g, (letter) => `&#${String(letter.charCodeAt(0))};`);
  const html = `<!doctype html><html lang="${locale}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
:root { color-scheme: light dark; }
body { margin: 0; height: ${String(STRIP_HEIGHT)}px; display: flex; align-items: center; justify-content: center; overflow: hidden;
  font: 12px system-ui, sans-serif; background: light-dark(#e9e4f5, #2b2540); color: light-dark(#2a2140, #ece8f7); }
p { margin: 0; padding: 0 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style><p>${before}<strong>${name}</strong>${after}</p></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/**
 * @param {{
 *   electron: { BrowserWindow: any, WebContentsView: any, session: any, dialog: any, systemPreferences?: any },
 *   openExternal: (url: string) => Promise<unknown>,
 *   settings: { load: () => any, save: (settings: unknown) => void },
 *   icon?: string,
 *   platform?: string,
 *   checkTimeoutMs?: number,
 * }} options
 */
export function createOtherHomes({ electron, openExternal, settings, icon, platform = process.platform, checkTimeoutMs = CHECK_TIMEOUT_MS }) {
  const { BrowserWindow, WebContentsView, session, dialog, systemPreferences } = electron;
  /** Open windows by origin. */
  const open = new Map();
  /** Sessions already given their rules, by origin. */
  const sessions = new Map();

  const remembered = () => {
    try {
      const { homes } = settings.load();
      // Read as anything a person may have edited: an address that would be refused now is not offered.
      return homes.filter((origin, at) => readHomeAddress(origin).origin === origin && homes.indexOf(origin) === at).slice(0, HOMES_MAX);
    } catch {
      return [];
    }
  };
  const remember = (homes) => settings.save({ version: 1, homes: homes.slice(0, HOMES_MAX) });
  const list = () => ({ ok: true, homes: remembered().map((origin) => ({ origin, open: open.has(origin) })) });

  /**
   * A home's session. Everything a page can ask this computer for is refused, except the microphone, which a person is
   * asked about, and putting text on the clipboard after a press. Electron grants all of it when nobody answers.
   */
  function sessionOf(origin) {
    const known = sessions.get(origin);
    if (known !== undefined) return known;
    const own = session.fromPartition(partitionOf(origin));
    sessions.set(origin, own);
    const microphoneOnly = (details) => JSON.stringify(details?.mediaTypes ?? [details?.mediaType]) === '["audio"]';
    own.setPermissionRequestHandler((_contents, permission, answer, details) => {
      if (!sameOrigin(details?.requestingUrl, origin)) answer(false);
      else if (permission === "media" && microphoneOnly(details)) void mayListen(origin).then(answer, () => answer(false));
      else answer(permission === "clipboard-sanitized-write");
    });
    own.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
      if (!sameOrigin(requestingOrigin, origin)) return false;
      if (permission === "media") return microphoneOnly(details) && open.get(origin)?.listens === true;
      return permission === "clipboard-sanitized-write";
    });
    own.setDevicePermissionHandler(() => false);
    return own;
  }

  async function mayListen(origin) {
    const home = open.get(origin);
    if (home === undefined || home.listens) return home !== undefined;
    // Asked when the other computer's page decides, maybe while somebody is typing: Enter must not be the yes.
    const chosen = await ask(home, {
      type: "question",
      defaultId: 1,
      message: say(home.locale, "microphone", { home: shortName(origin) }),
      detail: say(home.locale, "microphoneDetail"),
      buttons: [say(home.locale, "allow"), say(home.locale, "no")],
    });
    if (chosen !== 0) return false;
    home.listens = platform !== "darwin" || (await systemPreferences.askForMediaAccess("microphone"));
    return home.listens;
  }

  /** One question at a time: a page that asks for more is not heard until this one is answered. */
  async function ask(home, question) {
    if (home.asking || home.window.isDestroyed()) return undefined;
    home.asking = true;
    try {
      return (await dialog.showMessageBox(home.window, { cancelId: 1, ...question })).response;
    } finally {
      home.asking = false;
    }
  }

  /** Whether a Clark answers there, asked with nothing but the address. A redirect is not followed: it is another address. */
  async function look(origin) {
    try {
      const answer = await sessionOf(origin).fetch(`${origin}/web-session`, { redirect: "error", signal: globalThis.AbortSignal.timeout(checkTimeoutMs) });
      const text = await answer.text();
      const body = text.length > ANSWER_MAX_CHARS ? undefined : JSON.parse(text);
      return typeof body?.signedIn === "boolean" || CLARK_REFUSALS.includes(body?.code) ? undefined : "notClark";
    } catch (cause) {
      const why = `${cause?.message ?? cause} ${cause?.cause?.message ?? ""}`;
      if (cause instanceof SyntaxError || /REDIRECT/i.test(why)) return "notClark";
      return isCertificateFailure(why) ? "certificate" : "unreachable";
    }
  }

  /**
   * A new sign-in link in a window that is already open. When the page is at the address the link names, Chromium only
   * moves to the new fragment, and the page reads a code when it starts: so it is started again.
   */
  function signInAgain(page, url) {
    const restart = () => {
      page.off("did-navigate", other);
      page.reload();
    };
    const other = () => page.off("did-navigate-in-page", restart);
    page.once("did-navigate-in-page", restart);
    page.once("did-navigate", other);
    void page.loadURL(url).catch(() => undefined);
  }

  function show(origin, url, locale) {
    const name = shortName(origin);
    const window = new BrowserWindow({
      width: 1100,
      height: 760,
      minWidth: 360,
      minHeight: 420,
      title: say(locale, "on", { home: name }),
      autoHideMenuBar: true,
      ...(icon === undefined ? {} : { icon }),
      // The window's own document is the strip: one line of text, with nothing to run.
      webPreferences: { ...isolatedPreferences(), javascript: false, partition: "home-name" },
    });
    const view = new WebContentsView({ webPreferences: { ...isolatedPreferences(), session: sessionOf(origin) } });
    const page = view.webContents;
    const home = { window, page, locale, listens: false, asking: false };
    open.set(origin, home);

    window.contentView.addChildView(view);
    const lay = () => {
      const { width, height } = window.getContentBounds();
      view.setBounds({ x: 0, y: STRIP_HEIGHT, width, height: Math.max(0, height - STRIP_HEIGHT) });
    };
    lay();
    window.on("resize", lay);
    window.on("focus", () => page.focus());
    window.on("page-title-updated", (event) => event.preventDefault());
    window.on("closed", () => {
      if (open.get(origin) === home) open.delete(origin);
      // A view outlives its window until it is closed, with its connection and any sound it is making.
      if (!page.isDestroyed()) page.close();
    });

    const offerLink = async (target) => {
      // Another home's web links have to be https; a mail link only opens a draft on this computer.
      const mail = /^mailto:/i.test(target);
      const link = mail ? reviewBrowserLink(target) : normalizeExternalUrl(target);
      if (!link.ok) return;
      const chosen = await ask(home, {
        type: "question",
        defaultId: 1,
        message: mail ? say(locale, "mail") : say(locale, "link", { link: new URL(link.url).host }),
        detail: `${link.url.slice(0, 300)}\n\n${say(locale, "linkFrom", { home: name })}`,
        buttons: [say(locale, "open"), say(locale, "no")],
      });
      if (chosen === 0) await openExternal(link.url);
    };
    // A failed load is said by `did-fail-load`; the promise fails with it and has nothing to add.
    const load = (target) => void page.loadURL(target).catch(() => undefined);
    const lost = async (reason) => {
      const chosen = await ask(home, {
        type: "warning",
        defaultId: 0,
        message: say(locale, "lost", { home: name }),
        detail: say(locale, isCertificateFailure(reason) ? "certificate" : "unreachable"),
        buttons: [say(locale, "again"), say(locale, "close")],
      });
      if (chosen === 0 && !page.isDestroyed()) load(`${origin}/`);
      else if (chosen === 1 && !window.isDestroyed()) window.close();
    };

    page.setWindowOpenHandler(({ url: target }) => {
      void offerLink(target);
      return { action: "deny" };
    });
    const hold = (event, target) => {
      if (sameOrigin(target, origin)) return;
      event.preventDefault();
      void offerLink(target);
    };
    page.on("will-navigate", hold);
    page.on("will-redirect", (event, target, _inPlace, isMainFrame) => {
      if (isMainFrame) hold(event, target);
    });
    page.on("did-fail-load", (_event, code, description, _target, isMainFrame) => {
      if (isMainFrame && code !== LOAD_ABORTED) void lost(description);
    });
    page.on("render-process-gone", () => void lost(""));
    // Electron picks the first Bluetooth device it finds when nobody answers: nobody's is picked.
    page.on("select-bluetooth-device", (event, _devices, answer) => {
      event.preventDefault();
      answer("");
    });
    // Nobody is asked and Electron would hand over the first certificate this computer holds: none goes.
    page.on("select-client-certificate", (event, _url, _certificates, answer) => {
      event.preventDefault();
      answer();
    });
    // The menu's Reload acts on the window's own document, which is the strip.
    page.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || (input.key !== "F5" && !((input.control || input.meta) && input.key.toLowerCase() === "r"))) return;
      event.preventDefault();
      page.reload();
    });

    void window.loadURL(stripDocument(locale, origin)).catch(() => undefined);
    load(url);
  }

  return {
    list,
    /** Open a home, or bring its window forward. Says why not in one word the page has a sentence for. */
    async open(input) {
      const read = readHomeAddress(input?.address);
      if (!read.ok) return read;
      const { origin, url } = read;
      const refused = open.has(origin) ? undefined : await look(origin);
      if (refused !== undefined) return { ok: false, refused };
      const already = open.get(origin);
      if (already === undefined) show(origin, url, input.locale === "en" ? "en" : "vi");
      else {
        // A link with a new code signs the window in again; the address alone only brings it forward.
        if (url !== `${origin}/`) signInAgain(already.page, url);
        if (already.window.isMinimized()) already.window.restore();
        already.window.focus();
      }
      remember([origin, ...remembered().filter((known) => known !== origin)]);
      return list();
    },
    /** Forget an address: its window closes, and the sign-in it kept on this computer is erased. */
    async forget(origin) {
      if (typeof origin !== "string" || readHomeAddress(origin).origin !== origin) return { ok: false, refused: "address" };
      open.get(origin)?.window.close();
      remember(remembered().filter((known) => known !== origin));
      const own = sessionOf(origin);
      await own.clearStorageData();
      await own.clearCache();
      return list();
    },
    /** The open windows and their pages, for a check that looks at what they can reach. */
    windows: () => [...open.values()].map(({ window, page }) => ({ window, page })),
  };
}
