import type { Instant } from "@clarkcant/contracts";
import { listOpenTasksFrom, revokePeer, revokePeerAllowance } from "@clarkcant/storage";

import type { NodeServices } from "./services.ts";
import { stopTask } from "./task-dispatch.ts";

/**
 * End the pairing with another machine, from this side.
 *
 * It reaches nothing here from its next request on. What this node's owner allowed it goes too, so a machine paired
 * again later may do only what it is allowed then; and the work it handed over that still goes on is stopped, because
 * nobody would hear what came of it. Answers whether there was a pairing to end.
 */
export function endPairing(services: Pick<NodeServices, "runtime" | "conductor" | "taskDispatch">, now: () => Instant, peerNodeId: string): boolean {
  const { db, identity } = services.runtime;
  if (!revokePeer(db, peerNodeId, now())) return false;
  revokePeerAllowance(db, peerNodeId, now());
  for (const { taskId } of listOpenTasksFrom(db, peerNodeId)) {
    const stopped = stopTask({ db, nodeId: identity.nodeId, now, newId: services.conductor.newId }, services.taskDispatch, taskId);
    if (!stopped.ok) process.stderr.write(`pairing: task ${taskId} of a machine no longer paired was not stopped (${stopped.message})\n`);
  }
  return true;
}
