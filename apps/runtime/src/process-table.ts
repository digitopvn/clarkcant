import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

import { readProcStartTime } from "./process-tree.ts";

/**
 * Which processes are running, who started each, and when.
 *
 * A signal to a process group reaches what stayed in that group. A command started in a session of its own did not, and
 * where nothing holds it (`confineLaunch` does, on Linux) only its parent still says whose it is. That lasts as long as
 * the parent: once it has gone the system hands the command to its first process, so the table is read before the kill.
 *
 * Read in one go, without giving the event loop a turn between looking and signalling. Linux keeps it in `/proc`;
 * macOS and the other systems answer through `ps`. Windows is not read here: `taskkill /T` walks the tree itself.
 */

export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  /** When it started, as the system says it. The same pid with another start is another process. */
  readonly startedAt: string;
}

/** What names a process for certain: its id is given to another one once it has gone, its start with it is not. */
export type ProcessIdentity = Pick<ProcessRow, "pid" | "startedAt">;

const PS_MS = 1_000;

export function readProcesses(platform: NodeJS.Platform = process.platform): ProcessRow[] {
  if (platform === "win32") return [];
  if (platform !== "linux") return processRows(ps(["-ax"]));
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    if (!/^\d+$/u.test(name)) return [];
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const startedAt = readProcStartTime(Number(name), () => stat);
      const [state, ppid, pgid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      // One that has ended and is waiting to be collected is not running.
      if (startedAt === undefined || state === "Z" || state === "X") return [];
      return [{ pid: Number(name), ppid: Number(ppid), pgid: Number(pgid), startedAt }];
    } catch {
      // It ended while the table was being read.
      return [];
    }
  });
}

/** When a process started, in the words `readProcesses` uses here. Undefined when it is not running. */
export function processStartedAt(pid: number, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform === "win32") return undefined;
  if (platform === "linux") return readProcStartTime(pid);
  return processRows(ps(["-p", String(pid)])).find((row) => row.pid === pid)?.startedAt;
}

/**
 * The start is a date rather than a count since boot, so it also tells a process from one after a restart of the
 * machine. Asked for in one language and one time zone, or the same moment would read differently the next time.
 */
function ps(which: readonly string[]): string {
  const { stdout } = spawnSync("/bin/ps", [...which, "-o", "pid=,ppid=,pgid=,stat=,lstart="], {
    encoding: "utf8", timeout: PS_MS, maxBuffer: 8 * 1024 * 1024, env: { LC_ALL: "C", TZ: "UTC0" },
  });
  return typeof stdout === "string" ? stdout : "";
}

export function processRows(output: string): ProcessRow[] {
  return output.split("\n").flatMap((line) => {
    const [, pid, ppid, pgid, state = "", started = ""] = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/u.exec(line) ?? [];
    if (pid === undefined || state.startsWith("Z")) return [];
    return [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), startedAt: started.replace(/\s+/gu, " ") }];
  });
}

/**
 * Those of `roots` that are still running, everything they started that can still be traced to them, and what shares a
 * group with any of it: a group belongs to one session, so nobody else's process can be in one of theirs. Nothing in
 * this process's own group, which none of its agents is in.
 */
export function treeOf(rows: readonly ProcessRow[], roots: readonly ProcessIdentity[]): ProcessRow[] {
  const mine = rows.find((row) => row.pid === process.pid)?.pgid;
  const pids = new Set<number>();
  const groups = new Set<number>();
  const found: ProcessRow[] = [];
  const isRoot = (row: ProcessRow): boolean => roots.some(({ pid, startedAt }) => pid === row.pid && startedAt === row.startedAt);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) {
      if (row.pid <= 1 || row.pgid <= 1 || row.pgid === mine || pids.has(row.pid)) continue;
      if (!pids.has(row.ppid) && !groups.has(row.pgid) && !isRoot(row)) continue;
      pids.add(row.pid);
      groups.add(row.pgid);
      found.push(row);
      grew = true;
    }
  }
  return found;
}

/** Signal each group these processes are in, once. Only for what `treeOf` has just found. */
export function signalGroups(rows: readonly ProcessRow[], signal: NodeJS.Signals): void {
  for (const pgid of new Set(rows.map((row) => row.pgid))) {
    try {
      process.kill(-pgid, signal);
    } catch {
      // It ended first.
    }
  }
}
