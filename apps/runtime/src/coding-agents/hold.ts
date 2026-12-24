import { lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { changesBehind, confineLaunch, confinement, createExecutionScope, isInside, makeOwnCaches, realPath, SETUP_FAILED_EXIT } from "@clarkcant/execution-supervisor";

import type { AgentSettings, CodingAgentAdapter } from "./protocol.ts";

/**
 * Holding a coding agent's process to its working copy with the operating system.
 *
 * Whatever the agent promises about itself, it and everything it starts then see the machine's tools, the working copy,
 * a temporary folder of this run, package caches that belong to that copy and the agent's own settings folder. They change
 * only the last four. The machine's own package caches are read and not written: another project takes from them later, and
 * would run what was left there. This node's data, the person's other projects and the files that sign the person in
 * elsewhere are not there. The network is shared.
 *
 * Two folders it does write to are read again later by something that is not held, so parts of them stay as they are.
 * Git runs the hooks and programs its settings name, so the repository's Git data can be read and not written: the
 * changes stay in the files, where the host reads them, and the agent cannot commit. And the agent's own settings name
 * hooks, servers and programs of their own, which the person's next session would run outside.
 */

/**
 * Files in the home folder that sign the person in at other services, or as the person. A held agent has none of them.
 * A package tool's settings are here when they can hold a token or an address with a password in it, and so are the
 * sign-ins that some keep inside a cache.
 */
const SPEAKS_FOR_THE_PERSON = [
  ".ssh", ".gnupg", ".git-credentials", ".config/git/credentials", ".netrc", ".config/gh", ".npmrc", ".yarnrc.yml",
  ".yarnrc", ".bunfig.toml", ".config/pnpm", "Library/Preferences/pnpm", ".m2/settings.xml", ".gradle/gradle.properties", ".bundle", ".gem/credentials",
  ".pub-cache/credentials.json", ".config/pypoetry", ".config/pip", ".pip", "Library/Preferences/pip", ".condarc", ".config/uv", ".local/share/uv/credentials",
];

export type HoldRefusal =
  /** This machine cannot hold a process, or not this one. */
  | "not-held"
  /** Part of the agent's settings is a link that this system cannot keep, or one into a folder the agent writes. */
  | "linked-settings";

export interface HeldStart {
  file: string;
  args: string[];
  options: { cwd: string; env: Record<string, string> };
}

export interface AgentHold {
  /** How to start a program inside, or nothing when that could not be prepared. */
  start(file: string, args: readonly string[], env: Record<string, string>): HeldStart | undefined;
  /**
   * The process has gone. Answers the names among its settings that somebody replaced meanwhile: from then on the
   * system no longer kept that name, so only the person can say whether what is there now is theirs.
   */
  release(): string[];
}

export type HoldAnswer = { ok: true; hold: AgentHold } | { ok: false; why: HoldRefusal; names?: string[] };

export interface HoldRequest {
  adapter: Pick<CodingAgentAdapter, "settings">;
  executable: string;
  source: NodeJS.ProcessEnv;
  /** The working copy, where the process starts. A reviewer reads it and changes nothing. */
  folder: string;
  mode: "write" | "review";
  tempDir: string;
  /** The package caches of this copy, made when they are not there. The shared ones are only read. */
  caches: string;
  /** This node's own data and the person's other projects. */
  hidden: readonly string[];
  /**
   * Whether the agent will run commands nobody is asked about. Then anything that cannot be kept as it is refuses the
   * hold. Otherwise the agent's own limits still stand between it and those files, and the hold is what it can be.
   */
  strict: boolean;
}

function there(path: string): "link" | "other" | undefined {
  try {
    return lstatSync(path).isSymbolicLink() ? "link" : "other";
  } catch {
    return undefined;
  }
}

function identity(path: string): string | undefined {
  try {
    const { dev, ino } = lstatSync(path);
    return `${String(dev)}:${String(ino)}`;
  } catch {
    return undefined;
  }
}

/** Neutral stand-ins this process made for settings that were not there, with how many runs count on each. */
const standIns = new Map<string, number>();

/**
 * Make what is missing, saying what it would say if nothing were set: the system can keep something as it is, and
 * cannot keep something from appearing. macOS can refuse one spelling of a name, and its file system takes `Settings.json`
 * for `settings.json`, so there too something has to be there. Taken away again when the last run that needs it ends, unless somebody used it.
 */
function standInFor(path: string, neutral: string | undefined): boolean {
  const counted = standIns.get(path);
  if (counted === undefined && there(path) !== undefined) return false;
  if (counted === undefined || there(path) === undefined) {
    // A setting can sit a folder down, in one the agent has not made yet. That folder is the agent's own and stays.
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (neutral === undefined) mkdirSync(path, { mode: 0o700 });
    else writeFileSync(path, neutral, { mode: 0o600, flag: "wx" });
  }
  standIns.set(path, (counted ?? 0) + 1);
  return true;
}

function takeAway(path: string, neutral: string | undefined): void {
  const left = (standIns.get(path) ?? 1) - 1;
  if (left > 0) {
    standIns.set(path, left);
    return;
  }
  standIns.delete(path);
  try {
    if (neutral === undefined) rmdirSync(path);
    else if (there(path) === "other" && readFileSync(path, "utf8") === neutral) unlinkSync(path);
  } catch {
    // Somebody put something in it, or took it away. It is theirs.
  }
}

/** Where the agent keeps its settings here, made when it is not there yet, as the agent itself would. */
function settingsFolder(settings: AgentSettings, source: NodeJS.ProcessEnv, home: string): { folder: string; named: string; moved: boolean } | undefined {
  const elsewhere = settings.variable === undefined ? undefined : source[settings.variable];
  const moved = elsewhere !== undefined && elsewhere !== "";
  const named = moved ? elsewhere : join(home, settings.folder);
  if (there(named) === undefined) mkdirSync(named, { recursive: true, mode: 0o700 });
  const folder = realPath(named);
  return folder === undefined || !statSync(folder).isDirectory() ? undefined : { folder, named, moved };
}

/** Prepare to run an agent held to one folder. Nothing is started, and nothing needs undoing when it answers no. */
export function holdAgent(request: HoldRequest): HoldAnswer {
  const state = confinement();
  if (!state.available) return { ok: false, why: "not-held" };
  const made: { path: string; neutral: string | undefined }[] = [];
  const release = (): void => {
    for (const { path, neutral } of made.splice(0)) takeAway(path, neutral);
  };
  try {
    const { source, folder, tempDir, caches, strict } = request;
    const { settings } = request.adapter;
    const home = source.HOME ?? homedir();
    const own = settingsFolder(settings, source, home);
    const copy = realPath(folder);
    // A settings folder with the home folder or the copy in it, and so this node's data, would open all of that.
    if (own === undefined || copy === undefined ||
        [home, copy, tempDir, caches].some((path) => isInside(own.folder, realPath(path) ?? path))) return { ok: false, why: "not-held" };

    makeOwnCaches(caches, { home, cacheHome: source.XDG_CACHE_HOME });

    const entry = (name: string): string => join(own.folder, name);
    // The folders of its settings it writes: the whole one, or for an agent that needs less, some inside it.
    const written = settings.within?.map(entry) ?? [own.folder];
    for (const path of written) if (there(path) === undefined) mkdirSync(path, { mode: 0o700 });
    // An empty folder of its own is a mount, which macOS has not got: there it reads what is there.
    const mounts = state.mechanism !== "sandbox-exec";
    const refilled = settings.refilled ?? [];
    const outOfSight = [...settings.outOfSight, ...(mounts ? refilled : [])];
    const decides: AgentSettings["decides"] = [
      ...settings.decides, ...(mounts ? [] : refilled.map((name) => ({ name }))),
      ...(own.moved ? settings.beside.map((name) => ({ name, neutral: "{}\n" })) : []),
    ];
    for (const { name, neutral } of [...decides, ...outOfSight.map((folder) => ({ name: folder, neutral: undefined }))]) {
      if (standInFor(entry(name), neutral)) made.push({ path: entry(name), neutral });
    }
    const kept = [...new Set([...decides.map(({ name }) => name), ...readdirSync(own.folder).filter((name) => !settings.writes.test(name))])]
      // What is outside the folders it writes is read and no more, so it needs nothing of its own to stay as it is.
      .filter((name) => !outOfSight.includes(name) && written.includes(dirname(entry(name))));
    // macOS keeps a link itself, which leaves what it leads to; elsewhere a link can be replaced whatever it leads to.
    const agentWrites = [...written, copy, realPath(tempDir) ?? tempDir];
    const replaceable = (name: string): boolean => state.mechanism !== "sandbox-exec" || changesBehind(entry(name), agentWrites, kept.map(entry));
    const isLink = (name: string): boolean => there(entry(name)) === "link";
    const links = [...kept.filter((name) => isLink(name) && replaceable(name)), ...outOfSight.filter(isLink)];
    if (strict && links.length > 0) {
      release();
      return { ok: false, why: "linked-settings", names: links };
    }
    const fixed = kept.filter((name) => !links.includes(name)).map(entry);
    const before = new Map(fixed.map((path) => [path, identity(path)]));

    const agentSocket = typeof process.getuid === "function" ? [`/run/user/${String(process.getuid())}/gnupg`] : [];
    const scope = createExecutionScope({
      writable: request.mode === "write" ? [copy, ...written] : written,
      readable: request.mode === "write" ? [] : [copy],
      hidden: [
        ...request.hidden, ...SPEAKS_FOR_THE_PERSON.map((name) => join(home, name)), ...agentSocket,
        ...outOfSight.map(entry).filter((path) => there(path) !== "link"),
        ...(settings.hidden ?? []).map(entry).filter((path) => there(path) === "other"),
      ],
      tempDir, caches, git: "read-only", fixed,
    });
    // The folder under the name the agent looks for: that can be a link, and the scope has only what it leads to.
    const byTheirNames = [own.named, ...(own.moved ? [] : settings.beside.map((name) => join(home, name)))];
    return {
      ok: true,
      hold: {
        start(file, args, env) {
          const answer = confineLaunch({ scope, file, args, cwd: copy, env, alsoReadable: [request.executable, ...byTheirNames] });
          if (!answer.ok) return undefined;
          const { file: program, args: words, cwd, env: inside } = answer.launch;
          return { file: program, args: words, options: { cwd, env: inside } };
        },
        release() {
          const replaced = [...before].filter(([path, was]) => was !== undefined && identity(path) !== was).map(([path]) => path.slice(own.folder.length + 1));
          release();
          return replaced;
        },
      },
    };
  } catch {
    // A folder that cannot be read, made or put in a scope. What cannot be held is said, and not started as if it were.
    release();
    return { ok: false, why: "not-held" };
  }
}

/** Whether a held start ended before the program in it ran: the system refused the preparation. */
export function neverRan(exitCode: number | null, heard: boolean): boolean {
  return exitCode === SETUP_FAILED_EXIT && !heard;
}
