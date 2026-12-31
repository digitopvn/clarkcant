import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type CommandCard, commandCardSchema } from "@clarkcant/contracts";

import { type UsagePort, usageCardBody } from "../src/application/usage-card.ts";
import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { createProviderLimitStore } from "../src/provider-limits.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/** `/usage`: reported, partial, unknown and failed figures, and nothing estimated shown as measured. */

const AT = "2026-10-05T06:00:00.000Z";
const NOW = Date.parse(AT);
const RESET_SECONDS = NOW / 1000 + 3600;

let dir: string;
let services: NodeServices;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-usage-"));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "test node" });
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

function port(overrides: Partial<UsagePort> = {}, store = createProviderLimitStore()): UsagePort {
  return {
    session: () => undefined,
    limits: (id, account) => store.read(id, account),
    billing: async () => [],
    ...overrides,
  };
}

const read = (usage: UsagePort | undefined, locale: "en" | "vi" = "en") =>
  usageCardBody({ db: services.runtime.db, conversationId: "conv_x", port: usage, locale, at: AT });

const row = (rows: CommandCard["rows"], id: string) => {
  const found = rows.find((entry) => entry.rowId === id);
  if (found === undefined) throw new Error(`no row ${id}: ${rows.map((entry) => entry.rowId).join(", ")}`);
  return found;
};

const subscription = async () => [{ providerId: "anthropic", name: "Anthropic", billing: "subscription" as const }];

describe("provider limit readings", () => {
  it("reads Anthropic's and Codex's reported windows, from headers and from the Codex event", () => {
    const store = createProviderLimitStore();
    store.record(
      {
        providerId: "anthropic",
        status: 200,
        headers: {
          "anthropic-ratelimit-unified-5h-utilization": "0.25",
          "anthropic-ratelimit-unified-5h-reset": String(RESET_SECONDS),
          "anthropic-ratelimit-unified-7d-utilization": "0.5",
        },
      },
      NOW,
    );
    store.record(
      { providerId: "openai-codex", status: 200, headers: { "x-codex-primary-used-percent": "12.5", "x-codex-primary-window-minutes": "300" } },
      NOW,
    );
    store.record({ providerId: "openai-codex", codexRateLimits: { secondary: { used_percent: 80, window_minutes: 10_080, reset_at: RESET_SECONDS } } }, NOW);

    expect(store.read("anthropic", undefined)?.windows).toEqual([
      { slot: "5h", minutes: 300, usedPercent: 25, resetsAtMs: RESET_SECONDS * 1000, observedAtMs: NOW },
      { slot: "7d", minutes: 10_080, usedPercent: 50, observedAtMs: NOW },
    ]);
    expect(store.read("openai-codex", undefined)?.windows.map((window) => [window.minutes, window.usedPercent])).toEqual([[300, 12.5], [10_080, 80]]);
  });

  it("takes absent, unreadable and all-zero headers as no reading, never as zero", () => {
    const store = createProviderLimitStore();
    store.record({ providerId: "anthropic", status: 200, headers: { "anthropic-ratelimit-unified-5h-utilization": "" } }, NOW);
    store.record({ providerId: "openai-codex", status: 200, headers: { "x-codex-primary-used-percent": "0", "x-codex-secondary-used-percent": "n/a" } }, NOW);
    expect(store.read("anthropic", undefined)?.windows).toEqual([]);
    expect(store.read("openai-codex", undefined)?.windows).toEqual([]);
  });

  it("keeps a known account's figures when an answer cannot be attributed, and still notes its refusal", () => {
    const store = createProviderLimitStore();
    store.record({ providerId: "anthropic", account: "a1", status: 200, headers: { "anthropic-ratelimit-unified-5h-utilization": "0.4" } }, NOW);
    store.record({ providerId: "anthropic", status: 200, headers: { "anthropic-ratelimit-unified-5h-utilization": "0.9" } }, NOW + 1);
    expect(store.read("anthropic", "a1")?.windows).toEqual([expect.objectContaining({ usedPercent: 40 })]);
    store.record({ providerId: "anthropic", status: 401, headers: {} }, NOW + 2);
    expect(store.read("anthropic", "a1")?.failure).toBeDefined();
  });

  it("records a refused sign-in and a rate limit, keeps the last reading, and clears the failure on success", () => {
    const store = createProviderLimitStore();
    store.record({ providerId: "anthropic", status: 200, headers: { "anthropic-ratelimit-unified-5h-utilization": "0.9" } }, NOW);
    store.record({ providerId: "anthropic", status: 401, headers: {} }, NOW + 1);
    expect(store.read("anthropic", undefined)?.failure?.kind).toBe("auth");
    store.record({ providerId: "anthropic", status: 429, headers: { "retry-after": "60" } }, NOW + 2);
    expect(store.read("anthropic", undefined)?.failure).toMatchObject({ kind: "rate-limited", retryAtMs: NOW + 60_002 });
    expect(store.read("anthropic", undefined)?.windows).toHaveLength(1);
    store.record({ providerId: "anthropic", status: 200, headers: {} }, NOW + 3);
    expect(store.read("anthropic", undefined)?.failure).toBeUndefined();
    store.forget("anthropic");
    expect(store.read("anthropic", undefined)).toBeUndefined();
  });

  it("keeps a failure through a 400, a 404 and a headers-only event", () => {
    const store = createProviderLimitStore();
    store.record({ providerId: "openai-codex", status: 429, headers: {} }, NOW);
    for (const status of [400, 404]) store.record({ providerId: "openai-codex", status, headers: {} }, NOW + 1);
    store.record({ providerId: "openai-codex", headers: { "x-codex-primary-used-percent": "100" } }, NOW + 2);
    expect(store.read("openai-codex", undefined)?.failure?.kind).toBe("rate-limited");
    store.record({ providerId: "openai-codex", status: 200 }, NOW + 3);
    expect(store.read("openai-codex", undefined)?.failure).toBeUndefined();
  });

  it("keeps two windows that state no length apart", async () => {
    const store = createProviderLimitStore();
    store.record({ providerId: "openai-codex", codexRateLimits: { primary: { used_percent: 10 }, secondary: { used_percent: 20 } } }, NOW);
    expect(store.read("openai-codex", undefined)?.windows.map((window) => window.usedPercent)).toEqual([10, 20]);
    const body = await read(port({ billing: async () => [{ providerId: "openai-codex", name: "Codex", billing: "subscription" }] }, store));
    expect(new Set(body.rows.map((entry) => entry.rowId)).size).toBe(body.rows.length);
  });

  it("never shows one account's figures for another, including a late answer", () => {
    const store = createProviderLimitStore();
    const headers = { "anthropic-ratelimit-unified-5h-utilization": "0.9" };
    store.record({ providerId: "anthropic", account: "old", status: 200, headers }, NOW);
    // The sign-in was changed outside this process: nothing read before belongs to the new account.
    expect(store.read("anthropic", "new")).toBeUndefined();
    expect(store.read("anthropic", undefined)?.windows).toEqual([]);
    store.record({ providerId: "anthropic", account: "new", status: 200, headers: {} }, NOW + 1);
    expect(store.read("anthropic", "new")?.windows).toEqual([]);
    // An answer to a request the old account sent arrives last.
    store.record({ providerId: "anthropic", account: "old", status: 200, headers }, NOW + 2);
    expect(store.read("anthropic", "new")).toBeUndefined();
  });
});

describe("the /usage card", () => {
  it("shows the live session's figures with their source, and the cost as an estimate", async () => {
    const body = await read(
      port({
        session: () => ({
          usage: { turns: 2, inputTokens: 1200, outputTokens: 300, cacheReadTokens: 50, cacheWriteTokens: 0, costUsd: 0.0123, contextTokens: 900, contextWindow: 200_000 },
          turns: 2,
          model: "anthropic/x",
        }),
      }),
    );
    expect(row(body.rows, "input").label).toBe("Input tokens: 1,200");
    expect(row(body.rows, "cost").label).toBe("Estimated cost: $0.0123");
    expect(row(body.rows, "cost").note).toContain("not a bill");
    expect(row(body.rows, "turns").label).toBe("Turns answered in this session: 2");
    expect(body.detail).toContain("anthropic/x");
  });

  it("shows a cache count that was not reported as unknown beside one that was", async () => {
    const body = await read(
      port({ session: () => ({ usage: { turns: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 7, cacheWriteTokens: 0 }, turns: 1, model: "a/b" }) }),
    );
    expect(row(body.rows, "cache-read").label).toBe("Cache read tokens: 7");
    expect(row(body.rows, "cache-write").label).toBe("Cache write tokens: unknown");
  });

  it("names the source in Vietnamese on the Vietnamese card", async () => {
    const store = createProviderLimitStore();
    store.record({ providerId: "anthropic", status: 200, headers: { "anthropic-ratelimit-unified-5h-utilization": "0.4" } }, NOW);
    const note = row((await read(port({ billing: subscription }, store), "vi")).rows, "anthropic:300").note;
    expect(note).toContain("Nguồn: header giới hạn");
    expect(note).not.toContain("response headers");
  });

  it("names every session figure unknown when nothing was reported", async () => {
    for (const usage of [undefined, port(), port({ session: () => ({ usage: { turns: 1, inputTokens: 0, outputTokens: 0, costUsd: 0 }, turns: 1, model: "a/b" }) })]) {
      const body = await read(usage);
      for (const id of ["input", "output", "cache-read", "cost", "context"]) expect(row(body.rows, id).label).toMatch(/: unknown$/u);
    }
  });

  it("shows a partial reading with the other window unknown, and calls an old reading stale", async () => {
    const store = createProviderLimitStore();
    store.record({ providerId: "anthropic", status: 200, headers: { "anthropic-ratelimit-unified-5h-utilization": "0.4" } }, NOW - 3_600_000);
    const body = await read(port({ billing: subscription }, store));
    const five = row(body.rows, "anthropic:300");
    expect(five.label).toBe("Anthropic · 5-hour limit: 40% used");
    expect(five.badge?.text).toBe("stale");
    expect(five.note).toContain("Subscription allowance");
    expect(five.note).toContain("Source: Anthropic rate-limit response headers");
    expect(row(body.rows, "anthropic:10080").label).toBe("Anthropic · Weekly limit: unknown");
    expect(row(body.rows, "anthropic:10080").note).toBe("There is no reading for the current sign-in.");
  });

  it("says a failed read is unavailable and why, and never invents a limit for API billing or an unsupported provider", async () => {
    const store = createProviderLimitStore();
    store.record({ providerId: "anthropic", status: 401, headers: {} }, NOW);
    const body = await read(
      port(
        {
          billing: async () => [
            ...(await subscription()),
            { providerId: "openai", name: "OpenAI", billing: "api" },
            { providerId: "github-copilot", name: "Copilot", billing: "subscription" },
          ],
        },
        store,
      ),
      "vi",
    );
    expect(row(body.rows, "anthropic:300").label).toContain("không đọc được");
    expect(row(body.rows, "anthropic:300").note).toContain("/login");
    expect(row(body.rows, "openai").note).toContain("API");
    expect(row(body.rows, "github-copilot").label).toContain("không có giới hạn");
    expect(JSON.stringify(body.rows)).not.toMatch(/0%/u);
  });

  it("answers /usage through the message route with a valid host card on a node with no model", async () => {
    const deps: GatewayDeps = { services, now: () => AT, newConversationId: () => "conv_usage" };
    const call = (path: string, payload: unknown) =>
      handleRequest(deps, {
        method: "POST",
        path,
        query: {},
        headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
        body: JSON.stringify(payload),
      });
    expect((await call("/conversations", { title: "u" })).status).toBe(201);
    const sent = await call("/conversations/conv_usage/messages", { text: "/usage" });
    expect(sent.status).toBe(200);
    const { messagesSince } = await import("@clarkcant/storage");
    const card = messagesSince(services.runtime.db, "conv_usage", 0, 10)
      .at(-1)
      ?.blocks.find((block) => block.type === "command-card");
    const parsed = commandCardSchema.parse(card);
    expect(parsed.command).toBe("usage");
    expect(row(parsed.rows, "providers").label).toContain("không đọc được");
  });
});
