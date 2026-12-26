/**
 * The document an MCP app runs inside (MCP Apps, specification 2026-01-26).
 *
 * The node serves a small proxy page of its own, and the app's HTML runs in a second iframe inside it, loaded with
 * `srcdoc`. Both frames are `sandbox="allow-scripts"` without `allow-same-origin`, so each has an opaque origin of its
 * own: the app cannot read the proxy, the host page, cookies or storage. The policy below is sent as the proxy's header
 * and the `srcdoc` document inherits it.
 *
 * The extra frame is what keeps the app from leaving. `frame-src 'none'` in the proxy's policy refuses every navigation
 * of the inner frame, so an app cannot send what it was given anywhere by navigating itself; if it navigates anyway,
 * the proxy removes it. The specification asks a web host for a sandbox proxy with `allow-same-origin` on a separate
 * origin; this one gives the app no origin at all, which is stricter, and costs an app `localStorage` and cookies.
 *
 * The proxy only relays `postMessage` between the host page and the app. It decides nothing about what a message asks:
 * the host does (`packages/widget-host/src/mcp-app-session.ts`).
 */

import { MCP_APP_LEFT_METHOD, MCP_APP_MESSAGE_MAX_CHARS, networkOriginProblem } from "@clarkcant/contracts";

import { guardedDocument } from "./frame-egress-guard.ts";

export interface McpAppDocumentPolicyInput {
  /** `frame-ancestors` sources, from `resolveFrameAncestors`. */
  frameAncestors: string;
  connectDomains: readonly string[];
  resourceDomains: readonly string[];
}

/** The policy of the proxy page, which the app's document inherits. Returned so a test can read it. */
export function mcpAppDocumentPolicy(input: McpAppDocumentPolicyInput): string {
  // The second check at the place a value turns into policy: anything that is not a bare origin is left out.
  const resources = input.resourceDomains.filter((origin) => networkOriginProblem(origin) === undefined);
  const connections = input.connectDomains.filter((origin) => networkOriginProblem(origin) === undefined);
  const withResources = (sources: string): string => [sources, ...resources].join(" ");
  return [
    "default-src 'none'",
    // An app is one HTML file with its own inline script and style; all of it is equally untrusted.
    withResources("script-src 'unsafe-inline'"),
    withResources("style-src 'unsafe-inline'"),
    withResources("img-src data:"),
    withResources("media-src data:"),
    withResources("font-src data:"),
    connections.length === 0 ? "connect-src 'none'" : `connect-src ${connections.join(" ")}`,
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${input.frameAncestors}`,
    "sandbox allow-scripts",
  ].join("; ");
}

/** A script element's JSON must not be able to close the element, so every `<` is written as an escape. */
function scriptJson(value: string): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

/** The proxy page for one app document. */
export function mcpAppProxyDocument(html: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>MCP app</title>
<style>html,body{margin:0;padding:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;width:100%;height:100%;border:0;background:transparent}</style>
</head>
<body>
<script type="application/json" id="app-document">${scriptJson(guardedDocument(html))}</script>
<script>
(() => {
  "use strict";
  const limit = ${String(MCP_APP_MESSAGE_MAX_CHARS)};
  // What is left of the limit after counting a JSON value, or below zero: a clone can hold binary data that JSON writes
  // as an empty object, so only JSON values pass.
  const left = (value, budget, depth) => {
    if (typeof value === "string") return budget - value.length - 2;
    if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return budget - 1;
    if (typeof value !== "object" || depth > 64) return -1;
    if (Array.isArray(value)) {
      if (value.length > budget) return -1;
      for (const item of value) if ((budget = left(item, budget - 1, depth + 1)) < 0) return -1;
      return budget;
    }
    const tag = Object.prototype.toString.call(value);
    if (tag === "[object Date]") return budget - 26;
    if (tag !== "[object Object]") return -1;
    for (const [key, item] of Object.entries(value)) if ((budget = left(item, budget - key.length - 3, depth + 1)) < 0) return -1;
    return budget;
  };
  const host = window.parent;
  const source = document.getElementById("app-document");
  const html = JSON.parse(source.textContent);
  source.remove();
  // A srcdoc document takes its parent's address as its base address, and this page's address holds the frame grant.
  // The address is replaced before the app exists, so the app cannot read it.
  history.replaceState(null, "", "/");
  const app = document.createElement("iframe");
  app.setAttribute("sandbox", "allow-scripts");
  app.setAttribute("referrerpolicy", "no-referrer");
  app.setAttribute("title", "MCP app");
  let loads = 0;
  app.addEventListener("load", () => {
    loads += 1;
    if (loads < 2) return;
    app.remove();
    host.postMessage({ jsonrpc: "2.0", method: "${MCP_APP_LEFT_METHOD}", params: {} }, "*");
  });
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source === host) {
      if (app.contentWindow !== null) app.contentWindow.postMessage(data, "*");
      return;
    }
    if (event.source !== app.contentWindow || data === null || typeof data !== "object") return;
    if (typeof data.method === "string" && data.method.startsWith("ui/notifications/sandbox-")) return;
    if (left(data, limit, 0) < 0 || JSON.stringify(data).length > limit) {
      if (data.id !== undefined && typeof data.method === "string") {
        app.contentWindow.postMessage({ jsonrpc: "2.0", id: data.id, error: { code: -32600, message: "the message is too large or not JSON" } }, "*");
      }
      return;
    }
    host.postMessage(data, "*");
  });
  app.srcdoc = html;
  document.body.appendChild(app);
})();
</script>
</body>
</html>
`;
}
