import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { CommandIsolation } from "@clarkcant/contracts";
import type { ExecutionReach } from "@clarkcant/core";
import { type Confinement, confinement, createExecutionScope, type ExecutionScope, isInside, realPath } from "@clarkcant/execution-supervisor";
import { listProjects } from "@clarkcant/storage";

import { type OwnedResources, ownedResources } from "./preflight.ts";
import type { NodeServices } from "./services.ts";

/**
 * How far a command, a terminal or a delegated worker's command may go, worked out by the host before it starts.
 *
 * Every surface that runs something asks here and is handed an `ExecutionScope` to start it with. The answer comes from
 * the folder and from what the host knows about it — a checkout, the project index, the person's own folders — and never
 * from the command's text. A folder that is not one project is refused with what to do instead: guessing which of the
 * projects in it was meant, or quietly opening all of them, are both the thing this exists to stop.
 *
 * Reaching further is a separate request (`Widening`), which only the person can grant, for one command.
 */

/** What a started process may touch, or in as many words that nothing holds it. */
export type ProcessScope = ExecutionScope | "unconfined";

/** What a command asks for beyond its own project. Written by a model, so it is a question and never a permission. */
export interface Widening {
  /** Folders this one command may also read. */
  alsoRead?: readonly string[];
  /** Run it with no isolation at all, reaching everything the person can. */
  wholeMachine?: boolean;
}

/**
 * What is true of a command beyond its text and its folder, as the approval card's payload carries it and its digest
 * covers. Absent when there is nothing to add, which is a command that stays inside a project that exists.
 */
export interface CommandTerms {
  alsoRead?: readonly string[];
  wholeMachine?: true;
  /**
   * Not something a command asks for: this machine has no way to keep it inside, and the card says so, so that nobody
   * approves it believing otherwise.
   */
  unisolated?: true;
  /** The folder it runs in is made first. */
  newFolder?: true;
}

export interface CommandReach {
  kind: ExecutionReach;
  terms?: CommandTerms;
  /** What to start it with. Makes the folder when it is a new one, so it is called when the command starts and not before. */
  scope(): ProcessScope;
}

/** This machine's isolation as the contract words it, without the system's own message. */
export function commandIsolation(): CommandIsolation {
  const state = confinement();
  return state.available ? { available: true, mechanism: state.mechanism } : { available: false, gap: state.gap };
}

export type ReachAnswer = { ok: true; reach: CommandReach } | { ok: false; message: string };
export type ScopeAnswer = { ok: true; folder: string; scope: ExecutionScope } | { ok: false; message: string };

/** Where a file search may look. */
export interface SearchPlaces {
  /** Real folders to start in, none of them inside another. */
  folders: readonly string[];
  /** Folders never entered, also when they are inside one of those. */
  hidden: readonly string[];
}

export interface ExecutionScopes {
  /** Whether this machine can keep a process inside its folders, and why not when it cannot. */
  isolation(): Confinement;
  /** The scope of something that starts in this folder: the one project it belongs to. */
  forFolder(cwd: string): ScopeAnswer;
  /** The reach of one command, with whatever it asked for beyond its project. */
  forCommand(input: { cwd: string; widening?: Widening; newFolder?: boolean }): ReachAnswer;
  /** The reach of a command the person approved, worked out again at the moment it runs. */
  forApproved(input: { cwd: string; terms?: CommandTerms }): ReachAnswer;
  /** The reach of a delegated task's command: the folders the host gave the task. */
  forTask(input: { cwd: string; writable: readonly string[]; readable?: readonly string[] }): ReachAnswer;
  /** Where a command that named no folder starts: this one when it is a project, or an empty private folder. */
  startFolder(preferred: string): string;
  /** What must stay out of sight of something held to these folders: this node's own data, and every other known project. */
  hiddenFrom(allowed: readonly string[]): string[];
  /**
   * Where a file search looks: the folders the person authorised and the projects this node knows in them. A home folder
   * or a whole drive is where projects are looked for, and is never a folder to search as such.
   */
  searchable(): SearchPlaces;
}

export interface ExecutionScopesInput {
  /** The folders this node may act in. */
  resources: () => OwnedResources;
  /** The folders the person named themselves. One of these is a scope as it is, whatever it holds. */
  enrolled?: () => readonly string[];
  /** Paths of the projects this node knows. Kept out of each other's sight. */
  projects?: () => readonly string[];
  /** This node's own data, which no command sees. */
  dataDir?: string;
  home?: string;
  isolation?: () => Confinement;
}

/** The folders inside the node's data where work is done on purpose. Everything else there is the node's own. */
const WORK_IN_DATA = ["worktrees", "widget-workspace", "workspace"];
/** Of those, the ones that belong to one author and are a place to start something new in. */
const OPEN_WORK_IN_DATA = ["widget-workspace", "workspace"];

/** Folders that belong to the system. A checkout inside one is still a project; the folder itself is not. */
const SYSTEM_FOLDERS: readonly string[] =
  process.platform === "win32"
    ? ["C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)", "C:\\ProgramData"]
    : process.platform === "darwin"
      ? ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/dev", "/private/etc", "/private/var/db", "/private/var/root", "/opt/homebrew"]
      : ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc", "/boot", "/dev", "/proc", "/sys", "/run", "/var/lib", "/var/log", "/nix", "/snap"];

/** Folders under a home folder that hold settings and sign-ins of other programs, and that the project index never enters. */
const SETTINGS_UNDER_HOME = /^(\..+|Library|AppData)$/u;

const NAME_THE_PROJECT =
  "Nothing was run. Pass the one project folder it is about, or ask the user which project they mean; do not try other folders.";
const ASK_FOR_MORE =
  "If the work really needs more than one project, say which folders in `alsoRead`, or set `wholeMachine`: the user is asked, for that one command.";

/** As many projects as are kept out of each other's sight by name. One past this is still outside every scope. */
const KNOWN_PROJECTS = 2_000;

/** The private temp folders of this process: one per project, so two commands in a project share theirs. */
let tempRoot: string | undefined;

function processTempRoot(): string {
  if (tempRoot !== undefined && existsSync(tempRoot)) return tempRoot;
  const made = realPath(mkdtempSync(join(tmpdir(), "clarkcant-commands-")));
  if (made === undefined) throw new Error("this machine has no usable temporary folder");
  if (tempRoot === undefined) process.once("exit", removeTempFolders);
  tempRoot = made;
  return made;
}

/** Remove what commands left in their private temp folders. Runs when the process exits. */
export function removeTempFolders(): void {
  if (tempRoot === undefined) return;
  try {
    rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    // What is left is in the system's temp folder, which the system clears; exiting must not fail over it.
  }
}

function privateFolder(kind: string, key: string): string {
  const path = join(processTempRoot(), `${kind}-${createHash("sha256").update(key).digest("hex").slice(0, 16)}`);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The nearest folder at or above this one that is a checkout, whichever of a folder or a file its `.git` is. */
function checkoutAbove(folder: string): string | undefined {
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return undefined;
  }
}

/** Whether a folder directly holds a checkout of its own, which makes it a place projects are kept rather than one. */
function holdsCheckouts(folder: string): boolean {
  try {
    return readdirSync(folder, { withFileTypes: true }).some((entry) => entry.isDirectory() && existsSync(join(folder, entry.name, ".git")));
  } catch {
    // A folder that cannot be listed cannot be known to be one project.
    return true;
  }
}

/** Whether one of these folders is above this path. Walks up from the path, because there can be thousands of folders. */
function underAnother(path: string, folders: ReadonlySet<string>): boolean {
  for (let at = path; dirname(at) !== at; at = dirname(at)) if (folders.has(dirname(at))) return true;
  return false;
}

const deepest = (paths: readonly string[]): string | undefined =>
  paths.reduce<string | undefined>((best, path) => (best === undefined || path.length > best.length ? path : best), undefined);

export function createExecutionScopes(input: ExecutionScopesInput): ExecutionScopes {
  const isolation = input.isolation ?? confinement;
  const real = (paths: readonly string[]): string[] => paths.flatMap((path) => (isAbsolute(path) ? (realPath(path) ?? []) : []));
  const home = (): string | undefined => realPath(input.home ?? homedir());
  const dataDir = (): string | undefined => (input.dataDir === undefined ? undefined : realPath(input.dataDir));

  /** Never one project, whatever is in it: a whole file system, the home folder or something above it, the temp folder. */
  const holdsEverything = (folder: string): boolean =>
    dirname(folder) === folder || [home(), realPath(tmpdir())].some((path) => path !== undefined && dirname(path) !== path && isInside(folder, path));

  /** A folder nobody marked as a project, that belongs to the system or to other programs. */
  const belongsElsewhere = (folder: string): boolean => {
    if (dirname(dirname(folder)) === dirname(folder)) return true;
    if (SYSTEM_FOLDERS.some((path) => isInside(path, folder))) return true;
    const from = home();
    return from !== undefined && isInside(from, folder) && relative(from, folder).split(sep).some((part) => SETTINGS_UNDER_HOME.test(part));
  };

  const projects = (): string[] => real(input.projects?.() ?? []);

  /**
   * Whether a path goes through a link that a project holds and that leads out of it.
   *
   * Asked link by link, because the far end can be a perfectly good project of its own: what is wrong is not where the
   * link leads but that a path written as "inside this project" would be taken as a request about another one.
   */
  const leavesItsProject = (path: string): boolean => {
    for (let at = path; dirname(at) !== at; at = dirname(at)) {
      if (!isLink(at)) continue;
      const from = realPath(dirname(at));
      const to = realPath(at);
      if (from === undefined || to === undefined) return true;
      const holders = [checkoutAbove(from), ...projects().filter((project) => isInside(project, from))];
      if (holders.some((holder) => holder !== undefined && !holdsEverything(holder) && !isInside(holder, to))) return true;
    }
    return false;
  };

  /** The one project a real folder belongs to, or why there is not one. The folder itself may be one still to be made. */
  const projectOf = (folder: string): { folder: string } | { why: string } => {
    const roots = real(input.resources().roots);
    const mayUse = (path: string): boolean => roots.some((root) => isInside(root, path));
    if (!mayUse(folder)) return { why: "That folder leads outside the folders this node may work in." };

    const data = dataDir();
    if (data !== undefined && isInside(data, folder)) {
      const place = WORK_IN_DATA.map((name) => join(data, name)).find((path) => isInside(path, folder));
      const checkout = checkoutAbove(folder);
      if (place !== undefined && checkout !== undefined && checkout !== place && isInside(place, checkout)) return { folder: checkout };
      const open = OPEN_WORK_IN_DATA.map((name) => join(data, name)).find((path) => path === place);
      if (open === undefined) return { why: "That folder holds this node's own data, not a project." };
      return { folder: join(open, relative(open, folder).split(sep)[0] ?? "") };
    }

    if (holdsEverything(folder)) return { why: "That is the home folder or a folder above it, not one project." };
    const checkout = checkoutAbove(folder);
    if (checkout !== undefined && mayUse(checkout) && !holdsEverything(checkout)) return { folder: checkout };

    const known = projects();
    const collects = (path: string): boolean => known.some((other) => other !== path && isInside(path, other)) || (isFolder(path) && holdsCheckouts(path));
    const project = deepest(known.filter((path) => isInside(path, folder) && mayUse(path) && !holdsEverything(path) && !collects(path)));
    if (project !== undefined) return { folder: project };
    if (real(input.enrolled?.() ?? []).includes(folder)) return { folder };
    if (belongsElsewhere(folder)) return { why: "That folder belongs to the system or to another program's settings, not to a project." };
    if (collects(folder)) {
      return { why: "That folder holds projects rather than being one. To start a new one there, pass the new folder itself as `cwd` with `newFolder`." };
    }
    return { folder };
  };

  /** Everything known to be somebody's and not part of this scope. */
  const hiddenFrom = (allowed: readonly string[]): string[] => {
    const data = dataDir();
    return [...(data === undefined ? [] : [data]), ...projects().filter((path) => !allowed.some((folder) => isInside(folder, path)))];
  };

  const scopeOf = (writable: readonly string[], readable: readonly string[] = []): ExecutionScope =>
    createExecutionScope({
      writable,
      readable,
      hidden: hiddenFrom([...writable, ...readable]),
      tempDir: privateFolder("temp", JSON.stringify([...writable].sort())),
    });

  /** The project a folder somebody named belongs to, following it to the real one. */
  const locate = (cwd: string, making: boolean): { folder: string } | { why: string } => {
    const named = resolve(cwd);
    const parent = making ? realPath(dirname(named)) : undefined;
    const at = making ? (parent === undefined ? undefined : join(parent, basename(named))) : realPath(named);
    if (at === undefined || !isFolder(parent ?? at)) return { why: "That folder is not there any more." };
    // The private folder this module made for commands that named none.
    if (tempRoot !== undefined && isInside(privateStartFolder(), at)) return { folder: privateStartFolder() };
    if (leavesItsProject(making ? dirname(named) : named)) {
      return { why: "That path goes through a link that leaves its project. Name the folder the link leads to by its own path if that is the one meant." };
    }
    return projectOf(at);
  };

  const forFolder = (cwd: string): ScopeAnswer => {
    const project = locate(cwd, false);
    if ("why" in project) return { ok: false, message: `${project.why} ${NAME_THE_PROJECT} ${ASK_FOR_MORE}` };
    return { ok: true, folder: project.folder, scope: scopeOf([project.folder]) };
  };

  /** The folders a command asks to read as well, as real paths, or which of them it may not ask for. */
  const extraFolders = (paths: readonly string[]): { folders: string[] } | { why: string } => {
    const roots = real(input.resources().roots);
    const data = dataDir();
    const folders: string[] = [];
    for (const path of paths) {
      const at = isAbsolute(path) ? realPath(path) : undefined;
      if (at === undefined || !isFolder(at)) return { why: `\`alsoRead\` needs absolute paths of folders that exist; this is not one: ${path}` };
      if (dirname(at) === at) return { why: "`alsoRead` cannot name a whole drive; use `wholeMachine` if that is what is needed." };
      if (!roots.some((root) => isInside(root, at))) return { why: `This folder is outside the folders this node may work in: ${path}` };
      if (data !== undefined && isInside(data, at)) return { why: `This folder holds the node's own data and is never shown to a command: ${path}` };
      folders.push(at);
    }
    return { folders: [...new Set(folders)] };
  };

  const reachOf = (cwd: string, wanted: Widening & { newFolder?: boolean }): ReachAnswer => {
    const target = resolve(cwd);
    // One that is there by now is an ordinary folder, and is judged as one.
    const making = wanted.newFolder === true && !existsSync(target);
    const starting = (scope: () => ProcessScope) => (): ProcessScope => {
      if (making) mkdirSync(target);
      return scope();
    };
    const terms = (more: CommandTerms): { terms?: CommandTerms } => {
      const all: CommandTerms = { ...more, ...(making ? { newFolder: true } : {}) };
      return Object.keys(all).length === 0 ? {} : { terms: all };
    };
    if (wanted.wholeMachine === true) {
      return { ok: true, reach: { kind: "wider", ...terms({ wholeMachine: true }), scope: starting(() => "unconfined") } };
    }
    const project = locate(target, making);
    if ("why" in project) return { ok: false, message: `${project.why} ${NAME_THE_PROJECT} ${ASK_FOR_MORE}` };
    const extra = extraFolders(wanted.alsoRead ?? []);
    if ("why" in extra) return { ok: false, message: `Nothing was run. ${extra.why}` };
    const asked = extra.folders.length === 0 ? {} : { alsoRead: extra.folders };
    const kind = extra.folders.length > 0 ? "wider" : isolation().available ? "project" : "unisolated";
    // Without isolation nothing would hold it to the folders it named, so the question has to say so.
    if (!isolation().available) {
      return { ok: true, reach: { kind, ...terms({ ...asked, unisolated: true }), scope: starting(() => "unconfined") } };
    }
    return { ok: true, reach: { kind, ...terms(asked), scope: starting(() => scopeOf([project.folder], extra.folders)) } };
  };

  return {
    isolation,
    forFolder,
    forCommand: ({ cwd, widening, newFolder }) => reachOf(cwd, { ...widening, ...(newFolder === undefined ? {} : { newFolder }) }),
    forApproved({ cwd, terms }) {
      const now = reachOf(cwd, terms ?? {});
      // What was approved as isolated is not run any other way. The other direction is fine: it is held to less.
      if (now.ok && now.reach.terms?.unisolated === true && terms?.unisolated !== true) {
        return {
          ok: false,
          message: "This command was approved to run inside its project folder, and this machine can no longer keep it there. Nothing was run; ask again.",
        };
      }
      return now;
    },
    forTask({ cwd, writable, readable = [] }) {
      const folders = real(writable);
      const at = realPath(cwd);
      if (at === undefined || !folders.some((folder) => isInside(folder, at))) return { ok: false, message: "that folder is not inside this task's folders" };
      if (folders.length === 0 || folders.length !== writable.length) return { ok: false, message: "one of this task's folders is not there any more" };
      if (folders.some(holdsEverything)) return { ok: false, message: "this task's folder is the home folder or above it, not a project" };
      if (!isolation().available) return { ok: true, reach: { kind: "unisolated", terms: { unisolated: true }, scope: () => "unconfined" } };
      const shown = real(readable).filter((path) => !holdsEverything(path));
      return { ok: true, reach: { kind: "project", scope: () => scopeOf(folders, shown) } };
    },
    startFolder: (preferred) => (forFolder(preferred).ok ? preferred : privateStartFolder()),
    hiddenFrom: (allowed) => hiddenFrom(real(allowed)),
    searchable() {
      const roots = real(input.resources().roots);
      const data = dataDir();
      const known = projects().filter((path) => roots.some((root) => isInside(root, path)) && !(data !== undefined && isInside(data, path)));
      const own = data === undefined ? [] : real(OPEN_WORK_IN_DATA.map((name) => join(data, name)));
      const places = new Set([...real(input.enrolled?.() ?? []), ...known, ...own].filter((path) => !holdsEverything(path) && isFolder(path)));
      return {
        folders: [...places].filter((path) => !underAnother(path, places)),
        hidden: data === undefined ? [] : [data],
      };
    },
  };
}

/** The folder a command that named none starts in when the node's own working folder is not one project. */
export function privateStartFolder(): string {
  return privateFolder("start", "");
}

/**
 * The folders this node may act in: the configured workspace roots, its own data, the folder it was started from, and the
 * private folder for commands that named none. One of these is where a command may start, not how far it may go.
 */
export function workFoldersOf(services: Pick<NodeServices, "runtime" | "projects">): OwnedResources {
  return ownedResources([...services.projects.roots(), services.runtime.dataDir, process.cwd(), privateStartFolder()]);
}

/** How far a node's commands may go, with everything the node knows about its folders. */
export function executionScopesOf(services: Pick<NodeServices, "runtime" | "projects">): ExecutionScopes {
  return createExecutionScopes({
    resources: () => workFoldersOf(services),
    enrolled: () => services.projects.roots(),
    projects: () => listProjects(services.runtime.db, services.runtime.identity.nodeId, KNOWN_PROJECTS).map((project) => project.path),
    dataDir: services.runtime.dataDir,
  });
}

/** The last part of a folder's path, for a sentence that names it without repeating where it is. */
export function folderName(path: string): string {
  return basename(path) || path;
}
