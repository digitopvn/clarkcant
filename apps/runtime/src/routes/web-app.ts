import { existsSync, readFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";

import { type GatewayRequest, type GatewayResponse, fail } from "./http.ts";

/**
 * The node's own web build: the page a browser opens, and the scripts it and a widget's frame load.
 *
 * Unauthenticated on purpose. This is the app's own build output, the same public code any browser fetches to load the
 * app; it holds nothing about this node or its owner, and a page that is not signed in is what shows the sign-in form.
 * A frame's scripts come from here for the same reason, and because a sandboxed frame cannot present a token.
 *
 * Only named files and the build's hashed `assets/` are served, and each path is resolved and checked to be inside the
 * build, so this is not a way to read anything else.
 */
const PAGE = new Set(["/", "/index.html"]);
const FILES = new Set(["/favicon.svg", "/theme-init.js", "/widget-runtime.js"]);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

/**
 * On the page only. Nothing may frame it, so no other site can lay its own surface over a signed-in one; and it names
 * itself to nobody it links to. What it may load is the page's own policy, which is part of the build.
 */
const PAGE_HEADERS = {
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function webBuild(): string | undefined {
  const configured = process.env["CC_WEB_DIST"];
  return configured === undefined || configured === "" ? undefined : resolve(configured);
}

/** Whether there is a page here for a sign-in link to open. */
export function servesWebApp(): boolean {
  const root = webBuild();
  return root !== undefined && existsSync(join(root, "index.html"));
}

export function handleWebAppRoute(request: GatewayRequest): GatewayResponse | undefined {
  const { path } = request;
  if (request.method !== "GET" || !(PAGE.has(path) || FILES.has(path) || path.startsWith("/assets/"))) return undefined;

  const root = webBuild();
  if (root === undefined) {
    return fail(503, "NO_WEB_BUILD", "this node was not told where its web build is, so it cannot serve the page or a widget runtime");
  }
  const candidate = resolve(join(root, PAGE.has(path) ? "index.html" : path.slice(1)));
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    return fail(403, "FILE_OUTSIDE_PACKAGE", "that path is outside the node's web build");
  }
  try {
    return {
      status: 200,
      body: null,
      binary: {
        bytes: readFileSync(candidate),
        contentType: TYPES[extname(candidate)] ?? "application/octet-stream",
        cache: "no-store",
        headers: PAGE.has(path) ? PAGE_HEADERS : { "x-content-type-options": "nosniff" },
      },
    };
  } catch {
    return fail(404, "FILE_NOT_FOUND", "this node's web build has no such file");
  }
}
