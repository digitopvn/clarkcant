/**
 * The desktop context, wired to Electron: its dialogs, keys, windows and pictures.
 *
 * Only plumbing. What is allowed and refused is decided in `desktop-context.mjs`, and what a rectangle is in
 * `desktop-geometry.mjs`; both are tested without a window.
 */

import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, powerMonitor, screen, systemPreferences } from "electron";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import { createDesktopContext } from "./desktop-context.mjs";
import { captureQuestion, desktopText, languageOf, uncoverQuestion } from "./desktop-context-messages.mjs";
import { withPixelOrigins } from "./desktop-geometry.mjs";
import { createDesktopSystem } from "./desktop-system.mjs";
import { extensionsForType, writeFileWhole } from "./file-bridge.mjs";
import { pickRegion } from "./region-picker.mjs";
import { withX11 } from "./x11-client.mjs";

const isMac = process.platform === "darwin";

/** The system's own id of a window: the number its window list uses. */
const nativeId = (window) => window.getMediaSourceId().split(":")[1];

/** Settings beside Electron's own per-user state, readable by this person only. Replaced whole, so never half written. */
export function settingsFile(path) {
  return {
    load: () => JSON.parse(readFileSync(path, "utf8")),
    save(settings) {
      const next = `${path}.new`;
      writeFileSync(next, JSON.stringify(settings), { mode: 0o600 });
      renameSync(next, path);
    },
  };
}

/** One display's whole picture at its exact size, held in memory only until the rectangle is cut out. */
export async function pictureOf(display) {
  const { width, height } = display.pixelBounds;
  // Electron pictures every display to answer this; the person is told how many before it is asked.
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width, height } });
  // Without Screen Recording, macOS answers with the wallpaper and leaves every window out.
  if (isMac && systemPreferences.getMediaAccessStatus("screen") !== "granted") return undefined;
  const source = sources.find((entry) => entry.display_id === display.id) ?? (sources.length === 1 && screen.getAllDisplays().length === 1 ? sources[0] : undefined);
  return source === undefined || source.thumbnail.isEmpty() ? undefined : asPicture(source.thumbnail);
}

function asPicture(image) {
  const { width, height } = image.getSize();
  return { width, height, crop: (rect) => asPicture(image.crop(rect)), png: () => image.toPNG() };
}

/** Take Clark's windows off the screen, and answer with what brings them back as they were. */
function conceal(windowIds) {
  const focused = BrowserWindow.getFocusedWindow();
  const hidden = BrowserWindow.getAllWindows().filter((window) => window.isVisible() && windowIds.includes(nativeId(window)));
  const places = hidden.map((window) => window.getBounds());
  hidden.forEach((window) => window.hide());
  return () => {
    hidden.forEach((window, index) => {
      if (window.isDestroyed()) return;
      if (window === focused) window.show();
      else window.showInactive();
      // A window manager may place a window anew when it comes back.
      if (!window.isMaximized() && !window.isFullScreen()) window.setBounds(places[index]);
    });
  };
}

/**
 * @param {{
 *   handle: (channel: string, handler: (...args: any[]) => unknown) => void,
 *   getWindow: () => BrowserWindow | undefined,
 *   session: { kind: string },
 *   summonShell: () => Promise<unknown> | unknown,
 *   settings: { load: () => unknown, save: (settings: unknown) => void },
 *   overrides?: { askGrant?: (grant: string) => Promise<boolean>, screen?: Record<string, unknown> },
 * }} input `overrides` lets the self-check answer the dialogs, which nobody is there to click
 */
export function startDesktopContext({ handle, getWindow, session, summonShell, settings, overrides = {} }) {
  let language = languageOf(app.getLocale());
  const say = (key, values) => desktopText(language, key, values);
  /** A dialog belongs to the conversation window while that can be seen, and stands alone otherwise. */
  const ask = (show, options) => {
    const window = getWindow();
    return window !== undefined && window.isVisible() && !window.isMinimized() ? show(window, options) : show(options);
  };
  const onLinux = session.kind === "x11";

  const context = createDesktopContext({
    clientId: `desktop-${randomUUID()}`,
    kind: session.kind,
    settings,
    createSystem: (rules) =>
      createDesktopSystem({
        session,
        ownPid: process.pid,
        ownWindowIds: () => BrowserWindow.getAllWindows().map(nativeId),
        // The selected text of X11, not the clipboard: `clipboard.readText` ignores an argument and answers with that.
        readPrimaryText: () => clipboard.selection.readText(),
        accessibilityTrusted: () => isMac && systemPreferences.isTrustedAccessibilityClient(false),
        ...rules,
      }),
    permissions: () =>
      isMac
        ? { screen: systemPreferences.getMediaAccessStatus("screen"), accessibility: systemPreferences.isTrustedAccessibilityClient(false) }
        : {},
    screen: {
      displays: () =>
        process.platform === "win32" ? withPixelOrigins(screen.getAllDisplays(), (point) => screen.dipToScreenPoint(point)) : screen.getAllDisplays(),
      picture: pictureOf,
      conceal,
      async confirm(details, signal) {
        const { buttons, ...question } = captureQuestion(language, details);
        // Cancel is the default: a key pressed for another app must not agree to a picture.
        const answer = await ask(dialog.showMessageBox, { type: "question", ...question, buttons, defaultId: 0, cancelId: 0, noLink: true, signal });
        return answer.response === 1;
      },
      async pick(signal) {
        // See-through windows need something to blend them. Without it the overlay would be a black screen.
        if (onLinux && !(await withX11(process.env, async (x) => (await x.selectionOwner("_NET_WM_CM_S0")) !== 0).catch(() => false))) {
          return { refused: "OVERLAY_UNAVAILABLE" };
        }
        const count = screen.getAllDisplays().length;
        return pickRegion({
          signal,
          words: {
            language,
            title: say("picker.title"), help: say("picker.help"), area: say("picker.area"), next: say("picker.next"),
            stop: say("picker.stop"), confirm: say("capture.confirm"),
            disclosure: count > 1 ? say("capture.read.many", { count }) : say("capture.read.one"),
          },
        });
      },
      ...overrides.screen,
    },
    async askGrant(grant) {
      const answer = await ask(dialog.showMessageBox, {
        type: "question",
        title: say("grant.title"),
        message: say(`grant.${grant}`),
        detail: say(`grant.${grant}.detail`, { shortcut: isMac ? "⌘⇧Space" : "Ctrl+Shift+Space" }),
        buttons: [say("cancel"), say("allow")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      const allowed = answer.response === 1;
      // macOS lists an app under Screen Recording, and asks about it, only once the app has tried. Until then it answers
      // "denied", and a picture is refused before anything is tried, so this is the one place that can ask.
      if (allowed && grant === "capture" && isMac && systemPreferences.getMediaAccessStatus("screen") !== "granted") {
        void desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => undefined);
      }
      return allowed;
    },
    async askUncover(apps) {
      const { buttons, ...question } = uncoverQuestion(language, apps);
      const answer = await ask(dialog.showMessageBox, { type: "question", ...question, buttons, defaultId: 0, cancelId: 0, noLink: true });
      return answer.response === 1;
    },
    async openFiles() {
      const answer = await ask(dialog.showOpenDialog, { title: say("files.title"), properties: ["openFile", "multiSelections"] });
      return answer.canceled ? [] : answer.filePaths;
    },
    async openFolder() {
      const answer = await ask(dialog.showOpenDialog, { title: say("folder.title"), properties: ["openDirectory"] });
      return answer.canceled ? undefined : answer.filePaths[0];
    },
    async saveAs(name, mimeType) {
      const extensions = extensionsForType(mimeType);
      const answer = await ask(dialog.showSaveDialog, {
        title: say("save.title"),
        defaultPath: name,
        ...(extensions === undefined ? {} : { filters: [{ name: extensions[0].toUpperCase(), extensions }] }),
      });
      return answer.canceled || !answer.filePath ? undefined : answer.filePath;
    },
    writeFile: (path, bytes) => writeFileWhole(path, bytes),
    shortcut: {
      register: (accelerator, pressed) => globalShortcut.register(accelerator, pressed),
      unregister: (accelerator) => globalShortcut.unregister(accelerator),
    },
    summonShell,
    publish(channel, payload) {
      if (channel === "desktop:contextChanged") holdEscape(payload.capturing);
      const contents = getWindow()?.webContents;
      if (contents !== undefined && !contents.isDestroyed()) contents.send(channel, payload);
    },
    ...(overrides.askGrant === undefined ? {} : { askGrant: overrides.askGrant }),
  });

  /** While a capture is under way Escape ends it from any app, because Clark's own window may be out of the way. */
  let escapeHeld = false;
  function holdEscape(capturing) {
    if (capturing === escapeHeld) return;
    if (capturing) escapeHeld = globalShortcut.register("Escape", () => context.stop());
    else {
      globalShortcut.unregister("Escape");
      escapeHeld = false;
    }
  }

  const displaysChanged = () => context.stop("GEOMETRY_CHANGED");
  // The work area also changes when a panel hides, which moves nothing in a picture.
  const metricsChanged = (_event, _display, changed) => {
    if (changed.some((metric) => metric !== "workArea")) displaysChanged();
  };
  screen.on("display-added", displaysChanged);
  screen.on("display-removed", displaysChanged);
  screen.on("display-metrics-changed", metricsChanged);
  const locked = () => context.forgetAll();
  powerMonitor.on("lock-screen", locked);

  handle("desktop:contextStatus", (input) => {
    if (typeof input?.locale === "string") language = languageOf(input.locale);
    return context.status();
  });
  handle("desktop:contextSetGrant", (input) => context.setGrant(input));
  handle("desktop:contextSetShortcut", (on) => context.setShortcut(on));
  handle("desktop:contextSetExcludedApps", (names) => context.setExcludedApps(names));
  handle("desktop:contextChooseScreenshotFolder", () => context.chooseScreenshotFolder());
  handle("desktop:contextForgetScreenshotFolder", () => context.forgetScreenshotFolder());
  handle("desktop:contextItems", () => context.items());
  handle("desktop:contextCollectSelection", () => context.collectSelection());
  handle("desktop:contextPickFiles", () => context.pickFiles());
  handle("desktop:contextRecentScreenshots", (count) => context.recentScreenshots(count));
  handle("desktop:contextAdoptFiles", (paths) => context.adoptFiles(paths));
  handle("desktop:contextPreview", (ref) => context.preview(ref));
  handle("desktop:contextAttach", (ref) => context.attach(ref));
  handle("desktop:contextSave", (ref) => context.save(ref));
  handle("desktop:contextRelease", (ref) => context.release(ref));
  handle("desktop:contextTargets", () => context.targets());
  handle("desktop:contextCaptureRegion", (request) => context.captureRegion(request));
  handle("desktop:contextPickRegion", (shotId) => context.pickRegion(shotId));
  handle("desktop:contextStop", () => context.stop());

  return {
    context,
    dispose() {
      screen.off("display-added", displaysChanged);
      screen.off("display-removed", displaysChanged);
      screen.off("display-metrics-changed", metricsChanged);
      powerMonitor.off("lock-screen", locked);
      context.dispose();
      holdEscape(false);
    },
  };
}
