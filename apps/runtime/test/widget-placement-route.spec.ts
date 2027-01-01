import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type CapabilityRef, MACHINE_SURFACES, isPersonOnlyRoute } from "@clarkcant/contracts";
import { registerCapability } from "@clarkcant/core";
import { messageById } from "@clarkcant/storage";

import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * Adding an installed package's widget to a conversation from the library, and what the installed list says about the
 * package: its name, the id a directory lists it under, and a newer version from the same source.
 */

const BOARD = "com.example.board";
const BOARD_WIDGET = "com.example.board.main@1";
const PICKY = "com.example.picky";
const PICKY_WIDGET = "com.example.picky.main@1";
const BOUND = "com.example.bound";
const BOUND_WIDGET = "com.example.bound.main@1";
const PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64", "web"];

let dir: string;
let previousIndex: string | undefined;
let services: NodeServices;
let deps: GatewayDeps;

/** A local package on disk with one frame widget, and its directory entry. */
function writePackage(
  packageId: string,
  widgetId: string,
  input: { displayName: string; version?: string; propsSchema: Record<string, unknown> },
): Record<string, unknown> {
  const version = input.version ?? "1.0.0";
  const root = join(dir, `${packageId}-${version}`);
  mkdirSync(join(root, "widgets", "main"), { recursive: true });
  writeFileSync(join(root, "widgets", "main", "index.html"), "<!doctype html><div id=root></div>\n");
  writeFileSync(
    join(root, "widgets", "main", "widget.json"),
    JSON.stringify({
      id: widgetId,
      version: "1.0.0",
      renderer: "isolated-app",
      propsSchema: input.propsSchema,
      eventSchemas: {},
      stateVersion: 1,
      sizing: { compact: true, expanded: true },
      textFallback: `${input.displayName} shown as text.`,
      effectCategories: [],
      datasetRefs: [],
      semanticDescription: `${input.displayName} widget`,
      requestedCapabilities: [],
    }),
  );
  writeFileSync(
    join(root, "clarkcant.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: packageId,
      version,
      displayName: input.displayName,
      description: "A package.",
      hostApi: { min: 1, max: 1 },
      facets: [{ kind: "widget", id: widgetId, entry: "widgets/main/index.html", definition: "widgets/main/widget.json", isolation: "isolated-ui" }],
      requestedCapabilities: [],
      permissions: { networkOrigins: [], filesystem: [], microphone: false, camera: false, lifecycleScripts: [] },
      platforms: PLATFORMS,
      publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    }),
  );
  return {
    packageId,
    version,
    displayName: input.displayName,
    description: "A package.",
    source: { kind: "local", path: root },
    publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    preview: {},
    facets: ["ui"],
    isolations: [{ facetKind: "ui", isolation: "isolated-ui" }],
    platforms: PLATFORMS,
    hostApi: { min: 1, max: 1 },
    permissionsSummary: [],
    riskTier: "isolated-ui",
    sizeBytes: 1024,
    digest: `sha256:${packageId}-${version}`,
  };
}

function activate(packageId: string, widgetId: string): string {
  const generationId = `gen_${packageId}`;
  const nodeId = services.runtime.identity.nodeId;
  const at = new Date().toISOString();
  const document = {
    generationId,
    packageId,
    version: "1.0.0",
    digest: `sha256:${packageId}-1.0.0`,
    nodeId,
    codeGeneration: "code_1",
    activatedAt: at,
    uiOnlyFacets: ["ui"],
    grantedCapabilities: [],
    widgetIds: [widgetId],
  };
  services.runtime.db
    .prepare(
      `INSERT INTO package_generations (generation_id, package_id, version, digest, node_id, code_generation, activated_at, document)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(generationId, packageId, "1.0.0", document.digest, nodeId, "code_1", at, JSON.stringify(document));
  return generationId;
}

async function call(method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...headers },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

const json = <T>(response: GatewayResponse): T => response.body as T;
const count = (table: string): number =>
  (services.runtime.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

interface ReadWidgets {
  packages: { packageId: string; ok: boolean; installedAs?: string; displayName?: string; sourceKind?: string; widgets: { definition: { id: string }; placement?: string }[] }[];
}

async function placementOf(packageId: string): Promise<string | undefined> {
  const read = json<ReadWidgets>(await call("GET", "/packages/widgets"));
  return read.packages.find((entry) => entry.packageId === packageId)?.widgets[0]?.placement;
}

async function newConversation(): Promise<string> {
  return json<{ conversationId: string }>(await call("POST", "/conversations", { title: "Placing" })).conversationId;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-widget-placement-"));
  const indexPath = join(dir, "directory.json");
  const titled = { type: "object", properties: { title: { type: "string", maxLength: 80 } }, required: ["title"], additionalProperties: false };
  writeFileSync(
    indexPath,
    JSON.stringify([
      writePackage(BOARD, BOARD_WIDGET, { displayName: "Planning board", propsSchema: titled }),
      writePackage(BOARD, BOARD_WIDGET, { displayName: "Planning board", version: "1.1.0", propsSchema: titled }),
      writePackage(PICKY, PICKY_WIDGET, {
        displayName: "Picky",
        propsSchema: { type: "object", properties: { account: { type: "string" } }, required: ["account"], additionalProperties: false },
      }),
      writePackage(BOUND, BOUND_WIDGET, {
        displayName: "Bound",
        propsSchema: { type: "object", properties: { renderBinding: { type: "string" } }, additionalProperties: false },
      }),
    ]),
  );
  previousIndex = process.env["CC_DIRECTORY_INDEX"];
  process.env["CC_DIRECTORY_INDEX"] = indexPath;
  services = bootNodeServices({ dataDir: dir, label: "widget placement test node" });
  deps = { services, now: () => new Date().toISOString() as never };
  activate(BOARD, BOARD_WIDGET);
  activate(PICKY, PICKY_WIDGET);
  const bound = activate(BOUND, BOUND_WIDGET);
  registerCapability(
    { db: services.runtime.db, nodeId: services.runtime.identity.nodeId },
    {
      ref: "com.example.bound.render@1" as CapabilityRef,
      providedBy: { packageId: BOUND, version: "1.0.0", digest: `sha256:${bound}`, generation: bound },
      executionNodeId: services.runtime.identity.nodeId,
      summary: "Render",
      resourceKinds: [],
      effectCategory: "read",
      supportsCancellation: false,
      requiresConnection: false,
      readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true },
      uiAffordances: [],
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
  );
});

afterEach(async () => {
  if (previousIndex === undefined) delete process.env["CC_DIRECTORY_INDEX"];
  else process.env["CC_DIRECTORY_INDEX"] = previousIndex;
  services.runtime.db.close();
  await removeTestDirectory(dir);
});

describe("what an installed package is called and whether a newer version is listed", () => {
  it("reports its name, listed id, source and the newer version from that source", async () => {
    const listed = json<{ packages: { packageId: string; listing?: Record<string, unknown> }[] }>(await call("GET", "/packages"));
    expect(listed.packages.find((entry) => entry.packageId === BOARD)?.listing).toEqual({
      displayName: "Planning board",
      listingId: BOARD,
      sourceId: "local",
      update: { version: "1.1.0" },
    });
    expect(listed.packages.find((entry) => entry.packageId === PICKY)?.listing).not.toHaveProperty("update");
  });
});

describe("how a library card can be placed", () => {
  it("places at once what it can title itself, and leaves the rest to Clark", async () => {
    const read = json<ReadWidgets>(await call("GET", "/packages/widgets"));
    expect(read.packages.find((entry) => entry.packageId === BOARD)).toMatchObject({
      installedAs: BOARD,
      displayName: "Planning board",
      sourceKind: "local",
    });
    expect(await placementOf(BOARD)).toBe("direct");
    // A required value nobody declared a default for, and a button only the package's service answers.
    expect(await placementOf(PICKY)).toBe("ask-clark");
    expect(await placementOf(BOUND)).toBe("ask-clark");
  });
});

describe("adding a widget to a conversation", () => {
  const body = (conversationId: string, requestId = "place_1") => ({ conversationId, widgetId: BOARD_WIDGET, packageId: BOARD, requestId });

  it("writes it as a message titled with the package's name, once per request", async () => {
    const conversationId = await newConversation();
    const first = await call("POST", "/packages/widgets/place", body(conversationId));
    expect(first.status).toBe(201);
    const placed = json<{ messageId: string; instanceId: string }>(first);
    const message = messageById(services.runtime.db, conversationId, placed.messageId);
    expect(message?.role).toBe("assistant");
    expect(message?.blocks).toMatchObject([
      { type: "surface", definitionRef: { id: BOARD_WIDGET }, snapshot: { instanceId: placed.instanceId } },
    ]);
    const stored = services.runtime.db.prepare("SELECT document FROM widget_instances").get() as { document: string };
    expect(stored.document).toContain("Planning board");

    const again = await call("POST", "/packages/widgets/place", body(conversationId));
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ conversationId, ...placed });
    expect(count("widget_instances")).toBe(1);

    expect((await call("POST", "/packages/widgets/place", body(conversationId, "place_2"))).status).toBe(201);
    expect(count("widget_instances")).toBe(2);
  });

  it.each(MACHINE_SURFACES)("is the person's own press: the %s surface is refused", async (surface) => {
    expect(isPersonOnlyRoute("POST", "/packages/widgets/place")).toBe(true);
    const conversationId = await newConversation();
    const refused = await call("POST", "/packages/widgets/place", body(conversationId), { "x-clarkcant-surface": surface });
    expect(refused.status).toBe(403);
    expect(count("widget_instances")).toBe(0);
  });

  it("creates nothing for a conversation that is not there, a package that does not hold the widget, or a missing value", async () => {
    const conversationId = await newConversation();
    expect((await call("POST", "/packages/widgets/place", body("cnv_missing"))).status).toBe(404);
    const other = await call("POST", "/packages/widgets/place", { ...body(conversationId), packageId: PICKY });
    expect(json<{ code: string }>(other).code).toBe("WIDGET_CHANGED");
    const picky = await call("POST", "/packages/widgets/place", { ...body(conversationId), widgetId: PICKY_WIDGET, packageId: PICKY });
    expect(json<{ code: string }>(picky).code).toBe("WIDGET_NEEDS_INPUT");
    expect((await call("POST", "/packages/widgets/place", { conversationId })).status).toBe(400);
    expect(count("widget_instances")).toBe(0);
  });
});
