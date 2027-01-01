import { type MessageBlock, messageBlocksAsText } from "@clarkcant/contracts";

import type { GatewayResponse } from "./http.ts";

/**
 * What an MCP client can read without calling a tool: conversation transcripts, the files the artifact library holds,
 * and what Clark remembers. Read-only, and each one is a GET on a route the gateway already serves with the caller's
 * own credential, so a resource shows nothing HTTP would not.
 */

export type McpCall = (method: string, path: string, body?: unknown, query?: Record<string, string>) => Promise<GatewayResponse>;

/** The largest file sent inside a `resources/read` answer. A bigger one is read over HTTP, at the route the error names. */
export const MCP_RESOURCE_MAX_BYTES = 256 * 1024;

const SCHEME = "clarkcant://";

export const MCP_RESOURCE_TEMPLATES = [
  { uriTemplate: `${SCHEME}conversations/{conversationId}`, name: "Conversation transcript", mimeType: "text/markdown" },
  { uriTemplate: `${SCHEME}artifacts/{artifactId}`, name: "Artifact file" },
  { uriTemplate: `${SCHEME}attachments/{attachmentId}`, name: "Attached file" },
] as const;

export type ResourceResult = { ok: true; result: Record<string, unknown> } | { ok: false; code: number; message: string };

/** JSON-RPC code MCP gives for a resource that is not there. */
const RESOURCE_NOT_FOUND = -32002;

function failed(response: GatewayResponse): ResourceResult {
  const body = (response.body ?? {}) as { code?: string; message?: string };
  return {
    ok: false,
    code: response.status === 404 ? RESOURCE_NOT_FOUND : -32603,
    message: `${body.code ?? `HTTP_${String(response.status)}`}: ${body.message ?? "the node refused the request"}`,
  };
}

interface LibraryItem {
  title: string;
  target: { source: string; artifactId?: string; attachmentId?: string; mimeType?: string };
  sizeBytes?: number;
  updatedAt: string;
}

export async function listResources(call: McpCall): Promise<ResourceResult> {
  const conversations = await call("GET", "/conversations");
  if (conversations.status >= 400) return failed(conversations);
  const library = await call("GET", "/library");
  if (library.status >= 400) return failed(library);

  const talks = (conversations.body as { conversations?: { conversationId: string; title?: string }[] }).conversations ?? [];
  const items = (library.body as { items?: LibraryItem[] }).items ?? [];
  const files = items.flatMap((item) => {
    const { source, artifactId, attachmentId, mimeType } = item.target;
    const uri =
      source === "artifact" && artifactId !== undefined
        ? `${SCHEME}artifacts/${encodeURIComponent(artifactId)}`
        : source === "attachment" && attachmentId !== undefined
          ? `${SCHEME}attachments/${encodeURIComponent(attachmentId)}`
          : undefined;
    if (uri === undefined) return [];
    return [{ uri, name: item.title, ...(mimeType === undefined ? {} : { mimeType }), ...(item.sizeBytes === undefined ? {} : { size: item.sizeBytes }) }];
  });

  return {
    ok: true,
    result: {
      resources: [
        { uri: `${SCHEME}memory`, name: "What Clark remembers", mimeType: "application/json" },
        ...talks.map((talk) => ({
          uri: `${SCHEME}conversations/${encodeURIComponent(talk.conversationId)}`,
          name: talk.title ?? talk.conversationId,
          mimeType: "text/markdown",
        })),
        ...files,
      ],
    },
  };
}

export async function readResource(call: McpCall, uri: string): Promise<ResourceResult> {
  const notFound: ResourceResult = { ok: false, code: RESOURCE_NOT_FOUND, message: `no such resource: ${uri}` };
  if (!uri.startsWith(SCHEME)) return notFound;
  const [kind, raw, ...rest] = uri.slice(SCHEME.length).split("/");
  if (rest.length > 0) return notFound;

  if (kind === "memory" && raw === undefined) {
    const read = await call("GET", "/memory");
    if (read.status >= 400) return failed(read);
    return { ok: true, result: { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(read.body, null, 2) }] } };
  }

  if (raw === undefined || raw === "") return notFound;
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return notFound;
  }

  if (kind === "conversations") {
    const read = await call("GET", `/conversations/${encodeURIComponent(id)}/timeline`, undefined, { window: "latest" });
    if (read.status >= 400) return failed(read);
    const page = read.body as { messages?: { role?: string; blocks?: MessageBlock[] }[]; window?: { hasOlder?: boolean } };
    const text = (page.messages ?? [])
      .map((message) => `**${message.role ?? "message"}**: ${messageBlocksAsText(message.blocks ?? [])}`)
      .join("\n\n");
    // Said in the text itself: a resource has nowhere else to say that this is only the newest part.
    const note = page.window?.hasOlder === true ? "_Only the newest messages. Use read_conversation or the timeline route for earlier ones._\n\n" : "";
    return { ok: true, result: { contents: [{ uri, mimeType: "text/markdown", text: `${note}${text}` }] } };
  }

  if (kind === "artifacts" || kind === "attachments") {
    const path = `/${kind}/${encodeURIComponent(id)}/content`;
    const read = await call("GET", path);
    if (read.status >= 400) return failed(read);
    if (read.binary === undefined) return notFound;
    const { bytes, contentType } = read.binary;
    if (bytes.byteLength > MCP_RESOURCE_MAX_BYTES) {
      return { ok: false, code: -32603, message: `this file is ${String(bytes.byteLength)} bytes; read it over HTTP at GET ${path}` };
    }
    const textual = contentType.startsWith("text/") || contentType === "application/json";
    return {
      ok: true,
      result: {
        contents: [
          { uri, mimeType: contentType, ...(textual ? { text: Buffer.from(bytes).toString("utf8") } : { blob: Buffer.from(bytes).toString("base64") }) },
        ],
      },
    };
  }

  return notFound;
}
