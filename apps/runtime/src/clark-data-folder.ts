import { realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Whether a folder is Clark's own data folder, lies inside it or has it inside.
 *
 * That folder holds the node's token and database, so no other machine is let into any part of it, or into a folder that
 * takes it along. Folders are told apart by what the file system says they are rather than by how they are spelled, and
 * both as written and as links lead, so another spelling, another case or a link to it is the same folder.
 */
export function touchesClarkData(folder: string, dataDir: string): boolean {
  return isUnder(folder, dataDir) || isUnder(dataDir, folder);
}

/** Whether `inner` is `outer`, or below it. */
function isUnder(inner: string, outer: string): boolean {
  const wanted = identityOf(resolve(outer));
  return [resolve(inner), realOf(inner)].some((start) => {
    for (let at = start; ; at = dirname(at)) {
      if (identityOf(at) === wanted) return true;
      if (dirname(at) === at) return false;
    }
  });
}

function realOf(path: string): string {
  try {
    return realpathSync.native(resolve(path));
  } catch {
    return resolve(path);
  }
}

/** A folder by its device and number; by its path where it is not there or the file system gives no number. */
function identityOf(path: string): string {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return ino === 0n ? path : `${String(dev)}:${String(ino)}`;
  } catch {
    return path;
  }
}
