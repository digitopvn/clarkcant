import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect } from "vitest";

import type { Instant, RunRecord } from "@clarkcant/contracts";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { captureManagedDiff, captureProjectRevision, checkWholeDiff, ensureManagedWorktree, isEmptyDiff, verifyPinnedCommit } from "../src/index.ts";

/** The patch of a run that was free to change any file in its own checkout, against real repositories. */
const { it, settled } = trackedTests(60_000);
const now = () => new Date().toISOString() as Instant;
const maxBytes = 32 * 1024;
let dir: string;
let repoPath: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd, encoding: "utf8", windowsHide: true }).trim();
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clarkcant-whole-diff-")));
  repoPath = join(dir, "repo");
  mkdirSync(repoPath);
  git(repoPath, "init", "--initial-branch=main");
  git(repoPath, "config", "core.autocrlf", "false");
  writeFileSync(join(repoPath, "one.txt"), "one\n");
  git(repoPath, "add", ".");
  git(repoPath, "commit", "-m", "initial");
});
afterEach(async () => {
  await settled();
  await removeTestDirectory(dir);
});

async function work(change: (path: string) => void) {
  const worktreesDir = join(dir, "worktrees");
  const made = await ensureManagedWorktree({ repoPath, worktreesDir, taskId: "task_copy" });
  if (!made.ok) throw new Error(made.message);
  const { path, baseSha } = made.worktree;
  change(path);
  const recorded = await captureManagedDiff(made.worktree, now);
  const run = { runId: "run_1", taskId: "task_1", taskRevision: 2, executionNodeId: "local", leaseEpoch: 1, startedAt: now(), evidence: [recorded] } as unknown as RunRecord;
  const input = {
    taskId: "task_1", runId: "run_1", taskRevision: 2, checkoutTaskId: "task_copy", repoPath, worktreesDir,
    headSha: baseSha ?? "", digest: recorded.digest ?? "", maxBytes,
  };
  return { path, recorded, run, input };
}

describe("everything a run changed in its checkout", () => {
  it("is one patch of tracked and new files together, for the exact revision that was named", async () => {
    const { path, recorded, run, input } = await work((at) => {
      writeFileSync(join(at, "one.txt"), "one, đã sửa\n");
      writeFileSync(join(at, "two.txt"), "two\n");
    });
    const read = await checkWholeDiff(run, input, now);
    expect(read).toMatchObject({ status: "available", recorded });
    expect(read.status === "available" && read.patch).toMatch(/\+one, đã sửa[\s\S]*\+two/u);
    writeFileSync(join(path, "two.txt"), "three\n");
    expect(await checkWholeDiff(run, input, now)).toEqual({ status: "changed" });
  });

  it("is withheld when it is too large, binary, or read under another task's checkout", async () => {
    const { path, run, input } = await work((at) => { writeFileSync(join(at, "two.txt"), "two\n".repeat(50)); });
    expect(await checkWholeDiff(run, { ...input, maxBytes: 100 }, now)).toEqual({ status: "unavailable", unreadable: { why: "too-large" } });
    const { checkoutTaskId: _, ...own } = input;
    expect(await checkWholeDiff(run, own, now)).toEqual({ status: "unavailable" });
    expect(await checkWholeDiff(run, input, now, AbortSignal.abort())).toEqual({ status: "unavailable" });
    writeFileSync(join(path, "two.bin"), Buffer.from([0, 1, 2, 3]));
    // Something that cannot be shown is still told apart from something that has not moved on.
    expect(await checkWholeDiff(run, input, now)).toEqual({ status: "changed" });
  });

  it("is withheld when a staged change is not in the working files that would be shown", async () => {
    const { run, input } = await work((at) => {
      writeFileSync(join(at, "one.txt"), "staged only\n");
      git(at, "add", "one.txt");
      writeFileSync(join(at, "one.txt"), "one\n");
    });
    expect(await checkWholeDiff(run, input, now)).toEqual({ status: "unavailable", unreadable: { why: "staged" } });
  });

  it("says when a file that is no text, or another repository inside the copy, keeps it from being opened", async () => {
    const binary = await work((at) => { writeFileSync(join(at, "pic.bin"), Buffer.from([0, 1, 2, 3])); });
    expect(await checkWholeDiff(binary.run, binary.input, now)).toEqual({ status: "unavailable", unreadable: { why: "not-text" } });
    mkdirSync(join(binary.path, "sub"));
    git(join(binary.path, "sub"), "init", "--initial-branch=main");
    writeFileSync(join(binary.path, "sub", "a.txt"), "a\n");
    expect(await checkWholeDiff(binary.run, binary.input, now)).toEqual({ status: "unavailable", unreadable: { why: "repository", path: "sub" } });
  });

  it("knows a run that changed nothing from one that did", async () => {
    const { path, recorded } = await work(() => undefined);
    expect(isEmptyDiff(recorded)).toBe(true);
    writeFileSync(join(path, "two.txt"), "two\n");
    const again = await work(() => undefined);
    expect(isEmptyDiff(again.recorded)).toBe(false);
    expect(isEmptyDiff({ ...recorded, verdict: "not-verified" })).toBe(false);
  });
});

describe("a pinned commit whose branch goes on", () => {
  it("still makes the checkout from that commit, and refuses one that is not there", async () => {
    const root = repoPath;
    const expectedHead = git(root, "rev-parse", "HEAD");
    const { signal } = new AbortController();
    const pinnedBranch = await captureProjectRevision({ root, projectId: "proj_1", branch: "main", expectedHead, signal });
    writeFileSync(join(root, "one.txt"), "the person went on\n");
    git(root, "commit", "-am", "more");
    const input = { repoPath, worktreesDir: join(dir, "worktrees"), taskId: "task_copy", freshAt: expectedHead, pinnedBranch, signal };
    expect((await ensureManagedWorktree(input)).ok).toBe(false);
    const made = await ensureManagedWorktree({ ...input, branchMayMove: true });
    expect(made.ok && git(made.worktree.path, "rev-parse", "HEAD")).toBe(expectedHead);

    const gone = "could not be verified";
    await expect(verifyPinnedCommit({ root, pinnedBranch, expectedHead: "0".repeat(40), signal })).rejects.toThrow(gone);
    await expect(verifyPinnedCommit({ root, pinnedBranch: { ...pinnedBranch, projectId: "proj_other" }, expectedHead, signal })).rejects.toThrow(gone);
  });
});
