/**
 * A task's own worktree, kept by the node.
 *
 * A task that changes a repository never works in the tree a person is editing. The node makes a worktree of the
 * repository's current commit under its own data directory, on a branch named for the task, and the worker is given
 * that and nothing else. What the person has uncommitted stays exactly where it is, because nothing here reads or
 * writes their tree beyond asking git what it is.
 *
 * `suggestedWorktreePath` in `worktree.ts` places a worktree beside the repository, inside the person's folder; that is
 * the reason this module exists rather than a caller of that function.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

import { draftLinks } from "./draft-links.ts";
import { readRepoIdentity, type RepoIdentity, type RepoSafetyOptions } from "./worktree.ts";

const run = promisify(execFile);

/** Authorized creation uses normal Git checkout settings, including the user's smudge filters. */
async function admissionGit(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await run("git", [...args], { cwd, encoding: "utf8", windowsHide: true });
  return stdout.trim();
}

const isolatedOptions = [
  "--no-optional-locks", "--no-replace-objects", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
  ...(process.platform === "win32" ? ["-c", "core.longpaths=true"] : []),
];

function gitEnvironment() {
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
    GIT_ATTR_NOSYSTEM: "1", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "",
  };
}

// Git for Windows can enable real links in system config. Only this fixed, read-only query may
// see host settings. The checkout itself receives a boolean and never inherits hooks or filters.
async function effectiveSymlinks(cwd: string, signal?: AbortSignal) {
  const { stdout } = await run("git", [
    ...isolatedOptions, "-C", cwd, "config", "--type=bool", "--default=" + (process.platform !== "win32"), "--get", "core.symlinks",
  ], {
    cwd: dirname(process.execPath), signal, windowsHide: true, encoding: "utf8",
    env: {
      ...gitEnvironment(), HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE,
      HOMEDRIVE: process.env.HOMEDRIVE, HOMEPATH: process.env.HOMEPATH, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    },
  });
  const value = stdout.trim();
  if (value !== "true" && value !== "false") throw new Error("Unknown Git link setting.");
  return value === "true";
}

/** Start Git outside the checkout and give it neither host credentials nor inherited Git overrides. */
export async function managedGitBytes(cwd: string, args: readonly string[], signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const { stdout } = await run("git", [
    ...isolatedOptions,
    // The status check inside worktree removal must also see a new file hidden by repository preferences.
    "-c", "status.showUntrackedFiles=all", "-C", cwd, ...args,
  ], {
    cwd: dirname(process.execPath), signal, windowsHide: true, encoding: "buffer", maxBuffer: 16 * 1024 * 1024,
    env: { ...gitEnvironment(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  return stdout;
}

export async function inspectionGit(args: readonly string[], cwd: string, signal?: AbortSignal): Promise<string> {
  return (await managedGitBytes(cwd, args, signal)).toString("utf8").trim();
}

/** Git's external-diff switch does not disable attribute filters. Never run those in a host inspection. */
async function checkConfig(path: string, signal?: AbortSignal, mode: "inspect" | "checkout" = "inspect"): Promise<void> {
  const names = await managedGitBytes(path, ["config", "--includes", "--list", "--name-only", "-z"], signal);
  // A repository include inactive here can enable a filter or redirect the worktree on the new branch.
  if (names.toString().split("\0").some((key) => /^(?:filter\.|core\.worktree$)/i.test(key) ||
    (mode === "checkout" && /^includeif\./i.test(key)))) {
    throw new Error("Repository content requires unsupported Git configuration");
  }
}

/** Pin a named repository and its tracked README before creating a task checkout. */
export async function inspectReadmeSource(root: string, taskId: string, signal: AbortSignal) {
  if (lstatSync(root).isSymbolicLink()) throw new Error("Check the project folder.");
  const repositoryId = managedRepositoryId(taskId, root);
  await checkConfig(root, signal);
  const git = async (...args: string[]) => (await managedGitBytes(root, args, signal)).toString("utf8").trim();
  if (await git("rev-parse", "--show-prefix")) throw new Error("Choose the repository root.");
  const head = await git("rev-parse", "--verify", "HEAD");
  const branch = await git("rev-parse", "--abbrev-ref", "HEAD");
  const entry = await git("ls-tree", head, "--", "README.md");
  if (!/^100(?:644|755) blob [0-9a-f]+\tREADME\.md$/.test(entry) ||
    await git("status", "--porcelain", "--", "README.md")) throw new Error("Choose a tracked, unchanged README.md.");
  const file = join(root, "README.md");
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 1024 * 1024 || await git("ls-files", "-v", "--", "README.md") !== "H README.md") {
    throw new Error("Choose a regular tracked README.md without hidden index changes.");
  }
  const bytes = await managedGitBytes(root, ["show", head + ":README.md"], signal);
  const local = await readFile(file, { signal });
  if (bytes.length > 1024 * 1024 || local.length > 1024 * 1024) throw new Error("README.md is too large.");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const text = decoder.decode(local);
  if (text.replaceAll("\r\n", "\n") !== decoder.decode(bytes).replaceAll("\r\n", "\n")) throw new Error("README.md changed.");
  return { repositoryId, head, branch, text };
}

function pointer(path: string): string {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > 8192) throw new Error("Invalid Git metadata");
  return readFileSync(path, "utf8").trimEnd();
}

/** Resolve a linked checkout from its files before running Git there. Validate both directions of the link. */
function gitDirectories(path: string, expectedCommon?: string): { gitDir: string; commonDir: string } {
  const dotGit = join(path, ".git");
  if (lstatSync(dotGit).isDirectory()) {
    const gitDir = realpathSync.native(dotGit);
    return { gitDir, commonDir: gitDir };
  }
  const link = pointer(dotGit);
  if (!link.startsWith("gitdir: ")) throw new Error("Unexpected Git checkout");
  const gitDir = realpathSync.native(resolve(path, link.slice(8)));
  if (expectedCommon && dirname(gitDir) !== join(expectedCommon, "worktrees")) throw new Error("Unexpected Git directory");
  const commonDir = realpathSync.native(resolve(gitDir, pointer(join(gitDir, "commondir"))));
  const back = realpathSync.native(resolve(gitDir, pointer(join(gitDir, "gitdir"))));
  if (dirname(gitDir) !== join(commonDir, "worktrees") || back !== realpathSync.native(dotGit)) {
    throw new Error("Unexpected Git checkout");
  }
  return { gitDir, commonDir };
}

/** Hidden entries make a clean Git status unsafe both for review and for removal. */
export async function checkManagedCheckout(repoPath: string, path: string, signal?: AbortSignal): Promise<void> {
  if (lstatSync(path).isSymbolicLink()) throw new Error("Checkout moved");
  const source = gitDirectories(repoPath);
  const checkout = gitDirectories(path, source.commonDir);
  if (checkout.commonDir !== source.commonDir || checkout.gitDir === source.gitDir) {
    throw new Error("Checkout changed");
  }
  await checkConfig(path, signal);
  const index = await managedGitBytes(path, ["ls-files", "--stage", "-v", "--sparse", "-z"], signal);
  // Only ordinary tracked files and symlinks at stage zero. Lowercase flags mean assume-unchanged,
  // S means skip-worktree. Submodules, sparse directories and unresolved merges cannot be proved here.
  for (const entry of index.toString().split("\0")) {
    if (entry && !/^H (?:100644|100755|120000) [0-9a-f]+ 0\t/.test(entry)) throw new Error("Unsupported Git index");
  }
}

export interface ManagedWorktree {
  taskId: string;
  /** The repository the person named. Never written to except through git's own worktree bookkeeping. */
  repoPath: string;
  /** Physical identity at admission, checked again before reading a worker-controlled checkout. */
  repositoryId: string;
  /** The worktree the worker is given. */
  path: string;
  branch: string;
  /** The admitted commit. An older task with no recorded base can continue, but cannot claim a bound diff. */
  baseSha: string | undefined;
  /** True when a worktree for this task already existed and was reused, as after an approval or a restart. */
  reused: boolean;
}

export type ManagedWorktreeOutcome =
  | { ok: true; worktree: ManagedWorktree }
  | { ok: false; code: "NOT_A_REPOSITORY" | "WORKTREE_FAILED"; message: string; unverifiedLinks?: true };

/** A task id as a directory and branch name: nothing a shell or git would read as syntax. */
function safeName(taskId: string): string {
  return taskId.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 100);
}

export function managedBranchFor(taskId: string): string {
  return `clarkcant/task-${safeName(taskId)}`;
}

/** A stable repository identifier for a task. Avoid disclosing local paths in run evidence. */
export function managedRepositoryId(taskId: string, repoPath: string): string {
  const { commonDir } = gitDirectories(repoPath);
  const identities = [repoPath, commonDir].map((path) => {
    const { dev, ino } = statSync(path, { bigint: true });
    return [canonical(path), String(dev), String(ino)];
  });
  return createHash("sha256").update(JSON.stringify([taskId, identities])).digest("hex");
}

// A worker can change HEAD and every file in its checkout. Keep the original revision in the node's
// directory, outside that grant and the task folder removed on clean checkout. The branch outlives both.
function baseFile(worktreesDir: string, taskId: string, repoPath: string): string {
  return join(resolve(worktreesDir), `.base-${managedRepositoryId(taskId, repoPath)}`);
}

export async function managedBaseSha(worktreesDir: string, taskId: string, repoPath: string): Promise<string | undefined> {
  const sha = await readFile(baseFile(worktreesDir, taskId, repoPath), "utf8").catch(() => undefined);
  return sha !== undefined && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) ? sha : undefined;
}

/**
 * Where a task keeps its worktree of one repository: `<worktreesDir>/<taskId>/<repository>`.
 *
 * One folder per task, one worktree per repository inside it, so a task that changes several repositories gives each
 * its own. The repository's part is its folder name, for a person reading the path, and a short digest of where it is,
 * so two repositories that share a name do not share a worktree. The same repository gets the same path every time the
 * task is dispatched, which is what lets a task continue where it stopped.
 */
export function managedWorktreePath(worktreesDir: string, taskId: string, repoPath: string): string {
  const digest = createHash("sha256").update(canonical(repoPath)).digest("hex").slice(0, 8);
  const repoName = safeName(basename(resolve(repoPath))).slice(0, 40) || "repository";
  return join(taskFolder(worktreesDir, taskId), `${repoName}-${digest}`);
}

/** The folder holding a task's worktrees. Before a task could name several repositories, it was the worktree itself. */
function taskFolder(worktreesDir: string, taskId: string): string {
  return join(resolve(worktreesDir), safeName(taskId));
}

/**
 * Take away a task's folder once nothing is left in it.
 *
 * Only an empty folder goes: one still holding a worktree that was kept, or anything else, stays as it is.
 */
export async function removeEmptyTaskFolder(input: { worktreesDir: string; taskId: string }): Promise<void> {
  try {
    await rmdir(taskFolder(input.worktreesDir, input.taskId));
  } catch {
    // Not empty, or already gone: either way there is nothing for this to do.
  }
}

async function branchExists(gitRun: NonNullable<RepoSafetyOptions["git"]>, repo: string, branch: string): Promise<boolean> {
  try {
    await gitRun(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo);
    return true;
  } catch {
    return false;
  }
}

/** Whether git lists this path as one of the repository's worktrees. */
async function isRegisteredWorktree(
  gitRun: NonNullable<RepoSafetyOptions["git"]>,
  repo: string,
  path: string,
): Promise<boolean> {
  const listed = await gitRun(["worktree", "list", "--porcelain"], repo);
  const wanted = canonical(path);
  return listed
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .some((line) => canonical(line.slice("worktree ".length).trim()) === wanted);
}

/**
 * One spelling of a path, so git's (forward slashes, long names) and ours compare equal. Case-folded on Windows and
 * macOS, whose default filesystems do not tell the cases apart.
 */
function canonical(path: string): string {
  let real: string;
  try {
    real = realpathSync.native(path);
  } catch {
    real = resolve(path);
  }
  return process.platform === "linux" ? real : real.toLowerCase();
}

/**
 * Give a task its own worktree of a repository, or the one it already has.
 *
 * Reused rather than recreated when it exists: a task parked for an approval and dispatched again, or one resumed
 * after a restart, continues from what it already did instead of losing it.
 */
export async function ensureManagedWorktree(
  input: { repoPath: string; worktreesDir: string; taskId: string; freshAt?: string; signal?: AbortSignal } & RepoSafetyOptions,
): Promise<ManagedWorktreeOutcome> {
  const gitRun: NonNullable<RepoSafetyOptions["git"]> = input.git ?? (input.freshAt !== undefined
    ? (args, cwd) => inspectionGit(args, cwd, input.signal)
    : admissionGit);
  let identity: RepoIdentity;
  try {
    identity = await readRepoIdentity(input.repoPath, { git: gitRun });
  } catch (cause) {
    return {
      ok: false,
      code: "NOT_A_REPOSITORY",
      message: `${input.repoPath} is not a git repository this node can read (${cause instanceof Error ? cause.message : String(cause)})`,
    };
  }

  const repo = identity.worktree;
  const branch = managedBranchFor(input.taskId);
  const path = managedWorktreePath(input.worktreesDir, input.taskId, repo);
  // A task started before tasks could name several repositories has its worktree at the task's folder itself. It
  // continues there rather than in a second worktree, which git would refuse anyway: the branch is checked out there.
  const earlier = taskFolder(input.worktreesDir, input.taskId);

  try {
    const repositoryId = managedRepositoryId(input.taskId, repo);
    if (input.freshAt !== undefined && (identity.headSha !== input.freshAt ||
      lstatSync(earlier, { throwIfNoEntry: false })?.isSymbolicLink() || lstatSync(path, { throwIfNoEntry: false }))) {
      throw new Error("A fresh checkout is required.");
    }
    for (const candidate of [path, earlier]) {
      if (existsSync(candidate) && (await isRegisteredWorktree(gitRun, repo, candidate))) {
        if (input.freshAt) throw new Error("This task already has a checkout.");
        const baseSha = await managedBaseSha(input.worktreesDir, input.taskId, repo);
        return {
          ok: true,
          worktree: { taskId: input.taskId, repoPath: repo, repositoryId, path: candidate, branch, baseSha, reused: true },
        };
      }
    }
    if (input.freshAt) await checkConfig(repo, input.signal, "checkout");
    await mkdir(dirname(path), { recursive: true });
    // A branch left from an earlier attempt whose directory is gone is checked out again rather than replaced: it may
    // hold commits the task made.
    let baseSha = await managedBaseSha(input.worktreesDir, input.taskId, repo);
    if (input.freshAt && baseSha !== undefined) throw new Error("This task was already admitted.");
    if (await branchExists(gitRun, repo, branch)) {
      if (input.freshAt) throw new Error("This task branch already exists.");
      await gitRun(["worktree", "prune"], repo);
      await gitRun(["worktree", "add", path, branch], repo);
    } else {
      const verifyLinks = input.freshAt
        ? await draftLinks(input.freshAt, (args) => managedGitBytes(repo, args, input.signal))
        : undefined;
      const enabled = verifyLinks ? await effectiveSymlinks(repo, input.signal) : undefined;
      // On POSIX a host-only false setting would leave a type change in every isolated diff and review.
      if (enabled === false && process.platform !== "win32" &&
        await inspectionGit(["config", "--type=bool", "--default=true", "--get", "core.symlinks"], repo, input.signal) !== "false") {
        throw new Error("Isolated Git cannot verify this checkout's placeholder setting.");
      }
      const settings = enabled === undefined ? [] : ["-c", "core.symlinks=" + enabled];
      if (baseSha === undefined) {
        baseSha = identity.headSha;
        await writeFile(baseFile(input.worktreesDir, input.taskId, repo), baseSha, { mode: 0o600, flag: "wx" });
      }
      await gitRun([...settings, "worktree", "add", "-b", branch, path, baseSha], repo);
      if (verifyLinks && enabled !== undefined) {
        try {
          verifyLinks(path, enabled);
          // Conditional includes can select another setting on the new branch.
          if (await effectiveSymlinks(path, input.signal) !== enabled) throw new Error("Git link settings changed.");
        } catch {
          return {
            ok: false, code: "WORKTREE_FAILED", unverifiedLinks: true,
            message: "Git links could not be verified. The new task checkout was kept. No README edit was made.",
          };
        }
      }
    }
    return {
      ok: true,
      worktree: { taskId: input.taskId, repoPath: repo, repositoryId, path, branch, baseSha, reused: false },
    };
  } catch (cause) {
    return {
      ok: false,
      code: "WORKTREE_FAILED",
      message: `git could not make a worktree of ${repo} for this task (${cause instanceof Error ? cause.message : String(cause)})`,
    };
  }
}

export type RemoveOutcome = { removed: true } | { removed: false; reason: string };

/**
 * Take a finished task's worktree away, keeping its branch.
 *
 * Without `--force`: a worktree with changes nobody committed is left where it is and said so, because those changes
 * exist nowhere else. The branch stays either way, so what the task committed is still in the repository.
 */
export async function removeManagedWorktree(
  input: { repoPath: string; path: string } & RepoSafetyOptions,
): Promise<RemoveOutcome> {
  const gitRun = input.git ?? inspectionGit;
  try {
    await checkConfig(input.repoPath);
    await checkManagedCheckout(input.repoPath, input.path);
    await gitRun(["worktree", "remove", input.path], resolve(input.repoPath));
    return { removed: true };
  } catch (cause) {
    return { removed: false, reason: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** A worktree found under the node's worktree folder, as git describes it. */
export interface FoundWorktree {
  /** The task it was made for: the name of its task's folder (see `managedWorktreePath`). */
  taskId: string;
  path: string;
  repoPath: string;
  branch: string;
  /** Changes nobody committed, untracked files included: things that exist nowhere else. */
  dirty: boolean;
}

/**
 * The worktrees a previous process of this node left under its worktree folder.
 *
 * Only what git itself lists as a worktree of the repository it points back to is returned. A folder that is not one,
 * or whose repository has moved or forgotten it, is not the node's to judge and is left out rather than guessed at.
 */
export async function findManagedWorktrees(input: { worktreesDir: string } & RepoSafetyOptions): Promise<FoundWorktree[]> {
  const gitRun = input.git ?? inspectionGit;
  const root = resolve(input.worktreesDir);
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
  const found: FoundWorktree[] = [];
  for (const taskId of names) {
    const folder = join(root, taskId);
    // A task's folder from before tasks could name several repositories is the worktree itself.
    const earlier = await describeWorktree(gitRun, taskId, folder);
    if (earlier !== undefined) {
      found.push(earlier);
      continue;
    }
    for (const path of subfolders(folder)) {
      const worktree = await describeWorktree(gitRun, taskId, path);
      if (worktree !== undefined) found.push(worktree);
    }
  }
  return found;
}

function subfolders(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(folder, entry.name));
  } catch {
    return [];
  }
}

/** The worktree at `path`, when git lists it as one of the repository it points back to. */
async function describeWorktree(
  gitRun: NonNullable<RepoSafetyOptions["git"]>,
  taskId: string,
  path: string,
): Promise<FoundWorktree | undefined> {
  try {
    const common = await gitRun(["rev-parse", "--git-common-dir"], path);
    const commonDir = isAbsolute(common) ? common : resolve(path, common);
    if (basename(commonDir) !== ".git") return undefined;
    const repoPath = dirname(commonDir);
    // Git lists only a worktree's own top folder, so a task's folder, whose git answers for something further up or
    // not at all, is not taken for one.
    if (!(await isRegisteredWorktree(gitRun, repoPath, path))) return undefined;
    const branch = await gitRun(["rev-parse", "--abbrev-ref", "HEAD"], path);
    try {
      await checkManagedCheckout(repoPath, path);
    } catch {
      return { taskId, path, repoPath, branch, dirty: true };
    }
    const status = await gitRun(["status", "--porcelain"], path);
    return { taskId, path, repoPath, branch, dirty: status !== "" };
  } catch {
    return undefined;
  }
}
