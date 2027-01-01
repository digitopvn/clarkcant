import { join } from "node:path";

import type { DirectoryEntry, PackageGeneration } from "@clarkcant/contracts";
import {
  declaredWidgetIds,
  installedArtifactRoot,
  installedSource,
  packageGenerations,
  readPackage,
  type InstanceOwnership,
  type LegacyWidgetIds,
} from "@clarkcant/core";
import type { Database } from "@clarkcant/storage";
import { CATALOG_DEFINITIONS } from "@clarkcant/widget-catalog";
import { definitionDigest } from "@clarkcant/widget-host";

import { readNodeDirectory } from "./widget-dev-store.ts";

/**
 * What an installed package's files say about its widgets, for the rules about which package holds a widget id and
 * which instances are a package's own. Reading files is the runtime's side; the rules are `@clarkcant/core`'s.
 */

/** The widget definitions the host itself provides, each with the digest an instance the host makes records. */
const HOST_DEFINITION_DIGESTS: ReadonlyMap<string, string> = new Map(
  CATALOG_DEFINITIONS.map((definition) => [definition.id, definitionDigest(definition)]),
);

/** Whether the host itself has a widget of this id, which it draws unless a package's own definition replaces it. */
export function hostProvides(definitionId: string): boolean {
  return HOST_DEFINITION_DIGESTS.has(definitionId);
}

/** This node's records, which name the files each installed generation was made from. */
export interface InstallRecords {
  db: Database;
  nodeId: string;
}

/**
 * The folders this node installed these generations from, found through what it recorded and through their directory
 * listings.
 *
 * What the node recorded answers for a version no directory lists any more (`installedArtifactRoot`). A listed version
 * is read from what a generation of it installed: its snapshot, or the path for a generation installed before
 * snapshots. A git or npm version is read from the fetched copy only when its bytes are still the ones installed. Files
 * that are gone add nothing.
 */
export function installedRoots(
  node: InstallRecords,
  entries: readonly DirectoryEntry[],
  cacheRoot: string,
  generations: readonly PackageGeneration[],
): string[] {
  const roots = new Set<string>(generations.flatMap((generation) => installedArtifactRoot(node, generation, cacheRoot) ?? []));
  for (const entry of entries) {
    for (const generation of generations) {
      // A snapshot is the same folder whatever version the listing gives the path now; anything else is per version.
      if (generation.version !== entry.version && !(entry.source.kind === "local" && generation.snapshotDigest !== undefined)) continue;
      const source = installedSource(entry, cacheRoot, generation);
      if (source?.kind === "local") roots.add(source.path);
    }
  }
  return [...roots];
}

/** The widget ids of generations installed before they were recorded on the generation, read from their files. */
export function installedWidgetIdsReader(dataDir: string, node: InstallRecords): LegacyWidgetIds {
  const known = new Map<string, readonly string[]>();
  return (generation) => {
    let ids = known.get(generation.generationId);
    if (ids === undefined) {
      const index = readNodeDirectory(dataDir);
      // A local install may be recorded under its path rather than the id the directory lists it by.
      const entries =
        index.kind === "configured"
          ? index.entries.filter(
              (entry) =>
                entry.packageId === generation.packageId || (entry.source.kind === "local" && entry.source.path === generation.packageId),
            )
          : [];
      const roots = installedRoots(node, entries, join(dataDir, "package-cache"), [generation]);
      ids = [...new Set(roots.flatMap((root) => declaredWidgetIds(root)))];
      known.set(generation.generationId, ids);
    }
    return ids;
  };
}

/**
 * Which instances of a package's widget ids are its own. A package may declare an id the host also provides (a built-in
 * canvas widget); instances the host made carry the host definition's digest and stay when the package goes. Only those
 * made from the package's own, differing definition are its.
 */
export function instanceOwnership(roots: readonly string[]): InstanceOwnership {
  const own = new Set(roots.flatMap((root) => readPackage(root).facets.map((facet) => definitionDigest(facet.definition))));
  return ({ definitionId, packageDigest }) => {
    const host = HOST_DEFINITION_DIGESTS.get(definitionId);
    return host === undefined || (packageDigest !== host && own.has(packageDigest));
  };
}

/**
 * Whether the host draws this instance although a package declares its widget id: the host provides that id too, and
 * the instance was not made from the package's own definition. `packageId` is the package whose frame would draw it.
 */
export function drawnByHost(
  dataDir: string,
  node: InstallRecords,
  packageId: string | undefined,
  instance: { definitionId: string; packageDigest: string },
): boolean {
  const host = HOST_DEFINITION_DIGESTS.get(instance.definitionId);
  if (host === undefined) return false;
  if (instance.packageDigest === host) return true;
  if (packageId === undefined) return false;
  const roots = installedRoots(node, [], join(dataDir, "package-cache"), packageGenerations(node, packageId));
  return !instanceOwnership(roots)(instance);
}
