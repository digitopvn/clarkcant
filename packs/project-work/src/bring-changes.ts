import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { projectRelativePathSchema } from "@clarkcant/contracts";

import { managedGitBytes, STAY_OUT_OF_SUBMODULES } from "./managed-git.ts";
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

/**
 * Why a file is `unsupported`. `repository`: it lies in, or is, a Git repository of its own. `link`, `too-large`: it
 * is one. `name`: its name is one this does not write. `in-the-way`: something that is not a file is where it goes.
 */
export type NotWritten = "repository" | "link" | "too-large" | "name" | "in-the-way";

export interface PlannedFile {
  path: string;
  change: "added" | "modified" | "deleted";
  state: BringState;
  why?: NotWritten;
  /** Only a new name: the same bytes were at the other path, which this one replaces. */
  renamedFrom?: string;
  renamedTo?: string;
  brought?: BroughtFile;
  /** What the project holds now, as the plan read it. */
  current?: FileState;
}

const MAX_FILES = 1_000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 48 * 1024 * 1024;

const same = (one: FileState, other: FileState): boolean =>
  one === null || other === null ? one === other : one.executable === other.executable && one.bytes.equals(other.bytes);

/** What macOS leaves out of a name when it compares two. */
const UNSEEN = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/gu;
/** Git's own folder by any name a system opens it by: Windows also as `git~1`, and with dots, spaces or a stream after it. */
const GITS_OWN = /^(?:\.git|git~\d+)(?:[. ]*|:.*)$/iu;

/** A path in the project this may write: inside it, none of Git's own, and spelled in a way every system reads alike. */
function writable(path: string): boolean {
  return projectRelativePathSchema.safeParse(path).success && !path.split("/").some((part) => GITS_OWN.test(part.replace(UNSEEN, "")));
}

/** What is at a path, without following a link or entering another repository on the way. Undefined for anything that is not a file. */
async function stateAt(root: string, path: string): Promise<FileState | undefined> {
  let at = root;
  const parts = path.split("/");
  const look = (file: string) => lstat(file).catch((cause: unknown) => {
    if (cause instanceof Error && "code" in cause && (cause.code === "ENOENT" || cause.code === "ENOTDIR")) return null;
    throw cause;
  });
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const info = await look(at);
    if (info === null) return null;
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.size > MAX_FILE_BYTES) return undefined;
    if (index === parts.length - 1) return { bytes: await readFile(at), executable: process.platform !== "win32" && (info.mode & 0o100) !== 0 };
    if (await look(join(at, ".git")) !== null) return undefined;
  }
  return undefined;
}

/** What kept `stateAt` from reading a path as a file. */
async function whyNotRead(root: string, path: string): Promise<NotWritten> {
  let at = root;
  const parts = path.split("/");
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const info = await lstat(at).catch(() => undefined);
    if (info === undefined) break;
    if (info.isSymbolicLink()) return "link";
    const last = index === parts.length - 1;
    if (info.isDirectory()) {
      if (await lstat(join(at, ".git")).then(() => true, () => false)) return "repository";
    } else if (last && info.isFile() && info.size > MAX_FILE_BYTES) return "too-large";
    else break;
  }
  return "in-the-way";
}

const isText = (state: FileState): state is NonNullable<FileState> => state !== null && !state.bytes.subarray(0, 64 * 1024).includes(0);

/** How every line of a text ends. Undefined for a mixture, for one line without an end and for what is no text. */
function lineEnds(state: FileState): "lf" | "crlf" | undefined {
  if (!isText(state)) return undefined;
  const text = state.bytes.toString("latin1");
  const [all, crlf] = [text.split("\n").length - 1, text.split("\r\n").length - 1];
  return all === 0 ? undefined : crlf === 0 ? "lf" : crlf === all ? "crlf" : undefined;
}

/**
 * The base and the task's version with the line ends the person's file has. Git can keep a text with other ones than it
 * checks out (`core.autocrlf`, which Git for Windows sets, and `eol=crlf`), and the copy is made without the host's own
 * settings. Compared as they are, every line would count as changed by the person.
 */
function endedLike(mine: FileState, base: FileState, theirs: FileState): { base: FileState; theirs: FileState } {
  if (lineEnds(mine) !== "crlf" || lineEnds(base) !== "lf") return { base, theirs };
  const ended = (state: FileState): FileState => state === null || lineEnds(state) !== "lf" ? state
    : { ...state, bytes: Buffer.from(state.bytes.toString("latin1").replaceAll("\n", "\r\n"), "latin1") };
  return { base: ended(base), theirs: ended(theirs) };
}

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
): Promise<{ path: string; base?: FileState; theirs?: FileState; why?: NotWritten }[] | undefined> {
  await checkManagedCheckout(repoPath, copy, signal);
  const raw = (await managedGitBytes(copy, ["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-relative", "--no-ext-diff", STAY_OUT_OF_SUBMODULES, baseSha, "--"], signal)).toString("utf8");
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
    // Git names a repository that lies in the copy untracked as a folder, and one it keeps as a mode of its own.
    if (path.endsWith("/") || mode === "160000") return { path: path.replace(/\/$/u, ""), why: "repository" as const };
    if (mode === "120000") return { path, why: "link" as const };
    if (!writable(path) || (spelled.get(path.toLowerCase()) ?? 0) > 1) return { path, why: "name" as const };
    if (!["000000", "100644", "100755"].includes(mode)) return { path, why: "in-the-way" as const };
    const theirs = await stateAt(copy, path);
    if (theirs === undefined) return { path, why: await whyNotRead(copy, path) };
    if (mode === "000000") return { path, base: null, theirs };
    // One that Git kept and that is too large to read stands in the way of itself alone.
    if (Number((await managedGitBytes(copy, ["cat-file", "-s", sha], signal)).toString("utf8")) > MAX_FILE_BYTES) return { path, why: "too-large" as const };
    const bytes = await managedGitBytes(copy, ["cat-file", "blob", sha], signal);
    return { path, base: { bytes, executable: process.platform !== "win32" && mode === "100755" }, theirs };
  });
}

/** Files that only got a new name: the bytes one path lost are exactly what one other path gained. */
function renamesIn(changes: readonly { path: string; base?: FileState; theirs?: FileState }[]): Map<string, { renamedFrom: string } | { renamedTo: string }> {
  const sides = new Map<string, { gone: string[]; came: string[] }>();
  for (const { path, base, theirs } of changes) {
    const file = base === null ? theirs : theirs === null ? base : undefined;
    // Two empty files are the same bytes without being the same file.
    if (file === undefined || file === null || file.bytes.length === 0) continue;
    const key = createHash("sha256").update(file.bytes).digest("hex");
    const side = sides.get(key) ?? { gone: [], came: [] };
    (theirs === null ? side.gone : side.came).push(path);
    sides.set(key, side);
  }
  const renamed = new Map<string, { renamedFrom: string } | { renamedTo: string }>();
  for (const { gone: [from, ...otherGone], came: [to, ...otherCame] } of sides.values()) {
    if (from === undefined || to === undefined || otherGone.length > 0 || otherCame.length > 0) continue;
    renamed.set(to, { renamedFrom: from });
    renamed.set(from, { renamedTo: to });
  }
  return renamed;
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
  const renamed = renamesIn(changes);
  const plan = await eachOf(changes, async ({ path, why, ...given }): Promise<PlannedFile> => {
    if (given.base === undefined || given.theirs === undefined) return { path, change: "modified", state: "unsupported", why: why ?? "in-the-way" };
    const change = given.base === null ? given.theirs === null ? "modified" : "added" : given.theirs === null ? "deleted" : "modified";
    const current = await stateAt(repoPath, path);
    if (current === undefined) return { path, change, state: "unsupported", why: await whyNotRead(repoPath, path), ...renamed.get(path) };
    const put = earlier.get(path);
    const without = put === undefined ? current : await merge(current, put.after, put.before, signal);
    const gone = !paths.has(path);
    const { base, theirs } = endedLike(without ?? null, given.base, given.theirs);
    const after = without === undefined ? undefined : gone ? without : await merge(without, base, theirs, signal);
    if (without === undefined || after === undefined) return { path, change, state: "conflict", current, ...renamed.get(path) };
    total += (without?.bytes.length ?? 0) + (after?.bytes.length ?? 0);
    const state = same(after, current) ? "same" : gone || same(after, theirs) ? "ready" : "merged";
    return { path, change, state, current, brought: { path, before: without, after, given: gone ? after : theirs }, ...renamed.get(path) };
  });
  return total > MAX_TOTAL_BYTES ? undefined : plan;
}

/**
 * What this put into the project, when it may have been stopped while it replaced `earlier` by `next`: each file is the
 * one the project holds. One that the task has taken back holds nothing of it any more, and is left out.
 */
export async function settleBrought(repoPath: string, next: readonly BroughtFile[], earlier: readonly BroughtFile[]): Promise<BroughtFile[]> {
  const were = new Map(earlier.map((file) => [file.path, file]));
  const settled = await eachOf(next, async (file) => {
    const was = were.get(file.path);
    const current = was === undefined || !writable(file.path) ? undefined : await stateAt(repoPath, file.path);
    return was !== undefined && current !== undefined && same(current, was.after) ? was : file;
  });
  return settled.filter(({ before, after }) => !same(before, after));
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
