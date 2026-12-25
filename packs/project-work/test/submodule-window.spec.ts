import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import type { Instant } from "@clarkcant/contracts";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import {
  captureManagedDiff, ensureManagedWorktree, findManagedWorktrees, planBringing, readChangedFiles, readKeptWorktree,
  removeManagedWorktree, verifyFreshManagedWorktree, type ManagedWorktree,
} from "../src/index.ts";
import { managedGitBytes } from "../src/managed-git.ts";

/**
 * A repository put into a submodule's empty folder after the checkout was found in order, and before Git looks at it.
 *
 * A process still at work in the checkout can do that at any moment. Git asked to say whether that repository has changes
 * starts `status` in it, by its own settings, which can name a program to run on this machine, outside the hold. So no
 * look may go in. The repository here holds a change, which a look that goes in reports and one that stays out does not.
 */

/** The repository to move in, and where. Empty while nothing is to be moved. */
const trap = vi.hoisted(() => ({ copy: "", from: "", into: "", moves: 0 }));

vi.mock("../src/managed-git.ts", async (original) => {
  const real = await original<typeof import("../src/managed-git.ts")>();
  const fs = await import("node:fs");
  const managedGitBytes: typeof real.managedGitBytes = async (cwd, args, signal) => {
    if (cwd !== trap.copy || !(args.includes("status") || args.includes("diff"))) return real.managedGitBytes(cwd, args, signal);
    // A file Git has to read again, so that it runs what the repository names for reading it.
    trap.moves += 1;
    const at = new Date(Date.UTC(2001, 0, 1, 0, 0, trap.moves));
    fs.utimesSync(`${trap.from}/inside.txt`, at, at);
    fs.rmdirSync(trap.into);
    fs.renameSync(trap.from, trap.into);
    try {
      return await real.managedGitBytes(cwd, args, signal);
    } finally {
      fs.renameSync(trap.into, trap.from);
      fs.mkdirSync(trap.into);
    }
  };
  return {
    ...real,
    managedGitBytes,
    inspectionGit: async (args: readonly string[], cwd: string, signal?: AbortSignal) =>
      (await managedGitBytes(cwd, args, signal)).toString("utf8").trim(),
  };
});

const { it, settled } = trackedTests(60_000);
const now = () => new Date().toISOString() as Instant;
const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" }).trim();

let dir: string;
let project: string;
let tree: ManagedWorktree;
let marker: string;

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-inside-")));
  const library = join(dir, "library");
  project = join(dir, "project");
  marker = join(dir, "program-ran");
  for (const [path, file] of [[library, "inside.txt"], [project, "readme.txt"]] as const) {
    mkdirSync(path);
    git(path, "init", "--quiet", "--initial-branch=main");
    git(path, "config", "core.autocrlf", "false");
    writeFileSync(join(path, file), "one\n");
    git(path, "add", ".");
    git(path, "commit", "-qm", "initial");
  }
  git(project, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "parts/library");
  git(project, "commit", "-qm", "use the library");
  const made = await ensureManagedWorktree({ repoPath: project, worktreesDir: join(dir, "worktrees"), taskId: "task_inside" });
  if (!made.ok) throw new Error(made.message);
  tree = made.worktree;

  // What the worker could make: the library's own commit checked out, changed, with a setting that runs a program.
  const nested = join(dir, "nested");
  git(dir, "clone", "--quiet", library, nested);
  git(nested, "config", "filter.run.clean", `echo ran >> '${marker.replaceAll("\\", "/")}'; cat`);
  writeFileSync(join(nested, ".git", "info", "attributes"), "inside.txt filter=run\n");
  writeFileSync(join(nested, "inside.txt"), "two\n");
  Object.assign(trap, { copy: tree.path, from: nested, into: join(tree.path, "parts", "library"), moves: 0 });
});

afterEach(async () => {
  trap.copy = "";
  await settled();
  await removeTestDirectory(dir);
});

const edit = (): void => writeFileSync(join(tree.path, "readme.txt"), "worker edit\n");

describe("a repository moved into a submodule's folder between the check and the look", () => {
  it("is not gone into while the changed files are read, and the files are still listed", async () => {
    edit();
    const found = await readChangedFiles({ repoPath: project, path: tree.path, baseSha: tree.baseSha ?? "", limit: 10 });
    expect(trap.moves).toBeGreaterThan(0);
    expect(found?.files).toEqual([{ path: "readme.txt", change: "modified", added: 1, removed: 1 }]);
    expect(existsSync(marker)).toBe(false);
  });

  it("is not gone into when a kept copy, its diff or what to bring is read", async () => {
    edit();
    expect(await readKeptWorktree(tree.path)).toMatchObject({ files: 1 });
    expect(await captureManagedDiff(tree, now)).toMatchObject({ verdict: "verified" });
    expect(await planBringing({ repoPath: project, copy: tree.path, baseSha: tree.baseSha ?? "", earlier: [], signal: AbortSignal.timeout(30_000) }))
      .toMatchObject([{ path: "readme.txt", state: "ready" }]);
    expect(trap.moves).toBeGreaterThan(3);
    expect(existsSync(marker)).toBe(false);
  });

  it("is not gone into when a checkout is verified, found again or taken away", async () => {
    await expect(verifyFreshManagedWorktree(tree)).resolves.toBeUndefined();
    expect((await findManagedWorktrees({ worktreesDir: join(dir, "worktrees") })).map(({ dirty }) => dirty)).toEqual([false]);
    expect(await removeManagedWorktree(tree)).toEqual({ removed: true });
    expect(trap.moves).toBeGreaterThan(2);
    expect(existsSync(marker)).toBe(false);
  });

  it("is not gone into when the repository asks for a submodule's own differences", async () => {
    git(project, "config", "diff.submodule", "diff");
    // The folder holds another commit, which the project does see; what is inside that commit it must not open.
    git(trap.from, "commit", "-qam", "moved on");
    rmdirSync(trap.into);
    renameSync(trap.from, trap.into);
    trap.copy = "";
    const out = (await managedGitBytes(tree.path, ["diff", "--no-ext-diff", "--ignore-submodules=dirty", "HEAD", "--"])).toString("utf8");
    expect(out).toContain("Subproject commit");
    expect(out).not.toContain("inside.txt");
  });

  it("holds a change that a look which goes in reports", () => {
    rmdirSync(trap.into);
    renameSync(trap.from, trap.into);
    expect(git(tree.path, "status", "--porcelain", "--ignore-submodules=none")).toContain("parts/library");
    expect(git(tree.path, "status", "--porcelain", "--ignore-submodules=dirty")).toBe("");
  });
});
