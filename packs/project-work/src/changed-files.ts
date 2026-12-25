import { isUtf8 } from "node:buffer";
import { lstat, open } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";

import { managedGitBytes, STAY_OUT_OF_SUBMODULES } from "./managed-git.ts";
import { checkManagedCheckout } from "./managed-worktree.ts";

/**
 * Which files a task's own copy holds otherwise than the commit it was made from, with their line counts.
 *
 * A look for a person following the work, so it reads while the work goes on: it takes no lock, stages nothing, and runs
 * no hook, filter or external diff of the repository. It is not evidence of the run; the diff that is, is captured when
 * the run ends.
 */

export interface ChangedFile {
  path: string;
  change: "added" | "modified" | "deleted";
  /** Lines added and removed. Absent for a file that is not text, or that is too large to count. */
  added?: number;
  removed?: number;
  binary?: true;
}

export interface ChangedFiles {
  files: ChangedFile[];
  /** How many files changed in all, listed or not. */
  fileCount: number;
  /** Summed over every file that has counts, listed or not. */
  added: number;
  removed: number;
}

/** A new file larger than this is listed without a line count. */
const MAX_COUNTED_BYTES = 1024 * 1024;
/** New files read for their line counts in one look. The rest are listed without one. */
const MAX_COUNTED_FILES = 200;

const DIFF = ["--no-renames", "--no-relative", "--no-ext-diff", "--no-textconv", "--no-color", STAY_OUT_OF_SUBMODULES];

const records = (bytes: Buffer): string[] => bytes.toString("utf8").split("\0").filter((part) => part !== "");

/** The lines of a new file, as Git would count them; `binary` when it holds a zero byte. Never follows a link. */
async function newFile(root: string, path: string): Promise<Pick<ChangedFile, "added" | "removed" | "binary">> {
  let at = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const info = await lstat(at);
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.size > MAX_COUNTED_BYTES) return {};
  }
  const handle = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_COUNTED_BYTES) return {};
    const bytes = await handle.readFile();
    if (bytes.subarray(0, 8_000).includes(0) || !isUtf8(bytes)) return { binary: true };
    let lines = 0;
    for (let from = bytes.indexOf(10); from >= 0; from = bytes.indexOf(10, from + 1)) lines += 1;
    if (bytes.length > 0 && bytes[bytes.length - 1] !== 10) lines += 1;
    return { added: lines, removed: 0 };
  } finally {
    await handle.close();
  }
}

/**
 * The changes in `path`, a checkout of `repoPath` made for one task, against `baseSha`; committed or not, and new files
 * that Git does not ignore. Undefined when the copy cannot be vouched for, or changed under the look.
 */
export async function readChangedFiles(
  input: { repoPath: string; path: string; baseSha: string; limit: number; exclude?: (path: string) => boolean; signal?: AbortSignal },
): Promise<ChangedFiles | undefined> {
  const { repoPath, path, baseSha, limit, signal = AbortSignal.timeout(15_000) } = input;
  try {
    await checkManagedCheckout(repoPath, path, signal);
    const git = (...args: string[]) => managedGitBytes(path, args, signal);
    const [status, numbers, untracked] = [
      records(await git("diff", ...DIFF, "--name-status", "-z", baseSha, "--")),
      records(await git("diff", ...DIFF, "--numstat", "-z", baseSha, "--")),
      records(await git("ls-files", "--others", "--exclude-standard", "-z")),
    ];
    const found = new Map<string, ChangedFile>();
    for (let at = 0; at + 1 < status.length; at += 2) {
      const code = status[at]?.charAt(0);
      const name = status[at + 1] ?? "";
      found.set(name, { path: name, change: code === "A" ? "added" : code === "D" ? "deleted" : "modified" });
    }
    for (const line of numbers) {
      const [added, removed, ...rest] = line.split("\t");
      const file = found.get(rest.join("\t"));
      if (file === undefined) continue;
      if (added === "-") file.binary = true;
      else Object.assign(file, { added: Number(added), removed: Number(removed) });
    }
    let counted = 0;
    for (const name of untracked) {
      // A folder is named as one only when it is a repository of its own. What that holds is not looked into.
      if (name.endsWith("/")) continue;
      const tracked = found.get(name);
      // Taken out of the index and still there: a change to a file of the project, whose counts Git no longer gives.
      if (tracked !== undefined) {
        found.set(name, { path: name, change: "modified" });
        continue;
      }
      if (input.exclude?.(name) === true) continue;
      const measured = counted < MAX_COUNTED_FILES ? await newFile(path, name).catch(() => ({})) : {};
      counted += 1;
      found.set(name, { path: name, change: "added", ...measured });
    }
    const files = [...found.values()].filter(({ path: name }) => input.exclude?.(name) !== true)
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return {
      files: files.slice(0, limit), fileCount: files.length,
      added: files.reduce((sum, file) => sum + (file.added ?? 0), 0), removed: files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
    };
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}
