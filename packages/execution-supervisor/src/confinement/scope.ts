import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

/**
 * What one process, and everything it starts, may touch.
 *
 * The host works this out before a command, a terminal or a delegated worker starts and hands it over explicitly. A
 * working directory is where a process begins and says nothing about where it may go; this is the part that does, and
 * the operating system enforces it (`confineLaunch`). Nothing in here is read from a command's text.
 *
 * Every path is a real path: `createExecutionScope` resolves links first, so a link inside a project cannot name a
 * folder outside it as one of the allowed ones.
 */
export interface ExecutionScope {
  /** Folders the process may read and change: the project it was started for. */
  writable: readonly string[];
  /** Folders it may read and not change, beyond the system and toolchain paths every process gets. */
  readable: readonly string[];
  /**
   * Folders that stay out of sight even when they sit inside something allowed: the node's own data, and other
   * projects that happen to live under a system folder.
   */
  hidden: readonly string[];
  /** A private folder on the host that the process sees as its temp directory. */
  tempDir: string;
  /**
   * A folder for the package caches of this process alone. With one, it only reads the machine's. Absent, it shares them,
   * as a person's own command does.
   */
  caches?: string;
  /**
   * What the process may do to the Git data of its checkouts, wherever that is kept. Absent, it reads and writes it, as
   * a person's own command does. `read-only` is for a process that is not doing the person's bidding word by word: Git
   * runs what its hooks and settings name, so whoever can write them has something run later, outside.
   */
  git?: "read-only";
  /** Files and folders directly inside a writable folder that stay as they are: not changed, moved, removed or replaced. */
  fixed?: readonly string[];
}

/** Whether `candidate` is `root` or sits below it. Both are absolute paths already resolved by the caller. */
export function isInside(root: string, candidate: string): boolean {
  if (root === candidate) return true;
  const rel = relative(root, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** The path with every link followed, or nothing when it is not there or may not be read. */
export function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/**
 * The real path of something that may not exist yet, by resolving the deepest part that does.
 *
 * Used for what is hidden: a data folder that is created a moment later must be hidden from the first command too.
 */
export function realPathOfIntended(path: string): string {
  let existing = path;
  const missing: string[] = [];
  for (;;) {
    const real = realPath(existing);
    if (real !== undefined) return join(real, ...missing);
    const parent = dirname(existing);
    if (parent === existing) return path;
    missing.unshift(relative(parent, existing));
    existing = parent;
  }
}

function distinct(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}

/**
 * Build a scope from folders the host decided on.
 *
 * It throws rather than answering a smaller scope, because both cases are a caller's mistake that would otherwise
 * read as a permission: a folder that is not there cannot be authorized, and a scope holding the root of the file
 * system confines nothing.
 */
export function createExecutionScope(input: {
  writable: readonly string[];
  readable?: readonly string[];
  hidden?: readonly string[];
  tempDir: string;
  caches?: string;
  git?: "read-only";
  /** May name something that is not there, which macOS then keeps from being made under that very spelling. */
  fixed?: readonly string[];
}): ExecutionScope {
  const resolved = (path: string): string => {
    const real = isAbsolute(path) ? realPath(path) : undefined;
    if (real === undefined) throw new Error("an execution scope needs folders that exist");
    if (dirname(real) === real) throw new Error("an execution scope cannot hold a whole file system");
    return real;
  };
  const caches = input.caches === undefined ? undefined : resolved(input.caches);
  const writable = distinct([...input.writable.map(resolved), ...(caches === undefined ? [] : [caches])]);
  // The name itself is kept and only its folder resolved: what stays is that name, even when it is a link.
  const fixed = distinct((input.fixed ?? []).map((path) => join(resolved(dirname(path)), basename(path))));
  // Any folder in between could be moved aside with everything in it, and another put in its place.
  if (fixed.some((path) => !writable.includes(dirname(path)))) throw new Error("only something directly inside a writable folder can be kept as it is");
  return {
    writable,
    readable: distinct((input.readable ?? []).map(resolved)),
    hidden: distinct((input.hidden ?? []).filter(isAbsolute).map(realPathOfIntended)),
    tempDir: resolved(input.tempDir),
    ...(caches === undefined ? {} : { caches }),
    ...(input.git === undefined ? {} : { git: input.git }),
    ...(fixed.length === 0 ? {} : { fixed }),
  };
}

/** Everything a scope keeps as it is, the entrance to a read-only checkout's Git data included. */
export function fixedIn(scope: ExecutionScope): string[] {
  const entrances = scope.git === "read-only" ? scope.writable.map((folder) => join(folder, ".git")) : [];
  return distinct([...(scope.fixed ?? []), ...entrances]);
}

/** Whether a real path is inside the folders a scope names, and not inside one it hides. */
export function scopeCovers(scope: ExecutionScope, path: string): boolean {
  const allowed = [...scope.writable, ...scope.readable].filter((root) => isInside(root, path));
  if (allowed.length === 0) return false;
  const deepest = allowed.reduce((left, right) => (right.length > left.length ? right : left));
  return !scope.hidden.some((folder) => isInside(folder, path) && isInside(deepest, folder));
}
