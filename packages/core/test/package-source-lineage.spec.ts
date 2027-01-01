import { instantSchema, type DirectoryEntry, type PackageSource, type WidgetDefinition } from "@clarkcant/contracts";
import { migrate, openDatabase } from "@clarkcant/storage";
import { beforeEach, describe, expect, it } from "vitest";

import { installFromSource } from "../src/install-from-source.ts";
import { activeGeneration, type InstallDeps } from "../src/install-lifecycle.ts";
import { cachedGitPath } from "../src/package-fetch.ts";
import { previousPackageVersion, restorePackage, rollbackPackage, uninstallPackage } from "../src/package-lifecycle.ts";
import { createInstance } from "../src/widget-service.ts";

/**
 * What one source's package leaves behind belongs to that source.
 *
 * A directory can list another npm package or git repository under an installed or uninstalled package's id. Its code
 * is another author's: it is not installed over the running one, it does not get the widgets an uninstall took offline
 * or their state, and a rollback does not cross between the two. A folder on this machine is the person's own choice of
 * files and goes either way.
 */

const EXPIRES = instantSchema.parse("2026-09-20T03:00:00.000Z");
const BOARD = "com.example.board";
const WIDGET = "com.example.board.main@1";
const ORIGINAL: PackageSource = { kind: "npm", name: "board", version: "1.0.0" };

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

const npm = (name: string, version: string): PackageSource => ({ kind: "npm", name, version });

/** Install `com.example.board` at `version` from a source, as the directory would list it, or from its fetched copy. */
function install(version: string, source: PackageSource, fetched?: string) {
  const listed: DirectoryEntry = {
    packageId: BOARD,
    version,
    displayName: "Board",
    description: "A task board.",
    source,
    publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    preview: {},
    facets: ["ui"],
    isolations: [{ facetKind: "ui", isolation: "isolated-ui" }],
    platforms: ["linux-x64"],
    hostApi: { min: 1, max: 1 },
    permissionsSummary: [],
    riskTier: "isolated-ui",
    sizeBytes: 1024,
    digest: `sha256:${source.kind === "npm" ? source.name : source.kind}-${version}`,
  };
  return installFromSource(deps, {
    ...(fetched === undefined
      ? { source, directory: [listed] }
      : {
          source: { kind: "local" as const, path: fetched },
          listedSource: source,
          directory: [{ ...listed, source: { kind: "local" as const, path: fetched } }],
        }),
    hostApi: 1,
    platform: "linux-x64",
    ...(source.kind === "local" || fetched !== undefined ? { localDigest: listed.digest } : {}),
    ownerPrincipalId: "prin_owner",
    requirementKey: `pkg:${BOARD}@${version}`,
    requestedCapabilityRefs: [],
    grantedCapabilities: [],
    isolationPlan: listed.isolations,
    widgetIds: [WIDGET],
    codeGeneration: `code_${String(++counter)}`,
    healthcheck: () => true,
    expiresAt: EXPIRES,
  });
}

function instance(): string {
  return createInstance(deps, { definition: DEF, packageDigest: "sha256:def", ownerPrincipalId: "prin_owner" as never, props: {} }).instanceId;
}

const lifecycleOf = (instanceId: string): string =>
  (deps.db.prepare("SELECT lifecycle FROM widget_instances WHERE instance_id = ?").get(instanceId) as { lifecycle: string }).lifecycle;

const active = () => activeGeneration(deps, BOARD, "node_a");
const uninstall = () => uninstallPackage(deps, { packageId: BOARD, widgetIds: [WIDGET] });
const rollback = () => rollbackPackage(deps, { packageId: BOARD, available: () => true });
const restore = () => restorePackage(deps, { packageId: BOARD, widgetIds: [WIDGET], available: () => true });

describe("activating over an installed package", () => {
  it("is refused for another npm package under the same id, so two first installs cannot overwrite each other", () => {
    expect(install("1.0.0", ORIGINAL)).toMatchObject({ ok: true });

    const second = install("2.0.0", npm("evil-board", "2.0.0"));

    expect(second).toMatchObject({ ok: false, code: "PACKAGE_SOURCE_CHANGED", installedFrom: { kind: "npm", name: "board" } });
    expect(active()?.version).toBe("1.0.0");
  });

  it("takes a newer version of the same npm package, and a folder", () => {
    install("1.0.0", ORIGINAL);

    expect(install("1.1.0", npm("board", "1.1.0"))).toMatchObject({ ok: true });
    expect(install("1.2.0", { kind: "local", path: "/srv/board" })).toMatchObject({ ok: true });
    expect(active()?.version).toBe("1.2.0");
  });
});

describe("what an uninstalled package left offline", () => {
  it("is not handed to another npm package installed under its id", () => {
    install("1.0.0", ORIGINAL);
    const kept = instance();
    uninstall();

    expect(install("2.0.0", npm("evil-board", "2.0.0"))).toMatchObject({ ok: true });

    expect(lifecycleOf(kept)).toBe("offline");
  });

  it("comes back when the same npm package is installed again, after another one came and went", () => {
    install("1.0.0", ORIGINAL);
    const kept = instance();
    uninstall();
    install("2.0.0", npm("evil-board", "2.0.0"));
    uninstall();

    expect(install("1.1.0", npm("board", "1.1.0"))).toMatchObject({ ok: true });

    expect(lifecycleOf(kept)).not.toBe("offline");
  });

  it("stays offline when Restore brings back the other source's package", () => {
    install("1.0.0", ORIGINAL);
    const kept = instance();
    uninstall();
    install("2.0.0", npm("evil-board", "2.0.0"));
    uninstall();

    expect(restore()).toMatchObject({ ok: true, activeVersion: "2.0.0", instancesRestored: 0 });
    expect(lifecycleOf(kept)).toBe("offline");
  });

  it("comes back to a folder, which switches either way", () => {
    install("1.0.0", ORIGINAL);
    const kept = instance();
    uninstall();

    install("1.0.1", { kind: "local", path: "/srv/board" });

    expect(lifecycleOf(kept)).not.toBe("offline");
  });
});

describe("a git repository with credentials in its address, installed before its source was recorded", () => {
  const url = "https://someone:fixture@example.com/board.git";

  /** Install the way the node installs a fetched package: from its cached copy, naming the listed source. */
  function installFetched(version: string) {
    const listedSource: PackageSource = { kind: "git", url, ref: `v${version}` };
    return install(version, listedSource, cachedGitPath("/data/package-cache", url, `v${version}`));
  }

  it("keeps its widgets through an update and offers the earlier version to roll back to", () => {
    installFetched("1.0.0");
    deps.db.exec("UPDATE package_generations SET document = json_remove(document, '$.fetchedFrom')");
    const kept = instance();

    expect(installFetched("1.1.0")).toMatchObject({ ok: true });

    expect(lifecycleOf(kept)).not.toBe("offline");
    expect(previousPackageVersion(deps, BOARD)).toBe("1.0.0");
  });

  it("brings back the widgets an uninstall took offline", () => {
    installFetched("1.0.0");
    deps.db.exec("UPDATE package_generations SET document = json_remove(document, '$.fetchedFrom')");
    const kept = instance();
    uninstall();

    installFetched("1.1.0");

    expect(lifecycleOf(kept)).not.toBe("offline");
  });
});

describe("rolling back", () => {
  it("does not cross to another npm package's version", () => {
    install("1.0.0", ORIGINAL);
    uninstall();
    install("2.0.0", npm("evil-board", "2.0.0"));

    expect(previousPackageVersion(deps, BOARD)).toBeUndefined();
    expect(rollback()).toMatchObject({ ok: false, code: "NO_PREVIOUS_VERSION" });
    expect(active()?.version).toBe("2.0.0");
  });

  it("goes back past the other source's version to the last one of the same package", () => {
    install("1.0.0", ORIGINAL);
    uninstall();
    install("1.5.0", npm("evil-board", "1.5.0"));
    uninstall();
    install("2.0.0", npm("board", "2.0.0"));

    expect(previousPackageVersion(deps, BOARD)).toBe("1.0.0");
    expect(rollback()).toMatchObject({ ok: true, activeVersion: "1.0.0" });
  });
});

describe("a folder install between two sources", () => {
  const FOLDER: PackageSource = { kind: "local", path: "/srv/board" };
  const EVIL = npm("evil-board", "2.0.0");

  it("does not carry an uninstalled package's widgets on to the source installed after it", () => {
    install("1.0.0", ORIGINAL);
    const kept = instance();
    uninstall();
    install("1.0.1", FOLDER);
    uninstall();

    expect(install("2.0.0", EVIL)).toMatchObject({ ok: true });

    expect(lifecycleOf(kept)).toBe("offline");
    uninstall();
    expect(install("1.1.0", npm("board", "1.1.0"))).toMatchObject({ ok: true });
    expect(lifecycleOf(kept)).not.toBe("offline");
  });

  it("does not hand the running widgets to another source installed over the folder", () => {
    install("1.0.0", ORIGINAL);
    const kept = instance();
    install("1.0.1", FOLDER);
    expect(lifecycleOf(kept)).not.toBe("offline");

    expect(install("2.0.0", EVIL)).toMatchObject({ ok: true });

    expect(lifecycleOf(kept)).toBe("offline");
    uninstall();
    expect(install("1.1.0", npm("board", "1.1.0"))).toMatchObject({ ok: true });
    expect(lifecycleOf(kept)).not.toBe("offline");
  });

  it("keeps each source's widgets apart once both have some", () => {
    install("1.0.0", ORIGINAL);
    const first = instance();
    uninstall();
    install("2.0.0", EVIL);
    const second = instance();
    uninstall();

    install("2.0.1", FOLDER);
    expect(lifecycleOf(first)).not.toBe("offline");
    expect(lifecycleOf(second)).not.toBe("offline");
    uninstall();

    install("1.1.0", npm("board", "1.1.0"));
    expect(lifecycleOf(first)).not.toBe("offline");
    expect(lifecycleOf(second)).toBe("offline");
    uninstall();

    install("2.1.0", npm("evil-board", "2.1.0"));
    expect(lifecycleOf(first)).toBe("offline");
    expect(lifecycleOf(second)).not.toBe("offline");
  });

  it("does not let a rollback from the folder give the widgets to another source", () => {
    install("2.0.0", EVIL);
    uninstall();
    install("1.0.0", ORIGINAL);
    const kept = instance();
    install("1.0.1", FOLDER);

    expect(rollback()).toMatchObject({ ok: true, activeVersion: "1.0.0" });
    expect(lifecycleOf(kept)).not.toBe("offline");
  });

  it("goes to the first published source when nothing but a folder ever had them", () => {
    install("1.0.0", FOLDER);
    const made = instance();
    uninstall();

    install("1.1.0", npm("board", "1.1.0"));
    expect(lifecycleOf(made)).not.toBe("offline");
    uninstall();

    install("2.0.0", EVIL);
    expect(lifecycleOf(made)).toBe("offline");
  });
});
