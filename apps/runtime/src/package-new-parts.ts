import {
  declaredReachIsEmpty,
  declaredReachMismatch,
  declaredReachOf,
  declaredResourcesMismatch,
  facetsNowUnderstood,
  readSkippedFacetsRecord,
  riskLaneFor,
  UNREADABLE_SKIPPED_FACETS,
  type NewPartsView,
  type PackageGeneration,
} from "@clarkcant/contracts";
import { type DirectoryIndexState } from "@clarkcant/core";
import { oneRow, parseJson, type Database } from "@clarkcant/storage";

import { localFilesUnchanged } from "./application/package-install.ts";
import { installedManifest } from "./package-resources.ts";

/**
 * Parts of an installed package that its install left out because this node did not know their kind, and that it
 * understands now (`PackageGeneration.skippedFacets`).
 *
 * The person never consented to their reach, so they stay inert for that generation. This only says what they are; turning
 * them on is a new install of the same files, which the execution policy decides like any other (`installPackage`).
 */

type Runtime = { db: Database; dataDir: string; identity: { nodeId: string } };

export type NewParts =
  | { state: "offered"; generation: PackageGeneration; view: NewPartsView }
  /** Nothing is held back that this node could turn on. */
  | { state: "none" }
  /** There are parts, but the directory no longer lists exactly what is installed, so it cannot be installed again. */
  | { state: "listing-changed"; view?: NewPartsView }
  | { state: "not-installed" };

/**
 * What can be turned on for `packageId` now. Read from the installed files each time, never stored: the manifest of the
 * bytes that were consented to is what says what the skipped parts are and reach. A record or a manifest that cannot be
 * read offers nothing.
 */
export function newPartsOf(runtime: Runtime, packageId: string, index: DirectoryIndexState): NewParts {
  const row = oneRow<{ document: string }>(
    runtime.db,
    "SELECT document FROM package_generations WHERE package_id = ? AND node_id = ? AND superseded_at IS NULL",
    packageId,
    runtime.identity.nodeId,
  );
  if (row === undefined) return { state: "not-installed" };
  const generation = parseJson<PackageGeneration>(row.document, "package_generations.document");
  const recorded = readSkippedFacetsRecord(generation.skippedFacets);
  // Most packages skipped nothing, and are answered without reading a file.
  if (recorded === UNREADABLE_SKIPPED_FACETS || recorded.length === 0) return { state: "none" };
  const manifest = installedManifest({ ...generation, skippedFacets: undefined }, runtime.dataDir, index);
  if (manifest === "unreadable") {
    // The installed files are found through the listing, so one that no longer names them says nothing about the parts.
    const listed = index.kind === "configured" && index.entries.some((e) => e.packageId === packageId && e.digest === generation.digest);
    return { state: listed ? "none" : "listing-changed" };
  }
  const facets = facetsNowUnderstood(manifest.facets, recorded);
  if (facets.length === 0) return { state: "none" };
  const reach = declaredReachOf({ facets });
  const view: NewPartsView = {
    parts: facets.map((facet) => ({ kind: facet.kind, id: facet.id, lane: facet.isolation })),
    lane: riskLaneFor(facets.map((facet) => facet.isolation)),
    ...(declaredReachIsEmpty(reach) ? {} : { reach }),
  };
  const entry =
    index.kind === "configured"
      ? index.entries.find((candidate) => candidate.packageId === packageId && candidate.version === generation.version)
      : undefined;
  // The checks the install will make, so what is offered is not refused when it is pressed.
  const installable =
    entry !== undefined &&
    entry.digest === generation.digest &&
    localFilesUnchanged(entry, generation.snapshotDigest) &&
    declaredReachMismatch(entry.declaredReach, declaredReachOf(manifest)) === undefined &&
    declaredResourcesMismatch(entry.resources, manifest.resources) === undefined;
  return installable ? { state: "offered", generation, view } : { state: "listing-changed", view };
}
