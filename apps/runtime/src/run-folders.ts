import { resolvedFolder } from "@clarkcant/core";

/**
 * A folder a run was checked against: the path as it was named, and where it led when it was checked.
 *
 * A standing or delegated run is held to folders followed to where they really are. A link can be pointed elsewhere, or
 * a folder swapped for a link, while the run goes on, so they are followed again during it.
 */
export interface HeldFolder {
  path: string;
  real: string;
}

/** How often a run with held folders looks at them again between the commands it asks for. */
export const FOLDER_RECHECK_MS = 1_000;

/**
 * The first held path that no longer leads where it did, or nothing. A folder removed and made again at the same place
 * still leads there, which a build that empties its output folder does.
 */
export function movedFolder(held: readonly HeldFolder[]): string | undefined {
  return held.find((folder) => resolvedFolder(folder.path) !== folder.real)?.path;
}
