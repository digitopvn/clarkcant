/**
 * The newest pictures in one folder the person approved.
 *
 * One look, when asked, at one folder and nothing below it. Links are not followed out of it. The look is bounded: past
 * that many files it stops, and says that it cannot be sure which are the newest.
 */

import { lstat, opendir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";

const MAX_FOLDER_ENTRIES = 5_000;
export const MAX_RECENT = 12;
export const MAX_RECENT_AGE_MS = 24 * 60 * 60_000;

const PICTURE = /\.(?:png|jpe?g|webp|gif)$/i;

/**
 * @param {string} folder
 * @param {number} count
 * @param {{ maxEntries?: number, withinMs?: number, now?: number }} [options] `withinMs`: none older than that
 * @returns {Promise<{ ok: true, paths: string[], incomplete: boolean } | { ok: false, refused: "NO_FOLDER" }>} newest first
 */
export async function latestPictures(folder, count, options = {}) {
  const maxEntries = options.maxEntries ?? MAX_FOLDER_ENTRIES;
  const wanted = Math.min(MAX_RECENT, Math.max(1, Math.trunc(count)));
  const found = [];
  let seen = 0;
  let incomplete = false;
  try {
    // A link put in the folder's place leads to a folder nobody approved.
    if ((await approvedFolder(folder)) !== folder) return { ok: false, refused: "NO_FOLDER" };
    for await (const entry of await opendir(folder)) {
      seen += 1;
      if (seen > maxEntries) {
        incomplete = true;
        break;
      }
      if (!entry.isFile() || entry.name.startsWith(".") || !PICTURE.test(entry.name)) continue;
      const path = join(folder, entry.name);
      // Gone between listing and looking: it was not one of the pictures any more.
      const info = await lstat(path, { bigint: true }).catch(() => undefined);
      if (info?.isFile() === true) found.push({ path, at: info.mtimeNs, name: entry.name });
    }
  } catch {
    return { ok: false, refused: "NO_FOLDER" };
  }
  const since = options.withinMs === undefined ? undefined : BigInt(Math.trunc((options.now ?? Date.now()) - options.withinMs)) * 1_000_000n;
  const recent = since === undefined ? found : found.filter(({ at }) => at >= since);
  recent.sort((a, b) => {
    if (a.at !== b.at) return a.at < b.at ? 1 : -1;
    return a.name < b.name ? 1 : -1;
  });
  return { ok: true, paths: recent.slice(0, wanted).map(({ path }) => path), incomplete };
}

/** The folder as it is kept: its real path, or nothing when it is not a folder. @param {string} path */
export async function approvedFolder(path) {
  try {
    const real = await realpath(path);
    return (await stat(real)).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}
