/**
 * A task's own worktree, kept by the node.
 *
 * A task that changes a repository never works in the tree a person is editing. The node makes a worktree of the
 * repository's selected commit under its own data directory, on a branch named for the task, and the worker is given
 * that and nothing else. What the person has uncommitted stays exactly where it is, because nothing here reads or
 * writes their tree beyond asking git what it is.
 *
 * `suggestedWorktreePath` in `worktree.ts` places a worktree beside the repository, inside the person's folder; that is
 * the reason this module exists rather than a caller of that function.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { mkdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { readmeFileSchema } from "@clarkcant/contracts";

import { draftLinks } from "./draft-links.ts";
import {
  canonical, effectiveSymlinks, gitDirectories, inspectionGit, managedGitBytes, managedRepositoryId, pointer, STAY_OUT_OF_SUBMODULES,
} from "./managed-git.ts";
import { verifyPinnedCommit, verifyProjectRevision, type PinnedProjectBranch } from "./project-revision.ts";
import { readRepoIdentity, type RepoSafetyOptions } from "./worktree.ts";

export { inspectionGit, managedGitBytes, managedRepositoryId, STAY_OUT_OF_SUBMODULES } from "./managed-git.ts";

const run = promisify(execFile);

/** Authorized creation uses normal Git checkout settings, including the user's smudge filters. */
async function admissionGit(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await run("git", [...args], { cwd, encoding: "utf8", windowsHide: true });
  return stdout.trim();
}

/**
 * A task's copy holds files as Git keeps them. It is read back without the host's settings, so a copy checked out with
 * the host's `core.autocrlf` (on by default in Git for Windows) would show files nobody touched as changed.
 */
const AS_KEPT = ["-c", "core.autocrlf=false", "-c", "core.eol=lf"] as const;

/** Git's external-diff switch does not disable attribute filters. Never run those in a host inspection. */
async function checkConfig(path: string, signal?: AbortSignal, mode: "inspect" | "checkout" = "inspect"): Promise<void> {
  const names = await managedGitBytes(path, ["config", "--includes", "--list", "--name-only", "-z"], signal);
  // A repository include inactive here can enable a filter or redirect the worktree on the new branch.
  if (names.toString().split("\0").some((key) => /^(?:filter\.|core\.worktree$)/i.test(key) ||
    (mode === "checkout" && /^includeif\./i.test(key)))) {
    throw new Error("Repository content requires unsupported Git configuration");
  }
}

/**
 * Pin a named repository and one of its tracked READMEs before creating a task checkout. `name` is the file as Git lists
 * it, never a path a person or a model wrote.
 */
export async function inspectReadmeSource(root: string, taskId: string, signal: AbortSignal, name = "README.md") {
  if (!readmeFileSchema.safeParse(name).success) throw new Error("Choose a README of this repository.");
  if (lstatSync(root).isSymbolicLink()) throw new Error("Check the project folder.");
  const repositoryId = managedRepositoryId(taskId, root);
  await checkConfig(root, signal);
  const git = async (...args: string[]) => (await managedGitBytes(root, args, signal)).toString("utf8").trim();
  if (await git("rev-parse", "--show-prefix")) throw new Error("Choose the repository root.");
  const head = await git("rev-parse", "--verify", "HEAD");
  const branch = await git("rev-parse", "--abbrev-ref", "HEAD");
  const [mode, tracked] = (await git("ls-tree", head, "--", name)).split("\t");
  if (!/^100(?:644|755) blob [0-9a-f]+$/.test(mode ?? "") || tracked !== name ||
    await git("status", "--porcelain", "--", name)) throw new Error("Choose a tracked, unchanged README.");
  const file = join(root, name);
  const info = lstatSync(file);
  if (!info.isFile() || info.size > 1024 * 1024 || await git("ls-files", "-v", "--", name) !== `H ${name}`) {
    throw new Error("Choose a regular tracked README without hidden index changes.");
  }
  const bytes = await managedGitBytes(root, ["show", `${head}:${name}`], signal);
  const local = await readFile(file, { signal });
  if (bytes.length > 1024 * 1024 || local.length > 1024 * 1024) throw new Error("The README is too large.");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const text = decoder.decode(local);
  if (text.replaceAll("\r\n", "\n") !== decoder.decode(bytes).replaceAll("\r\n", "\n")) throw new Error("The README changed.");
  return { repositoryId, head, branch, text };
}

function checkoutGitDirectory(repoPath: string, path: string): string {
  if (!lstatSync(path).isDirectory()) throw new Error("Checkout moved");
  const source = gitDirectories(repoPath);
  const checkout = gitDirectories(path, source.commonDir);
  if (checkout.commonDir !== source.commonDir || checkout.gitDir === source.gitDir) {
    throw new Error("Checkout changed");
  }
  return checkout.gitDir;
}

/**
 * Hidden entries make a clean Git status unsafe both for review and for removal.
 *
 * True when the project holds other repositories (submodules). A checkout made here leaves their folders empty, and an
 * empty one hides nothing. Git says nothing about a file written into it, and asks a repository that was put there by
 * that repository's own settings, which may run anything, so a folder with something in it is refused.
 */
export async function checkManagedCheckout(repoPath: string, path: string, signal?: AbortSignal): Promise<boolean> {
  checkoutGitDirectory(repoPath, path);
  await checkConfig(path, signal);
  const index = await managedGitBytes(path, ["ls-files", "--stage", "-v", "--sparse", "-z"], signal);
  let submodules = false;
  // Only ordinary tracked files, symlinks and submodules at stage zero. Lowercase flags mean assume-unchanged,
  // S means skip-worktree. Sparse directories and unresolved merges cannot be proved here.
  for (const entry of index.toString().split("\0")) {
    if (entry === "" || /^H (?:100644|100755|120000) [0-9a-f]+ 0\t/.test(entry)) continue;
    const submodule = /^H 160000 [0-9a-f]+ 0\t([^]+)$/.exec(entry)?.[1];
    if (submodule === undefined || !isEmptyFolder(join(path, submodule))) throw new Error("Unsupported Git index");
    submodules = true;
  }
  return submodules;
}

/** Nothing there at all counts as empty: Git shows that as a deletion. */
function isEmptyFolder(path: string): boolean {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info === undefined || (info.isDirectory() && readdirSync(path).length === 0);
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

type RecoveryLocation = { retained?: Pick<ManagedWorktree, "path" | "branch"> };

export type ManagedWorktreeOutcome =
  | { ok: true; worktree: ManagedWorktree }
  | ({ ok: false; code: "NOT_A_REPOSITORY" | "WORKTREE_FAILED"; message: string; unverifiedLinks?: true } & RecoveryLocation);

/** A task id as a directory and branch name: nothing a shell or git would read as syntax. */
function safeName(taskId: string): string {
  return taskId.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 100);
}

export function managedBranchFor(taskId: string): string {
  return `clarkcant/task-${safeName(taskId)}`;
}

/** What Git leaves in a checkout's own folder while an operation there waits to be finished. */
const UNFINISHED = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"];

/**
 * Put a checkout back on the branch that was made for it, when whoever worked in it ended on another one or on none.
 *
 * Everything that is read back later goes by that branch. No file, index entry or commit changes: the branch only moves
 * forward to the commit that is checked out, and a branch the work was put on stays where it is. When that would leave a
 * commit behind, or an operation is still open, nothing is done.
 */
export async function returnToManagedBranch(tree: Pick<ManagedWorktree, "taskId" | "repoPath" | "path">, signal?: AbortSignal): Promise<void> {
  const ref = `refs/heads/${managedBranchFor(tree.taskId)}`;
  const gitDir = checkoutGitDirectory(tree.repoPath, tree.path);
  const git = async (...args: string[]): Promise<string | undefined> =>
    managedGitBytes(tree.path, args, signal).then((bytes) => bytes.toString("utf8").trim(), () => { signal?.throwIfAborted(); return undefined; });
  if (await git("symbolic-ref", "--quiet", "HEAD") === ref || UNFINISHED.some((name) => existsSync(join(gitDir, name)))) return;
  const head = await git("rev-parse", "--verify", "--quiet", "HEAD^{commit}");
  if (head === undefined) return;
  // Renamed rather than left, there is none any more.
  const tip = await git("rev-parse", "--verify", "--quiet", ref);
  if (tip !== undefined && await git("merge-base", "--is-ancestor", tip, head) === undefined) return;
  if (await git("update-ref", ref, head, tip ?? "0".repeat(head.length)) === undefined) return;
  await git("symbolic-ref", "HEAD", ref);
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

/** A pinned edit always starts outside the original tree, in the task's own directory. */
function checkDestination(repo: string, worktreesDir: string, taskId: string) {
  // A missing directory can still have a junction back into the project above it. Resolve that parent before mkdir.
  let parent = resolve(worktreesDir);
  while (!lstatSync(parent, { throwIfNoEntry: false })) {
    if (dirname(parent) === parent) throw new Error("Unknown task folder.");
    parent = dirname(parent);
  }
  const root = canonical(parent);
  const source = canonical(repo);
  if (root === source || root.startsWith(source + sep) ||
    [worktreesDir, taskFolder(worktreesDir, taskId)].some((dir) => lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())) {
    throw new Error("Unsafe task folder.");
  }
}

/** Even after Stop, bounded metadata reads can identify the checkout without running Git. */
function recoveryLocation(tree: ManagedWorktree): RecoveryLocation {
  const { repoPath, taskId, path, branch } = tree;
  try {
    checkDestination(repoPath, dirname(dirname(path)), taskId);
    if (!lstatSync(repoPath).isDirectory() || managedRepositoryId(taskId, repoPath) !== tree.repositoryId) return {};
    const gitDir = checkoutGitDirectory(repoPath, path);
    if (pointer(join(gitDir, "HEAD")) === "ref: refs/heads/" + branch) return { retained: { path, branch } };
  } catch {
    // A missing or redirected checkout cannot supply a recovery location.
  }
  return {};
}

/** Verify the host's saved base, registered checkout, branch and all file changes immediately before handoff. */
export async function verifyFreshManagedWorktree(tree: ManagedWorktree, signal?: AbortSignal): Promise<void> {
  return verifyEditCheckout(tree, undefined, signal);
}

/** During an edit the original worker may have already written its one unstaged file.
 * Its pinned descriptor still rejects a file changed by another writer. */
export async function verifyEditCheckout(tree: ManagedWorktree, selectedFile: string | undefined, signal?: AbortSignal): Promise<void> {
  const { repoPath, path, taskId, branch, baseSha } = tree;
  const worktreesDir = dirname(dirname(path));
  try {
    signal?.throwIfAborted();
    checkDestination(repoPath, worktreesDir, taskId);
    if (tree.reused || !baseSha || branch !== managedBranchFor(taskId) || !lstatSync(repoPath).isDirectory() ||
      managedRepositoryId(taskId, repoPath) !== tree.repositoryId || path !== managedWorktreePath(worktreesDir, taskId, repoPath) ||
      !lstatSync(baseFile(worktreesDir, taskId, repoPath)).isFile() ||
      await managedBaseSha(worktreesDir, taskId, repoPath) !== baseSha) throw new Error("Unrecognized checkout.");
    await checkManagedCheckout(repoPath, path, signal);
    // A clean porcelain record has only the two branch headers. Count even ignored files as unexpected input.
    const status = await managedGitBytes(path, [
      "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--ignored=matching", STAY_OUT_OF_SUBMODULES,
    ], signal);
    const header = `# branch.oid ${baseSha}\0# branch.head ${branch}\0`;
    const text = status.toString();
    if (text !== header) {
      const change = /^1 \.M N\.\.\. (100644|100755) \1 \1 [0-9a-f]+ [0-9a-f]+ ([^\0]+)\0$/u.exec(text.slice(header.length));
      if (!selectedFile || !text.startsWith(header) || change?.[2] !== selectedFile) throw new Error("Checkout changed.");
    }
    signal?.throwIfAborted();
  } catch {
    signal?.throwIfAborted();
    throw new Error("The task checkout is no longer fresh.");
  }
}

type CheckoutRevision =
  | { freshAt?: string; pinnedBranch?: never; branchMayMove?: never }
  /** `branchMayMove` pins the commit alone: the person can go on committing while work from it waits or is reviewed. */
  | { freshAt: string; pinnedBranch: PinnedProjectBranch; branchMayMove?: boolean };

/**
 * Give a task its own worktree of a repository, or the one it already has.
 *
 * Reused rather than recreated when it exists: a task parked for an approval and dispatched again, or one resumed
 * after a restart, continues from what it already did instead of losing it.
 */
export async function ensureManagedWorktree(
  input: { repoPath: string; checkedPath?: string | undefined; worktreesDir: string; taskId: string; signal?: AbortSignal }
    & CheckoutRevision & RepoSafetyOptions,
): Promise<ManagedWorktreeOutcome> {
  const gitRun: NonNullable<RepoSafetyOptions["git"]> = input.git ?? (input.freshAt !== undefined
    ? (args, cwd) => inspectionGit(args, cwd, input.signal)
    : admissionGit);
  // Git is run where the caller checked the path leads, never through the name again; the worktree keeps the name.
  const repo = resolve(input.checkedPath ?? input.repoPath);
  const pin = input.pinnedBranch === undefined ? undefined : {
    root: input.repoPath, pinnedBranch: input.pinnedBranch, expectedHead: input.freshAt, signal: input.signal,
  };
  const verifyPin = input.branchMayMove ? verifyPinnedCommit : verifyProjectRevision;
  let start: string;
  try {
    if (pin) {
      await verifyPin(pin);
      checkDestination(repo, input.worktreesDir, input.taskId);
      start = pin.expectedHead;
    } else {
      start = (await readRepoIdentity(repo, { git: gitRun })).headSha;
    }
  } catch (cause) {
    if (pin) return { ok: false, code: "WORKTREE_FAILED", message: "The pinned project revision could not be verified." };
    return {
      ok: false,
      code: "NOT_A_REPOSITORY",
      message: `${input.repoPath} is not a git repository this node can read (${cause instanceof Error ? cause.message : String(cause)})`,
    };
  }

  const branch = managedBranchFor(input.taskId);
  const path = managedWorktreePath(input.worktreesDir, input.taskId, input.repoPath);
  // A task started before tasks could name several repositories has its worktree at the task's folder itself. It
  // continues there rather than in a second worktree, which git would refuse anyway: the branch is checked out there.
  const earlier = taskFolder(input.worktreesDir, input.taskId);

  try {
    const repositoryId = managedRepositoryId(input.taskId, repo);
    if (input.freshAt !== undefined && (start !== input.freshAt ||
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
    const baseSha = pin ? undefined : await managedBaseSha(input.worktreesDir, input.taskId, repo);
    if (input.freshAt && baseSha !== undefined) throw new Error("This task was already admitted.");
    const worktree = { taskId: input.taskId, repoPath: repo, repositoryId, path, branch, baseSha, reused: false };
    if (await branchExists(gitRun, repo, branch)) {
      if (input.freshAt) throw new Error("This task branch already exists.");
      await gitRun(["worktree", "prune"], repo);
      await gitRun([...AS_KEPT, "worktree", "add", path, branch], repo);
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
      if (pin) {
        await verifyPin(pin);
        checkDestination(repo, input.worktreesDir, input.taskId);
        if (lstatSync(path, { throwIfNoEntry: false })) throw new Error("This task already has a checkout.");
      }
      if (worktree.baseSha === undefined) {
        worktree.baseSha = start;
        await writeFile(baseFile(input.worktreesDir, input.taskId, repo), start, { mode: 0o600, flag: "wx" });
      }
      try {
        await gitRun([...AS_KEPT, ...settings, "worktree", "add", "-b", branch, path, worktree.baseSha], repo);
      } catch (cause) {
        // Git may already have registered the checkout by the time it receives Stop.
        if (pin) return { ok: false, code: "WORKTREE_FAILED", message: "Git did not finish creating the checkout.", ...recoveryLocation(worktree) };
        throw cause;
      }
      if (verifyLinks && enabled !== undefined) {
        try {
          verifyLinks(path, enabled);
          // Conditional includes can select another setting on the new branch.
          if (await effectiveSymlinks(path, input.signal) !== enabled) throw new Error("Git link settings changed.");
        } catch {
          const recovery = recoveryLocation(worktree);
          return {
            ok: false, code: "WORKTREE_FAILED", unverifiedLinks: true, ...recovery,
            message: "Git links could not be verified." + (recovery.retained ? " The new task checkout was kept." : "") +
              (pin ? "" : " No README edit was made."),
          };
        }
      }
      if (pin) {
        try {
          await verifyPin(pin);
          await verifyFreshManagedWorktree(worktree, input.signal);
        } catch {
          return { ok: false, code: "WORKTREE_FAILED", message: "The task checkout could not be verified.", ...recoveryLocation(worktree) };
        }
      }
    }
    return { ok: true, worktree };
  } catch (cause) {
    if (pin) return { ok: false, code: "WORKTREE_FAILED", message: "The task checkout could not be verified." };
    return {
      ok: false,
      code: "WORKTREE_FAILED",
      message: `git could not make a worktree of ${repo} for this task (${cause instanceof Error ? cause.message : String(cause)})`,
    };
  }
}

/** Git can normalize real edits away. Keep selected-file checkouts even when Git reports them clean.
 * Reconstruct the location from the admitted task at settlement and on restart, never from a listing. */
export function pinnedCheckoutLocation(input: {
  repoPath: string; taskId: string; worktreesDir: string; pinnedBranch: PinnedProjectBranch; freshAt: string;
}) {
  const { repoPath, taskId, worktreesDir, pinnedBranch, freshAt } = input;
  try {
    checkDestination(repoPath, worktreesDir, taskId);
    if (managedRepositoryId(pinnedBranch.projectId, repoPath) !== pinnedBranch.repositoryId ||
        pointer(baseFile(worktreesDir, taskId, repoPath)) !== freshAt) return;
    return recoveryLocation({
      taskId, repoPath, repositoryId: managedRepositoryId(taskId, repoPath),
      path: managedWorktreePath(worktreesDir, taskId, repoPath), branch: managedBranchFor(taskId),
      baseSha: freshAt, reused: false,
    }).retained;
  } catch {
    return;
  }
}

export type RemoveOutcome = { removed: true } | { removed: false; reason: string };

/**
 * Take a finished task's worktree away, keeping its branch.
 *
 * Never forced past what exists nowhere else: a worktree with changes nobody committed is left where it is and said so.
 * The branch stays either way, so what the task committed is still in the repository.
 */
export async function removeManagedWorktree(
  input: { repoPath: string; path: string } & RepoSafetyOptions,
): Promise<RemoveOutcome> {
  const gitRun = input.git ?? inspectionGit;
  try {
    await checkConfig(input.repoPath);
    const submodules = await checkManagedCheckout(input.repoPath, input.path);
    // Git takes no checkout of a project with submodules away unless it is forced to, so what it looks at is looked at here.
    if (submodules && await gitRun(["status", "--porcelain", "--untracked-files=all", STAY_OUT_OF_SUBMODULES], input.path) !== "") {
      return { removed: false, reason: "The checkout holds changes nobody committed." };
    }
    await gitRun(["worktree", "remove", ...(submodules ? ["--force"] : []), input.path], resolve(input.repoPath));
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
    const status = await gitRun(["status", "--porcelain", STAY_OUT_OF_SUBMODULES], path);
    return { taskId, path, repoPath, branch, dirty: status !== "" };
  } catch {
    return undefined;
  }
}
