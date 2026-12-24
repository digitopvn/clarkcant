import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CODING_AGENT_POSTURE_PREFERENCE, codingAgentsResponseSchema, runtimeFeatures, type RegisteredPreference } from "@clarkcant/contracts";

import { GatewayClient } from "../src/api.ts";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS } from "../src/i18n/messages.ts";
import { CodingAgentSettingsView } from "../src/settings/CodingAgentSettings.tsx";
import type { PreferencesHandle } from "../src/settings/controls/use-preferences.ts";

const agent = (runtimeId: string, displayName: string, state: string, runtimeVersion?: string, held?: object) => ({
  state, ...(held === undefined ? {} : { held }),
  descriptor: {
    version: 1, runtimeId, displayName, nodeId: "node_one", integration: "structured-cli",
    ...(runtimeVersion === undefined ? {} : { runtimeVersion }), features: runtimeFeatures({}),
  },
});
const answer = { posture: "restricted", isolation: { available: true, mechanism: "namespaces" }, agents: [agent("rt_one", "Agent One", "available", "2.1.0"), agent("rt_two", "Agent Two", "not-installed")] };

function handle(value?: unknown): PreferencesHandle {
  const stored = value === undefined ? undefined
    : { key: CODING_AGENT_POSTURE_PREFERENCE, value, scope: "node", applies: "immediate", isDefault: false } as unknown as RegisteredPreference;
  return { preference: () => stored, pending: undefined, status: undefined, write: () => undefined } as unknown as PreferencesHandle;
}
type Found = Parameters<typeof CodingAgentSettingsView>[0]["found"];
const none: Found = { agents: [], isolation: { available: true, mechanism: "bubblewrap" } };
const draw = (found: Found, value?: unknown) =>
  renderToStaticMarkup(createElement(LocaleProvider, {
    value: { locale: "en", setLocale: () => undefined, t: (key) => CATALOGS.en[key] }, children: createElement(CodingAgentSettingsView, { prefs: handle(value), found }),
  }));
const pressed = (html: string) => /aria-pressed="true"[^>]*data-segment="([^"]+)"/u.exec(html)?.[1];

describe("the coding agents in Settings", () => {
  it("shows each one the node found by the name, state and version the node gave", () => {
    const html = draw(codingAgentsResponseSchema.parse(answer), "restricted");
    expect(html).toContain("Agent One");
    expect(html).toContain("2.1.0");
    expect(html).toMatch(/data-coding-agent="rt_two" data-coding-agent-state="not-installed"/u);
  });

  it("shows no choice as made until the node says what is stored, and an unreadable one as the narrow default", () => {
    expect(draw("loading")).not.toContain("data-segment=");
    expect(draw("failed", "full-access")).toContain('data-coding-agents="failed"');
    expect(pressed(draw(none, "restricted"))).toBe("restricted");
    expect(pressed(draw(none, "own-copy"))).toBe("own-copy");
    expect(pressed(draw(none, "full-access"))).toBe("full-access");
    expect(pressed(draw(none, "everything"))).toBe("restricted");
  });

  it("says that an agent with no limits of its own starts with full access only where it cannot be held", () => {
    const one = (held: object) => draw(codingAgentsResponseSchema.parse({ ...answer, agents: [agent("rt_one", "Agent One", "available", "2.1.0", held)] }), "restricted");
    const unheld = { restricted: false, ownCopy: false, needsHold: true };
    expect(one(unheld)).toContain(CATALOGS.en["settings.control.agents.held.full-only"]);
    const linked = CATALOGS.en["settings.control.agents.held.full-only-linked"].replace("{names}", "rules");
    expect(one({ ...unheld, linkedSettings: ["rules"] })).toContain(linked);
    expect(one({ restricted: true, ownCopy: true, needsHold: true })).toContain(CATALOGS.en["settings.control.agents.held.all"]);
  });

  it("says what each choice lets an agent reach before one is made", () => {
    const html = draw(none, "restricted");
    for (const value of ["restricted", "own-copy", "full-access"]) expect(html).toContain(`data-agent-reach="${value}"`);
    const own = /data-agent-reach="own-copy">(.*?)<\/p>/u.exec(html)?.[1];
    for (const words of ["other projects", "keys and passwords kept as files", "internet", "Keychain"]) expect(own).toContain(words);
  });

  it("offers free work in its copy only where the machine can keep an agent there, and says why not", () => {
    const freely = (html: string) => /<button[^>]*data-segment="own-copy"[^>]*>/u.exec(html)?.[0];
    expect(freely(draw(none, "restricted"))).not.toContain("disabled");
    for (const gap of ["platform", "not-installed", "refused", "turned-off"] as const) {
      const html = draw({ agents: [], isolation: { available: false, gap } }, "restricted");
      expect(freely(html)).toContain("disabled");
      expect(html).toContain(`data-agent-not-held="${gap}"`);
      expect(html).not.toContain("no agent starts");
    }
    // Nobody could look, so nobody can say it would hold.
    expect(freely(draw("failed", "restricted"))).toContain("disabled");
    expect(draw("failed", "restricted")).toContain('data-agent-not-held="unknown"');
    // A choice made while it could be kept is still shown as the choice, with what it now means.
    const chosen = draw({ agents: [], isolation: { available: false, gap: "refused" } }, "own-copy");
    expect(pressed(chosen)).toBe("own-copy");
    expect(chosen).toContain("no agent starts until you choose something else");
  });

  it("says for each agent what this machine keeps it to", () => {
    const row = (held: object) => draw(codingAgentsResponseSchema.parse({ ...answer, agents: [agent("rt_one", "Agent One", "available", "1.0.0", held)] }), "restricted");
    expect(row({ restricted: true, ownCopy: true })).toContain("out of its sight");
    expect(row({ restricted: false, ownCopy: true })).toContain("can still read your other files. With “Free");
    expect(row({ restricted: true, ownCopy: false, linkedSettings: ["settings.json", "hooks"] })).toContain("is a link: settings.json, hooks.");
    expect(row({ restricted: false, ownCopy: false })).toContain("can’t keep it in its copy");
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
