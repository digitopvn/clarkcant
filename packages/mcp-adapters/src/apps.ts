/**
 * The MCP Apps extension (`io.modelcontextprotocol/ui`, specification 2026-01-26): what a server's words about its UI
 * come to on this node.
 *
 * Everything read here is the server's own, so it is untrusted. This module only parses and bounds it. Which domains an
 * app may really reach, which tools it may call and where its HTML runs are the host's decisions, made elsewhere.
 */

/** The extension a host advertises, and the content type of an app document. */
export const MCP_UI_EXTENSION_ID = "io.modelcontextprotocol/ui";
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";
/** The largest app document kept. One bigger than this is not shown, and the tool still works. */
export const MCP_APP_MAX_HTML_BYTES = 2 * 1024 * 1024;
/**
 * The longest `resources/read` answer taken for an app document: the largest document with every character written as a
 * `\uXXXX` escape, plus the envelope around it.
 */
export const MCP_APP_MAX_MESSAGE_CHARS = MCP_APP_MAX_HTML_BYTES * 6 + 64 * 1024;
const MAX_URI_CHARS = 512;
const MAX_DOMAINS_PER_LIST = 16;
const MAX_DOMAIN_CHARS = 300;

/** Who a tool is for: the model (`tools/list` as the agent sees it), the app (`tools/call` from its view), or both. */
export type McpToolVisibility = "model" | "app";

export interface McpToolUi {
  /** The `ui://` resource that draws this tool's results, when it names one. */
  resourceUri?: string;
  visibility: readonly McpToolVisibility[];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/**
 * The part of a tool's `_meta` this node keeps: its UI entry, in the current shape or the deprecated flat key. Nothing
 * else a server puts there travels further.
 */
export function toolUiMeta(meta: unknown): Record<string, unknown> | undefined {
  const source = record(meta);
  if (source === undefined) return undefined;
  const kept = Object.fromEntries(["ui", "ui/resourceUri"].flatMap((key) => (key in source ? [[key, source[key]]] : [])));
  return Object.keys(kept).length === 0 ? undefined : kept;
}

function uiResourceUri(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_URI_CHARS) return undefined;
  if (!value.startsWith("ui://") || /[\s\p{Cc}]/u.test(value)) return undefined;
  return value;
}

/**
 * A tool's `_meta.ui`.
 *
 * Absent visibility means both, as the specification says. A visibility that is not a list keeps the tool for the model
 * and gives the app nothing, and a name this node does not know in a list grants nothing.
 */
export function mcpToolUi(tool: { _meta?: unknown }): McpToolUi {
  const meta = record(tool._meta);
  const ui = record(meta?.["ui"]);
  // The flat key is the specification's deprecated spelling, still sent by servers built before `_meta.ui`.
  const resourceUri = uiResourceUri(ui?.["resourceUri"] ?? meta?.["ui/resourceUri"]);
  const declared = ui?.["visibility"];
  const visibility: McpToolVisibility[] =
    declared === undefined
      ? ["model", "app"]
      : Array.isArray(declared)
        ? (["model", "app"] as const).filter((name) => declared.includes(name))
        : ["model"];
  return { ...(resourceUri === undefined ? {} : { resourceUri }), visibility };
}

export interface McpAppResource {
  uri: string;
  html: string;
  /** The origins the resource asks for, as written. Nothing here is granted: the host narrows them. */
  csp: { connectDomains: string[]; resourceDomains: string[] };
  /** Requests the resource makes that this node never grants, by the name the specification gives them. */
  refused: string[];
  prefersBorder?: boolean;
}

function domainList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string" && entry.length > 0 && entry.length <= MAX_DOMAIN_CHARS)
    .slice(0, MAX_DOMAINS_PER_LIST);
}

function contentText(content: Record<string, unknown>): string | undefined {
  if (typeof content["text"] === "string") return content["text"];
  const blob = content["blob"];
  if (typeof blob !== "string" || blob.length > Math.ceil(MCP_APP_MAX_HTML_BYTES / 3) * 4) return undefined;
  const bytes = Buffer.from(blob, "base64");
  if (bytes.toString("base64") !== blob) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Read one app document out of a `resources/read` result, or say why it cannot be shown. */
export function readMcpAppResource(result: unknown, uri: string): { ok: true; resource: McpAppResource } | { ok: false; reason: string } {
  const contents = record(result)?.["contents"];
  if (!Array.isArray(contents)) return { ok: false, reason: `reading ${uri} returned no contents` };
  const content = contents.map(record).find((entry) => entry?.["uri"] === uri);
  if (content === undefined) return { ok: false, reason: `reading ${uri} returned no content for that URI` };
  if (content["mimeType"] !== MCP_APP_MIME_TYPE) {
    return { ok: false, reason: `${uri} is not served as ${MCP_APP_MIME_TYPE}` };
  }
  const html = contentText(content);
  if (html === undefined || html === "") return { ok: false, reason: `${uri} has no readable HTML` };
  if (Buffer.byteLength(html, "utf8") > MCP_APP_MAX_HTML_BYTES) {
    return { ok: false, reason: `${uri} is larger than ${String(MCP_APP_MAX_HTML_BYTES / (1024 * 1024))} MB` };
  }
  const ui = record(record(content["_meta"])?.["ui"]);
  const csp = record(ui?.["csp"]);
  const refused: string[] = [];
  if (domainList(csp?.["frameDomains"]).length > 0) refused.push("frameDomains");
  if (domainList(csp?.["baseUriDomains"]).length > 0) refused.push("baseUriDomains");
  for (const name of Object.keys(record(ui?.["permissions"]) ?? {}).slice(0, 8)) refused.push(`permissions.${name.slice(0, 40)}`);
  if (ui?.["domain"] !== undefined) refused.push("domain");
  return {
    ok: true,
    resource: {
      uri,
      html,
      csp: { connectDomains: domainList(csp?.["connectDomains"]), resourceDomains: domainList(csp?.["resourceDomains"]) },
      refused,
      ...(typeof ui?.["prefersBorder"] === "boolean" ? { prefersBorder: ui["prefersBorder"] } : {}),
    },
  };
}
