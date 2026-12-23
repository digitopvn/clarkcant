import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CODING_AGENT_POSTURE_PREFERENCE, codingAgentsResponseSchema, runtimeFeatures, type RegisteredPreference } from "@clarkcant/contracts";

import { GatewayClient } from "../src/api.ts";
import { CodingAgentSettingsView } from "../src/settings/CodingAgentSettings.tsx";
import type { PreferencesHandle } from "../src/settings/controls/use-preferences.ts";

const agent = (runtimeId: string, displayName: string, state: string, runtimeVersion?: string) => ({
  state,
  descriptor: {
    version: 1, runtimeId, displayName, nodeId: "node_one", integration: "structured-cli",
    ...(runtimeVersion === undefined ? {} : { runtimeVersion }), features: runtimeFeatures({}),
  },
});
const answer = { posture: "restricted", agents: [agent("rt_one", "Agent One", "available", "2.1.0"), agent("rt_two", "Agent Two", "not-installed")] };

function handle(value?: unknown): PreferencesHandle {
  const stored = value === undefined ? undefined
    : { key: CODING_AGENT_POSTURE_PREFERENCE, value, scope: "node", applies: "immediate", isDefault: false } as unknown as RegisteredPreference;
  return { preference: () => stored, pending: undefined, status: undefined, write: () => undefined } as unknown as PreferencesHandle;
}
const draw = (found: Parameters<typeof CodingAgentSettingsView>[0]["found"], value?: unknown) =>
  renderToStaticMarkup(createElement(CodingAgentSettingsView, { prefs: handle(value), found }));
const pressed = (html: string) => /aria-pressed="true"[^>]*data-segment="([^"]+)"/u.exec(html)?.[1];

describe("the coding agents in Settings", () => {
  it("shows each one the node found by the name, state and version the node gave", () => {
    const html = draw(codingAgentsResponseSchema.parse(answer).agents, "restricted");
    expect(html).toContain("Agent One");
    expect(html).toContain("2.1.0");
    expect(html).toMatch(/data-coding-agent="rt_two" data-coding-agent-state="not-installed"/u);
  });

  it("shows no choice as made until the node says what is stored, and an unreadable one as the narrow default", () => {
    expect(draw("loading")).not.toContain("data-segment=");
    expect(draw("failed", "full-access")).toContain('data-coding-agents="failed"');
    expect(pressed(draw([], "restricted"))).toBe("restricted");
    expect(pressed(draw([], "full-access"))).toBe("full-access");
    expect(pressed(draw([], "everything"))).toBe("restricted");
  });

  it("reads the list from the node each time and refuses one it does not understand", async () => {
    const seen: string[] = [];
    let body: unknown = answer;
    const client = new GatewayClient({
      baseUrl: "http://127.0.0.1:8765", token: "test",
      fetchImpl: async (input, init) => {
        const request = new Request(input, init);
        seen.push(`${request.method} ${new URL(request.url).pathname} ${request.cache}`);
        return Response.json(body);
      },
    });
    const { signal } = new AbortController();
    expect((await client.codingAgents(signal)).agents).toHaveLength(2);
    expect(seen).toEqual(["GET /coding-agents no-store"]);
    body = { ...answer, posture: "everything" };
    await expect(client.codingAgents(signal)).rejects.toThrow();
  });
});
