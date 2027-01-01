/**
 * Desktop shell security policy.
 *
 * Plain JavaScript with no dependencies, kept separate from `main.mjs` so the policy can be
 * tested in Node without launching Electron. A window's security posture is the one thing in
 * this app that must be checked on every change rather than observed once in a screenshot, and
 * a policy that can only be verified by opening a GUI is a policy that stops being verified.
 *
 * The posture is fixed: no Node in the renderer, context isolation on, a sandbox, a CSP, a
 * channel allowlist, top-frame-only IPC, and named bridge methods instead of a generic
 * transport. A generic `invoke(channel, ...args)` bridge would hand the renderer the whole
 * allowlist at once and make the allowlist decorative.
 */

/** Channels the main process will answer. Anything else is refused, not ignored. */
export const IPC_CHANNELS = Object.freeze([
  "desktop:openExternal",
  "desktop:notify",
  "desktop:pickDirectory",
  /*
   * A widget's file pick and Save As. Host-owned: the dialog is the OS's, what returns is a name and bytes, and a
   * written-back file is named by a handle whose path stays in the main process.
   */
  "desktop:pickFile",
  "desktop:saveFile",
  "desktop:requestCredential",
  "desktop:setKeepRunning",
  "desktop:getStatus",
  "desktop:getSession",
  "desktop:setCompactMode",
  /*
   * The window's named modes, one channel each rather than one channel taking an operation name.
   *
   * A single `desktop:window` channel with a verb argument would put the allowlist's decision inside the
   * payload, where review cannot see it: the allowlist is a list of what this window may do, and "resize" and
   * "focus" are different things to permit. The renderer asks for a mode by name, and the main process decides
   * what that means.
   */
  "desktop:setWindowMode",
  "desktop:resizeWindowPreset",
  "desktop:restoreWindow",
  "desktop:focusWindow",
  /*
   * The title-bar verbs a frameless window has to draw for itself: send it to the dock or taskbar, and take the
   * whole screen or give it back, and close it. One channel each, for the same reason as the modes above.
   */
  "desktop:minimizeWindow",
  "desktop:setFullScreen",
  "desktop:closeWindow",
  /*
   * The detached widget window's channels.
   *
   * On the allowlist, and still not reachable by the shell: `reviewIpcCall` decides which *document* may use which
   * channel, so being listed here is permission to be asked, not permission for any window to ask. Some of these are
   * the conversation's verbs and others are the detached window's own, because detaching is an act of the conversation
   * while asking for a bootstrap is only a detached window's business.
   */
  "desktop:detachWidget",
  "desktop:attachWidget",
  "desktop:updateAppearance",
  // The shell says the installed packages changed, so a detached frame re-reads the document it runs.
  "desktop:notifyPackagesChanged",
  /*
   * Clark's perform for the detached instance, handed from the conversation to the host, and the detached window's
   * report of what its frame answered. The host pushes the perform itself (`detached:perform`), and the node decided it
   * before either window saw it: neither window approves anything here.
   */
  "desktop:forwardWidgetPerform",
  /*
   * What the person points at outside this window, and a rectangle of the screen (`desktop-context-host.mjs`). One
   * channel per verb. A page can ask for a grant or a picture and never answer for the person: the main process words
   * and shows the question itself, and hands back a short-lived handle rather than a path.
   */
  "desktop:contextStatus",
  "desktop:contextSetGrant",
  "desktop:contextSetShortcut",
  "desktop:contextSetExcludedApps",
  "desktop:contextChooseScreenshotFolder",
  "desktop:contextForgetScreenshotFolder",
  "desktop:contextItems",
  "desktop:contextCollectSelection",
  "desktop:contextPickFiles",
  "desktop:contextRecentScreenshots",
  "desktop:contextAdoptFiles",
  "desktop:contextPreview",
  "desktop:contextAttach",
  "desktop:contextSave",
  "desktop:contextRelease",
  "desktop:contextTargets",
  "desktop:contextCaptureRegion",
  "desktop:contextPickRegion",
  "desktop:contextStop",
  /*
   * Clark on another computer, in a window of its own (`other-homes.mjs`). The page names an address and nothing else:
   * what may be opened, and with what, is decided in the main process, and the window it opens has no bridge to answer on.
   */
  "desktop:otherHomes",
  "desktop:openOtherHome",
  "desktop:forgetOtherHome",
  "detached:perform.report",
  "detached:bootstrap",
  "detached:composition.read",
  "detached:image.read",
  "detached:intent",
  "detached:release",
  /* One number, the height the widget asks for; the host bounds it to the display (`detachedHeightFitter`). */
  "detached:resize",
  "detached:frame.read",
  "detached:state.save",
  "detached:semantic.publish",
  "detached:dev.session",
  "detached:artifacts.pick",
  "detached:artifacts.describe",
  "detached:artifacts.create",
  "detached:artifacts.read",
  "detached:artifacts.write",
  "detached:artifacts.finalize",
  "detached:artifacts.export",
  "detached:artifacts.attach",
  "detached:artifacts.discard",
  "detached:jobs.get",
  "detached:jobs.list",
  "detached:jobs.cancel",
  "detached:tokens.request",
  "detached:tokens.end",
]);

/**
 * The channels only a detached window may use.
 *
 * Named as a second list rather than derived, because the split is the security property: a shell that could ask
 * for a detached bootstrap could read a widget's composition without owning it, and a detached window that could
 * call `desktop:getSession` would hold the token this design exists to keep away from it.
 */
export const DETACHED_WINDOW_CHANNELS = Object.freeze([
  "detached:bootstrap",
  "detached:composition.read",
  "detached:image.read",
  "detached:intent",
  "detached:release",
  "detached:resize",
  /*
   * The relays an isolated widget's frame needs, each performed by the host with its own credential against the
   * instance the window was opened for. None of them takes an id, a gateway or a token, and there is no generic
   * "call the node" verb: a window that could name the path could reach the whole conversation.
   */
  "detached:frame.read",
  "detached:state.save",
  "detached:semantic.publish",
  "detached:dev.session",
  /*
   * Files, jobs and browser tokens, the same way: one channel per verb, each bound to that instance. A pick and an export
   * open the OS dialog parented to the detached window, and the bytes and the path stay in the main process.
   */
  "detached:artifacts.pick",
  "detached:artifacts.describe",
  "detached:artifacts.create",
  "detached:artifacts.read",
  "detached:artifacts.write",
  "detached:artifacts.finalize",
  "detached:artifacts.export",
  "detached:artifacts.attach",
  "detached:artifacts.discard",
  "detached:jobs.get",
  "detached:jobs.list",
  "detached:jobs.cancel",
  "detached:tokens.request",
  "detached:tokens.end",
  /*
   * What the frame answered to a perform the host pushed. Only an id the host pushed is taken, and the host — not the
   * window — reports it to the node.
   */
  "detached:perform.report",
]);

/**
 * Schemes `openExternal` will hand to the OS.
 *
 * HTTPS only. `file:` opens local content, `javascript:` and `data:` execute in a document
 * context, and a custom scheme can launch an installed handler — all three turn a "show this
 * link" call into a code path, so none of them are reachable from renderer input.
 */
const ALLOWED_EXTERNAL_PROTOCOLS = Object.freeze(["https:"]);

/** @returns {{ ok: true, url: string } | { ok: false, reason: string }} */
export function normalizeExternalUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0) {
    return { ok: false, reason: "the URL must be a non-empty string" };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: `not a parseable URL: ${raw}` };
  }
  if (!ALLOWED_EXTERNAL_PROTOCOLS.includes(parsed.protocol)) {
    return {
      ok: false,
      reason: `scheme ${parsed.protocol} is not allowed; only https is opened externally`,
    };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * A link the person follows from the window into their own browser or mail program.
 *
 * The client's links ask for a new window, which no window here is given; a web address is handed to the system browser
 * instead, and a mail link to the mail program, which opens a draft and sends nothing. Plain http counts too, because
 * messages link to pages on this computer and the local network. Everything else goes nowhere, for the reasons above.
 * This widens nothing the `openExternal` channel does, which stays https only.
 */
const BROWSER_LINK_PROTOCOLS = Object.freeze(["https:", "http:"]);

/** @returns {{ ok: true, url: string } | { ok: false }} */
export function reviewBrowserLink(raw) {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "mailto:") return reviewMailLink(parsed);
    return BROWSER_LINK_PROTOCOLS.includes(parsed.protocol) ? { ok: true, url: parsed.toString() } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** What a draft shows the person before they send it. */
const MAIL_FIELDS = Object.freeze(["to", "cc", "bcc", "subject", "body"]);
/** A line break, which outside the body would start a header of its own. */
const ENCODED_BREAK = /%0[ad]/i;

/*
 * An apostrophe, written as it is or encoded. Electron hands a mail link to `xdg-email`, and older releases of it quote
 * the fields they pass on with one, so a value holding one could close the quote and add a file to attach.
 */
const APOSTROPHE = /'|%27/gi;
const couldAddAField = (text) => text.search(APOSTROPHE) !== -1 && /=|%3d/i.test(text);
const ADDRESS_FIELDS = Object.freeze(["to", "cc", "bcc"]);

/**
 * A mail link with only what a draft shows. Some mail programs take more from a link than that, a file to attach for one,
 * so every other field is dropped.
 */
function reviewMailLink(parsed) {
  // Who is written to cannot be rewritten, so an address that could end a quote is refused.
  if (ENCODED_BREAK.test(parsed.pathname) || couldAddAField(parsed.pathname)) return { ok: false };
  const fields = parsed.search.slice(1).split("&").flatMap((field) => {
    const [name, ...rest] = field.split("=");
    const key = name.toLowerCase();
    if (rest.length === 0 || !MAIL_FIELDS.includes(key) || (key !== "body" && ENCODED_BREAK.test(field))) return [];
    const value = rest.join("=");
    if (ADDRESS_FIELDS.includes(key)) return couldAddAField(value) ? [] : [field];
    // The words read the same with a typographic apostrophe.
    return [`${name}=${value.replace(APOSTROPHE, "%E2%80%99")}`];
  });
  // Encoded, so a mail helper that splits the whole link on `&` cannot read a field out of the address.
  const address = parsed.pathname.replaceAll("&", "%26");
  return { ok: true, url: `mailto:${address}${fields.length > 0 ? `?${fields.join("&")}` : ""}` };
}

/**
 * Content Security Policy for the shell document.
 *
 * `script-src 'self'` with no `unsafe-inline` and no `unsafe-eval`: a page that cannot load
 * remote script or evaluate strings cannot be turned into an execution primitive by injected
 * text.
 */
/**
 * The window's content security policy.
 *
 * Called with nothing it produces the posture document's policy, unchanged. Given origins it widens exactly two
 * directives: the document may run the application's own scripts and styles, and it may reach the node. The
 * node is what makes this necessary - the shell document is local, but the client it loads lives on the node
 * and speaks to it over http and a websocket on the same origin, and `connect-src 'self'` on a local document
 * names neither.
 *
 * `devOrigin` is the one input that loosens the policy rather than widening it: a Vite dev server delivers the
 * React Refresh preamble as an inline script and every stylesheet as an injected `<style>`, so the dev policy
 * carries `'unsafe-inline'` for both. It is only ever passed after `reviewDevServerUrl` accepted the URL, which is
 * what keeps that loosening to an unpackaged app talking to a loopback server.
 */
export function contentSecurityPolicy(input = {}) {
  const app = originOf(input.appOrigin);
  const node = originOf(input.nodeOrigin);
  const dev = originOf(input.devOrigin);
  const inline = dev === undefined ? undefined : "'unsafe-inline'";

  return [
    "default-src 'none'",
    `script-src ${sources(["'self'", app, dev, inline])}`,
    `style-src ${sources(["'self'", app, dev, inline])}`,
    // `blob:` because an attachment preview is an object URL the renderer itself created, not a file it may read.
    "img-src 'self' data: blob:",
    // A local video is the same: bytes the client fetched with the node's token and handed to `<video>` as an object URL
    // it created. Without this the window's `default-src 'none'` refuses every local video. No remote media origin.
    "media-src 'self' blob:",
    "font-src 'self'",
    `connect-src ${sources(["'self'", app, node, dev], { webSockets: true })}`,
    /*
     * A widget that runs in its own frame is a document the node serves (`/frame/<grant>/...`), so the window may frame
     * the node and the app's own origin (the same one, unless a dev server serves the app) and nothing else. Without this
     * directive `default-src 'none'` refuses every isolated widget.
     */
    `frame-src ${sources(["'self'", app, node])}`,
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join("; ");
}

/**
 * The response headers the window's session hands on, with the window's policy applied.
 *
 * The window's policy is for the window's own documents. A framed document that brings its own policy keeps it: an
 * isolated widget's document is served by the node with a policy written for it — a per-response script nonce, and
 * `frame-ancestors` naming the app that may frame it — and the window's `frame-ancestors 'none'` and nonce-less
 * `script-src` added on top would refuse that document outright, since every policy a response carries is enforced.
 * A framed document with no policy of its own gets the window's, so nothing is framed with less than that.
 *
 * Only the node's widget-frame documents (`<node>/frame/<grant>/...`) keep their own policy, and only a policy that
 * says something: an empty header is no policy at all, and a frame from anywhere else gets the window's policy as
 * well as whatever it brought, since every policy a response carries is enforced.
 *
 * @param {{ resourceType?: string, url?: string | undefined, responseHeaders?: Record<string, string | string[]> }} details
 * @param {string} policy
 * @param {{ nodeOrigin?: string }} [frames]
 */
export function withContentSecurityPolicy(details, policy, frames = {}) {
  const headers = { ...(details.responseHeaders ?? {}) };
  if (details.resourceType === "subFrame" && isWidgetFrame(details.url, frames.nodeOrigin) && hasOwnPolicy(headers)) {
    return headers;
  }
  return { ...headers, "Content-Security-Policy": [policy] };
}

/** Whether a response carries a Content-Security-Policy with at least one non-empty value. */
function hasOwnPolicy(headers) {
  return Object.entries(headers).some(([name, value]) => {
    if (name.toLowerCase() !== "content-security-policy") return false;
    const values = Array.isArray(value) ? value : [value];
    return values.some((entry) => typeof entry === "string" && entry.trim() !== "");
  });
}

/** Whether a URL is a widget-frame document the node serves. */
function isWidgetFrame(value, nodeOrigin) {
  const node = originOf(nodeOrigin);
  if (node === undefined || typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.origin === node && url.pathname.startsWith("/frame/");
  } catch {
    return false;
  }
}

/**
 * The renderer URL in the form a document reports it (`senderFrame.url`), so the IPC review compares like with like:
 * `http://127.0.0.1:5173` loads as `http://127.0.0.1:5173/`, and compared as typed every call was refused. A value that
 * is not a URL is left as it was, for the load to fail on.
 */
export function normalizeRendererUrl(value) {
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}

/** The hosts a dev server may be on: this machine and nothing else. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Whether a renderer URL may be treated as a dev server, which is what earns it the dev policy.
 *
 * Refused in a packaged app outright: a shipped build has no dev server, so a flag asking for one is either a
 * mistake or somebody trying to relax the policy. Refused for anything but plain http on loopback, because
 * `'unsafe-inline'` on a document served from another machine would hand that machine script execution in a
 * window holding the node's token.
 */
export function reviewDevServerUrl(value, { packaged }) {
  if (packaged) return { ok: false, reason: "a packaged app does not run against a dev server" };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: "the dev server address is not a URL" };
  }
  if (url.protocol !== "http:") return { ok: false, reason: `a dev server on ${url.protocol} is not allowed` };
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    return { ok: false, reason: `a dev server must be on this machine, not ${url.hostname}` };
  }
  return { ok: true, origin: url.origin };
}

/**
 * The origin of a URL, or nothing when it is not one.
 *
 * Never throws: this runs while a window is being created, and a malformed origin should narrow the policy
 * rather than fail the window. A `file:` document reports the origin `null`, which is already covered by
 * `'self'`, so it too answers nothing.
 */
function originOf(value) {
  if (typeof value !== "string" || value.length === 0) return undefined;
  try {
    const url = new URL(value);
    return url.origin === "null" ? undefined : url.origin;
  } catch {
    return undefined;
  }
}

/**
 * A policy source list, in the order given and without repeats.
 *
 * A page allowed to reach the node over http is allowed to reach it over `ws:` as well: the voice session is a
 * websocket on that same origin, and `http://host:port` does not imply it.
 */
function sources(origins, options = {}) {
  const seen = new Set();
  for (const origin of origins) {
    if (origin === undefined) continue;
    seen.add(origin);
    if (options.webSockets === true && origin !== "'self'") seen.add(origin.replace(/^http/, "ws"));
  }
  return [...seen].join(" ");
}

/**
 * `webPreferences` for the shell window.
 *
 * `sandbox: true` is set alongside `contextIsolation` deliberately: context isolation separates
 * the worlds, and the sandbox removes the renderer's access to Node primitives underneath them.
 * Either alone leaves the other as the only thing between a renderer bug and the host.
 */
export function createWindowOptions(preloadPath) {
  if (typeof preloadPath !== "string" || preloadPath.length === 0) {
    throw new Error("createWindowOptions needs an absolute preload path");
  }
  return { preload: preloadPath, ...isolatedPreferences() };
}

/** The same posture without a preload, for a document that is given nothing of this computer at all. */
export function isolatedPreferences() {
  return {
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    spellcheck: false,
  };
}

/**
 * Decide whether an IPC call may be answered.
 *
 * Three checks, each closing a different route: the channel must be on the allowlist, the
 * sender must be the top frame, and the sender must be the document this shell actually loaded.
 * The `parent !== null` check is what stops a widget iframe from reaching host methods it was
 * never granted.
 *
 * @returns {{ allowed: true } | { allowed: false, reason: string }}
 */
export function reviewIpcCall(event, channel, rendererUrl, detachedUrl) {
  if (!IPC_CHANNELS.includes(channel)) {
    return { allowed: false, reason: `channel ${String(channel)} is not on the allowlist` };
  }
  const frame = event?.senderFrame;
  if (frame === null || frame === undefined) {
    return { allowed: false, reason: "the sender frame no longer exists" };
  }
  if (frame.parent !== null && frame.parent !== undefined) {
    return { allowed: false, reason: "the call came from a nested frame, not the shell document" };
  }

  /*
   * Which document is asking decides what it may ask for.
   *
   * The detached window is served from the same origin, so "is this our origin" would let either window call
   * either set of channels — and those sets are not interchangeable: `desktop:getSession` hands out the local
   * token, which is the one thing the detached window must never hold, while `detached:bootstrap` hands out a
   * widget's composition, which the shell has no reason to request for a window it is not showing.
   */
  const selfChannels = DETACHED_WINDOW_CHANNELS;
  if (detachedUrl !== undefined && frame.url === detachedUrl) {
    if (!selfChannels.includes(channel)) {
      return { allowed: false, reason: `a detached window may not call ${String(channel)}` };
    }
    return { allowed: true };
  }
  if (frame.url !== rendererUrl) {
    return {
      allowed: false,
      reason: `the sender is ${frame.url}, not the loaded shell document`,
    };
  }
  if (selfChannels.includes(channel)) {
    return { allowed: false, reason: `${String(channel)} belongs to a detached window, not the shell` };
  }
  return { allowed: true };
}

/**
 * The grammar of an inbox target: one notice (`notice:<id>`) or one waiting item keyed the way the inbox keys it. The same
 * pattern as `inboxTargetSchema` in `@clarkcant/contracts`; this file stays free of workspace imports, so a test holds
 * the two to each other (`security.spec.ts`).
 */
export const INBOX_TARGET_PATTERN = /^(notice|question|command-approval|capability-approval|install-approval|task-approval):[A-Za-z0-9._:@/-]{1,160}$/;

/**
 * Where a clicked OS notification should open the inbox, as the shell will pass it on: an id and nothing else, or
 * nothing at all when the renderer sent something that is not one. A notification with no target still opens the inbox,
 * at the top, which is what a click did before targets existed.
 */
export function reviewNotificationTarget(raw) {
  if (typeof raw !== "string" || raw.length > 200 || !INBOX_TARGET_PATTERN.test(raw)) return undefined;
  return raw;
}

/**
 * A credential request as the host will accept it.
 *
 * The purpose is required because a prompt with no stated reason cannot be consented to
 * meaningfully; an empty purpose would render as a dialog asking for a secret and explaining
 * nothing.
 */
export function reviewCredentialRequest(input) {
  if (input === null || typeof input !== "object") {
    return { allowed: false, reason: "the credential request must be an object" };
  }
  const requestId = input.requestId;
  const purpose = input.purpose;
  if (typeof requestId !== "string" || requestId.length === 0 || requestId.length > 128) {
    return { allowed: false, reason: "requestId must be a string of 1 to 128 characters" };
  }
  if (typeof purpose !== "string" || purpose.trim().length < 8 || purpose.length > 300) {
    return {
      allowed: false,
      reason: "purpose must explain what the secret is for, in at least 8 characters",
    };
  }
  return { allowed: true };
}
