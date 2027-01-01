import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { directoryEntrySchema, type DirectoryEntry } from "@clarkcant/contracts";
import { mintFrameGrant } from "@clarkcant/core";
import { startFakeNpmRegistry } from "@clarkcant/core/test-support/fake-npm-registry";

import { runCli } from "../../../packages/widget-cli/src/cli.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/**
 * The author flow and the install route, end to end, with nothing between them but an npm registry.
 *
 * `clark widget init` → `pack` → `publish` produce the archive and the directory entry. A local server answering like
 * npm's serves that exact archive, and the entry is listed in this node's directory. The install then goes through
 * the route the marketplace reaches — fetch, integrity check, extract, digest check — so what passes here is the
 * digest an author's machine wrote agreeing with the digest a node computes, not either compared with itself.
 */

const AT = "2026-10-05T05:00:00.000Z";

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
const restoreEnv: Record<string, string | undefined> = {};

function setEnv(name: string, value: string): void {
  if (!(name in restoreEnv)) restoreEnv[name] = process.env[name];
  process.env[name] = value;
}

/** Author a package through the CLI, exactly as an author outside this repository would. */
async function authorPackage(): Promise<{ entry: DirectoryEntry; tarball: Buffer }> {
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const root = join(dir, "author", "quick-notes");
  expect(await runCli(["widget", "init", root])).toBe(0);
  expect(await runCli(["widget", "publish", root])).toBe(0);
  vi.restoreAllMocks();
  const entry = directoryEntrySchema.parse(JSON.parse(readFileSync(join(root, "dist", "directory-entry.json"), "utf8")));
  const artifact = JSON.parse(readFileSync(join(root, "dist", "artifact.json"), "utf8")) as { npm: { tarball: string } };
  return { entry, tarball: readFileSync(join(root, "dist", artifact.npm.tarball)) };
}

async function get(path: string, authorized = true): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method: "GET",
    path,
    query: {},
    headers: authorized ? { authorization: `Bearer ${services.runtime.identity.localToken}` } : {},
    body: "",
  });
}

/** The address a widget's frame loads, as the node mints it for a placed widget. */
function frameUrl(entry: DirectoryEntry): string {
  const grant = mintFrameGrant({
    instanceId: "winst_npm",
    packageId: entry.packageId,
    version: entry.version,
    secret: services.runtime.identity.localToken,
    expiresAtMs: Date.now() + 60_000,
  });
  return `/frame/${grant}/widgets/main/index.html`;
}

async function install(entry: DirectoryEntry): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method: "POST",
    path: "/packages/install",
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
    body: JSON.stringify({ packageId: entry.packageId, version: entry.version }),
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-npm-install-"));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "npm archive install test node" });
  deps = { services, now: () => AT as never };
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const [name, value] of Object.entries(restoreEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    delete restoreEnv[name];
  }
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("installing an archive the CLI packed, from an npm registry", () => {
  it("installs the published version through the canonical route", async () => {
    const { entry, tarball } = await authorPackage();
    expect(entry.source).toEqual({ kind: "npm", name: "quick-notes", version: entry.version });
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      const indexPath = join(dir, "directory.json");
      writeFileSync(indexPath, JSON.stringify([entry]));
      setEnv("CC_DIRECTORY_INDEX", indexPath);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);

      const response = await install(entry);

      expect(response.status).toBe(200);
      const body = response.body as Record<string, unknown>;
      expect((body["installed"] as Record<string, unknown>)["packageId"]).toBe(entry.packageId);
      expect(body["state"]).toBe("active");

      // Recorded as what the listing named, not as the folder this node unpacked it into.
      const listed = (await get("/packages")).body as { packages: { source: Record<string, string> }[] };
      expect(listed.packages[0]?.source).toMatchObject({
        sourceTier: "curated-registry",
        rationale: `npm quick-notes@${entry.version}`,
      });
    } finally {
      await registry.close();
    }
  });

  it("serves the installed widget's frame and definitions from the fetched archive", async () => {
    const { entry, tarball } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      const indexPath = join(dir, "directory.json");
      writeFileSync(indexPath, JSON.stringify([entry]));
      setEnv("CC_DIRECTORY_INDEX", indexPath);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);
      expect((await install(entry)).status).toBe(200);

      const frame = await get(frameUrl(entry), false);
      expect(frame.status).toBe(200);

      const library = await get("/packages/widgets");
      expect(library.status).toBe(200);
      expect((library.body as { packages: unknown[] }).packages).toEqual([
        expect.objectContaining({ packageId: entry.packageId, ok: true }),
      ]);

      // The listing now names other bytes than the ones installed: neither is read from the fetched copy.
      writeFileSync(indexPath, JSON.stringify([{ ...entry, digest: `sha256:${"0".repeat(64)}` }]));
      const changed = await get(frameUrl(entry), false);
      expect(changed.status).toBe(409);
      expect(changed.body).toMatchObject({ code: "NOT_INSTALLED" });
      expect((await get("/packages/widgets")).body).toMatchObject({ packages: [{ ok: false, code: "NOT_INSTALLED" }] });

      // The listing keeps the installed version and digest but names another source, whose copy was never agreed to.
      const other = join(dir, "node", "package-cache", "npm", `other-${entry.version}`);
      mkdirSync(join(other, "widgets", "main"), { recursive: true });
      writeFileSync(join(other, "widgets", "main", "index.html"), "<p>swapped</p>");
      const files = `/packages/${entry.packageId}/${entry.version}/files/widgets/main/index.html`;
      for (const source of [
        { kind: "npm", name: "other", version: entry.version },
        { kind: "local", path: other },
      ]) {
        writeFileSync(indexPath, JSON.stringify([{ ...entry, source }]));
        for (const answer of [await get(frameUrl(entry), false), await get(files)]) {
          expect(answer.status).toBe(409);
          expect(answer.body).toMatchObject({ code: "NOT_INSTALLED" });
        }
      }

      // The fetched copy itself changed after the install.
      writeFileSync(indexPath, JSON.stringify([entry]));
      expect((await get(frameUrl(entry), false)).status).toBe(200);
      const fetched = join(dir, "node", "package-cache", "npm", `quick-notes-${entry.version}`);
      writeFileSync(join(fetched, "added.txt"), "added");
      expect((await get(frameUrl(entry), false)).body).toMatchObject({ code: "NOT_INSTALLED" });
      rmSync(join(fetched, "added.txt"));

      const removed = await handleRequest(deps, {
        method: "POST",
        path: `/packages/${entry.packageId}/uninstall`,
        query: {},
        headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
        body: "",
      });
      expect(removed.status).toBe(200);
      expect((await get(frameUrl(entry), false)).body).toMatchObject({ code: "NOT_INSTALLED" });
    } finally {
      await registry.close();
    }
  });

  it("says a registry it cannot reach in the person's words, keeping the transport's own for the log", async () => {
    const { entry } = await authorPackage();
    const indexPath = join(dir, "directory.json");
    writeFileSync(indexPath, JSON.stringify([entry]));
    setEnv("CC_DIRECTORY_INDEX", indexPath);
    // Nothing listens on port 9 of this machine, so the connection is refused at once.
    setEnv("CC_NPM_REGISTRY_URL", "http://127.0.0.1:9");
    const logged = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const response = await install(entry);

    const body = response.body as { code: string; message: string };
    expect(body.code).toBe("NPM_FETCH_FAILED");
    expect(body.message).toContain("không tải được gói từ nguồn của nó");
    expect(body.message).not.toMatch(/could not reach|TypeError|fetch failed/);
    expect(logged.mock.calls.join("")).toContain("could not reach");
  });

  it("refuses an entry whose digest is not the archive's, and installs nothing", async () => {
    const { entry, tarball } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball });
    try {
      // The author digest names the same version, but it is not what a node computes from the npm archive: an entry
      // carrying it must not install, or "verified" would mean nothing.
      const artifact = JSON.parse(readFileSync(join(dir, "author", "quick-notes", "dist", "artifact.json"), "utf8")) as {
        authorDigest: string;
      };
      const wrong = { ...entry, digest: artifact.authorDigest };
      const indexPath = join(dir, "directory.json");
      writeFileSync(indexPath, JSON.stringify([wrong]));
      setEnv("CC_DIRECTORY_INDEX", indexPath);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);

      const response = await install(wrong);

      expect(response.status).toBe(409);
      expect((response.body as Record<string, unknown>)["code"]).toBe("DIGEST_MISMATCH");
      expect(JSON.stringify(response.body)).not.toContain("generationId");
    } finally {
      await registry.close();
    }
  });

  it("refuses an archive whose bytes are not the ones the registry vouches for", async () => {
    const { entry, tarball } = await authorPackage();
    const registry = await startFakeNpmRegistry({ name: "quick-notes", version: entry.version, tarball, wrongIntegrity: true });
    try {
      const indexPath = join(dir, "directory.json");
      writeFileSync(indexPath, JSON.stringify([entry]));
      setEnv("CC_DIRECTORY_INDEX", indexPath);
      setEnv("CC_NPM_REGISTRY_URL", registry.url);

      const response = await install(entry);

      expect(response.status).toBe(400);
      expect((response.body as Record<string, unknown>)["code"]).toBe("NPM_INTEGRITY_MISMATCH");
      expect(JSON.stringify(response.body)).not.toContain("generationId");
    } finally {
      await registry.close();
    }
  });
});
