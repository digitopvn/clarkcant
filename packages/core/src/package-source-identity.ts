import { existsSync } from "node:fs";
import { basename, join } from "node:path";

import {
  packageFetchedFromSchema,
  type InstallPlan,
  type PackageFetchedFrom,
  type PackageGeneration,
  type PackageSource,
} from "@clarkcant/contracts";
import { getPackageGitAddress, oneRow, parseJson, putPackageGitAddress, type Database } from "@clarkcant/storage";
import { z } from "zod";

import { cachedGitPath, cachedLocalSnapshotPath, cachedNpmPath, fetchedCopyDigest, redactCredentials } from "./package-fetch.ts";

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

/** An installed source identity as it is written down beside what belongs to it. */
export const installedSourceIdentitySchema = z.union([
  packageFetchedFromSchema,
  z.strictObject({
    kind: z.literal("fetched-copy"),
    registry: z.enum(["npm", "git"]),
    folder: z.string().min(1),
    version: z.string().min(1),
  }),
  z.strictObject({ kind: z.literal("unknown") }),
]);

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
 * Write down which repository a fetched copy's folder was made from, when the listed address holds credentials. Such a
 * folder is named by a fingerprint of the address as listed, while a recorded source has the credentials left out, so
 * nothing else would show that an install known only by its folder is the same repository. No credential is written.
 */
export function rememberListedAddress(deps: { db: Database }, source: PackageSource): void {
  if (source.kind !== "git") return;
  const url = redactCredentials(source.url);
  if (url === source.url) return;
  putPackageGitAddress(deps.db, { copyPrefix: basename(cachedGitPath("", source.url, "")), url });
}

/** An identity with all this node knows of it: a git copy known only by its folder is its repository, once listed. */
export function knownSource(deps: { db: Database }, identity: InstalledSourceIdentity): InstalledSourceIdentity {
  if (identity.kind !== "fetched-copy" || identity.registry !== "git") return identity;
  const url = getPackageGitAddress(deps.db, cachedPackage(identity));
  return url === undefined ? identity : { kind: "git", url };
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

  const artifactUrl = plannedArtifact(deps, generation);
  return artifactUrl === undefined ? { kind: "unknown" } : knownSource(deps, artifactIdentity(artifactUrl, generation.version));
}

/** The artifact address the consented plan of this generation's install named. */
function plannedArtifact(deps: { db: Database; nodeId: string }, generation: PackageGeneration): string | undefined {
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
  return row === undefined ? undefined : parseJson<InstallPlan["candidate"]>(row.candidate, "install_plans.candidate").artifactUrl;
}

/**
 * The folder holding the files an installed generation was made from, found through what this node recorded rather than
 * through what a directory lists now: the snapshot it runs from, or the folder its consented plan names. A fetched copy
 * only while its bytes are still the ones installed. A folder installed before snapshots is read where it is, as such an
 * install runs.
 */
export function installedArtifactRoot(
  deps: { db: Database; nodeId: string },
  generation: PackageGeneration,
  cacheRoot: string,
): string | undefined {
  if (generation.snapshotDigest !== undefined) {
    const snapshot = cachedLocalSnapshotPath(cacheRoot, generation.snapshotDigest);
    return snapshot !== undefined && existsSync(snapshot) ? snapshot : undefined;
  }
  const artifactUrl = plannedArtifact(deps, generation);
  if (artifactUrl === undefined) return undefined;
  const identity = artifactIdentity(artifactUrl, generation.version);
  let copy: { path: string; git: boolean };
  switch (identity.kind) {
    case "local": {
      const path = artifactUrl.slice("file:".length);
      return generation.directorySource === undefined && existsSync(path) ? path : undefined;
    }
    case "fetched-copy":
      copy = { path: join(cacheRoot, identity.registry, identity.folder), git: identity.registry === "git" };
      break;
    case "npm":
      copy = { path: cachedNpmPath(cacheRoot, identity.name, generation.version), git: false };
      break;
    case "git": {
      const hash = artifactUrl.lastIndexOf("#");
      copy = { path: cachedGitPath(cacheRoot, artifactUrl.slice(0, hash), artifactUrl.slice(hash + 1)), git: true };
      break;
    }
    case "unknown":
      return undefined;
  }
  return fetchedCopyDigest(copy.path, copy.git ? [".git"] : []) === generation.digest ? copy.path : undefined;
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
