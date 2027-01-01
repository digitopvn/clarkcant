/**
 * Search results as packages rather than as versions: one row per package and listing directory, saying what this node
 * already has of it.
 */

/** The installed facts a row is compared with, as `GET /packages` reports them. */
export interface InstalledForListing {
  packageId: string;
  version: string;
  directorySource?: { id: string } | undefined;
  listing?: { listingId: string; sourceId: string; update?: { version: string } | undefined } | undefined;
}

export interface ListedVersion {
  packageId: string;
  version: string;
  sourceId?: string | undefined;
}

/** The versions of one package from one directory, in the order the node listed them: newest first. */
export function groupListings<T extends ListedVersion>(rows: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.sourceId ?? ""}\n${row.packageId}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [row]);
    else group.push(row);
  }
  return [...groups.values()];
}

export type ListingState =
  | { kind: "not-installed" }
  | { kind: "installed"; installedVersion: string }
  | { kind: "updatable"; installedVersion: string; update: string }
  /** Installed, but from a different directory than this row's, so this row's versions are not its updates. */
  | { kind: "other-source"; installedVersion: string };

export function listingState(row: ListedVersion, installed: readonly InstalledForListing[]): ListingState {
  const match = installed.find((entry) => (entry.listing?.listingId ?? entry.packageId) === row.packageId);
  if (match === undefined) return { kind: "not-installed" };
  const installedVersion = match.version;
  const from = match.listing?.sourceId ?? match.directorySource?.id;
  if (row.sourceId !== undefined && from !== undefined && from !== row.sourceId) return { kind: "other-source", installedVersion };
  const update = match.listing?.update?.version;
  return update === undefined ? { kind: "installed", installedVersion } : { kind: "updatable", installedVersion, update };
}

/**
 * The version a package's row is about, and the rest behind it: the update when there is one to take, the installed one
 * when it is up to date, and otherwise the newest listed.
 */
export function splitListing<T extends ListedVersion>(group: readonly T[], state: ListingState): { primary: T; others: T[] } {
  const wanted = state.kind === "updatable" ? state.update : state.kind === "installed" ? state.installedVersion : undefined;
  const primary = group.find((row) => row.version === wanted) ?? (group[0] as T);
  return { primary, others: group.filter((row) => row !== primary) };
}
