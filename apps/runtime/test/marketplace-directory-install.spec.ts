import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_EXECUTION_POLICY_CONFIG,
  directoryEntrySchema,
  inboxResponseSchema,
  messageBlockSchema,
  type DirectoryEntry,
  type Instant,
} from "@clarkcant/contracts";
import {
  DIRECTORY_FEED_FORMAT,
  EXECUTION_POLICY_PREFERENCE_KEY,
  customFeedId,
  feedLabel,
  listInstalledPackages,
  refreshDirectory,
  writeRegisteredPreference,
} from "@clarkcant/core";
import { startFakeNpmRegistry } from "@clarkcant/core/test-support/fake-npm-registry";

import { runCli } from "../../../packages/widget-cli/src/cli.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { createSearchDirectoryTool } from "../src/search-directory-tool.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { runUpdateCheckOnce } from "../src/update-checks.ts";

/**
 * A package listed by a remote marketplace, installed through the one install route.
 *
 * The author flow (`clark widget init` → `publish`) produces the archive and its directory entry; a fake npm registry
 * serves the archive, and a marketplace feed on this machine's loopback serves the entry — the same shape the official
 * Marketplace's feed is specified to have. Nothing is configured on the node but the feed's address, so what passes here
 * is discovery from a marketplace, fetch from npm and verification by the node, with no hand-written index between them.
 */

const AT = "2026-10-07T05:00:00.000Z";

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
const restoreEnv: Record<string, string | undefined> = {};
const servers: Server[] = [];

function setEnv(name: string, value: string): void {
  if (!(name in restoreEnv)) restoreEnv[name] = process.env[name];
  process.env[name] = value;
}

/** A loopback feed that serves entries or drops each connection until teardown. */
async function startFeed(entries: unknown[] | "unavailable"): Promise<{ url: string; requests: () => number }> {
  let count = 0;
  const server = createServer((request, response) => {
    count += 1;
    if (entries === "unavailable") {
      // Keep the port bound so another feed cannot take over this address.
      request.socket.destroy();
      return;
    }
    if (request.url?.startsWith("/api/v1/directory") !== true) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ format: DIRECTORY_FEED_FORMAT, entries, nextCursor: null }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the feed did not bind");
  return { url: `http://127.0.0.1:${String(address.port)}/api/v1/directory`, requests: () => count };
}

async function authorPackage(): Promise<{ entry: DirectoryEntry; tarball: Buffer; authorDigest: string }> {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const root = join(dir, "author", "quick-notes");
  expect(await runCli(["widget", "init", root])).toBe(0);
  expect(await runCli(["widget", "publish", root])).toBe(0);
  vi.restoreAllMocks();
  const entry = directoryEntrySchema.parse(JSON.parse(readFileSync(join(root, "dist", "directory-entry.json"), "utf8")));
  const artifact = JSON.parse(readFileSync(join(root, "dist", "artifact.json"), "utf8")) as {
    authorDigest: string;
    npm: { tarball: string };
  };
  return { entry, tarball: readFileSync(join(root, "dist", artifact.npm.tarball)), authorDigest: artifact.authorDigest };
}

async function install(entry: Pick<DirectoryEntry, "packageId" | "version">, sourceId?: string): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method: "POST",
    path: "/packages/install",
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
    body: JSON.stringify({ packageId: entry.packageId, version: entry.version, ...(sourceId === undefined ? {} : { sourceId }) }),
  });
}

/** A request through the gateway with the node's own token, as the app sends it. */
async function call(method: string, path: string, body?: Record<string, unknown>): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

/** The person's policy asks before anything is written locally, which is the category an install is decided in. */
function askBeforeInstalling(): void {
  const written = writeRegisteredPreference(
    { db: services.runtime.db, now: () => AT as Instant },
    {
      principalId: services.runtime.identity.ownerPrincipalId,
      key: EXECUTION_POLICY_PREFERENCE_KEY,
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "ask" }] },
      source: "user",
    },
  );
  if (!written.ok) throw new Error(written.message);
}

function installedSource(packageId: string) {
  return listInstalledPackages({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    now: () => AT as never,
    newId: (prefix: string) => `${prefix}_x`,
  }).find((installed) => installed.packageId === packageId)?.directorySource;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-marketplace-install-"));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "marketplace install test node" });
  deps = { services, now: () => AT as never };
  // Only the feed under test: no index file, and never the live Marketplace.
  setEnv("CC_OFFICIAL_MARKETPLACE", "off");
  setEnv("CC_DIRECTORY_INDEX", "");
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const [name, value] of Object.entries(restoreEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    delete restoreEnv[name];
  }
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("installing a package a marketplace lists", () => {
  it("fetches the listing on demand and installs the exact npm version through the canonical route", async () => {
    const { entry, tarball } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      const feed = await startFeed([entry]);
      setEnv("CC_DIRECTORY_MARKETPLACES", feed.url);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);

      const response = await install(entry);

      expect(response.status).toBe(200);
      const body = response.body as Record<string, unknown>;
      expect((body["installed"] as Record<string, unknown>)["packageId"]).toBe(entry.packageId);
      expect(body["state"]).toBe("active");
      // The listing was fetched because the install asked for it; nothing was fetched before.
      expect(feed.requests()).toBe(1);
    } finally {
      await registry.close();
    }
  });

  it("refuses a listing whose digest is not the archive's, whatever the marketplace says", async () => {
    const { entry, tarball, authorDigest } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      const tampered = { ...entry, digest: authorDigest };
      const feed = await startFeed([tampered]);
      setEnv("CC_DIRECTORY_MARKETPLACES", feed.url);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);

      const response = await install(tampered);

      expect(response.status).toBe(409);
      expect((response.body as Record<string, unknown>)["code"]).toBe("DIGEST_MISMATCH");
      expect(JSON.stringify(response.body)).not.toContain("generationId");
    } finally {
      await registry.close();
    }
  });

  it("says the marketplace could not be reached rather than that the package does not exist", async () => {
    const feed = await startFeed("unavailable");
    setEnv("CC_DIRECTORY_MARKETPLACES", feed.url);

    const response = await install({ packageId: "com.example.quick-notes", version: "1.0.0" });

    expect(response.status).toBe(409);
    const body = response.body as Record<string, unknown>;
    expect(body["code"]).toBe("DIRECTORY_UNREADABLE");
    expect(String(body["message"])).toContain("could not reach 127.0.0.1");
  });
});

describe("which source a package is installed from", () => {
  it("keeps a broken index file fatal instead of installing a marketplace's listing of the same id", async () => {
    const { entry } = await authorPackage();
    const feed = await startFeed([{ ...entry, version: "9.0.0" }]);
    const indexPath = join(dir, "index.json");
    writeFileSync(indexPath, "[ {broken");
    setEnv("CC_DIRECTORY_INDEX", indexPath);
    setEnv("CC_DIRECTORY_MARKETPLACES", feed.url);

    const response = await install({ packageId: entry.packageId, version: "9.0.0" });

    expect(response.status).toBe(409);
    expect((response.body as Record<string, unknown>)["code"]).toBe("DIRECTORY_UNREADABLE");
    expect(installedSource(entry.packageId)).toBeUndefined();
  });

  it("does not let a later catalog stand in for an earlier one that was never read, unless the person picks its listing", async () => {
    const { entry, tarball } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      const first = await startFeed("unavailable");
      const second = await startFeed([entry]);
      setEnv("CC_DIRECTORY_MARKETPLACES", `${first.url} ${second.url}`);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);

      const unchosen = await install(entry);
      expect(first.requests()).toBeGreaterThan(0);
      expect(unchosen.status).toBe(409);
      const refusal = unchosen.body as Record<string, unknown>;
      expect(refusal["code"]).toBe("DIRECTORY_SOURCE_UNREAD");
      expect(String(refusal["message"])).toContain("could not be read");
      expect(installedSource(entry.packageId)).toBeUndefined();

      // A row on a search card names its source; pressing Install there is the person's choice of that source.
      const wrongRow = await install(entry, customFeedId(first.url));
      expect(wrongRow.status).toBe(409);
      expect((wrongRow.body as Record<string, unknown>)["code"]).toBe("DIRECTORY_SOURCE_CHANGED");

      const chosen = await install(entry, customFeedId(second.url));
      expect(chosen.status).toBe(200);
      expect(installedSource(entry.packageId)).toMatchObject({ id: customFeedId(second.url), kind: "custom-marketplace" });
    } finally {
      await registry.close();
    }
  });

  it("records the source at install, and refuses the same id from another source unless the person picks it", async () => {
    const { entry, tarball } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      const mine = await startFeed([entry]);
      setEnv("CC_DIRECTORY_MARKETPLACES", mine.url);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);
      expect((await install(entry)).status).toBe(200);
      expect(installedSource(entry.packageId)).toMatchObject({ id: customFeedId(mine.url) });

      // Now only another catalog lists the same id.
      const theirs = await startFeed([entry]);
      setEnv("CC_DIRECTORY_MARKETPLACES", theirs.url);
      const crossed = await install(entry);
      expect(crossed.status).toBe(409);
      const refusal = crossed.body as Record<string, unknown>;
      expect(refusal["code"]).toBe("DIRECTORY_SOURCE_CHANGED");
      expect(String(refusal["message"])).toContain("was installed from 127.0.0.1");
      expect(installedSource(entry.packageId)).toMatchObject({ id: customFeedId(mine.url) });
    } finally {
      await registry.close();
    }
  });

  it("keeps the source after the feed's token changes, on the card, the update check and another install", async () => {
    const { entry, tarball } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      askBeforeInstalling();
      const feed = await startFeed([entry]);
      // Built here: a token that changes between the two addresses of one feed.
      const addressed = (turn: string) => `${feed.url}?token=${turn}-${String(Date.now())}`;
      const before = addressed("before");
      setEnv("CC_DIRECTORY_MARKETPLACES", before);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);
      const asked = await install(entry, customFeedId(before));
      expect(asked.status).toBe(202);
      const inbox = inboxResponseSchema.parse((await call("GET", "/inbox")).body);
      const [question] = inbox.waiting.filter((item) => item.kind === "install-approval");
      expect(question?.kind === "install-approval" ? question.directorySource : undefined).toEqual({
        id: customFeedId(before),
        kind: "custom-marketplace",
        label: feedLabel(before),
      });
      expect(JSON.stringify(inbox)).not.toContain("token=");

      setEnv("CC_DIRECTORY_MARKETPLACES", addressed("after"));
      const approvalId = (asked.body as { approvalId: string }).approvalId;
      // The new address has not been fetched yet; installing asks it, and the question is still about the same source.
      expect((await install(entry)).status).toBe(202);
      const granted = await call("POST", `/packages/approvals/${approvalId}/decision`, { decision: "granted", digest: entry.digest });
      expect(granted.status).toBe(200);
      expect(installedSource(entry.packageId)).toMatchObject({ id: customFeedId(before) });
    } finally {
      await registry.close();
    }
  });

  it("records the source the person was asked about, and refuses the approval once another source owns the listing", async () => {
    const { entry, tarball } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      askBeforeInstalling();
      const first = await startFeed([entry]);
      setEnv("CC_DIRECTORY_MARKETPLACES", first.url);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);
      const askedFirst = await install(entry, customFeedId(first.url));
      expect(askedFirst.status).toBe(202);
      const firstApproval = (askedFirst.body as { approvalId: string }).approvalId;

      // Another catalog now serves the identical bytes, and the person is asked again about that one.
      const second = await startFeed([entry]);
      setEnv("CC_DIRECTORY_MARKETPLACES", second.url);
      const askedSecond = await install(entry, customFeedId(second.url));
      expect(askedSecond.status).toBe(202);
      const secondApproval = (askedSecond.body as { approvalId: string }).approvalId;
      expect(secondApproval).not.toBe(firstApproval);
      const inbox = inboxResponseSchema.parse((await call("GET", "/inbox")).body);
      expect(inbox.waiting.filter((item) => item.kind === "install-approval").map((item) => item.approvalId)).toEqual([
        secondApproval,
      ]);

      const stale = await call("POST", `/packages/approvals/${firstApproval}/decision`, { decision: "granted", digest: entry.digest });
      expect(stale.status).toBe(409);
      expect((stale.body as Record<string, unknown>)["code"]).toBe("DIRECTORY_SOURCE_CHANGED");
      expect(installedSource(entry.packageId)).toBeUndefined();

      const current = await call("POST", `/packages/approvals/${secondApproval}/decision`, { decision: "granted", digest: entry.digest });
      expect(current.status).toBe(200);
      expect(installedSource(entry.packageId)).toMatchObject({ id: customFeedId(second.url) });
    } finally {
      await registry.close();
    }
  });

  it("offers a package installed before sources were recorded no update from a marketplace when the index file does not list it", async () => {
    const { entry, tarball } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      const feed = await startFeed([entry]);
      setEnv("CC_DIRECTORY_MARKETPLACES", feed.url);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);
      expect((await install(entry)).status).toBe(200);
      // As a generation written before this node recorded where a package came from.
      services.runtime.db
        .prepare("UPDATE package_generations SET document = json_remove(document, '$.directorySource') WHERE package_id = ?")
        .run(entry.packageId);
      expect(installedSource(entry.packageId)).toBeUndefined();

      const newer = await startFeed([{ ...entry, version: "9.0.0", digest: "sha256:another-publisher" }]);
      setEnv("CC_DIRECTORY_MARKETPLACES", newer.url);
      await refreshDirectory({ env: process.env, dataDir: services.runtime.dataDir });
      const report = runUpdateCheckOnce({
        services,
        dataDir: services.runtime.dataDir,
        installDeps: { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => AT as Instant, newId: services.conductor.newId },
      });
      expect(report.packageUpdates).toBe(0);

      // Taking it from the marketplace is installing that listing by name, as for any recorded package.
      const unnamed = await install({ packageId: entry.packageId, version: "9.0.0" });
      expect(unnamed.status).toBe(409);
      expect((unnamed.body as Record<string, unknown>)["code"]).toBe("DIRECTORY_SOURCE_CHANGED");
    } finally {
      await registry.close();
    }
  });
});

describe("a feed address that carries a token", () => {
  it("never shows the token in a refusal, a source label, the package list or the search card", async () => {
    const indexPath = join(dir, "index.json");
    writeFileSync(indexPath, JSON.stringify([]));
    const feeds = "catalog.acme.example/feed?token=SECRET123 me:SECRET123@catalog.acme.example/other#SECRET123";
    setEnv("CC_DIRECTORY_INDEX", indexPath);
    setEnv("CC_DIRECTORY_MARKETPLACES", feeds);

    const refused = await install({ packageId: "com.example.quick-notes", version: "1.0.0" });
    expect(refused.status).toBe(404);
    expect(String((refused.body as Record<string, unknown>)["message"])).toContain("catalog.acme.example/feed is not a URL");

    const packages = await call("GET", "/packages");
    expect(packages.status).toBe(200);

    const tool = createSearchDirectoryTool({
      directory: { env: { CC_DIRECTORY_INDEX: indexPath, CC_DIRECTORY_MARKETPLACES: feeds, CC_OFFICIAL_MARKETPLACE: "off" }, dataDir: join(dir, "node") },
      newId: () => "market_token",
    });
    const answer = (await tool.execute({ query: "notes" })) as { text: string; hostCard?: Record<string, unknown> };
    expect(answer.hostCard?.["sources"]).toEqual([
      expect.objectContaining({ kind: "custom-marketplace", state: "unreadable", label: "catalog.acme.example/feed" }),
      expect.objectContaining({ kind: "custom-marketplace", state: "unreadable", label: "catalog.acme.example/other" }),
    ]);

    for (const shown of [refused.body, packages.body, answer.text, answer.hostCard]) {
      expect(JSON.stringify(shown)).not.toContain("SECRET123");
    }
  });
});

describe("searching every configured source", () => {
  it("lists rows from the index file and the marketplace with their origins, and leaves out what cannot run here", async () => {
    const { entry } = await authorPackage();
    const elsewhere = { ...entry, packageId: "com.example.windows-only", displayName: "Windows only", platforms: ["win32-x64"] };
    const indexPath = join(dir, "index.json");
    const mine = { ...entry, packageId: "com.example.mine", displayName: "Mine", source: { kind: "local", path: join(dir, "mine") } };
    writeFileSync(indexPath, JSON.stringify([mine]));
    const feed = await startFeed([entry, elsewhere]);
    const tool = createSearchDirectoryTool({
      directory: {
        env: { CC_DIRECTORY_INDEX: indexPath, CC_DIRECTORY_MARKETPLACES: feed.url, CC_OFFICIAL_MARKETPLACE: "off" },
        dataDir: join(dir, "node"),
      },
      newId: () => "market_sources",
      host: { platform: "linux-x64", hostApi: 1 },
    });

    const answer = (await tool.execute({ query: "" })) as { text: string; hostCard?: Record<string, unknown> };

    expect(messageBlockSchema.safeParse(answer.hostCard).success).toBe(true);
    const rows = (answer.hostCard?.["results"] ?? []) as Record<string, unknown>[];
    expect(rows.map((row) => [row["packageId"], (row["origin"] as Record<string, unknown> | undefined)?.["kind"]])).toEqual([
      ["com.example.mine", "local-file"],
      [entry.packageId, "custom-marketplace"],
    ]);
    // Each row carries the id of its source, which the Install button sends back.
    expect(rows.map((row) => row["sourceId"])).toEqual(["local", customFeedId(feed.url)]);
    expect(answer.text).toContain("1 gói bị ẩn");

    // Details for one package: every claim of the listing, said as a claim.
    const details = (await tool.execute({ query: "", packageId: entry.packageId })) as { text: string };
    expect(details.text).toContain(`npm quick-notes@${entry.version}`);
    expect(details.text).toContain(entry.digest);
    expect(details.text).toContain("liệt kê bởi: 127.0.0.1");
    expect(details.text).not.toContain("bị ẩn");
  });

  it("names a marketplace that could not be consulted on the card instead of showing it as empty", async () => {
    const indexPath = join(dir, "index.json");
    writeFileSync(indexPath, JSON.stringify([]));
    const tool = createSearchDirectoryTool({
      directory: {
        env: { CC_DIRECTORY_INDEX: indexPath, CC_DIRECTORY_MARKETPLACES: "http://127.0.0.1:9/api/v1/directory", CC_OFFICIAL_MARKETPLACE: "off" },
        dataDir: join(dir, "node"),
      },
      newId: () => "market_down",
      refresh: { limits: { timeoutMs: 2_000 } },
    });

    const answer = (await tool.execute({ query: "notes" })) as { text: string; hostCard?: Record<string, unknown> };

    expect(messageBlockSchema.safeParse(answer.hostCard).success).toBe(true);
    expect(answer.hostCard?.["sources"]).toEqual([
      expect.objectContaining({ kind: "custom-marketplace", state: "unreachable", label: "127.0.0.1:9/api/v1/directory" }),
    ]);
    expect(answer.text).toContain("không kết nối được");
  });
});
