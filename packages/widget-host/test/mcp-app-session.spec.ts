import { describe, expect, it } from "vitest";

import {
  createMcpAppSession,
  MCP_APP_MAX_CALLS,
  MCP_APP_MESSAGE_BURST,
  type McpAppCallResult,
  type McpAppSessionOptions,
} from "../src/mcp-app-session.ts";

/** The host end of an app, driven as the app would drive it: every refusal is answered and nothing is run. */

function session(overrides: Partial<McpAppSessionOptions> = {}) {
  const posted: Record<string, unknown>[] = [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const links: string[] = [];
  const heights: number[] = [];
  let left = false;
  const live = createMcpAppSession({
    tool: { name: "show_tally", inputSchema: { type: "object" } },
    args: { note: "hi" },
    result: { content: [{ type: "text", text: "The tally is 3." }], structuredContent: { count: 3 } },
    callableTools: ["add_to_tally"],
    csp: { connectDomains: [], resourceDomains: [] },
    hostContext: () => ({ theme: "dark", locale: "vi-VN", timeZone: "Asia/Ho_Chi_Minh", platform: "web", containerDimensions: { maxHeight: 1200 } }),
    callTool: async (name, args) => {
      calls.push({ name, args });
      return { content: [{ type: "text", text: "done" }] };
    },
    openLink: (url) => {
      if (!url.startsWith("https://")) return false;
      links.push(url);
      return true;
    },
    resize: (height) => heights.push(height),
    left: () => {
      left = true;
    },
    post: (message) => posted.push(message),
    ...overrides,
  });
  const request = (id: number, method: string, params: unknown = {}) => live.accept({ jsonrpc: "2.0", id, method, params });
  const notify = (method: string, params: unknown = {}) => live.accept({ jsonrpc: "2.0", method, params });
  const answerTo = (id: number) => posted.find((message) => message["id"] === id) as Record<string, any> | undefined;
  const start = () => {
    request(1, "ui/initialize", { protocolVersion: "2026-01-26" });
    notify("ui/notifications/initialized");
  };
  return { live, posted, calls, links, heights, request, notify, answerTo, start, left: () => left };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("an MCP app's host session", () => {
  it("answers the handshake, then sends the input and result once", () => {
    const host = session();
    host.start();
    host.notify("ui/notifications/initialized");
    expect(host.answerTo(1)?.["result"]).toMatchObject({
      protocolVersion: "2026-01-26",
      hostCapabilities: { serverTools: {}, openLinks: {}, sandbox: { permissions: {}, csp: { connectDomains: [] } } },
      hostContext: { theme: "dark", displayMode: "inline", availableDisplayModes: ["inline"], toolInfo: { tool: { name: "show_tally" } } },
    });
    expect(host.posted.slice(1).map((message) => message["method"])).toEqual([
      "ui/notifications/tool-input",
      "ui/notifications/tool-result",
    ]);
    expect(host.posted[1]?.["params"]).toEqual({ arguments: { note: "hi" } });
    host.request(2, "ui/initialize");
    expect(host.answerTo(2)?.["error"]).toMatchObject({ code: -32600 });
  });

  it("runs only the tools it was given, after the handshake, with bounded object arguments", async () => {
    const host = session();
    host.request(5, "tools/call", { name: "add_to_tally", arguments: {} });
    expect(host.answerTo(5)?.["error"]).toMatchObject({ code: -32002 });
    host.start();

    host.request(6, "tools/call", { name: "add_to_tally", arguments: { amount: 1 } });
    host.request(7, "tools/call", { name: "reset_tally", arguments: {} });
    host.request(8, "tools/call", { name: "add_to_tally", arguments: [1] });
    host.request(9, "tools/call", { name: "add_to_tally", arguments: { note: "x".repeat(70_000) } });
    await settle();

    expect(host.calls).toEqual([{ name: "add_to_tally", args: { amount: 1 } }]);
    expect(host.answerTo(6)?.["result"]).toEqual({ content: [{ type: "text", text: "done" }] });
    for (const id of [7, 8, 9]) expect(host.answerTo(id)?.["error"], String(id)).toMatchObject({ code: -32602 });
  });

  it("passes on the page's press for that message only, never one the app claims", async () => {
    const presses: (string | undefined)[] = [];
    const host = session({
      callTool: async (_name, _args, framePress) => {
        presses.push(framePress);
        return { content: [] };
      },
    });
    host.start();
    host.live.accept({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "add_to_tally" }, framePress: "mine" });
    host.live.accept({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "add_to_tally", framePress: "mine" } });
    host.live.accept({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "add_to_tally" } }, "press-1");
    host.request(5, "tools/call", { name: "add_to_tally" });
    await settle();
    expect(presses).toEqual([undefined, undefined, "press-1", undefined]);
  });

  it("refuses binary data and anything else JSON would write as nothing", async () => {
    const host = session();
    host.start();
    const holding = (id: number, value: unknown) => host.request(id, "tools/call", { name: "add_to_tally", arguments: { value } });
    holding(2, new ArrayBuffer(200 * 1024 * 1024));
    holding(3, new Uint8Array(8));
    holding(4, new Map([["a", "x".repeat(1024)]]));
    holding(5, Array(1_000_000_000));
    await settle();
    for (const id of [2, 3, 4, 5]) expect(host.answerTo(id)?.["error"], String(id)).toMatchObject({ code: -32600 });
    expect(host.calls).toEqual([]);
  });

  it("answers a failed call as a tool error, and caps the calls running at once", async () => {
    let release: ((result: McpAppCallResult) => void) | undefined;
    const host = session({
      callTool: (name) =>
        name === "add_to_tally"
          ? new Promise<McpAppCallResult>((resolve) => {
              release = resolve;
            })
          : Promise.reject(new Error("no")),
    });
    host.start();
    for (let index = 0; index <= MCP_APP_MAX_CALLS; index += 1) host.request(10 + index, "tools/call", { name: "add_to_tally" });
    expect(host.answerTo(10 + MCP_APP_MAX_CALLS)?.["error"]).toMatchObject({ code: -32000 });
    release?.({ content: [] });

    const failing = session({ callTool: () => Promise.reject(new Error("the node refused")) });
    failing.start();
    failing.request(20, "tools/call", { name: "add_to_tally" });
    await settle();
    expect(failing.answerTo(20)?.["result"]).toEqual({ content: [{ type: "text", text: "the node refused" }], isError: true });
  });

  it("refuses every other method by name and drops other notifications", () => {
    const host = session();
    host.start();
    const before = host.posted.length;
    for (const [index, method] of ["resources/read", "ui/message", "ui/update-model-context", "sampling/createMessage", "ui/download-file"].entries()) {
      host.request(30 + index, method);
      expect(host.answerTo(30 + index)?.["error"], method).toMatchObject({ code: -32601 });
    }
    host.notify("notifications/message", { level: "info", data: "log" });
    host.notify("ui/notifications/request-teardown");
    host.live.accept({ jsonrpc: "2.0", id: 40, result: {} });
    host.live.accept({ id: 41, method: "tools/call" });
    host.live.accept("tools/call");
    expect(host.posted.length).toBe(before + 5);
    host.request(42, "ui/request-display-mode", { mode: "fullscreen" });
    expect(host.answerTo(42)?.["result"]).toEqual({ mode: "inline" });
    host.request(43, "ping");
    expect(host.answerTo(43)?.["result"]).toEqual({});
  });

  it("asks about web addresses only, and bounds the height", () => {
    const host = session();
    host.start();
    host.request(50, "ui/open-link", { url: "https://example.com/x" });
    host.request(51, "ui/open-link", { url: "javascript:alert(1)" });
    expect(host.links).toEqual(["https://example.com/x"]);
    expect(host.answerTo(50)?.["result"]).toEqual({});
    expect(host.answerTo(51)?.["error"]).toMatchObject({ code: -32000 });
    for (const height of [1, 640.2, 100_000, "tall", -5]) host.notify("ui/notifications/size-changed", { height });
    expect(host.heights).toEqual([80, 641, 1200]);
  });

  it("limits the rate and size of messages, and stops when the sandbox says the app left", () => {
    let at = 0;
    const host = session({ now: () => at });
    host.request(60, "ping", { pad: "x".repeat(300_000) });
    expect(host.answerTo(60)?.["error"]).toMatchObject({ code: -32600 });
    for (let index = 0; index < MCP_APP_MESSAGE_BURST; index += 1) host.request(100 + index, "ping");
    host.request(61, "ping");
    expect(host.answerTo(61)?.["error"]).toMatchObject({ code: -32000 });
    at = 1_000;
    host.request(62, "ping");
    expect(host.answerTo(62)?.["result"]).toEqual({});

    host.notify("ui/notifications/sandbox-app-left");
    expect(host.left()).toBe(true);
    host.request(63, "ping");
    expect(host.answerTo(63)).toBeUndefined();
  });
});
