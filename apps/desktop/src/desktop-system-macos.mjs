/**
 * What macOS says about its windows and about Finder's selection, asked through `osascript`.
 *
 * The window list comes from Core Graphics and needs no permission for places and app names; titles stay empty until
 * Screen Recording is granted. Finder's selection is an Apple event, which macOS asks the person to allow once per app
 * (Privacy & Security → Automation). Selected text goes through accessibility and is only asked for when the person has
 * already granted it, so summoning Clark never raises that prompt.
 *
 * Tested against stand-ins for the system's objects. Not yet run on a Mac.
 */

export const OSASCRIPT = "/usr/bin/osascript";

export const osascriptArgs = (script, ...args) => ["-l", "JavaScript", "-e", script, ...args.map(String)];

/** On-screen windows front to back, without the desktop itself. Option bits: 1 on screen, 16 no desktop elements. */
const WINDOWS = `
ObjC.import('CoreGraphics'); ObjC.import('AppKit');
var bundles = {};
function bundle(pid) {
  if (!(pid in bundles)) {
    bundles[pid] = '';
    try { bundles[pid] = ObjC.unwrap($.NSRunningApplication.runningApplicationWithProcessIdentifier(pid).bundleIdentifier) || ''; } catch (e) {}
  }
  return bundles[pid];
}
function windows() {
  return ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))).map(function (w) {
    var b = w.kCGWindowBounds || {};
    return { id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, bundle: bundle(w.kCGWindowOwnerPID), app: w.kCGWindowOwnerName || '', title: w.kCGWindowName || '',
      layer: w.kCGWindowLayer, alpha: w.kCGWindowAlpha, x: b.X, y: b.Y, w: b.Width, h: b.Height };
  });
}
`;

export const INVENTORY_SCRIPT = `${WINDOWS}
function run() {
  return JSON.stringify({ front: $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier, windows: windows() });
}
`;

/**
 * Arguments: Clark's process id, `1` when accessibility has been granted, the starts of the names of the apps that are
 * kept out, and the starts that also count for a bundle's own name. In one of those apps nothing is looked at beyond its
 * name, compared the way `isSensitiveApp` does.
 */
export const SELECTION_SCRIPT = `${WINDOWS}
function run(argv) {
  var own = Number(argv[0]);
  var all = windows();
  var pid = $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  var behind = pid === own;
  var at = all.filter(function (w) { return w.layer === 0 && (behind ? w.pid !== own : w.pid === pid); })[0];
  if (behind) { if (!at) return JSON.stringify({ kind: 'none' }); pid = at.pid; }
  var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  var front = { app: ObjC.unwrap(app.localizedName) || '', bundle: bundle(pid), id: at ? at.id : undefined, title: at ? at.title : '' };
  var plain = function (name) { return name.normalize('NFC').toLowerCase().replace(/[^\\p{L}\\p{N}]/gu, ''); };
  var keptOut = function (name, starts) { return name !== '' && (starts || '').split(' ').some(function (start) { return start !== '' && name.indexOf(start) === 0; }); };
  if (keptOut(plain(front.app), argv[2]) || keptOut(plain(front.bundle.split('.').pop()), argv[3])) {
    return JSON.stringify({ kind: 'none', front: front, secret: true });
  }
  if (ObjC.unwrap(app.bundleIdentifier) === 'com.apple.finder') {
    var urls = Application('Finder').selection().slice(0, 65).map(function (item) { return item.url(); });
    return JSON.stringify({ kind: 'finder', front: front, urls: urls });
  }
  if (behind || argv[1] !== '1') return JSON.stringify({ kind: 'none', front: front });
  var focused = Application('System Events').applicationProcesses.whose({ unixId: pid })[0].attributes.byName('AXFocusedUIElement').value();
  function attribute(name) { try { return focused.attributes.byName(name).value(); } catch (e) { return null; } }
  if (attribute('AXSubrole') === 'AXSecureTextField') return JSON.stringify({ kind: 'text', front: front, secret: true });
  return JSON.stringify({ kind: 'text', front: front, text: String(attribute('AXSelectedText') || '') });
}
`;

/** The Apple event errors that mean the person has not allowed this, rather than that it failed. */
export function deniedByMacos(stderr) {
  return /\((?:-1743|-1744|-25211|-1719)\)/.test(stderr);
}

const text = (value, limit) => (typeof value === "string" ? value.slice(0, limit) : "");

/** The last part of a bundle identifier. App names are in the Mac's own language, and this is not. */
const bundleName = (value) => text(value, 300).split(".").at(-1) ?? "";

/** The inventory script's answer, or nothing when it is not one. */
export function readMacosInventory(stdout) {
  const answer = parse(stdout);
  if (!Array.isArray(answer?.windows)) return undefined;
  const windows = [];
  let front;
  for (const entry of answer.windows) {
    if (![entry?.id, entry?.pid, entry?.x, entry?.y, entry?.w, entry?.h].every(Number.isFinite)) return undefined;
    // Invisible or empty: nothing of it can be in a picture.
    if (entry.alpha === 0 || entry.w <= 0 || entry.h <= 0) continue;
    const bounds = { x: entry.x, y: entry.y, width: entry.w, height: entry.h };
    windows.push({ id: String(entry.id), pid: entry.pid, bundle: bundleName(entry.bundle), app: text(entry.app, 200), title: text(entry.title, 300), bounds, frame: bounds, minimized: false });
    // Layer 0 holds the apps' own windows; the menu bar, panels and overlays are above it.
    if (entry.pid === answer.front && entry.layer === 0) front ??= String(entry.id);
  }
  return { plane: /** @type {const} */ ("dip"), windows, monitors: undefined, front };
}

/** The selection script's answer, or nothing when it is not one. */
export function readMacosSelection(stdout, toPath) {
  const answer = parse(stdout);
  if (typeof answer !== "object" || answer === null || !["none", "finder", "text"].includes(answer.kind)) return undefined;
  const front = answer.front;
  const source = typeof front === "object" && front !== null
    ? { app: text(front.app, 200), windowId: Number.isInteger(front.id) ? String(front.id) : undefined, windowTitle: text(front.title, 300) }
    : undefined;
  const bundle = bundleName(front?.bundle);
  if (answer.secret === true) return { source, bundle, secret: true };
  if (answer.kind === "finder") {
    if (!Array.isArray(answer.urls)) return undefined;
    const urls = answer.urls.filter((url) => typeof url === "string" && url.startsWith("file://"));
    return {
      source,
      bundle,
      files: urls.filter((url) => !url.endsWith("/")).map(toPath),
      folders: urls.filter((url) => url.endsWith("/")).length,
      virtual: answer.urls.length - urls.length,
    };
  }
  return { source, bundle, text: typeof answer.text === "string" ? answer.text : "" };
}

function parse(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}
