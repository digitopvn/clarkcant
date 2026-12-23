import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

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
function realPathOfIntended(path: string): string {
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
}): ExecutionScope {
  const resolved = (path: string): string => {
    const real = isAbsolute(path) ? realPath(path) : undefined;
    if (real === undefined) throw new Error("an execution scope needs folders that exist");
    if (dirname(real) === real) throw new Error("an execution scope cannot hold a whole file system");
    return real;
  };
  return {
    writable: distinct(input.writable.map(resolved)),
    readable: distinct((input.readable ?? []).map(resolved)),
    hidden: distinct((input.hidden ?? []).filter(isAbsolute).map(realPathOfIntended)),
    tempDir: resolved(input.tempDir),
  };
}

/** Whether a real path is inside the folders a scope names, and not inside one it hides. */
export function scopeCovers(scope: ExecutionScope, path: string): boolean {
  const allowed = [...scope.writable, ...scope.readable].filter((root) => isInside(root, path));
  if (allowed.length === 0) return false;
  const deepest = allowed.reduce((left, right) => (right.length > left.length ? right : left));
  return !scope.hidden.some((folder) => isInside(folder, path) && isInside(deepest, folder));
}
