import { lstatSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

import { gitDirectories } from "./managed-git.ts";

/** A project that belongs to another user of the machine: which one, by number, and the one this node runs as. */
export interface ForeignOwner {
  path: string;
  owner: number;
  user: number;
}

/**
 * Git opens a project only for the user who owns it, since a folder's own Git settings can run programs. A folder mounted
 * into a container usually belongs to someone else there, and every Git command in it then fails as if it were broken.
 *
 * Asked after Git failed, to say why. It compares what Git compares: the folder, its Git entry and where that leads.
 * Nothing is made an exception of here: whether Git should open the project is for the person who owns the machine.
 * Windows has no such numbers.
 */
export function foreignOwner(project: string, user = process.geteuid?.()): ForeignOwner | undefined {
  if (user === undefined || process.platform === "win32") return undefined;
  const foreign = (path: string, uid: () => number): ForeignOwner | undefined => {
    try {
      const owner = uid();
      return owner === user ? undefined : { path, owner, user };
    } catch {
      return undefined; // Not there, or not to be read: something else is wrong with it.
    }
  };
  const root = resolved(project);
  const own = foreign(root, () => statSync(root).uid) ?? foreign(root, () => lstatSync(join(root, ".git")).uid);
  if (own !== undefined) return own;
  const git = directoriesOf(root);
  // For a working copy that is its entry in the project it belongs to, and that project's Git folder is what to hand over.
  return git === undefined ? undefined : foreign(git.commonDir, () => statSync(git.gitDir).uid);
}

function resolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function directoriesOf(root: string): ReturnType<typeof gitDirectories> | undefined {
  try {
    return gitDirectories(root);
  } catch {
    return undefined;
  }
}
