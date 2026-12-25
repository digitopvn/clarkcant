import { entryFitsHost, platformForHost, type DirectoryEntry, type Platform } from "@clarkcant/contracts";
import {
  HOST_API_VERSION,
  LOCAL_DIRECTORY_SOURCE_ID,
  PRE_SOURCES_DIRECTORY_SOURCE,
  originOf,
  type DirectoryIndexState,
} from "@clarkcant/core";

import { isNewerVersion } from "../update-checks.ts";

/**
 * What a list of installed packages can say beyond the record: the name people read, the id a directory lists the
 * package under, and whether the same source lists a newer version that runs here.
 */
export interface InstalledListing {
  displayName?: string;
  listingId: string;
  sourceId: string;
  update?: { version: string };
}

/** The version a package installed from a folder is recorded with: there is no published one to compare. */
const UNPUBLISHED_VERSION = "0.0.0-local";

export function installedListing(input: {
  installed: { packageId: string; version: string; directorySource?: { id: string } | undefined };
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
  const sourceId = (installed.directorySource ?? PRE_SOURCES_DIRECTORY_SOURCE).id;
  const displayName = input.manifestName ?? listed?.displayName;
  const platform = "platform" in input ? input.platform : platformForHost(process.platform, process.arch);

  let newest: DirectoryEntry | undefined;
  if (installed.version !== UNPUBLISHED_VERSION && platform !== undefined) {
    for (const entry of entries) {
      // The same rule the update notices follow: the same source, installable here, and newer.
      if (
        entry.packageId === listingId &&
        (originOf(index, entry)?.id ?? LOCAL_DIRECTORY_SOURCE_ID) === sourceId &&
        entry.digest.trim() !== "" &&
        entryFitsHost({ entry, hostApi: HOST_API_VERSION, platform }).ok &&
        isNewerVersion(entry.version, newest?.version ?? installed.version)
      ) {
        newest = entry;
      }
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
