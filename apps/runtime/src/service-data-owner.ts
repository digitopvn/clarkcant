import { constants, type Stats } from "node:fs";
import { lchown, lstat, open, readdir, realpath, stat, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, relative } from "node:path";

/**
 * Giving a service what it is run with: the private folder it writes, and the package it reads.
 *
 * A node run as root hands its services another user (`serviceUser`). The folder the node creates for one, and whatever a
 * restore puts back in it, belong to root, so the service could not write its own data. The node's own copy of a package
 * comes back from a restore closed to everybody else, so the service could not read its own code.
 *
 * Only root changes anything here, and only what root owns: what another account owns is left alone, so a folder a person
 * linked to their own files, or a data folder another account's node wrote, is not taken from them.
 *
 * A service wrote what is in its folder, so nothing in it is trusted. Each folder is held open and its entries are reached
 * through that handle (`/proc/self/fd`), and no link is followed: a link, also one swapped in while this runs, is changed
 * itself or left, never what it points to. That holds for the service's folder itself and its package's folder too: a
 * restored copy of a node's data could put a link there to anywhere on the machine.
 */

/** Far deeper than a service's data or a package goes; each level holds one handle open while what is below it is read. */
const DEPTH_LIMIT = 128;

const isGone = (cause: unknown): boolean => (cause as NodeJS.ErrnoException).code === "ENOENT";

/** Whether this node has to hand things over: only as root on Linux, to a service that does not run as root. */
const handsOver = (user: { uid: number }): boolean => process.platform === "linux" && process.getuid?.() === 0 && user.uid !== 0;

/** The first thing that went wrong, kept while the rest is still done: none of it must stop a service from starting. */
function problems(): { note: (cause: unknown) => void; say: (words: string) => void; first: () => string | undefined } {
  let first: string | undefined;
  return {
    note: (cause) => {
      if (!isGone(cause)) first ??= cause instanceof Error ? cause.message : String(cause);
    },
    say: (words) => {
      first ??= words;
    },
    first: () => first,
  };
}

interface Visit {
  /** A folder, held open. `false` leaves it and what is in it. */
  folder: (held: FileHandle, stats: Stats, depth: number) => Promise<boolean>;
  /** Anything that is not a folder, by a path that reaches it without a link on the way. */
  entry: (path: string) => Promise<void>;
}

const isLink = async (path: string): Promise<boolean> => (await lstat(path)).isSymbolicLink();

/** Visit a folder and everything below it, reaching each entry through the folder that holds it. */
async function visitBelow(folder: string, visit: Visit, found: ReturnType<typeof problems>): Promise<void> {
  async function walk(path: string, flags: number, depth: number): Promise<void> {
    const held = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | flags);
    try {
      if (!(await visit.folder(held, await held.stat(), depth))) return;
      const inside = `/proc/self/fd/${String(held.fd)}`;
      for (const entry of await readdir(inside, { withFileTypes: true })) {
        const child = `${inside}/${entry.name}`;
        try {
          if (!entry.isDirectory()) await visit.entry(child);
          else if (depth < DEPTH_LIMIT) await walk(child, constants.O_NOFOLLOW, depth + 1);
          else found.say(`${folder} holds folders more than ${String(DEPTH_LIMIT)} deep, which were left as they are`);
        } catch (cause) {
          found.note(cause);
        }
      }
    } finally {
      await held.close();
    }
  }

  await walk(folder, constants.O_NOFOLLOW, 0).catch(found.note);
}

/**
 * Hand what root owns in `folder`, the folder itself included, to the service's user. Only the owner changes: no mode or
 * group is touched, and what has a second name is left as it is. Does nothing unless this node runs as root on Linux and the service does not: anywhere else the
 * service already runs as the account that owns the folder. `earlier` is the user the service was on this machine before
 * Docker remapped it, whose files are the service's too.
 *
 * Returns why the service may be unable to write there, or undefined. It never throws: a disk that keeps no owners, say,
 * must not stop a service whose folder it lets write anyway.
 */
export async function giveServiceDataDir(folder: string, user: { uid: number }, earlier?: number): Promise<string | undefined> {
  if (!handsOver(user)) return undefined;
  const found = problems();
  try {
    // A service's folder is `<package>/<facet>`; a person may keep either on another disk, and gives it over themselves.
    if ((await isLink(folder)) || (await isLink(dirname(folder)))) {
      if ((await stat(folder)).uid === user.uid) return undefined;
      return `${folder} is behind a link, and a node run as root does not hand over what a link leads to: give it to user ${String(user.uid)} yourself`;
    }
  } catch (cause) {
    found.note(cause);
    return found.first();
  }
  const toHandOver = (uid: number): boolean => uid === 0 || uid === earlier;
  await visitBelow(folder, {
    folder: async (held, { uid }, depth) => {
      if (depth === 0 && uid !== user.uid && !toHandOver(uid)) {
        found.say(`${folder} belongs to user ${String(uid)}, and a node run as root hands over only what root owns`);
        return false;
      }
      if (toHandOver(uid)) await held.chown(user.uid, -1).catch(found.note);
      return true;
    },
    entry: async (path) => {
      const listed = await lstat(path);
      if (!toHandOver(listed.uid)) return;
      // A second name may be anywhere on the disk, and what is given away here would be given away there too.
      if (listed.nlink > 1) found.say(`a file in ${folder} has more than one name, so it was not handed over`);
      else await lchown(path, user.uid, -1);
    },
  }, found);
  return found.first();
}

/** Whether a user of this group alone may read a file, or go into a folder, and run what its owner may run. */
function mayUse(stats: Stats, user: { uid: number; gid: number }): boolean {
  const wanted = stats.isDirectory() || (stats.mode & 0o100) !== 0 ? 0o5 : 0o4;
  const shift = stats.uid === user.uid ? 6 : stats.gid === user.gid ? 3 : 0;
  return ((stats.mode >> shift) & wanted) === wanted;
}

/** Open one file or folder to the service's group, to read it and never to write it. */
async function openToGroup(held: FileHandle, stats: Stats, user: { gid: number }): Promise<void> {
  const added = stats.isDirectory() || (stats.mode & 0o100) !== 0 ? 0o050 : 0o040;
  await held.chown(-1, user.gid);
  // What the group it was in could write, the service's group must not.
  await held.chmod((stats.mode & 0o7777 & ~0o020) | added);
}

/**
 * Let a service read the package it runs, when that is the node's own copy under `cacheRoot` and root's files in it are
 * closed to the service's user: a restore brings them back that way, and so does installing under a strict umask. Its
 * group is given read access to those alone. A package run from a person's own folder is left as they made it.
 *
 * Returns why the service may be unable to read its package, or undefined. It never throws.
 */
export async function letServiceReadPackage(
  packageRoot: string,
  cacheRoot: string,
  user: { uid: number; gid: number },
): Promise<string | undefined> {
  if (!handsOver(user)) return undefined;
  const found = problems();
  try {
    const root = await realpath(packageRoot);
    const below = relative(await realpath(cacheRoot), root);
    if (below === "" || below.startsWith("..") || isAbsolute(below)) return undefined;
    await visitBelow(root, {
      folder: async (held, stats) => {
        if (stats.uid === 0 && !mayUse(stats, user)) await openToGroup(held, stats, user).catch(found.note);
        return true;
      },
      entry: async (path) => {
        const listed = await lstat(path);
        if (!listed.isFile() || listed.uid !== 0 || mayUse(listed, user)) return;
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stats = await file.stat();
          // A second name may be anywhere on the disk, and what is opened here would be opened there too.
          if (stats.nlink > 1) found.say(`a file in ${root} has a second name elsewhere, so it was left closed`);
          else if (stats.isFile() && stats.uid === 0) await openToGroup(file, stats, user);
        } finally {
          await file.close();
        }
      },
    }, found);
  } catch (cause) {
    found.note(cause);
  }
  return found.first();
}
