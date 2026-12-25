import { instantSchema, type DirectoryEntry, type PackageGeneration, type PackageSource } from "@clarkcant/contracts";
import { migrate, openDatabase } from "@clarkcant/storage";
import { beforeEach, describe, expect, it } from "vitest";

import { installFromSource } from "../src/install-from-source.ts";
import { activeGeneration, type InstallDeps } from "../src/install-lifecycle.ts";
import { cachedGitPath, cachedNpmPath } from "../src/package-fetch.ts";
import { installedSourceIdentity, takesFrom } from "../src/package-source-identity.ts";

/**
 * Which npm package, git repository or folder an installed package came from.
 *
 * A directory can list any source under any package id, so the id alone does not make another listing the same package
 * continuing. New installs record the source; installs made before that are worked out from the consented plan, and what
 * cannot be worked out matches no npm package and no git repository.
 */

const EXPIRES = instantSchema.parse("2026-09-20T03:00:00.000Z");
const PACKAGE = "com.example.board";
const GIT_URL = "https://example.com/board.git";

let counter = 0;
let deps: InstallDeps;

beforeEach(() => {
  const db = openDatabase({ path: ":memory:" });
  migrate(db);
  deps = {
    db,
    nodeId: "node_a",
    now: () => instantSchema.parse("2026-09-20T02:00:00.000Z"),
    newId: (prefix: string) => `${prefix}_${String(++counter).padStart(6, "0")}`,
  };
});

const npm = (name: string, version = "1.0.0"): PackageSource => ({ kind: "npm", name, version });
const git = (url: string, ref = "v1.0.0"): PackageSource => ({ kind: "git", url, ref });
const folder: PackageSource = { kind: "local", path: "/home/someone/board" };

/** Install the way the node installs a fetched package: from its cached copy, naming the listed source. */
function install(listedSource: PackageSource, artifactPath: string): PackageGeneration {
  const entry: DirectoryEntry = {
    packageId: PACKAGE,
    version: "1.0.0",
    displayName: "Board",
    description: "A task board.",
    source: { kind: "local", path: artifactPath },
    publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
    preview: {},
    facets: ["ui"],
    isolations: [{ facetKind: "ui", isolation: "isolated-ui" }],
    platforms: ["linux-x64"],
    hostApi: { min: 1, max: 1 },
    permissionsSummary: [],
    riskTier: "isolated-ui",
    sizeBytes: 1024,
    digest: "sha256:published",
  };
  const outcome = installFromSource(deps, {
    source: { kind: "local", path: artifactPath },
    listedSource,
    directory: [entry],
    hostApi: 1,
    platform: "linux-x64",
    localDigest: "sha256:published",
    ownerPrincipalId: "prin_owner",
    requirementKey: `pkg:${PACKAGE}`,
    requestedCapabilityRefs: [],
    grantedCapabilities: [],
    isolationPlan: [{ facetKind: "ui", isolation: "isolated-ui" }],
    codeGeneration: "code_1",
    healthcheck: () => true,
    expiresAt: EXPIRES,
  });
  expect(outcome).toMatchObject({ ok: true });
  return activeGeneration(deps, PACKAGE, deps.nodeId)!;
}

/** The same install as a node made it before the source was recorded. */
function unrecorded(generation: PackageGeneration): PackageGeneration {
  const { fetchedFrom: _dropped, ...rest } = generation;
  return rest;
}

describe("an install that records its source", () => {
  it("takes an npm update only from the same npm name", () => {
    const identity = installedSourceIdentity(deps, install(npm("@example/board"), "/cache/board"));

    expect(identity).toEqual({ kind: "npm", name: "@example/board" });
    expect(takesFrom(identity, npm("@example/board", "2.0.0"))).toBe(true);
    expect(takesFrom(identity, npm("@someone-else/board"))).toBe(false);
    expect(takesFrom(identity, git(GIT_URL))).toBe(false);
    expect(takesFrom(identity, folder)).toBe(true);
  });

  it("takes a git update only from the same repository, whatever the ref, and keeps no password", () => {
    const identity = installedSourceIdentity(deps, install(git("https://user:secret@example.com/board.git"), "/cache/board"));

    expect(JSON.stringify(identity)).not.toContain("secret");
    expect(takesFrom(identity, git("https://user:secret@example.com/board.git", "v2.0.0"))).toBe(true);
    expect(takesFrom(identity, git("https://example.com/other.git"))).toBe(false);
    expect(takesFrom(identity, npm(PACKAGE))).toBe(false);
  });
});

describe("an install made before the source was recorded", () => {
  it("is read from the cache folder its plan installed from, under whatever data folder that was", () => {
    const path = cachedNpmPath("/old/data-root/package-cache", "@example/board", "1.0.0");
    const identity = installedSourceIdentity(deps, unrecorded(install(npm("@example/board"), path)));

    expect(identity).toMatchObject({ kind: "fetched-copy", registry: "npm" });
    expect(takesFrom(identity, npm("@example/board", "2.0.0"))).toBe(true);
    expect(takesFrom(identity, npm("@someone-else/board"))).toBe(false);
    expect(takesFrom(identity, git(GIT_URL))).toBe(false);
  });

  it("matches the git repository its cache folder was named after", () => {
    const path = cachedGitPath("/old/data-root/package-cache", GIT_URL, "v1.0.0");
    const identity = installedSourceIdentity(deps, unrecorded(install(git(GIT_URL), path)));

    expect(identity).toMatchObject({ kind: "fetched-copy", registry: "git" });
    expect(takesFrom(identity, git(GIT_URL, "v2.0.0"))).toBe(true);
    expect(takesFrom(identity, git("https://example.com/other.git"))).toBe(false);
    expect(takesFrom(identity, npm(PACKAGE))).toBe(false);
  });

  it("is a folder install when the plan installed from any other path", () => {
    const identity = installedSourceIdentity(deps, unrecorded(install(folder, "/home/someone/board")));

    expect(identity).toEqual({ kind: "local" });
    expect(takesFrom(identity, npm("@someone-else/board"))).toBe(true);
  });

  it("takes neither npm nor git when no consented plan says where it came from", () => {
    const generation = unrecorded(install(npm("@example/board"), "/cache/board"));
    deps.db.prepare("DELETE FROM install_plans").run();
    const identity = installedSourceIdentity(deps, generation);

    expect(identity).toEqual({ kind: "unknown" });
    expect(takesFrom(identity, npm("@example/board"))).toBe(false);
    expect(takesFrom(identity, git(GIT_URL))).toBe(false);
    expect(takesFrom(identity, folder)).toBe(true);
  });
});
