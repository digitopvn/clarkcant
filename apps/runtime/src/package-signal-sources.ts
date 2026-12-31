import { join } from "node:path";

import { installedSignalSources, installedSource, listInstalledPackages, readDirectory, type InstalledPackageView } from "@clarkcant/core";
import { declaredSourceId, declaredTopicPrefix, type DeclaredSource } from "@clarkcant/signal-sources";
import { payloadDigest, type Database, type JsonValue } from "@clarkcant/storage";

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
  secretName: string;
  consumer: string;
  topicPrefix: string;
}

export function packageSignalConsumer(packageId: string, facetId: string): string {
  return `signals:${declaredSourceId(packageId, facetId)}`;
}

function secretName(pkg: InstalledPackageView, packageId: string, facetId: string): string {
  const bound = payloadDigest({ packageId, facetId, from: pkg.fetchedFrom ?? null } as unknown as JsonValue);
  return `signal_${facetId}_${bound.replace(/^sha256:/, "").slice(0, 12)}_secret`;
}

/** The hosted sources of one installed package id, or of every installed package. */
export function packageSignalSources(deps: PackageSignalDeps, wanted?: string): PackageSignalSource[] {
  const index = readDirectory({ env: process.env, dataDir: deps.dataDir });
  if (index.kind !== "configured") return [];
  // Only the columns this reads are used; listing creates nothing, so no id is ever asked for.
  const installed = listInstalledPackages({
    db: deps.db,
    nodeId: deps.nodeId,
    now: () => new Date().toISOString() as never,
    newId: (prefix) => prefix,
  });
  const found: PackageSignalSource[] = [];
  for (const pkg of installed) {
    const listed = entryFor(index.entries, pkg);
    if (listed === undefined || (wanted !== undefined && listed.packageId !== wanted)) continue;
    const source = installedSource(listed, join(deps.dataDir, "package-cache"), pkg);
    if (source === undefined) continue;
    const read = installedSignalSources({ source, skippedAtInstall: pkg.skippedFacets });
    // The files must call themselves what the listing calls them, or their topics would name another package.
    if (!read.ok || read.manifestId !== listed.packageId) continue;
    for (const { facetId, document } of read.sources) {
      found.push({
        packageId: listed.packageId,
        facetId,
        document,
        secretName: secretName(pkg, listed.packageId, facetId),
        consumer: packageSignalConsumer(listed.packageId, facetId),
        topicPrefix: declaredTopicPrefix(listed.packageId, facetId),
      });
    }
  }
  return found;
}
