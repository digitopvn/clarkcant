import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

      expect(signals[0]).toEqual({ providerId: "anthropic", status: 401, headers: { "anthropic-ratelimit-unified-5h-utilization": "0.42" } });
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
