import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { discardKeptWorktree, ensureManagedWorktree, managedBranchFor, readKeptWorktree } from "../src/index.ts";

/** What a kept copy holds that its project does not, against real repositories and real Git. */
const { it, settled } = trackedTests(60_000);
/** Windows allows no tab in a name. */
const odd = process.platform === "win32" ? "new file đ.txt" : "new file\tđ.txt";
let dir: string;
let project: string;
let copy: string;
const branch = managedBranchFor("task_one");

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" }).trim();

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-kept-")));
  project = join(dir, "Atlas");
  mkdirSync(project);
  git(project, "init", "--initial-branch=main");
  git(project, "config", "core.autocrlf", "false");
  writeFileSync(join(project, ".gitignore"), "build/\n");
  writeFileSync(join(project, "a.txt"), "one\n");
  writeFileSync(join(project, "b.txt"), "two\n");
  git(project, "add", ".");
  git(project, "commit", "-m", "initial");
  const made = await ensureManagedWorktree({ repoPath: project, worktreesDir: join(dir, "worktrees"), taskId: "task_one" });
  if (!made.ok) throw new Error(made.message);
  copy = made.worktree.path;
});
afterEach(async () => {
  await settled();
  await removeTestDirectory(dir);
});

describe("what a kept copy holds", () => {
  it("is nothing when nobody changed it, and only what Git ignores when that is all there is", async () => {
    expect(await readKeptWorktree(copy)).toMatchObject({ repoPath: project, branch, files: 0, commits: 0, ignored: false });
    mkdirSync(join(copy, "build"));
    writeFileSync(join(copy, "build", "out.js"), "x");
    expect(await readKeptWorktree(copy)).toMatchObject({ files: 0, commits: 0, ignored: true });
  });

  it("counts each changed, new and deleted file until the project itself has it so", async () => {
    writeFileSync(join(copy, "a.txt"), "changed\n");
    writeFileSync(join(copy, odd), "new\n");
    rmSync(join(copy, "b.txt"));
    expect(await readKeptWorktree(copy)).toMatchObject({ files: 3, commits: 0 });

    // In the person's folder but in no commit: it could still be thrown away there.
    writeFileSync(join(project, "a.txt"), "changed\n");
    expect(await readKeptWorktree(copy)).toMatchObject({ files: 3 });
    git(project, "commit", "-am", "take one");
    expect(await readKeptWorktree(copy)).toMatchObject({ files: 2 });
    writeFileSync(join(project, odd), "new\n");
    rmSync(join(project, "b.txt"));
    git(project, "add", "-A");
    git(project, "commit", "-m", "take the rest");
    expect(await readKeptWorktree(copy)).toMatchObject({ files: 0, commits: 0 });
    // What the agent goes on to write there is new again.
    writeFileSync(join(copy, "a.txt"), "changed again\n");
    expect(await readKeptWorktree(copy)).toMatchObject({ files: 1 });
  });

  it("counts commits until another branch has them, also when the copy is on no branch", async () => {
    writeFileSync(join(copy, "a.txt"), "committed\n");
    git(copy, "commit", "-am", "work");
    expect(await readKeptWorktree(copy)).toMatchObject({ files: 0, commits: 1, branch });
    git(copy, "checkout", "-q", "--detach");
    writeFileSync(join(copy, "a.txt"), "committed again\n");
    git(copy, "commit", "-am", "more");
    const adrift = await readKeptWorktree(copy);
    expect(adrift).toMatchObject({ commits: 1 });
    expect(adrift?.branch).toBeUndefined();
    git(copy, "checkout", "-q", branch);
    git(project, "merge", "-q", branch);
    expect(await readKeptWorktree(copy)).toMatchObject({ commits: 0 });
  });

  it("is not described where part of the answer is hidden, or its project has gone", async () => {
    git(copy, "update-index", "--assume-unchanged", "a.txt");
    writeFileSync(join(copy, "a.txt"), "hidden\n");
    expect(await readKeptWorktree(copy)).toBeUndefined();
    git(copy, "update-index", "--no-assume-unchanged", "a.txt");
    expect(await readKeptWorktree(copy)).toMatchObject({ files: 1 });
    // A filter is a program of the repository's. It is never run to find out.
    git(project, "config", "filter.x.clean", `touch ${join(dir, "ran")}`);
    expect(await readKeptWorktree(copy)).toBeUndefined();
    git(project, "config", "--unset", "filter.x.clean");
    renameSync(project, join(dir, "Moved"));
    expect(await readKeptWorktree(copy)).toBeUndefined();
    expect(existsSync(join(dir, "ran"))).toBe(false);
  });

  it("is not described when there is another repository in it, whose own history Git does not look at from here", async () => {
    mkdirSync(join(copy, "service"));
    git(join(copy, "service"), "init", "--initial-branch=main");
    writeFileSync(join(copy, "service", "server.ts"), "export {};\n");
    git(join(copy, "service"), "add", ".");
    git(join(copy, "service"), "commit", "-m", "a whole service");
    expect(await readKeptWorktree(copy)).toBeUndefined();
  });

  it("has another digest once anything in it changes", async () => {
    writeFileSync(join(copy, "a.txt"), "first\n");
    const first = (await readKeptWorktree(copy))?.digest;
    expect((await readKeptWorktree(copy))?.digest).toBe(first);
    writeFileSync(join(copy, "a.txt"), "second, longer\n");
    expect((await readKeptWorktree(copy))?.digest).not.toBe(first);
  });

  it("goes with everything in it, and leaves its branch and the project as they are", async () => {
    writeFileSync(join(copy, "a.txt"), "committed\n");
    git(copy, "commit", "-am", "work");
    const head = git(copy, "rev-parse", "HEAD");
    writeFileSync(join(copy, "b.txt"), "not committed\n");
    writeFileSync(join(project, ".git", "hooks", "post-checkout"), `#!/bin/sh\ntouch ${join(dir, "ran")}\n`, { mode: 0o755 });
    await discardKeptWorktree(copy);
    expect(existsSync(copy)).toBe(false);
    expect(git(project, "rev-parse", branch)).toBe(head);
    expect(git(project, "worktree", "list", "--porcelain").match(/^worktree /gmu)).toHaveLength(1);
    expect(git(project, "status", "--porcelain")).toBe("");
    expect(existsSync(join(dir, "ran"))).toBe(false);
    await expect(discardKeptWorktree(project)).rejects.toThrow();
    expect(existsSync(join(project, "a.txt"))).toBe(true);
  });
});
