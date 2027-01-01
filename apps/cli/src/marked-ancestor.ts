import { readFileSync } from "node:fs";

import { AGENT_SHELL_VARIABLE } from "@clarkcant/contracts";

/**
 * Whether any process above this one was started with the node's mark (`AGENT_SHELL_VARIABLE`).
 *
 * `env -u` and a script can drop the mark from the CLI's own environment, but not from the shell the node started. Linux
 * only, where `/proc` shows it; elsewhere the CLI has its own environment to go by. A process that detaches itself from
 * that shell is not found, and could as well read the node's token.
 */
export function hasMarkedAncestor(parent: number = process.ppid): boolean {
  if (process.platform !== "linux") return false;
  for (let pid = parent; pid > 1; ) {
    try {
      if (readFileSync(`/proc/${String(pid)}/environ`, "utf8").split("\0").some((entry) => entry.startsWith(`${AGENT_SHELL_VARIABLE}=`))) {
        return true;
      }
    } catch {
      // Another account's process: its parents may still be readable.
    }
    try {
      // The name in brackets may hold spaces and brackets, so the fields are read from after the last one.
      const stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
      pid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    } catch {
      return false;
    }
  }
  return false;
}
