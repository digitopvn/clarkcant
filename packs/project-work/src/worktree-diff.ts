import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

import type { Evidence, Instant, RunRecord } from "@clarkcant/contracts";

import {
  checkManagedCheckout,
  managedBaseSha,
  managedBranchFor,
  managedGitBytes,
  managedRepositoryId,
  managedWorktreePath,
  type ManagedWorktree,
} from "./managed-worktree.ts";

const diff = ["--binary", "--full-index", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--no-relative"];
type DiffTree = Pick<ManagedWorktree, "taskId" | "repoPath" | "repositoryId" | "path" | "baseSha">;

/** Never trim or decode patch bytes. An oversized or incomplete read cannot identify a diff. */
async function git(cwd: string, args: string[], signal: AbortSignal): Promise<Buffer> {
  try {
    return await managedGitBytes(cwd, args, signal);
  } catch (cause) {
    // --no-index reports a difference with exit 1, including the addition of an empty file.
    if (args[1] === "--no-index" && cause instanceof Error && "code" in cause && cause.code === 1
      && "stdout" in cause && Buffer.isBuffer(cause.stdout) && cause.stdout.length > 0) return cause.stdout;
    throw cause;
  }
}

const sha256 = (bytes: Buffer): Buffer => createHash("sha256").update(bytes).digest();
const decode = (bytes: Buffer): string => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

/** In a kept checkout include what is staged separately, even when an unstaged edit undoes it. */
async function diffDigest(tree: DiffTree, base: string, head: string, present: boolean, signal: AbortSignal): Promise<string> {
  const cwd = present ? tree.path : tree.repoPath;
  if (present) await checkManagedCheckout(tree.repoPath, tree.path, signal);
  const tracked = await git(cwd, ["diff", ...diff, "--ignore-submodules=none", base, ...(present ? [] : [head]), "--"], signal);
  const staged = present
    ? await git(cwd, ["diff", ...diff, "--ignore-submodules=none", "--cached", head, "--"], signal)
    : Buffer.alloc(0);
  // Each part is a fixed-width digest. A clean tree and the corresponding preserved branch agree.
  const hash = createHash("sha256").update(sha256(tracked)).update(sha256(staged));
  if (present) {
    const status = await git(cwd, ["status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none"], signal);
    for (const entry of decode(status).split("\0")) {
      if (entry.startsWith("u ") || /^1 .. S.(?:M.|.U) /.test(entry)) throw new Error("Incomplete repository diff");
      if (!entry.startsWith("? ")) continue;
      if (entry.endsWith("/")) throw new Error("Nested repository");
      // The Git patch records the name, mode and bytes (the target text for a symlink), without staging the file.
      const patch = await git(cwd, ["diff", "--no-index", ...diff, "--", "/dev/null", entry.slice(2)], signal);
      hash.update(sha256(patch));
    }
  }
  return `sha256:${hash.digest("hex")}`;
}

/** Only a task's registered checkout, or its preserved branch after normal cleanup, can supply the diff. */
async function taskHead(tree: DiffTree, present: boolean, signal: AbortSignal): Promise<string> {
  const branch = `refs/heads/${managedBranchFor(tree.taskId)}`;
  const records = decode(await git(tree.repoPath, ["worktree", "list", "--porcelain", "-z"], signal)).split("\0\0");
  const checkout = records.map((record) => record.split("\0")).find((fields) => fields.includes(`branch ${branch}`));
  if (!present && checkout === undefined && !existsSync(tree.path)) {
    return decode(await git(tree.repoPath, ["rev-parse", "--verify", branch], signal)).trim();
  }
  const path = checkout?.[0]?.slice("worktree ".length);
  if (!present || !path || realpathSync.native(path) !== realpathSync.native(tree.path)) throw new Error("Checkout changed");
  const head = checkout?.find((line) => line.startsWith("HEAD "))?.slice(5);
  if (!head) throw new Error("No task commit");
  return head;
}

function referencePrefix(repositoryId: string): string {
  return `git-diff:v1:${repositoryId}:`;
}

/** A verified observation of repository state only. This says nothing about review, approval, or task success. */
export async function captureManagedDiff(tree: DiffTree, now: () => Instant, signal = AbortSignal.timeout(15_000)): Promise<Evidence> {
  try {
    if (!tree.baseSha || tree.repositoryId !== managedRepositoryId(tree.taskId, tree.repoPath)) throw new Error("Unknown repository");
    const present = existsSync(tree.path);
    const head = await taskHead(tree, present, signal);
    const digest = await diffDigest(tree, tree.baseSha, head, present, signal);
    // HEAD alone does not detect an index or file edit between two reads. Refuse a mixed observation.
    if (present && digest !== await diffDigest(tree, tree.baseSha, head, present, signal)) throw new Error("Task edits changed");
    if (head !== await taskHead(tree, present, signal) || tree.repositoryId !== managedRepositoryId(tree.taskId, tree.repoPath)) {
      throw new Error("Task checkout changed");
    }
    signal.throwIfAborted();
    return {
      kind: "file-diff", observedAt: now(), verdict: "verified", digest,
      ref: `${referencePrefix(tree.repositoryId)}${tree.baseSha}:${head}`,
      summary: "The host captured the task's Git diff. Review and approval are separate.",
    };
  } catch {
    // Git errors may quote paths or patch contents. Never copy them to evidence.
    return { kind: "file-diff", observedAt: now(), verdict: "not-verified", summary: "The full Git diff could not be captured." };
  }
}

export type ManagedDiffStatus =
  | { status: "unavailable" }
  | { status: "current" | "stale"; recorded: Evidence; live: Evidence };

/** Check an existing run without checking out a branch, starting a worker or recording a new review. */
export async function checkManagedDiff(
  runRecord: RunRecord,
  input: { taskId: string; runId: string; taskRevision: number; repoPath: string; worktreesDir: string },
  now: () => Instant,
): Promise<ManagedDiffStatus> {
  const { taskId, runId, taskRevision, repoPath, worktreesDir } = input;
  if (runRecord.taskId !== taskId || runRecord.runId !== runId || runRecord.taskRevision !== taskRevision) {
    return { status: "unavailable" };
  }
  let repositoryId: string;
  try {
    repositoryId = managedRepositoryId(taskId, repoPath);
  } catch {
    return { status: "unavailable" };
  }
  const prefix = referencePrefix(repositoryId);
  const recorded = runRecord.evidence.find((entry) =>
    entry.kind === "file-diff" && entry.verdict === "verified" && entry.ref?.startsWith(prefix) && entry.digest);
  if (!recorded) return { status: "unavailable" };
  const live = await captureManagedDiff({
    taskId, repositoryId, repoPath: resolve(repoPath), path: managedWorktreePath(worktreesDir, taskId, repoPath),
    baseSha: await managedBaseSha(worktreesDir, taskId, repoPath),
  }, now);
  if (live.verdict !== "verified") return { status: "unavailable" };
  const current = recorded.ref === live.ref && recorded.digest === live.digest;
  return { status: current ? "current" : "stale", recorded, live };
}
