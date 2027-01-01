import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Instant, MACHINE_SURFACE_HEADER } from "@clarkcant/contracts";

import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { appendHostReply } from "../src/routes/conversations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { buildViewCatalog } from "../src/view-catalog.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * A pinned view is read when it is opened. Reading it again on its own is the person's standing grant, and the node
 * holds the fifteen minute bound, across reloads and restarts.
 */

const AT = "2026-10-03T05:00:00.000Z" as Instant;
const CONVERSATION = "conv_pinned_refresh";
const INTERVAL = 15 * 60_000;

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;

function boot(): void {
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  deps = { services, now: () => AT };
}

function call(method: string, path: string, body?: Record<string, unknown>, extraHeaders: Record<string, string> = {}): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path: `/conversations/${CONVERSATION}${path}`,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...extraHeaders },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

/** A note placed in the conversation and pinned, answering its pin id. */
async function pinSomething(): Promise<string> {
  const view = buildViewCatalog(services.conductor, undefined, () => ({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    serviceHost: services.serviceHost,
    now: () => AT,
    newId: services.conductor.newId,
  })).find((candidate) => candidate.id === "canvas.note@1");
  if (view === undefined) throw new Error("the note is not registered");
  const block = await view.build({
    props: { title: "Plan" },
    caption: "",
    at: AT,
    principal: { principalId: services.runtime.identity.ownerPrincipalId as never, kind: "user", nodeId: services.runtime.identity.nodeId as never },
    messageId: "msg_1",
    conversationId: CONVERSATION,
  });
  if (block.type !== "surface" || typeof block.snapshot.instanceId !== "string") throw new Error("the note did not produce a live widget");
  appendHostReply(services, { conversationId: CONVERSATION, blocks: [block], at: AT, messageId: "msg_1" });
  const pinned = await call("POST", "/pins", { instanceId: block.snapshot.instanceId, displayMode: "expanded" });
  return (pinned.body as { pinId: string }).pinId;
}

const refresh = (pinId: string): Promise<GatewayResponse> => call("POST", `/pins/${pinId}/refresh`, {});
const setPolicy = (pinId: string, refreshPolicy: string, headers: Record<string, string> = {}): Promise<GatewayResponse> =>
  call("PUT", `/pins/${pinId}/refresh-policy`, { refreshPolicy }, headers);

function lastAllowedMinutesAgo(pinId: string, minutes: number): void {
  services.runtime.db.prepare("UPDATE pins SET last_polled_at = ? WHERE pin_id = ?").run(new Date(Date.now() - minutes * 60_000).toISOString(), pinId);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clark-pinned-refresh-"));
  boot();
  services.runtime.db
    .prepare("INSERT INTO conversations (conversation_id, title, home_node_id, created_at, updated_at) VALUES (?, NULL, ?, ?, ?)")
    .run(CONVERSATION, services.runtime.identity.nodeId, AT, AT);
});

afterEach(() => {
  services.runtime.db.close();
  removeTestDirectory(dir);
});

describe("a pinned view's display mode", () => {
  it("goes to the shelf and opens again without losing the pin", async () => {
    const pinId = await pinSomething();
    const set = (displayMode: string, id = pinId) => call("PUT", `/pins/${id}/display-mode`, { displayMode });
    const stored = () => services.runtime.db.prepare("SELECT display_mode AS mode FROM pins WHERE pin_id = ?").get(pinId) as { mode: string };
    expect((await set("compact")).status).toBe(200);
    expect(stored().mode).toBe("compact");
    expect((await set("expanded")).status).toBe(200);
    expect(stored().mode).toBe("shelf-open");
    expect((await set("huge")).status).toBe(400);
    expect((await set("compact", "pin_missing")).status).toBe(404);
  });

  it("remembers on the node that a view was opened from the shelf, across a restart, with its refresh grant", async () => {
    const pinId = await pinSomething();
    const set = (displayMode: string) => call("PUT", `/pins/${pinId}/display-mode`, { displayMode });
    const listed = async () => ((await call("GET", "/timeline")).body as { pins: Record<string, unknown>[] }).pins[0];
    // Made already expanded, so it exists only for its view.
    expect(await listed()).not.toHaveProperty("fromShelf");
    await set("expanded");
    expect(await listed()).not.toHaveProperty("fromShelf");

    await setPolicy(pinId, "bounded-interval");
    await set("compact");
    await set("expanded");
    await set("expanded");
    services.runtime.close();
    boot();
    expect(await listed()).toMatchObject({ pinId, displayMode: "expanded", fromShelf: true, refreshPolicy: "bounded-interval" });
    await set("compact");
    expect(await listed()).toMatchObject({ pinId, displayMode: "compact", refreshPolicy: "bounded-interval" });
    expect(await listed()).not.toHaveProperty("fromShelf");
  });
});

describe("keeping a pinned view up to date", () => {
  it("is off until the person turns it on", async () => {
    const pinId = await pinSomething();
    expect((await refresh(pinId)).body).toEqual({ allowed: false });

    const changed = await setPolicy(pinId, "bounded-interval");
    expect(changed.status).toBe(200);
    expect((changed.body as { timeline: { pins: unknown[] } }).timeline.pins).toEqual([
      expect.objectContaining({ pinId, refreshPolicy: "bounded-interval" }),
    ]);
  });

  it("allows one read per fifteen minutes, also after a restart", async () => {
    const pinId = await pinSomething();
    await setPolicy(pinId, "bounded-interval");

    expect((await refresh(pinId)).body).toEqual({ allowed: true, nextInMs: INTERVAL });
    const refused = (await refresh(pinId)).body as { allowed: boolean; nextInMs: number };
    expect(refused.allowed).toBe(false);
    expect(refused.nextInMs).toBeGreaterThan(INTERVAL - 60_000);
    expect(refused.nextInMs).toBeLessThanOrEqual(INTERVAL);

    services.runtime.db.close();
    boot();
    expect((await refresh(pinId)).body).toEqual(expect.objectContaining({ allowed: false }));

    lastAllowedMinutesAgo(pinId, 16);
    expect((await refresh(pinId)).body).toEqual({ allowed: true, nextInMs: INTERVAL });
  });

  it("stops when the person turns it off again", async () => {
    const pinId = await pinSomething();
    await setPolicy(pinId, "bounded-interval");
    await setPolicy(pinId, "on-open");
    expect((await refresh(pinId)).body).toEqual({ allowed: false });
  });

  it("takes only the two policies a person can choose, on a pin of this conversation", async () => {
    const pinId = await pinSomething();
    expect((await setPolicy(pinId, "manual")).status).toBe(400);
    expect((await setPolicy("pin_missing", "bounded-interval")).status).toBe(404);
    expect((await refresh("pin_missing")).status).toBe(404);
  });

  it("is not something a machine surface can turn on or spend", async () => {
    const pinId = await pinSomething();
    const relay = { [MACHINE_SURFACE_HEADER]: "mcp" };
    expect((await setPolicy(pinId, "bounded-interval", relay)).status).toBe(403);
    expect((await call("POST", `/pins/${pinId}/refresh`, {}, relay)).status).toBe(403);
    expect((await refresh(pinId)).body).toEqual({ allowed: false });
  });
});
