import { existsSync, lstatSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

import type { GitMetadata } from "./git-metadata.ts";
import type { HostPaths } from "./host-paths.ts";
import { type ExecutionScope, fixedIn, isInside, realPath, realPathOfIntended } from "./scope.ts";

/**
 * The file system one confined process sees on Linux.
 *
 * It starts empty and gets only what the plan names, each at the path it has on the host, so a path printed by a
 * command means the same thing outside. What is not named is not there: not refused, absent, which is what keeps the
 * *name* of another project from being learned as well as its contents.
 *
 * The plan is data. Bubblewrap and the system's own `unshare` and `mount` both build exactly this.
 */
export interface Mount {
  path: string;
  kind: "bind" | "empty" | "proc" | "devpts";
  /** For a bind: the real path on the host. */
  source?: string;
  writable?: boolean;
  /** The bind is a single file. */
  file?: boolean;
  /** Mount options the host already has here and a user namespace may not lift. */
  keep?: readonly string[];
}

export interface MountPlan {
  /** Parents before children. */
  mounts: Mount[];
  links: { path: string; target: string }[];
  /** The home folder the process sees, when it is a private empty one. */
  privateHome?: string;
}

/** Device files a program may expect. Terminals get their own instance, so another program's is not reachable. */
const DEVICES = ["null", "zero", "full", "random", "urandom", "tty"];
const DEVICE_LINKS = [
  ["fd", "/proc/self/fd"],
  ["stdin", "/proc/self/fd/0"],
  ["stdout", "/proc/self/fd/1"],
  ["stderr", "/proc/self/fd/2"],
  ["ptmx", "pts/ptmx"],
] as const;
/** As many links as the kernel itself follows before it calls a path circular. */
const MAX_LINK_HOPS = 40;

export interface HostMount {
  path: string;
  options: readonly string[];
}

/** The host's mounts, as the kernel lists them for this process. */
export function readHostMounts(text = safeRead("/proc/self/mountinfo")): HostMount[] {
  const unescape = (value: string): string =>
    value.replace(/\\([0-7]{3})/gu, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));
  return text.split("\n").flatMap((line) => {
    const fields = line.split(" ");
    return fields[4] === undefined ? [] : [{ path: unescape(fields[4]), options: (fields[5] ?? "").split(",") }];
  });
}

function safeRead(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** Options that must be repeated when a bind is remounted, or the kernel refuses it. */
function optionsToKeep(mounts: readonly HostMount[], path: string): string[] {
  let deepest: HostMount | undefined;
  for (const mount of mounts) {
    if (isInside(mount.path, path) && (deepest === undefined || mount.path.length >= deepest.path.length)) deepest = mount;
  }
  return (deepest?.options ?? []).filter((option) => option === "noexec");
}

/** Whether there is something at this name. A link counts, wherever it leads. */
function isThere(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The mount a path falls under in the plan, itself excluded. */
function parentMount(mounts: ReadonlyMap<string, Mount>, path: string): Mount | undefined {
  for (let at = dirname(path); ; at = dirname(at)) {
    const found = mounts.get(at);
    if (found !== undefined || dirname(at) === at) return found;
  }
}

/** Whether a folder under this mount has to be made: it is empty, or shows a different folder than its own path. */
function needsFolders(mount: Mount | undefined): boolean {
  return mount === undefined || mount.kind !== "bind" || mount.source !== mount.path;
}

/** What the plan was asked for at one real path, before parents and children are weighed against each other. */
type Rule = "read" | "write" | "hide" | "private" | "fixed";

export function linuxMountPlan(input: {
  scope: ExecutionScope;
  host: HostPaths;
  git: readonly GitMetadata[];
  home: string | undefined;
  mounts?: readonly HostMount[];
}): MountPlan {
  const { scope, host, git } = input;
  const hostMounts = input.mounts ?? readHostMounts();
  const rules = new Map<string, Rule>();
  const links = new Map<string, string>();

  /** Allow a system or tool path under the name it was asked for, with the links on the way so the name still works. */
  const allowTool = (path: string, rule: Rule): void => {
    const real = realPath(path);
    if (real === undefined) return;
    const onTheWay = linksTo(path, real);
    // A link kept in the project itself, as a repository of settings does, can be changed by a command run there.
    if (onTheWay.some((link) => scope.writable.some((folder) => isInside(folder, link.path)))) return;
    for (const link of onTheWay) links.set(link.path, link.target);
    rules.set(real, rule);
  };

  // In rising order of authority: a later rule for the same path replaces an earlier one.
  const home = input.home === undefined ? undefined : realPath(input.home);
  const homeIsProject = home !== undefined && scope.writable.some((folder) => isInside(folder, home));
  const privateHome = home !== undefined && dirname(home) !== home && !homeIsProject ? home : undefined;
  if (input.home !== undefined && privateHome !== undefined) allowTool(input.home, "private");
  for (const path of host.readable) allowTool(path, "read");
  for (const path of host.caches) allowTool(path, "write");
  for (const path of host.hidden.flatMap((entry) => realPath(entry) ?? [])) rules.set(path, "hide");
  for (const path of [...scope.hidden, ...git.flatMap((entry) => entry.hidden)]) rules.set(path, "hide");
  for (const path of [...scope.readable, ...git.flatMap((entry) => entry.pointers)]) rules.set(path, "read");
  for (const path of [...scope.writable, ...git.flatMap((entry) => entry.writable)]) rules.set(path, "write");
  for (const path of fixedIn(scope).filter(isThere)) {
    // A mount lands on what a link leads to, so the link itself could still be replaced by the process.
    if (isLink(path)) throw new Error("a link cannot be kept as it is");
    rules.set(path, "fixed");
  }
  // Something mounted inside a read-only folder is a mount of its own, and has to be made read-only too.
  for (const { path } of hostMounts) {
    if (!rules.has(path) && ["read", "fixed"].includes(nearestRule(rules, path) ?? "")) rules.set(path, "read");
  }

  const mounts = new Map<string, Mount>();
  for (const [path, rule] of [...rules].sort(([left], [right]) => (left < right ? -1 : 1))) {
    const parent = parentMount(mounts, path);
    const shown = parent !== undefined && !needsFolders(parent);
    if (rule === "private") {
      mounts.set(path, { path, kind: "empty", writable: true });
    } else if (rule === "hide") {
      // Outside everything allowed it is absent already, and covering it would only show that it exists.
      if (!shown || !existsSync(path)) continue;
      mounts.set(path, isDirectory(path) ? { path, kind: "empty", writable: true } : { path, kind: "bind", source: "/dev/null", file: true });
    } else {
      const writable = rule === "write";
      if (rule !== "fixed" && shown && (parent.writable === true || !writable) && !hostMounts.some((mount) => mount.path === path)) continue;
      if (!existsSync(path)) continue;
      mounts.set(path, {
        path,
        kind: "bind",
        source: path,
        ...(writable ? { writable } : {}),
        ...(isDirectory(path) ? {} : { file: true }),
        keep: optionsToKeep(hostMounts, path),
      });
    }
  }

  // The kept temp folder is one that commands write to. Where something else has to be mounted below it, the place for it
  // would be made by path in that folder, and a link left there by an earlier command would decide where on the host it
  // is made. So then this process gets an empty one of its own, which nothing has been in.
  const belowTemp = [...mounts.keys(), ...links.keys()].some((path) => path !== "/tmp" && isInside("/tmp", path));
  mounts.set(
    "/tmp",
    belowTemp
      ? { path: "/tmp", kind: "empty", writable: true }
      : { path: "/tmp", kind: "bind", source: scope.tempDir, writable: true, keep: optionsToKeep(hostMounts, scope.tempDir) },
  );
  const belowOtherTemp = [...mounts.keys()].some((path) => isInside("/var/tmp", path));
  if (!belowOtherTemp) links.set("/var/tmp", "/tmp");
  else if (!mounts.has("/var/tmp")) mounts.set("/var/tmp", { path: "/var/tmp", kind: "empty", writable: true });
  mounts.set("/proc", { path: "/proc", kind: "proc" });
  mounts.set("/dev/pts", { path: "/dev/pts", kind: "devpts" });
  mounts.set("/dev/shm", { path: "/dev/shm", kind: "empty", writable: true });
  for (const name of DEVICES) mounts.set(`/dev/${name}`, { path: `/dev/${name}`, kind: "bind", source: `/dev/${name}`, writable: true, file: true });
  for (const [name, target] of DEVICE_LINKS) links.set(`/dev/${name}`, target);

  return {
    mounts: [...mounts.values()].sort((left, right) => (left.path < right.path ? -1 : 1)),
    // A link inside something bound is already there, with the folder it came from.
    links: [...links]
      .filter(([path]) => !mounts.has(path) && needsFolders(parentMount(mounts, path)))
      .map(([path, target]) => ({ path, target }))
      .sort((left, right) => (left.path < right.path ? -1 : 1)),
    ...(privateHome === undefined ? {} : { privateHome }),
  };
}

function nearestRule(rules: ReadonlyMap<string, Rule>, path: string): Rule | undefined {
  for (let at = dirname(path); ; at = dirname(at)) {
    const found = rules.get(at);
    if (found !== undefined || dirname(at) === at) return found;
  }
}

/** Every link followed from a name to the real path it stands for, in order. */
function linksTo(path: string, real: string): { path: string; target: string }[] {
  const found: { path: string; target: string }[] = [];
  for (let name = path; name !== real && found.length < MAX_LINK_HOPS; ) {
    const link = firstLink(name);
    if (link === undefined) break;
    found.push(link);
    name = join(resolve(dirname(link.path), link.target), name.slice(link.path.length));
  }
  return found;
}

/**
 * Whether something kept as it is could still be changed by changing what its name leads to. Keeping a name keeps a link
 * and not what is behind it, so none of the places it passes or ends in may be one the process writes, unless that place
 * is kept as well. A link to something that is not there yet counts by where that would be.
 */
export function changesBehind(name: string, writable: readonly string[], fixed: readonly string[]): boolean {
  const places: string[] = [];
  let at = name;
  for (let hops = 0; hops < MAX_LINK_HOPS; hops += 1) {
    const link = firstLink(at);
    places.push(link?.path ?? realPathOfIntended(at));
    if (link === undefined) break;
    at = join(resolve(dirname(link.path), link.target), at.slice(link.path.length));
  }
  return places.some((place) => writable.some((folder) => isInside(folder, place)) && !fixed.some((path) => isInside(path, place)));
}

/** The first link met while walking down a path, and what it says. */
function firstLink(path: string): { path: string; target: string } | undefined {
  let at = "";
  for (const part of path.split(sep).slice(1)) {
    at = `${at}${sep}${part}`;
    try {
      if (lstatSync(at).isSymbolicLink()) return { path: at, target: readlinkSync(at) };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Whether a real path is there for a process confined by this plan. */
export function planShows(plan: MountPlan, path: string): boolean {
  const mounts = new Map(plan.mounts.map((mount) => [mount.path, mount]));
  const at = mounts.get(path) ?? parentMount(mounts, path);
  if (at !== undefined && !needsFolders(at)) return true;
  // Not shown itself, though it may be a folder on the way to something that is.
  return plan.mounts.some((mount) => isInside(path, mount.path)) || plan.links.some((link) => link.path === path);
}
