import type { ChildProcess } from "node:child_process";

import { type ProcessRow, readProcesses, signalGroups, treeOf } from "../process-table.ts";
import { STOP_GRACE_MS, stopTree } from "../process-tree.ts";
import type { AgentSession } from "./protocol.ts";

/**
 * Ending an agent together with what it started.
 *
 * An agent runs its commands in sessions of their own, so that it can end one without ending itself, and a signal to
 * the agent's group goes past them. Three things reach them. The agent is asked first, where its protocol has a way to
 * ask, because it alone knows all of what it started. What can be traced to it is noted before anything is signalled,
 * because the trace is lost once the agent has gone. And where the system holds the agent, that hold ends with it.
 *
 * What is left is a command whose own parent had already gone when the stop came, on a machine with no hold and from an
 * agent that did not answer: nothing ties it to the agent any more.
 */

/** How long the agent gets to end its own turn. A stop is a person's decision, so an agent that is busy does not delay it. */
const INTERRUPT_MS = 1_000;
const LOOK_AGAIN_MS = 200;

export async function stopAgentProcess(child: ChildProcess, session: Pick<AgentSession, "interrupt">): Promise<void> {
  const { pid } = child;
  const noted = new Map<number, ProcessRow>();
  /** What is running now of everything seen so far. */
  const look = (): ProcessRow[] => {
    if (pid === undefined) return [];
    const rows = readProcesses();
    // Until it has been collected its id cannot be another's.
    const agent = hasExited(child) ? [] : rows.filter((row) => row.pid === pid);
    const found = treeOf(rows, [...noted.values(), ...agent]);
    for (const row of found) noted.set(row.pid, row);
    return found;
  };

  look();
  const interrupted = hasExited(child) ? undefined : session.interrupt?.().catch(() => undefined);
  if (interrupted !== undefined) await within(INTERRUPT_MS, interrupted);
  signalGroups(look().filter(({ pgid }) => pgid !== pid), "SIGTERM");
  const deadline = Date.now() + STOP_GRACE_MS;
  await stopTree(child);
  let left = look();
  while (left.length > 0 && Date.now() < deadline) {
    await within(LOOK_AGAIN_MS);
    left = look();
  }
  signalGroups(left, "SIGKILL");
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/** Wait for `work`, or for this long. Not a reason for the process to stay alive. */
function within(ms: number, work?: Promise<unknown>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
    void work?.then(() => { clearTimeout(timer); resolve(); });
  });
}
