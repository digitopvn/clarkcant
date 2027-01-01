import { join } from "node:path";

import {
  declaredReachIsEmpty,
  declaredReachOf,
  decideResourceProfile,
  DEFAULT_RESOURCE_PROFILE,
  describeResourceProfile,
  type DeclaredReach,
  type PackageGeneration,
  type PackageManifest,
  type SkippedFacetsRecord,
  type ResourceGrant,
  type ResourceProfile,
  type ResourceProfileName,
  type ResourceRequest,
  type ServiceConnectionRequirement,
} from "@clarkcant/contracts";
import { type DirectoryIndexState, installedBuiltInRoot, readPackage } from "@clarkcant/core";

import { packageRootFrom, type ServiceHost } from "./service-host.ts";

/**
 * The resource profile a package is granted, as the places outside the service host read it: package details and a
 * widget frame's offscreen behaviour.
 *
 * A package with a service gets the service host's own decision, made against the engine. A package that runs nothing
 * in a container is decided here on the same rules without an engine, so a profile the policy refuses is refused for a
 * widget as it is for a service, and package details never claim a grant nobody made.
 */
export function packageResourceGrant(input: {
  packageId: string;
  request: ResourceRequest | undefined;
  serviceHost?: Pick<ServiceHost, "resourceGrant"> | undefined;
  policy?: ((input: { packageId: string; profile: ResourceProfileName }) => string | undefined) | undefined;
}): ResourceGrant {
  const decided = input.serviceHost?.resourceGrant?.(input.packageId);
  if (decided !== undefined) return decided;
  const requested = input.request?.profile ?? DEFAULT_RESOURCE_PROFILE;
  let policyRefusal: string | undefined;
  if (requested !== DEFAULT_RESOURCE_PROFILE) {
    try {
      policyRefusal = input.policy?.({ packageId: input.packageId, profile: requested });
    } catch (cause) {
      policyRefusal = `the execution policy could not be read (${cause instanceof Error ? cause.message : String(cause)})`;
    }
  }
  return decideResourceProfile({ request: input.request, needsContainer: false, capacity: undefined, policyRefusal });
}

/** What package details show about resources: the request, the decision, and the bounds or the reason in words. */
export type PackageResourcesView =
  | {
      requested: ResourceProfileName;
      status: "granted";
      profile: ResourceProfileName;
      /** The bounds as numbers, for a client to say in its own language. */
      bounds: {
        memoryMib: number;
        cpus: number;
        pids: number;
        tmpfsMib: number;
        callDeadlineMs: number;
        jobDeadlineMs: number;
        maxActiveJobs: number;
      };
      /** The same bounds in English words, for a caller with no language of its own (a CLI, a log). */
      summary: string;
      offscreen: ResourceProfile["offscreen"];
      notes: string[];
    }
  | { requested: ResourceProfileName; status: "degraded"; reason: string };

export function packageResourcesView(grant: ResourceGrant): PackageResourcesView {
  return grant.status === "granted"
    ? {
        requested: grant.requested,
        status: "granted",
        profile: grant.profile.name,
        bounds: {
          ...grant.profile.container,
          callDeadlineMs: grant.profile.callDeadlineMs,
          jobDeadlineMs: grant.profile.jobDeadlineMs,
          maxActiveJobs: grant.profile.maxActiveJobs,
        },
        summary: describeResourceProfile(grant.profile),
        offscreen: grant.profile.offscreen,
        notes: [...grant.notes],
      }
    : { requested: grant.requested, status: "degraded", reason: grant.reason };
}

/**
 * The manifest of an installed package, read from the files this node holds for it, or `unreadable` when the node has
 * no directory, no listing for that version and digest, or a manifest it cannot read.
 *
 * The caller reads the directory index once and passes it, so listing N packages is not N reads of the index.
 */
export function installedManifest(
  installed: {
    packageId: string;
    version: string;
    digest: string;
    snapshotDigest?: string | undefined;
    directorySource?: PackageGeneration["directorySource"];
    /** What its generation's install skipped, which stays out of the manifest read here (`InstalledReadOptions`). */
    skippedFacets?: SkippedFacetsRecord | undefined;
  },
  dataDir: string,
  index: DirectoryIndexState,
): PackageManifest | "unreadable" {
  const cacheRoot = join(dataDir, "package-cache");
  // A built-in's own copy answers for it whatever is listed now.
  const root =
    installedBuiltInRoot(installed, cacheRoot) ??
    (index.kind === "configured" ? packageRootFrom(index.entries, cacheRoot)(installed) : undefined);
  if (root === undefined) return "unreadable";
  try {
    const pkg = readPackage(root, { skippedAtInstall: installed.skippedFacets });
    // A manifest the reader could not read at all comes back empty, with its problems, not as an empty manifest.
    if (!("id" in pkg.manifest)) return "unreadable";
    return pkg.manifest;
  } catch {
    return "unreadable";
  }
}

/**
 * What an installed package reaches, from its own manifest (the declaration the host enforces), or `undefined` when it
 * reaches nothing.
 */
export function installedReach(manifest: PackageManifest): DeclaredReach | undefined {
  const reach = declaredReachOf(manifest);
  return declaredReachIsEmpty(reach) ? undefined : reach;
}

/** The account connection a package''s service declares, or `undefined`: at most one per package (`manifestProblems`). */
export function installedConnection(manifest: PackageManifest): ServiceConnectionRequirement | undefined {
  for (const facet of manifest.facets) {
    if (facet.kind === "tools" && facet.connection !== undefined) return facet.connection;
  }
  return undefined;
}