import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { isInside, realPath } from "./scope.ts";

/**
 * The Git data a checkout needs that is kept outside it.
 *
 * A linked worktree holds a one-line `.git` file; its index, its branch and every object live in the main repository's
 * `.git` folder, somewhere else on the disk. Without that folder `git status` fails, and with the whole main
 * repository the process could read another checkout. So exactly the Git folder is allowed — not the main
 * repository's files, and not what the other worktrees of the same repository are called.
 *
 * The pointer is written inside the checkout, where a command can rewrite it, so it is never believed on its own. The
 * folder it names has to name this checkout back, from outside the checkout: something a command confined to the
 * checkout cannot arrange, and what stops one command from widening the scope of the next.
 */
export interface GitMetadata {
  /** Folders Git reads and writes: the shared Git folder, and this worktree's own administrative folder in it. */
  writable: string[];
  /** Folders inside those that would name the repository's other worktrees. */
  hidden: string[];
  /** What Git only reads: pointer files of worktrees kept elsewhere, so a repository can see they still exist. */
  pointers: string[];
}

const NONE: GitMetadata = { writable: [], hidden: [], pointers: [] };
/** Every file read here holds one path, or a short config. A larger one is not what it claims to be. */
const MAX_METADATA_BYTES = 64 * 1024;
/** Worktrees looked at in one repository. Beyond this Git keeps its records anyway, because pruning is switched off. */
const MAX_WORKTREES = 200;

/** A small regular file's text. A link, a device or a pipe answers nothing. */
function readSmall(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_METADATA_BYTES) return undefined;
    const bytes = Buffer.alloc(info.size);
    return bytes.toString("utf8", 0, readSync(fd, bytes, 0, info.size, 0));
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function pointerIn(dotGit: string): string | undefined {
  const target = /^gitdir: (.+)$/u.exec(readSmall(dotGit)?.trim() ?? "")?.[1];
  return target === undefined ? undefined : realPath(resolve(dirname(dotGit), target));
}

/** A path stored in a file of `folder`, resolved the way Git resolves it. */
function pathStoredIn(folder: string, name: string): string | undefined {
  const stored = readSmall(join(folder, name))?.trim();
  return stored === undefined || stored === "" ? undefined : realPath(resolve(folder, stored));
}

/** The worktree's shared Git folder, once both sides name each other. */
function linkedWorktree(dotGit: string, gitDir: string): GitMetadata | undefined {
  if (basename(dirname(gitDir)) !== "worktrees") return undefined;
  const common = dirname(dirname(gitDir));
  if (pathStoredIn(gitDir, "gitdir") !== dotGit || pathStoredIn(gitDir, "commondir") !== common) return undefined;
  return { writable: [common, gitDir], hidden: [join(common, "worktrees")], pointers: [] };
}

/** A submodule's Git folder, kept in the repository that contains it, once it names this checkout as its worktree. */
function submodule(checkout: string, gitDir: string): GitMetadata | undefined {
  if (!gitDir.split(/[\\/]/u).includes("modules")) return undefined;
  const worktree = /^\s*worktree\s*=\s*(.+?)\s*$/mu.exec(readSmall(join(gitDir, "config")) ?? "")?.[1];
  if (worktree === undefined || realPath(resolve(gitDir, worktree)) !== checkout) return undefined;
  return { writable: [gitDir], hidden: [], pointers: [] };
}

/**
 * The `.git` files of this repository's worktrees that live outside it.
 *
 * Git forgets a worktree whose pointer it cannot see, and an ordinary command can trigger that. Only the pointer file is
 * shown, only when it already points back here, and nothing of the worktree it belongs to.
 */
function outsidePointers(checkout: string, dotGit: string): string[] {
  let names: string[];
  try {
    names = readdirSync(join(dotGit, "worktrees")).slice(0, MAX_WORKTREES);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const admin = join(dotGit, "worktrees", name);
    const pointer = pathStoredIn(admin, "gitdir");
    if (pointer === undefined || basename(pointer) !== ".git" || isInside(checkout, pointer)) return [];
    return pointerIn(pointer) === admin ? [pointer] : [];
  });
}

/** What a checkout needs of Git outside itself. Anything that does not check out answers nothing. */
export function gitMetadataFor(checkout: string): GitMetadata {
  const dotGit = join(checkout, ".git");
  let isFile: boolean;
  try {
    const info = lstatSync(dotGit);
    if (!info.isFile() && !info.isDirectory()) return NONE;
    isFile = info.isFile();
  } catch {
    return NONE;
  }
  if (!isFile) return { ...NONE, pointers: outsidePointers(checkout, dotGit) };
  const gitDir = pointerIn(dotGit);
  // A Git folder inside the checkout is already allowed, and a command could have written it.
  if (gitDir === undefined || isInside(checkout, gitDir)) return NONE;
  return linkedWorktree(dotGit, gitDir) ?? submodule(checkout, gitDir) ?? NONE;
}

/** The same Git data, to be read and not written. */
export function readOnly(git: GitMetadata): GitMetadata {
  return { writable: [], hidden: git.hidden, pointers: [...git.pointers, ...git.writable] };
}

/**
 * Settings that keep a confined Git from tidying up what it cannot see.
 *
 * Git deletes objects and worktree records it finds no use for. A confined process sees one worktree of the repository,
 * so the others' unfinished work would look unused.
 */
export const GIT_KEEP_UNSEEN_WORK: readonly (readonly [string, string])[] = [
  ["gc.auto", "0"],
  ["maintenance.auto", "false"],
  ["gc.pruneExpire", "never"],
  ["gc.worktreePruneExpire", "never"],
];
