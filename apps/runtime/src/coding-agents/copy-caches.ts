import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { removeOwnCaches } from "@clarkcant/execution-supervisor";

/**
 * The package caches of each copy an agent works in.
 *
 * They are beside the copies and not in them: a folder inside the copy would be in its changes, and the agent could put a
 * link in its place that this node then follows. They last as long as the copy, so a second run in it installs from them.
 */
const folderOf = (worktreesDir: string): string => join(dirname(resolve(worktreesDir)), "agent-caches");

export const cachesOfCopy = (worktreesDir: string, copyId: string): string => join(folderOf(worktreesDir), copyId);

/** Take away the caches of a copy that has gone. A failure leaves them for the next start of this node. */
export function removeCachesOfCopy(worktreesDir: string, copyId: string): void {
  if (existsSync(join(resolve(worktreesDir), copyId))) return;
  try {
    removeOwnCaches(cachesOfCopy(worktreesDir, copyId));
  } catch (cause) {
    process.stderr.write(`agent caches: could not remove those of ${copyId} (${cause instanceof Error ? cause.message : String(cause)})\n`);
  }
}

/** Caches whose copy went some other way: by hand, or with a node that stopped in between. */
export async function sweepCopyCaches(worktreesDir: string): Promise<void> {
  for (const copyId of await readdir(folderOf(worktreesDir)).catch((): string[] => [])) removeCachesOfCopy(worktreesDir, copyId);
}
