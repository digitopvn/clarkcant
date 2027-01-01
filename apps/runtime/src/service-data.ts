import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

import type { Instant, PackageGeneration } from "@clarkcant/contracts";
import {
  installedSourceIdentity,
  type InstalledSourceIdentity,
  installedSourceIdentitySchema,
  knownSource,
  packageGenerations,
  packageProvidedCapabilities,
  packageSourceAt,
  type RegistryDeps,
  sameLineage,
} from "@clarkcant/core";
import { allRows } from "@clarkcant/storage";
import { z } from "zod";

import { prepareServiceDataDir } from "./service-container.ts";

/**
 * Where a package service's private data is kept, and whose it is.
 *
 * A facet writes to `<dataDir>/services/<package>/<facet>`. A package id can be listed by another author later, so the
 * folder also says which npm package, git repository or folder its data came from: `<folder>.source.json`, beside it and
 * so outside what the service is given. A service gets a folder of the same source only (`sameLineage`, the rule widget
 * state follows), and otherwise a new one (`<facet>~2`, and on). No folder is ever removed or emptied, so uninstall
 * keeps the data, a data-folder backup carries it with the record of whose it is, and the source that wrote it gets it
 * back.
 *
 * A folder install continues whatever is there and does not change whose it is. A folder that only folder installs have
 * used goes to the first npm package or repository that takes it over, as the person publishing their own package does.
 * It is that one's from its install, whether or not its service ever ran, and what a folder install keeps while it
 * carries on a published package is that package's.
 */

const recordSchema = z.strictObject({ source: installedSourceIdentitySchema, usedAt: z.string() });
type FolderRecord = { source: InstalledSourceIdentity; usedAt: string };

const RECORD_SUFFIX = ".source.json";

/**
 * A folder name for a package's or a facet's private data: readable, unique even when the id is a local path, and a
 * single segment every platform reads as a plain name — no separator, no dot (so no `..` and no `CON.x` device name),
 * never empty.
 */
function dataFolderFor(id: string): string {
  const readable = id.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(-60) || "id";
  return `${readable}-${createHash("sha256").update(id).digest("hex").slice(0, 8)}`;
}

/** The package's folder of private data, refused if it would resolve anywhere but under the node's services folder. */
function packageDataDir(dataDir: string, packageId: string): string {
  const servicesRoot = resolve(dataDir, "services");
  const folder = resolve(servicesRoot, dataFolderFor(packageId));
  const inside = relative(servicesRoot, folder);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
    throw new Error(`the service's private folder would be outside ${servicesRoot}`);
  }
  return folder;
}

/** What a folder's record says. One that is there and cannot be read says nobody knows, so no published source gets it. */
function readRecord(folder: string): FolderRecord | undefined {
  let text: string;
  try {
    text = readFileSync(`${folder}${RECORD_SUFFIX}`, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return { source: { kind: "unknown" }, usedAt: "" };
  }
  try {
    const parsed = recordSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
  } catch {
    // Not JSON: the same as a record of the wrong shape.
  }
  return { source: { kind: "unknown" }, usedAt: "" };
}

function writeRecord(folder: string, record: FolderRecord): void {
  const target = `${folder}${RECORD_SUFFIX}`;
  writeFileSync(`${target}.partial`, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(`${target}.partial`, target);
}

/** A folder, or a link to one: a person may keep a service's data on another disk. */
function isFolder(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/**
 * The folders one facet has, by name, with what is known of each. `record` is undefined only for an empty folder with no
 * record, which holds nothing of anybody's; data with no record is unknown.
 */
function foldersOfFacet(packageDir: string, facet: string): { name: string; record: FolderRecord | undefined }[] {
  if (!existsSync(packageDir)) return [];
  const names = new Set<string>();
  for (const entry of readdirSync(packageDir, { withFileTypes: true })) {
    const name = entry.name.endsWith(RECORD_SUFFIX)
      ? entry.name.slice(0, -RECORD_SUFFIX.length)
      : isFolder(join(packageDir, entry.name))
        ? entry.name
        : undefined;
    if (name === facet || (name?.startsWith(`${facet}~`) === true && /^\d+$/.test(name.slice(facet.length + 1)))) names.add(name);
  }
  return [...names].sort().map((name) => {
    const folder = join(packageDir, name);
    const record = readRecord(folder);
    if (record !== undefined || readdirSync(folder).length === 0) return { name, record };
    return { name, record: { source: { kind: "unknown" }, usedAt: "" } };
  });
}

/** Whose a folder is now: the record names a folder install until a published source is read to have taken it over. */
function ownerNow(deps: RegistryDeps, packageId: string, record: FolderRecord | undefined): FolderRecord | undefined {
  if (record === undefined || record.source.kind !== "local") return record;
  const source = packageSourceAt(deps, packageId, record.usedAt);
  return source === undefined ? record : { ...record, source };
}

/**
 * The private folder a facet of this generation runs on, created and recorded as its source's.
 *
 * Of the folders that source may have, a published one takes its own before one only folder installs used; a folder
 * install continues the one used last. `keptForAnother` says the folder is a new, empty one because what was kept under
 * these ids came from somewhere else.
 */
export function serviceDataDirFor(
  deps: RegistryDeps,
  dataDir: string,
  input: { generation: PackageGeneration; facetId: string; at: Instant },
): { folder: string; keptForAnother: boolean } {
  const packageDir = packageDataDir(dataDir, input.generation.packageId);
  const facet = dataFolderFor(input.facetId);
  const source = installedSourceIdentity(deps, input.generation);
  const folders = foldersOfFacet(packageDir, facet).map((found) => ({
    ...found,
    record: ownerNow(deps, input.generation.packageId, found.record),
  }));
  const rank = (record: FolderRecord | undefined): number =>
    record === undefined ? 0 : source.kind !== "local" && record.source.kind !== "local" ? 2 : 1;
  const taken = folders
    .filter(({ record }) => record === undefined || sameLineage(knownSource(deps, record.source), source))
    .sort((a, b) => rank(b.record) - rank(a.record) || (b.record?.usedAt ?? "").localeCompare(a.record?.usedAt ?? ""))[0];

  let name = taken?.name ?? facet;
  if (taken === undefined) {
    const used = new Set(folders.map((folder) => folder.name));
    for (let next = 2; used.has(name); next += 1) name = `${facet}~${String(next)}`;
  }
  const folder = join(packageDir, name);
  prepareServiceDataDir(folder);
  const before = taken?.record?.source;
  writeRecord(folder, {
    // A folder install, or an install this node can place only roughly, does not change whose a published folder is.
    source: before === undefined || before.kind === "local" || source.kind === "npm" || source.kind === "git" ? source : before,
    usedAt: input.at,
  });
  return { folder, keptForAnother: taken === undefined && folders.length > 0 };
}

/** The folders of one package that hold data and have no record of whose it is yet. */
function unrecordedFolders(packageDir: string): string[] {
  return readdirSync(packageDir)
    .map((name) => join(packageDir, name))
    .filter((folder) => isFolder(folder) && !existsSync(`${folder}${RECORD_SUFFIX}`) && readdirSync(folder).length > 0);
}

/** Whose the data under a package's id is, from what the node installed; unknown when it installed nothing under it. */
function earlierSource(deps: RegistryDeps, packageId: string | undefined, served: ReadonlySet<string>): FolderRecord {
  const installed = packageId === undefined ? [] : packageGenerations(deps, packageId);
  const last = installed.findLastIndex((generation) => served.has(generation.generationId));
  const history = (last === -1 ? installed : installed.slice(0, last + 1)).reverse();
  const latest = history[0];
  if (latest === undefined) return { source: { kind: "unknown" }, usedAt: "" };
  const sources = history.map((generation) => installedSourceIdentity(deps, generation));
  return { source: sources.find((identity) => identity.kind !== "local") ?? { kind: "local" }, usedAt: latest.activatedAt };
}

/**
 * Record whose each folder is that was written before this was kept, from what the node has installed: the newest npm or
 * git source up to the last generation whose service it registered (a folder install in between only continued it), a
 * folder when there was never anything else, and unknown when nothing under that id is on record.
 *
 * Run once as the service host is made, before this node installs anything, so a package installed from now on is never
 * taken for the one that wrote the data. A package folder that cannot be read is reported and left: its service will not
 * start either.
 */
export function recordEarlierServiceData(deps: RegistryDeps, dataDir: string, log: (line: string) => void): void {
  const servicesRoot = resolve(dataDir, "services");
  if (!existsSync(servicesRoot)) return;
  const served = new Set(packageProvidedCapabilities(deps).map((row) => row.generation));
  const packageIds = new Map(
    allRows<{ package_id: string }>(
      deps.db,
      "SELECT DISTINCT package_id FROM package_generations WHERE node_id = ?",
      deps.nodeId,
    ).map((row) => [dataFolderFor(row.package_id), row.package_id]),
  );
  for (const name of readdirSync(servicesRoot)) {
    const packageDir = join(servicesRoot, name);
    try {
      if (!isFolder(packageDir)) continue;
      const unrecorded = unrecordedFolders(packageDir);
      if (unrecorded.length === 0) continue;
      const record = earlierSource(deps, packageIds.get(name), served);
      for (const folder of unrecorded) writeRecord(folder, record);
    } catch (cause) {
      log(`services: could not record whose ${packageDir} is: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
}
