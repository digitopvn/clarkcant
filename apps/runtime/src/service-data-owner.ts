import { constants } from "node:fs";
import { lchown, lstat, open, readdir } from "node:fs/promises";

/**
 * Giving a service the private folder it writes.
 *
 * A node run as root hands its services another user (`serviceUser`), while the folder the node creates for one, and
 * whatever a restore puts back in it, belong to root: the service could not write its own data. Only the owner changes,
 * and only from root: no mode or group is touched, and what another account owns is left alone, so a folder a person
 * linked to their own files, or a data folder another account's node wrote, is not taken from them.
 *
 * The service wrote what is in here, so nothing in it is trusted. Each folder is held open and its entries are reached
 * through that handle (`/proc/self/fd`), and no link inside is followed: a link, also one swapped in while this runs,
 * changes owner itself and never what it points to.
 */

/** Far deeper than a service's data goes; each level holds one handle open while what is below it is read. */
const DEPTH_LIMIT = 128;

const isGone = (cause: unknown): boolean => (cause as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Hand what root owns in `folder`, the folder itself included, to the service's user. Does nothing unless this node runs
 * as root on Linux and the service does not: anywhere else the service already runs as the account that owns the folder.
 *
 * Returns why the service may be unable to write there, or undefined. It never throws: a disk that keeps no owners, say,
 * must not stop a service whose folder it lets write anyway.
 */
export async function giveServiceDataDir(folder: string, user: { uid: number }): Promise<string | undefined> {
  if (process.platform !== "linux" || process.getuid?.() !== 0 || user.uid === 0) return undefined;
  let problem: string | undefined;
  const note = (cause: unknown): void => {
    if (!isGone(cause)) problem ??= cause instanceof Error ? cause.message : String(cause);
  };

  async function walk(path: string, flags: number, depth: number): Promise<void> {
    const held = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | flags);
    try {
      const { uid } = await held.stat();
      if (depth === 0 && uid !== 0 && uid !== user.uid) {
        problem = `${folder} belongs to user ${String(uid)}, and a node run as root hands over only what root owns`;
        return;
      }
      if (uid === 0) await held.chown(user.uid, -1).catch(note);
      const inside = `/proc/self/fd/${String(held.fd)}`;
      for (const entry of await readdir(inside, { withFileTypes: true })) {
        const child = `${inside}/${entry.name}`;
        try {
          if (!entry.isDirectory()) {
            if ((await lstat(child)).uid === 0) await lchown(child, user.uid, -1);
          } else if (depth < DEPTH_LIMIT) {
            await walk(child, constants.O_NOFOLLOW, depth + 1);
          } else {
            problem ??= `${folder} holds folders more than ${String(DEPTH_LIMIT)} deep, which were left as they are`;
          }
        } catch (cause) {
          note(cause);
        }
      }
    } finally {
      await held.close();
    }
  }

  // The folder itself may be a link: a person may keep a service's data on another disk, and only the node can make one.
  await walk(folder, 0, 0).catch(note);
  return problem;
}
