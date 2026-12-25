import { basename } from "node:path";

import {
  packageFetchedFromSchema,
  type InstallPlan,
  type PackageFetchedFrom,
  type PackageGeneration,
  type PackageSource,
} from "@clarkcant/contracts";
import { oneRow, parseJson, type Database } from "@clarkcant/storage";

import { cachedGitPath, cachedNpmPath, redactCredentials } from "./package-fetch.ts";

/**
 * Which npm package, git repository or folder an installed package's files came from, and whether a listing names the
 * same one.
 *
 * A directory can list any source under any package id, and it can change what it lists. Installing over an installed
 * package, and offering it an update, are only the same package continuing when the npm name or git repository is the
 * same; anything else is another author's code taking over its id, its widgets and its state.
 */

export type InstalledSourceIdentity =
  | PackageFetchedFrom
  /**
   * An install made before the source was recorded, known only from the cache folder it ran from. A listing's npm name
   * or git address can be checked against that folder but not read back from it.
   */
  | { kind: "fetched-copy"; registry: "npm" | "git"; folder: string; version: string }
  /** Nothing on this node says where the files came from. */
  | { kind: "unknown" };

/** What a generation records for a listing's source. A git address is kept without its password. */
export function fetchedFromOf(source: PackageSource): PackageFetchedFrom {
  switch (source.kind) {
    case "local":
      return { kind: "local" };
    case "npm":
      return { kind: "npm", name: source.name };
    case "git":
      return { kind: "git", url: redactCredentials(source.url) };
  }
}

/**
 * The source of an installed generation: as recorded on it, or, for one installed before that was kept, worked out from
 * what else it recorded. A snapshot is only ever taken of a folder; otherwise the consented plan of that install names
 * the artifact it installed.
 */
export function installedSourceIdentity(
  deps: { db: Database; nodeId: string },
  generation: PackageGeneration,
): InstalledSourceIdentity {
  const recorded = packageFetchedFromSchema.safeParse(generation.fetchedFrom);
  if (recorded.success) return recorded.data;
  if (generation.snapshotDigest !== undefined) return { kind: "local" };

  // The plan made before this generation, when there is one: a later plan of the same bytes may name another source.
  const row = oneRow<{ candidate: string }>(
    deps.db,
    `SELECT candidate FROM install_plans
      WHERE target_node_id = ? AND consented_digest IS NOT NULL
        AND json_extract(candidate, '$.id') = ? AND json_extract(candidate, '$.version') = ?
        AND json_extract(candidate, '$.digest') = ?
      ORDER BY (created_at <= ?) DESC, created_at DESC
      LIMIT 1`,
    deps.nodeId,
    generation.packageId,
    generation.version,
    generation.digest,
    generation.activatedAt,
  );
  if (row === undefined) return { kind: "unknown" };
  return artifactIdentity(parseJson<InstallPlan["candidate"]>(row.candidate, "install_plans.candidate").artifactUrl, generation.version);
}

/** What a plan's artifact address says about its source: the address itself, or the cache folder it was fetched into. */
function artifactIdentity(artifactUrl: string, version: string): InstalledSourceIdentity {
  if (artifactUrl.startsWith("npm:")) {
    const spec = artifactUrl.slice("npm:".length);
    const at = spec.lastIndexOf("@");
    return at > 0 ? { kind: "npm", name: spec.slice(0, at) } : { kind: "unknown" };
  }
  if (artifactUrl.startsWith("file:")) {
    // Compared by its last folders, so a data folder moved since the install still reads the same.
    const segments = artifactUrl.slice("file:".length).split(/[\\/]/).filter((segment) => segment !== "");
    const [root, registry, folder] = segments.slice(-3);
    if (root === "package-cache" && folder !== undefined) {
      if (registry === "npm") return { kind: "fetched-copy", registry: "npm", folder, version };
      if (registry === "git") return { kind: "fetched-copy", registry: "git", folder, version };
    }
    return { kind: "local" };
  }
  const hash = artifactUrl.lastIndexOf("#");
  return hash > 0 ? { kind: "git", url: redactCredentials(artifactUrl.slice(0, hash)) } : { kind: "unknown" };
}

/**
 * Whether a listing with this source may replace, or update, an installed package of this identity.
 *
 * A folder on this machine is the person's own choice of files (only their own index file and dev sessions list one), so
 * switching to or from a folder is allowed. Between npm packages and git repositories the name or address must be the
 * same one; an install this node cannot place takes neither.
 */
export function takesFrom(identity: InstalledSourceIdentity, source: PackageSource | PackageFetchedFrom): boolean {
  if (source.kind === "local" || identity.kind === "local") return true;
  switch (identity.kind) {
    case "npm":
      return source.kind === "npm" && source.name === identity.name;
    case "git":
      return source.kind === "git" && redactCredentials(source.url) === identity.url;
    case "fetched-copy":
      if (source.kind === "npm") {
        return identity.registry === "npm" && identity.folder === basename(cachedNpmPath("", source.name, identity.version));
      }
      // The folder is the address's fingerprint followed by the ref, and a new ref of the same repository is an update.
      return identity.registry === "git" && identity.folder.startsWith(basename(cachedGitPath("", source.url, "")));
    case "unknown":
      return false;
  }
}

/**
 * Whether two installs under one package id are the same package continuing, so that what the earlier one left (the
 * widgets an uninstall took offline, a version to roll back to) belongs to the later one: `takesFrom`'s rule, between
 * two installs. Installs whose source this node cannot read back match only each other, or the same cache folder.
 */
export function sameLineage(a: InstalledSourceIdentity, b: InstalledSourceIdentity): boolean {
  if (a.kind === "local" || b.kind === "local") return true;
  if (a.kind === "npm" || a.kind === "git") return takesFrom(b, a);
  if (b.kind === "npm" || b.kind === "git") return takesFrom(a, b);
  if (a.kind === "unknown" || b.kind === "unknown") return a.kind === b.kind;
  return a.registry === b.registry && cachedPackage(a) === cachedPackage(b);
}

/** A cache folder's name without the part that changes from one version of a package to the next. */
function cachedPackage(copy: { registry: "npm" | "git"; folder: string; version: string }): string {
  return copy.registry === "npm"
    ? copy.folder.slice(0, -basename(cachedNpmPath("", "", copy.version)).length)
    : copy.folder.slice(0, basename(cachedGitPath("", "", "")).length);
}
