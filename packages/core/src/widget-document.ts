/**
 * The document a widget runs inside.
 *
 * A widget's entry is an HTML file the author wrote, and the host has to serve it with three things added and nothing
 * else changed: the bootstrap that gives it a bridge to the host, the script that reports when its own script fails,
 * and a policy that says what it may reach. Both are
 * here rather than in the route because they are the security surface of the whole feature, and a security surface
 * that can only be checked by starting a server is one that gets checked rarely.
 *
 * The policy is written as `default-src 'none'` and then opened deliberately, one directive at a time. Starting from
 * "deny" is the only order in which forgetting a directive fails closed: a policy built by listing what to block
 * fails open on everything nobody thought of.
 */

import { networkOriginProblem } from "@clarkcant/contracts";

import { guardedDocument } from "./frame-egress-guard.ts";

export interface WidgetDocumentInput {
  /** The author's entry file, as it is on disk. */
  html: string;
  /**
   * Per response, so the injected script is the only inline script this document may run.
   *
   * Without it the choice is between `'unsafe-inline'` — which would also permit any inline script the widget's own
   * markup contains, which is the thing the sandbox exists to constrain — and no bootstrap at all.
   */
  nonce: string;
  /**
   * Origins the package declared it reaches, from its own manifest.
   *
   * Empty means `connect-src 'none'`, which is the common case and the honest default: a widget's data arrives over
   * the bridge, so reaching the network is a request the package has to make in writing.
   */
  allowedOrigins?: readonly string[];
  /**
   * Where the runtime bundle is served from, as an absolute path on the node.
   *
   * The node, not the app: a sandboxed frame has an opaque origin, so importing this file from another origin is a
   * CORS request that an app serving its own assets has no reason to answer. Everything the frame loads comes from one
   * place, and that place is the node that served the document.
   */
  runtimeUrl?: string;
}

export type FrameAncestorsOutcome =
  | { ok: true; sources: string }
  | { ok: false; code: "CC_APP_ORIGIN_INVALID"; message: string };

/**
 * Who may frame a widget document: the value of `frame-ancestors`.
 *
 * Always `'self'`, the node that serves the document, because the default topology is a node that serves its own
 * interface — directly, or behind a proxy that keeps one origin. `'self'` is resolved by the browser from the URL
 * the document was fetched from, so it needs no knowledge of how the node is reached and trusts nothing a client
 * sent. The previous fallback built this directive from the request's `Host` header, which is client-controlled
 * input deciding who may frame the document.
 *
 * `CC_APP_ORIGIN` adds the one other origin, for an interface served from somewhere else (the Vite dev server, a
 * desktop shell loading a dev renderer). It must be exactly an origin — scheme, host, optional port, nothing else.
 * `new URL(value).origin` both parses and normalises it, so a value with a path, query, credentials, or trailing
 * slash (all of which round-trip through `URL` without becoming equal to the input) is refused rather than
 * silently truncated into the directive. The node checks it once at startup, so a bad value stops the node
 * instead of surfacing as a widget that never loads.
 */
export function resolveFrameAncestors(configured: string | undefined): FrameAncestorsOutcome {
  if (configured === undefined || configured === "") return { ok: true, sources: "'self'" };
  try {
    const url = new URL(configured);
    if (url.origin !== configured || (url.protocol !== "http:" && url.protocol !== "https:")) {
      throw new Error("not a bare http(s) origin");
    }
    return { ok: true, sources: `'self' ${url.origin}` };
  } catch {
    return {
      ok: false,
      code: "CC_APP_ORIGIN_INVALID",
      message: `CC_APP_ORIGIN must be a bare http(s) origin (scheme://host[:port], no path); got ${JSON.stringify(configured)}`,
    };
  }
}

/** The policy for a widget document. Returned rather than written as a header so a test can read it. */
export function widgetDocumentPolicy(input: {
  /** `frame-ancestors` sources, from `resolveFrameAncestors`. */
  frameAncestors: string;
  nonce: string;
  allowedOrigins?: readonly string[];
}): string {
  /*
   * The manifest schema already refuses a malformed origin; this is the second check, at the place the value turns
   * into policy. A package recorded before the schema tightened, or any caller that skipped the schema, still cannot
   * put a wildcard or a directive into `connect-src`: an origin that does not pass is dropped, which narrows the
   * policy rather than failing the document.
   */
  const reachable = (input.allowedOrigins ?? []).filter((origin) => networkOriginProblem(origin) === undefined);
  return [
    "default-src 'none'",
    // The bundle comes from the app; the widget's own module and styles come from the node that is serving this
    // document, which is what `'self'` means here.
    /*
     * `'self'` covers the widget's own module and the runtime bundle, because both are served by the node that served
     * this document. The app origin is deliberately absent: it frames this document, and framing is not running.
     */
    `script-src 'nonce-${input.nonce}' 'self'`,
    // Widgets style themselves, and a stylesheet cannot reach the host. Inline styles stay allowed for the same
    // reason they are allowed in the app: they are how a component expresses its own layout.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    /*
     * Only what the package declared, and nothing when it declared nothing: a widget's data arrives over the bridge,
     * so a widget that reaches the network directly is either redundant or trying to leave, and both are better
     * refused than allowed and forgotten.
     */
    `connect-src ${reachable.length === 0 ? "'none'" : reachable.join(" ")}`,
    `frame-ancestors ${input.frameAncestors}`,
    "base-uri 'none'",
    "form-action 'none'",
    /*
     * The same sandbox the frame element sets, carried by the document itself. The attribute only applies when the
     * document is framed; opened directly in a tab, package code would otherwise run at the node's origin, which is
     * the origin of the interface and its storage. With the directive it runs on an opaque origin either way.
     */
    "sandbox allow-scripts",
  ].join("; ");
}

/**
 * Tells the host when the widget's own script fails, so it can say so instead of showing an empty or dead frame.
 *
 * A classic script of its own, placed before the widget's first script: a module that does not load and a script that
 * throws while it starts happen before the bridge exists, and the bridge is itself a module that may never load. So
 * this keeps the first failure and sends it once the host's `init` has given the frame its nonce, to a host that
 * offered `failures@1`. An `eval` the policy refused is not a failure: libraries probe for it and carry on.
 */
export function widgetFailureScript(nonce: string): string {
  return [
    `<script nonce="${nonce}">`,
    "(() => {",
    "  let identity, reason, sent = false;",
    "  const flush = () => {",
    "    if (sent || identity === undefined || reason === undefined) return;",
    "    sent = true;",
    '    window.parent.postMessage({ kind: "script.failed", nonce: identity, reason }, "*");',
    "  };",
    "  const failed = (why) => {",
    "    if (reason !== undefined) return;",
    '    reason = String(why || "a script stopped with an error").slice(0, 300);',
    "    flush();",
    "  };",
    "  window.__clarkcantScriptFailed = failed;",
    '  window.addEventListener("message", (event) => {',
    "    const data = event.data;",
    '    if (event.source !== window.parent || identity !== undefined || !data || data.kind !== "init") return;',
    '    if (!Array.isArray(data.extensions) || !data.extensions.includes("failures@1") || typeof data.nonce !== "string") return;',
    "    identity = data.nonce;",
    "    flush();",
    "  });",
    // Capture phase: a script element that fails to load fires `error` on itself, which does not bubble to `window`.
    '  window.addEventListener("error", (event) => {',
    "    const target = event.target;",
    "    if (target && target !== window) {",
    '      if (target.tagName === "SCRIPT") failed("a script did not load: " + (target.getAttribute("src") || "inline"));',
    "      return;",
    "    }",
    '    if (!String(event.message).includes("ResizeObserver loop")) failed(event.message);',
    "  }, true);",
    // A rejection nobody handled counts when it is a mistake in the code, or when it left nothing on screen.
    '  window.addEventListener("unhandledrejection", (event) => {',
    "    const cause = event.reason;",
    "    const mistake = [TypeError, ReferenceError, SyntaxError, RangeError].some((kind) => cause instanceof kind);",
    "    const body = document.body;",
    '    const empty = !body || (!body.innerText.trim() && !body.querySelector("img,canvas,svg,video,input,button,select,textarea"));',
    "    if (mistake || empty) failed(cause && cause.message ? cause.message : cause);",
    "  });",
    '  document.addEventListener("securitypolicyviolation", (event) => {',
    '    const directive = String(event.effectiveDirective || event.violatedDirective);',
    '    if (directive.startsWith("script-src") && event.blockedURI !== "eval" && event.blockedURI !== "wasm-eval") {',
    '      failed("the frame\'s policy blocked a script");',
    "    }",
    "  });",
    "})();",
    "</script>",
  ].join("\n");
}

/** Elements whose content is text, inert or foreign markup, where `<script` is not a script this document runs first. */
const NO_SCRIPT_INSIDE = new Set(["iframe", "math", "noembed", "noframes", "noscript", "style", "svg", "template", "textarea", "title", "xmp"]);

/** Where the comment opened at `from` ends, past its close; -1 when it never does. `<!-->` closes itself, as `--!>` does. */
function endOfComment(html: string, from: number): number {
  if (html[from + 4] === ">") return from + 5;
  if (html.startsWith("->", from + 4)) return from + 6;
  const close = /--!?>/g;
  close.lastIndex = from + 4;
  return close.exec(html) === null ? -1 : close.lastIndex;
}

/** Where the tag opened at `from` ends, past its `>`; -1 when it never does. A quote opens a value only after `=`. */
function endOfTag(html: string, from: number): number {
  let at = from;
  while (at < html.length) {
    const char = html[at];
    at += 1;
    if (char === ">") return at;
    if (char !== "=") continue;
    while (/\s/.test(html[at] ?? "")) at += 1;
    const quote = html[at];
    if (quote === '"' || quote === "'") {
      const closing = html.indexOf(quote, at + 1);
      if (closing === -1) return -1;
      at = closing + 1;
      continue;
    }
    // An unquoted value runs to a space or the end of the tag, whatever it holds.
    while (at < html.length && !/[\s>]/.test(html[at] ?? "")) at += 1;
  }
  return -1;
}

/**
 * `html` with `addition` in front of its first script, or nothing without one.
 *
 * `<script` written in a comment, an attribute or the content of the elements above is left alone: adding a script there
 * would break the widget's own markup, or put the watcher where it never runs. Each character is read once, because the
 * node does this while it serves the document and the author wrote the input.
 */
function beforeFirstScript(html: string, addition: string): string | undefined {
  const tagStart = /<(!--|[!?]|\/?[a-z][^\s/>]*)/iy;
  let at = html.indexOf("<");
  while (at !== -1) {
    tagStart.lastIndex = at;
    const opened = tagStart.exec(html)?.[1]?.toLowerCase();
    let next = at + 1;
    if (opened === "!--") {
      next = endOfComment(html, at);
    } else if (opened === "!" || opened === "?") {
      const closing = html.indexOf(">", at + 2);
      next = closing === -1 ? -1 : closing + 1;
    } else if (opened !== undefined) {
      if (opened === "script") return `${html.slice(0, at)}${addition}\n${html.slice(at)}`;
      next = endOfTag(html, at + 1 + opened.length);
      if (next !== -1 && NO_SCRIPT_INSIDE.has(opened) && html[next - 2] !== "/") {
        const closing = new RegExp(`</${opened}(?=[\\s/>])`, "gi");
        closing.lastIndex = next;
        next = closing.exec(html)?.index ?? -1;
      }
    }
    // What was opened and never closed holds the rest of the document.
    at = next === -1 ? -1 : html.indexOf("<", next);
  }
  return undefined;
}

/**
 * The author's document, with the bootstrap added, and the guard that takes away what the policy cannot limit
 * (`frame-egress-guard.ts`) in front of everything.
 *
 * Inserted before `</body>` when there is one, and appended otherwise — a widget whose markup is a bare fragment
 * still gets a bridge, because "your HTML was not well-formed" is not a reason for the bridge to be missing without
 * anything saying so.
 */
export function widgetDocument(input: WidgetDocumentInput): string {
  const runtimeUrl = input.runtimeUrl ?? "/widget-runtime.js";
  const bootstrap = [
    `<script type="module" nonce="${input.nonce}">`,
    /*
     * Only the host is listened to. The frame's parent is the one window that mounted it; a message from anywhere else —
     * a window the widget opened, or the widget posting to itself — is not the host speaking, whatever it claims.
     */
    'const fromHost = (event) => event.source === window.parent;',
    /*
     * What the host says before the runtime exists is buffered here, synchronously, in the order it arrived.
     *
     * The runtime starts listening when it is created, and it is created inside the dynamic import below — which
     * resolves after the document's `load`. The host posts `init` on `load`, and whatever it has to say next right
     * behind it (which of the widget's service-backed actions can run, for one), so those messages can arrive before
     * there is anything to receive them. Keeping only `init` left the frame initialized but never told the rest: a
     * widget whose service was already running kept waiting to hear so. The buffer is bounded because a host that
     * says more than this before the runtime loads is not one to keep up with.
     */
    "const pending = [];",
    "const buffer = (event) => {",
    '  if (fromHost(event) && event.data !== null && typeof event.data === "object" && pending.length < 64) pending.push(event.data);',
    "};",
    'window.addEventListener("message", buffer);',
    /*
     * The endpoint is the widget's own window for listening and its parent for sending, and the split is not a
     * detail: a sandboxed frame has an opaque origin, so `window.parent` is cross-origin and only `postMessage` may be
     * called on it. Passing `window.parent` as the whole endpoint — which this did — throws a SecurityError on
     * `addEventListener` before the runtime exists, and the frame then sits there looking healthy with no bridge.
     *
     * The buffered messages are handed to the runtime's listener the moment it registers, in the same task: nothing
     * the host sends later can be read before them, so `init` is always the first thing the runtime reads.
     */
    "const listening = new Map();",
    "const endpoint = {",
    '  postMessage: (message) => window.parent.postMessage(message, "*"),',
    "  addEventListener: (type, listener) => {",
    "    const filtered = (event) => {",
    "      if (fromHost(event)) listener(event);",
    "    };",
    "    listening.set(listener, filtered);",
    "    window.addEventListener(type, filtered);",
    '    if (type !== "message") return;',
    '    window.removeEventListener("message", buffer);',
    "    for (const data of pending.splice(0)) listener({ data, source: window.parent });",
    "  },",
    "  removeEventListener: (type, listener) => {",
    "    window.removeEventListener(type, listening.get(listener) ?? listener);",
    "    listening.delete(listener);",
    "  },",
    "};",
    /*
     * A **dynamic** import, and that word is the whole fix.
     *
     * A static `import` at the top of a module is fetched before any of the module runs, so when that fetch fails —
     * and from an opaque-origin frame every fetch is cross-origin — the module never executes at all and nothing says
     * why. The frame sat there with no bridge and no error, which is indistinguishable from a widget that has not
     * loaded yet. This catches the failure and puts the reason on the page, because "the bridge did not start" is
     * something the person looking at it can act on and something a test can see.
     */
    `void import(${JSON.stringify(runtimeUrl)})`,
    "  .then(({ createWidgetRuntime }) => {",
    "    try {",
    "const runtime = createWidgetRuntime({",
    "  endpoint,",
    "  // Surfaced rather than swallowed: a message the codec refused is the difference between a widget that is",
    "  // quiet and a widget whose messages are not arriving.",
    '  onRejected: (rejection) => window.dispatchEvent(new CustomEvent("clarkcant:rejected", { detail: rejection })),',
    "});",
    "window.clarkcantWidget = runtime;",
    "    } catch (error) {",
    "      window.__clarkcantBridgeError = String(error && error.message ? error.message : error);",
    "      window.__clarkcantScriptFailed?.(window.__clarkcantBridgeError);",
    "    }",
    "  })",
    "  .catch((error) => {",
    "    window.__clarkcantBridgeError = String(error && error.message ? error.message : error);",
    "    window.__clarkcantScriptFailed?.(window.__clarkcantBridgeError);",
    "  });",
    "</script>",
  ].join("\n");

  const failures = widgetFailureScript(input.nonce);
  const watched = beforeFirstScript(input.html, failures);
  const html = watched ?? input.html;
  const added = watched === undefined ? `${failures}\n${bootstrap}` : bootstrap;
  const closing = html.lastIndexOf("</body>");
  const assembled = closing === -1 ? `${html}\n${added}\n` : `${html.slice(0, closing)}${added}\n${html.slice(closing)}`;
  return guardedDocument(assembled, ` nonce="${input.nonce}" data-frame-guard`);
}
