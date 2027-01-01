import { join } from "node:path";

import { installedSignalSources, installedSource, listInstalledPackages, readDirectory, withInstalledBuiltIns, type InstalledPackageView } from "@clarkcant/core";
import { declaredSourceId, declaredTopicPrefix, type DeclaredSource } from "@clarkcant/signal-sources";
import { allRows, payloadDigest, type Database, type JsonValue } from "@clarkcant/storage";

import { entryFor } from "./application/themes.ts";

/**
 * The signal sources of the packages installed and running on this node, and what each needs from the person.
 *
 * A source takes nothing until the person stores its shared secret: that is what turns it on. The secret's name is bound
 * to where the package came from, so another publisher's package under the same id does not inherit it.
 */

export interface PackageSignalDeps {
  db: Database;
  nodeId: string;
  dataDir: string;
}

export interface PackageSignalSource extends DeclaredSource {
  /** The id the package is installed under, which is what `GET /packages` lists it by. */
  installedPackageId: string;
  secretName: string;
  consumer: string;
  topicPrefix: string;
}

export function packageSignalConsumer(packageId: string, facetId: string): string {
  return `signals:${declaredSourceId(packageId, facetId)}`;
}

/** `folder` names a local package: every folder install records the same source, so the folder itself is its identity. */
function secretName(pkg: InstalledPackageView, folder: string | undefined, packageId: string, facetId: string, sentTo?: string): string {
  // A key the node sends out is bound to where it is sent, so an update that moves the address asks for it again.
  const bound = payloadDigest({ packageId, facetId, from: pkg.fetchedFrom ?? null, folder: folder ?? null, ...(sentTo === undefined ? {} : { sentTo }) } as unknown as JsonValue);
  return `signal_${facetId}_${bound.replace(/^sha256:/, "").slice(0, 12)}_secret`;
}

/** How long a change to the directory index alone can go unseen. A package change is seen at once. */
const CACHE_MS = 30_000;
const cache = new WeakMap<Database, { key: string; readAt: number; sources: PackageSignalSource[] }>();

/**
 * The hosted sources of one installed package id, or of every installed package.
 *
 * Kept between calls, because a delivery is answered before its signature is known to be good and reading packages
 * digests their files. Read again when the installed generations or the index setting change, or after `CACHE_MS`.
 */
export function packageSignalSources(deps: PackageSignalDeps, wanted?: string): PackageSignalSource[] {
  const key = JSON.stringify([
    process.env["CC_DIRECTORY_INDEX"] ?? null,
    deps.dataDir,
    allRows(deps.db, "SELECT generation_id, document FROM package_generations WHERE node_id = ? AND superseded_at IS NULL ORDER BY generation_id", deps.nodeId),
  ]);
  let held = cache.get(deps.db);
  if (held === undefined || held.key !== key || Date.now() - held.readAt >= CACHE_MS) {
    held = { key, readAt: Date.now(), sources: readSources(deps) };
    cache.set(deps.db, held);
  }
  return wanted === undefined ? held.sources : held.sources.filter((source) => source.packageId === wanted);
}

function readSources(deps: PackageSignalDeps): PackageSignalSource[] {
  // Only the columns this reads are used; listing creates nothing, so no id is ever asked for.
  const installed = listInstalledPackages({
    db: deps.db,
    nodeId: deps.nodeId,
    now: () => new Date().toISOString() as never,
    newId: (prefix) => prefix,
  });
  const index = withInstalledBuiltIns(readDirectory({ env: process.env, dataDir: deps.dataDir }), installed, join(deps.dataDir, "package-cache"));
  if (index.kind !== "configured") return [];
  const found: PackageSignalSource[] = [];
  for (const pkg of installed) {
    const listed = entryFor(index.entries, pkg);
    if (listed === undefined) continue;
    const source = installedSource(listed, join(deps.dataDir, "package-cache"), pkg);
    if (source === undefined) continue;
    const read = installedSignalSources({ source, skippedAtInstall: pkg.skippedFacets });
    // The files must call themselves what the listing calls them, or their topics would name another package.
    if (!read.ok || read.manifestId !== listed.packageId) continue;
    for (const { facetId, document } of read.sources) {
      found.push({
        packageId: listed.packageId,
        installedPackageId: pkg.packageId,
        facetId,
        document,
        secretName: secretName(pkg, listed.source.kind === "local" ? listed.source.path : undefined, listed.packageId, facetId,
          document.poll === undefined ? undefined : new URL(document.poll.url).origin),
        consumer: packageSignalConsumer(listed.packageId, facetId),
        topicPrefix: declaredTopicPrefix(listed.packageId, facetId),
      });
    }
  }
  return found;
}
