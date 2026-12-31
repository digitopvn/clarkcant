import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";

import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";

import { RealPiAdapter } from "../src/real.ts";
import type { ProviderSignal } from "../src/types.ts";

/** The real SDK against a local stand-in for the provider: what it says about limits reaches the caller, nothing else does. */
describe("RealPiAdapter.onProviderSignal", () => {
  it("passes on a response's status and limit headers, and no other header", async () => {
    const server = createServer((request, response) => {
      request.resume();
      response.writeHead(401, {
        "content-type": "application/json",
        "anthropic-ratelimit-unified-5h-utilization": "0.42",
        "set-cookie": "session=secret-cookie",
      });
      response.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "bad key" } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const dir = mkdtempSync(join(tmpdir(), "clarkcant-signal-"));
    writeFileSync(
      join(dir, "models.json"),
      JSON.stringify({ providers: { anthropic: { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } } }),
    );
    writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "test-only-key" } }));
    // Pi reads models.json and auth.json from here, never from this machine's own sign-ins.
    vi.stubEnv("PI_CODING_AGENT_DIR", dir);
    const signals: ProviderSignal[] = [];
    const adapter = new RealPiAdapter({
      cwd: dir,
      isolated: true,
      builtinTools: [],
      onProviderSignal: (signal) => signals.push(signal),
    });
    try {
      const catalogue = await adapter.catalogue();
      const model = catalogue.find((entry) => entry.id === "anthropic")?.models[0];
      expect(model).toBeDefined();
      const { sessionId } = await adapter.createWorkerSession({
        goal: "say hi",
        projectRoots: [],
        allowedCapabilityRefs: [],
        model: { provider: "anthropic", id: model?.id ?? "" },
        budget: { maxTurns: 2, maxWallClockMs: 20_000 },
      } as never);
      await adapter.prompt(sessionId, "hi").catch(() => undefined);
      await adapter.dispose(sessionId);

      expect(signals[0]).toEqual({ providerId: "anthropic", account: expect.stringMatching(/^[0-9a-f]{16}$/u), status: 401, headers: { "anthropic-ratelimit-unified-5h-utilization": "0.42" } });
      expect(JSON.stringify(signals)).not.toContain("secret-cookie");
      expect(JSON.stringify(signals)).not.toContain("test-only-key");
    } finally {
      vi.unstubAllEnvs();
      server.closeAllConnections();
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

/** Codex's default transport is a WebSocket, which gives no response headers: everything comes as stream events. */
async function codexOverWebSocket(events: readonly object[]): Promise<{ signals: ProviderSignal[]; upgrades: number }> {
  let upgrades = 0;
  const server = createServer((_request, response) => response.writeHead(500).end());
  const sockets: Duplex[] = [];
  server.on("upgrade", (request, socket) => {
    upgrades += 1;
    sockets.push(socket);
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.once("data", () => {
      // Unmasked text frames, as a server sends them.
      for (const event of events) {
        const payload = Buffer.from(JSON.stringify(event));
        const length = payload.length < 126 ? [payload.length] : [126, payload.length >> 8, payload.length & 255];
        socket.write(Buffer.concat([Buffer.from([0x81, ...length]), payload]));
      }
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(join(tmpdir(), "clarkcant-signal-"));
  const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct_test" } })).toString("base64url");
  writeFileSync(
    join(dir, "models.json"),
    JSON.stringify({ providers: { "openai-codex": { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } } }),
  );
  writeFileSync(
    join(dir, "auth.json"),
    JSON.stringify({ "openai-codex": { type: "oauth", access: `x.${claims}.y`, refresh: "test-refresh", expires: Date.now() + 3_600_000, accountId: "acct_test" } }),
  );
  vi.stubEnv("PI_CODING_AGENT_DIR", dir);
  const signals: ProviderSignal[] = [];
  const adapter = new RealPiAdapter({ cwd: dir, isolated: true, builtinTools: [], onProviderSignal: (signal) => signals.push(signal) });
  try {
    const model = (await adapter.catalogue()).find((entry) => entry.id === "openai-codex")?.models[0];
    const { sessionId } = await adapter.createWorkerSession({
      goal: "say hi",
      projectRoots: [],
      allowedCapabilityRefs: [],
      model: { provider: "openai-codex", id: model?.id ?? "" },
      budget: { maxTurns: 2, maxWallClockMs: 20_000 },
    } as never);
    await adapter.prompt(sessionId, "hi").catch(() => undefined);
    await adapter.dispose(sessionId);
    return { signals, upgrades };
  } finally {
    vi.unstubAllEnvs();
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const account = createHash("sha256").update("acct_test").digest("hex").slice(0, 16);

describe("RealPiAdapter.onProviderSignal over Codex's WebSocket", () => {
  it("records a used-up limit refused on the stream as rate limited, with only the limit headers", async () => {
    const { signals, upgrades } = await codexOverWebSocket([
      { type: "codex.rate_limits", rate_limits: { primary: { used_percent: 100, window_minutes: 300, reset_at: 1_900_000_000 } } },
      {
        type: "error",
        status_code: 429,
        error: { type: "usage_limit_reached", message: "The usage limit has been reached", resets_in_seconds: 120 },
        headers: { "x-codex-primary-used-percent": 100, "x-codex-turn-state": "opaque-state" },
      },
    ]);
    expect(upgrades).toBeGreaterThan(0);
    expect(signals).toContainEqual({
      providerId: "openai-codex",
      account,
      codexRateLimits: { primary: { used_percent: 100, window_minutes: 300, reset_at: 1_900_000_000 } },
    });
    expect(signals).toContainEqual({
      providerId: "openai-codex",
      account,
      status: 429,
      headers: { "x-codex-primary-used-percent": "100", "retry-after": "120" },
    });
    expect(JSON.stringify(signals)).not.toContain("opaque-state");
  }, 60_000);

  it("reads a failed response's rate limit code as rate limited", async () => {
    const { signals } = await codexOverWebSocket([
      { type: "response.failed", response: { error: { code: "usage_limit_reached", message: "The usage limit has been reached" } } },
    ]);
    expect(signals).toContainEqual({ providerId: "openai-codex", account, status: 429, headers: {} });
  }, 60_000);
});

describe("RealPiAdapter.providerBilling", () => {
  it("answers without an account when reading the credential does not finish in time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "clarkcant-signal-"));
    writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "test-only-key" } }));
    vi.stubEnv("PI_CODING_AGENT_DIR", dir);
    const hung = vi.spyOn(ModelRuntime.prototype, "getAuth").mockImplementation(() => new Promise(() => undefined));
    try {
      const billing = await new RealPiAdapter({ cwd: dir, accountTimeoutMs: 20 }).providerBilling();
      expect(hung).toHaveBeenCalled();
      expect(billing.find((entry) => entry.providerId === "anthropic")).toEqual({ providerId: "anthropic", name: expect.any(String), billing: "api" });
    } finally {
      hung.mockRestore();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
