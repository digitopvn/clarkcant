import { dirname } from "node:path";

import type { Mount, MountPlan } from "./mount-plan.ts";

/**
 * Starting a process inside a mount plan, with the tools a Linux system already has.
 *
 * Two ways to the same result. Bubblewrap is a small program made for this and is used when it is installed. Otherwise
 * util-linux does it: `unshare` gives the process its own user, mount and process namespaces, a short script mounts the
 * plan, and `pivot_root` takes the host's file system away before anything the caller asked for runs.
 *
 * In both, the process keeps the person's own user id, holds no capability, cannot gain one, sees only its own
 * processes, and shares the network.
 */

/** Programs taken from the system's own folders, never from `PATH`, where a project could put its own. */
export interface NamespaceTools {
  unshare: string;
  setpriv: string;
  mount: string;
  umount: string;
  pivotRoot: string;
  mkdir: string;
  ln: string;
  rm: string;
  sh: string;
}

/** Exit code of a launch whose preparation failed. The command did not run. */
export const SETUP_FAILED_EXIT = 125;

/**
 * Where the new file system is put together. It exists on every Linux, holds nothing a process needs, and mounting over
 * it is visible only inside the new namespace, so nothing has to be made on the host or cleaned up after.
 */
const STAGE = "/sys/kernel";
/** Where the host's file system is for the instant between the two, relative to the new root. */
const HOST = ".host";

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** `/etc/fstab` separates fields with blanks and spells a blank inside one as octal. */
function fstabField(value: string): string {
  return value.replace(/[\s\\#]/gu, (char) => `\\${char.charCodeAt(0).toString(8).padStart(3, "0")}`);
}

function parentOf(mounts: readonly Mount[], path: string): Mount | undefined {
  const byPath = new Map(mounts.map((mount) => [mount.path, mount]));
  for (let at = dirname(path); ; at = dirname(at)) {
    const found = byPath.get(at);
    if (found !== undefined || dirname(at) === at) return found;
  }
}

/** A folder shown as itself already has what is below it; anything else starts empty. */
function startsEmpty(mount: Mount | undefined): boolean {
  return mount === undefined || mount.kind !== "bind" || mount.source !== mount.path;
}

function fstabLine(mount: Mount): string {
  const at = fstabField(`${STAGE}${mount.path}`);
  switch (mount.kind) {
    case "proc":
      return `proc ${at} proc nosuid,nodev,noexec 0 0`;
    case "devpts":
      return `devpts ${at} devpts nosuid,noexec,newinstance,ptmxmode=0666,mode=0620 0 0`;
    case "empty":
      return `tmpfs ${at} tmpfs mode=0700,nosuid,nodev 0 0`;
    default: {
      const device = mount.path.startsWith("/dev/");
      const options = [
        mount.file === true ? "bind" : "rbind",
        mount.writable === true ? "rw" : "ro",
        "nosuid",
        ...(device ? [] : ["nodev"]),
        ...(mount.keep ?? []),
      ];
      return `${fstabField(mount.source ?? mount.path)} ${at} none ${options.join(",")} 0 0`;
    }
  }
}

/**
 * What runs first inside, and stays as the parent of everything the command starts.
 *
 * A process namespace ends when its first process does, which is what stops something a command left in the background.
 * It cannot be the command itself: the kernel does not deliver an ordinary stop to a namespace's first process.
 *
 * `$1` is the note to print when the command left files in the home folder, which is private to it and gone afterwards;
 * `$2` names what was there to begin with. Losing a file silently would be worse than the extra line.
 */
const FIRST_PROCESS = [
  'note=$1; known=$2; shift 2',
  '"$@"; code=$?',
  'if [ -n "$note" ]; then for entry in "$HOME"/*; do',
  '  case "$known" in *"/${entry##*/}/"*) ;; *) if [ -e "$entry" ]; then printf "%s %s\\n" "$note" "${entry##*/}" >&2; fi ;; esac',
  "done; fi",
  "exit $code",
].join("\n");

export interface PlannedProcess {
  plan: MountPlan;
  cwd: string;
  file: string;
  args: readonly string[];
  /** Printed with the name of each file the command left in its private home folder. Absent prints nothing. */
  strayFileNote?: string;
}

function firstProcess(sh: string, input: PlannedProcess): string[] {
  const home = input.plan.privateHome;
  const names = new Set<string>();
  if (home !== undefined) {
    for (const { path } of [...input.plan.mounts, ...input.plan.links]) {
      if (path.startsWith(`${home}/`)) names.add(path.slice(home.length + 1).split("/")[0] ?? "");
    }
  }
  const note = home === undefined ? "" : (input.strayFileNote ?? "");
  return [sh, "-c", FIRST_PROCESS, "clark", note, `/${[...names].join("/")}/`, input.file, ...input.args];
}

/** The script that mounts a plan. It runs before the command, in the new namespaces, and stops at the first failure. */
export function namespaceScript(tools: NamespaceTools, plan: MountPlan): string {
  const level = new Map<string, number>();
  for (const mount of plan.mounts) {
    const parent = parentOf(plan.mounts, mount.path);
    level.set(mount.path, (parent === undefined ? 1 : (level.get(parent.path) ?? 1)) + (parent !== undefined && startsEmpty(parent) ? 1 : 0));
  }
  const at = (path: string): string => shellQuote(`${STAGE}${path}`);
  const lines = [
    "set -e",
    `trap 'echo "clark: the isolated file system could not be prepared; nothing ran" >&2; exit ${String(SETUP_FAILED_EXIT)}' EXIT`,
    `${tools.mount} -n -t tmpfs -o mode=0755,nosuid,nodev tmpfs ${STAGE}`,
    `${tools.mkdir} ${STAGE}/${HOST}`,
  ];
  // Links belong to the level of the folder they are made in, which may hold nothing else.
  const levelOfLink = (link: MountPlan["links"][number]): number => {
    const parent = parentOf(plan.mounts, link.path);
    return parent === undefined ? 1 : (level.get(parent.path) ?? 1) + 1;
  };
  const levels = [...new Set([...level.values(), ...plan.links.map(levelOfLink)])].sort((left, right) => left - right);
  for (const current of levels) {
    const mounts = plan.mounts.filter((mount) => level.get(mount.path) === current);
    const links = plan.links.filter((link) => levelOfLink(link) === current);
    const made = mounts.filter((mount) => startsEmpty(parentOf(plan.mounts, mount.path)));
    const folders = new Set([
      ...made.map((mount) => (mount.file === true ? dirname(mount.path) : mount.path)),
      ...links.map((link) => dirname(link.path)),
    ]);
    folders.delete("/");
    if (folders.size > 0) lines.push(`${tools.mkdir} -p ${[...folders].map(at).join(" ")}`);
    for (const mount of made) if (mount.file === true) lines.push(`: > ${at(mount.path)}`);
    for (const link of links) lines.push(`${tools.ln} -s ${shellQuote(link.target)} ${at(link.path)}`);
    if (mounts.length === 0) continue;
    lines.push(
      `printf '%s\\n' ${mounts.map((mount) => shellQuote(fstabLine(mount))).join(" ")} > ${STAGE}/${HOST}/plan`,
      `${tools.mount} -n -a -T ${STAGE}/${HOST}/plan`,
    );
  }
  lines.push(
    `${tools.rm} ${STAGE}/${HOST}/plan`,
    `cd ${STAGE}`,
    `${tools.pivotRoot} . ${HOST}`,
    "cd /",
    `${tools.umount} -l /${HOST}`,
    `${tools.rm} -d /${HOST}`,
    // Nothing outside the plan is writable, so a file written there fails instead of vanishing with the namespace.
    `${tools.mount} -n -o remount,bind,ro,nosuid,nodev tmpfs /`,
    'cd "$1"',
    "shift",
    "trap - EXIT",
    `exec ${tools.setpriv} --bounding-set=-all --inh-caps=-all --ambient-caps=-all --no-new-privs -- "$@"`,
  );
  return lines.join("\n");
}

export function namespaceLaunch(tools: NamespaceTools, input: PlannedProcess): { file: string; args: string[] } {
  return {
    file: tools.unshare,
    args: [
      "--user",
      "--map-current-user",
      "--keep-caps",
      "--mount",
      "--pid",
      "--ipc",
      "--fork",
      "--mount-proc",
      "--",
      tools.sh,
      "-c",
      namespaceScript(tools, input.plan),
      "clark",
      input.cwd,
      ...firstProcess(tools.sh, input),
    ],
  };
}

export function bubblewrapLaunch(bwrap: string, sh: string, input: PlannedProcess): { file: string; args: string[] } {
  // Bubblewrap's own first process would wait for whatever a command left in the background; this one ends it.
  const args = ["--unshare-user", "--unshare-pid", "--as-pid-1", "--unshare-ipc", "--cap-drop", "ALL"];
  // Bubblewrap makes the usual devices itself, with a terminal folder of its own.
  const own = (path: string): boolean => path === "/dev" || path.startsWith("/dev/");
  const steps = [
    ...input.plan.mounts.filter((mount) => !own(mount.path)).map((mount) => ({ path: mount.path, args: bubblewrapMount(mount) })),
    ...input.plan.links.filter((link) => !own(link.path)).map((link) => ({ path: link.path, args: ["--symlink", link.target, link.path] })),
  ].sort((left, right) => (left.path < right.path ? -1 : 1));
  for (const step of steps) args.push(...step.args);
  args.push("--dev", "/dev", "--remount-ro", "/", "--chdir", input.cwd, "--", ...firstProcess(sh, input));
  return { file: bwrap, args };
}

function bubblewrapMount(mount: Mount): string[] {
  switch (mount.kind) {
    case "proc":
      return ["--proc", mount.path];
    case "devpts":
      return [];
    case "empty":
      return ["--perms", "0700", "--tmpfs", mount.path];
    default:
      return [mount.writable === true ? "--bind" : "--ro-bind", mount.source ?? mount.path, mount.path];
  }
}
