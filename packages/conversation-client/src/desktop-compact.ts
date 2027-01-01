/**
 * The client's half of the desktop shell.
 *
 * The same client is served to a plain browser and into the Electron window, so everything here has to answer
 * for a browser without pretending: no bridge means no capability, not a crash and not an invented session.
 *
 * The shell's answers are treated as the state of the world. A window that says it is still expanded after
 * being asked to shrink is a window that is expanded - the OS may have refused, or the request may never have
 * arrived - and a client that echoed its own request instead would draw a bar over a full-size window.
 */

import { WINDOW_MODES, type WindowModeAttribute } from "./input-modality.ts";

/** What a window is: the same four numbers Electron reports from `getBounds()`. */
export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type WindowMode = WindowModeAttribute;

function isWindowMode(value: unknown): value is WindowMode {
  return WINDOW_MODES.some((mode) => mode === value);
}

/** What the client may ask the window to become. */
export type WindowModeAction =
  | { type: "enter-compact" }
  | { type: "enter-orb" }
  | { type: "expand" }
  | { type: "set-always-on-top"; value: boolean };

/** The window's state as the shell reported it, after doing whatever it did. */
export type WindowModeAnswer =
  | { ok: true; mode: WindowMode; bounds: WindowBounds; alwaysOnTop: boolean }
  | { ok: false; refused: string };

/** Whether the window has the whole screen and whether it is in the dock, as the shell reported them. */
interface WindowState {
  fullScreen: boolean;
  minimized: boolean;
  /** Older shells only publish OS flags. */
  mode?: WindowMode;
}

export type WindowStateAnswer =
  | ({ ok: true } & WindowState)
  | { ok: false; refused: string };

/** The node this window belongs to, handed over by the shell rather than read from the URL. */
export interface SessionHandover {
  baseUrl: string;
  token: string;
  /** The home the token belongs to. A shell from before this field does not say, and no draft is then kept. */
  homeId?: string;
}

/**
 * The bridge as this client may use it.
 *
 * Every method is optional: an older shell, or a browser, simply does not have some of them, and each caller
 * asks for the one it needs. There is deliberately no generic invoke here either - the preload does not expose
 * one, so a client that wanted one would have to be changed rather than worked around.
 */
interface DesktopBridge {
  getSession?: () => Promise<unknown>;
  setCompactMode?: (input: WindowModeAction) => Promise<unknown>;
  setWindowMode?: (mode: WindowMode) => Promise<unknown>;
  minimizeWindow?: () => Promise<unknown>;
  setFullScreen?: (value: boolean) => Promise<unknown>;
  onWindowStateChanged?: (callback: (payload: unknown) => void) => unknown;
  /** `target` names the notice or waiting item (`inboxTargetSchema`) a click on the notification should open the inbox on. */
  notify?: (input: { title: string; body: string; target?: string }) => Promise<unknown>;
  /**
   * Returns the unsubscribe: called once, it stops this callback from hearing any later click. The payload carries the
   * clicked notification's `target` when it was shown with one; a shell from before targets calls it with nothing, so
   * the payload is read as untrusted and optional.
   */
  onNotificationClicked?: (callback: (payload?: { target?: unknown }) => void) => () => void;
  status?: () => Promise<unknown>;
  closeWindow?: () => Promise<unknown>;
  /** Hands an https URL to the operating system's browser; the shell refuses any other scheme. */
  openExternal?: (url: string) => Promise<unknown>;
  /** The OS folder dialog, in a window the shell's main process owns. Answers the path the person chose, or that they cancelled. */
  pickDirectory?: (input?: { title?: string }) => Promise<unknown>;
}

/** What became of asking the person for a folder in the OS dialog. */
export type FolderPick = { kind: "picked"; path: string } | { kind: "cancelled" } | { kind: "failed" };

/** Whether this window can open the OS folder dialog: a desktop shell that has one. A browser cannot. */
export function canPickFolder(scope: unknown = globalThis): boolean {
  return desktopBridge(scope)?.pickDirectory !== undefined;
}

/**
 * Ask the person for a folder in the OS dialog. The shell's answer is read as untrusted: anything but a non-empty path
 * or a cancel is a failure, which the caller answers by asking for the path in words instead. A dialog that cannot open
 * (a Linux desktop without a file chooser portal, for one) fails the same way.
 */
export async function pickFolderOnDesktop(title: string, scope: unknown = globalThis): Promise<FolderPick> {
  const bridge = desktopBridge(scope);
  if (bridge?.pickDirectory === undefined) return { kind: "failed" };
  let answer: unknown;
  try {
    answer = await bridge.pickDirectory({ title });
  } catch {
    return { kind: "failed" };
  }
  if (typeof answer !== "object" || answer === null) return { kind: "failed" };
  const { ok, canceled, path } = answer as { ok?: unknown; canceled?: unknown; path?: unknown };
  if (ok !== true) return { kind: "failed" };
  if (canceled === true) return { kind: "cancelled" };
  return typeof path === "string" && path.trim() !== "" ? { kind: "picked", path } : { kind: "failed" };
}

/**
 * Open a URL in the system browser, never inside the app: a provider's sign-in and consent page is the person's
 * conversation with that provider, and the host must not be able to read or script it. The desktop shell hands an https
 * URL to the operating system; a browser client opens a new tab with no opener. A loopback http URL — a development
 * provider such as the reference app's fake connector — asks for a new tab, since the shell's `openExternal` takes only
 * https; the desktop shell makes no tab and hands the address to the system browser.
 */
export function openInSystemBrowser(url: string, scope: unknown = globalThis): void {
  const bridge = desktopBridge(scope);
  if (bridge?.openExternal !== undefined && url.startsWith("https://")) {
    void bridge.openExternal(url);
    return;
  }
  (scope as { open?: (url: string, target: string, features: string) => unknown }).open?.(url, "_blank", "noopener,noreferrer");
}

/** What the window is right now, as the shell read it off the window. */
export interface ShellWindowState {
  mode: WindowMode;
  alwaysOnTop: boolean;
  fullScreen: boolean;
  /**
   * Whether this desktop can keep the window above others at all. False under native Wayland, where no protocol lets an
   * app do it, so the chrome offers no pin it cannot honour. A shell from before this field always could.
   */
  pinnable: boolean;
}

/**
 * The desktop bridge, or nothing when this is a browser.
 *
 * `scope` is a parameter so a test can hand in a scope instead of a global, and so nothing here reads a global
 * at import time.
 */
export function desktopBridge(scope: unknown = globalThis): DesktopBridge | undefined {
  if (typeof scope !== "object" || scope === null) return undefined;
  const candidate = (scope as { clarkcant?: unknown }).clarkcant;
  if (typeof candidate !== "object" || candidate === null) return undefined;
  return candidate as DesktopBridge;
}

/**
 * Whether this window is a desktop one, judged by the one capability the chrome needs.
 *
 * The chrome also needs `getSession` to be useful, but resizing is what makes it a window's chrome at all, so
 * this asks for that and nothing else. A browser answers no.
 */
export function hasDesktopChrome(scope: unknown = globalThis): boolean {
  return desktopBridge(scope)?.setCompactMode !== undefined;
}

/**
 * The session the shell holds for this window, or nothing.
 *
 * Nothing covers every way this can fail - no bridge, a shell that refused because the node's identity file
 * was missing, a session with an empty token. All of them mean the same thing to the caller: there is no
 * session from here, so fall back to whatever the page was given. Nothing is ever invented, because a token
 * that was made up is a token that will fail later and look like a broken node.
 */
export async function sessionFromBridge(scope: unknown = globalThis): Promise<SessionHandover | undefined> {
  const bridge = desktopBridge(scope);
  if (bridge?.getSession === undefined) return undefined;

  let answer: unknown;
  try {
    answer = await bridge.getSession();
  } catch {
    return undefined;
  }

  const session = readSession(answer);
  return session;
}

/** Ask the window to change, and answer with the window's own state rather than with the request. */
export async function requestWindowMode(
  action: WindowModeAction,
  scope: unknown = globalThis,
): Promise<WindowModeAnswer> {
  const bridge = desktopBridge(scope);
  if (bridge?.setCompactMode === undefined) {
    return { ok: false, refused: "this window has no desktop shell to resize" };
  }

  let answer: unknown;
  try {
    if (action.type === "enter-orb") {
      if (bridge.setWindowMode === undefined) return { ok: false, refused: "this window cannot show the Orb" };
      answer = await bridge.setWindowMode("orb");
    } else {
      answer = await bridge.setCompactMode(action);
    }
  } catch {
    return { ok: false, refused: "the desktop shell did not answer" };
  }

  return readModeAnswer(answer);
}

/**
 * Whether this shell can minimize and go full screen.
 *
 * Asked separately from `hasDesktopChrome` because an older shell resizes but has neither verb, and a button
 * for a verb the shell does not have would look usable and do nothing.
 */
export function hasWindowControls(scope: unknown = globalThis): boolean {
  const bridge = desktopBridge(scope);
  return bridge?.minimizeWindow !== undefined && bridge.setFullScreen !== undefined;
}

/** Send the window to the dock or taskbar, and answer with what the window says it is afterwards. */
export async function requestMinimize(scope: unknown = globalThis): Promise<WindowStateAnswer> {
  const bridge = desktopBridge(scope);
  if (bridge?.minimizeWindow === undefined) {
    return { ok: false, refused: "this window has no desktop shell to minimize" };
  }
  try {
    return readWindowState(await bridge.minimizeWindow());
  } catch {
    return { ok: false, refused: "the desktop shell did not answer" };
  }
}

/** Take the whole screen or give it back, and answer with what the window says it is afterwards. */
export async function requestFullScreen(value: boolean, scope: unknown = globalThis): Promise<WindowStateAnswer> {
  const bridge = desktopBridge(scope);
  if (bridge?.setFullScreen === undefined) {
    return { ok: false, refused: "this window has no desktop shell to make full screen" };
  }
  try {
    return readWindowState(await bridge.setFullScreen(value));
  } catch {
    return { ok: false, refused: "the desktop shell did not answer" };
  }
}

/**
 * Hear about shell mode changes and full screen or minimize changes made by the OS.
 *
 * Answers with an unsubscribe function, which does nothing when the shell cannot push or did not hand one back.
 * A payload that does not describe a window is dropped rather than passed on as a refusal: nobody asked, so
 * there is nobody to refuse.
 */
export function subscribeWindowState(
  callback: (state: WindowState) => void,
  scope: unknown = globalThis,
): () => void {
  const bridge = desktopBridge(scope);
  if (bridge?.onWindowStateChanged === undefined) return () => {};
  let unsubscribe: unknown;
  try {
    unsubscribe = bridge.onWindowStateChanged((payload) => {
      const state = readWindowState(payload);
      if (state.ok) {
        const { fullScreen, minimized, mode } = state;
        callback({ fullScreen, minimized, ...(mode === undefined ? {} : { mode }) });
      }
    });
  } catch {
    return () => {};
  }
  return typeof unsubscribe === "function" ? () => void unsubscribe() : () => {};
}

/** The full screen and minimized flags out of an untrusted answer. Both must be real booleans. */
function readWindowState(answer: unknown): WindowStateAnswer {
  if (typeof answer !== "object" || answer === null) return { ok: false, refused: "the shell said nothing" };
  const envelope = answer as { ok?: unknown; refused?: unknown; fullScreen?: unknown; minimized?: unknown; mode?: unknown };
  if (envelope.ok !== true) {
    return {
      ok: false,
      refused: typeof envelope.refused === "string" ? envelope.refused : "the shell refused without saying why",
    };
  }
  if (typeof envelope.fullScreen !== "boolean" || typeof envelope.minimized !== "boolean") {
    return { ok: false, refused: "the shell's answer did not describe a window" };
  }
  return {
    ok: true, fullScreen: envelope.fullScreen, minimized: envelope.minimized,
    ...(isWindowMode(envelope.mode) ? { mode: envelope.mode } : {}),
  };
}

/**
 * The window's current state, or nothing when there is no shell to ask or it did not say.
 *
 * Asked once when the chrome mounts. Without it the chrome starts from "normal, not pinned", which is only true of
 * a window that was just created: after a reload the window keeps whatever it had, and a toggle computed from the
 * wrong starting point flips it the wrong way.
 */
export async function readShellWindow(scope: unknown = globalThis): Promise<ShellWindowState | undefined> {
  const bridge = desktopBridge(scope);
  if (bridge?.status === undefined) return undefined;
  let answer: unknown;
  try {
    answer = await bridge.status();
  } catch {
    return undefined;
  }
  if (typeof answer !== "object" || answer === null) return undefined;
  const window = (answer as { window?: unknown }).window;
  if (typeof window !== "object" || window === null) return undefined;
  const { mode, alwaysOnTop, fullScreen, pinnable } = window as {
    mode?: unknown;
    alwaysOnTop?: unknown;
    fullScreen?: unknown;
    pinnable?: unknown;
  };
  if (!isWindowMode(mode)) return undefined;
  return { mode, alwaysOnTop: alwaysOnTop === true, fullScreen: fullScreen === true, pinnable: pinnable !== false };
}

/** Whether this shell can close its window from the chrome. An older shell cannot, and gets no close button. */
export function hasCloseControl(scope: unknown = globalThis): boolean {
  return desktopBridge(scope)?.closeWindow !== undefined;
}

/** Close the window, as the title bar's close button would. Refused, with the reason, where there is no shell. */
export async function requestClose(scope: unknown = globalThis): Promise<{ ok: true } | { ok: false; refused: string }> {
  const bridge = desktopBridge(scope);
  if (bridge?.closeWindow === undefined) return { ok: false, refused: "this window has no desktop shell to close" };
  let answer: unknown;
  try {
    answer = await bridge.closeWindow();
  } catch {
    return { ok: false, refused: "the desktop shell did not answer" };
  }
  const envelope = (typeof answer === "object" && answer !== null ? answer : {}) as { ok?: unknown; refused?: unknown };
  if (envelope.ok === true) return { ok: true };
  return { ok: false, refused: typeof envelope.refused === "string" ? envelope.refused : "the shell refused without saying why" };
}

/** The session out of an untrusted answer, or nothing. */
function readSession(answer: unknown): SessionHandover | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const envelope = answer as { ok?: unknown; session?: unknown };
  if (envelope.ok !== true) return undefined;

  const session = envelope.session;
  if (typeof session !== "object" || session === null) return undefined;
  const { baseUrl, token, homeId } = session as { baseUrl?: unknown; token?: unknown; homeId?: unknown };
  if (typeof baseUrl !== "string" || baseUrl.length === 0) return undefined;
  if (typeof token !== "string" || token.length === 0) return undefined;
  return { baseUrl, token, ...(typeof homeId === "string" && homeId !== "" ? { homeId } : {}) };
}

/**
 * The window's state out of an untrusted answer.
 *
 * A mode this build does not know is refused rather than passed on: a client that rendered an unknown mode
 * would be guessing at what the window looks like, and the whole point of the answer is that it is not a guess.
 */
function readModeAnswer(answer: unknown): WindowModeAnswer {
  if (typeof answer !== "object" || answer === null) return { ok: false, refused: "the shell said nothing" };
  const envelope = answer as { ok?: unknown; refused?: unknown; mode?: unknown; bounds?: unknown; alwaysOnTop?: unknown };
  if (envelope.ok !== true) {
    return {
      ok: false,
      refused: typeof envelope.refused === "string" ? envelope.refused : "the shell refused without saying why",
    };
  }

  const mode = envelope.mode;
  const bounds = readBounds(envelope.bounds);
  if (!isWindowMode(mode) || bounds === undefined) {
    return { ok: false, refused: "the shell's answer did not describe a window" };
  }
  return { ok: true, mode, bounds, alwaysOnTop: envelope.alwaysOnTop === true };
}

/** Four finite numbers, or nothing. */
function readBounds(value: unknown): WindowBounds | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Record<string, unknown>;
  const numbers = [candidate.x, candidate.y, candidate.width, candidate.height];
  if (!numbers.every((entry) => typeof entry === "number" && Number.isFinite(entry))) return undefined;
  return {
    x: candidate.x as number,
    y: candidate.y as number,
    width: candidate.width as number,
    height: candidate.height as number,
  };
}
