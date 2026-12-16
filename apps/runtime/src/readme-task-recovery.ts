import { applyTaskEvent, settleDispatchedTask } from "@clarkcant/core";
import { allRows, effectsForTask, getTask } from "@clarkcant/storage";

import { readmeTaskId } from "./readme-images-tool.ts";
import { readmeUndoId, recordedDraft, verifiedReadmeRun } from "./readme-review.ts";
import type { NodeServices } from "./services.ts";
import { taskDispatchReports } from "./task-reporting.ts";

/** Run before generic interruption. The host writes its effect before touching Git, then commits
 * its confirmed result and exact run together. A restart may settle those facts, never run Git. */
export function recoverReadmeTasks(services: NodeServices) {
  const { conductor, runtime: { db, identity: { nodeId, ownerPrincipalId } } } = services;
  const rows = allRows<{ task_id: string }>(db,
    `SELECT task_id FROM tasks WHERE home_node_id = ? AND (execution_node_id IS NULL OR execution_node_id = ?)
     AND state IN ('queued', 'resolving', 'dispatched', 'running', 'verifying', 'cancel_requested')
     AND origin IS NOT NULL`, nodeId, nodeId);
  const { onSettled } = taskDispatchReports(services);
  for (const { task_id: taskId } of rows) {
    try {
      const task = getTask(db, taskId);
      const origin = task?.origin;
      if (!task || origin?.kind !== "interactive" || origin.principalId !== ownerPrincipalId ||
        origin.turnOrigin !== "person" || origin.sites || origin.websiteCapture) continue;
      const { conversationId, state } = task;
      const { readmeImages: create, readmeUndo: undo } = origin;
      if (create ? undo || readmeTaskId(nodeId, ownerPrincipalId, conversationId, create.messageId) !== taskId
        : !undo || readmeUndoId(undo.taskId) !== taskId) continue;
      const [effect, other] = effectsForTask(db, taskId);
      if (other) continue;
      if (!effect || effect.state === "failed") {
        // Neither admission nor a restart may consume a second execution of this one-shot request.
        if (state === "queued" && !applyTaskEvent(conductor, taskId, "resolve.start").ok) continue;
        if (state === "queued" || state === "resolving") {
          if (!applyTaskEvent(conductor, taskId, "resolve.failed").ok) continue;
        } else if (state === "dispatched" || state === "cancel_requested") {
          if (state === "dispatched" && !applyTaskEvent(conductor, taskId, "cancel.requested").ok) continue;
          if (!applyTaskEvent(conductor, taskId, "cancel.confirmed").ok) continue;
        } else {
          if (state === "running" && !applyTaskEvent(conductor, taskId, "run.verifying").ok) continue;
          if (!applyTaskEvent(conductor, taskId, "verify.failed").ok) continue;
        }
        onSettled({
          taskId, conversationId, outcome: state === "dispatched" || state === "cancel_requested" ? "cancelled" : "failed",
          message: "The interrupted README operation did not complete.", ran: !!effect,
          reason: { code: effect ? "stopped-during-run" : "stopped-before-start" },
        });
        continue;
      }
      if (effect.state !== "confirmed" || (state !== "running" && state !== "verifying") || task.executionNodeId !== nodeId) continue;
      const draft = undo && recordedDraft(conductor, ownerPrincipalId, undo.taskId, conversationId);
      if (undo && (!draft || draft.binding.digest !== undo.digest || draft.binding.runId !== undo.runId ||
        draft.binding.taskRevision !== undo.taskRevision)) continue;
      const request = create ?? draft?.request;
      const proof = request && verifiedReadmeRun(conductor, taskId, request);
      // Undo points to the reviewed diff. Its own verified run describes the checkout after reversal.
      if (!proof || (undo && proof.digest === undo.digest) ||
        proof.run.taskRevision + (state === "verifying" ? 1 : 0) !== task.revision) continue;
      const outcome = settleDispatchedTask(conductor, taskId, {
        kind: "file-diff", summary: proof.effect.reconciliationEvidence ?? task.goal, verified: true,
      });
      onSettled({ ...outcome, conversationId, ran: true });
    } catch {
      // A missing proof or unreadable row must not stop the ordinary interruption and effect pass.
    }
  }
}
