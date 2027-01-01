import type { ChildProcess } from "node:child_process";

import {
  codingAgentPostureSchema, narrowerCodingAgentPosture, runIdSchema, taskIdSchema,
  type CodingAgentPosture, type EffectCategory, type MessageBlock, type TaskRecord,
} from "@clarkcant/contracts";
import {
  acquireLease, applyTaskEvent, decideExecution, executionIntentOf, getCapability, readExecutionPolicy, recordEffectExecution,
  releaseLease, requestApproval, runDispatchedTask, turnOriginOfIntent, type PolicyDecision,
} from "@clarkcant/core";
import {
  CONTROLLED_CODE_TASK, ensureManagedWorktree, foreignOwner, inspectionGit, pinnedCheckoutLocation, type ManagedWorktree,
} from "@clarkcant/project-work";
import { codingAgentRun, getTask, oneRow } from "@clarkcant/storage";

import { recordApprovalGoal } from "../approval-intent.ts";
import { preferredAppIntentLocale } from "../app-intents.ts";
import { processStartedAt } from "../process-table.ts";
import { hasDraftGrant } from "../readme-images-task.ts";
import { verifiedLocalCheckout } from "../scheduled-project-scope.ts";
import type { QueuedRun, TaskDispatcherDeps } from "../task-dispatch.ts";
import { type DispatchRefusal, type TaskSettledReason, dispatchRefusalMessage } from "../task-settled-text.ts";
import type { AgentRequests } from "./agent-requests.ts";
import { removeCachesOfCopy } from "./copy-caches.ts";
import {
  CODING_AGENT_WALL_CLOCK_MS, earlierCheckout, prepareAgent, refusalOf, runCodingAgentTask, type RunningAgent,
} from "./run.ts";
import { codingAgentOf, validCodingAgentTask } from "./task-scope.ts";
import { agentTexts } from "./texts.ts";

/**
 * A dispatched task whose worker is a coding agent installed on this node.
 *
 * The dispatcher owns the queue, the stop and the settlement, exactly as for its own workers; this is the part between
 * them for an agent: a lease on the one working copy, the person's policy for how far the agent may reach, the
 * worktree, and what the run came to in the terms a task settles in.
 */

/** How long past its longest run a lease on a working copy is held, so it never ends under a run still being stopped. */
const LEASE_MARGIN_MS = 5 * 60_000;
const APPROVAL_TTL_MS = 10 * 60_000;
/**
 * What an agent can do besides writing in its own copy, where nobody is asked about its commands. A refusal or a question
 * about any of them covers the run. One the system keeps in its copy still has the network.
 */
const UNASKED_EFFECTS: Record<CodingAgentPosture, readonly EffectCategory[]> = {
  restricted: [],
  "own-copy": ["external-write", "communication"],
  "full-access": ["destructive", "external-write", "communication", "financial"],
};

/** What the dispatcher lends for one admitted run. */
export interface AgentDispatchSeam {
  deps: TaskDispatcherDeps;
  requests: AgentRequests;
  /** The approval that already covers this exact operation, or undefined. */
  grantFor: (job: QueuedRun, operationDigest: string) => { category: EffectCategory } | undefined;
  refuse: (job: QueuedRun, reason: DispatchRefusal, ran?: boolean) => Promise<void>;
  settle: (job: QueuedRun, outcome: "succeeded" | "failed" | "uncertain" | "cancelled", message: string, ran: boolean, reason?: TaskSettledReason, blocks?: MessageBlock[]) => void;
  /** For work on ClarkCant itself: push the copy's branch and open its draft pull request, and say what came of it. */
  publish: (task: TaskRecord, tree: ManagedWorktree, head: string, agent: string, said: string) => Promise<MessageBlock[]>;
  journal: (write: (journal: NonNullable<TaskDispatcherDeps["journal"]>) => void) => void;
  /** The dispatcher holds the process while it lives, so every stop there reaches it. */
  hold: (runId: string, entry: { taskId: string; child: ChildProcess; agent: RunningAgent }) => void;
  release: (runId: string) => void;
  stopping: (taskId: string) => boolean;
  takeAway: (taskId: string, conversationId: string, worktrees: readonly ManagedWorktree[]) => Promise<void>;
}

export async function dispatchCodingAgent(seam: AgentDispatchSeam, job: QueuedRun, task: TaskRecord, stopped: AbortSignal): Promise<void> {
  const { deps } = seam;
  const { conductor, codingAgents: host, scheduledProjects: projects } = deps;
  const { db, nodeId, now, newId } = conductor;
  const coordination = { db, nodeId, now, newId };
  const { taskId } = job;
  const { conversationId } = task;
  const work = codingAgentOf(task);
  const name = host?.agents.find(({ adapter }) => adapter.runtimeId === work?.runtimeId)?.adapter.displayName ?? work?.runtimeId ?? "The coding agent";
  const changed = (): DispatchRefusal => stopped.aborted ? { code: "stopped-before-start" } : refusalOf("request-changed", name);
  const owner = deps.ownerPrincipalId?.();
  const repository = task.resources?.[0];
  const worktreesDir = deps.worktreesDir?.();
  const project = work && projects ? verifiedLocalCheckout(projects, work.pinnedBranch.projectId) : undefined;
  if (work === undefined || host === undefined || projects === undefined || owner === undefined || worktreesDir === undefined ||
      project === undefined || repository?.kind !== "repository" || job.capabilityRef !== CONTROLLED_CODE_TASK.ref ||
      job.executionNodeId !== nodeId || getCapability(conductor, CONTROLLED_CODE_TASK.ref, nodeId)?.effectCategory !== "local-write") {
    await seam.refuse(job, changed());
    return;
  }
  const asked = (): boolean => !stopped.aborted && validCodingAgentTask(conductor, projects, owner, task);
  if (!asked()) {
    await seam.refuse(job, changed());
    return;
  }

  // One working copy, one run. The lease is on the copy itself, so work that goes on from it waits for the run in it.
  const runId = runIdSchema.parse(newId("run"));
  const checkoutTaskId = work.continues?.checkoutTaskId ?? taskId;
  const maxWallClockMs = task.budget?.maxWallClockMs ?? CODING_AGENT_WALL_CLOCK_MS;
  const lease = acquireLease(coordination, {
    resourceNodeId: nodeId, resourceId: `worktree:${checkoutTaskId}`, resourceKind: "worktree",
    holderRunId: runId, holderTaskId: taskIdSchema.parse(taskId), ttlMs: maxWallClockMs + LEASE_MARGIN_MS,
  });
  if (!lease.ok) {
    await seam.refuse(job, refusalOf("checkout-busy", name));
    return;
  }
  const { leaseId, epoch } = lease.lease;
  const worktrees: ManagedWorktree[] = [];
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  try {
    const prepared = await prepareAgent(host, conductor, task, work);
    if (!prepared.ok || !asked()) {
      await seam.refuse(job, !asked() || prepared.ok ? changed() : prepared.refusal);
      return;
    }

    /*
     * The person's policy, asked before anything is made. A restricted agent writes in its own copy, which is what the
     * capability says of itself. One that is not asked about its commands can do more, so the strictest answer about any
     * of those effects is the answer about the run: a refusal of one refuses it, a question about one asks it.
     *
     * What was approved says how far the agent was to reach, so a yes to less is never one to more.
     */
    const review = work.review !== undefined;
    const digestOf = (reach: CodingAgentPosture): string =>
      `sha256:task-effect:${taskId}:${job.capabilityRef}${reach === "restricted" ? "" : `#${reach}`}`;
    // The narrower of the two: never more than was set when it was asked for, nor more than is set now.
    let posture = review ? "restricted" : narrowerCodingAgentPosture(work.posture, host.posture());
    const approved = [...codingAgentPostureSchema.options].reverse().find((reach) => seam.grantFor(job, digestOf(reach)) !== undefined);
    if (approved !== undefined) posture = narrowerCodingAgentPosture(posture, approved);
    const operationDigest = digestOf(approved ?? posture);
    const intent = executionIntentOf(task.origin);
    const decide = (posture: CodingAgentPosture): { decision: PolicyDecision; category: EffectCategory } => {
      const policy = readExecutionPolicy(coordination, owner);
      const answers = [...UNASKED_EFFECTS[posture], "local-write" as const].map((category) => ({
        category, decision: decideExecution({ policy, action: { kind: "effect", category, operationDigest }, intent }),
      }));
      return answers.find(({ decision }) => decision.kind === "deny") ?? answers.find(({ decision }) => decision.kind === "ask") ?? answers[0]!;
    };
    // Refused rather than started with more, or less, than the owner chose.
    const { holds } = prepared.agent;
    if ((posture === "own-copy" && !holds.ownCopy) || (posture === "restricted" && prepared.agent.adapter.needsHold === true && !holds.restricted)) {
      await seam.refuse(job, refusalOf(holds.linked === undefined ? "not-held" : "linked-settings", name));
      return;
    }
    const { decision, category } = decide(posture);
    if (decision.kind === "deny") {
      await seam.refuse(job, { code: "policy-denied", refusal: decision.refusal, reason: decision.reason });
      return;
    }
    if (decision.kind === "ask" && approved === undefined) {
      const locale = preferredAppIntentLocale(conductor, owner);
      const text = agentTexts(locale);
      const parkedReason = text.startParked(name);
      const effect = text.startEffect({
        agent: name, posture, project: project.name, branch: work.pinnedBranch.branch, goal: task.goal, inputs: (work.inputs ?? []).map(({ label }) => label), review,
      });
      if (!applyTaskEvent(conductor, taskId, "run.needs_approval", { parkedReason }).ok) {
        if (getTask(db, taskId)?.state === "cancel_requested") await seam.refuse(job, { code: "stopped-before-start" });
        return;
      }
      const { approvalId } = requestApproval(coordination, {
        taskId, operationDigest, operationDescription: effect, effectCategory: category, ttlMs: APPROVAL_TTL_MS,
      });
      recordApprovalGoal(db, approvalId, task);
      deps.onWaitingApproval?.({ taskId, conversationId, approvalId, message: parkedReason, effect: parkedReason });
      return;
    }
    const askedBy = turnOriginOfIntent(task.origin);
    recordEffectExecution(coordination, {
      principalId: owner, mode: readExecutionPolicy(coordination, owner).mode, category, operationDigest,
      decision: decision.kind === "execute" ? decision : { kind: "execute", reason: "an approval already granted this exact operation", audit: true },
      description: `dispatch ${work.runtimeId} (${posture}) for task ${taskId}`, ...(askedBy === undefined ? {} : { origin: askedBy }),
    });

    /** Still this admitted run: the same request, its lease, and a policy that has not been tightened since. */
    const authorized = (): boolean => {
      try {
        if (!asked() || !hasDraftGrant({ task, principalId: owner, leaseId, epoch, deps: coordination, signal: stopped, granted: approved !== undefined }, operationDigest)) return false;
        const { kind } = decide(posture).decision;
        return kind === "execute" || (kind === "ask" && approved !== undefined);
      } catch {
        return false;
      }
    };

    const git = async (args: readonly string[], cwd: string) => {
      if (!authorized()) throw new Error("The checkout is no longer authorized.");
      return inspectionGit(args, cwd, stopped);
    };
    let tree: ManagedWorktree;
    if (work.continues === undefined) {
      const made = await ensureManagedWorktree({
        repoPath: repository.path, worktreesDir, taskId, freshAt: work.head, pinnedBranch: work.pinnedBranch, branchMayMove: true,
        git, signal: stopped,
      });
      if (!made.ok) {
        const foreign = foreignOwner(repository.path);
        await seam.refuse(job, !authorized() ? changed()
          : foreign ? { code: "project-owner", ...foreign } : { code: "worktree-failed", detail: made.message });
        if (made.retained) deps.onWorktreeKept?.({ taskId, conversationId, ...made.retained });
        return;
      }
      tree = made.worktree;
      worktrees.push(tree);
    } else {
      const earlier = earlierCheckout(work, repository.path, worktreesDir);
      if (earlier === undefined) {
        await seam.refuse(job, refusalOf("checkout-gone", name));
        return;
      }
      tree = earlier;
    }

    let live: RunningAgent | undefined;
    const ending = (): boolean => timedOut || seam.stopping(taskId);
    timer = setTimeout(() => {
      timedOut = true;
      void live?.stop();
    }, maxWallClockMs);
    timer.unref();
    // Lowered while this waited: the run starts with what is set now. Raised: it keeps what it was asked with.
    posture = narrowerCodingAgentPosture(posture, host.posture());
    const end = await runCodingAgentTask({
      deps: conductor, host, requests: seam.requests, ownerPrincipalId: owner, task, work, agent: prepared.agent,
      ...(prepared.resume === undefined ? {} : { resume: prepared.resume }),
      posture, tree, runId, leaseEpoch: epoch, signal: stopped, authorized, ending,
      onChild(child, agent) {
        live = agent;
        seam.hold(runId, { taskId, child, agent });
        const started = child.pid === undefined ? undefined : processStartedAt(child.pid);
        seam.journal((j) => {
          j.taskStarted({
            workId: taskId, conversationId, title: task.goal, ...(child.pid === undefined ? {} : { pid: child.pid }),
            ...(started === undefined ? {} : { procStartTime: started }),
          });
        });
        if (work.continues !== undefined) closeEarlier(conductor, work.continues.taskId);
        // Asked to stop, or out of time, while it was being prepared: it ends as soon as it exists.
        if (ending()) void agent.stop();
      },
    });
    clearTimeout(timer);
    seam.release(runId);
    // Storage that closed under the run keeps its open row, which the next boot settles.
    if (!db.isOpen) return;

    if (timedOut || seam.stopping(taskId)) {
      if (end.started) seam.journal((j) => { j.taskEnded(taskId, timedOut ? "failed" : "stopped"); });
      await seam.refuse(job, timedOut ? { code: "wall-clock", maxMs: maxWallClockMs }
        : { code: end.started ? "stopped-during-run" : "stopped-before-start" }, end.started);
      return;
    }
    if (end.verdict !== "finished") {
      const reason = end.refusal ?? refusalOf("failed", name);
      if (end.started) seam.journal((j) => { j.taskEnded(taskId, "failed"); });
      // Nobody said how it ended, so the task does not either: it is uncertain, never a failure or a success.
      if (end.verdict === "unknown" && applyTaskEvent(conductor, taskId, "effect.unknown").ok) {
        seam.settle(job, "uncertain", dispatchRefusalMessage(reason), end.started, reason);
        return;
      }
      await seam.refuse(job, reason, end.started);
      return;
    }
    const text = agentTexts(preferredAppIntentLocale(conductor, owner));
    const summary = [
      work.review === undefined ? (end.changed ? text.changed : text.unchanged)(name, posture)
        : text.reviewed(name, codingAgentRun(db, work.review.runId)?.runtimeName ?? name),
      ...(end.refusedSome ? [text.refusedSome] : []),
      ...(end.wondered === undefined ? [] : [text.wondered(end.wondered)]),
      ...(end.settingsReplaced === undefined ? [] : [text.settingsReplaced(name, end.settingsReplaced)]),
      ...(end.said === undefined ? [] : [text.said(end.said)]),
    ].join(" ");
    const outcome = await runDispatchedTask(conductor, {
      taskId, collectEvidence: async () => ({ kind: review ? "exit-status" : "file-diff", verified: true, summary }),
    });
    seam.journal((j) => { j.taskEnded(taskId, outcome.outcome === "succeeded" ? "done" : "failed"); });
    const published = outcome.outcome === "succeeded" && !review && !stopped.aborted && task.origin?.kind === "interactive" && task.origin.coreImprovement !== undefined
      ? await seam.publish(task, tree, work.head, name, end.said ?? "")
      : undefined;
    seam.settle(job, outcome.outcome, outcome.message, true, outcome.reason, published);
  } catch (cause) {
    if (!db.isOpen) return;
    seam.journal((j) => { j.taskEnded(taskId, "failed"); });
    const refusal: DispatchRefusal = timedOut ? { code: "wall-clock", maxMs: maxWallClockMs } : seam.stopping(taskId)
      ? { code: "stopped-during-run" } : { code: "worker-failed", detail: cause instanceof Error ? cause.message : String(cause) };
    try {
      await seam.refuse(job, refusal, true);
    } catch {
      seam.settle(job, "failed", dispatchRefusalMessage(refusal), true, refusal);
    }
  } finally {
    clearTimeout(timer);
    seam.release(runId);
    if (db.isOpen) releaseLease(coordination, leaseId);
    // What an agent wrote exists only in its copy, so that copy stays. A reviewer wrote nothing, so its copy goes.
    if (work.review !== undefined) {
      await seam.takeAway(taskId, conversationId, worktrees);
      removeCachesOfCopy(worktreesDir, taskId);
    } else if (db.isOpen && (worktrees.length > 0 || work.continues !== undefined)) {
      const location = pinnedCheckoutLocation({
        repoPath: repository.path, taskId: checkoutTaskId, worktreesDir, pinnedBranch: work.pinnedBranch, freshAt: work.head,
      });
      if (location) deps.onWorktreeKept?.({ taskId: checkoutTaskId, conversationId, ...location });
    }
  }
}

/** Work that goes on from a run nobody heard the end of answers for it: that run did not finish its task. */
function closeEarlier(conductor: TaskDispatcherDeps["conductor"], taskId: string): void {
  if (getTask(conductor.db, taskId)?.state !== "uncertain") return;
  if (applyTaskEvent(conductor, taskId, "reconcile.start").ok) applyTaskEvent(conductor, taskId, "reconcile.failed");
}

/** The decided approval for an operation, as the dispatcher reads it, with the kind of effect the person saw. */
export function grantCategory(db: TaskDispatcherDeps["conductor"]["db"], taskId: string, operationDigest: string): EffectCategory | undefined {
  return oneRow<{ effect_category: EffectCategory }>(
    db, "SELECT effect_category FROM approvals WHERE task_id = ? AND operation_digest = ? AND decision = 'granted' ORDER BY decided_at DESC LIMIT 1",
    taskId, operationDigest,
  )?.effect_category;
}
