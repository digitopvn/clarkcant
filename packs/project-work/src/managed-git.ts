import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const isolatedOptions = [
  "--no-optional-locks", "--no-replace-objects", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
  // Either setting makes Git start itself inside a submodule's folder, where that repository's own settings apply.
  "-c", "diff.submodule=short", "-c", "status.submoduleSummary=false",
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
export async function effectiveSymlinks(cwd: string, signal?: AbortSignal) {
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

/**
 * For every `status` or working-tree `diff` of a checkout that somebody else writes in.
 *
 * To say whether a repository inside it has changes, Git starts `status` there, by that repository's own settings, which
 * can name programs to run. `checkManagedCheckout` refuses a checkout that holds one, but a process still at work can put
 * it there between that check and the look. With this Git does not go in, and a submodule moved to another commit is
 * still reported. It has to be on the command line: a `.gitmodules` in the checkout overrides the setting of this name.
 */
export const STAY_OUT_OF_SUBMODULES = "--ignore-submodules=dirty";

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

export function pointer(path: string): string {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > 8192) throw new Error("Invalid Git metadata");
  return readFileSync(path, "utf8").trimEnd();
}

/** Resolve a linked checkout from its files before running Git there. Validate both directions of the link. */
export function gitDirectories(path: string, expectedCommon?: string): { gitDir: string; commonDir: string } {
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

/** A stable repository identifier for a task. Avoid disclosing local paths in run evidence. */
export function managedRepositoryId(taskId: string, repoPath: string): string {
  const { commonDir } = gitDirectories(repoPath);
  const identities = [repoPath, commonDir].map((path) => {
    const { dev, ino } = statSync(path, { bigint: true });
    return [canonical(path), String(dev), String(ino)];
  });
  return createHash("sha256").update(JSON.stringify([taskId, identities])).digest("hex");
}

/**
 * One spelling of a path, so git's (forward slashes, long names) and ours compare equal. Case-folded on Windows and
 * macOS, whose default filesystems do not tell the cases apart.
 */
export function canonical(path: string): string {
  let real: string;
  try {
    real = realpathSync.native(path);
  } catch {
    real = resolve(path);
  }
  return process.platform === "linux" ? real : real.toLowerCase();
}
