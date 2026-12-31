import {
  type CapabilityCandidate,
  type DirectoryEntry,
  type VerifiablePackageSource,
  entryFitsHost,
  platformForHost,
  verifiablePackageSourceSchema,
} from "@clarkcant/contracts";
import {
  HOST_API_VERSION,
  originOf,
  readDirectory,
  type DirectoryConfig,
  type DirectoryOrigin,
} from "@clarkcant/core";

import { isPrivateAddress } from "./task-browser.ts";
import { isNewerVersion } from "./update-checks.ts";

/**
 * Listings of the configured directories (the Marketplace, the person's own feeds and index file) as candidates.
 *
 * It wraps the one composed directory that search and install already read: no second catalog, and no installer.
 * A listing is the publisher's claim, so every candidate is `publisher-claimed` and grants nothing. Its acquisition is
 * set only when the listed source already names exact bytes (an exact npm version, an https git commit); a tag, a
 * range or an address this node will not take from a feed leaves it `unavailable`, never an executable option.
 * Installing still goes through `search_directory`'s Install card, which re-resolves the source and checks the digest.
 */

export type DirectoryListing = Pick<CapabilityCandidate, "form" | "title" | "summary" | "availability" | "acquisition"> & {
  key: string;
  requires: CapabilityCandidate["requires"];
  /** The source's name as it may be shown: never a path, and a feed address without its query or credentials. */
  origin: string;
};

function privateGitHost(source: VerifiablePackageSource): boolean {
  if (source.kind !== "git") return false;
  const host = new URL(source.url).hostname.toLowerCase().replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
  return host === "localhost" || host.endsWith(".localhost") || isPrivateAddress(host);
}

/**
 * How a compatible listing may be offered. `exact`: it names exact bytes. `own`: installable, but its source is one a
 * candidate cannot carry (a folder on this machine, a version tag in the person's own index file), so the graph leaves
 * it to `search_directory`. `refused`: no surface offers to install it.
 */
export function listingOffer(
  entry: Pick<DirectoryEntry, "source">,
  origin: Pick<DirectoryOrigin, "kind">,
): { offer: "exact"; source: VerifiablePackageSource } | { offer: "own" } | { offer: "refused"; why: string } {
  if (entry.source.kind === "local") return { offer: "own" };
  const exact = verifiablePackageSourceSchema.safeParse(entry.source);
  if (!exact.success) {
    const versionTag = entry.source.kind === "git" && /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(entry.source.ref);
    return origin.kind === "local-file" && versionTag
      ? { offer: "own" }
      : { offer: "refused", why: "its source does not name an exact version or commit" };
  }
  // The person's own index file may name a repository on their network; a feed may not.
  if (origin.kind !== "local-file" && privateGitHost(exact.data)) {
    return { offer: "refused", why: "its repository is on a private address" };
  }
  return { offer: "exact", source: exact.data };
}

type Found = { source: VerifiablePackageSource } | { why: string };

/** What the graph says about one listing, or `undefined` when it leaves the listing to `search_directory`. */
function acquirable(entry: DirectoryEntry, origin: DirectoryOrigin): Found | undefined {
  const platform = platformForHost(process.platform, process.arch);
  if (platform === undefined) return { why: "this platform runs no packages" };
  const fits = entryFitsHost({ entry, hostApi: HOST_API_VERSION, platform });
  if (!fits.ok) return { why: "it does not run on this platform or host version" };
  const offered = listingOffer(entry, origin);
  if (offered.offer === "own") return undefined;
  return offered.offer === "exact" ? { source: offered.source } : { why: offered.why };
}

function requirements(entry: DirectoryEntry): CapabilityCandidate["requires"] {
  const reach = entry.declaredReach;
  const origins = [
    ...(reach?.origins.map((item) => item.origin) ?? []),
    ...(reach?.connections?.flatMap((item) => item.endpoints) ?? []),
  ];
  return {
    install: true,
    credential: (reach?.secrets.length ?? 0) + (reach?.browserTokens.length ?? 0) + (reach?.connections?.length ?? 0) > 0,
    networkOrigins: [...new Set(origins)].slice(0, 16),
  };
}

/**
 * One listing per package that is not installed: its newest version that can be acquired here, else its newest.
 *
 * Reads the copies this node already has and never fetches: a query must work offline and must not make the node
 * contact anyone. `search_directory` and installing are what refresh a feed.
 */
export function directoryListings(
  config: DirectoryConfig,
  installed: ReadonlySet<string>,
): { listings: DirectoryListing[]; incomplete: number } {
  const state = readDirectory(config);
  if (state.kind === "not-configured") return { listings: [], incomplete: 0 };
  // A count only: a source's failure reason can quote what a feed sent.
  const incomplete = (state.sources ?? []).filter((status) => status.state !== "ready").length;
  if (state.kind !== "configured") return { listings: [], incomplete: Math.max(1, incomplete) };

  const newest = [...state.entries].sort((a, b) =>
    isNewerVersion(a.version, b.version) ? -1 : isNewerVersion(b.version, a.version) ? 1 : 0,
  );
  const chosen = new Map<string, { entry: DirectoryEntry; origin: DirectoryOrigin; found: Found }>();
  for (const entry of newest) {
    const origin = originOf(state, entry);
    if (origin === undefined || installed.has(entry.packageId)) continue;
    const held = chosen.get(entry.packageId);
    if (held !== undefined && "source" in held.found) continue;
    const found = acquirable(entry, origin);
    if (found === undefined) continue;
    if (held === undefined || "source" in found) chosen.set(entry.packageId, { entry, origin, found });
  }

  return {
    incomplete,
    listings: [...chosen.values()].map(({ entry, origin, found }): DirectoryListing => ({
      key: `${origin.id}\n${entry.packageId}`,
      form: "package",
      title: `${entry.packageId}@${entry.version}`,
      summary:
        "source" in found
          ? `${entry.displayName}: ${entry.description}`
          : `Cannot be installed from this listing (${found.why}). ${entry.displayName}: ${entry.description}`,
      availability: "source" in found ? "needs-acquisition" : "unavailable",
      ...("source" in found ? { acquisition: { kind: "package" as const, source: found.source } } : {}),
      requires: requirements(entry),
      origin: origin.kind === "local-file" ? "directory index file" : origin.label,
    })),
  };
}
