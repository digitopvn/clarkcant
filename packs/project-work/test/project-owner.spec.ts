import { execFileSync } from "node:child_process";
import { chownSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { foreignOwner, inspectionGit } from "../src/index.ts";

/** Windows has no user numbers to compare. */
const numbered = describe.skipIf(process.platform === "win32");
/** Only root can give a folder to another user. */
const asRoot = it.skipIf(process.geteuid?.() !== 0);
const SOMEONE = 54_321;

let dir: string;
let project: string;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "clarkcant-owner-")));
  project = join(dir, "atlas");
  mkdirSync(project);
  git("init", "-q", "-b", "main");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "--allow-empty", "-m", "first");
});

afterEach(() => removeTestDirectory(dir));

const git = (...args: string[]): void => { execFileSync("git", args, { cwd: project, stdio: "ignore" }); };

numbered("a project that belongs to another user", () => {
  it("is told apart from one of this user's, with both numbers", () => {
    const me = process.geteuid!();
    expect(foreignOwner(project)).toBeUndefined();
    expect(foreignOwner(project, me + 1)).toEqual({ path: project, owner: me, user: me + 1 });
  });

  it("is not claimed of a folder that is not there", () => {
    expect(foreignOwner(join(dir, "gone"), process.geteuid!() + 1)).toBeUndefined();
  });

  asRoot("is what Git refuses, for the folder and for its Git entry alone", async () => {
    await expect(inspectionGit(["rev-parse", "HEAD"], project)).resolves.toMatch(/^[0-9a-f]{40}$/u);
    for (const given of [project, join(project, ".git")]) {
      chownSync(given, SOMEONE, SOMEONE);
      await expect(inspectionGit(["rev-parse", "HEAD"], project)).rejects.toThrow("dubious ownership");
      expect(foreignOwner(project)).toEqual({ path: project, owner: SOMEONE, user: 0 });
      chownSync(given, 0, 0);
    }
  });

  asRoot("is said of the project a working copy belongs to when only that is someone else's", async () => {
    git("worktree", "add", "-q", "../copy", "-b", "side");
    const main = join(project, ".git");
    chownSync(main, SOMEONE, SOMEONE);
    await expect(inspectionGit(["rev-parse", "HEAD"], join(dir, "copy"))).resolves.toMatch(/^[0-9a-f]{40}$/u);
    expect(foreignOwner(join(dir, "copy"))).toBeUndefined();
    chownSync(join(main, "worktrees", "copy"), SOMEONE, SOMEONE);
    await expect(inspectionGit(["rev-parse", "HEAD"], join(dir, "copy"))).rejects.toThrow("dubious ownership");
    expect(foreignOwner(join(dir, "copy"))).toEqual({ path: main, owner: SOMEONE, user: 0 });
  });
});
