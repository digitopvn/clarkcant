import { isTerminal, type Instant } from "@clarkcant/contracts";
import { findManagedWorktrees, pinnedCheckoutLocation, removeEmptyTaskFolder, removeManagedWorktree, type FoundWorktree } from "@clarkcant/project-work";
import { effectsForTask, getTask, messageById } from "@clarkcant/storage";

import { sweepCopyCaches } from "./coding-agents/copy-caches.ts";
import { codingAgentOf, isCodingAgentTask, validCodingAgentTask } from "./coding-agents/task-scope.ts";
import { ownerHostText } from "./host-text.ts";
import { quotedWork } from "./machine-names.ts";
import { draftLocationMessageId, readmeUndoId } from "./readme-review.ts";
import { recordNodeNotice } from "./notices.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";
import { isSymbolEditTask, validSymbolEdit } from "./symbol-edit-scope.ts";
import { hasDraftLocation, reportPinnedLocation } from "./task-reporting.ts";

/**
 * What a crash left in the node's worktree folder, tidied at boot.
 *
 * A task's worktree is taken away when the task settles, but a node that stopped mid-run never got there. On the next
 * boot, a worktree whose task has finished and that holds nothing uncommitted is removed, exactly as the dispatcher
 * would have removed it. One with uncommitted changes is kept, because those changes exist nowhere else, and the person
 * is told where it is, in the task's own conversation (the inbox keeps a pointer to it). A worktree whose task is still open — running, parked, or called uncertain by recovery — is left
 * for that task to continue in. No branch is ever touched: what a task committed stays in the repository either way.
 */

export interface WorktreeSweep {
  removed: string[];
  kept: { taskId: string; path: string; branch: string }[];
}

export async function sweepTaskWorktrees(
  services: Pick<NodeServices, "runtime" | "conductor" | "search" | "projects" | "codingAgents">,
  input: { worktreesDir: string; now?: () => Instant },
): Promise<WorktreeSweep> {
  const now = input.now ?? ((): Instant => new Date().toISOString() as Instant);
  const sweep: WorktreeSweep = { removed: [], kept: [] };
  // A task that changed several repositories has a worktree of each; what it leaves is said once, for all of them.
  const keptByTask = new Map<string, { task: NonNullable<ReturnType<typeof getTask>>; worktrees: FoundWorktree[] }>();
  for (const worktree of await findManagedWorktrees({ worktreesDir: input.worktreesDir })) {
    const task = getTask(services.runtime.db, worktree.taskId);
    if (task === undefined) continue;
    const agentWork = codingAgentOf(task);
    // What a coding agent wrote, and what it may be asked to go on from, is only in its copy: kept like an edit's.
    if (isCodingAgentTask(task) && agentWork?.review === undefined) {
      const resource = task.resources?.[0];
      if (agentWork === undefined || resource?.kind !== "repository" || (!isTerminal(task.state) && task.state !== "uncertain") ||
          !validCodingAgentTask(services.conductor, services.projects, services.runtime.identity.ownerPrincipalId, task)) continue;
      const location = pinnedCheckoutLocation({
        taskId: task.taskId, worktreesDir: input.worktreesDir, repoPath: resource.path, pinnedBranch: agentWork.pinnedBranch, freshAt: agentWork.head,
      });
      if (location?.path === worktree.path && location.branch === worktree.branch) {
        sweep.kept.push({ taskId: task.taskId, ...location });
        reportPinnedLocation(services, { taskId: task.taskId, conversationId: task.conversationId, ...location });
      }
      continue;
    }
    if (isSymbolEditTask(task)) {
      if (task.origin?.kind !== "interactive" || !task.origin.symbolEdit) continue;
      if (!isTerminal(task.state) && task.state !== "uncertain") continue;
      // A clean Git status can hide physical changes. This copy stays available for review.
      const resource = task.resources?.[0];
      if (resource?.kind !== "repository" ||
          !validSymbolEdit(services.conductor, services.projects, services.runtime.identity.ownerPrincipalId, task)) continue;
      const { pinnedBranch, head } = task.origin.symbolEdit;
      const location = pinnedCheckoutLocation({
        taskId: task.taskId, worktreesDir: input.worktreesDir, repoPath: resource.path, pinnedBranch, freshAt: head,
      });
      if (location?.path === worktree.path && location.branch === worktree.branch) {
        sweep.kept.push({ taskId: task.taskId, ...location });
        reportPinnedLocation(services, { taskId: task.taskId, conversationId: task.conversationId, ...location });
      }
      continue;
    }
    // An interrupted review wrote nothing, so its copy goes like a finished one's.
    if (!isTerminal(task.state) && !(agentWork !== undefined && task.state === "uncertain")) continue;
    if (!worktree.dirty) {
      // An interrupted reverse patch can leave an apparently clean checkout pending reconciliation.
      if (task.origin?.kind === "interactive" && task.origin.readmeImages) {
        const undo = getTask(services.runtime.db, readmeUndoId(task.taskId));
        if (undo && (!isTerminal(undo.state) || effectsForTask(services.runtime.db, undo.taskId)
          .some(({ state }) => state === "submitted" || state === "unknown"))) continue;
      }
      const removed = await removeManagedWorktree({ repoPath: worktree.repoPath, path: worktree.path });
      if (removed.removed) {
        sweep.removed.push(worktree.path);
        await removeEmptyTaskFolder({ worktreesDir: input.worktreesDir, taskId: worktree.taskId });
        continue;
      }
    }
    sweep.kept.push({ taskId: task.taskId, path: worktree.path, branch: worktree.branch });
    // Only the checkout already reported with the draft is expected. Keep any other recovery visible.
    if (task.state === "succeeded" && task.origin?.kind === "interactive" && task.origin.readmeImages &&
      hasDraftLocation(messageById(services.runtime.db, task.conversationId, draftLocationMessageId(task.taskId)), worktree)) continue;
    const entry = keptByTask.get(task.taskId) ?? { task, worktrees: [] };
    entry.worktrees.push(worktree);
    keptByTask.set(task.taskId, entry);
  }
  await sweepCopyCaches(input.worktreesDir);
  const say = ownerHostText(services.runtime).tasks;
  for (const { task, worktrees } of keptByTask.values()) {
    // Once per task, however many boots find it: the inbox notice is the record that it was said, so a restart that
    // finds the same worktrees again says nothing new. The paths go in the conversation; the inbox does not keep paths.
    let firstTime = true;
    try {
      firstTime = recordNodeNotice(services, {
        sourceKind: "worker",
        category: "alert",
        severity: "warning",
        title: say.worktreeKeptNoticeTitle,
        body: say.worktreeKeptNoticeBody(quotedWork(task.goal)),
        conversationId: task.conversationId,
        subject: { kind: "task", taskId: task.taskId, conversationId: task.conversationId },
        dedupKey: `worktree-kept:${task.taskId}`,
        at: now(),
      }).created;
    } catch (cause) {
      process.stderr.write(`worktree sweep: could not record a notice (${cause instanceof Error ? cause.message : String(cause)})\n`);
    }
    if (!firstTime) continue;
    try {
      appendHostReply(services, {
        conversationId: task.conversationId,
        text: say.worktreeKept(quotedWork(task.goal), worktrees),
        at: now(),
      });
    } catch (cause) {
      // One conversation that cannot be written to does not stop the rest of the sweep.
      process.stderr.write(`worktree sweep: could not write to conversation ${task.conversationId} (${cause instanceof Error ? cause.message : String(cause)})\n`);
    }
  }
  return sweep;
}
