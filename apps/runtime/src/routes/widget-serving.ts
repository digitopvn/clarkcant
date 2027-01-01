import { randomUUID } from "node:crypto";
import { join } from "node:path";

import type { DirectoryEntry } from "@clarkcant/contracts";
import {
  activeGenerations,
  installedDirectoryEntries,
  installedSource,
  notInstalledAsListedMessage,
  readPackage,
  readPackageFile,
  resolveFrameAncestors,
  widgetDocument,
  widgetDocumentPolicy,
  withInstalledBuiltIns,
} from "@clarkcant/core";
import type { Database } from "@clarkcant/storage";

import { type GatewayRequest, type GatewayResponse, fail } from "./http.ts";
import { serveMcpAppDocument } from "../application/mcp-app.ts";
import { readNodeDirectory } from "../application/widget-dev-store.ts";
import type { ServiceHost } from "../service-host.ts";

/**
 * A package's files, reached through a frame grant.
 *
 * The same files as the package routes and the same injection, reached by a path that carries the grant:
 * everything the document then loads inherits it, and the grant names the one package it may read, so this is not
 * a way to browse what is installed. That is why the grant is a parameter rather than something this module looks
 * up — the gateway verifies it before the token check, and this only serves what the verified grant names.
 */
export interface WidgetServingRouteDeps {
  request: GatewayRequest;
  segments: string[];
  /** The grant that was presented and verified, or `undefined` when none was. */
  grant: { instanceId: string; packageId: string; version: string } | undefined;
  /** Where an MCP app's document comes from: the running service of the package that answered the call. */
  serviceHost?: ServiceHost | undefined;
  /** Where the node keeps what it installed: a local package is served from the snapshot its generation records. */
  runtime: { db: Database; identity: { nodeId: string }; dataDir: string };
}

/** Whether the answer is shown to a person: the frame's own document, rather than a script or a file it loads. */
function asksForPage(request: GatewayRequest, path: string): boolean {
  const destination = request.headers["sec-fetch-dest"];
  if (destination !== undefined) return destination === "iframe" || destination === "document";
  return /\.html?$/i.test(path);
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => `&#${String(character.charCodeAt(0))};`);

/**
 * What a frame shows when the package does not hold its page. The frame is where the person looks, and a JSON error
 * there says nothing they can act on, so it says what happened, what is kept and what to do, in both languages.
 */
function missingPage(path: string): GatewayResponse {
  const configured = resolveFrameAncestors(process.env["CC_APP_ORIGIN"]);
  const file = `<code>${escapeHtml(path)}</code>`;
  const page = `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Widget thiếu tệp / Widget file missing</title>
    <style>
      :root { color-scheme: light dark; }
      body { margin: 0; padding: 12px; font: 14px/1.5 system-ui, sans-serif; background: #fff; color: #18181b; overflow-wrap: anywhere; }
      @media (prefers-color-scheme: dark) { body { background: #1f1f23; color: #f4f4f5; } }
      p { margin: 0 0 8px; }
    </style>
  </head>
  <body>
    <p><strong>Widget này không mở được vì gói của nó thiếu tệp ${file}.</strong></p>
    <p>Dữ liệu đã lưu vẫn còn. Hãy cài một phiên bản khác của gói, hoặc báo cho tác giả gói.</p>
    <div lang="en">
      <p><strong>This widget cannot open: its package is missing the file ${file}.</strong></p>
      <p>What was saved is kept. Install another version of the package, or tell its author.</p>
    </div>
  </body>
</html>
`;
  return {
    status: 404,
    body: null,
    binary: {
      bytes: Buffer.from(page, "utf8"),
      contentType: "text/html; charset=utf-8",
      // Not kept, so a repaired package is seen at the next load.
      cache: "no-store",
      headers: {
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; sandbox; frame-ancestors ${configured.ok ? configured.sources : "'self'"}`,
      },
    },
  };
}

/**
 * The frame family. `undefined` means the request is not one of these routes.
 */
export function handleWidgetServingRoutes(deps: WidgetServingRouteDeps): GatewayResponse | undefined {
  const { request, segments } = deps;
  const { grant } = deps;
  if (grant === undefined) return undefined;
  if (!(request.method === "GET" && segments.length >= 3 && segments[0] === "frame")) return undefined;

  // An MCP app view reads its server's app document, never the package's files, so it is answered before the directory.
  const ancestors = resolveFrameAncestors(process.env["CC_APP_ORIGIN"]);
  const appDocument = serveMcpAppDocument({
    db: deps.runtime.db,
    serviceHost: deps.serviceHost,
    grant,
    path: segments.slice(2).join("/"),
    frameAncestors: ancestors.ok ? ancestors.sources : "'self'",
  });
  if (appDocument !== undefined) return appDocument;

  const generations = activeGenerations({ db: deps.runtime.db, nodeId: deps.runtime.identity.nodeId });
  const cacheRoot = join(deps.runtime.dataDir, "package-cache");
  // A built-in is served from the copy it runs, whatever is listed for it now.
  const index = withInstalledBuiltIns(readNodeDirectory(deps.runtime.dataDir), generations, cacheRoot);
  if (index.kind !== "configured") {
    return fail(409, index.kind === "not-configured" ? "NO_DIRECTORY" : "DIRECTORY_UNREADABLE", index.reason);
  }
  /*
   * A local package an active generation installed is served from that generation's snapshot, never from its path. A
   * listing that no longer names what that generation installed is withheld rather than read from the path, and is
   * refused the way the files route refuses it.
   */
  const installed = installedDirectoryEntries(index.entries, generations, cacheRoot);
  const names = (candidate: DirectoryEntry) => candidate.packageId === grant.packageId && candidate.version === grant.version;
  const entry = installed.entries.find(names);
  if (entry === undefined) {
    if (installed.withheld.some((held) => names(held.entry))) {
      return fail(409, "NOT_INSTALLED", notInstalledAsListedMessage(grant.packageId, grant.version));
    }
    return fail(404, "NOT_IN_DIRECTORY", "the package this grant names is no longer in the directory");
  }
  /*
   * A git or npm listing is served from the node's fetched copy, and only when that copy is what the active generation
   * installed. A local listing with a snapshot was resolved above; one installed without a snapshot is checked too.
   */
  let served = entry;
  const localPath = entry.source.kind === "local" ? entry.source.path : undefined;
  const generation = generations.find((candidate) => candidate.packageId === entry.packageId || candidate.packageId === localPath);
  if (entry.source.kind !== "local" && generation === undefined) {
    return fail(409, "NOT_INSTALLED", `${grant.packageId}@${grant.version} is not installed on this node`);
  }
  if (generation !== undefined && generation.snapshotDigest === undefined) {
    const source = installedSource(entry, cacheRoot, generation);
    if (source === undefined) return fail(409, "NOT_INSTALLED", notInstalledAsListedMessage(grant.packageId, grant.version));
    served = { ...entry, source };
  }
  const relativePath = segments.slice(2).join("/");
  const file = readPackageFile({ entry: served, relativePath });
  if (!file.ok) {
    if (file.code === "FILE_NOT_FOUND" && asksForPage(request, relativePath)) return missingPage(relativePath);
    return fail(
      file.code === "FILE_NOT_FOUND" ? 404 : file.code === "FILE_OUTSIDE_PACKAGE" ? 403 : 409,
      file.code,
      file.message,
    );
  }
  if (file.contentType.startsWith("text/html")) {
    // Checked at startup too; this refuses to serve if the variable was changed to something invalid since.
    const frameAncestors = resolveFrameAncestors(process.env["CC_APP_ORIGIN"]);
    if (!frameAncestors.ok) {
      return fail(500, frameAncestors.code, frameAncestors.message);
    }
    const nonce = randomUUID().replaceAll("-", "");
    // Same rule as the bearer-authenticated package route: `connect-src` reflects what this package's own
    // manifest declared, not the frame grant's request. `readPackageFile` above only succeeds for a
    // `kind: "local"` entry, so `served.source` is a local source by the time this line runs.
    const allowedOrigins =
      served.source.kind === "local" ? (readPackage(served.source.path).manifest.permissions?.networkOrigins ?? []) : [];
    const document = widgetDocument({
      html: file.bytes.toString("utf8"),
      nonce,
      allowedOrigins,
    });
    return {
      status: 200,
      body: null,
      binary: {
        bytes: Buffer.from(document, "utf8"),
        contentType: file.contentType,
        headers: {
          "content-security-policy": widgetDocumentPolicy({ frameAncestors: frameAncestors.sources, nonce, allowedOrigins }),
        },
      },
    };
  }
  return { status: 200, body: null, binary: { bytes: file.bytes, contentType: file.contentType } };
}
