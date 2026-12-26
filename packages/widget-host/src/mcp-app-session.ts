import { MCP_APP_LEFT_METHOD, MCP_APP_MESSAGE_MAX_CHARS, MCP_APP_PROTOCOL_VERSION } from "@clarkcant/contracts";

import { frameMessageSize } from "./frame-message-size.ts";

/**
 * The host end of one MCP app (MCP Apps, specification 2026-01-26), spoken as JSON-RPC over `postMessage`.
 *
 * The app's HTML is written by an MCP server and is not trusted. It can do exactly what this session answers: the
 * handshake, `ping`, a call to one of the tools the host listed, a request to open a web address (the person is asked),
 * a display mode request (answered `inline`) and its own height. Every other request is refused, every other
 * notification dropped, and messages and tool calls are bounded. A tool call is performed by the host through the same
 * route a button takes; nothing the app says is run here, and nothing here holds a token.
 *
 * Nothing here holds a window: the caller posts and hands messages in, so it is tested as a sequence of messages.
 */

/** The arguments of one tool call, in characters of JSON. */
export const MCP_APP_MAX_ARGS_CHARS = 64 * 1024;
/** Tool calls one app may have running at once. */
export const MCP_APP_MAX_CALLS = 4;
/** Messages an app may send at once, and the rate that budget fills back at. */
export const MCP_APP_MESSAGE_BURST = 100;
export const MCP_APP_MESSAGES_PER_SECOND = 30;
export const MCP_APP_MIN_HEIGHT = 80;
export const MCP_APP_MAX_HEIGHT = 1200;

/** JSON-RPC error codes this host answers with. */
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const HOST_REFUSED = -32000;
const NOT_INITIALIZED = -32002;

export interface McpAppToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** An MCP `CallToolResult`, text and structured content only. */
export interface McpAppCallResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpAppHostContext {
  theme: "light" | "dark";
  locale: string;
  timeZone: string;
  platform: "web" | "desktop" | "mobile";
  containerDimensions: { maxHeight: number; width?: number };
}

export interface McpAppSessionOptions {
  /** The tool whose call this view shows. */
  tool: McpAppToolInfo;
  args: Record<string, unknown>;
  result: McpAppCallResult;
  /** The names of the tools the app may call. */
  callableTools: readonly string[];
  /** The origins the app's document may reach, as the node's policy was built from them. */
  csp: { connectDomains: readonly string[]; resourceDomains: readonly string[] };
  hostContext(): McpAppHostContext;
  hostVersion?: string;
  /** `framePress` names the press the host page saw as this request arrived, if it saw one; the app cannot set it. */
  callTool(name: string, args: Record<string, unknown>, framePress: string | undefined): Promise<McpAppCallResult>;
  /** Asks the person to open a web address; answers false when it is not a web address at all. */
  openLink(url: string): boolean;
  resize(height: number): void;
  /** The app navigated away, and the sandbox removed it. */
  left(): void;
  /** The app finished the handshake. */
  ready?(): void;
  post(message: Record<string, unknown>): void;
  now?: () => number;
}

export interface McpAppSession {
  /**
   * `framePress`: the name of the fresh press the host page saw inside the app's frame as this message arrived, or
   * `undefined` for none. It may take a few seconds to answer; a tool call waits for it.
   */
  accept(data: unknown, framePress?: string | Promise<string | undefined>): void;
  dispose(): void;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}


export function createMcpAppSession(options: McpAppSessionOptions): McpAppSession {
  const now = options.now ?? (() => Date.now());
  const callable = new Set(options.callableTools);
  let budget = MCP_APP_MESSAGE_BURST;
  let filledAt = now();
  let initializing = false;
  let ready = false;
  let running = 0;
  let disposed = false;

  const post = (message: Record<string, unknown>): void => {
    if (!disposed) options.post({ jsonrpc: "2.0", ...message });
  };
  const reply = (id: string | number, result: object): void => post({ id, result });
  const refuse = (id: string | number, code: number, message: string): void => post({ id, error: { code, message } });

  const withinRate = (): boolean => {
    const at = now();
    budget = Math.min(MCP_APP_MESSAGE_BURST, budget + ((at - filledAt) / 1000) * MCP_APP_MESSAGES_PER_SECOND);
    filledAt = at;
    if (budget < 1) return false;
    budget -= 1;
    return true;
  };

  const initializeResult = (): object => {
    const context = options.hostContext();
    return {
      protocolVersion: MCP_APP_PROTOCOL_VERSION,
      hostInfo: { name: "ClarkCant", version: options.hostVersion ?? "0.0.0" },
      hostCapabilities: {
        ...(callable.size === 0 ? {} : { serverTools: {} }),
        openLinks: {},
        sandbox: {
          permissions: {},
          csp: { connectDomains: [...options.csp.connectDomains], resourceDomains: [...options.csp.resourceDomains] },
        },
      },
      hostContext: {
        ...context,
        toolInfo: { tool: options.tool },
        displayMode: "inline",
        availableDisplayModes: ["inline"],
      },
    };
  };

  const callTool = (id: string | number, params: Record<string, unknown>, framePress: string | Promise<string | undefined> | undefined): void => {
    const name = params["name"];
    if (typeof name !== "string" || !callable.has(name)) return refuse(id, INVALID_PARAMS, "this app cannot call that tool");
    const args = record(params["arguments"] ?? {});
    if (args === undefined) return refuse(id, INVALID_PARAMS, "arguments must be an object");
    if (typeof frameMessageSize(args, MCP_APP_MAX_ARGS_CHARS) !== "number") {
      return refuse(id, INVALID_PARAMS, "the arguments are too large or not JSON");
    }
    if (running >= MCP_APP_MAX_CALLS) return refuse(id, HOST_REFUSED, "too many tool calls at once");
    running += 1;
    void Promise.resolve(framePress)
      .then((press) => options.callTool(name, args, press))
      .then(
        (result) => reply(id, result),
        (cause: unknown) =>
          reply(id, {
            content: [{ type: "text", text: cause instanceof Error ? cause.message : "the call failed" }],
            isError: true,
          }),
      )
      .finally(() => {
        running -= 1;
      });
  };

  const notification = (method: string, params: Record<string, unknown>): void => {
    if (method === "ui/notifications/initialized") {
      if (!initializing || ready) return;
      ready = true;
      post({ method: "ui/notifications/tool-input", params: { arguments: options.args } });
      post({ method: "ui/notifications/tool-result", params: { ...options.result } });
      options.ready?.();
      return;
    }
    if (method === "ui/notifications/size-changed" && ready) {
      const height = params["height"];
      if (typeof height === "number" && Number.isFinite(height) && height > 0) {
        options.resize(Math.min(MCP_APP_MAX_HEIGHT, Math.max(MCP_APP_MIN_HEIGHT, Math.ceil(height))));
      }
    }
    // Every other notification, log messages among them, is dropped.
  };

  const request = (id: string | number, method: string, params: Record<string, unknown>, framePress: string | Promise<string | undefined> | undefined): void => {
    if (method === "ping") return reply(id, {});
    if (method === "ui/initialize") {
      if (initializing) return refuse(id, INVALID_REQUEST, "already initialized");
      initializing = true;
      return reply(id, initializeResult());
    }
    if (!ready) return refuse(id, NOT_INITIALIZED, "ui/initialize has not completed");
    switch (method) {
      case "tools/call":
        return callTool(id, params, framePress);
      case "ui/open-link": {
        const url = params["url"];
        if (typeof url !== "string" || url.length > 4096 || !options.openLink(url)) {
          return refuse(id, HOST_REFUSED, "Invalid URL");
        }
        // The person is asked on the host; the app is not told what they answered.
        return reply(id, {});
      }
      case "ui/request-display-mode":
        return reply(id, { mode: "inline" });
      default:
        return refuse(id, METHOD_NOT_FOUND, `method not supported: ${method.slice(0, 100)}`);
    }
  };

  return {
    accept(data, framePress) {
      if (disposed) return;
      const message = record(data);
      if (message === undefined || message["jsonrpc"] !== "2.0") return;
      const method = message["method"];
      // A response: the host asks the app nothing.
      if (typeof method !== "string") return;
      const rawId = message["id"];
      const id = typeof rawId === "string" || typeof rawId === "number" ? rawId : undefined;
      if (rawId !== undefined && id === undefined) return;
      // Sent by the sandbox document itself; it drops the app's own messages of this family.
      if (method === MCP_APP_LEFT_METHOD) {
        options.left();
        disposed = true;
        return;
      }
      if (!withinRate()) {
        if (id !== undefined) refuse(id, HOST_REFUSED, "too many messages");
        return;
      }
      const size = frameMessageSize(message, MCP_APP_MESSAGE_MAX_CHARS);
      if (typeof size !== "number") {
        if (id !== undefined) refuse(id, INVALID_REQUEST, size === "not-json" ? "the message is not JSON" : "the message is too large");
        return;
      }
      const params = record(message["params"]) ?? {};
      if (id === undefined) return notification(method, params);
      return request(id, method, params, framePress);
    },
    dispose() {
      disposed = true;
    },
  };
}
