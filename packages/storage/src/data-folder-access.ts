import { chmodSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Whether the other accounts of a computer can get at a node's data.
 *
 * A folder made by this version is closed to them. One from before, or one somebody made by hand, may not be, and it is
 * left as it is found: another account may be using it on purpose. So a node says so, and closing it is a person's to ask.
 */

/** The group every person's account is in: `staff` on macOS, `users` on Linux. What it may do, all of them may. */
const EVERYBODY = process.platform === "darwin" ? 20 : 100;

/** Going into a folder is what opens the files in it, so only that is looked at. */
function letsOthersIn(folder: string): boolean {
  const { mode, gid } = statSync(folder);
  return (mode & 0o001) !== 0 || (gid === EVERYBODY && (mode & 0o010) !== 0);
}

/**
 * Whether other accounts can go into this folder. Every folder above it has to let them through as well: a home folder
 * that is closed closes what is in it. Windows keeps this in a way these numbers do not show, so nothing is claimed there.
 */
export function dataFolderIsOpenToOthers(dataDir: string): boolean {
  if (process.platform === "win32") return false;
  try {
    for (let folder = realpathSync(dataDir); ; folder = dirname(folder)) {
      if (!letsOthersIn(folder)) return false;
      if (dirname(folder) === folder) return true;
    }
  } catch {
    return false;
  }
}

/**
 * Keep a data folder to the account that owns it. `kept-open` when the disk it is on takes the change and does not keep it,
 * as one formatted for Windows does.
 */
export function closeDataFolder(dataDir: string): "closed" | "kept-open" | "not-here" {
  if (process.platform === "win32") return "not-here";
  const folder = resolve(dataDir);
  chmodSync(folder, 0o700);
  return (statSync(folder).mode & 0o077) === 0 ? "closed" : "kept-open";
}
