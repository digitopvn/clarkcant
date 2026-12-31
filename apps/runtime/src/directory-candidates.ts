import {
  type CapabilityCandidate,
  type CapabilityQuery,
  type DirectoryEntry,
  type VerifiablePackageSource,
  entryFitsHost,
  platformForHost,
  verifiablePackageSourceSchema,
} from "@clarkcant/contracts";
import {
  HOST_API_VERSION,
  directoryProblems,
  originOf,
  readDirectory,
  refreshDirectory,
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

/** How old a feed copy may be before a query fetches it again, and the longest that fetch may take. */
const REFRESH_AGE_MS = 15 * 60_000;
const REFRESH_TIMEOUT_MS = 5_000;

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

/** Why a listing cannot be offered for acquisition, or the exact source it would be acquired from. */
function acquirable(entry: DirectoryEntry, origin: DirectoryOrigin): { source: VerifiablePackageSource } | { why: string } {
  const platform = platformForHost(process.platform, process.arch);
  if (platform === undefined) return { why: "this platform runs no packages" };
  const fits = entryFitsHost({ entry, hostApi: HOST_API_VERSION, platform });
  if (!fits.ok) return { why: fits.reason };
  // A folder path is not repeated into a candidate, which holds no file path.
  if (entry.source.kind === "local") return { why: "it is listed from a folder on this machine" };
  const exact = verifiablePackageSourceSchema.safeParse(entry.source);
  if (!exact.success) return { why: "its source does not name an exact version or commit" };
  // The person's own index file may name a repository on their network; a feed may not.
  if (origin.kind !== "local-file" && privateGitHost(exact.data)) return { why: "its repository is on a private address" };
  return { source: exact.data };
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
 * A feed is fetched again only when its copy is old, within the query's own time budget. The fetch sends nothing about
 * what was asked.
 */
export async function directoryListings(
  config: DirectoryConfig,
  installed: ReadonlySet<string>,
  budget: CapabilityQuery["budget"],
): Promise<{ listings: DirectoryListing[]; problems?: string }> {
  await refreshDirectory(config, {
    maxAgeMs: REFRESH_AGE_MS,
    // Leaves the search room to read the copy and answer inside its own bound.
    limits: { timeoutMs: Math.max(1, Math.min(REFRESH_TIMEOUT_MS, Math.floor(budget.maxWallClockMs * 0.75))) },
  });
  const state = readDirectory(config);
  if (state.kind === "not-configured") return { listings: [] };
  const problems = directoryProblems(state.sources);
  if (state.kind !== "configured") return { listings: [], problems: problems ?? state.reason };

  const newest = [...state.entries].sort((a, b) =>
    isNewerVersion(a.version, b.version) ? -1 : isNewerVersion(b.version, a.version) ? 1 : 0,
  );
  const chosen = new Map<string, { entry: DirectoryEntry; origin: DirectoryOrigin; found: ReturnType<typeof acquirable> }>();
  for (const entry of newest) {
    const origin = originOf(state, entry);
    if (origin === undefined || installed.has(entry.packageId)) continue;
    const held = chosen.get(entry.packageId);
    if (held !== undefined && "source" in held.found) continue;
    const found = acquirable(entry, origin);
    if (held === undefined || "source" in found) chosen.set(entry.packageId, { entry, origin, found });
  }

  return {
    ...(problems === undefined ? {} : { problems }),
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
