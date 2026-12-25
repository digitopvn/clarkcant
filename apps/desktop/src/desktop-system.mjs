/**
 * One way to ask this computer about other apps' windows and the person's selection, whichever system it is.
 *
 * Every question is asked once, when the person does something, and answered from the system as it is at that moment.
 * There is no timer, no event tap and no clipboard listener in here: nothing is known about what a person selected
 * except when they summon Clark with it.
 */

import { fileURLToPath } from "node:url";

import { runHelper } from "./desktop-helper.mjs";
import {
  INVENTORY_SCRIPT as MACOS_INVENTORY,
  OSASCRIPT,
  SELECTION_SCRIPT as MACOS_SELECTION,
  deniedByMacos,
  osascriptArgs,
  readMacosInventory,
  readMacosSelection,
} from "./desktop-system-macos.mjs";
import {
  INVENTORY_SCRIPT as WINDOWS_INVENTORY,
  KEPT_OUT_VARIABLE,
  powershellArgs,
  powershellPath,
  readWindowsInventory,
  readWindowsSelection,
  selectionScript,
} from "./desktop-system-windows.mjs";
import { readX11Inventory, selectedTextOwner } from "./desktop-system-x11.mjs";
import { withX11 } from "./x11-client.mjs";

/**
 * Apps that hold secrets by design: password managers, key stores and the system's own sign-in prompts. Compared
 * without case, spaces or punctuation, as the start of the app's name, so `KeePassXC` and `1Password 8` are caught.
 */
export const SENSITIVE_APPS = Object.freeze([
  "1password", "bitwarden", "keepass", "lastpass", "dashlane", "enpass", "nordpass", "protonpass", "roboform",
  "keychainaccess", "passwords", "securityagent", "coreauthui", "loginwindow",
  "credentialuibroker", "consent", "logonui",
  "seahorse", "gcrprompter", "pinentry", "polkit", "lxqtpolicykit", "kwalletmanager", "orgkdepolkit", "orggnomeseahorse",
]);

/**
 * How long the first question about a selection may take on macOS. The system puts its own question to the person first,
 * and holds the program back until they answer, so ending it sooner would call an open question a failure.
 */
const PERSON_ANSWERS_MS = 60_000;

/** A file URL the Mac gave, read as a path on the Mac whatever system reads the answer, as the tests of it do. */
const macPath = (url) => fileURLToPath(url, { windows: false });

const plain = (name) => name.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The starts of the names of every app that is kept out. Letters and digits only. @param {readonly string[]} excluded */
const keptOut = (excluded) => [...SENSITIVE_APPS, ...excluded.map(plain)].filter((entry) => entry !== "");

/** Whether an app's windows are never read or pictured. @param {string} app @param {readonly string[]} [excluded] */
export function isSensitiveApp(app, excluded = []) {
  const name = plain(app);
  return name !== "" && keptOut(excluded).some((entry) => name.startsWith(entry));
}

/**
 * @typedef {{ app: string, windowId?: string | undefined, windowTitle?: string | undefined }} SelectionSource
 * @typedef {{ ok: true, source: SelectionSource, files: string[], folders: number, virtual: number, text: string }} Selection
 * @typedef {{ ok: false, refused: string }} Refusal
 */

/**
 * @param {{
 *   session: { kind: string },
 *   ownPid: number,
 *   env?: Record<string, string | undefined>,
 *   ownWindowIds?: () => readonly string[],
 *   readPrimaryText?: () => string | Promise<string>,
 *   accessibilityTrusted?: () => boolean,
 *   excludedApps?: () => readonly string[],
 *   run?: typeof runHelper,
 *   x11?: typeof withX11,
 * }} input
 */
export function createDesktopSystem(input) {
  const { session, ownPid, env = process.env, run = runHelper, x11 = withX11 } = input;
  const excluded = () => input.excludedApps?.() ?? [];
  /** What the last look proved: whether this system answers at all. Nothing about what the answer held. */
  const known = { inventory: undefined, selection: undefined, text: undefined };

  /** Mark which windows are Clark's and which are never to be pictured. */
  const judged = (found) => {
    const ids = new Set(input.ownWindowIds?.() ?? []);
    const connections = new Set(found.windows.filter((window) => ids.has(window.id)).map((window) => window.connection));
    connections.delete(undefined);
    return {
      ...found,
      windows: found.windows.map(({ pid, connection, bundle, ...window }) => ({
        ...window,
        // A dialog or tooltip of Clark's may carry no process id, but it comes from the same process or connection.
        own: pid === ownPid || ids.has(window.id) || (connection !== undefined && connections.has(connection)),
        sensitive: isSensitiveApp(window.app, excluded()) || isSensitiveApp(bundle ?? ""),
        ...(connection === undefined ? {} : { connection }),
      })),
    };
  };

  const helper = async (signal, script, read, { told = {}, asksPerson = false } = {}) => {
    const answer = session.kind === "windows"
      ? await run(powershellPath(env), powershellArgs(script), { signal, told })
      : await run(OSASCRIPT, script, { signal, ...(asksPerson ? { timeoutMs: PERSON_ANSWERS_MS } : {}) });
    if (!answer.ok) {
      const notAllowed = session.kind === "macos" && (deniedByMacos(answer.stderr) || (asksPerson && answer.reason === "timeout"));
      return { ok: false, refused: notAllowed ? "OS_PERMISSION" : "HELPER_FAILED" };
    }
    const found = read(answer.stdout);
    return found === undefined ? { ok: false, refused: "HELPER_FAILED" } : { ok: true, found };
  };

  /** Every visible window front to back, and the monitors where the system measures them. */
  async function inventory(signal) {
    let answer;
    switch (session.kind) {
      case "windows":
        answer = await helper(signal, WINDOWS_INVENTORY, readWindowsInventory);
        break;
      case "macos":
        answer = await helper(signal, osascriptArgs(MACOS_INVENTORY), readMacosInventory);
        break;
      case "x11": {
        const found = await x11(env, readX11Inventory).catch(() => undefined);
        answer = found === undefined ? { ok: false, refused: "HELPER_FAILED" } : { ok: true, found };
        break;
      }
      default:
        return { ok: false, refused: "UNSUPPORTED" };
    }
    known.inventory = answer.ok ? "ok" : answer.refused;
    return answer.ok ? { ok: true, ...judged(answer.found) } : answer;
  }

  /**
   * The selection of the app the person was in. The script itself knows which apps are kept out and reads nothing in one,
   * so what is selected there never reaches this process. Judged once more here, where the names are read the same way as
   * everywhere else.
   *
   * @returns {Promise<Selection | Refusal>}
   */
  async function selection(signal) {
    let answer;
    if (session.kind === "windows") {
      answer = await helper(signal, selectionScript(ownPid), readWindowsSelection, { told: { [KEPT_OUT_VARIABLE]: keptOut(excluded()).join(" ") } });
    } else if (session.kind === "macos") {
      const trusted = input.accessibilityTrusted?.() === true;
      answer = await helper(signal, osascriptArgs(MACOS_SELECTION, ownPid, trusted ? 1 : 0, keptOut(excluded()).join(" "), SENSITIVE_APPS.join(" ")), (stdout) => readMacosSelection(stdout, macPath), { asksPerson: known.selection !== "ok" });
    } else if (session.kind === "x11") {
      answer = await x11Selection();
    } else {
      return { ok: false, refused: "UNSUPPORTED" };
    }
    known.selection = answer.ok ? "ok" : answer.refused;
    if (!answer.ok) return answer;
    const { source, bundle = "", files = [], folders = 0, virtual = 0, text = "", severalTabs, unreadable, secret } = answer.found;
    if (answer.found.text !== undefined) known.text = "ok";
    if (secret === true || isSensitiveApp(source?.app ?? "", excluded()) || isSensitiveApp(bundle)) return { ok: false, refused: "SENSITIVE_SURFACE" };
    if (unreadable === true) return { ok: false, refused: "UNSUPPORTED" };
    if (severalTabs === true) return { ok: false, refused: "SEVERAL_TABS" };
    if (source === undefined || (files.length === 0 && folders === 0 && virtual === 0 && text.trim() === "")) {
      return { ok: false, refused: "NOTHING_SELECTED" };
    }
    return { ok: true, source, files, folders, virtual, text };
  }

  /**
   * On X11 the selected text of any app is one read away, for as long as nothing else is selected. It is taken only when
   * the app that holds it is the one the person was in: otherwise it is something selected earlier, somewhere else.
   */
  async function x11Selection() {
    const look = await x11(env, async (x) => ({ found: await readX11Inventory(x), owner: await selectedTextOwner(x) })).catch(() => undefined);
    if (look?.found === undefined) return { ok: false, refused: "HELPER_FAILED" };
    const { windows, front } = judged(look.found);
    const active = windows.find((window) => window.id === front);
    const at = active === undefined || active.own ? windows.find((window) => !window.own && window.title !== "") : active;
    if (at === undefined) return { ok: true, found: { source: undefined } };
    const source = { app: at.app, windowId: at.id, windowTitle: at.title };
    const holds = look.owner !== undefined && look.owner === at.connection && !at.sensitive;
    return { ok: true, found: { source, text: holds ? ((await input.readPrimaryText?.()) ?? "") : "" } };
  }

  /** Whether this system answers at all, where finding out reads nothing about another app. */
  async function probe() {
    if (session.kind !== "x11" || known.inventory === "ok") return;
    const monitors = await x11(env, (x) => x.monitors()).catch(() => []);
    known.inventory = monitors.length > 0 ? "ok" : "HELPER_FAILED";
  }

  return { inventory, selection, probe, known: () => ({ ...known }) };
}

/**
 * What this computer can do, one answer per capability.
 *
 * @param {{
 *   kind: string,
 *   known: { inventory?: string | undefined, selection?: string | undefined, text?: string | undefined },
 *   permissions?: { screen?: string, accessibility?: boolean },
 * }} host `screen` is Electron's media access status for the screen
 * @returns {{ capability: string, state: "supported" | "unsupported" | "unknown", reason: string }[]}
 */
export function describeCapabilities({ kind, known, permissions = {} }) {
  const report = (capability, state, reason) => ({ capability, state, reason });
  const input = report("input", "unsupported", "no-input-driver");
  const nothing = (reason) => [
    report("selection", "unsupported", reason),
    report("accessibility", "unsupported", kind === "headless" ? reason : "not-built"),
    report("window-capture", "unsupported", reason),
    report("display-capture", "unsupported", reason),
    kind === "headless" ? report("input", "unsupported", reason) : input,
  ];
  if (kind === "headless" || kind === "wayland" || kind === "xwayland") return nothing(kind);
  if (!["macos", "windows", "x11"].includes(kind)) return nothing("not-built");

  /** Known only once the system has been asked, and then exactly what it said. */
  const tried = (outcome) => {
    if (outcome === undefined) return ["unknown", "not-tried"];
    if (outcome === "ok") return ["supported", "ready"];
    return ["unsupported", outcome === "OS_PERMISSION" ? "os-permission" : "helper-failed"];
  };
  let capture = tried(known.inventory);
  if (kind === "macos" && permissions.screen !== "granted") {
    capture = [permissions.screen === "not-determined" ? "unknown" : "unsupported", "os-permission"];
  }
  if (kind === "x11") {
    const answers = tried(known.inventory);
    return [
      answers[0] === "supported" ? report("selection", "supported", "text-only") : report("selection", ...answers),
      report("accessibility", "unsupported", "not-built"),
      report("window-capture", ...capture),
      report("display-capture", ...capture),
      input,
    ];
  }
  const accessibility = kind === "macos"
    ? permissions.accessibility === true ? tried(known.text) : ["unsupported", "os-permission"]
    : tried(known.selection === "ok" ? known.text : known.selection);
  return [
    report("selection", ...tried(known.selection)),
    report("accessibility", ...accessibility),
    report("window-capture", ...capture),
    report("display-capture", ...capture),
    input,
  ];
}
