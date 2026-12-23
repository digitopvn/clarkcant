import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

import { GIT_KEEP_UNSEEN_WORK, type GitMetadata, gitMetadataFor, readOnly } from "./git-metadata.ts";
import { type HostPaths, hostPaths } from "./host-paths.ts";
import { linuxMountPlan, planShows } from "./mount-plan.ts";
import { bubblewrapLaunch, namespaceLaunch, type NamespaceTools, type PlannedProcess } from "./namespace-launch.ts";
import { ownCacheVariables } from "./own-caches.ts";
import { createExecutionScope, type ExecutionScope, isInside, realPath, scopeCovers } from "./scope.ts";
import { seatbeltProfile } from "./seatbelt-profile.ts";

/**
 * Starting a process that the operating system keeps inside an `ExecutionScope`.
 *
 * One call for every kind of process: a command, an interactive shell, or another program's command-line agent. The
 * caller gives the program it wants to run and gets back the program to start instead. When this machine has no way to
 * do it, the answer says so and why, and nothing here starts the process anyway: whether something may run without
 * isolation is a policy decision, and it belongs to the caller.
 */

export type ConfinementMechanism = "bubblewrap" | "namespaces" | "sandbox-exec";

/** Why this machine cannot confine a process, as data: the person is told in their own language. */
export type ConfinementGap =
  /** The platform has no light mechanism this node can use. */
  | "platform"
  /** The platform has one, and the programs that reach it are not installed. */
  | "not-installed"
  /** It is installed, and the system refused it or it did not hold when it was tried. */
  | "refused"
  /** Switched off for this node by whoever runs it. */
  | "turned-off";

export type Confinement =
  | { available: true; mechanism: ConfinementMechanism }
  | { available: false; gap: ConfinementGap; detail?: string };

export interface ConfinedLaunch {
  mechanism: ConfinementMechanism;
  file: string;
  args: string[];
  /** Where to start the launcher. The process itself starts in the folder that was asked for. */
  cwd: string;
  env: Record<string, string>;
}

export interface LaunchRequest {
  scope: ExecutionScope;
  file: string;
  args: readonly string[];
  /** Must be inside the scope. */
  cwd: string;
  env: Record<string, string>;
  /** Files outside the project this one process also reads, such as what an interactive shell loads on start. */
  alsoReadable?: readonly string[];
  /** See `PlannedProcess.strayFileNote`. */
  strayFileNote?: string;
}

export type LaunchAnswer =
  | { ok: true; launch: ConfinedLaunch }
  | { ok: false; gap: ConfinementGap | "outside-scope"; detail?: string };

/** The variable that switches isolation off for a node, for a machine where it gets in the way or a test of that case. */
export const ISOLATION_VARIABLE = "CLARKCANT_COMMAND_ISOLATION";

/** Folders only the system's administrator can write to, so a project cannot supply the program that confines it. */
const SYSTEM_PROGRAM_FOLDERS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin", "/run/current-system/sw/bin"];
const PROBE_TIMEOUT_MS = 10_000;

function systemProgram(name: string): string | undefined {
  return SYSTEM_PROGRAM_FOLDERS.map((folder) => join(folder, name)).find((path) => existsSync(path));
}

/** What starts a confined process here, before asking whether it works. */
export type Launcher =
  | { mechanism: "bubblewrap"; bwrap: string; sh: string }
  | { mechanism: "namespaces"; tools: NamespaceTools }
  | { mechanism: "sandbox-exec"; program: string };

/** The launchers installed here, best first. */
export function launchersOn(platform: NodeJS.Platform): Launcher[] {
  if (platform === "darwin") {
    const program = systemProgram("sandbox-exec");
    return program === undefined ? [] : [{ mechanism: "sandbox-exec", program }];
  }
  const sh = systemProgram("sh");
  if (platform !== "linux" || sh === undefined) return [];
  const bwrap = systemProgram("bwrap");
  const found: Launcher[] = bwrap === undefined ? [] : [{ mechanism: "bubblewrap", bwrap, sh }];
  const [unshare, setpriv, mount, umount, pivotRoot, mkdir, ln, rm] = ["unshare", "setpriv", "mount", "umount", "pivot_root", "mkdir", "ln", "rm"].map(systemProgram);
  if (unshare && setpriv && mount && umount && pivotRoot && mkdir && ln && rm) {
    found.push({ mechanism: "namespaces", tools: { unshare, setpriv, mount, umount, pivotRoot, mkdir, ln, rm, sh } });
  }
  return found;
}

/** How long a reading of the machine's tool folders is reused. Short, so a tool just installed is found. */
const HOST_PATHS_MS = 15_000;
let remembered: { key: string; at: number; paths: HostPaths } | undefined;

function rememberedHostPaths(scope: ExecutionScope, variables: Record<string, string>, home: string): HostPaths {
  const work = [...scope.writable, ...scope.readable, ...scope.hidden];
  const gitOnlyReads = scope.git === "read-only";
  const key = JSON.stringify([home, variables, scope.writable, work, gitOnlyReads]);
  const now = Date.now();
  if (remembered?.key !== key || now - remembered.at > HOST_PATHS_MS) {
    remembered = { key, at: now, paths: hostPaths({ home, variables, execPath: process.execPath, projects: scope.writable, work, gitOnlyReads }) };
  }
  return remembered.paths;
}

/**
 * The environment as it makes sense inside.
 *
 * A variable can name a folder as plainly as a listing does, and a program that follows one to a folder that is not
 * there fails in a confusing way. So a list keeps the entries that are there, and a variable naming something that is on
 * the host and not in here is left out.
 */
function environmentInside(
  variables: Record<string, string>,
  shows: (path: string) => boolean,
  input: { cwd: string; tempDir: string; pnpmStore: string | undefined; own: Readonly<Record<string, string>> },
): Record<string, string> {
  const inside: Record<string, string> = {};
  const outside = (path: string): boolean => {
    const real = isAbsolute(path) ? realPath(path) : undefined;
    return real !== undefined && !shows(real);
  };
  for (const [name, value] of Object.entries(variables)) {
    if (["TMPDIR", "TMP", "TEMP"].includes(name)) {
      inside[name] = input.tempDir;
    } else if (name === "PATH") {
      inside[name] = value.split(delimiter).filter((entry) => !outside(entry)).join(delimiter);
    } else if (!value.split(/[\s:;,=]+/u).some(outside)) {
      inside[name] = value;
    }
  }
  inside["PWD"] = input.cwd;
  delete inside["OLDPWD"];
  const count = Number.parseInt(inside["GIT_CONFIG_COUNT"] ?? "0", 10) || 0;
  GIT_KEEP_UNSEEN_WORK.forEach(([key, value], index) => {
    inside[`GIT_CONFIG_KEY_${String(count + index)}`] = key;
    inside[`GIT_CONFIG_VALUE_${String(count + index)}`] = value;
  });
  inside["GIT_CONFIG_COUNT"] = String(count + GIT_KEEP_UNSEEN_WORK.length);
  if (input.pnpmStore !== undefined) {
    // Both spellings: pnpm 11 reads its own prefix, and earlier versions read npm's.
    inside["npm_config_store_dir"] = input.pnpmStore;
    inside["pnpm_config_store_dir"] = input.pnpmStore;
  }
  // The package tools read their own prefix in any case, so another spelling of the same setting would still count.
  const own = new Set(Object.keys(input.own).map((name) => name.toLowerCase()));
  for (const name of Object.keys(inside)) if (own.has(name.toLowerCase())) Reflect.deleteProperty(inside, name);
  return Object.assign(inside, input.own);
}

/** The start of one confined process with a given launcher, without asking whether that launcher works here. */
export function launchWith(launcher: Launcher, request: LaunchRequest): LaunchAnswer {
  const { scope, env: variables } = request;
  const cwd = realPath(request.cwd);
  if (cwd === undefined || !(scopeCovers(scope, cwd) || isInside(scope.tempDir, cwd))) return { ok: false, gap: "outside-scope" };
  const home = variables["HOME"] ?? homedir();
  const known = rememberedHostPaths(scope, variables, home);
  const alsoReadable = (request.alsoReadable ?? []).filter((path) => existsSync(path));
  // With caches of its own, the machine's are something it reads.
  const host: HostPaths = scope.caches === undefined
    ? { ...known, readable: [...known.readable, ...alsoReadable] }
    : { ...known, readable: [...known.readable, ...known.caches, ...alsoReadable], caches: [] };
  const git: GitMetadata[] = scope.git === "read-only"
    ? [...scope.writable, ...scope.readable].map(gitMetadataFor).map(readOnly)
    : scope.writable.map(gitMetadataFor);
  // Named only to a project that uses pnpm: npm warns about a setting it does not know.
  const usesPnpm = scope.writable.some((project) => existsSync(join(project, "pnpm-lock.yaml")));
  const pnpmStore = usesPnpm && scope.caches === undefined ? host.pnpmStore : undefined;
  const own = scope.caches === undefined ? {} : ownCacheVariables(scope.caches, variables, {
    usesPnpm, usesNewYarn: scope.writable.some((project) => existsSync(join(project, ".yarnrc.yml"))),
  });

  if (launcher.mechanism === "sandbox-exec") {
    const shown = [...host.readable, ...host.caches, ...scope.readable, ...git.flatMap((entry) => [...entry.writable, ...entry.pointers])];
    const roots = shown.flatMap((path) => realPath(path) ?? []);
    const shows = (path: string): boolean =>
      path === realPath(home) || scopeCovers(scope, path) || (roots.some((root) => isInside(root, path)) && !scope.hidden.some((folder) => isInside(folder, path)));
    return {
      ok: true,
      launch: {
        mechanism: launcher.mechanism,
        file: launcher.program,
        args: ["-p", seatbeltProfile({ scope, host, git }), request.file, ...request.args],
        cwd,
        env: {
          ...environmentInside(variables, shows, { cwd, tempDir: scope.tempDir, pnpmStore, own }),
          TMPDIR: scope.tempDir,
          // zsh keeps the text of a here-document in the machine's own temporary folder, whatever TMPDIR says.
          TMPPREFIX: join(scope.tempDir, "zsh"),
          ...(scope.caches !== undefined || existsSync(join(home, ".npm", "_cacache")) ? {} : { npm_config_cache: join(scope.tempDir, "npm") }),
        },
      },
    };
  }

  const plan = linuxMountPlan({ scope, host, git, home });
  const planned: PlannedProcess = {
    plan,
    cwd,
    file: request.file,
    args: request.args,
    ...(request.strayFileNote === undefined ? {} : { strayFileNote: request.strayFileNote }),
  };
  const start =
    launcher.mechanism === "bubblewrap" ? bubblewrapLaunch(launcher.bwrap, launcher.sh, planned) : namespaceLaunch(launcher.tools, planned);
  return {
    ok: true,
    launch: {
      mechanism: launcher.mechanism,
      ...start,
      cwd: "/",
      env: environmentInside(variables, (path) => planShows(plan, path), { cwd, tempDir: "/tmp", pnpmStore, own }),
    },
  };
}

/** What the check runs: it may not see the file or the folder, has to write where it starts, and runs a real program. */
const CHECK = '[ ! -e "$1" ] && ! ls "$2" >/dev/null 2>&1 && : > written && "$3" -e "process.stdout.write(\'held\')"';

/**
 * Whether a launcher really confines here, by confining something and looking.
 *
 * A program being installed proves little: a distribution can forbid user namespaces, a container can forbid mounting,
 * and a profile can be rejected. So a throwaway pair of folders is made, and the launcher has to write in one, fail to
 * see the other, and still run this node's own Node program.
 */
export function launcherHolds(launcher: Launcher): { ok: true } | { ok: false; detail: string } {
  let folder: string | undefined;
  try {
    folder = realPath(mkdtempSync(join(tmpdir(), "clarkcant-isolation-")));
    if (folder === undefined) return { ok: false, detail: "no temporary folder" };
    const inside = join(folder, "inside");
    const outside = join(folder, "outside");
    const tempDir = join(folder, "temp");
    for (const path of [inside, outside, tempDir]) mkdirSync(path);
    writeFileSync(join(outside, "file"), "");
    const answer = launchWith(launcher, {
      scope: createExecutionScope({ writable: [inside], tempDir }),
      file: "/bin/sh",
      args: ["-c", CHECK, "check", join(outside, "file"), outside, process.execPath],
      cwd: inside,
      env: { PATH: SYSTEM_PROGRAM_FOLDERS.join(delimiter), HOME: homedir() },
    });
    if (!answer.ok) return { ok: false, detail: answer.gap };
    const { file, args, ...options } = answer.launch;
    const ran = spawnSync(file, args, { cwd: options.cwd, env: options.env, encoding: "utf8", timeout: PROBE_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"] });
    if (ran.status === 0 && ran.stdout === "held" && existsSync(join(inside, "written"))) return { ok: true };
    const said = ran.error?.message ?? ran.stderr.trim().split("\n")[0] ?? "";
    // A program the system ends before its first line says nothing itself.
    return { ok: false, detail: (said || `the check ended with ${ran.signal ?? `code ${String(ran.status)}`}`).slice(0, 200) };
  } catch (cause) {
    return { ok: false, detail: cause instanceof Error ? cause.message.slice(0, 200) : "the check could not run" };
  } finally {
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  }
}

type Settled = { state: Confinement; launcher?: Launcher };
let settled: Settled | undefined;
let override: Confinement | undefined;

function settle(): Settled {
  if (process.env[ISOLATION_VARIABLE]?.trim().toLowerCase() === "off") return { state: { available: false, gap: "turned-off" } };
  if (process.platform !== "linux" && process.platform !== "darwin") return { state: { available: false, gap: "platform" } };
  const launchers = launchersOn(process.platform);
  if (launchers.length === 0) return { state: { available: false, gap: "not-installed" } };
  let detail = "";
  for (const launcher of launchers) {
    const tried = launcherHolds(launcher);
    if (tried.ok) return { state: { available: true, mechanism: launcher.mechanism }, launcher };
    detail = tried.detail;
  }
  return { state: { available: false, gap: "refused", ...(detail === "" ? {} : { detail }) } };
}

/**
 * Whether this machine can confine a process, tried once and remembered.
 *
 * The first call takes as long as starting two small processes; the node makes it while it boots.
 */
export function confinement(): Confinement {
  if (override !== undefined) return override;
  settled ??= settle();
  return settled.state;
}

/** Answer something else than this machine's own state, for a test of a machine that differs. Answers what it replaced. */
export function setConfinementForTests(state: Confinement | undefined): Confinement | undefined {
  const previous = override;
  override = state;
  settled = undefined;
  return previous;
}

/** The program to start so that `request` runs inside its scope, or why this machine cannot do that. */
export function confineLaunch(request: LaunchRequest): LaunchAnswer {
  const state = confinement();
  if (!state.available) return { ok: false, gap: state.gap, ...(state.detail === undefined ? {} : { detail: state.detail }) };
  settled ??= settle();
  if (settled.launcher === undefined) return { ok: false, gap: "refused" };
  try {
    return launchWith(settled.launcher, request);
  } catch (cause) {
    // A folder that went away between the question and the start, or a name a profile cannot hold.
    return { ok: false, gap: "refused", detail: cause instanceof Error ? cause.message.slice(0, 200) : "the start could not be prepared" };
  }
}
