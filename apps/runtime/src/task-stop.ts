import type { Instant } from "@clarkcant/contracts";
import type { CancelTaskResult } from "@clarkcant/core";

import { withdrawTaskGrant } from "./delegation.ts";
import type { NodeServices } from "./services.ts";
import { stopTask } from "./task-dispatch.ts";

/**
 * Stop one task the person asked to stop, wherever it runs, whether they pressed a button or said so.
 *
 * One running here is stopped by the dispatcher that holds it; one on another machine by a message to it, sent now. What
 * the task was allowed there ends with it, so no more of its files are fetched from here. `confirmed` is not to be
 * rounded up: while a worker anywhere may still hold the task, it is asked to stop and has not said that it did. A task
 * whose hand-over is known never to have reached the other machine is taken back instead, and stops at once.
 */
export function stopTaskForPerson(
  services: Pick<NodeServices, "runtime" | "conductor" | "taskDispatch" | "peerDelivery">,
  now: () => Instant,
  taskId: string,
): CancelTaskResult {
  const { db, identity } = services.runtime;
  const { newId } = services.conductor;
  const outcome = stopTask({ db, nodeId: identity.nodeId, now, newId }, services.taskDispatch, taskId);
  if (!outcome.ok) return outcome;
  withdrawTaskGrant({ db, identity, now, newId }, taskId);
  if (!outcome.confirmed) services.peerDelivery?.kick();
  return outcome;
}
