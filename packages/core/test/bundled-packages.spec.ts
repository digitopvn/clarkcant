import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { platformSchema, type PackageManifest } from "@clarkcant/contracts";

import { BUNDLED_PACKAGES, beyondItsSandbox, readBundledListings } from "../src/bundled-packages.ts";
import { directoryProviders, originOf, readDirectory } from "../src/directory-sources.ts";
import { digestOfDirectory } from "../src/package-fetch.ts";
import { readPackage } from "../src/widget-package.ts";

/**
 * The packages that ship with the app, as a directory source. Read from this checkout's own folders, which is what a
 * node started from it lists.
 */

const APP_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const EDITOR = "com.clarkcant.reference.text-editor";

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cc-bundled-"));
  temporary.push(dir);
  return dir;
}

/** An app folder holding a copy of the text editor whose manifest `change` edited. */
function appWithEditor(change: (manifest: Record<string, unknown>) => void): string {
  const root = tempDir();
  const bundled = BUNDLED_PACKAGES.find((entry) => entry.packageId === EDITOR);
  if (bundled === undefined) throw new Error("the text editor is not bundled");
  const to = join(root, bundled.path);
  cpSync(join(APP_ROOT, bundled.path), to, { recursive: true });
  const path = join(to, "clarkcant.json");
  const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  change(manifest);
  writeFileSync(path, JSON.stringify(manifest));
  return root;
}

describe("the packages the app ships", () => {
  it("lists every reviewed package from the app's own folder, with the digest of its files and nothing granted", () => {
    const { entries, problems } = readBundledListings(APP_ROOT);
    expect(problems).toEqual([]);
    expect(entries.map((entry) => entry.packageId)).toEqual(BUNDLED_PACKAGES.map((entry) => entry.packageId));
    for (const entry of entries) {
      const bundled = BUNDLED_PACKAGES.find((candidate) => candidate.packageId === entry.packageId);
      const path = join(APP_ROOT, bundled?.path ?? "");
      expect(entry.source).toEqual({ kind: "local", path });
      const digest = digestOfDirectory(path, { exclude: [".git"], excludeAnyCase: true });
      expect(entry.digest).toBe(digest.ok ? digest.digest : "");
      expect(entry.permissionsSummary).toEqual([]);
      // Plain web widgets run on every host this node names, so none of them is refused a built-in.
      expect([...entry.platforms].sort()).toEqual([...platformSchema.options].sort());
      // The snapshot copies the whole folder, so each package's own licence goes with it.
      expect(existsSync(join(path, "LICENSE"))).toBe(true);
    }
    const spreadsheet = entries.find((entry) => entry.packageId === "com.clarkcant.reference.spreadsheet");
    const licence = readFileSync(join(spreadsheet?.source.kind === "local" ? spreadsheet.source.path : "", "LICENSE"), "utf8");
    expect(licence).toContain("MIT License");
  });

  it("does not list a package that asks for anything beyond its own frame, or whose folder declares another id", () => {
    const cases: [string, (manifest: Record<string, unknown>) => void][] = [
      ["it requests capabilities", (manifest) => (manifest["requestedCapabilities"] = ["files.read@1"])],
      [
        "it asks for permissions",
        (manifest) =>
          (manifest["permissions"] = { ...(manifest["permissions"] as object), networkOrigins: ["https://example.com"] }),
      ],
      ["it depends on other packages", (manifest) => (manifest["dependencies"] = [{ id: "com.example.other", version: "1.0.0" }])],
      ["the folder declares com.example.impostor", (manifest) => (manifest["id"] = "com.example.impostor")],
    ];
    const bundled = BUNDLED_PACKAGES.filter((entry) => entry.packageId === EDITOR);
    for (const [reason, change] of cases) {
      const { entries, problems } = readBundledListings(appWithEditor(change), bundled);
      expect(entries, reason).toEqual([]);
      expect(problems, reason).toEqual([`${EDITOR}: ${reason}`]);
    }

    // Each refusal is for what the manifest asks, not for a manifest the node can no longer read.
    const read = readPackage(join(APP_ROOT, "examples/reference-apps/text-editor"));
    expect(beyondItsSandbox(read.manifest)).toBeUndefined();
    expect(
      beyondItsSandbox({ ...read.manifest, permissions: { ...read.manifest.permissions, microphone: true } }),
    ).toContain("permissions");
    const outside = read.manifest.facets.map((facet) => ({ ...facet, isolation: "service" })) as PackageManifest["facets"];
    expect(beyondItsSandbox({ ...read.manifest, facets: outside })).toContain("runs as service");
  });

  it("sits after the person's own sources and before the official marketplace, and can be turned off", () => {
    const dir = tempDir();
    const index = join(dir, "index.json");
    const listings = readBundledListings(APP_ROOT).entries;
    const fork = listings.find((entry) => entry.packageId === EDITOR);
    writeFileSync(index, JSON.stringify([{ ...fork, version: "9.9.9" }]));

    const env = { CC_BUILTIN_PACKAGES: APP_ROOT, CC_DIRECTORY_INDEX: index, CC_DIRECTORY_MARKETPLACES: "https://market.example/index.json" };
    expect(directoryProviders({ env, dataDir: dir }).map((provider) => provider.origin.kind)).toEqual([
      "local-file",
      "custom-marketplace",
      "bundled",
      "official-marketplace",
    ]);

    const state = readDirectory({ env: { CC_BUILTIN_PACKAGES: APP_ROOT, CC_DIRECTORY_INDEX: index, CC_OFFICIAL_MARKETPLACE: "off" }, dataDir: dir });
    if (state.kind !== "configured") throw new Error(`directory is ${state.kind}`);
    const editor = state.entries.filter((entry) => entry.packageId === EDITOR);
    expect(editor.map((entry) => entry.version)).toEqual(["9.9.9"]);
    expect(editor[0] === undefined ? undefined : originOf(state, editor[0])?.id).toBe("local");
    expect(state.entries.filter((entry) => originOf(state, entry)?.id === "bundled")).toHaveLength(BUNDLED_PACKAGES.length - 1);

    for (const off of ["off", "", undefined]) {
      const providers = directoryProviders({ env: { CC_BUILTIN_PACKAGES: off, CC_OFFICIAL_MARKETPLACE: "off" }, dataDir: dir });
      expect(providers).toEqual([]);
    }
  });
});
