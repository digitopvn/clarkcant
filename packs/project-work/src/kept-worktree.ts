import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { isMadeAgain } from "./made-again.ts";
import { gitDirectories, managedGitBytes, STAY_OUT_OF_SUBMODULES } from "./managed-git.ts";
import { checkManagedCheckout } from "./managed-worktree.ts";

/**
 * What a kept working copy still holds that the project does not, for a person deciding whether it can go.
 *
 * Counted so that a wrong answer costs a question and never work: whatever cannot be shown to be in the project counts
 * as only here, and a copy Git cannot vouch for is not described at all.
 */
export interface KeptWorktree {
  repoPath: string;
  /** The branch it is on. Absent when it is on none. */
  branch?: string;
  /** Files somebody changed and did not commit, whose content the project's own checked-out commit does not have either. */
  files: number;
  /** Commits that no other branch, tag or remote has. They stay on `branch`, and are lost with the copy when there is none. */
  commits: number;
  /** Whether it has files that Git ignores and a tool makes again, such as build output. They go with the copy. */
  ignored: boolean;
  /** The other files and folders Git ignores, such as a local environment file. They are in no diff, so nobody was shown them. */
  ignoredWork: string[];
  /** Changes with anything counted above. */
  digest: string;
}

/** More changed files than this are all counted as only here: comparing each would take longer than anybody waits. */
const MAX_COMPARED = 300;
const COMPARED_AT_ONCE = 50;

/**
 * Undefined when Git cannot say what is in it: its project has gone, its settings or index hide part of the answer, or there
 * is another repository in it.
 */
export async function readKeptWorktree(path: string, signal?: AbortSignal): Promise<KeptWorktree | undefined> {
  try {
    const { commonDir } = gitDirectories(path);
    if (basename(commonDir) !== ".git") return undefined;
    const repoPath = dirname(commonDir);
    await checkManagedCheckout(repoPath, path, signal);
    const git = async (at: string, ...args: string[]): Promise<string> => (await managedGitBytes(at, args, signal)).toString("utf8");
    const head = (await git(path, "rev-parse", "--verify", "HEAD")).trim();
    const branch = await git(path, "symbolic-ref", "--quiet", "--short", "HEAD").then((name) => name.trim(), () => undefined);
    const status = await git(path, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching", STAY_OUT_OF_SUBMODULES);
    const entries = status.split("\0").filter((entry) => entry !== "").map((entry) => ({ code: entry.slice(0, 2), name: entry.slice(3) }));
    const changed = entries.filter(({ code }) => code !== "!!");
    // A folder is named as one only when it is a repository of its own. Git does not look at what that holds.
    if (changed.some(({ name }) => name.endsWith("/"))) return undefined;
    const commits = Number(await git(path, "rev-list", "--count", head, "--not", ...(branch === undefined ? [] : [`--exclude=${branch}`]), "--branches", "--tags", "--remotes"));
    if (!Number.isSafeInteger(commits)) return undefined;
    const ignored = entries.filter(({ code }) => code === "!!");
    const ignoredWork = ignored.map(({ name }) => name).filter((name) => !isMadeAgain(name)).sort();
    const same = changed.length > MAX_COMPARED ? new Set<string>() : await inProject(git, repoPath, path, changed);
    const seen = createHash("sha256").update(JSON.stringify([resolve(path), head, branch, commits])).update(status);
    for (const name of [...changed.map((entry) => entry.name), ...ignoredWork]) {
      const info = await lstat(join(path, name)).catch(() => undefined);
      seen.update(`\0${name}\0${String(info?.size)}\0${String(info?.mtimeMs)}`);
    }
    return {
      repoPath, ...(branch === undefined ? {} : { branch }), commits, ignored: ignored.length > ignoredWork.length, ignoredWork,
      files: changed.filter(({ name }) => !same.has(name)).length, digest: seen.digest("hex"),
    };
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

/** Those changes that the project's own checked-out commit has just as they are here. */
async function inProject(
  git: (at: string, ...args: string[]) => Promise<string>, repoPath: string, path: string, changed: readonly { code: string; name: string }[],
): Promise<Set<string>> {
  const same = new Set<string>();
  for (let at = 0; at < changed.length; at += COMPARED_AT_ONCE) {
    // One changed both in the index and after it holds two versions, and only one of them is a file that can be read.
    const some = changed.slice(at, at + COMPARED_AT_ONCE).filter(({ code }) => code === "??" || code.includes(" "));
    try {
      const listed = await git(repoPath, "--literal-pathspecs", "ls-tree", "-z", "--full-tree", "HEAD", "--", ...some.map(({ name }) => name));
      const theirs = new Map(listed.split("\0").filter((line) => line !== "").map((line): [string, string] => {
        const tab = line.indexOf("\t");
        const [mode, , sha] = line.slice(0, tab).split(" ");
        return [line.slice(tab + 1), `${String(mode)} ${String(sha)}`];
      }));
      const files: { name: string; mode: string }[] = [];
      for (const { code, name } of some) {
        if (code.includes("D")) {
          if (!theirs.has(name)) same.add(name);
          continue;
        }
        const info = await lstat(join(path, name)).catch(() => undefined);
        // Windows has no such bit; there Git keeps the mode it knew, so the project's own is not contradicted.
        const mode = process.platform === "win32" ? theirs.get(name)?.split(" ")[0] ?? "100644" : ((info?.mode ?? 0) & 0o100) === 0 ? "100644" : "100755";
        if (info?.isFile() === true && theirs.has(name)) files.push({ name, mode });
      }
      if (files.length === 0) continue;
      const ours = (await git(path, "hash-object", "--no-filters", "--", ...files.map(({ name }) => name))).trim().split("\n");
      files.forEach(({ name, mode }, index) => {
        if (theirs.get(name) === `${mode} ${String(ours[index])}`) same.add(name);
      });
    } catch {
      // Not shown to be there, so counted as only here.
    }
  }
  return same;
}

/**
 * Take a kept copy away with everything in it, once the person has seen what that is. Its branch stays, with whatever was
 * committed to it. Runs nothing of the repository's: no hook, no filter, no status. Throws when the copy is not one that
 * its project knows, or could not be taken away whole.
 */
export async function discardKeptWorktree(path: string, signal?: AbortSignal): Promise<void> {
  await managedGitBytes(dirname(gitDirectories(path).commonDir), ["worktree", "remove", "--force", path], signal);
}
