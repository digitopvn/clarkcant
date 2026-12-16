import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect } from "vitest";

import type { Instant } from "@clarkcant/contracts";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { draftLinks } from "../src/draft-links.ts";
import {
  ensureManagedWorktree,
  findManagedWorktrees,
  inspectionGit,
  managedBaseSha,
  managedBranchFor,
  managedGitBytes,
  managedWorktreePath,
  removeEmptyTaskFolder,
  removeManagedWorktree,
} from "../src/managed-worktree.ts";
import { captureManagedDiff } from "../src/worktree-diff.ts";

/**
 * A task's own worktree.
 *
 * Against real repositories and real git, for the same reason as `worktree.spec.ts`: what matters is what git does to
 * the person's tree, and a model of git would only agree with itself.
 */

/**
 * Each test spawns git many times, through the helper below and through the module under test. A spawn takes about
 * 40 ms alone, but 150 to 350 ms (p99 near 2 s) while the full suite runs on a loaded Windows machine, and a test that
 * takes 3.5 s alone took up to 19 s there. The budget is that worst case with room to spare.
 */
const { it, settled } = trackedTests(60_000);
const now = () => new Date().toISOString() as Instant;

let dirs: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function tempDir(name: string): string {
  const path = mkdtempSync(join(tmpdir(), `clarkcant-${name}-`));
  dirs.push(path);
  return path;
}

function makeRepo(parent?: string): string {
  const path = parent === undefined ? tempDir("managed-repo") : join(parent, "repo");
  mkdirSync(path, { recursive: true });
  git(path, ["init", "--initial-branch=main"]);
  git(path, ["config", "user.email", "test@example.invalid"]);
  git(path, ["config", "user.name", "Test"]);
  // The bytes a checkout writes are the bytes committed, whatever line-ending conversion this machine's git applies.
  git(path, ["config", "core.autocrlf", "false"]);
  writeFileSync(join(path, "readme.txt"), "original\n", "utf8");
  git(path, ["add", "."]);
  git(path, ["commit", "-m", "initial"]);
  return path;
}

beforeEach(() => {
  dirs = [];
});

afterEach(async () => {
  await settled();
  for (const path of dirs) await removeTestDirectory(path);
});

const linkName = "packages/project-b/node_modules/project-a";
const linkTarget = "../../project-a";

// Stage the exact blob without following or even creating the link in the person's checkout.
function stageLink(repo: string, name: string, target: string) {
  const oid = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo, input: target, encoding: "utf8" }).trim();
  git(repo, ["update-index", "--add", "--cacheinfo", "120000," + oid + "," + name]);
}

function linkedDraft() {
  const repoPath = makeRepo();
  mkdirSync(join(repoPath, "packages/project-a"), { recursive: true });
  writeFileSync(join(repoPath, "packages/project-a/index.js"), "export {};\n");
  writeFileSync(join(repoPath, ".gitattributes"), "readme.txt filter=expand\n");
  git(repoPath, ["add", "."]);
  stageLink(repoPath, linkName, linkTarget);
  git(repoPath, ["commit", "-m", "reference another package"]);
  return {
    repoPath, taskId: "task_draft", worktreesDir: tempDir("managed-worktrees"),
    freshAt: git(repoPath, ["rev-parse", "HEAD"]), git: inspectionGit,
  };
}

async function withGitHome(repoPath: string, test: (config: string) => Promise<void>) {
  const home = tempDir("managed-home");
  if (git(repoPath, ["config", "--local", "--name-only", "--list"]).split("\n").includes("core.symlinks")) {
    git(repoPath, ["config", "--unset-all", "core.symlinks"]);
  }
  const previous = process.env.HOME;
  try {
    process.env.HOME = home;
    await test(join(home, ".gitconfig"));
  } finally {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
  }
}

describe("tracked links in a fresh README draft", () => {
  it("does not require UTF-8 filenames to recognize a tree without links", async () => {
    const repo = makeRepo();
    const blob = git(repo, ["rev-parse", "HEAD:readme.txt"]);
    const tree = execFileSync("git", ["mktree", "-z"], {
      cwd: repo, encoding: "utf8",
      input: Buffer.concat([Buffer.from("100644 blob " + blob + "\t"), Buffer.from([0xff, 0])]),
    }).trim();
    expect(await draftLinks(tree, (args) => managedGitBytes(repo, args))).toBeUndefined();
  });

  it("matches ordinary Git without running a host checkout filter or the repository hook", async () => {
    const input = linkedDraft();
    const { repoPath } = input;
    await withGitHome(repoPath, async (config) => {
      git(repoPath, ["config", "--file", config, "core.symlinks", "true"]);
      git(repoPath, ["config", "--file", config, "filter.expand.smudge", "sed s/original/expanded/"]);
      writeFileSync(join(repoPath, ".git/hooks/post-checkout"), "#!/bin/sh\necho ran > hook-marker\n", { mode: 0o755 });
      expect(git(repoPath, ["config", "--bool", "--get", "core.symlinks"])).toBe("true");
      git(repoPath, ["checkout-index", "--", linkName]);
      const before = readFileSync(join(repoPath, ".git/config"));
      const made = await ensureManagedWorktree(input);
      if (!made.ok) throw new Error(made.message);
      const { path } = made.worktree;
      expect(git(path, ["status", "--porcelain"])).toBe("");
      expect(await inspectionGit(["status", "--porcelain"], path)).toBe("");
      expect(readlinkSync(join(path, linkName)).replaceAll("\\", "/")).toBe(linkTarget);
      expect(readlinkSync(join(repoPath, linkName)).replaceAll("\\", "/")).toBe(linkTarget);
      expect(readFileSync(join(path, "readme.txt"), "utf8")).toBe("original\n");
      expect(existsSync(join(path, "hook-marker"))).toBe(false);
      expect(readFileSync(join(repoPath, ".git/config"))).toEqual(before);
      expect(git(repoPath, ["status", "--porcelain"])).toBe("");

      git(repoPath, ["config", "--file", config, "core.symlinks", "false"]);
      git(repoPath, ["config", "core.symlinks", "true"]);
      const local = await ensureManagedWorktree({ ...input, taskId: "task_override" });
      if (!local.ok) throw new Error(local.message);
      expect(lstatSync(join(local.worktree.path, linkName)).isSymbolicLink()).toBe(true);
      expect(git(local.worktree.path, ["status", "--porcelain"])).toBe("");
    });
  });

  it("honors a repository's placeholder setting and never rewrites a stale task checkout", async () => {
    const input = linkedDraft();
    git(input.repoPath, ["config", "core.symlinks", "false"]);
    const made = await ensureManagedWorktree(input);
    if (!made.ok) throw new Error(made.message);
    const link = join(made.worktree.path, linkName);
    expect(lstatSync(link).isFile()).toBe(true);
    expect(readFileSync(link, "utf8")).toBe(linkTarget);
    expect(git(made.worktree.path, ["status", "--porcelain"])).toBe("");
    git(input.repoPath, ["config", "core.symlinks", "true"]);
    expect(await ensureManagedWorktree(input)).toMatchObject({ ok: false, code: "WORKTREE_FAILED" });
    expect(lstatSync(link).isFile()).toBe(true);
    expect(readFileSync(link, "utf8")).toBe(linkTarget);
  });

  it("refuses a repository filter enabled only on the task branch before creating it", async () => {
    const input = linkedDraft();
    const { repoPath, taskId, worktreesDir } = input;
    const config = join(tempDir("managed-config"), "task-config");
    git(repoPath, ["config", "--file", config, "filter.expand.smudge", "sed s/original/expanded/"]);
    git(repoPath, ["config", "includeIf.onbranch:clarkcant/**.path", config.replaceAll("\\", "/")]);
    expect(git(repoPath, ["config", "--includes", "--name-only", "--list"])).not.toContain("filter.expand.smudge");
    expect(await ensureManagedWorktree(input)).toMatchObject({ ok: false, code: "WORKTREE_FAILED" });
    expect(existsSync(managedWorktreePath(worktreesDir, taskId, repoPath))).toBe(false);
    expect(git(repoPath, ["branch", "--list", managedBranchFor(taskId)])).toBe("");
    expect(await managedBaseSha(worktreesDir, taskId, repoPath)).toBeUndefined();
  });

  it("keeps the checkout when the host selects different link settings on the task branch", async () => {
    const input = linkedDraft();
    const { repoPath, taskId, worktreesDir } = input;
    await withGitHome(repoPath, async (config) => {
      const branchConfig = join(dirname(config), "task-config");
      git(repoPath, ["config", "--file", config, "core.symlinks", "true"]);
      git(repoPath, ["config", "--file", branchConfig, "core.symlinks", "false"]);
      git(repoPath, ["config", "--file", config, "includeIf.onbranch:clarkcant/**.path", branchConfig.replaceAll("\\", "/")]);
      expect(await ensureManagedWorktree(input)).toMatchObject({
        ok: false, code: "WORKTREE_FAILED", unverifiedLinks: true, message: expect.stringContaining("checkout was kept"),
      });
      const path = managedWorktreePath(worktreesDir, taskId, repoPath);
      expect(git(path, ["config", "--bool", "core.symlinks"])).toBe("false");
      expect(readlinkSync(join(path, linkName)).replaceAll("\\", "/")).toBe(linkTarget);
      expect(readFileSync(join(path, "readme.txt"), "utf8")).toBe("original\n");
    });
  });

  it("accepts a global-only placeholder setting only when isolated Git also supports it", async () => {
    const input = linkedDraft();
    const { repoPath, taskId, worktreesDir } = input;
    await withGitHome(repoPath, async (config) => {
      git(repoPath, ["config", "--file", config, "core.symlinks", "false"]);
      const made = await ensureManagedWorktree(input);
      if (process.platform !== "win32") {
        expect(made).toMatchObject({ ok: false, code: "WORKTREE_FAILED" });
        expect(existsSync(managedWorktreePath(worktreesDir, taskId, repoPath))).toBe(false);
        expect(await managedBaseSha(worktreesDir, taskId, repoPath)).toBeUndefined();
        return;
      }
      if (!made.ok) throw new Error(made.message);
      expect(readFileSync(join(made.worktree.path, linkName), "utf8")).toBe(linkTarget);
      expect(await inspectionGit(["status", "--porcelain"], made.worktree.path)).toBe("");
      expect(git(made.worktree.path, ["status", "--porcelain"])).toBe("");
    });
  });

  it("checks the pinned Git for Windows symlink attribute against file and directory targets", async () => {
    const input = linkedDraft();
    const { repoPath, worktreesDir } = input;
    git(repoPath, ["config", "core.symlinks", "true"]);
    for (const directory of [true, false]) {
      for (const attr of ["file", "dir"]) {
        const taskId = "task_" + (directory ? "directory" : "file") + "_" + attr;
        const attributes = join(repoPath, ".gitattributes");
        writeFileSync(attributes, linkName + " symlink=" + attr + "\n");
        git(repoPath, ["add", ".gitattributes"]);
        stageLink(repoPath, linkName, directory ? linkTarget : linkTarget + "/index.js");
        git(repoPath, ["commit", "-m", "declare the link type"]);
        writeFileSync(attributes, "readme.txt filter=expand\n");
        const made = await ensureManagedWorktree({ ...input, taskId, freshAt: git(repoPath, ["rev-parse", "HEAD"]) });
        if (process.platform === "win32" && directory !== (attr === "dir")) {
          expect(made).toMatchObject({ ok: false, code: "WORKTREE_FAILED" });
          expect(existsSync(managedWorktreePath(worktreesDir, taskId, repoPath))).toBe(false);
          expect(await managedBaseSha(worktreesDir, taskId, repoPath)).toBeUndefined();
          continue;
        }
        if (!made.ok) throw new Error(made.message);
        const link = join(made.worktree.path, linkName);
        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(statSync(link).isDirectory()).toBe(directory);
        expect(git(made.worktree.path, ["status", "--porcelain"])).toBe("");
      }
    }
  });

  it("declines unsafe targets before creating a checkout or task branch", async () => {
    const input = linkedDraft();
    git(input.repoPath, ["config", "core.symlinks", "true"]);
    stageLink(input.repoPath, "packages/alias", "project-a");
    for (const target of ["/absolute", "//server/share", "D:/drive", "../..\\outside", "../../../../outside",
      "../../../.git/config", "../../missing", "project-a", "../../project-a\n", "../../project-a:stream",
      "../../alias", "../../alias/index.js", "../../alias/../project-a", "../../project-b"]) {
      stageLink(input.repoPath, linkName, target);
      git(input.repoPath, ["commit", "-m", "change the link target"]);
      input.freshAt = git(input.repoPath, ["rev-parse", "HEAD"]);
      expect(await ensureManagedWorktree(input), target).toMatchObject({ ok: false, code: "WORKTREE_FAILED" });
      expect(existsSync(managedWorktreePath(input.worktreesDir, input.taskId, input.repoPath))).toBe(false);
      expect(git(input.repoPath, ["branch", "--list", managedBranchFor(input.taskId)])).toBe("");
      expect(await managedBaseSha(input.worktreesDir, input.taskId, input.repoPath)).toBeUndefined();
    }
  }, 120_000);

  it("reports checkout failure without retrying as a placeholder or replacing the task branch", async () => {
    const input = linkedDraft();
    const { repoPath } = input;
    git(repoPath, ["config", "core.symlinks", "true"]);
    // A missing ordinary blob lets Git enumerate the pinned tree but fail during checkout.
    git(repoPath, ["update-index", "--add", "--info-only", "--cacheinfo", "100644," + "f".repeat(input.freshAt.length) + ",missing"]);
    const tree = git(repoPath, ["write-tree", "--missing-ok"]);
    const head = git(repoPath, ["commit-tree", tree, "-p", input.freshAt, "-m", "missing checkout content"]);
    git(repoPath, ["update-ref", "HEAD", head]);
    input.freshAt = head;
    expect(await ensureManagedWorktree(input)).toMatchObject({ ok: false, code: "WORKTREE_FAILED" });
    expect(await managedBaseSha(input.worktreesDir, input.taskId, repoPath)).toBe(head);
    const branches = git(repoPath, ["branch", "--list", "--format=%(objectname)", managedBranchFor(input.taskId)]);
    expect(await ensureManagedWorktree(input)).toMatchObject({ ok: false, code: "WORKTREE_FAILED" });
    expect(git(repoPath, ["branch", "--list", "--format=%(objectname)", managedBranchFor(input.taskId)])).toBe(branches);
    expect(readFileSync(join(repoPath, "readme.txt"), "utf8")).toBe("original\n");
    expect(git(repoPath, ["config", "--bool", "core.symlinks"])).toBe("true");
  });
});

describe("a task works in its own worktree, never in the person's tree", () => {
  it("admits a repository with an unused local filter setting while inspection stays conservative", async () => {
    const repoPath = makeRepo();
    git(repoPath, ["config", "filter.lfs.required", "true"]);
    const made = await ensureManagedWorktree({ repoPath, worktreesDir: tempDir("managed-worktrees"), taskId: "task_unused" });
    if (!made.ok) throw new Error(made.message);
    expect(readFileSync(join(made.worktree.path, "readme.txt"), "utf8")).toBe("original\n");
    expect((await captureManagedDiff(made.worktree, now)).verdict).toBe("not-verified");
    expect((await removeManagedWorktree(made.worktree)).removed).toBe(false);
  });

  it("applies the user's checkout filter to the task's files at admission", async () => {
    const repoPath = makeRepo();
    writeFileSync(join(repoPath, ".gitattributes"), "readme.txt filter=expand\n");
    git(repoPath, ["add", ".gitattributes"]);
    git(repoPath, ["commit", "-m", "use the configured checkout filter"]);
    const config = join(tempDir("managed-config"), "gitconfig");
    git(repoPath, ["config", "--file", config, "filter.expand.smudge", "sed s/original/expanded/"]);
    const previous = process.env.GIT_CONFIG_GLOBAL;
    try {
      process.env.GIT_CONFIG_GLOBAL = config;
      const made = await ensureManagedWorktree({ repoPath, worktreesDir: tempDir("managed-worktrees"), taskId: "task_expand" });
      if (!made.ok) throw new Error(made.message);
      expect(readFileSync(join(made.worktree.path, "readme.txt"), "utf8")).toBe("expanded\n");
      expect(readFileSync(join(repoPath, "readme.txt"), "utf8")).toBe("original\n");
    } finally {
      if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = previous;
    }
  });

  it("makes a worktree of HEAD under the node's directory, on a branch named for the task", async () => {
    const repo = makeRepo();
    const worktreesDir = tempDir("managed-worktrees");
    const made = await ensureManagedWorktree({ repoPath: repo, worktreesDir, taskId: "task_1" });
    if (!made.ok) throw new Error(made.message);

    expect(made.worktree.path.startsWith(worktreesDir)).toBe(true);
    expect(made.worktree.branch).toBe(managedBranchFor("task_1"));
    expect(made.worktree.reused).toBe(false);
    expect(readFileSync(join(made.worktree.path, "readme.txt"), "utf8")).toBe("original\n");
    expect(git(made.worktree.path, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("clarkcant/task-task_1");
    // The person's checkout did not move.
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
  });

  it("leaves what the person has not committed exactly where it is", async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, "readme.txt"), "a person's unsaved thought\n", "utf8");
    writeFileSync(join(repo, "draft.txt"), "untracked\n", "utf8");
    const made = await ensureManagedWorktree({ repoPath: repo, worktreesDir: tempDir("managed-worktrees"), taskId: "task_2" });
    if (!made.ok) throw new Error(made.message);

    writeFileSync(join(made.worktree.path, "readme.txt"), "the task's change\n", "utf8");
    expect(readFileSync(join(repo, "readme.txt"), "utf8")).toBe("a person's unsaved thought\n");
    expect(readFileSync(join(repo, "draft.txt"), "utf8")).toBe("untracked\n");
    // The task's worktree starts from the commit, not from the person's edits.
    expect(existsSync(join(made.worktree.path, "draft.txt"))).toBe(false);
  });

  it("reuses the worktree a task already has, keeping what it did", async () => {
    const repo = makeRepo();
    const worktreesDir = tempDir("managed-worktrees");
    const first = await ensureManagedWorktree({ repoPath: repo, worktreesDir, taskId: "task_3" });
    if (!first.ok) throw new Error(first.message);
    writeFileSync(join(first.worktree.path, "progress.txt"), "half done\n", "utf8");

    const again = await ensureManagedWorktree({ repoPath: repo, worktreesDir, taskId: "task_3" });
    if (!again.ok) throw new Error(again.message);
    expect(again.worktree.reused).toBe(true);
    expect(readFileSync(join(again.worktree.path, "progress.txt"), "utf8")).toBe("half done\n");
  });

  it("gives each repository of one task its own worktree, even two that share a folder name", async () => {
    // Both are called `repo`: what tells them apart is where they are.
    const first = makeRepo(tempDir("managed-parent"));
    const second = makeRepo(tempDir("managed-parent"));
    writeFileSync(join(first, "readme.txt"), "unsaved in the first\n", "utf8");
    writeFileSync(join(second, "readme.txt"), "unsaved in the second\n", "utf8");
    const worktreesDir = tempDir("managed-worktrees");

    const a = await ensureManagedWorktree({ repoPath: first, worktreesDir, taskId: "task_multi" });
    const b = await ensureManagedWorktree({ repoPath: second, worktreesDir, taskId: "task_multi" });
    if (!a.ok || !b.ok) throw new Error(`test setup: ${a.ok ? "" : a.message} ${b.ok ? "" : b.message}`);

    expect(a.worktree.path).not.toBe(b.worktree.path);
    // One folder for the task, one worktree per repository inside it.
    expect(dirname(a.worktree.path)).toBe(join(worktreesDir, "task_multi"));
    expect(dirname(b.worktree.path)).toBe(join(worktreesDir, "task_multi"));
    for (const [made, repo] of [[a, first], [b, second]] as const) {
      expect(git(made.worktree.path, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(managedBranchFor("task_multi"));
      writeFileSync(join(made.worktree.path, "readme.txt"), "the task's change\n", "utf8");
      git(made.worktree.path, ["commit", "-am", "task change"]);
      expect(git(repo, ["show", `${managedBranchFor("task_multi")}:readme.txt`])).toBe("the task's change");
      expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    }
    expect(readFileSync(join(first, "readme.txt"), "utf8")).toBe("unsaved in the first\n");
    expect(readFileSync(join(second, "readme.txt"), "utf8")).toBe("unsaved in the second\n");

    // Dispatched again, each repository finds its own worktree, with what the task did in it.
    const againA = await ensureManagedWorktree({ repoPath: first, worktreesDir, taskId: "task_multi" });
    const againB = await ensureManagedWorktree({ repoPath: second, worktreesDir, taskId: "task_multi" });
    if (!againA.ok || !againB.ok) throw new Error("the worktrees were not found again");
    expect([againA.worktree.path, againA.worktree.reused]).toEqual([a.worktree.path, true]);
    expect([againB.worktree.path, againB.worktree.reused]).toEqual([b.worktree.path, true]);
    expect(againA.worktree.baseSha).toBe(a.worktree.baseSha);
    expect(againB.worktree.baseSha).toBe(b.worktree.baseSha);
  });

  it("continues in the worktree a task made before tasks could name several repositories", async () => {
    const repo = makeRepo();
    const worktreesDir = tempDir("managed-worktrees");
    // Where a task's worktree used to be: the task's folder itself.
    const earlier = join(worktreesDir, "task_earlier");
    git(repo, ["worktree", "add", "-b", managedBranchFor("task_earlier"), earlier]);
    writeFileSync(join(earlier, "progress.txt"), "half done\n", "utf8");

    const made = await ensureManagedWorktree({ repoPath: repo, worktreesDir, taskId: "task_earlier" });
    if (!made.ok) throw new Error(made.message);
    expect(made.worktree.reused).toBe(true);
    expect(made.worktree.path).toBe(earlier);
    expect(made.worktree.baseSha).toBeUndefined();
    expect(await captureManagedDiff(made.worktree, now)).toMatchObject({ verdict: "not-verified" });
    expect(readFileSync(join(made.worktree.path, "progress.txt"), "utf8")).toBe("half done\n");
  });

  it("refuses a folder that is not a repository", async () => {
    const made = await ensureManagedWorktree({
      repoPath: tempDir("not-a-repo"),
      worktreesDir: tempDir("managed-worktrees"),
      taskId: "task_4",
    });
    expect(made.ok).toBe(false);
    if (made.ok) return;
    expect(made.code).toBe("NOT_A_REPOSITORY");
  });
});

describe("a task's Git diff", () => {
  it("ignores ambient Git overrides, honors cancellation, and refuses a redirected checkout", async () => {
    const repoPath = makeRepo();
    const worktreesDir = tempDir("managed-worktrees");
    const made = await ensureManagedWorktree({ repoPath, worktreesDir, taskId: "task_identity" });
    const other = await ensureManagedWorktree({ repoPath: makeRepo(), worktreesDir, taskId: "task_other" });
    if (!made.ok || !other.ok) throw new Error("Could not make the task checkouts");
    const tree = made.worktree;
    const original = process.env.GIT_DIR;
    try {
      process.env.GIT_DIR = join(other.worktree.repoPath, ".git");
      expect((await captureManagedDiff(tree, now)).verdict).toBe("verified");
    } finally {
      if (original === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = original;
    }
    expect((await captureManagedDiff(tree, now, AbortSignal.abort())).verdict).toBe("not-verified");
    // Git for Windows marks this file hidden. Move it aside before writing the other checkout's link.
    renameSync(join(tree.path, ".git"), join(tree.path, "original.git"));
    writeFileSync(join(tree.path, ".git"), readFileSync(join(other.worktree.path, ".git")));
    expect((await captureManagedDiff(tree, now)).verdict).toBe("not-verified");
    expect((await removeManagedWorktree(tree)).removed).toBe(false);
  });

  it("refuses hidden index edits and keeps the checkout even though Git reports a clean tree", async () => {
    const made = await ensureManagedWorktree({ repoPath: makeRepo(), worktreesDir: tempDir("managed-worktrees"), taskId: "task_hidden" });
    if (!made.ok) throw new Error(made.message);
    const tree = made.worktree;
    const file = join(tree.path, "readme.txt");
    for (const flag of ["skip-worktree", "assume-unchanged"]) {
      git(tree.path, ["update-index", `--${flag}`, "readme.txt"]);
      writeFileSync(file, "hidden edit\n");
      expect(git(tree.path, ["status", "--porcelain"])).toBe("");
      expect(await captureManagedDiff(tree, now)).toMatchObject({ verdict: "not-verified" });
      expect((await removeManagedWorktree(tree)).removed).toBe(false);
      expect(readFileSync(file, "utf8")).toBe("hidden edit\n");
      git(tree.path, ["update-index", `--no-${flag}`, "readme.txt"]);
    }
  });

  it("never invokes a repository clean filter to inspect the worker's edits", async () => {
    const made = await ensureManagedWorktree({ repoPath: makeRepo(), worktreesDir: tempDir("managed-worktrees"), taskId: "task_filter" });
    if (!made.ok) throw new Error(made.message);
    const tree = made.worktree;
    const marker = join(tree.path, "filter-ran");
    git(tree.path, ["config", "filter.marker.clean", "echo ran > filter-ran && cat"]);
    writeFileSync(join(tree.path, ".gitattributes"), "readme.txt filter=marker\n");
    writeFileSync(join(tree.path, "readme.txt"), "worker edit\n");
    const observed = await captureManagedDiff(tree, now);
    expect(existsSync(marker)).toBe(false);
    expect(observed.verdict).toBe("not-verified");
    expect((await removeManagedWorktree(tree)).removed).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  it("keeps the admitted base across cleanup and binds HEAD and the index even when file bytes stay the same", async () => {
    const repo = makeRepo();
    const input = { repoPath: repo, worktreesDir: tempDir("managed-worktrees"), taskId: "task_review" };
    const made = await ensureManagedWorktree(input);
    if (!made.ok) throw new Error(made.message);
    const tree = made.worktree;
    const file = join(tree.path, "readme.txt");
    writeFileSync(file, "committed work\n");
    git(tree.path, ["commit", "-am", "work"]);
    const first = await captureManagedDiff(tree, now);
    expect(first.verdict).toBe("verified");
    expect(first.ref).toContain(`:${git(repo, ["rev-parse", "HEAD"])}:${git(tree.path, ["rev-parse", "HEAD"])}`);
    expect(await removeManagedWorktree(tree)).toEqual({ removed: true });
    git(repo, ["commit", "--allow-empty", "-m", "unrelated"]);
    const again = await ensureManagedWorktree(input);
    if (!again.ok) throw new Error(again.message);
    expect(again.worktree.baseSha).toBe(tree.baseSha);
    expect(await captureManagedDiff(again.worktree, now)).toMatchObject({ ref: first.ref, digest: first.digest });

    git(tree.path, ["commit", "--allow-empty", "-m", "new revision"]);
    const moved = await captureManagedDiff(again.worktree, now);
    expect(moved.digest).toBe(first.digest);
    expect(moved.ref).not.toBe(first.ref);
    writeFileSync(file, "staged only\n");
    git(tree.path, ["add", "readme.txt"]);
    writeFileSync(file, "committed work\n");
    const staged = await captureManagedDiff(again.worktree, now);
    expect(staged.verdict).toBe("verified");
    expect(staged.digest).not.toBe(moved.digest);
    expect(git(tree.path, ["show", ":readme.txt"])).toBe("staged only");
    expect(readFileSync(file, "utf8")).toBe("committed work\n");

    git(tree.path, ["switch", "-c", "another-branch"]);
    const unavailable = await captureManagedDiff(again.worktree, now);
    expect(unavailable.verdict).toBe("not-verified");
    expect(unavailable.digest).toBeUndefined();
  });
});

describe("taking a finished task's worktree away", () => {
  it("keeps new files even when local status settings hide them from Git's removal check", async () => {
    const repoPath = makeRepo();
    git(repoPath, ["config", "status.showUntrackedFiles", "no"]);
    const worktreesDir = tempDir("managed-worktrees");
    const made = await ensureManagedWorktree({ repoPath, worktreesDir, taskId: "task_draft" });
    if (!made.ok) throw new Error(made.message);
    const draft = join(made.worktree.path, "draft.txt");
    writeFileSync(draft, "draft\n");
    expect(git(made.worktree.path, ["status", "--porcelain"])).toBe("");
    expect(await findManagedWorktrees({ worktreesDir })).toMatchObject([{ dirty: true }]);
    expect((await removeManagedWorktree(made.worktree)).removed).toBe(false);
    expect(readFileSync(draft, "utf8")).toBe("draft\n");
  });

  it("removes a clean worktree and keeps the branch with what the task committed", async () => {
    const repo = makeRepo();
    const made = await ensureManagedWorktree({ repoPath: repo, worktreesDir: tempDir("managed-worktrees"), taskId: "task_5" });
    if (!made.ok) throw new Error(made.message);
    writeFileSync(join(made.worktree.path, "readme.txt"), "committed by the task\n", "utf8");
    git(made.worktree.path, ["commit", "-am", "task change"]);

    expect(await removeManagedWorktree({ repoPath: repo, path: made.worktree.path })).toEqual({ removed: true });
    expect(existsSync(made.worktree.path)).toBe(false);
    expect(git(repo, ["show", `${made.worktree.branch}:readme.txt`])).toBe("committed by the task");
  });

  it("keeps a worktree holding changes nobody committed", async () => {
    const repo = makeRepo();
    const made = await ensureManagedWorktree({ repoPath: repo, worktreesDir: tempDir("managed-worktrees"), taskId: "task_6" });
    if (!made.ok) throw new Error(made.message);
    writeFileSync(join(made.worktree.path, "readme.txt"), "not committed\n", "utf8");

    const removed = await removeManagedWorktree({ repoPath: repo, path: made.worktree.path });
    expect(removed.removed).toBe(false);
    expect(readFileSync(join(made.worktree.path, "readme.txt"), "utf8")).toBe("not committed\n");
  });
});

describe("finding what a stopped node left behind", () => {
  it("names each task's worktree with its repository, branch and whether it holds uncommitted changes", async () => {
    const repo = makeRepo();
    const worktreesDir = tempDir("managed-worktrees");
    const clean = await ensureManagedWorktree({ repoPath: repo, worktreesDir, taskId: "task_7" });
    const dirty = await ensureManagedWorktree({ repoPath: repo, worktreesDir, taskId: "task_8" });
    if (!clean.ok || !dirty.ok) throw new Error("test setup: worktrees were not made");
    writeFileSync(join(dirty.worktree.path, "readme.txt"), "not committed\n", "utf8");

    const found = (await findManagedWorktrees({ worktreesDir })).sort((a, b) => a.taskId.localeCompare(b.taskId));
    expect(found.map(({ taskId, branch, dirty: isDirty }) => ({ taskId, branch, dirty: isDirty }))).toEqual([
      { taskId: "task_7", branch: managedBranchFor("task_7"), dirty: false },
      { taskId: "task_8", branch: managedBranchFor("task_8"), dirty: true },
    ]);
    // The repository the worktree belongs to, so it can be removed through that repository's own git.
    expect(found.every((worktree) => git(worktree.repoPath, ["rev-parse", "--show-toplevel"]) === git(repo, ["rev-parse", "--show-toplevel"]))).toBe(true);
  });

  it("finds every repository's worktree of a task, and a task's worktree from before", async () => {
    const first = makeRepo(tempDir("managed-parent"));
    const second = makeRepo(tempDir("managed-parent"));
    const worktreesDir = tempDir("managed-worktrees");
    const a = await ensureManagedWorktree({ repoPath: first, worktreesDir, taskId: "task_multi" });
    const b = await ensureManagedWorktree({ repoPath: second, worktreesDir, taskId: "task_multi" });
    if (!a.ok || !b.ok) throw new Error("test setup: worktrees were not made");
    const earlier = join(worktreesDir, "task_earlier");
    git(first, ["worktree", "add", "-b", managedBranchFor("task_earlier"), earlier]);

    const found = await findManagedWorktrees({ worktreesDir });
    expect(found.map(({ taskId, path }) => ({ taskId, path })).sort((x, y) => x.path.localeCompare(y.path))).toEqual(
      [
        { taskId: "task_earlier", path: earlier },
        { taskId: "task_multi", path: a.worktree.path },
        { taskId: "task_multi", path: b.worktree.path },
      ].sort((x, y) => x.path.localeCompare(y.path)),
    );
  });

  it("takes a task's folder away only once nothing is left in it", async () => {
    const repo = makeRepo();
    const worktreesDir = tempDir("managed-worktrees");
    const made = await ensureManagedWorktree({ repoPath: repo, worktreesDir, taskId: "task_folder" });
    if (!made.ok) throw new Error(made.message);

    await removeEmptyTaskFolder({ worktreesDir, taskId: "task_folder" });
    expect(existsSync(made.worktree.path)).toBe(true);

    expect(await removeManagedWorktree({ repoPath: repo, path: made.worktree.path })).toEqual({ removed: true });
    await removeEmptyTaskFolder({ worktreesDir, taskId: "task_folder" });
    expect(existsSync(join(worktreesDir, "task_folder"))).toBe(false);
    // Already gone is not an error.
    await removeEmptyTaskFolder({ worktreesDir, taskId: "task_folder" });
  });

  it("ignores anything in the folder that is not a worktree git knows about", async () => {
    const worktreesDir = tempDir("managed-worktrees");
    mkdirSync(join(worktreesDir, "stray-folder"));
    writeFileSync(join(worktreesDir, "stray-file.txt"), "x", "utf8");
    // A whole repository copied in is not a task's worktree either.
    const cloneParent = join(worktreesDir, "a-clone");
    mkdirSync(cloneParent);
    git(cloneParent, ["init", "--initial-branch=main"]);

    expect(await findManagedWorktrees({ worktreesDir })).toEqual([]);
    expect(await findManagedWorktrees({ worktreesDir: join(worktreesDir, "does-not-exist") })).toEqual([]);
  });
});
