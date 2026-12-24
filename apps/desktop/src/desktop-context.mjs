/**
 * What Clark may take from the rest of the desktop, and what is done with it.
 *
 * Every way in is something the person does: the summon key, a button, a file dialog, a drop, a rectangle they drew.
 * Nothing here runs on a timer. What comes in is kept behind short-lived handles (`desktop-handles.mjs`) and described to
 * the page without its path, its text or its pixels.
 *
 * Five grants are kept apart. `read` covers selections and files, `capture` a rectangle of the screen, `storage` keeping
 * a copy, `export` putting it in a message, `input` sending keys and clicks. Each is asked for in an operating system
 * dialog this process words itself, so a page script, a widget or a model can ask but cannot answer. Turning one off
 * takes effect at once: what it covered is forgotten, including what is still on its way.
 *
 * No Electron in this file: dialogs, keys, windows and pictures are ports, so each rule is a test.
 */

import { basename } from "node:path";

import { createRegionCapture } from "./desktop-capture.mjs";
import { createFileWait } from "./desktop-file-wait.mjs";
import { displayOfWindow, placementRevision } from "./desktop-geometry.mjs";
import { MAX_HANDLES, createDesktopHandles } from "./desktop-handles.mjs";
import { MAX_RECENT, MAX_RECENT_AGE_MS, approvedFolder, latestPictures } from "./desktop-screenshots.mjs";
import { describeCapabilities, isSensitiveApp } from "./desktop-system.mjs";
import { mimeForFileName, saveNameForType } from "./file-bridge.mjs";

export const DESKTOP_GRANTS = Object.freeze(["read", "capture", "input", "storage", "export"]);

/** Brings Clark forward with what is selected. Registered only while `read` is granted. */
export const SUMMON_ACCELERATOR = "CommandOrControl+Shift+Space";

/** How long the summon key waits for the selection before Clark comes forward without it. The answer still arrives. */
const SUMMON_WAIT_MS = 1_500;

const MAX_EXCLUDED_APPS = 64;
/** The largest picture shown before it is attached. Larger ones are attached or saved unseen, and say their size. */
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;

const refuse = (refused, grant) => ({ ok: false, refused, ...(grant === undefined ? {} : { grant }) });
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** A waiting shot's name, as the node gives it. */
const SHOT_ID = /^shot_[a-f0-9]{32}$/;

const baseGrant = (kind) => (kind === "region" ? "capture" : "read");

/** Settings as they are kept between runs. Anything unreadable is the first-run state, in which everything is off. */
export function readDesktopContextSettings(raw) {
  const saved = isObject(raw) && raw.version === 1 ? raw : {};
  const granted = isObject(saved.grants) ? saved.grants : {};
  return {
    grants: Object.fromEntries(DESKTOP_GRANTS.map((grant) => [grant, grant !== "input" && granted[grant] === true])),
    shortcut: saved.shortcut !== false,
    screenshotFolder: typeof saved.screenshotFolder === "string" && saved.screenshotFolder !== "" ? saved.screenshotFolder : undefined,
    excludedApps: reviewExcludedApps(saved.excludedApps) ?? [],
  };
}

/** App names the person never wants read or captured, or nothing when the list is not one. */
function reviewExcludedApps(value) {
  if (!Array.isArray(value) || value.length > MAX_EXCLUDED_APPS) return undefined;
  const names = value.map((name) => (typeof name === "string" ? name.trim() : ""));
  // A name of only punctuation would match nothing and look as if it did.
  if (names.some((name) => name.length > 100 || !/[\p{L}\p{N}]/u.test(name))) return undefined;
  return [...new Set(names)];
}

const SURFACE_ID = /^[A-Za-z0-9:_-]{1,64}$/;
const between = (value, low, high) => typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;
const onlyKeys = (value, keys) => isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => key in value);
const isRect = (rect) =>
  onlyKeys(rect, ["x", "y", "width", "height"]) &&
  between(rect.x, -1_000_000, 1_000_000) && between(rect.y, -1_000_000, 1_000_000) &&
  between(rect.width, Number.MIN_VALUE, 1_000_000) && between(rect.height, Number.MIN_VALUE, 1_000_000);

function isSpace(space) {
  switch (space?.kind) {
    case "display":
      return onlyKeys(space, ["kind", "displayId"]) && SURFACE_ID.test(space.displayId);
    case "window":
      return onlyKeys(space, ["kind", "windowId"]) && SURFACE_ID.test(space.windowId);
    case "css":
      return (
        onlyKeys(space, ["kind", "windowId", "viewport", "zoom", "basis", "scroll"]) && SURFACE_ID.test(space.windowId) &&
        isRect(space.viewport) && between(space.zoom, 0.1, 10) && ["viewport", "document"].includes(space.basis) &&
        onlyKeys(space.scroll, ["x", "y"]) && between(space.scroll.x, 0, 10_000_000) && between(space.scroll.y, 0, 10_000_000)
      );
    default:
      return false;
  }
}

/** Whether this is a rectangle in a named space. The same rules as `regionCaptureRequestSchema`, which a test compares. */
export function isCaptureRequest(request) {
  return (
    onlyKeys(request, ["space", "unit", "origin", "scale", "rect", "geometryRevision"]) &&
    isSpace(request.space) && ["dip", "px", "css-px"].includes(request.unit) &&
    (request.space.kind === "css") === (request.unit === "css-px") && request.origin === "top-left" &&
    between(request.scale, 0.05, 40) && isRect(request.rect) &&
    typeof request.geometryRevision === "string" && request.geometryRevision.length >= 1 && request.geometryRevision.length <= 400
  );
}

/**
 * @param {{
 *   clientId: string,
 *   kind: string,
 *   accelerator?: string,
 *   settings: { load: () => unknown, save: (settings: unknown) => void },
 *   createSystem: (rules: { excludedApps: () => readonly string[] }) => ReturnType<typeof import("./desktop-system.mjs").createDesktopSystem>,
 *   permissions: () => { screen?: string, accessibility?: boolean },
 *   screen: Pick<Parameters<typeof createRegionCapture>[0], "displays" | "picture" | "conceal" | "confirm" | "pick" | "settleMs">,
 *   askGrant: (grant: string) => Promise<boolean>,
 *   askUncover: (apps: readonly string[]) => Promise<boolean>,
 *   openFiles: () => Promise<string[]>,
 *   openFolder: () => Promise<string | undefined>,
 *   saveAs: (name: string, mimeType: string) => Promise<string | undefined>,
 *   writeFile: (path: string, bytes: Buffer) => Promise<unknown>,
 *   shortcut: { register: (accelerator: string, pressed: () => void) => boolean, unregister: (accelerator: string) => void },
 *   summonShell: () => Promise<unknown> | unknown,
 *   publish: (channel: "desktop:contextChanged" | "desktop:contextCollected", payload: unknown) => void,
 *   now?: () => number,
 *   ttlMs?: number,
 *   summonWaitMs?: number,
 *   files?: Record<string, any>,
 *   wait?: ReturnType<typeof createFileWait>,
 * }} ports
 */
export function createDesktopContext(ports) {
  const { clientId, kind } = ports;
  const accelerator = ports.accelerator ?? SUMMON_ACCELERATOR;
  const settings = readDesktopContextSettings(safely(ports.settings.load));
  const { grants } = settings;
  // One wait for everything read here: a drive that does not answer holds up no more than a few questions in all.
  const reading = { files: ports.files, wait: ports.wait ?? createFileWait() };
  const handles = createDesktopHandles({ now: ports.now, ttlMs: ports.ttlMs, ...reading });
  const system = ports.createSystem({ excludedApps: () => settings.excludedApps });
  let registered = false;
  /** The look at the selection that is under way, so a second press waits for it instead of starting another. */
  let looking;

  /** The refusal for a capability that cannot work here, before anything is asked of the person. */
  const supported = (capability) => {
    const report = capabilities().find((entry) => entry.capability === capability);
    if (report?.state !== "unsupported" || report.reason === "helper-failed") return undefined;
    // Whether macOS allows the question to Finder is only known by asking it, so a no from last time is not one for now.
    if (capability === "selection" && report.reason === "os-permission") return undefined;
    return refuse(report.reason === "os-permission" ? "OS_PERMISSION" : "UNSUPPORTED");
  };
  const missing = (...wanted) => {
    const grant = wanted.find((name) => !grants[name]);
    return grant === undefined ? undefined : refuse("GRANT_MISSING", grant);
  };

  const capture = createRegionCapture({
    ...ports.screen,
    look: (signal) => system.inventory(signal),
    allowed: () => (grants.capture ? supported("display-capture")?.refused : "GRANT_MISSING"),
    onChange: () => void changed(),
  });

  const capabilities = () => describeCapabilities({ kind, known: system.known(), permissions: ports.permissions() });

  const status = () => ({
    version: 1,
    capabilities: capabilities(),
    grants: { ...grants },
    shortcut: { accelerator, enabled: settings.shortcut, registered },
    ...(settings.screenshotFolder === undefined ? {} : { screenshotFolder: bareName(settings.screenshotFolder) }),
    excludedApps: [...settings.excludedApps],
    capturing: capture.active(),
  });
  const changed = () => ports.publish("desktop:contextChanged", status());

  /** Apply first, then keep: a grant taken away is gone even when the disk is full. */
  const settle = () => {
    syncShortcut();
    let saved = true;
    try {
      ports.settings.save({ version: 1, ...settings, grants: { ...grants } });
    } catch {
      saved = false;
    }
    changed();
    return saved ? { ok: true, status: status() } : refuse("WRITE_FAILED");
  };

  function syncShortcut() {
    const wanted = grants.read && settings.shortcut && supported("selection") === undefined;
    if (wanted === registered) return;
    if (wanted) registered = ports.shortcut.register(accelerator, () => void summon()) === true;
    else {
      ports.shortcut.unregister(accelerator);
      registered = false;
    }
  }

  const operationsFor = (ref) => {
    if (!grants[baseGrant(ref.kind)]) return [];
    const operations = [];
    if (previewable(ref)) operations.push("preview");
    if (grants.storage && grants.export) operations.push("attach");
    if (grants.storage) operations.push("save");
    return operations;
  };

  /** A reference as the page gets it. */
  const present = (handle) => {
    const found = handles.describe(handle);
    if (!found.ok) return undefined;
    const { ref } = found;
    const { app, windowId, windowTitle, displayId } = ref.source;
    const type = ref.mimeType ?? (mimeForFileName(ref.label) || undefined);
    return {
      version: 1,
      clientId,
      handle,
      kind: ref.kind,
      label: bareName(ref.label),
      source: {
        via: ref.source.via,
        ...(app ? { app } : {}),
        ...(windowId === undefined ? {} : { windowId }),
        ...(windowTitle ? { windowTitle } : {}),
        ...(displayId === undefined ? {} : { displayId }),
      },
      ...(type === undefined ? {} : { mimeType: type }),
      sizeBytes: ref.sizeBytes,
      revision: ref.revision,
      observedAt: new Date(ref.observedAt).toISOString(),
      ttlMs: handles.ttlMs,
      // Taken from the person's own screen and files, which nobody has classified.
      sensitivity: "confidential",
      allowedOperations: operationsFor(ref),
      ...(ref.region === undefined ? {} : { region: ref.region }),
      ...(ref.shotId === undefined ? {} : { shotId: ref.shotId }),
    };
  };

  /** Remember files the person pointed out and say what was left out. */
  const collectFiles = async (paths, source, { skipped = {}, incomplete = false } = {}) => {
    const counts = { ...skipped };
    const count = (reason, by = 1) => {
      if (by > 0) counts[reason] = (counts[reason] ?? 0) + by;
    };
    const taken = paths.slice(0, MAX_HANDLES);
    count("too-many", paths.length - taken.length);
    const kept = [];
    for (const [index, path] of taken.entries()) {
      const answer = await handles.rememberFile(path, source);
      if (answer.ok) kept.push(answer.handle);
      else count(answer.skipped);
      if (answer.ok || answer.skipped !== "no-answer") continue;
      // What was pointed out together is mostly in one place, and the person would wait as long again for each.
      count("no-answer", taken.length - index - 1);
      break;
    }
    // Taken back while the files were being looked at.
    if (!grants.read) {
      kept.forEach(handles.discard);
      return refuse("GRANT_MISSING", "read");
    }
    return collection(kept, counts, incomplete);
  };

  const collection = (kept, counts = {}, incomplete = false) => ({
    ok: true,
    collection: {
      items: kept.flatMap((handle) => present(handle) ?? []),
      skipped: Object.entries(counts).filter(([, count]) => count > 0).map(([reason, count]) => ({ reason, count })),
      incomplete,
    },
  });

  async function readSelection() {
    const found = await system.selection();
    if (!grants.read) return refuse("GRANT_MISSING", "read");
    if (!found.ok) return refuse(found.refused);
    const source = { via: "selection", ...found.source };
    if (found.text.trim() !== "") {
      const answer = handles.rememberText(found.text, source);
      return answer.ok ? collection([answer.handle]) : collection([], { [answer.skipped]: 1 });
    }
    return collectFiles(found.files, source, { skipped: { folder: found.folders, "not-a-file": found.virtual } });
  }

  /** Look at the selection once, because the person asked. */
  function collectSelection() {
    const refused = missing("read") ?? supported("selection");
    if (refused !== undefined) return Promise.resolve(refused);
    looking ??= readSelection()
      .catch(() => refuse("HELPER_FAILED"))
      .finally(() => {
        looking = undefined;
        // The first look is what tells whether this system answers at all.
        changed();
      });
    return looking;
  }

  /**
   * The summon key. The selection is read while the other app still has the focus, and Clark comes forward after. A system
   * that takes too long does not hold Clark back; its answer is handed over when it arrives.
   */
  async function summon() {
    const collected = collectSelection();
    let timer;
    await Promise.race([
      collected,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ports.summonWaitMs ?? SUMMON_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    await ports.summonShell();
    ports.publish("desktop:contextCollected", await collected);
  }

  /** What a use of a handle needs, checked again now: the grant that covers it, and the ones the use itself needs. */
  const readFor = async (handle, ...wanted) => {
    const found = handles.describe(handle);
    if (!found.ok) return found;
    const needed = [baseGrant(found.ref.kind), ...wanted];
    const refused = missing(...needed);
    if (refused !== undefined) return refused;
    const answer = await handles.read(handle);
    if (!answer.ok) return refuse(answer.refused);
    const type = answer.mimeType ?? mimeForFileName(answer.label);
    return missing(...needed) ?? { ...answer, ref: found.ref, type };
  };

  const captured = (answer, shotId) => {
    if (!answer.ok) return refuse(answer.refused, answer.refused === "GRANT_MISSING" ? "capture" : undefined);
    const { display, window } = answer.region;
    return collection([
      handles.rememberRegion(answer.png, answer.region, {
        via: "region-capture",
        displayId: display.displayId,
        ...(window === undefined ? {} : { app: window.app, windowId: window.windowId, windowTitle: window.title }),
      }, shotId),
    ]);
  };

  syncShortcut();

  return {
    /** What this computer can do and what the person allows. */
    async status() {
      await system.probe();
      syncShortcut();
      return { ok: true, status: status() };
    },

    /** Turn one grant on, after the person agreed in a dialog of this process, or off at once. */
    async setGrant(input) {
      if (!isObject(input) || !DESKTOP_GRANTS.includes(input.grant) || typeof input.on !== "boolean") return refuse("INVALID_REQUEST");
      const { grant, on } = input;
      // No driver ships, so there is nothing this could allow.
      if (grant === "input" && on) return refuse("UNSUPPORTED");
      if (grants[grant] === on) return { ok: true, status: status() };
      if (on && !(await ports.askGrant(grant))) return refuse("DECLINED");
      grants[grant] = on;
      if (!on && grant === "read") handles.discardWhere((entry) => entry !== "region");
      if (!on && grant === "capture") {
        capture.stop("GRANT_MISSING");
        handles.discardWhere((entry) => entry === "region");
      }
      return settle();
    },

    async setShortcut(on) {
      if (typeof on !== "boolean") return refuse("INVALID_REQUEST");
      settings.shortcut = on;
      return settle();
    },

    async setExcludedApps(names) {
      const reviewed = reviewExcludedApps(names);
      if (reviewed === undefined) return refuse("INVALID_REQUEST");
      // Whatever this would let Clark look at again is the person's to say, in a dialog of this process. Asked again when
      // the list changed while the dialog was open: they agreed to what it held then.
      for (let asked; ; ) {
        const now = settings.excludedApps;
        const uncovered = now.filter((name) => !isSensitiveApp(name, reviewed));
        if (uncovered.length === 0 || asked === now) break;
        if (!(await ports.askUncover(uncovered))) return refuse("DECLINED");
        asked = now;
      }
      settings.excludedApps = reviewed;
      return settle();
    },

    /** The folder "the latest screenshots" looks in. Choosing it in the system's dialog is what approves it. */
    async chooseScreenshotFolder() {
      const refused = missing("read");
      if (refused !== undefined) return refused;
      const chosen = await ports.openFolder();
      if (chosen === undefined) return refuse("DECLINED");
      const answer = await approvedFolder(chosen, reading);
      if (!answer.ok) return refuse(answer.refused);
      settings.screenshotFolder = answer.folder;
      return settle();
    },

    async forgetScreenshotFolder() {
      settings.screenshotFolder = undefined;
      return settle();
    },

    /** What was brought in and is still good, so a page that was reloaded or opened by the summon key finds it. */
    items: () => collection(handles.live()),

    collectSelection,
    summon,

    /** Files chosen in the system's own dialog: the way that works on every desktop, Wayland included. */
    async pickFiles() {
      const refused = missing("read");
      if (refused !== undefined) return refused;
      const paths = await ports.openFiles();
      return paths.length === 0 ? refuse("DECLINED") : collectFiles(paths, { via: "picker" });
    },

    /**
     * The newest pictures of the approved folder: so many of them, or `{ count, withinMs }` for no more than that many
     * and none older than that.
     */
    async recentScreenshots(asked) {
      const refused = missing("read");
      if (refused !== undefined) return refused;
      const { count, withinMs } = typeof asked === "object" && asked !== null ? asked : { count: asked };
      if (withinMs !== undefined && !(Number.isInteger(withinMs) && withinMs > 0 && withinMs <= MAX_RECENT_AGE_MS)) return refuse("INVALID_REQUEST");
      if (!Number.isInteger(count) || count < 1 || count > MAX_RECENT) return refuse("INVALID_REQUEST");
      if (settings.screenshotFolder === undefined) return refuse("NO_FOLDER");
      const found = await latestPictures(settings.screenshotFolder, count, withinMs === undefined ? reading : { ...reading, withinMs });
      if (!found.ok) return refuse(found.refused);
      if (found.paths.length === 0) return refuse("NOTHING_SELECTED");
      return collectFiles(found.paths, { via: "screenshot-folder" }, { incomplete: found.incomplete });
    },

    /** Files dropped or pasted into the page. The preload names their paths; the page never sees one. */
    async adoptFiles(paths) {
      const refused = missing("read");
      if (refused !== undefined) return refused;
      if (!Array.isArray(paths) || paths.length === 0 || paths.length > 1_000) return refuse("INVALID_REQUEST");
      // A picture copied from a page or a screenshot tool: it is in the clipboard only, with no file to point at.
      if (paths.every((path) => path === "")) return refuse("NO_FILE_BEHIND");
      return collectFiles(paths, { via: "drop-or-paste" });
    },

    /** Show the person what a handle holds, before anything is done with it. */
    async preview(handle) {
      const found = handles.describe(handle);
      if (!found.ok) return refuse(found.refused);
      if (!previewable(found.ref)) return refuse("UNSUPPORTED");
      const answer = await readFor(handle);
      if (!answer.ok) return answer;
      return answer.kind === "text"
        ? { ok: true, preview: { kind: "text", text: answer.bytes.toString("utf8") } }
        : { ok: true, preview: { kind: "image", mimeType: answer.type, contentBase64: answer.bytes.toString("base64") } };
    },

    /** Hand the bytes to the page so it can attach them to the message being written. */
    async attach(handle) {
      const answer = await readFor(handle, "storage", "export");
      if (!answer.ok) return answer;
      return {
        ok: true,
        file: { name: fileNameFor(answer), mimeType: answer.type, contentBase64: answer.bytes.toString("base64") },
      };
    },

    /** Keep a copy where the person says. */
    async save(handle) {
      const answer = await readFor(handle, "storage");
      if (!answer.ok) return answer;
      const target = await ports.saveAs(fileNameFor(answer), answer.type);
      if (target === undefined) return refuse("DECLINED");
      // The dialog can stay open for long, and what was allowed when it opened may have been taken back since.
      const taken = missing(baseGrant(answer.kind), "storage");
      if (taken !== undefined) return taken;
      const still = handles.describe(handle);
      if (!still.ok) return refuse(still.refused);
      try {
        await ports.writeFile(target, answer.bytes);
      } catch {
        return refuse("WRITE_FAILED");
      }
      return { ok: true, name: bareName(basename(target)) };
    },

    /** Forget a handle. */
    release(handle) {
      return { ok: true, released: handles.discard(handle) };
    },

    /** The displays and windows a rectangle can be measured in. Clark's own windows and sensitive apps are left out. */
    async targets() {
      const refused = missing("capture") ?? supported("window-capture");
      if (refused !== undefined) return refused;
      const seen = await capture.inventory();
      changed();
      if (!grants.capture) return refuse("GRANT_MISSING", "capture");
      if (!seen.ok) return refuse(seen.refused);
      return {
        ok: true,
        displays: seen.displays.map((display) => ({
          displayId: display.id, bounds: display.bounds, scaleFactor: display.scaleFactor, rotation: display.rotation,
          geometryRevision: placementRevision(display),
        })),
        windows: seen.windows.flatMap((window) => {
          const display = displayOfWindow(window, seen);
          if (window.own || window.sensitive || window.minimized || display === undefined) return [];
          // A menu, a tooltip or a panel has no title, and nobody would recognize it in a list.
          if (window.title.trim() === "" && window.app.trim() === "") return [];
          const perDip = seen.plane === "px" ? display.scaleFactor : 1;
          return [{
            windowId: window.id, app: window.app, title: window.title, displayId: display.id,
            size: { width: window.bounds.width / perDip, height: window.bounds.height / perDip },
            scaleFactor: display.scaleFactor, geometryRevision: placementRevision(display, window),
          }];
        }),
      };
    },

    /** Capture a rectangle somebody named, after the person agreed to exactly that one. */
    async captureRegion(request) {
      const refused = missing("capture") ?? supported("display-capture");
      if (refused !== undefined) return refused;
      return isCaptureRequest(request) ? captured(await capture.capture(request)) : refuse("INVALID_REQUEST");
    },

    /**
     * Let the person draw the rectangle on the screen.
     *
     * @param {unknown} [shotId] the waiting shot it is for. It is kept with the picture from here on, so a picture
     *   taken for one shot, or for none, is never offered as another.
     */
    async pickRegion(shotId) {
      if (shotId !== undefined && (typeof shotId !== "string" || !SHOT_ID.test(shotId))) return refuse("INVALID_REQUEST");
      return missing("capture") ?? supported("display-capture") ?? captured(await capture.pick(), shotId);
    },

    /** End the capture under way. @param {string} [reason] */
    stop(reason) {
      return { ok: true, stopped: capture.stop(reason) };
    },

    /** Forget everything, as when the screen is locked. */
    forgetAll() {
      capture.stop();
      handles.discardWhere(() => true);
      changed();
    },

    dispose() {
      capture.stop();
      handles.discardWhere(() => true);
      if (registered) ports.shortcut.unregister(accelerator);
      registered = false;
    },
  };
}

function safely(load) {
  try {
    return load();
  } catch {
    return undefined;
  }
}

/** A name with nothing in it that reads as a path or moves the text around it. A file on Linux may be called `a\b`. */
function bareName(value) {
  return basename(value).replace(/[/\\\p{Cc}\p{Cf}]/gu, "_").slice(0, 300) || "_";
}

function previewable(ref) {
  if (ref.kind === "text") return true;
  return ref.sizeBytes <= MAX_PREVIEW_BYTES && (ref.mimeType ?? mimeForFileName(ref.label)).startsWith("image/");
}

function fileNameFor({ kind, label, type }) {
  if (kind === "file") return bareName(label);
  return saveNameForType(kind === "text" ? "selection" : "screen-region", type);
}
