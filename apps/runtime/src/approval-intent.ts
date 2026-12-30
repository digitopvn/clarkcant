import type { TaskRecord } from "@clarkcant/contracts";
import { revalidateContinuation } from "@clarkcant/core";
import { type Database, getPersistentIntent, oneRow } from "@clarkcant/storage";

/**
 * What a task approval was given for, so a yes cannot carry work whose goal has moved since.
 *
 * A task's own goal is fixed, but the standing request behind an automation's task is not: it can be edited, paused or
 * removed while the card waits or while the allowed task waits its turn. The goal is kept with the approval, and the
 * approval stops counting once the goal it was given for is no longer the goal.
 */
function goalBehind(db: Database, task: Pick<TaskRecord, "goal" | "origin">): string {
  if (task.origin?.kind !== "persistent") return task.goal;
  const intent = getPersistentIntent(db, task.origin.intentId);
  // Paused or removed asks for nothing now. An intent this node never held (a peer's) reads the same both times.
  return intent?.state === "active" && intent.do.kind === "task" ? intent.do.goal : "";
}

export function recordApprovalGoal(db: Database, approvalId: string, task: Pick<TaskRecord, "goal" | "origin">): void {
  db.prepare("INSERT OR REPLACE INTO approval_intents (approval_id, goal) VALUES (?, ?)").run(approvalId, goalBehind(db, task));
}

/** Whether the work behind this approval is still what it was. An approval with nothing recorded is older than this. */
export function approvalStillMeant(db: Database, approvalId: string, task: Pick<TaskRecord, "taskId" | "goal" | "origin">): boolean {
  const asked = oneRow<{ goal: string }>(db, "SELECT goal FROM approval_intents WHERE approval_id = ?", approvalId);
  if (asked === undefined) return true;
  return revalidateContinuation({
    taskId: task.taskId,
    originalGoal: asked.goal,
    currentGoal: goalBehind(db, task),
    approvalIds: [approvalId],
  }).resume;
}
