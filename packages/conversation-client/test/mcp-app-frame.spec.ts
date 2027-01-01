import { describe, expect, it } from "vitest";

import { type ActionInvocationResult, GatewayError } from "../src/api.ts";
import { keepMountedFrame } from "../src/DesktopSurfaces.tsx";
import { mcpAppToolCaller } from "../src/McpAppFrame.tsx";

const tools = [{ name: "add_to_tally", actionBindingId: "bind_1", bindingDigest: "sha256:1" }];
const t = (key: string): string => key;

function answered(extra: Partial<ActionInvocationResult>): ActionInvocationResult {
  return { duplicate: false, instanceId: "winst_1", revision: 0, stateRevision: 0, state: {}, pinId: null, timeline: undefined as never, ...extra };
}

describe("an MCP app's tool call", () => {
  it("presses the binding for the named tool and hands the app the text and the structured value", async () => {
    const pressed: unknown[] = [];
    const call = mcpAppToolCaller({
      tools,
      t,
      invoke: async (binding, args, framePress) => {
        pressed.push([binding.actionBindingId, args, framePress]);
        return answered({ output: "The tally is 1.", structuredContent: { count: 1 } });
      },
    });
    expect(await call("add_to_tally", { amount: 1 }, "press-1")).toEqual({
      content: [{ type: "text", text: "The tally is 1." }],
      structuredContent: { count: 1 },
      isError: false,
    });
    expect(pressed).toEqual([["bind_1", { amount: 1 }, "press-1"]]);
    expect(await call("reset_tally", {}, "press-1")).toMatchObject({ isError: true });
    expect(pressed).toHaveLength(1);
  });

  it("tells the app a call is waiting for approval or was refused, never that it ran", async () => {
    let refused = false;
    const call = mcpAppToolCaller({
      tools,
      t,
      onRefused: () => {
        refused = true;
      },
      invoke: async (_binding, args) => {
        if (args["amount"] === 1) return answered({ approvalRequired: { approvalId: "appr_1" } });
        throw new GatewayError(403, "POLICY_DENIED", "your policy does not allow this");
      },
    });
    expect(await call("add_to_tally", { amount: 1 }, undefined)).toEqual({ content: [{ type: "text", text: "mcpApp.awaitingApproval" }], isError: true });
    expect(await call("add_to_tally", { amount: 2 }, undefined)).toEqual({
      content: [{ type: "text", text: "POLICY_DENIED: your policy does not allow this" }],
      isError: true,
    });
    expect(refused).toBe(true);
  });

  it("keeps a running app mounted while a re-read names the same document", () => {
    const read = (url: string) => ({
      kind: "mcp-app" as const,
      instanceId: "winst_1",
      revision: 0,
      title: "Tally",
      textFallback: "",
      package: { id: "com.example.tally" },
      frame: { url, document: "mcp-app:gen:ref", urlExpiresInMs: 100 },
    });
    expect(keepMountedFrame(read("/frame/a/mcp-app"), read("/frame/b/mcp-app")).frame?.url).toBe("/frame/a/mcp-app");
  });
});
