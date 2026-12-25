import { join } from "node:path";

import type { DirectoryEntry, PackageGeneration } from "@clarkcant/contracts";
import { declaredWidgetIds, installedSource, readPackage, type InstanceOwnership, type LegacyWidgetIds } from "@clarkcant/core";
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

/**
 * The folders this node installed these generations from, found through their directory listings.
 *
 * A version listed by a path on this machine is read from what a generation of it installed: its snapshot, or the path
 * for a generation installed before snapshots. A git or npm version is read from the fetched copy only when its bytes
 * are still the ones installed. A version no listing names, or whose files are gone, adds nothing.
 */
export function installedRoots(
  entries: readonly DirectoryEntry[],
  cacheRoot: string,
  generations: readonly PackageGeneration[],
): string[] {
  const roots = new Set<string>();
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
export function installedWidgetIdsReader(dataDir: string): LegacyWidgetIds {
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
      ids = [...new Set(installedRoots(entries, join(dataDir, "package-cache"), [generation]).flatMap((root) => declaredWidgetIds(root)))];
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
