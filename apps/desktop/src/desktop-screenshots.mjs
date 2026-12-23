/**
 * The newest pictures in one folder the person approved.
 *
 * One look, when asked, at one folder and nothing below it. Links are not followed out of it. The look is bounded: past
 * that many files it stops, and says that it cannot be sure which are the newest. A folder that does not answer, as on a
 * network drive that is gone, is given up on.
 */

import { lstat, opendir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";

import { NoAnswer, createFileWait } from "./desktop-file-wait.mjs";

const realFiles = { lstat, opendir, realpath, stat };

const MAX_FOLDER_ENTRIES = 5_000;
/** How long a folder that does answer, but slowly, is looked through. Less than the wait for one that does not. */
const MAX_LOOKING_MS = 5_000;
export const MAX_RECENT = 12;
export const MAX_RECENT_AGE_MS = 24 * 60 * 60_000;

const PICTURE = /\.(?:png|jpe?g|webp|gif)$/i;

/**
 * @param {string} folder
 * @param {number} count
 * @param {{ maxEntries?: number, withinMs?: number, now?: number, files?: typeof realFiles, wait?: ReturnType<typeof createFileWait> }} [options] `withinMs`: none older than that
 * @returns {Promise<{ ok: true, paths: string[], incomplete: boolean } | { ok: false, refused: "NO_FOLDER" | "SOURCE_SILENT" }>} newest first
 */
export async function latestPictures(folder, count, options = {}) {
  try {
    return await (options.wait ?? createFileWait()).look(() => lookInto(folder, count, options));
  } catch (cause) {
    return { ok: false, refused: cause instanceof NoAnswer ? "SOURCE_SILENT" : "NO_FOLDER" };
  }
}

async function lookInto(folder, count, options) {
  const files = options.files ?? realFiles;
  const maxEntries = options.maxEntries ?? MAX_FOLDER_ENTRIES;
  const wanted = Math.min(MAX_RECENT, Math.max(1, Math.trunc(count)));
  const found = [];
  let seen = 0;
  let incomplete = false;
  const until = Date.now() + MAX_LOOKING_MS;
  // A link put in the folder's place leads to a folder nobody approved.
  if ((await realFolder(files, folder)) !== folder) return { ok: false, refused: "NO_FOLDER" };
  for await (const entry of await files.opendir(folder)) {
    seen += 1;
    if (seen > maxEntries || Date.now() > until) {
      incomplete = true;
      break;
    }
    if (!entry.isFile() || entry.name.startsWith(".") || !PICTURE.test(entry.name)) continue;
    const path = join(folder, entry.name);
    // Gone between listing and looking: it was not one of the pictures any more.
    const info = await files.lstat(path, { bigint: true }).catch(() => undefined);
    if (info?.isFile() === true) found.push({ path, at: info.mtimeNs, name: entry.name });
  }
  const since = options.withinMs === undefined ? undefined : BigInt(Math.trunc((options.now ?? Date.now()) - options.withinMs)) * 1_000_000n;
  const recent = since === undefined ? found : found.filter(({ at }) => at >= since);
  recent.sort((a, b) => {
    if (a.at !== b.at) return a.at < b.at ? 1 : -1;
    return a.name < b.name ? 1 : -1;
  });
  return { ok: true, paths: recent.slice(0, wanted).map(({ path }) => path), incomplete };
}

/**
 * The folder as it is kept: its real path.
 *
 * @param {string} path
 * @param {{ files?: typeof realFiles, wait?: ReturnType<typeof createFileWait> }} [options]
 * @returns {Promise<{ ok: true, folder: string } | { ok: false, refused: "NO_FOLDER" | "SOURCE_SILENT" }>}
 */
export async function approvedFolder(path, options = {}) {
  try {
    const folder = await (options.wait ?? createFileWait()).look(() => realFolder(options.files ?? realFiles, path));
    return folder === undefined ? { ok: false, refused: "NO_FOLDER" } : { ok: true, folder };
  } catch (cause) {
    return { ok: false, refused: cause instanceof NoAnswer ? "SOURCE_SILENT" : "NO_FOLDER" };
  }
}

async function realFolder(files, path) {
  const real = await files.realpath(path);
  return (await files.stat(real)).isDirectory() ? real : undefined;
}
