import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect } from "vitest";

import type { Instant } from "@clarkcant/contracts";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { draftLinks } from "../src/draft-links.ts";
import { captureProjectRevision, managedRepositoryId, planBringing, verifyEditCheckout, verifyFreshManagedWorktree, verifyProjectRevision } from "../src/index.ts";
import {
  ensureManagedWorktree,
  findManagedWorktrees,
  inspectionGit,
  managedBaseSha,
  managedBranchFor,
  managedGitBytes,
  managedWorktreePath,
  pinnedCheckoutLocation,
  removeEmptyTaskFolder,
  removeManagedWorktree,
} from "../src/managed-worktree.ts";
import { captureManagedDiff, checkManagedDiff, checkSelectedFileDiff } from "../src/worktree-diff.ts";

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

describe("pinned local project revisions", () => {
  async function pinned() {
    const repoPath = realpathSync.native(makeRepo());
    const branch = "feature/dev";
    git(repoPath, ["switch", "-qc", branch]);
    writeFileSync(join(repoPath, "readme.txt"), "selected revision\n");
    writeFileSync(join(repoPath, ".gitignore"), "hidden.txt\n");
    git(repoPath, ["add", "."]);
    git(repoPath, ["commit", "-m", "Development revision"]);
    const freshAt = git(repoPath, ["rev-parse", "HEAD"]);
    git(repoPath, ["switch", "-q", "main"]);
    const pinnedBranch = await captureProjectRevision({ root: repoPath, projectId: "project_one", branch, expectedHead: freshAt });
    return { repoPath, taskId: "task_pinned", worktreesDir: tempDir("managed-worktrees"), freshAt, pinnedBranch };
  }

  it("creates a clean task branch from the selected tip without touching the open branch, index or edits", async () => {
    const input = await pinned();
    const { repoPath, worktreesDir, taskId, freshAt, pinnedBranch } = input;
    const sourceHead = git(repoPath, ["rev-parse", "HEAD"]);
    expect(pinnedBranch).toEqual({
      projectId: "project_one", repositoryId: managedRepositoryId("project_one", repoPath),
      branch: "feature/dev", sourceBranch: "main", sourceHead,
    });
    writeFileSync(join(repoPath, "readme.txt"), "staged change\n");
    git(repoPath, ["add", "readme.txt"]);
    writeFileSync(join(repoPath, "readme.txt"), "local change\n");
    const index = readFileSync(join(repoPath, ".git/index"));
    writeFileSync(join(repoPath, ".git/hooks/post-checkout"), "#!/bin/sh\necho ran > hook-marker\n", { mode: 0o755 });
    const made = await ensureManagedWorktree(input);
    if (!made.ok) throw new Error(made.message);
    const { path } = made.worktree;
    expect(made.worktree).toMatchObject({ reused: false, baseSha: freshAt, branch: managedBranchFor(taskId) });
    expect(await managedBaseSha(worktreesDir, taskId, repoPath)).toBe(freshAt);
    expect(git(path, ["rev-parse", "HEAD"])).toBe(freshAt);
    expect(readFileSync(join(path, "readme.txt"), "utf8")).toBe("selected revision\n");
    expect(existsSync(join(path, "hook-marker"))).toBe(false);
    await verifyFreshManagedWorktree(made.worktree);
    expect(git(repoPath, ["branch", "--show-current"])).toBe("main");
    expect(git(repoPath, ["rev-parse", "HEAD"])).toBe(sourceHead);
    expect(readFileSync(join(repoPath, ".git/index"))).toEqual(index);
    expect(readFileSync(join(repoPath, "readme.txt"), "utf8")).toBe("local change\n");
    const repeated = await ensureManagedWorktree(input);
    expect(repeated).toMatchObject({ ok: false });
    expect(repeated).not.toHaveProperty("retained");
    expect(await removeManagedWorktree(made.worktree)).toEqual({ removed: true });
    expect(await ensureManagedWorktree(input)).toMatchObject({ ok: false });
  });

  it("refuses stale source and target refs, including a switch between branches at the same commit", async () => {
    const input = await pinned();
    const { repoPath, worktreesDir, taskId, freshAt, pinnedBranch } = input;
    const revision = { root: repoPath, pinnedBranch, expectedHead: freshAt };
    await verifyProjectRevision(revision);
    git(repoPath, ["switch", "-qc", "also-main"]);
    await expect(verifyProjectRevision(revision)).rejects.toThrow();
    expect(await ensureManagedWorktree(input)).toMatchObject({ ok: false });
    git(repoPath, ["switch", "-q", "main"]);
    git(repoPath, ["commit", "--allow-empty", "-m", "New source tip"]);
    await expect(verifyProjectRevision(revision)).rejects.toThrow();
    const pin = await captureProjectRevision({ ...revision, projectId: pinnedBranch.projectId, branch: pinnedBranch.branch });
    git(repoPath, ["branch", "-f", pinnedBranch.branch, "main"]);
    expect(await ensureManagedWorktree({ ...input, pinnedBranch: pin })).toMatchObject({ ok: false });
    expect(git(repoPath, ["branch", "--list", managedBranchFor(taskId)])).toBe("");
    expect(await managedBaseSha(worktreesDir, taskId, repoPath)).toBeUndefined();
  });

  it("rejects ambiguous, symbolic, remote and malformed refs, detached sources and partial hashes", async () => {
    const root = realpathSync.native(makeRepo());
    const expectedHead = git(root, ["rev-parse", "HEAD"]);
    const target = { root, projectId: "project_one", branch: "main", expectedHead };
    expect(await captureProjectRevision(target)).toMatchObject({ branch: "main", sourceBranch: "main", sourceHead: expectedHead });
    git(root, ["branch", "tagged"]);
    git(root, ["tag", "tagged"]);
    git(root, ["symbolic-ref", "refs/heads/alias", "refs/heads/main"]);
    git(root, ["update-ref", "refs/remotes/origin/main", expectedHead]);
    for (const branch of ["tagged", "alias", "origin/main", "MAIN", "HEAD", "refs/heads/main", "main^", "--all", "main@{0}", expectedHead]) {
      await expect(captureProjectRevision({ ...target, branch })).rejects.toThrow();
    }
    await expect(captureProjectRevision({ ...target, expectedHead: expectedHead.slice(0, 10) })).rejects.toThrow();
    await expect(captureProjectRevision({ ...target, signal: AbortSignal.abort() })).rejects.toThrow();
    git(root, ["switch", "-q", "--detach"]);
    await expect(captureProjectRevision(target)).rejects.toThrow();
  });

  it("rejects a different physical repository or project, linked roots, redirected Git logs and filters", async () => {
    const root = realpathSync.native(makeRepo());
    const target = { root, projectId: "project_one", branch: "main", expectedHead: git(root, ["rev-parse", "HEAD"]) };
    const pinnedBranch = await captureProjectRevision(target);
    const fixture = tempDir("managed-other");
    const clone = join(fixture, "clone");
    git(root, ["clone", "-q", "--no-local", root, clone]);
    await expect(verifyProjectRevision({ ...target, root: clone, pinnedBranch })).rejects.toThrow();
    await expect(verifyProjectRevision({ ...target, pinnedBranch: { ...pinnedBranch, projectId: "project_two" } })).rejects.toThrow();
    const link = join(fixture, "linked");
    const kind = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(root, link, kind);
    await expect(captureProjectRevision({ ...target, root: link })).rejects.toThrow();
    git(root, ["config", "filter.example.clean", "cat"]);
    await expect(captureProjectRevision(target)).rejects.toThrow();
    git(root, ["config", "--unset", "filter.example.clean"]);
    const logs = join(root, ".git/logs/refs");
    const relocated = join(fixture, "logs");
    renameSync(logs, relocated);
    symlinkSync(relocated, logs, kind);
    await expect(captureProjectRevision(target)).rejects.toThrow();
  });

  it("holds the checkout back when the selected tip moves during creation", async () => {
    const input = await pinned();
    const { repoPath, worktreesDir, taskId, pinnedBranch, freshAt } = input;
    const made = await ensureManagedWorktree({ ...input, git: async (args, cwd) => {
      const output = await inspectionGit(args, cwd);
      if (args.includes("add")) git(repoPath, ["branch", "-f", pinnedBranch.branch, "main"]);
      return output;
    } });
    const path = managedWorktreePath(worktreesDir, taskId, repoPath);
    expect(made).toMatchObject({ ok: false, code: "WORKTREE_FAILED", retained: { path, branch: managedBranchFor(taskId) } });
    expect(git(path, ["rev-parse", "HEAD"])).toBe(freshAt);
    expect(git(repoPath, ["branch", "--show-current"])).toBe("main");
  });

  it("reports the retained checkout when stopped after add, without cleaning up unverified changes", async () => {
    const input = await pinned();
    const path = managedWorktreePath(input.worktreesDir, input.taskId, input.repoPath);
    const stop = new AbortController();
    const made = await ensureManagedWorktree({ ...input, signal: stop.signal, git: async (args, cwd) => {
      const output = await inspectionGit(args, cwd, stop.signal);
      if (args.includes("add")) {
        writeFileSync(join(path, "readme.txt"), "keep this change\n");
        stop.abort();
      }
      return output;
    } });
    expect(made).toMatchObject({ ok: false, retained: { path, branch: managedBranchFor(input.taskId) } });
    expect(readFileSync(join(path, "readme.txt"), "utf8")).toBe("keep this change\n");
  });

  it("withholds a lost, redirected or switched checkout location after add", async () => {
    const input = await pinned();
    for (const change of ["lost", "redirected", "switched"]) {
      const taskId = "task_" + change;
      const path = managedWorktreePath(input.worktreesDir, taskId, input.repoPath);
      const made = await ensureManagedWorktree({ ...input, taskId, git: async (args, cwd) => {
        const output = await inspectionGit(args, cwd);
        if (args.includes("add")) {
          if (change === "switched") git(path, ["switch", "-qc", "other"]);
          else {
            renameSync(path, path + "-moved");
            if (change === "redirected") symlinkSync(path + "-moved", path, process.platform === "win32" ? "junction" : "dir");
          }
        }
        return output;
      } });
      expect(made).toMatchObject({ ok: false });
      expect(made).not.toHaveProperty("retained");
      expect(existsSync(change === "switched" ? path : path + "-moved")).toBe(true);
    }
  });

  it("never creates the task directory through a redirect into the person's checkout", async () => {
    const input = await pinned();
    const link = join(input.worktreesDir, "redirect");
    symlinkSync(input.repoPath, link, process.platform === "win32" ? "junction" : "dir");
    const made = await ensureManagedWorktree({ ...input, worktreesDir: join(link, "new-folder") });
    expect(made).toMatchObject({ ok: false });
    expect(existsSync(join(input.repoPath, "new-folder"))).toBe(false);
  });

  it("does not advertise a pinned checkout that changed hands after creation", async () => {
    const input = await pinned();
    const made = await ensureManagedWorktree(input);
    if (!made.ok) throw new Error(made.message);
    const tree = made.worktree;
    expect(pinnedCheckoutLocation(input)).toEqual({ path: tree.path, branch: tree.branch });
    git(tree.path, ["switch", "-qc", "another-owner"]);
    expect(pinnedCheckoutLocation(input)).toBeUndefined();
    expect(git(tree.path, ["branch", "--show-current"])).toBe("another-owner");
    renameSync(tree.path, tree.path + "-moved");
    expect(pinnedCheckoutLocation(input)).toBeUndefined();
    mkdirSync(tree.path);
    const note = join(tree.path, "unrelated.txt");
    writeFileSync(note, "keep");
    expect(pinnedCheckoutLocation(input)).toBeUndefined();
    expect(readFileSync(note, "utf8")).toBe("keep");
  });

  it("recovers a pinned checkout if Git loses its response after registration", async () => {
    const input = await pinned();
    const made = await ensureManagedWorktree({ ...input, git: async (args, cwd) => {
      const result = await inspectionGit(args, cwd);
      if (args.includes("add")) throw new Error("Interrupted");
      return result;
    } });
    const path = managedWorktreePath(input.worktreesDir, input.taskId, input.repoPath);
    expect(made).toMatchObject({ ok: false, retained: { path, branch: managedBranchFor(input.taskId) } });
    writeFileSync(join(path, "hidden.txt"), "preserve");
    expect(pinnedCheckoutLocation(input)?.path).toBe(path);
    expect(pinnedCheckoutLocation({ ...input, freshAt: "f".repeat(40) })).toBeUndefined();
  });

  it("allows a running edit to continue only on the admitted branch with at most the one unstaged file", async () => {
    const made = await ensureManagedWorktree(await pinned());
    if (!made.ok) throw new Error(made.message);
    const tree = made.worktree;
    const check = () => verifyEditCheckout(tree, "readme.txt");
    await check();
    writeFileSync(join(tree.path, "readme.txt"), "in progress\n");
    await expect(verifyFreshManagedWorktree(tree)).rejects.toThrow();
    await check();
    await expect(verifyEditCheckout(tree, "another.txt")).rejects.toThrow();
    git(tree.path, ["add", "readme.txt"]);
    await expect(check()).rejects.toThrow();
    git(tree.path, ["reset", "--quiet", "HEAD", "--", "readme.txt"]);
    await check();
    git(tree.path, ["switch", "-qc", "elsewhere"]);
    await expect(check()).rejects.toThrow();
  });

  it("refuses handoff after an ignored file, hidden edit, branch switch or altered base", async () => {
    const input = await pinned();
    const made = await ensureManagedWorktree(input);
    if (!made.ok) throw new Error(made.message);
    const tree = made.worktree;
    const file = join(tree.path, "hidden.txt");
    writeFileSync(file, "surprise\n");
    expect(git(tree.path, ["status", "--porcelain"])).toBe("");
    await expect(verifyFreshManagedWorktree(tree)).rejects.toThrow();
    renameSync(file, join(input.worktreesDir, "saved.txt"));
    await verifyFreshManagedWorktree(tree);
    git(tree.path, ["update-index", "--skip-worktree", "readme.txt"]);
    await expect(verifyFreshManagedWorktree(tree)).rejects.toThrow();
    git(tree.path, ["update-index", "--no-skip-worktree", "readme.txt"]);
    await expect(verifyFreshManagedWorktree({ ...tree, baseSha: input.pinnedBranch.sourceHead })).rejects.toThrow();
    git(tree.path, ["switch", "-qc", "wrong"]);
    await expect(verifyFreshManagedWorktree(tree)).rejects.toThrow();
  });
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
  it("verifies an uncommitted content change to the selected file alone, including exact case", async () => {
    const repoPath = makeRepo();
    const relativePath = "Selected name.ts";
    writeFileSync(join(repoPath, relativePath), "export const total = 1;\n");
    git(repoPath, ["add", relativePath]);
    git(repoPath, ["commit", "-m", "add selection"]);
    const made = await ensureManagedWorktree({ repoPath, worktreesDir: tempDir("managed-worktrees"), taskId: "task_edit" });
    if (!made.ok) throw new Error(made.message);
    const contents = "export const total = 2;\n";
    const path = join(realpathSync.native(made.worktree.path), relativePath);
    const output = { path, sha256: createHash("sha256").update(contents).digest("hex") };
    const tree = { ...made.worktree, expectedEdit: { relativePath, output } };
    expect((await captureManagedDiff(tree, now)).verdict).toBe("not-verified");
    writeFileSync(path, contents);
    const wrongCase = { relativePath: relativePath.toLowerCase(), output };
    expect((await captureManagedDiff({ ...tree, expectedEdit: wrongCase }, now)).verdict).toBe("not-verified");
    const wrongRoot = { relativePath, output: { ...output, path: join(repoPath, relativePath) } };
    expect((await captureManagedDiff({ ...tree, expectedEdit: wrongRoot }, now)).verdict).toBe("not-verified");
    const observation = await captureManagedDiff(tree, now);
    expect(observation.verdict).toBe("verified");
    // Review includes the selected bytes but no longer needs the worker report.
    expect(await captureManagedDiff({ ...made.worktree, selectedFile: relativePath }, now)).toMatchObject({
      digest: observation.digest, ref: observation.ref,
    });
    // Same name and size, but someone else edited it between the worker's write and the host's observation.
    writeFileSync(path, "export const total = 3;\n");
    expect((await captureManagedDiff(tree, now)).verdict).toBe("not-verified");
    writeFileSync(path, contents);
    git(tree.path, ["add", relativePath]);
    expect((await captureManagedDiff(tree, now)).verdict).toBe("not-verified");
    git(tree.path, ["restore", "--staged", relativePath]);
    writeFileSync(join(tree.path, "readme.txt"), "unrequested second edit\n");
    expect((await captureManagedDiff(tree, now)).verdict).toBe("not-verified");
  });

  it("runs git in the checked folder, not wherever the repository's name leads by then", async () => {
    const checkedPath = realpathSync.native(makeRepo());
    const name = join(tempDir("managed-links"), "linked");
    symlinkSync(makeRepo(), name, "junction"); // Pointed elsewhere after it was checked.
    const made = await ensureManagedWorktree({ repoPath: name, checkedPath, worktreesDir: tempDir("managed-worktrees"), taskId: "task_link" });
    if (!made.ok) throw new Error(made.message);
    expect(realpathSync.native(git(made.worktree.path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])))
      .toBe(realpathSync.native(join(checkedPath, ".git")));
    expect(made.worktree.repoPath).toBe(checkedPath);
  });

  it("marks changed output bytes stale even if Git normalizes the line endings", async () => {
    const repoPath = makeRepo();
    const relativePath = "answer.ts";
    writeFileSync(join(repoPath, ".gitattributes"), "*.ts text eol=lf\n");
    writeFileSync(join(repoPath, relativePath), "export const answer = 1;\n");
    git(repoPath, ["add", ".gitattributes", relativePath]);
    git(repoPath, ["commit", "-m", "normalize source text"]);
    const worktreesDir = tempDir("managed-worktrees");
    const taskId = "task_symbol_lines";
    const made = await ensureManagedWorktree({ repoPath, worktreesDir, taskId });
    if (!made.ok) throw new Error(made.message);
    const file = join(realpathSync.native(made.worktree.path), relativePath);
    const contents = "export const answer = 2;\n";
    writeFileSync(file, contents);
    const output = { path: file, sha256: createHash("sha256").update(contents).digest("hex") };
    const evidence = await captureManagedDiff({ ...made.worktree, expectedEdit: { relativePath, output } }, now);
    expect(evidence.verdict).toBe("verified");
    const id = { taskId, runId: "run_lines", taskRevision: 3 };
    const run = { ...id, executionNodeId: "local", leaseEpoch: 1, startedAt: evidence.observedAt, evidence: [evidence] };
    const input = { ...id, repoPath, worktreesDir, selectedFile: relativePath };
    expect((await checkManagedDiff(run, input, now)).status).toBe("current");
    const hidden = join(made.worktree.path, "local.cache");
    writeFileSync(join(repoPath, ".git", "info", "exclude"), "local.cache\n");
    writeFileSync(hidden, "ignored extra");
    expect((await checkManagedDiff(run, input, now)).status).toBe("stale");
    renameSync(hidden, join(worktreesDir, "moved.cache"));
    expect((await checkManagedDiff(run, input, now)).status).toBe("current");
    const patch = git(made.worktree.path, ["diff", "--binary"]);
    writeFileSync(file, contents.replace("\n", "\r\n"));
    expect(git(made.worktree.path, ["diff", "--binary"])).toBe(patch);
    expect((await checkManagedDiff(run, input, now)).status).toBe("stale");
    const original = { ...input, headSha: made.worktree.baseSha!, digest: evidence.digest! };
    expect(await checkSelectedFileDiff(run, original, now)).toEqual({ status: "changed" });
  });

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

describe("the patch for one observed file edit", () => {
  async function edit() {
    const repoPath = makeRepo();
    const selectedFile = "Tổng cộng.ts";
    writeFileSync(join(repoPath, selectedFile), "export const sum = 1;\n");
    git(repoPath, ["add", selectedFile]);
    git(repoPath, ["commit", "-m", "add selected source"]);
    const id = { taskId: "task_edit", runId: "run_edit", taskRevision: 3 };
    const input = { ...id, repoPath, worktreesDir: tempDir("managed-worktrees"), selectedFile };
    const made = await ensureManagedWorktree(input);
    if (!made.ok) throw new Error(made.message);
    const tree = made.worktree;
    const file = join(realpathSync.native(tree.path), selectedFile);
    const contents = "export const sum = 2;\n";
    writeFileSync(file, contents);
    const output = { path: file, sha256: createHash("sha256").update(contents).digest("hex") };
    const recorded = await captureManagedDiff({ ...tree, expectedEdit: { relativePath: selectedFile, output } }, now);
    if (!recorded.digest || !tree.baseSha) throw new Error("Could not verify the original worker edit");
    const run = { ...id, executionNodeId: "local", leaseEpoch: 1, startedAt: recorded.observedAt, evidence: [recorded] };
    const original = { ...input, headSha: tree.baseSha, digest: recorded.digest };
    async function compare() {
      const checked = await checkManagedDiff(run, input, now);
      if (checked.status === "unavailable" || !checked.live.digest) throw new Error("Missing live comparison");
      return { ...input, headSha: git(tree.path, ["rev-parse", "HEAD"]), digest: checked.live.digest };
    }
    return { run, original, compare, file, tree, recorded };
  }

  it("opens exactly the compared Git bytes and keeps the original evidence after same-HEAD and committed edits", async () => {
    const { run, original, compare, file, tree, recorded } = await edit();
    const patch = async () => (await managedGitBytes(tree.path, ["diff", "--binary", "--full-index", original.headSha, "--"])).toString();
    expect(await checkSelectedFileDiff(run, original, now)).toMatchObject({ status: "available", recorded, patch: await patch() });
    writeFileSync(file, "export const sum = 3; // đã đổi");
    expect(await checkSelectedFileDiff(run, original, now)).toEqual({ status: "changed" });
    const edited = await compare();
    expect(edited.headSha).toBe(original.headSha);
    const expected = await patch();
    expect(expected).toContain("+export const sum = 3; // đã đổi\n\\ No newline at end of file\n");
    expect(await checkSelectedFileDiff(run, edited, now)).toMatchObject({
      status: "available", patch: expected, recorded, live: { digest: edited.digest },
    });
    git(tree.path, ["commit", "-am", "save the edit"]);
    const committed = await compare();
    expect(committed.digest).toBe(edited.digest);
    expect(committed.headSha).not.toBe(edited.headSha);
    expect(await checkSelectedFileDiff(run, edited, now)).toEqual({ status: "changed" });
    expect(await checkSelectedFileDiff(run, committed, now)).toMatchObject({
      status: "available", patch: expected, recorded, live: { digest: committed.digest },
    });
    expect(git(tree.path, ["status", "--porcelain"])).toBe("");
    expect(readFileSync(join(tree.repoPath, original.selectedFile), "utf8")).toBe("export const sum = 1;\n");
    expect(await removeManagedWorktree(tree)).toEqual({ removed: true });
    expect(await checkSelectedFileDiff(run, committed, now)).toEqual({ status: "unavailable" });
  });

  it("withholds the patch on cancellation, an ambiguous record, or the wrong revision, repository, base or path", async () => {
    const { run, original, recorded, tree } = await edit();
    const unavailable = { status: "unavailable" };
    expect(await checkSelectedFileDiff(run, original, now, AbortSignal.abort())).toEqual(unavailable);
    const stop = new AbortController();
    expect(await checkSelectedFileDiff(run, original, () => {
      stop.abort();
      return now();
    }, stop.signal)).toEqual(unavailable);
    for (const changed of [{ taskRevision: 4 }, { runId: "run_other" }, { repoPath: makeRepo() }, { selectedFile: "readme.txt" }]) {
      expect(await checkSelectedFileDiff(run, { ...original, ...changed }, now)).toEqual(unavailable);
    }
    expect(await checkSelectedFileDiff({ ...run, evidence: [recorded, recorded] }, original, now)).toEqual(unavailable);
    const baseFile = join(original.worktreesDir, ".base-" + tree.repositoryId);
    writeFileSync(baseFile, git(tree.path, ["rev-parse", "HEAD^"]));
    expect(await checkSelectedFileDiff(run, original, now)).toEqual(unavailable);
  });

  it("refuses staged and mixed changes and extra committed files even with a clean Git status", async () => {
    const { run, original, compare, tree, file } = await edit();
    git(tree.path, ["add", original.selectedFile]);
    expect(await checkSelectedFileDiff(run, await compare(), now)).toEqual({ status: "unavailable" });
    writeFileSync(file, "unstaged\n");
    expect(await checkSelectedFileDiff(run, original, now)).toEqual({ status: "unavailable" });
    git(tree.path, ["commit", "-m", "commit the staged part"]);
    expect(await checkSelectedFileDiff(run, original, now)).toEqual({ status: "unavailable" });
    writeFileSync(join(tree.path, "readme.txt"), "private second file\n");
    git(tree.path, ["commit", "-am", "edit another file"]);
    expect(git(tree.path, ["status", "--porcelain"])).toBe("");
    expect(await checkSelectedFileDiff(run, await compare(), now)).toEqual({ status: "unavailable" });
  });

  it("rejects untracked and ignored additions, mode-only changes and tracked links", async () => {
    const { run, original, tree, file } = await edit();
    const extra = join(tree.path, "private.txt");
    writeFileSync(extra, "unrelated\n");
    expect(await checkSelectedFileDiff(run, original, now)).toEqual({ status: "unavailable" });
    writeFileSync(join(tree.repoPath, ".git", "info", "exclude"), "private.txt\n");
    expect(await checkSelectedFileDiff(run, original, now)).toEqual({ status: "unavailable" });
    renameSync(extra, join(original.worktreesDir, "saved.txt"));
    writeFileSync(file, readFileSync(join(tree.repoPath, original.selectedFile)));
    git(tree.path, ["update-index", "--chmod=+x", original.selectedFile]);
    git(tree.path, ["commit", "-m", "make executable"]);
    expect(await checkSelectedFileDiff(run, original, now)).toEqual({ status: "unavailable" });
    stageLink(tree.path, original.selectedFile, "readme.txt");
    git(tree.path, ["commit", "-m", "replace source with a link"]);
    expect(await checkSelectedFileDiff(run, original, now)).toEqual({ status: "unavailable" });
  });

  it("returns a complete UTF-8 patch up to 32 KiB and no bytes for larger, binary or malformed changes", async () => {
    const { run, original, compare, file, tree } = await edit();
    const limit = 32 * 1024;
    const room = limit - (await managedGitBytes(tree.path, ["diff", "--binary", "--full-index", original.headSha, "--"])).length;
    const exact = "é".repeat(Math.floor(room / 2)) + "x".repeat(room % 2) + readFileSync(file, "utf8");
    writeFileSync(file, exact);
    const target = await compare();
    const result = await checkSelectedFileDiff(run, target, now);
    expect(result.status).toBe("available");
    if (result.status === "available") expect(Buffer.byteLength(result.patch)).toBe(limit);
    for (const [bytes, why] of [["x" + exact, "too-large"], [Buffer.from([0, 1, 2]), "not-text"], [Buffer.from([0xff, 10]), "not-text"]] as const) {
      writeFileSync(file, bytes);
      expect(await checkSelectedFileDiff(run, target, now)).toEqual({ status: "unavailable", unreadable: { why } });
    }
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

  it("reads back and takes away a checkout whose project holds other repositories, while those folders stay empty", async () => {
    const repo = makeRepo();
    const library = makeRepo();
    git(repo, ["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "vendor/library"]);
    git(repo, ["commit", "-qm", "use the library"]);
    const base = git(repo, ["rev-parse", "HEAD"]).trim();
    const made = await ensureManagedWorktree({ repoPath: repo, worktreesDir: tempDir("managed-worktrees"), taskId: "task_library" });
    if (!made.ok) throw new Error(made.message);
    const tree = made.worktree;
    const inside = join(tree.path, "vendor/library");
    writeFileSync(join(tree.path, "readme.txt"), "worker edit\n");
    expect(await captureManagedDiff(tree, now)).toMatchObject({ verdict: "verified" });
    const files = await planBringing({ repoPath: repo, copy: tree.path, baseSha: base, earlier: [], signal: AbortSignal.timeout(30_000) });
    expect(files).toMatchObject([{ path: "readme.txt", state: "ready" }]);
    expect((await removeManagedWorktree(tree)).removed).toBe(false);
    git(tree.path, ["checkout", "--", "readme.txt"]);

    // Git says nothing about a file written there, and asks a repository there with that repository's own settings.
    writeFileSync(join(inside, "hidden.txt"), "x\n");
    expect(git(tree.path, ["status", "--porcelain"])).toBe("");
    expect(await captureManagedDiff(tree, now)).toMatchObject({ verdict: "not-verified" });
    expect((await removeManagedWorktree(tree)).removed).toBe(false);
    git(inside, ["init", "--quiet"]);
    expect(await captureManagedDiff(tree, now)).toMatchObject({ verdict: "not-verified" });
    rmSync(inside, { recursive: true });
    mkdirSync(inside);

    // Another version of the library, put in the index alone, and left out of what Git says by the project's own file.
    git(repo, ["config", "submodule.vendor/library.ignore", "all"]);
    git(tree.path, ["update-index", "--cacheinfo", `160000,${base},vendor/library`]);
    expect((await removeManagedWorktree(tree)).removed).toBe(false);
    expect((await findManagedWorktrees({ worktreesDir: dirname(dirname(tree.path)) })).map(({ dirty }) => dirty)).toEqual([true]);
    git(tree.path, ["reset", "--quiet", "--hard"]);
    expect((await findManagedWorktrees({ worktreesDir: dirname(dirname(tree.path)) })).map(({ dirty }) => dirty)).toEqual([false]);
    expect(await removeManagedWorktree(tree)).toEqual({ removed: true });
    expect(existsSync(tree.path)).toBe(false);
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
