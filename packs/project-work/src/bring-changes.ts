import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { projectRelativePathSchema } from "@clarkcant/contracts";

import { managedGitBytes } from "./managed-git.ts";
import { checkManagedCheckout } from "./managed-worktree.ts";

/**
 * Putting what a task changed in its own copy into the project folder the person works in, and taking it out again.
 *
 * Only files in the working folder are written: nothing is staged, committed or pushed, and no hook or filter of the
 * repository runs. What the person did to a file meanwhile is kept: where both changed one, the two are merged, and
 * where that is not possible the file is named and left as it is. Taking changes out removes what was put in, and keeps
 * what the person has added since in the same way.
 */

/** One file, as bytes and whether it can be run. Null is a file that is not there. */
export type FileState = { bytes: Buffer; executable: boolean } | null;

/** What was put into the project, kept so that exactly that can be taken out. */
export interface BroughtFile {
  path: string;
  /** In the project before, and right after. */
  before: FileState;
  after: FileState;
  /** In the task's copy at that moment, which is what a later version of the same work builds on. */
  given: FileState;
}

export type BringState =
  /** It goes in as the task left it. */
  | "ready"
  /** The person changed it too, and both changes fit. */
  | "merged"
  /** The project has it already. */
  | "same"
  /** Both changed the same place, or it cannot be merged as text. */
  | "conflict"
  /** A link, a repository of its own, a file that is too large, or one somewhere this must not write. */
  | "unsupported";

export interface PlannedFile {
  path: string;
  change: "added" | "modified" | "deleted";
  state: BringState;
  brought?: BroughtFile;
  /** What the project holds now, as the plan read it. */
  current?: FileState;
}

const MAX_FILES = 1_000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 48 * 1024 * 1024;

const same = (one: FileState, other: FileState): boolean =>
  one === null || other === null ? one === other : one.executable === other.executable && one.bytes.equals(other.bytes);

/** A path in the project this may write: inside it, none of Git's own, and spelled in a way every system reads alike. */
function writable(path: string): boolean {
  return projectRelativePathSchema.safeParse(path).success && !path.split("/").some((part) => /^\.git[. ]*$/iu.test(part));
}

/** What is at a path, without following a link anywhere on the way. Undefined for anything that is not a file. */
async function stateAt(root: string, path: string): Promise<FileState | undefined> {
  let at = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const info = await lstat(at).catch((cause: unknown) => {
      if (cause instanceof Error && "code" in cause && (cause.code === "ENOENT" || cause.code === "ENOTDIR")) return null;
      throw cause;
    });
    if (info === null) return null;
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.size > MAX_FILE_BYTES) return undefined;
    if (index === parts.length - 1) return { bytes: await readFile(at), executable: process.platform !== "win32" && (info.mode & 0o100) !== 0 };
  }
  return undefined;
}

const isText = (state: FileState): boolean => state !== null && !state.bytes.subarray(0, 64 * 1024).includes(0);

/** `mine` with the change from `base` to `theirs` made to it, or undefined when that cannot be done without choosing. */
async function merge(mine: FileState, base: FileState, theirs: FileState, signal: AbortSignal): Promise<FileState | undefined> {
  if (same(mine, base)) return theirs;
  if (same(base, theirs) || same(mine, theirs)) return mine;
  if (mine === null || base === null || theirs === null || !isText(mine) || !isText(base) || !isText(theirs)) return undefined;
  const executable = mine.executable === base.executable ? theirs.executable : mine.executable;
  const folder = await mkdtemp(join(tmpdir(), "clark-merge-"));
  try {
    const files = await Promise.all([mine, base, theirs].map(async ({ bytes }, index) => {
      const file = join(folder, String(index));
      await writeFile(file, bytes, { mode: 0o600 });
      return file;
    }));
    // It ends with an error when anything is left to choose.
    return { bytes: await managedGitBytes(folder, ["merge-file", "-p", ...files], signal), executable };
  } catch {
    signal.throwIfAborted();
    return undefined;
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function eachOf<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  for (let at = 0; at < items.length; at += 8) done.push(...await Promise.all(items.slice(at, at + 8).map(work)));
  return done;
}

/** Every file the copy holds otherwise than its base, with both versions. Undefined content is one that cannot be moved. */
async function changedInCopy(
  repoPath: string, copy: string, baseSha: string, signal: AbortSignal,
): Promise<{ path: string; base?: FileState; theirs?: FileState }[] | undefined> {
  await checkManagedCheckout(repoPath, copy, signal);
  const raw = (await managedGitBytes(copy, ["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-relative", "--no-ext-diff", baseSha, "--"], signal)).toString("utf8");
  const untracked = (await managedGitBytes(copy, ["ls-files", "--others", "--exclude-standard", "-z"], signal)).toString("utf8").split("\0").filter(Boolean);
  const found = new Map<string, { mode: string; sha: string }>();
  const fields = raw.split("\0");
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [, mode, sha] = /^:(\d{6}) \d{6} ([0-9a-f]+) [0-9a-f]+ [A-Z]$/u.exec(fields[at] ?? "") ?? [];
    const path = fields[at + 1];
    if (mode === undefined || sha === undefined || path === undefined) return undefined;
    found.set(path, { mode, sha });
  }
  for (const path of untracked) if (!found.has(path)) found.set(path, { mode: "000000", sha: "" });
  if (found.size > MAX_FILES) return undefined;
  // Two names that some systems keep as one file cannot both be put somewhere.
  const spelled = new Map<string, number>();
  for (const path of found.keys()) spelled.set(path.toLowerCase(), (spelled.get(path.toLowerCase()) ?? 0) + 1);
  return eachOf([...found].sort(([a], [b]) => (a < b ? -1 : 1)), async ([path, { mode, sha }]) => {
    if (!writable(path) || (spelled.get(path.toLowerCase()) ?? 0) > 1 || !["000000", "100644", "100755"].includes(mode)) return { path };
    const theirs = await stateAt(copy, path);
    if (theirs === undefined) return { path };
    const base = mode === "000000" ? null
      : { bytes: await managedGitBytes(copy, ["cat-file", "blob", sha], signal), executable: process.platform !== "win32" && mode === "100755" };
    return { path, base, theirs };
  });
}

/**
 * What putting a copy's changes into the project comes to, file by file. Writes nothing. `earlier` is what was put in
 * before from the same copy: a later version replaces it, as if that had been taken out first.
 */
export async function planBringing(input: {
  repoPath: string; copy: string; baseSha: string; earlier: readonly BroughtFile[]; signal: AbortSignal;
}): Promise<PlannedFile[] | undefined> {
  const { repoPath, copy, baseSha, signal } = input;
  const changes = await changedInCopy(repoPath, copy, baseSha, signal);
  if (changes === undefined) return undefined;
  const earlier = new Map(input.earlier.map((file) => [file.path, file]));
  const paths = new Set(changes.map(({ path }) => path));
  // Put in before and no longer changed in the copy: the task took it back, so the project gets rid of it as well.
  for (const file of input.earlier) if (!paths.has(file.path)) changes.push({ path: file.path, base: null, theirs: null });
  let total = 0;
  const plan = await eachOf(changes, async ({ path, base, theirs }): Promise<PlannedFile> => {
    if (base === undefined || theirs === undefined) return { path, change: "modified", state: "unsupported" };
    const change = base === null ? theirs === null ? "modified" : "added" : theirs === null ? "deleted" : "modified";
    const current = await stateAt(repoPath, path);
    if (current === undefined) return { path, change, state: "unsupported" };
    const put = earlier.get(path);
    const without = put === undefined ? current : await merge(current, put.after, put.before, signal);
    const gone = !paths.has(path);
    const after = without === undefined ? undefined : gone ? without : await merge(without, base, theirs, signal);
    if (without === undefined || after === undefined) return { path, change, state: "conflict", current };
    total += (without?.bytes.length ?? 0) + (after?.bytes.length ?? 0);
    const state = same(after, current) ? "same" : gone || same(after, theirs) ? "ready" : "merged";
    return { path, change, state, current, brought: { path, before: without, after, given: gone ? after : theirs } };
  });
  return total > MAX_TOTAL_BYTES ? undefined : plan;
}

/** What taking out what was put in comes to. A file the person changed so that it no longer fits is a conflict. */
export async function planTakingOut(repoPath: string, brought: readonly BroughtFile[], signal: AbortSignal): Promise<PlannedFile[]> {
  return eachOf(brought, async ({ path, before, after }): Promise<PlannedFile> => {
    const change = before === null ? "deleted" : after === null ? "added" : "modified";
    const current = writable(path) ? await stateAt(repoPath, path) : undefined;
    if (current === undefined) return { path, change, state: "unsupported" };
    const next = same(current, before) ? before : await merge(current, after, before, signal);
    if (next === undefined) return { path, change, state: "conflict", current };
    const state = same(next, current) ? "same" : same(next, before) ? "ready" : "merged";
    return { path, change, state, current, brought: { path, before: current, after: next, given: next } };
  });
}

/**
 * Write what a plan came to. Every file is looked at again right before, and one that is no longer what the plan read
 * stops it; whatever had been written by then is put back. Each file is replaced whole, never written in place.
 */
export async function writeBrought(repoPath: string, files: readonly PlannedFile[]): Promise<"written" | "changed" | "failed"> {
  const root = await realpath(repoPath);
  const wanted = files.flatMap(({ path, current, brought }) =>
    brought === undefined || current === undefined || same(brought.after, current) ? [] : [{ path, current, after: brought.after }]);
  for (const { path, current } of wanted) {
    const now = await stateAt(root, path);
    if (now === undefined || !same(now, current)) return "changed";
  }
  const done: { path: string; current: FileState; after: FileState }[] = [];
  let stopped: "changed" | "failed" | undefined;
  for (const file of wanted) {
    try {
      const now = await stateAt(root, file.path);
      if (now === undefined || !same(now, file.current)) stopped = "changed";
      else {
        await put(root, file.path, file.after);
        done.push(file);
      }
    } catch {
      stopped = "failed";
    }
    if (stopped !== undefined) break;
  }
  if (stopped === undefined) return "written";
  for (const { path, current, after } of done.reverse()) {
    // Only what this wrote. Somebody who changed it in between keeps their version.
    if (same(await stateAt(root, path).catch(() => undefined) ?? null, after)) await put(root, path, current).catch(() => undefined);
  }
  return stopped;
}

async function put(root: string, path: string, state: FileState): Promise<void> {
  const file = join(root, path);
  if (state === null) {
    await rm(file);
    // Folders that held nothing else go as well, as Git leaves none that is empty.
    for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) {
      if (!await rmdir(join(root, folder)).then(() => true, () => false)) break;
    }
    return;
  }
  await mkdir(dirname(file), { recursive: true });
  const earlier = await lstat(file).catch(() => undefined);
  const mode = ((earlier?.mode ?? 0o644) & 0o666) | (state.executable ? 0o111 : 0);
  const draft = join(dirname(file), `.clark-${randomUUID()}.tmp`);
  try {
    await writeFile(draft, state.bytes, { flag: "wx", mode: 0o600 });
    await chmod(draft, mode);
    await rename(draft, file);
  } catch (cause) {
    await rm(draft, { force: true });
    throw cause;
  }
}
