import {
  directoryEntrySchema,
  directorySourceRefSchema,
  UNREADABLE_SKIPPED_FACETS,
  readSkippedFacetsRecord,
  riskLaneFor,
  skippedFacetsRecordLanes,
  type DirectorySourceRef,
  type PackageGeneration,
  type RecordedSkippedFacet,
  type RiskLane,
} from "@clarkcant/contracts";
import { allRows, parseJson, oneRow } from "@clarkcant/storage";

import type { InstallDeps } from "./install-lifecycle.ts";
import { previousPackageVersion } from "./package-lifecycle.ts";
import { installedSourceIdentity, type InstalledSourceIdentity } from "./package-source-identity.ts";

/**
 * What is installed, and what it is.
 *
 * The marketplace's UI has to answer four questions about every installed package — where it came from, which
 * version, which digest, and which risk lane — and three of those are things a user cannot check for themselves.
 * A digest especially: it is the only thing that ties what is running to what was approved, so a list that showed a
 * version without one would be inviting trust it has not earned.
 *
 * The lane is derived from the plan's isolation, not from the package's own description. A package is as trusted as
 * its least isolated facet, and a listing that took the publisher's word for it would make the label decorative.
 */

export interface InstalledPackageView {
  packageId: string;
  version: string;
  digest: string;
  codeGeneration: string;
  activatedAt: string;
  /** Where it came from, as the plan recorded it at consent time. */
  source: {
    /** The tier the resolver assigned, so "found on the internet" is never dressed up as "first-party". */
    sourceTier: string;
    rationale: string;
    artifactUrl: string;
  };
  /** The strongest lane among the package's facets. */
  lane: RiskLane;
  /** True when the plan that installed it is still the active one. */
  consentedDigest: string | undefined;
  /**
   * The frozen build input this generation was activated against, when it had one.
   *
   * From the generation rather than the plan: what is running is a fact about the generation, and a superseded plan
   * must not be able to change the answer. Absent means nothing was frozen, which is a different statement from an
   * empty closure and is reported as such.
   */
  lock:
    | { ref: string; digest: string; coverage: string }
    | undefined;
  /** The version a rollback would make active again, when another version was ever active on this node. */
  previousVersion: string | undefined;
  /**
   * For a package listed by a path on this machine: the content digest of the snapshot of its files this generation
   * runs from (`PackageGeneration.snapshotDigest`). Absent for a git or npm install and for a local one made before
   * snapshots.
   */
  snapshotDigest?: string;
  /**
   * The directory source the installed listing came from (`PackageGeneration.directorySource`). Updates are offered from
   * this source only. Absent for a package installed before the source was recorded.
   */
  directorySource?: DirectorySourceRef;
  /**
   * The npm name, git repository or folder the installed files came from (`installedSourceIdentity`). Updates are
   * offered from the same one only.
   */
  fetchedFrom?: InstalledSourceIdentity;
  /**
   * The facets the install left out because this node did not know their kind (`PackageGeneration.skippedFacets`):
   * declared but not understood, so never run, shown or granted for this generation. Their lanes count in `lane`.
   * Absent when nothing was skipped. "unreadable" when the generation holds a record this node cannot parse: every
   * reader then treats the package as unreadable, and lane counts it as 	rusted-native.
   */
  skippedFacets?: RecordedSkippedFacet[] | typeof UNREADABLE_SKIPPED_FACETS;
}

/**
 * The active generation of every package on this node.
 *
 * Only active generations: a superseded one is history, and listing it would make an uninstalled package look
 * present. When a rollback happens the active row changes, so this list follows the rollback without anything here
 * needing to know about it.
 */
export function listInstalledPackages(deps: InstallDeps): InstalledPackageView[] {
  const rows = allRows<{
    generation_id: string;
    package_id: string;
    version: string;
    digest: string;
    code_generation: string;
    activated_at: string;
    document: string;
  }>(
    deps.db,
    `SELECT generation_id, package_id, version, digest, code_generation, activated_at, document
       FROM package_generations
      WHERE node_id = ? AND superseded_at IS NULL
      ORDER BY package_id`,
    deps.nodeId,
  );

  return rows.map((row) => {
    /*
     * The plan, not the generation. A generation records what is running; the plan records what was consented to —
     * the source it came from and the isolation the supervisor decided on. Reading those off the generation would
     * mean guessing, and the two answers that matter here (where it came from, how isolated it is) are exactly the
     * ones a generation does not carry.
     */
    const planRow = oneRow<{ consented_digest: string | null; document: string }>(
      deps.db,
      "SELECT consented_digest, document FROM install_plans WHERE candidate LIKE ? ORDER BY created_at DESC LIMIT 1",
      `%${row.digest}%`,
    );
    const plan = planRow === undefined
      ? undefined
      : parseJson<{
          candidate?: { rationale?: string; artifactUrl?: string; sourceTier?: string };
          isolationPlan?: { isolation: string }[];
        }>(planRow.document, "install_plans.document");

    const isolations = (plan?.isolationPlan ?? [])
      .map((facet) => facet.isolation)
      .filter((isolation): isolation is "declarative" | "service" | "isolated-ui" | "trusted-native" =>
        ["declarative", "service", "isolated-ui", "trusted-native"].includes(isolation),
      );

    const generation = parseJson<{
      lockRef?: string;
      lockDigest?: string;
      lockCoverage?: string;
      snapshotDigest?: string;
      directorySource?: unknown;
      skippedFacets?: unknown;
    }>(row.document, "package_generations.document");
    // Read through its schema: a record this node cannot read names no source, rather than a source it guessed.
    const directorySource = directorySourceRefSchema.safeParse(generation.directorySource);
    // A record that is there but does not parse fails closed: no reader can tell which facets it held back.
    const skippedFacets = readSkippedFacetsRecord(generation.skippedFacets);

    return {
      packageId: row.package_id,
      version: row.version,
      digest: row.digest,
      codeGeneration: row.code_generation,
      activatedAt: row.activated_at,
      source: {
        sourceTier: plan?.candidate?.sourceTier ?? "unknown",
        rationale: plan?.candidate?.rationale ?? "",
        artifactUrl: plan?.candidate?.artifactUrl ?? "",
      },
      // A skipped facet's lane counted in the lane its capabilities were granted in, so it counts in the lane shown.
      lane: riskLaneFor([...isolations, ...skippedFacetsRecordLanes(skippedFacets)]),
      consentedDigest: planRow?.consented_digest ?? undefined,
      lock:
        generation.lockRef === undefined || generation.lockDigest === undefined
          ? undefined
          : {
              ref: generation.lockRef,
              digest: generation.lockDigest,
              coverage: generation.lockCoverage ?? "unknown",
            },
      // A built-in package runs the copy the app ships, so an older version of it has no files to go back to.
      previousVersion:
        directorySource.success && directorySource.data.kind === "bundled" ? undefined : previousPackageVersion(deps, row.package_id),
      ...(generation.snapshotDigest === undefined ? {} : { snapshotDigest: generation.snapshotDigest }),
      ...(directorySource.success ? { directorySource: directorySource.data } : {}),
      fetchedFrom: installedSourceIdentity(deps, parseJson<PackageGeneration>(row.document, "package_generations.document")),
      ...(skippedFacets !== UNREADABLE_SKIPPED_FACETS && skippedFacets.length === 0 ? {} : { skippedFacets }),
    };
  });
}

/**
 * A directory listing as the UI shows it.
 *
 * Kept separate from what is installed because the two are different questions: this is what could be installed,
 * and it carries the compatibility answer so a listing that cannot run here is not offered as one that can.
 */
export function describeDirectoryEntry(entry: unknown): { ok: true; summary: string } | { ok: false; reason: string } {
  const parsed = directoryEntrySchema.safeParse(entry);
  if (!parsed.success) return { ok: false, reason: "the directory entry does not match the schema" };
  const value = parsed.data;
  return {
    ok: true,
    // One line per entry, and every field the contract requires to be visible: source, version, digest and lane.
    summary:
      `${value.packageId}@${value.version} · ${value.riskTier} · ${String(value.sizeBytes)} B · ` +
      `${value.publisher.id} · ${value.publisher.license} · ${value.digest}`,
  };
}
