import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Instant } from "@clarkcant/contracts";
import { digestOfDirectory } from "@clarkcant/core";
import { allRows, parseJson } from "@clarkcant/storage";

import { createAutomationTools } from "../src/automation-tools.ts";
import { startAutomationService, type AutomationService } from "../src/automation-service.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { packageSignalSources } from "../src/package-signal-sources.ts";
import { SIGNED_WEBHOOK_BODY_LIMIT, bodyLimitForPath } from "../src/server.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * A signal source a package declares, installed over the HTTP API and delivering to a running node.
 *
 * The package is data: it names a header and some fields. The node verifies with the person's secret, records through the
 * one durable intake and matches as it does any signal.
 */

const PACKAGE_ID = "com.example.alerts";
const VERSION = "1.0.0";
const SECRET = "shared with the monitoring system";
const TOPIC = `package.${PACKAGE_ID}.monitor.alert_raised`;
const PATH = `/signals/package/${PACKAGE_ID}/monitor`;

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let service: AutomationService;
let previousIndex: string | undefined;
const now = "2026-09-29T08:00:00.000Z";

function boot(): void {
  services = bootNodeServices({ dataDir: dir, label: "package signal node" });
  deps = { services, now: () => now };
  service = startAutomationService(services, { intervalMs: 3_600_000, now: () => now as Instant });
  services.automation = service;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-package-signals-"));
  const root = join(dir, "package");
  mkdirSync(join(root, "signals"), { recursive: true });
  writeFileSync(join(root, "clarkcant.json"), JSON.stringify({
    schemaVersion: 2,
    id: PACKAGE_ID,
    version: VERSION,
    displayName: "Alerts",
    description: "Alerts from a monitoring system.",
    hostApi: { min: 1, max: 1 },
    facets: [{ kind: "signal-source", id: "monitor", entry: "signals/monitor.json", isolation: "declarative", ingress: "webhook" }],
    requestedCapabilities: [],
    permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
    platforms: ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64", "win32-x64"],
  }));
  writeFileSync(join(root, "signals", "monitor.json"), JSON.stringify({
    schemaVersion: 1,
    verify: { scheme: "hmac-sha256", header: "X-Monitor-Signature", prefix: "v1=" },
    event: {
      id: "alert.uid",
      name: "kind",
      events: ["alert_raised"],
      occurredAt: "alert.at",
      subject: { type: "alert", id: "alert.uid", refs: { service: "alert.service" } },
      payload: { severity: "alert.severity", detail: "alert" },
      selfGenerated: { path: "actor", equals: ["clark"] },
    },
  }));
  const hashed = digestOfDirectory(root);
  if (!hashed.ok) throw new Error(hashed.message);
  const digest = hashed.digest;
  const index = join(dir, "directory.json");
  writeFileSync(index, JSON.stringify([{
    packageId: PACKAGE_ID,
    version: VERSION,
    displayName: "Alerts",
    description: "Alerts from a monitoring system.",
    source: { kind: "local", path: root },
    publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    preview: {},
    facets: ["signal-source"],
    isolations: [{ facetKind: "signal-source", isolation: "declarative" }],
    platforms: ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64", "win32-x64"],
    hostApi: { min: 1, max: 1 },
    permissionsSummary: [],
    riskTier: "declarative",
    sizeBytes: 512,
    digest,
  }]));
  previousIndex = process.env["CC_DIRECTORY_INDEX"];
  process.env["CC_DIRECTORY_INDEX"] = index;
  boot();
  const installed = await authed("POST", "/packages/install", { packageId: PACKAGE_ID, version: VERSION, localDigest: digest });
  expect(installed.body).toMatchObject({ state: "active" });
});

afterEach(async () => {
  service.stop();
  services.runtime.close();
  if (previousIndex === undefined) delete process.env["CC_DIRECTORY_INDEX"];
  else process.env["CC_DIRECTORY_INDEX"] = previousIndex;
  await removeTestDirectory(dir);
});

async function authed(method: string, path: string, body?: unknown): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

/** A delivery the way the provider makes one: no bearer token, its own JSON, its signature over those bytes. */
async function deliver(body: unknown, secret = SECRET): Promise<GatewayResponse> {
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  return handleRequest(deps, {
    method: "POST",
    path: PATH,
    query: {},
    headers: { "x-monitor-signature": `v1=${createHmac("sha256", secret).update(raw).digest("hex")}` },
    body: raw.toString("utf8"),
    rawBody: raw,
  });
}

function alert(uid: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: "alert_raised", alert: { uid, severity: "high", service: "billing", at: now }, ...extra };
}

function source() {
  const [found] = packageSignalSources({ db: services.runtime.db, nodeId: services.runtime.identity.nodeId, dataDir: dir });
  if (found === undefined) throw new Error("no source");
  return found;
}

async function storeSecret(): Promise<void> {
  const { secretName, consumer } = source();
  const stored = await authed("POST", "/credentials", {
    fields: [{ name: secretName, value: SECRET, kind: "webhook-secret", consumer }],
  });
  expect(stored.status).toBe(201);
}

function signals(): Record<string, unknown>[] {
  return allRows<{ document: string }>(services.runtime.db, "SELECT document FROM signal_deliveries").map((row) =>
    parseJson<Record<string, unknown>>(row.document, "signal_deliveries.document"),
  );
}

describe("a package's signal source", () => {
  it("takes nothing until the person sets its secret, and only what that secret signed", async () => {
    const before = await deliver(alert("a-1"));
    expect(before.status).toBe(404);
    expect(before.body).toMatchObject({ code: "SIGNAL_SOURCE_UNKNOWN" });
    await storeSecret();
    expect((await deliver(alert("a-1"), "a guess")).status).toBe(401);
    expect(signals()).toEqual([]);
    expect(bodyLimitForPath(PATH)).toBe(SIGNED_WEBHOOK_BODY_LIMIT);
  });

  it("records an event once, across a restart, carrying only the declared fields", async () => {
    await storeSecret();
    const first = await deliver(alert("a-1"));
    expect(first.status).toBe(202);
    service.stop();
    services.runtime.close();
    boot();
    const again = await deliver(alert("a-1"));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true, signalId: (first.body as { signalId: string }).signalId });
    expect(signals()).toHaveLength(1);
    expect(signals()[0]).toMatchObject({
      topic: TOPIC,
      source: { kind: "external", provider: "package", sourceId: `package:${PACKAGE_ID}#monitor` },
      subject: { type: "alert", id: "a-1", refs: { service: "billing" } },
      // `detail` named an object, which a signal does not carry.
      payload: { severity: "high" },
    });
  });

  it("answers an event it does not yield, refuses a body without an id, and marks Clark's own", async () => {
    await storeSecret();
    expect((await deliver({ kind: "alert_cleared" })).body).toEqual({ ignored: true });
    expect((await deliver({ kind: "alert_raised", alert: {} })).status).toBe(400);
    expect((await deliver(alert("a-2", { actor: "clark" }))).status).toBe(202);
    expect(signals()).toHaveLength(1);
    expect(signals()[0]).toMatchObject({ provenance: { selfGenerated: true } });
  });

  it("is set up in the conversation, starts the standing request, and stops with the package", async () => {
    const opened = await authed("POST", "/conversations", { title: "Alerts" });
    const conversationId = (opened.body as { conversationId: string }).conversationId;
    const tool = createAutomationTools({
      db: services.runtime.db,
      nodeId: services.runtime.identity.nodeId,
      principalId: services.runtime.identity.ownerPrincipalId,
      conversationId,
      now: () => now as Instant,
      newId: services.conductor.newId,
      ownedRoots: () => [dir],
      kick: () => undefined,
      dataDir: dir,
    }).find((candidate) => candidate.name === "create_automation");
    const create = (params: Record<string, unknown>) => tool?.execute(params as never) as Promise<{ text: string }>;

    const created = await create({ summary: "Báo khi có cảnh báo", topic: TOPIC, action: "remind", message: "có cảnh báo" });
    expect(created.text).toContain(`POST ${PATH}`);
    expect(created.text).toContain(`request_secret with name "${source().secretName}"`);
    expect((await create({ summary: "Sai", topic: "package.com.example.none.x.y", action: "remind", message: "x" })).text).toContain(TOPIC);

    await storeSecret();
    expect((await deliver(alert("a-3"))).status).toBe(202);
    service.tick();
    const texts = allRows<{ document: string }>(
      services.runtime.db,
      "SELECT document FROM messages WHERE conversation_id = ? ORDER BY sequence",
      conversationId,
    ).map((row) => row.document);
    expect(texts.join("\n")).toContain("Nhắc bạn — Báo khi có cảnh báo");

    const removed = await authed("POST", `/packages/${PACKAGE_ID}/uninstall`, {});
    expect(removed.status).toBe(200);
    expect((await deliver(alert("a-4"))).status).toBe(404);
    expect(signals()).toHaveLength(1);
  });
});
