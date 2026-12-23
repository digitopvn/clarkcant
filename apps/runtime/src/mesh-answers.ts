import {
  type Instant,
  type PeerSceneItemStatus,
  type PeerTaskReport,
  type SceneItemWorkStatus,
  type TaskState,
  MESH_ROUTING_VERSION,
  delegationResultSchema,
  sceneItemSchema,
} from "@clarkcant/contracts";
import { type Database, getTask, listHomeTaskRoutes, storedOutboundResult, storedSceneItem } from "@clarkcant/storage";

import { taskEffectCounts } from "./delegation.ts";

/**
 * What this node tells a paired one that asks: what became of a task it handed over, and how the work it runs for an
 * item of this node's workspace stands.
 *
 * Each question is answered only about work the asking node is a party to. Anything else — a task another node handed
 * over, an item whose work runs elsewhere, an id that never existed — gets the same `known: false`, so asking tells a
 * node nothing it did not already have a part in.
 */

export interface MeshAnswerDeps {
  db: Database;
  nodeId: string;
  now: () => Instant;
}

/** What became of a task that peer handed over, by the id it was handed over under. */
export function taskReportFor(deps: MeshAnswerDeps, peerNodeId: string, taskId: string): PeerTaskReport {
  const base = { v: MESH_ROUTING_VERSION, answeredAt: deps.now() } as const;
  const task = getTask(deps.db, taskId);
  const answer = storedAnswer(deps.db, peerNodeId, taskId);
  if (task?.origin?.kind !== "delegated" || task.origin.peerNodeId !== peerNodeId) {
    // Refused before it became a task here: the refusal is the whole of what happened.
    return answer === undefined || task !== undefined
      ? { ...base, known: false }
      : { ...base, known: true, state: answer.outcome, ran: answer.ran, message: answer.message };
  }
  const settled = answer !== undefined && (task.state === "succeeded" || task.state === "failed" || task.state === "cancelled" || task.state === "uncertain");
  return {
    ...base,
    known: true,
    state: task.state,
    ...(settled ? { ran: answer.ran, message: answer.message } : {}),
    effects: taskEffectCounts(deps.db, taskId),
    updatedAt: task.updatedAt,
  };
}

/** The last answer this node queued for that peer about a task, whether or not it arrived. */
function storedAnswer(db: Database, peerNodeId: string, taskId: string) {
  const payload = storedOutboundResult(db, peerNodeId, taskId);
  const read = delegationResultSchema.safeParse(payload);
  if (!read.success) return undefined;
  return { outcome: read.data.outcome, message: read.data.evidence.message, ran: read.data.evidence.ran };
}

const WORK_STATUS: Record<TaskState, SceneItemWorkStatus> = {
  queued: "waiting",
  resolving: "waiting",
  waiting_input: "waiting",
  waiting_capability: "waiting",
  waiting_approval: "waiting",
  dispatched: "running",
  running: "running",
  pause_requested: "running",
  paused: "waiting",
  cancel_requested: "running",
  verifying: "running",
  uncertain: "uncertain",
  reconciling: "uncertain",
  succeeded: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
};

/**
 * How the work the asking peer runs for one item of this node's workspace stands.
 *
 * The item shows a task handed to that peer, or that peer's task was started from the item. Nothing of the scene goes
 * with the answer: not the item's title, place or what else it holds.
 */
export function sceneItemStatusFor(deps: MeshAnswerDeps, peerNodeId: string, itemId: string): PeerSceneItemStatus {
  const base = { v: MESH_ROUTING_VERSION, answeredAt: deps.now() } as const;
  const stored = storedSceneItem(deps.db, { homeNodeId: deps.nodeId, itemId });
  if (stored === undefined) return { ...base, known: false };
  const item = sceneItemSchema.safeParse(stored.document);
  const shown = item.success && item.data.target.kind === "task" && item.data.target.nodeId === deps.nodeId ? getTask(deps.db, item.data.target.taskId) : undefined;
  const started = listHomeTaskRoutes(deps.db, { nodeId: peerNodeId }).find((route) => route.document.sceneItemId === itemId);
  const task = shown?.executionNodeId === peerNodeId ? shown : started === undefined ? undefined : getTask(deps.db, started.taskId);
  if (task === undefined || task.executionNodeId !== peerNodeId) return { ...base, known: false };
  return { ...base, known: true, status: WORK_STATUS[task.state], onScene: stored.onScene, updatedAt: task.updatedAt };
}
