import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_EXECUTION_POLICY_CONFIG, type WidgetDefinition } from "@clarkcant/contracts";
import {
  BUNDLED_PACKAGES,
  EXECUTION_POLICY_PREFERENCE_KEY,
  activeGeneration,
  cachedLocalSnapshotPath,
  createInstance,
  initialiseState,
  writeRegisteredPreference,
} from "@clarkcant/core";
import { allRows, oneRow } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { syncBundledPackages } from "../src/application/bundled-packages.ts";
import { packageInstallDepsOf } from "../src/application/package-install.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/**
 * The packages that ship with the app, on a node: installed on a fresh data folder through the ordinary install path,
 * kept at the app's copy after an update, and left removed once the person removes one.
 */

const APP_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const AT = "2026-12-24T06:00:00.000Z";
const EDITOR = "com.clarkcant.reference.text-editor";
const SHEET = "com.clarkcant.reference.spreadsheet";
const STUDIO = "com.clarkcant.reference.studio";
const ENV_KEYS = ["CC_BUILTIN_PACKAGES", "CC_DIRECTORY_INDEX", "CC_DIRECTORY_MARKETPLACES", "CC_OFFICIAL_MARKETPLACE"] as const;

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
const previousEnv = new Map<string, string | undefined>();

function boot(): void {
  services = bootNodeServices({ dataDir: join(dir, "data"), label: "built-in packages test node" });
  deps = { services, now: () => AT as never };
}

/** Another start of the node on the same data folder. */
function restart(): void {
  services.runtime.close();
  boot();
}

/** The app as it would be shipped: its own copy of the bundled folders, edited by `change`. */
function appCopy(name: string, change?: (packageRoot: (packageId: string) => string) => void): string {
  const root = join(dir, name);
  const at = (packageId: string): string => {
    const bundled = BUNDLED_PACKAGES.find((entry) => entry.packageId === packageId);
    if (bundled === undefined) throw new Error(`${packageId} is not bundled`);
    return join(root, bundled.path);
  };
  for (const { packageId, path } of BUNDLED_PACKAGES) cpSync(join(APP_ROOT, path), at(packageId), { recursive: true });
  change?.(at);
  return root;
}

const CHANGE = "// changed in an update\n";
/** An app update that changed the editor's files and left its version alone. */
const editEditor = (packageRoot: (packageId: string) => string): void =>
  writeFileSync(join(packageRoot(EDITOR), "widgets", "document", "text.js"), CHANGE, { flag: "a" });

function bumpEditor(version: string): (packageRoot: (packageId: string) => string) => void {
  return (packageRoot) => {
    const path = join(packageRoot(EDITOR), "clarkcant.json");
    const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...manifest, version }));
    writeFileSync(join(packageRoot(EDITOR), "widgets", "document", "text.js"), "// changed in an update\n", { flag: "a" });
  };
}

const sync = () => syncBundledPackages(packageInstallDepsOf(services));
const outcomes = async () => Object.fromEntries((await sync()).map((report) => [report.packageId, report.outcome]));
const active = (packageId: string) =>
  activeGeneration(
    { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => AT as never, newId: services.conductor.newId },
    packageId,
    services.runtime.identity.nodeId,
  );
const all = (outcome: string) => ({ [EDITOR]: outcome, [SHEET]: outcome, [STUDIO]: outcome });

async function send(method: "GET" | "POST", path: string, body?: unknown): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

const change = (action: string, packageId: string) => send("POST", `/packages/${encodeURIComponent(packageId)}/${action}`);
const live = (instanceId: string) => send("GET", `/conversations/conv_1/widgets/${instanceId}/live`);

function setPolicy(policy: Partial<typeof DEFAULT_EXECUTION_POLICY_CONFIG>): void {
  writeRegisteredPreference(
    { db: services.runtime.db, now: () => AT as never },
    {
      principalId: services.runtime.identity.ownerPrincipalId,
      key: EXECUTION_POLICY_PREFERENCE_KEY,
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, ...policy },
      source: "user",
    },
  );
}

const pending = () =>
  allRows<{ approval_id: string; operation_digest: string }>(
    services.runtime.db,
    "SELECT approval_id, operation_digest FROM approvals WHERE decision = 'pending' ORDER BY requested_at, approval_id",
  );

async function decide(packageId: string, decision: "granted" | "denied"): Promise<GatewayResponse> {
  const asked = oneRow<{ approvalId: string }>(
    services.runtime.db,
    `SELECT json_extract(document, '$.approvalId') AS approvalId FROM events
      WHERE json_extract(document, '$.packageId') = ? AND json_extract(document, '$.result') = 'asked'
      ORDER BY json_extract(document, '$.approvalId') IN (SELECT approval_id FROM approvals WHERE decision = 'pending') DESC`,
    packageId,
  );
  const approval = pending().find((row) => row.approval_id === asked?.approvalId);
  return send("POST", `/packages/approvals/${approval?.approval_id ?? ""}/decision`, { decision, digest: approval?.operation_digest });
}

/**
 * The editor in use, through every way the node reads an installed package: its widget's frame, the file that frame
 * imports, the library's definitions and the package's files. Answers the text of the file served.
 */
async function editorInUse(instanceId: string): Promise<string> {
  const shown = await live(instanceId);
  expect(shown.body).toMatchObject({ state: { name: "kept notes" }, stateStatus: { kind: "writable" } });
  const url = (shown.body as { frame: { url: string } }).frame.url;
  expect((await send("GET", url)).status).toBe(200);
  const imported = await send("GET", url.replace(/[^/]+$/u, "text.js"));
  expect(imported.status).toBe(200);

  const listed = (await send("GET", "/packages/widgets")).body as { packages: { packageId: string; ok: boolean }[] };
  expect(listed.packages.find((entry) => entry.packageId === EDITOR)).toMatchObject({ ok: true });
  const version = active(EDITOR)?.version ?? "";
  expect((await send("GET", `/packages/${EDITOR}/${version}/files/widgets/document/text.js`)).status).toBe(200);
  return Buffer.from(imported.binary?.bytes ?? []).toString("utf8");
}

/** A document widget a person has worked in. */
function documentWithState(): string {
  const definition = JSON.parse(
    readFileSync(join(APP_ROOT, "examples/reference-apps/text-editor/widgets/document/widget.json"), "utf8"),
  ) as WidgetDefinition;
  const { instanceId } = createInstance(services.conductor, {
    definition,
    packageDigest: active(EDITOR)?.digest ?? "",
    ownerPrincipalId: services.runtime.identity.ownerPrincipalId as never,
    props: { title: "Notes" },
  });
  initialiseState(services.conductor, { instanceId, body: { name: "kept notes" }, stateVersion: definition.stateVersion ?? 0 });
  services.runtime.db
    .prepare("INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)")
    .run("conv_1", services.runtime.identity.nodeId, AT, AT);
  return instanceId;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-bundled-"));
  for (const key of ENV_KEYS) previousEnv.set(key, process.env[key]);
  delete process.env["CC_DIRECTORY_INDEX"];
  delete process.env["CC_DIRECTORY_MARKETPLACES"];
  process.env["CC_OFFICIAL_MARKETPLACE"] = "off";
  process.env["CC_BUILTIN_PACKAGES"] = APP_ROOT;
  boot();
});

afterEach(async () => {
  for (const key of ENV_KEYS) {
    const value = previousEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  services.runtime.close();
  // The database's files were just closed, and Windows can hold one a moment longer.
  await removeTestDirectory(dir);
});

describe("the packages the app ships, on a node", () => {
  it("installs each one on a fresh data folder from the node's own copy, and only once", async () => {
    expect(await outcomes()).toEqual(all("installed"));
    for (const packageId of [EDITOR, SHEET, STUDIO]) {
      const generation = active(packageId);
      expect(generation?.directorySource).toMatchObject({ id: "bundled", kind: "bundled" });
      expect(generation?.grantedCapabilities).toEqual([]);
      const copy = cachedLocalSnapshotPath(join(services.runtime.dataDir, "package-cache"), generation?.snapshotDigest ?? "");
      expect(readFileSync(join(copy ?? "", "clarkcant.json"), "utf8")).toContain(packageId);
    }
    expect((await send("GET", "/packages")).status).toBe(200);
    restart();
    expect(await outcomes()).toEqual(all("current"));
  });

  it("does nothing when built-in packages are turned off", async () => {
    process.env["CC_BUILTIN_PACKAGES"] = "off";
    expect(await sync()).toEqual([]);
    expect(active(EDITOR)).toBeUndefined();
  });

  it("keeps a removed one removed across a restart and an app update, until the person restores it", async () => {
    await sync();
    const instanceId = documentWithState();
    expect((await change("uninstall", EDITOR)).body).toMatchObject({ action: "uninstall", instancesOffline: 1, statesKept: 1 });

    restart();
    expect(await outcomes()).toEqual({ [EDITOR]: "removed", [SHEET]: "current", [STUDIO]: "current" });

    process.env["CC_BUILTIN_PACKAGES"] = appCopy("app-next", bumpEditor("1.1.0"));
    restart();
    expect(await outcomes()).toEqual({ [EDITOR]: "removed", [SHEET]: "current", [STUDIO]: "current" });
    expect(active(EDITOR)).toBeUndefined();

    // The removed copy's files are not listed any more, so restoring installs the copy this app ships.
    expect((await change("restore", EDITOR)).body).toMatchObject({
      action: "restore",
      activeVersion: "1.1.0",
      instancesRestored: 1,
      statesKept: 1,
    });
    expect((await live(instanceId)).body).toMatchObject({ state: { name: "kept notes" }, stateStatus: { kind: "writable" } });
  });

  it("follows an app update while keeping what the person made in its widgets", async () => {
    await sync();
    const before = active(EDITOR);
    const instanceId = documentWithState();

    process.env["CC_BUILTIN_PACKAGES"] = appCopy("app-next", bumpEditor("1.1.0"));
    restart();
    expect(await outcomes()).toEqual({ [EDITOR]: "updated", [SHEET]: "current", [STUDIO]: "current" });
    expect(active(EDITOR)).toMatchObject({ version: "1.1.0", directorySource: { id: "bundled" } });
    expect(active(EDITOR)?.digest).not.toBe(before?.digest);

    const shown = await live(instanceId);
    expect(shown.body).toMatchObject({ state: { name: "kept notes" }, stateStatus: { kind: "writable" } });
    expect((shown.body as { frame: unknown }).frame).not.toBeNull();
    // Rolling back would need files the app no longer ships, so it is not offered.
    expect((await change("rollback", EDITOR)).status).toBeGreaterThanOrEqual(400);
  });

  it("leaves a package the person installed from their own source alone", async () => {
    const index = join(dir, "index.json");
    const root = appCopy("own", bumpEditor("3.0.0"));
    const own = JSON.parse(readFileSync(join(APP_ROOT, "apps/web/e2e/fixtures/directory.json"), "utf8")) as {
      packageId: string;
      source: unknown;
      version: string;
    }[];
    const listing = own.find((entry) => entry.packageId === EDITOR);
    writeFileSync(
      index,
      JSON.stringify([
        { ...listing, version: "3.0.0", source: { kind: "local", path: join(root, "examples/reference-apps/text-editor") } },
      ]),
    );
    process.env["CC_DIRECTORY_INDEX"] = index;
    const installed = await send("POST", "/packages/install", { packageId: EDITOR, version: "3.0.0", sourceId: "local" });
    expect(installed.status).toBeLessThan(300);

    expect(await outcomes()).toMatchObject({ [EDITOR]: "not-listed", [SHEET]: "installed", [STUDIO]: "installed" });
    delete process.env["CC_DIRECTORY_INDEX"];
    expect(await outcomes()).toMatchObject({ [EDITOR]: "another-source" });
    expect(active(EDITOR)?.version).toBe("3.0.0");
  });

  it("asks when the policy asks, keeps one question per package, and does not ask again after a no", async () => {
    writeRegisteredPreference(
      { db: services.runtime.db, now: () => AT as never },
      {
        principalId: services.runtime.identity.ownerPrincipalId,
        key: EXECUTION_POLICY_PREFERENCE_KEY,
        value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" },
        source: "user",
      },
    );
    expect(await outcomes()).toEqual(all("asked"));
    expect(active(EDITOR)).toBeUndefined();
    expect(await outcomes()).toEqual(all("asked"));
    const pending = () =>
      allRows<{ approval_id: string; operation_digest: string }>(
        services.runtime.db,
        "SELECT approval_id, operation_digest FROM approvals WHERE decision = 'pending' ORDER BY requested_at, approval_id",
      );
    expect(pending()).toHaveLength(3);

    const approvalFor = (packageId: string) => {
      const asked = oneRow<{ approvalId: string }>(
        services.runtime.db,
        `SELECT json_extract(document, '$.approvalId') AS approvalId FROM events
          WHERE json_extract(document, '$.packageId') = ? AND json_extract(document, '$.result') = 'asked'`,
        packageId,
      );
      return pending().find((row) => row.approval_id === asked?.approvalId);
    };
    const decide = async (packageId: string, decision: "granted" | "denied") => {
      const approval = approvalFor(packageId);
      return send("POST", `/packages/approvals/${approval?.approval_id ?? ""}/decision`, {
        decision,
        digest: approval?.operation_digest,
      });
    };
    expect((await decide(EDITOR, "denied")).status).toBe(200);
    expect((await decide(SHEET, "granted")).status).toBe(200);

    restart();
    expect(await outcomes()).toEqual({ [EDITOR]: "declined", [SHEET]: "current", [STUDIO]: "asked" });
    expect(active(EDITOR)).toBeUndefined();
    expect(pending()).toHaveLength(1);
  });

  it("is refused by a rule that forbids installing, and says so", async () => {
    writeRegisteredPreference(
      { db: services.runtime.db, now: () => AT as never },
      {
        principalId: services.runtime.identity.ownerPrincipalId,
        key: EXECUTION_POLICY_PREFERENCE_KEY,
        value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, prohibition: "all" },
        source: "user",
      },
    );
    expect(await outcomes()).toEqual(all("refused"));
    expect(active(EDITOR)).toBeUndefined();
  });

  it("keeps the editor in use while an update to it waits, and after the person says no", async () => {
    await sync();
    const before = active(EDITOR);
    const instanceId = documentWithState();
    setPolicy({ mode: "ask" });

    // The same version with other files: every change to a built-in that keeps its version.
    process.env["CC_BUILTIN_PACKAGES"] = appCopy("app-next", editEditor);
    restart();
    expect((await outcomes())[EDITOR]).toBe("asked");
    // A question nobody has answered, which is also what one that ran out leaves until the next start.
    expect(await editorInUse(instanceId)).not.toContain(CHANGE);

    expect((await decide(EDITOR, "denied")).status).toBe(200);
    restart();
    expect((await outcomes())[EDITOR]).toBe("declined");
    expect(await editorInUse(instanceId)).not.toContain(CHANGE);
    expect(active(EDITOR)?.digest).toBe(before?.digest);
  });

  it("serves the new copy once the person says yes to the update", async () => {
    await sync();
    const instanceId = documentWithState();
    setPolicy({ mode: "ask" });
    process.env["CC_BUILTIN_PACKAGES"] = appCopy("app-next", editEditor);
    restart();
    expect((await outcomes())[EDITOR]).toBe("asked");
    expect((await decide(EDITOR, "granted")).status).toBe(200);
    expect(await editorInUse(instanceId)).toContain(CHANGE);
    expect((await outcomes())[EDITOR]).toBe("current");
  });

  it("keeps the editor in use when a newer version is refused by a rule", async () => {
    await sync();
    const instanceId = documentWithState();
    setPolicy({ prohibition: "all" });
    process.env["CC_BUILTIN_PACKAGES"] = appCopy("app-next", bumpEditor("1.1.0"));
    restart();
    expect((await outcomes())[EDITOR]).toBe("refused");
    expect(await editorInUse(instanceId)).not.toContain(CHANGE);
    expect(active(EDITOR)?.version).toBe("1.0.0");
  });

  it("keeps the installed editor in use when built-in packages are turned off", async () => {
    await sync();
    const instanceId = documentWithState();
    process.env["CC_BUILTIN_PACKAGES"] = "off";
    restart();
    await editorInUse(instanceId);
  });

  it("keeps the installed editor in use when another source lists its id with other files", async () => {
    await sync();
    const instanceId = documentWithState();
    const own = appCopy("own", editEditor);
    const index = join(dir, "index.json");
    const fixture = JSON.parse(readFileSync(join(APP_ROOT, "apps/web/e2e/fixtures/directory.json"), "utf8")) as {
      packageId: string;
    }[];
    writeFileSync(
      index,
      JSON.stringify([
        { ...fixture.find((entry) => entry.packageId === EDITOR), source: { kind: "local", path: join(own, "examples/reference-apps/text-editor") } },
      ]),
    );
    process.env["CC_DIRECTORY_INDEX"] = index;
    restart();
    expect((await outcomes())[EDITOR]).toBe("not-listed");
    expect(await editorInUse(instanceId)).not.toContain(CHANGE);
  });

  it("lists the files an install copies, so pack output and dependencies do not stop one", async () => {
    // What a checkout that has packed or installed inside a shipped folder looks like.
    process.env["CC_BUILTIN_PACKAGES"] = appCopy("checkout", (packageRoot) => {
      mkdirSync(join(packageRoot(EDITOR), "dist"), { recursive: true });
      writeFileSync(join(packageRoot(EDITOR), "dist", "x.tgz"), "packed");
      mkdirSync(join(packageRoot(SHEET), "node_modules", "left-out"), { recursive: true });
      writeFileSync(join(packageRoot(SHEET), "node_modules", "left-out", "index.js"), "module.exports = 1;\n");
    });
    expect(await outcomes()).toEqual(all("installed"));
    expect(await outcomes()).toEqual(all("current"));
  });
});
