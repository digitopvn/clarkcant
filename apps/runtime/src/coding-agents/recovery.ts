import type { AppIntentLocale } from "@clarkcant/contracts";
import { releaseLease, type CoordinationDeps } from "@clarkcant/core";
import { abandonCodingAgentRuns, allRows, codingAgentRunForTask, getTask, unfinishedWorkRuns, type WorkRunRecord } from "@clarkcant/storage";

import { isSameProcess, signalTree } from "../process-tree.ts";
import { codingAgentOf } from "./task-scope.ts";
import { agentTexts } from "./texts.ts";

/**
 * What a boot does with the coding agent runs an earlier process of this node left open.
 *
 * Nobody heard how they ended, so each is written down as unknown and none is started again: the person chooses
 * between going back to the agent's session and starting from the files. A working copy is freed for that only once
 * the process that had it is known to be gone, so a second agent never lands beside one that outlived the node.
 */
export function recoverCodingAgentRuns(
  deps: CoordinationDeps & { nodeBootId: string; machineBootId: string | undefined },
  seams: { isGone?: (run: WorkRunRecord, machineBootId: string | undefined) => boolean } = {},
): number {
  const { db, nodeId } = deps;
  const open = allRows<{ task_id: string; run_id: string }>(
    db, "SELECT task_id, run_id FROM coding_agent_runs WHERE node_id = ? AND ended_at IS NULL", nodeId,
  );
  if (open.length === 0) return 0;
  const recorded = new Map(unfinishedWorkRuns(db, nodeId, deps.nodeBootId).map((run) => [run.workId, run]));
  for (const { task_id, run_id } of open) {
    const leftover = recorded.get(task_id);
    // Without a recorded process there is nothing to prove gone; the lease then ends on its own time.
    if (leftover === undefined || !(seams.isGone ?? endLeftover)(leftover, deps.machineBootId)) continue;
    for (const { lease_id } of allRows<{ lease_id: string }>(
      db, "SELECT lease_id FROM leases WHERE holder_run_id = ? AND released_at IS NULL", run_id,
    )) releaseLease(deps, lease_id as Parameters<typeof releaseLease>[1]);
  }
  return abandonCodingAgentRuns(db, nodeId, deps.now());
}

/** Whether the run's process and everything in its group is gone, after ending one proven to be ours. */
function endLeftover(run: WorkRunRecord, machineBootId: string | undefined): boolean {
  const { pid, pgid, procStartTime } = run;
  if (pid === undefined) return false;
  if (machineBootId !== undefined && run.machineBootId !== undefined && run.machineBootId !== machineBootId) return true;
  if (machineBootId !== undefined && run.machineBootId === machineBootId && pgid === pid && procStartTime !== undefined &&
      isSameProcess(pid, procStartTime)) return signalTree(pid, "SIGKILL");
  try {
    // Asks whether anything has that id, without signalling it. Only "nobody" is proof: an id in use may be anyone's.
    process.kill(process.platform === "win32" ? pid : -pid, 0);
    return false;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** What the conversation is told about work an agent was interrupted in, or undefined when the ordinary words fit. */
export function interruptedAgentText(db: CoordinationDeps["db"], locale: AppIntentLocale, taskId: string, goal: string): string | undefined {
  const task = getTask(db, taskId);
  // A review left nothing to go on from; asking for it again is all there is to say.
  if (task === undefined || codingAgentOf(task)?.review !== undefined) return undefined;
  const run = codingAgentRunForTask(db, taskId);
  return run && agentTexts(locale).interrupted(goal, run.runtimeName, run.nativeSessionId !== undefined);
}
