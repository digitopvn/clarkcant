import { getCapability, captureSnapshot, createInstance, getActionBinding, getInstance, mcpAppDocumentPolicy, mcpAppProxyDocument, mintFrameGrant, saveActionBindingWithinTransaction } from "@clarkcant/core";
import {
  type ActionBinding,
  type CapabilityRef,
  type MessageBlock,
  nowInstant,
  principalIdSchema,
  type WidgetDefinition,
  type WidgetInstance,
  widgetDefinitionSchema,
} from "@clarkcant/contracts";
import { getMcpAppView, insertMcpAppView, type McpAppViewRow, transaction } from "@clarkcant/storage";
import { z } from "zod";

import type { GatewayResponse } from "../routes/http.ts";
import type { NodeServices } from "../services.ts";
import type { ServiceApp } from "../service-host.ts";
import { bindingUsesPress, compileWidgetAction } from "./action-bindings.ts";

/**
 * MCP Apps: a package service's tool result, drawn by the UI its MCP server names.
 *
 * A view is placed in the conversation when a tool with an app finishes. It is a widget instance of one host definition,
 * with a row in `mcp_app_views` that says which tool it came from and what it was given. Its HTML is served by the node
 * from the running service, in the sandbox `packages/core/src/mcp-app-document.ts` builds, and only while the package
 * generation that answered the call is still the running one.
 *
 * A call the app makes is a press of an action binding the node compiled when it placed the view, one per tool of the
 * same service the app may call. So it goes through the same gate as a widget button: owner, revision, binding digest,
 * rate limit, input schema, execution policy, approval card and effect ledger. The app cannot name anything else.
 */

export const MCP_APP_DEFINITION_ID = "clarkcant.mcp-app";
/** The path, under a frame grant, that serves an app view's document. */
export const MCP_APP_FRAME_PATH = "mcp-app";

const MCP_APP_DEFINITION: WidgetDefinition = widgetDefinitionSchema.parse({
  id: MCP_APP_DEFINITION_ID,
  version: "1.0.0",
  renderer: "mcp-app",
  propsSchema: {
    type: "object",
    properties: { title: { type: "string", maxLength: 200 } },
    required: ["title"],
    additionalProperties: false,
  },
  eventSchemas: {},
  semanticDescription: "A tool result drawn by the tool's own MCP app.",
  requestedCapabilities: [],
  sizing: { compact: false, expanded: true },
  textFallback: "This result is drawn by the tool's own view.",
  effectCategories: [],
  datasetRefs: [],
});

/** How many of a service's tools one view can call. */
const MAX_APP_TOOLS = 32;
const MAX_TOOL_FIELDS = 32;
/** Arguments larger than this are not kept for a view; the result is still answered in text. */
const MAX_ARGS_CHARS = 64 * 1024;

const viewDataSchema = z.strictObject({
  version: z.string().min(1).max(80),
  tool: z.strictObject({
    name: z.string().min(1).max(200),
    description: z.string().max(4000).optional(),
    inputSchema: z.record(z.string(), z.unknown()),
  }),
  args: z.record(z.string(), z.unknown()),
  result: z.strictObject({
    content: z.array(z.strictObject({ type: z.literal("text"), text: z.string() })).max(4),
    structuredContent: z.record(z.string(), z.unknown()).optional(),
  }),
  tools: z.array(z.strictObject({ name: z.string().min(1).max(200), actionBindingId: z.string().min(1).max(128) })).max(MAX_APP_TOOLS),
});
type McpAppViewData = z.infer<typeof viewDataSchema>;

function viewData(row: McpAppViewRow): McpAppViewData | undefined {
  try {
    const parsed = viewDataSchema.safeParse(JSON.parse(row.document));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

type PlaceServices = Pick<NodeServices, "runtime" | "conductor" | "serviceHost">;

export interface McpAppCall {
  conversationId: string;
  /** The message the view's block is part of. */
  messageId: string;
  ref: string;
  args: Record<string, unknown>;
  /** The result text the caller was handed, already bounded by the node. */
  output: string;
  structuredContent?: Record<string, unknown>;
}

export interface McpAppPlacement {
  block: Extract<MessageBlock, { type: "surface" }>;
  instanceId: string;
}

/** Compile one binding per tool the app may call. A tool a press cannot carry is left out, and said in the log. */
function compileAppTools(
  services: PlaceServices,
  app: ServiceApp,
  definitionRef: WidgetInstance["definitionRef"],
): { name: string; bindTo: (instanceId: string) => ActionBinding }[] {
  const node = { db: services.runtime.db, nodeId: services.runtime.identity.nodeId };
  const deps = { ...node, serviceHost: services.serviceHost, now: () => nowInstant() as string, newId: services.conductor.newId };
  const compiled: { name: string; bindTo: (instanceId: string) => ActionBinding }[] = [];
  for (const offered of app.appTools) {
    if (compiled.length >= MAX_APP_TOOLS) break;
    if (compiled.some((entry) => entry.name === offered.tool.name)) continue;
    // A job reports through a widget, and a file input needs a widget's file grant: neither exists for an app view.
    if (services.serviceHost?.execution?.(offered.ref)?.kind === "job" || services.serviceHost?.inputArtifacts?.(offered.ref) !== undefined) {
      continue;
    }
    const keys = Object.keys((offered.tool.inputSchema["properties"] ?? {}) as Record<string, unknown>);
    if (keys.length > MAX_TOOL_FIELDS || keys.some((key) => key === "" || key.length > 160)) continue;
    const summary = getCapability(node, offered.ref, node.nodeId)?.summary ?? offered.tool.name;
    const result = compileWidgetAction(deps, {
      definitionRef,
      label: summary.slice(0, 200),
      action: { kind: "invoke", capabilityRef: offered.ref, args: {} },
      // The app sends the arguments; the capability's own schema is what every call is checked against.
      carries: { source: "user-input", noun: "app", keys, schema: (_keys, capabilitySchema) => capabilitySchema ?? { type: "object" } },
      ownerPrincipalId: services.runtime.identity.ownerPrincipalId,
      widgetGeneration: app.generationId,
      appView: true,
    });
    if (result.ok) compiled.push({ name: offered.tool.name, bindTo: result.bindTo });
    else process.stderr.write(`mcp app: ${offered.ref} cannot be called from the app: ${result.message.slice(0, 300)}\n`);
  }
  return compiled;
}

/**
 * Keep a finished call as an app view, or answer undefined when its tool has no app (or its arguments are too large to
 * keep). The caller puts the block in the message named; the result's text is already in the conversation either way.
 */
export function placeMcpAppView(services: PlaceServices, call: McpAppCall): McpAppPlacement | undefined {
  const app = services.serviceHost?.app?.(call.ref as CapabilityRef);
  if (app === undefined || JSON.stringify(call.args).length > MAX_ARGS_CHARS) return undefined;
  const node = { db: services.runtime.db, nodeId: services.runtime.identity.nodeId };
  const definitionRef = { id: MCP_APP_DEFINITION.id, version: MCP_APP_DEFINITION.version, packageDigest: app.generationDigest };
  const compiled = compileAppTools(services, app, definitionRef);
  const title = (getCapability(node, app.ref, node.nodeId)?.summary ?? app.tool.name).slice(0, 200);
  const data: Omit<McpAppViewData, "tools"> = {
    version: app.version,
    tool: {
      name: app.tool.name,
      ...(app.tool.description === undefined ? {} : { description: app.tool.description }),
      inputSchema: app.tool.inputSchema,
    },
    args: call.args,
    result: {
      content: [{ type: "text", text: call.output }],
      ...(call.structuredContent === undefined ? {} : { structuredContent: call.structuredContent }),
    },
  };
  const textAlternative = `${title}: ${call.output}`.slice(0, 4000);
  return transaction(services.runtime.db, () => {
    const created = createInstance(services.conductor, {
      definition: MCP_APP_DEFINITION,
      packageDigest: app.generationDigest,
      ownerPrincipalId: principalIdSchema.parse(services.runtime.identity.ownerPrincipalId),
      props: { title },
    });
    const tools = compiled.map((entry) => {
      const binding = entry.bindTo(created.instanceId);
      saveActionBindingWithinTransaction(services.conductor, binding);
      return { name: entry.name, actionBindingId: binding.actionBindingId };
    });
    insertMcpAppView(services.runtime.db, {
      instanceId: created.instanceId,
      packageId: app.packageId,
      generationId: app.generationId,
      capabilityRef: app.ref,
      document: JSON.stringify(viewDataSchema.parse({ ...data, tools })),
    });
    const snapshot = captureSnapshot(services.conductor, {
      messageId: call.messageId,
      instance: getInstance(services.conductor, created.instanceId) ?? created,
      textAlternative,
      presentationRef: `mcp-app:${app.ref}`,
    });
    return {
      block: { type: "surface" as const, definitionRef: { id: MCP_APP_DEFINITION.id, version: MCP_APP_DEFINITION.version }, snapshot },
      instanceId: created.instanceId,
    };
  });
}

/** The running app a view shows, only while the generation that answered its call still serves it. */
function runningApp(serviceHost: NodeServices["serviceHost"], row: McpAppViewRow): ServiceApp | undefined {
  const app = serviceHost?.app?.(row.capabilityRef as CapabilityRef);
  return app !== undefined && app.packageId === row.packageId && app.generationId === row.generationId ? app : undefined;
}

/** The live read of an app view, or undefined when the instance is not one. */
export function resolveLiveMcpApp(
  services: Pick<NodeServices, "runtime" | "conductor" | "serviceHost">,
  instance: WidgetInstance,
  grantLifetimeMs: number,
): Record<string, unknown> | undefined {
  const row = getMcpAppView(services.runtime.db, instance.instanceId);
  if (row === undefined) return undefined;
  const data = viewData(row);
  const app = data === undefined ? undefined : runningApp(services.serviceHost, row);
  const title = typeof instance.props["title"] === "string" ? instance.props["title"] : "";
  const base = {
    kind: "mcp-app" as const,
    instanceId: instance.instanceId,
    revision: instance.revision,
    title,
    textFallback: data?.result.content.map((part) => part.text).join("\n").slice(0, 4000) || title,
    // Whose app this is, drawn by the host beside it: the app cannot draw it, so it cannot claim to be another.
    package: {
      id: row.packageId,
      ...(data === undefined ? {} : { version: data.version }),
      ...(app === undefined ? {} : { name: app.packageName.slice(0, 200) }),
      ...(app?.source === undefined ? {} : { source: app.source.slice(0, 300) }),
    },
  };
  if (data === undefined || app === undefined) return { ...base, frame: null };
  const tools = data.tools.flatMap((tool) => {
    const binding = getActionBinding(services.conductor, tool.actionBindingId);
    if (binding === undefined) return [];
    return [{ name: tool.name, actionBindingId: tool.actionBindingId, bindingDigest: binding.bindingDigest, usesPress: bindingUsesPress(binding) }];
  });
  return {
    ...base,
    frame: {
      url: `/frame/${mintFrameGrant({
        instanceId: instance.instanceId,
        packageId: row.packageId,
        version: data.version,
        secret: services.runtime.identity.localToken,
        expiresAtMs: Date.parse(nowInstant()) + grantLifetimeMs,
      })}/${MCP_APP_FRAME_PATH}`,
      urlExpiresInMs: grantLifetimeMs,
      // Equal across reads while the code is the same, so a re-read does not remount a running app.
      document: `mcp-app:${row.generationId}:${row.capabilityRef}`,
    },
    app: {
      tool: data.tool,
      args: data.args,
      result: data.result,
      csp: app.csp,
      ...(app.resource.prefersBorder === undefined ? {} : { prefersBorder: app.resource.prefersBorder }),
    },
    tools,
  };
}

function page(status: number, text: string, frameAncestors: string): GatewayResponse {
  return {
    status,
    body: null,
    binary: {
      bytes: Buffer.from(`<!doctype html><meta charset="utf-8"><p style="font:14px system-ui,sans-serif">${text}</p>`, "utf8"),
      contentType: "text/html; charset=utf-8",
      cache: "no-store",
      headers: {
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors ${frameAncestors}`,
      },
    },
  };
}

/**
 * Serve an app view under its frame grant, or answer undefined when the grant names no app view.
 *
 * A grant for an app view reads its own app document and nothing else: not the package's files, since the app is the
 * server's HTML and its grant is in its own address.
 */
export function serveMcpAppDocument(input: {
  db: NodeServices["runtime"]["db"];
  serviceHost: NodeServices["serviceHost"];
  grant: { instanceId: string; packageId: string };
  path: string;
  frameAncestors: string;
}): GatewayResponse | undefined {
  const row = getMcpAppView(input.db, input.grant.instanceId);
  if (row === undefined) return undefined;
  if (input.path !== MCP_APP_FRAME_PATH || input.grant.packageId !== row.packageId) {
    return page(404, "This address holds only the app of one result.", input.frameAncestors);
  }
  const app = runningApp(input.serviceHost, row);
  if (app === undefined) {
    return page(
      409,
      "Ứng dụng này không còn chạy; kết quả vẫn còn trong cuộc trò chuyện. / This app is no longer running; the result is still in the conversation.",
      input.frameAncestors,
    );
  }
  return {
    status: 200,
    body: null,
    binary: {
      bytes: Buffer.from(mcpAppProxyDocument(app.resource.html), "utf8"),
      contentType: "text/html; charset=utf-8",
      cache: "no-store",
      headers: {
        "content-security-policy": mcpAppDocumentPolicy({ frameAncestors: input.frameAncestors, ...app.csp }),
        "referrer-policy": "no-referrer",
        "permissions-policy": "camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()",
      },
    },
  };
}
