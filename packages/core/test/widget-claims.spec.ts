import { instantSchema, type DirectoryEntry, type WidgetDefinition } from "@clarkcant/contracts";
import { migrate, openDatabase } from "@clarkcant/storage";
import { beforeEach, describe, expect, it } from "vitest";

import { installFromSource } from "../src/install-from-source.ts";
import { activeGeneration, type InstallDeps } from "../src/install-lifecycle.ts";
import { restorePackage, rollbackPackage, uninstallPackage } from "../src/package-lifecycle.ts";
import { widgetOwner } from "../src/widget-claims.ts";
import { createInstance } from "../src/widget-service.ts";

/**
 * One installed package holds each widget id.
 *
 * A widget instance names its definition by id only, so a second package declaring an installed package's id would take
 * over its frames, its instances and its stored state. Installing, restoring or rolling back is refused while another
 * installed package holds an id that would be newly claimed.
 */

const EXPIRES = instantSchema.parse("2026-09-20T03:00:00.000Z");
const BOARD = "com.example.board";
const OTHER = "com.example.other";
const WIDGET = "com.example.board.main@1";

const DEF: WidgetDefinition = {
  id: WIDGET,
  version: "1.0.0",
  renderer: "isolated-app",
  propsSchema: { type: "object", additionalProperties: true },
  eventSchemas: {},
  stateSchema: { type: "object" },
  stateVersion: 1,
  sizing: { compact: true, expanded: true },
  textFallback: "A task list.",
  effectCategories: [],
  datasetRefs: [],
  semanticDescription: "A task list",
  requestedCapabilities: [],
};

let counter = 0;
let clock = 0;
let deps: InstallDeps;

beforeEach(() => {
  const db = openDatabase({ path: ":memory:" });
  migrate(db);
  deps = {
    db,
    nodeId: "node_a",
    now: () => instantSchema.parse(new Date(Date.UTC(2026, 8, 20, 2, 0, clock++)).toISOString()),
    newId: (prefix: string) => `${prefix}_${String(++counter).padStart(6, "0")}`,
  };
});

function listing(packageId: string, version: string): DirectoryEntry {
  return {
    packageId,
    version,
    displayName: packageId,
    description: "A task board.",
    source: { kind: "npm", name: packageId, version },
    publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    preview: {},
    facets: ["ui"],
    isolations: [{ facetKind: "ui", isolation: "isolated-ui" }],
    platforms: ["linux-x64"],
    hostApi: { min: 1, max: 1 },
    permissionsSummary: [],
    riskTier: "isolated-ui",
    sizeBytes: 1024,
    digest: `sha256:${packageId}-${version}`,
  };
}

function install(packageId: string, version: string, widgetIds: readonly string[] = [WIDGET]) {
  return installFromSource(deps, {
    source: { kind: "npm", name: packageId, version },
    directory: [listing(packageId, version)],
    hostApi: 1,
    platform: "linux-x64",
    ownerPrincipalId: "prin_owner",
    requirementKey: `pkg:${packageId}@${version}`,
    requestedCapabilityRefs: [],
    grantedCapabilities: [],
    isolationPlan: [{ facetKind: "ui", isolation: "isolated-ui" }],
    codeGeneration: `code_${String(++counter)}`,
    healthcheck: () => true,
    expiresAt: EXPIRES,
    widgetIds,
  });
}

/** A generation as a node installed it before one package had to hold each id. */
function recordLegacy(packageId: string, version: string): void {
  const at = deps.now();
  const generation = {
    generationId: `${packageId}@${version}:legacy`,
    packageId,
    version,
    digest: `sha256:${packageId}-${version}`,
    nodeId: deps.nodeId,
    codeGeneration: "legacy",
    activatedAt: at,
    uiOnlyFacets: ["ui"],
    grantedCapabilities: [],
    widgetIds: [WIDGET],
  };
  deps.db
    .prepare(
      `INSERT INTO package_generations
         (generation_id, package_id, version, digest, node_id, code_generation, activated_at, document)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(generation.generationId, packageId, version, generation.digest, deps.nodeId, "legacy", at, JSON.stringify(generation));
  // The consented plan every install has, which is where an install made before the source was recorded names it.
  const candidate = { id: packageId, version, digest: generation.digest, artifactUrl: `npm:${packageId}@${version}` };
  deps.db
    .prepare(
      `INSERT INTO install_plans
         (plan_id, requirement_key, owner_principal_id, target_node_id, candidate, plan_digest, document, state,
          consented_digest, consented_at, created_at, expires_at)
       VALUES (?, ?, 'prin_owner', ?, ?, 'sha256:plan', '{}', 'active', 'sha256:plan', ?, ?, ?)`,
    )
    .run(`plan_${packageId}`, `pkg:${packageId}@${version}`, deps.nodeId, JSON.stringify(candidate), at, at, EXPIRES);
}

function makeInstance(): string {
  return createInstance(deps, { definition: DEF, packageDigest: "sha256:def", ownerPrincipalId: "prin_owner" as never, props: {} })
    .instanceId;
}

const lifecycleOf = (instanceId: string): string =>
  (deps.db.prepare("SELECT lifecycle FROM widget_instances WHERE instance_id = ?").get(instanceId) as { lifecycle: string })
    .lifecycle;

const running = (packageId: string): string | undefined => activeGeneration(deps, packageId, deps.nodeId)?.version;
const uninstall = (packageId: string) => uninstallPackage(deps, { packageId, widgetIds: [WIDGET] });
const always = () => true;

describe("installing a package that declares an installed package's widget id", () => {
  it("is refused, naming both, and leaves the installed package running", () => {
    expect(install(BOARD, "1.0.0")).toMatchObject({ ok: true });

    const refused = install(OTHER, "1.0.0");

    expect(refused).toMatchObject({
      ok: false,
      code: "WIDGET_ID_TAKEN",
      heldBy: { widgetId: WIDGET, packageId: BOARD, version: "1.0.0" },
    });
    expect(running(BOARD)).toBe("1.0.0");
    expect(running(OTHER)).toBeUndefined();
    expect(widgetOwner(deps, WIDGET)?.packageId).toBe(BOARD);
  });

  it("succeeds once the holder is uninstalled, including the same listing that was refused", () => {
    install(BOARD, "1.0.0");
    install(OTHER, "1.0.0");
    uninstall(BOARD);

    expect(install(OTHER, "1.0.0")).toMatchObject({ ok: true, joinedExisting: false });
    expect(running(OTHER)).toBe("1.0.0");
  });

  it("is refused for an update that newly declares the id", () => {
    install(BOARD, "1.0.0");
    expect(install(OTHER, "1.0.0", ["com.example.other.main@1"])).toMatchObject({ ok: true });

    expect(install(OTHER, "1.1.0", ["com.example.other.main@1", WIDGET])).toMatchObject({ ok: false, code: "WIDGET_ID_TAKEN" });
    expect(running(OTHER)).toBe("1.0.0");
  });
});

describe("restoring or rolling back to a version that declares an id another package holds", () => {
  it("refuses the restore until the holder is uninstalled", () => {
    install(BOARD, "1.0.0");
    uninstall(BOARD);
    install(OTHER, "1.0.0");

    expect(restorePackage(deps, { packageId: BOARD, widgetIds: [WIDGET], available: always })).toMatchObject({
      ok: false,
      code: "WIDGET_ID_TAKEN",
      heldBy: { packageId: OTHER },
    });
    expect(running(BOARD)).toBeUndefined();

    uninstall(OTHER);
    expect(restorePackage(deps, { packageId: BOARD, widgetIds: [WIDGET], available: always })).toMatchObject({ ok: true });
  });

  it("refuses the rollback and keeps the current version", () => {
    install(BOARD, "1.0.0");
    install(BOARD, "2.0.0", ["com.example.board.next@1"]);
    install(OTHER, "1.0.0");

    expect(rollbackPackage(deps, { packageId: BOARD, available: always })).toMatchObject({ ok: false, code: "WIDGET_ID_TAKEN" });
    expect(running(BOARD)).toBe("2.0.0");
  });
});

describe("two packages installed with the same widget id before that was refused", () => {
  it("can each still be updated, and the first installed owns the id", () => {
    recordLegacy(BOARD, "1.0.0");
    recordLegacy(OTHER, "1.0.0");

    expect(install(OTHER, "1.1.0")).toMatchObject({ ok: true });
    expect(install(BOARD, "1.1.0")).toMatchObject({ ok: true });
    expect(widgetOwner(deps, WIDGET)?.packageId).toBe(BOARD);
  });

  it("takes the widgets offline with the package installed first, so the other one is not handed their state", () => {
    recordLegacy(BOARD, "1.0.0");
    recordLegacy(OTHER, "1.0.0");
    const instanceId = makeInstance();

    expect(uninstall(BOARD)).toMatchObject({ ok: true, instancesOffline: 1 });
    expect(lifecycleOf(instanceId)).toBe("offline");
  });

  it("leaves the instances running when the one installed second is uninstalled", () => {
    recordLegacy(BOARD, "1.0.0");
    recordLegacy(OTHER, "1.0.0");
    const instanceId = makeInstance();
    const before = lifecycleOf(instanceId);

    expect(uninstall(OTHER)).toMatchObject({ ok: true, instancesOffline: 0 });
    expect(lifecycleOf(instanceId)).toBe(before);
  });
});
