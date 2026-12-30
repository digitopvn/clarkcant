import { platformForHost, type DirectoryEntry, type Platform } from "@clarkcant/contracts";
import { PRE_SOURCES_DIRECTORY_SOURCE, originIsSource, originOf, type DirectoryIndexState } from "@clarkcant/core";

import { isNewerVersion, isUpdateFor, type InstalledForUpdate } from "../update-checks.ts";

/**
 * What a list of installed packages can say beyond the record: the name people read, the id a directory lists the
 * package under, and whether there is an update to it (`isUpdateFor`).
 */
export interface InstalledListing {
  displayName?: string;
  listingId: string;
  sourceId: string;
  update?: { version: string };
}

export function installedListing(input: {
  installed: InstalledForUpdate;
  /** The name in the installed package's own manifest, when the node could read it. */
  manifestName: string | undefined;
  index: DirectoryIndexState;
  platform?: Platform | undefined;
}): InstalledListing {
  const { installed, index } = input;
  const entries = index.kind === "configured" ? index.entries : [];
  // A package installed from a folder is recorded under its path, which only the directory's local entry names.
  const listed =
    entries.find((entry) => entry.packageId === installed.packageId && entry.version === installed.version) ??
    entries.find((entry) => entry.source.kind === "local" && entry.source.path === installed.packageId) ??
    entries.find((entry) => entry.packageId === installed.packageId);
  const listingId = listed?.packageId ?? installed.packageId;
  const recorded = installed.directorySource ?? PRE_SOURCES_DIRECTORY_SOURCE;
  // Named by the id the source has now, which is what a search row carries.
  const sources = index.kind === "configured" ? (index.sources ?? []) : [];
  const sourceId = sources.find((status) => originIsSource(status.origin, recorded))?.origin.id ?? recorded.id;
  const displayName = input.manifestName ?? listed?.displayName;
  const platform = "platform" in input ? input.platform : platformForHost(process.platform, process.arch);

  let newest: DirectoryEntry | undefined;
  if (platform !== undefined) {
    for (const entry of entries) {
      const origin = originOf(index, entry);
      const offered = { ...entry, ...(origin === undefined ? {} : { origin }) };
      if (!isUpdateFor({ ...installed, packageId: listingId }, offered, platform)) continue;
      if (newest === undefined || isNewerVersion(entry.version, newest.version)) newest = entry;
    }
  }

  return {
    ...(displayName === undefined ? {} : { displayName }),
    listingId,
    sourceId,
    ...(newest === undefined ? {} : { update: { version: newest.version } }),
  };
}

/** The name a directory still lists an uninstalled package under, when it does. */
export function listedName(packageId: string, index: DirectoryIndexState): string | undefined {
  if (index.kind !== "configured") return undefined;
  return index.entries.find(
    (entry) => entry.packageId === packageId || (entry.source.kind === "local" && entry.source.path === packageId),
  )?.displayName;
}
