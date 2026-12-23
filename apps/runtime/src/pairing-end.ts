import type { Instant } from "@clarkcant/contracts";
import { delegateDelivery, listOpenHandOvers, listOpenTasksFrom, makeOutboxDue, revokePeer, revokePeerAllowance } from "@clarkcant/storage";

import { settleLostResults } from "./delegation-handlers.ts";
import type { NodeServices } from "./services.ts";
import { stopTask } from "./task-dispatch.ts";

/**
 * End the pairing with another machine, from this side.
 *
 * It reaches nothing here from its next request on. What this node's owner allowed it goes too, so a machine paired
 * again later may do only what it is allowed then; and the work it handed over that still goes on is stopped, because
 * nobody would hear what came of it. What it still held for this node is called unknown for the same reason, except a
 * hand-over still on its way out: that one is given up by the outbox, which knows whether it ever left. Answers whether
 * there was a pairing to end.
 */
export function endPairing(services: NodeServices, now: () => Instant, peerNodeId: string): boolean {
  const { db, identity } = services.runtime;
  if (!revokePeer(db, peerNodeId, now())) return false;
  revokePeerAllowance(db, peerNodeId, now());
  for (const { taskId } of listOpenTasksFrom(db, peerNodeId)) {
    const stopped = stopTask({ db, nodeId: identity.nodeId, now, newId: services.conductor.newId }, services.taskDispatch, taskId);
    if (!stopped.ok) process.stderr.write(`pairing: task ${taskId} of a machine no longer paired was not stopped (${stopped.message})\n`);
  }
  for (const { taskId, nodeId } of listOpenHandOvers(db, identity.nodeId)) {
    if (nodeId === peerNodeId && delegateDelivery(db, peerNodeId, taskId) !== "pending") settleLostResults(services, now)({ peerNodeId, taskId, unpaired: true });
  }
  makeOutboxDue(db, peerNodeId);
  services.peerDelivery?.kick();
  return true;
}
