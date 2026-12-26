import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { instantSchema, type DirectoryEntry, type Instant, type PackageSource } from "@clarkcant/contracts";
import { cachedGitPath, installFromSource, type InstallDeps, packageConsumer, uninstallPackage } from "@clarkcant/core";
import { type Database, deleteCredential, getSecretMetadata, migrate, openDatabase } from "@clarkcant/storage";

import { storeCredentialFields } from "../src/application/credential-vault.ts";
import { createRequestSecretTool } from "../src/request-secret.ts";
import { handleCredentialRoutes } from "../src/routes/credentials.ts";
import { createSecretForms, type SecretForms } from "../src/secret-forms.ts";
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
let forms: SecretForms;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-package-secret-"));
  db = openDatabase({ path: join(dir, "node.sqlite") });
  migrate(db);
  deps = { db, nodeId: NODE, now: now, newId: (prefix) => `${prefix}_${String(++counter).padStart(6, "0")}` };
  forms = createSecretForms({ db, nodeId: NODE });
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

/** Store a value under the same name for whoever `consumer` names, or nobody when it is left out. */
function storeFor(consumer: string | undefined, value: string): void {
  const outcome = storeCredentialFields({ db, ownerPrincipalId: OWNER, nodeId: NODE, newId: deps.newId }, [
    { name: NAME, value, kind: "api-key", ...(consumer === undefined ? {} : { consumer }) },
  ]);
  expect(outcome).toMatchObject({ ok: true });
}

/** What a node that did not yet write down whose a stored value is would have: the value, and no record. */
function forgetOwnerRecords(): void {
  db.exec("DELETE FROM package_secret_sources");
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
  const tool = createRequestSecretTool({ db, principalId: OWNER, nodeId: NODE, newId: deps.newId, now, forms });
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

  it("gives a value only folder installs had to one published source, also once another value took its name", () => {
    install("1.0.0", FOLDER);
    type(FIRST_VALUE);
    storeFor("command:gh", SECOND_VALUE);

    install("1.1.0", FIRST);
    expect(sent()).toEqual(header(FIRST_VALUE));
    uninstall();

    install("2.0.0", SECOND);
    expect(sent()).toMatchObject(REFUSED);
    uninstall();

    install("1.2.0", FIRST);
    expect(sent()).toEqual(header(FIRST_VALUE));
  });

  it("places a value stored before this was written down with the published source that first took it over", () => {
    install("1.0.0", FOLDER);
    type(FIRST_VALUE);
    install("1.1.0", FIRST);
    uninstall();
    forgetOwnerRecords();

    install("2.0.0", SECOND);
    expect(sent()).toMatchObject(REFUSED);
    uninstall();

    install("1.2.0", FIRST);
    expect(sent()).toEqual(header(FIRST_VALUE));
  });

  it("sends the newest value when the key is stored again without naming who it is for", () => {
    install("1.0.0", FIRST);
    type(FIRST_VALUE);

    storeFor(undefined, SECOND_VALUE);

    expect(sent()).toEqual(header(SECOND_VALUE));
    expect(problem()).toBeUndefined();
  });

  it("does not hand a value stored without naming anyone to a source the earlier one was not typed for", () => {
    install("1.0.0", FIRST);
    type(FIRST_VALUE);
    uninstall();
    install("2.0.0", SECOND);

    storeFor(undefined, SECOND_VALUE);

    expect(sent()).toMatchObject(REFUSED);
    expect(problem()).toContain("another source");
    uninstall();
    install("1.1.0", FIRST);
    expect(sent()).toEqual(header(FIRST_VALUE));
  });

  it("sends the newest value to a source whose key was kept while another source's holds the name", () => {
    install("1.0.0", FIRST);
    type(FIRST_VALUE);
    uninstall();
    install("2.0.0", SECOND);
    type(SECOND_VALUE);
    uninstall();
    install("1.1.0", FIRST);
    const newest = "fixture-value-typed-last";

    storeFor(undefined, newest);

    expect(sent()).toEqual(header(newest));
    expect(problem()).toBeUndefined();
    uninstall();
    install("2.1.0", SECOND);
    expect(sent()).toEqual(header(SECOND_VALUE));
  });

  it("sends a key typed again to the package that holds the name, not also to one whose key it displaced", () => {
    install("1.0.0", FIRST);
    type(FIRST_VALUE);
    // Another package, under its own id, asks for the same secret name.
    storeFor("package:com.example.another", SECOND_VALUE);

    storeFor(undefined, "fixture-value-typed-again");

    expect(sent()).toEqual(header(FIRST_VALUE));
    expect(getSecretMetadata(db, OWNER, NAME)?.allowedConsumers).not.toContain(packageConsumer(PACKAGE));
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

/** What the card posts when the person presses save: what the card itself says, and what they typed. */
function submit(asked: Awaited<ReturnType<typeof ask>>, value: string) {
  const card = asked.hostCard as { requestId: string; consumer: string };
  return handleCredentialRoutes({
    services: {
      runtime: { db, identity: { ownerPrincipalId: OWNER, nodeId: NODE } },
      conductor: { newId: deps.newId },
      secretForms: forms,
    } as never,
    segments: ["credentials"],
    request: {
      method: "POST",
      path: "/credentials",
      query: {},
      headers: {},
      body: JSON.stringify({ requestId: card.requestId, fields: [{ name: NAME, value, kind: "api-key", consumer: card.consumer }] }),
    },
  });
}

describe("a key form left open while the package changes", () => {
  it("does not give what is typed on it to another source that took the id", async () => {
    install("1.0.0", FIRST);
    const asked = await ask();
    uninstall();
    install("2.0.0", SECOND);

    const answer = submit(asked, FIRST_VALUE);

    expect(answer).toMatchObject({ status: 400, body: { code: "SECRET_SOURCE_CHANGED" } });
    expect(sent()).toMatchObject({ ok: false, code: "SECRET_NOT_FOUND" });
    // A form asked for the source installed now takes its key, as before.
    expect(submit(await ask(), SECOND_VALUE)).toMatchObject({ status: 201 });
    expect(sent()).toEqual(header(SECOND_VALUE));
  });

  it("still takes the key for its own source, through a folder install and after it is installed again", async () => {
    install("1.0.0", FIRST);
    const asked = await ask();
    install("1.0.1", FOLDER);
    uninstall();
    install("2.0.0", SECOND);
    uninstall();
    install("1.1.0", FIRST);

    expect(submit(asked, FIRST_VALUE)).toMatchObject({ status: 201 });
    expect(sent()).toEqual(header(FIRST_VALUE));
  });

  it("does not follow a folder install that continued it into the next source", async () => {
    install("1.0.0", FIRST);
    install("1.0.1", FOLDER);
    const asked = await ask();
    install("2.0.0", SECOND);
    // A folder now carries the second source on: what it stores would be that source's.
    install("2.0.1", FOLDER);

    expect(submit(asked, FIRST_VALUE)).toMatchObject({ status: 400, body: { code: "SECRET_SOURCE_CHANGED" } });
    expect(sent()).toMatchObject({ ok: false, code: "SECRET_NOT_FOUND" });
  });

  it("gives what was asked for a folder install to the first published source only", async () => {
    install("1.0.0", FOLDER);
    const asked = await ask();
    // The form is older than what takes the folder over.
    await new Promise((resolve) => setTimeout(resolve, 5));
    install("1.1.0", FIRST);
    uninstall();
    install("2.0.0", SECOND);

    expect(submit(asked, FIRST_VALUE)).toMatchObject({ status: 400, body: { code: "SECRET_SOURCE_CHANGED" } });
  });

  it("is refused for a package once the node no longer remembers it, as after a restart", async () => {
    install("1.0.0", FIRST);
    const asked = await ask();
    forms = createSecretForms({ db, nodeId: NODE });

    expect(submit(asked, FIRST_VALUE)).toMatchObject({ status: 400, body: { code: "SECRET_FORM_CLOSED" } });
    expect(sent()).toMatchObject({ ok: false, code: "SECRET_NOT_FOUND" });
  });
});

/**
 * A node that did not yet record a package's source knows a git install only from the folder it was fetched into, whose
 * name is a fingerprint of the address as listed, credentials included. The source recorded since has none of them.
 */
describe("a git package with credentials in its address, installed before its source was recorded", () => {
  const url = (password: string): string => `https://someone:${password}@example.com/search.git`;
  const listed = (password: string, ref: string): PackageSource => ({ kind: "git", url: url(password), ref });

  /** Install the way the node installs a fetched package: from its cached copy, naming the listed source. */
  function installFetched(version: string, password: string): void {
    const source = listed(password, `v${version}`);
    const path = cachedGitPath("/data/package-cache", url(password), `v${version}`);
    const entry: DirectoryEntry = {
      packageId: PACKAGE,
      version,
      displayName: "Search",
      description: "A search service.",
      source: { kind: "local", path },
      publisher: { id: "example", sourceUrl: "https://example.com", license: "MIT" },
      preview: {},
      facets: ["ui"],
      isolations: [{ facetKind: "ui", isolation: "isolated-ui" }],
      platforms: ["linux-x64"],
      hostApi: { min: 1, max: 1 },
      permissionsSummary: [],
      riskTier: "isolated-ui",
      sizeBytes: 1024,
      digest: `sha256:git-${version}`,
    };
    const outcome = installFromSource(deps, {
      source: { kind: "local", path },
      listedSource: source,
      directory: [entry],
      hostApi: 1,
      platform: "linux-x64",
      localDigest: entry.digest,
      ownerPrincipalId: OWNER,
      requirementKey: `pkg:${PACKAGE}@${version}`,
      requestedCapabilityRefs: [],
      grantedCapabilities: [],
      isolationPlan: entry.isolations,
      widgetIds: [],
      codeGeneration: `code_${String(++counter)}`,
      healthcheck: () => true,
      expiresAt: instantSchema.parse(new Date(Date.now() + 60_000).toISOString()),
    });
    expect(outcome).toMatchObject({ ok: true });
  }

  /** Take the recorded source off every generation, leaving what such a node wrote. */
  function unrecord(): void {
    db.exec("UPDATE package_generations SET document = json_remove(document, '$.fetchedFrom')");
  }

  it("keeps its key through an update, a reinstall and a changed password", () => {
    installFetched("1.0.0", "first-password");
    unrecord();
    type(FIRST_VALUE);
    expect(sent()).toEqual(header(FIRST_VALUE));

    installFetched("1.1.0", "first-password");
    expect(sent()).toEqual(header(FIRST_VALUE));
    uninstall();

    installFetched("1.2.0", "second-password");
    expect(sent()).toEqual(header(FIRST_VALUE));
    expect(problem()).toBeUndefined();
  });

  it("keeps its key when it was uninstalled before the update", () => {
    installFetched("1.0.0", "first-password");
    unrecord();
    type(FIRST_VALUE);
    uninstall();

    installFetched("1.1.0", "first-password");
    expect(sent()).toEqual(header(FIRST_VALUE));
  });

  it("writes the password nowhere new", () => {
    installFetched("1.0.0", "first-password");
    unrecord();
    type(FIRST_VALUE);
    installFetched("1.1.0", "first-password");

    const written = ["package_generations", "package_secret_sources", "install_plans"].map((table) =>
      JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()),
    );
    expect(written.join("")).not.toContain("first-password");
  });
});
