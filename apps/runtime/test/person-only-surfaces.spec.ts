import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MACHINE_SURFACES, MACHINE_SURFACE_HEADER, isPersonOnlyRoute, type MachineSurface } from "@clarkcant/contracts";

import { handleRequest, type GatewayResponse } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/**
 * Every route that is the person's refuses a request that says a machine surface carried it: MCP, the WebSocket relay
 * and `clarkcant api` alike. The relays refuse these paths before they reach the node; this is the node saying the same.
 */

/** One request per shape `isPersonOnlyRoute` knows. The ids name nothing: the refusal comes before anything is read. */
const PERSON_ONLY: readonly (readonly [string, string])[] = [
  ["POST", "/tasks/t1/diff-status"],
  ["POST", "/tasks/t1/changes"],
  ["POST", "/tasks/t1/changes/bring"],
  ["PUT", "/preferences/execution.policy"],
  // `/web-session`, a browser's own sign-in, is answered before the token check by its own checks, not listed here.
  ["POST", "/web-sessions"],
  ["DELETE", "/web-sessions/s1"],
  ["PUT", "/map-tiles/key"],
  ["POST", "/image-edits"],
  ["POST", "/memory"],
  ["GET", "/memory/export"],
  ["PUT", "/decision-provider"],
  ["POST", "/credentials"],
  ["POST", "/coding-agents/copies/c1/remove"],
  ["POST", "/saved-tools"],
  ["GET", "/workspace/screens"],
  ["POST", "/providers/auth/p1/login"],
  ["PUT", "/peers/p1/allowance"],
  ["POST", "/grants"],
  ["POST", "/autonomy"],
  ["POST", "/app-intents/confirm"],
  ["POST", "/packages/install"],
  ["POST", "/widget-dev/sessions"],
  ["POST", "/peers/invites"],
  ["POST", "/mesh/tasks"],
  ["POST", "/tasks/t1/desktop-shot"],
  ["POST", "/conversations/c1/delete"],
  ["POST", "/peers/p1/confirm"],
  ["POST", "/app-intents/host-control/h1"],
  ["POST", "/app-intents/widget-perform/w1"],
  ["POST", "/effects/e1/reconcile"],
  ["POST", "/artifacts/a1/export"],
  ["POST", "/widget-dev/chosen-folders/forget"],
  ["POST", "/packages/p1/connection"],
  ["POST", "/packages/instructions/turn-off"],
  ["POST", "/packages/widgets/place"],
  ["POST", "/feedback/reports/r1/publish"],
  ["POST", "/widget-dev/sessions/s1/rebuild"],
  ["POST", "/packages/approvals/a1/decision"],
  ["POST", "/conversations/c1/approvals/a1/decide"],
  ["POST", "/conversations/c1/messages/m1/retry-with-model"],
  ["POST", "/tasks/t1/approvals/a1/decide"],
  ["POST", "/conversations/c1/widgets/w1/export"],
  ["POST", "/conversations/c1/widgets/w1/browser-tokens"],
  ["POST", "/inbox/notices/n1/actions/update"],
  ["POST", "/workspace/scenes/s1/conflicts/k1/resolve"],
  ["POST", "/conversations/c1/widgets/w1/artifacts/pick"],
];

/** What `clarkcant api` keeps: reading, taking something away, and the answers any surface may give. */
const REACHABLE: readonly (readonly [string, string])[] = [
  ["GET", "/packages"],
  ["GET", "/packages/p1/connection"],
  ["POST", "/packages/p1/connection/revoke"],
  ["POST", "/packages/p1/uninstall"],
  ["GET", "/inbox"],
  ["POST", "/inbox/notices/n1/actions/dismiss"],
  ["POST", "/feedback/reports"],
];

let dir: string;
let services: NodeServices;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-person-only-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

function send(method: string, path: string, surface: MachineSurface): Promise<GatewayResponse> {
  return handleRequest(
    { services },
    {
      method,
      path,
      query: {},
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [MACHINE_SURFACE_HEADER]: surface },
      body: method === "GET" ? "" : "{}",
    },
  );
}

describe("a route that is the person's", () => {
  it.each(PERSON_ONLY)("refuses every machine surface: %s %s", async (method, path) => {
    expect(isPersonOnlyRoute(method, path)).toBe(true);
    for (const surface of MACHINE_SURFACES) {
      const response = await send(method, path, surface);
      expect({ surface, status: response.status }).toEqual({ surface, status: 403 });
      expect(response.body, surface).toMatchObject({ code: "PERSON_ONLY" });
    }
  });

  it.each(REACHABLE)("leaves %s %s to `clarkcant api`", async (method, path) => {
    expect(isPersonOnlyRoute(method, path)).toBe(false);
    const response = await send(method, path, "cli-api");
    expect((response.body as { code?: string } | undefined)?.code).not.toBe("PERSON_ONLY");
  });
});
