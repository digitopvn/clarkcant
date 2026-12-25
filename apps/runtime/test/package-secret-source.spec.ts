import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { instantSchema, type DirectoryEntry, type Instant, type PackageSource } from "@clarkcant/contracts";
import { installFromSource, type InstallDeps, packageConsumer, uninstallPackage } from "@clarkcant/core";
import { type Database, deleteCredential, migrate, openDatabase } from "@clarkcant/storage";

import { storeCredentialFields } from "../src/application/credential-vault.ts";
import { createRequestSecretTool } from "../src/request-secret.ts";
import { createSecretBroker } from "../src/secret-broker.ts";
import { egressSecretProblem } from "../src/service-egress.ts";

/**
 * A key a person typed for a package belongs to the source that package was installed from.
 *
 * Another npm package or repository listed under the same id declares its own origins, so handing it the key would send
 * it there. It is refused, asked for its own, and the first source finds its own value again when installed again.
 */

const PACKAGE = "com.example.search";
const NAME = "SEARCH_API_KEY";
const OWNER = "owner_1";
const NODE = "node_1";
const FIRST_VALUE = "fixture-value-typed-for-the-first-source";
const SECOND_VALUE = "fixture-value-typed-for-the-second-source";

/** Where an install comes from: one of two npm packages listed under the same id, or a folder. */
const FIRST = (version: string): PackageSource => ({ kind: "npm", name: "search", version });
const SECOND = (version: string): PackageSource => ({ kind: "npm", name: "other-search", version });
const FOLDER = (): PackageSource => ({ kind: "local", path: "/srv/search" });

let dir: string;
let db: Database;
let counter = 0;
let deps: InstallDeps;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-package-secret-"));
  db = openDatabase({ path: join(dir, "node.sqlite") });
  migrate(db);
  deps = { db, nodeId: NODE, now: now, newId: (prefix) => `${prefix}_${String(++counter).padStart(6, "0")}` };
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function now(): Instant {
  return instantSchema.parse(new Date().toISOString());
}

function install(version: string, from: (version: string) => PackageSource): void {
  const source = from(version);
  const listed: DirectoryEntry = {
    packageId: PACKAGE,
    version,
    displayName: "Search",
    description: "A search service.",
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
  const outcome = installFromSource(deps, {
    source,
    directory: [listed],
    hostApi: 1,
    platform: "linux-x64",
    ...(source.kind === "local" ? { localDigest: listed.digest } : {}),
    ownerPrincipalId: OWNER,
    requirementKey: `pkg:${PACKAGE}@${version}`,
    requestedCapabilityRefs: [],
    grantedCapabilities: [],
    isolationPlan: listed.isolations,
    widgetIds: [],
    codeGeneration: `code_${String(++counter)}`,
    healthcheck: () => true,
    expiresAt: instantSchema.parse(new Date(Date.now() + 60_000).toISOString()),
  });
  expect(outcome).toMatchObject({ ok: true });
}

function uninstall(): void {
  expect(uninstallPackage(deps, { packageId: PACKAGE, widgetIds: [] })).toMatchObject({ ok: true });
}

function type(value: string): void {
  const outcome = storeCredentialFields(
    { db, ownerPrincipalId: OWNER, nodeId: NODE, newId: deps.newId },
    [{ name: NAME, value, kind: "api-key", consumer: packageConsumer(PACKAGE) }],
  );
  expect(outcome).toEqual({ ok: true, names: [NAME] });
}

/** What the host would put on the package's request now. */
function sent(): unknown {
  return createSecretBroker({ db, principalId: OWNER, nodeId: NODE, now }).headersFor(
    { name: NAME, consumer: packageConsumer(PACKAGE) },
    "authorization",
  );
}

const header = (value: string): unknown => ({ ok: true, headers: { authorization: value } });
const REFUSED = { ok: false, code: "CONSUMER_NOT_ALLOWED" };
const problem = (): string | undefined => egressSecretProblem({ db, principalId: OWNER, nodeId: NODE }, PACKAGE, NAME);

async function ask() {
  const tool = createRequestSecretTool({ db, principalId: OWNER, nodeId: NODE, newId: deps.newId, now });
  return await tool.execute({
    name: NAME,
    label: "Search key",
    description: "The search service needs it.",
    secretKind: "api-key",
    consumer: packageConsumer(PACKAGE),
  });
}

describe("a key typed for a package", () => {
  it("goes only to the source it was typed for, and comes back with that source", async () => {
    install("1.0.0", FIRST);
    type(FIRST_VALUE);
    expect(sent()).toEqual(header(FIRST_VALUE));
    uninstall();

    install("2.0.0", SECOND);
    expect(sent()).toMatchObject(REFUSED);
    expect(problem()).toBe(`the secret ${NAME} was stored for this package as installed from another source; enter it again for this one`);
    const asked = await ask();
    expect(asked.hostCard).toMatchObject({ type: "credential-card" });
    expect(JSON.stringify(asked)).not.toContain(FIRST_VALUE);

    // The second source gets its own, and the first one's is not lost to it.
    type(SECOND_VALUE);
    expect(sent()).toEqual(header(SECOND_VALUE));
    expect(problem()).toBeUndefined();
    expect((await ask()).hostCard).toBeUndefined();
    uninstall();

    install("1.1.0", FIRST);
    expect(sent()).toEqual(header(FIRST_VALUE));
    expect(problem()).toBeUndefined();
    uninstall();

    install("2.1.0", SECOND);
    expect(sent()).toEqual(header(SECOND_VALUE));
  });

  it("is not carried to another source by a folder install in between", () => {
    install("1.0.0", FIRST);
    type(FIRST_VALUE);
    install("1.0.1", FOLDER);
    expect(sent()).toEqual(header(FIRST_VALUE));

    install("2.0.0", SECOND);
    expect(sent()).toMatchObject(REFUSED);
    uninstall();

    install("1.1.0", FIRST);
    expect(sent()).toEqual(header(FIRST_VALUE));
  });

  it("goes to the first published source when only a folder install ever had it", () => {
    install("1.0.0", FOLDER);
    type(FIRST_VALUE);
    uninstall();

    install("1.1.0", FIRST);
    expect(sent()).toEqual(header(FIRST_VALUE));
    uninstall();

    install("2.0.0", SECOND);
    expect(sent()).toMatchObject(REFUSED);
  });

  it("stays the package's own when another value is stored under its name for someone else", () => {
    install("1.0.0", FIRST);
    type(FIRST_VALUE);
    const stored = storeCredentialFields({ db, ownerPrincipalId: OWNER, nodeId: NODE, newId: deps.newId }, [
      { name: NAME, value: SECOND_VALUE, kind: "api-key", consumer: "command:gh" },
    ]);
    expect(stored).toMatchObject({ ok: true });

    expect(sent()).toEqual(header(FIRST_VALUE));
    expect(problem()).toBeUndefined();
  });

  it("takes the values kept for other sources with it when a build that does not know them deletes the key", () => {
    install("1.0.0", FIRST);
    type(FIRST_VALUE);
    uninstall();
    install("2.0.0", SECOND);
    type(SECOND_VALUE);
    const kept = (): unknown => db.prepare("SELECT COUNT(*) AS n FROM package_kept_secrets").get();
    expect(kept()).toEqual({ n: 1 });

    db.prepare("DELETE FROM credentials WHERE principal_id = ? AND name = ?").run(OWNER, NAME);

    expect(kept()).toEqual({ n: 0 });
  });

  it("is gone for every source once the person deletes it", () => {
    install("1.0.0", FIRST);
    type(FIRST_VALUE);
    uninstall();
    install("2.0.0", SECOND);
    type(SECOND_VALUE);

    expect(deleteCredential(db, OWNER, NAME)).toBe(true);
    uninstall();
    install("1.1.0", FIRST);
    expect(sent()).toMatchObject({ ok: false, code: "SECRET_NOT_FOUND" });
  });
});
