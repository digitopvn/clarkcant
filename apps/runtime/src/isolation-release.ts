import { ISOLATION_QUESTION_DIGEST, type Instant, type Principal, type TurnOrigin } from "@clarkcant/contracts";
import { type CoordinationDeps, decideApproval, decideExecution, readExecutionPolicy } from "@clarkcant/core";
import { allRows, appendAuditEvent, getTask } from "@clarkcant/storage";

import { UNISOLATED_COMMANDS_KEY, writePolicyPreference } from "./autonomy-settings.ts";
import { answerApprovalDecision } from "./delegation-handlers.ts";
import { ownerHostText } from "./host-text.ts";
import { openIsolationQuestions, readIsolationQuestion } from "./isolation-question.ts";
import type { NodeServices } from "./services.ts";
import { resumeParkedTask } from "./task-dispatch.ts";
import { stopHolding } from "./application/emergency-stop.ts";

/**
 * What waited for the person's answer about a computer that cannot isolate a command, let go once it is given.
 *
 * A plain yes covers one command of a conversation or one task. The standing answer covers every one of them, so
 * everything that waited is carried on: the tasks one at a time per capability, because two runs never hold the same
 * one, and the cards other conversations still show. Safe to call at any time: it reads what is waiting from the
 * approvals and does nothing when nobody has answered.
 */
type ReleaseServices = Pick<NodeServices, "runtime" | "conductor" | "taskDispatch" | "peerDelivery">;

/** Writes the person's standing answer where Settings keeps it. False when the policy could not be written. */
export function rememberUnisolatedAnswer(
  services: Pick<NodeServices, "runtime" | "conductor">,
  input: { approvalId: string; at: Instant },
): boolean {
  const { db, identity } = services.runtime;
  const principalId = identity.ownerPrincipalId;
  const written = writePolicyPreference({ db, now: () => input.at }, { principalId, key: UNISOLATED_COMMANDS_KEY, value: "run" });
  if (written?.ok !== true) return false;
  appendAuditEvent(db, {
    auditId: services.conductor.newId("audit"),
    principalId,
    nodeId: identity.nodeId,
    kind: "approval",
    summary: "commands may run without isolation on this computer from now on",
    outcome: "done",
    ref: input.approvalId,
    at: input.at,
  });
  return true;
}

function answeredForGood(services: Pick<NodeServices, "runtime">, now: Instant): boolean {
  const { db, identity } = services.runtime;
  return readExecutionPolicy({ db, now: () => now }, identity.ownerPrincipalId).unisolatedCommands === "run";
}

/**
 * Start the tasks the person's answer covers and whose capability is free. `say` leaves a line in a task's conversation.
 *
 * Only a task whose latest approval is this question waits for its answer: one asked something else since waits for that.
 */
export function releaseIsolationWaiters(
  services: ReleaseServices,
  now: Instant,
  say?: (conversationId: string, text: string) => void,
): number {
  const { runtime, conductor, taskDispatch } = services;
  if (taskDispatch === undefined || !runtime.db.isOpen) return 0;
  const waiting = allRows<{ approval_id: string; task_id: string; operation_digest: string; decision: string }>(
    runtime.db,
    `SELECT approval_id, task_id, operation_digest, decision FROM approvals JOIN tasks USING (task_id)
       WHERE state = 'waiting_approval' AND substr(operation_digest, 1, ?) = ?
         AND (decision = 'granted' OR (decision = 'pending' AND expires_at > ?))
         AND NOT EXISTS (SELECT 1 FROM approvals later WHERE later.task_id = approvals.task_id AND later.rowid > approvals.rowid)
       ORDER BY requested_at, approval_id`,
    ISOLATION_QUESTION_DIGEST.length,
    ISOLATION_QUESTION_DIGEST,
    now,
  );
  if (waiting.length === 0 || stopHolding(runtime.db, runtime.identity.nodeId) !== undefined) return 0;
  const forGood = answeredForGood(services, now);
  const coordination: CoordinationDeps = { db: runtime.db, nodeId: runtime.identity.nodeId, now: () => now, newId: conductor.newId };
  const decidingPrincipal = {
    principalId: runtime.identity.ownerPrincipalId as Principal["principalId"], kind: "user" as const, nodeId: runtime.identity.nodeId as Principal["nodeId"],
  };
  let started = 0;
  for (const row of waiting) {
    if (row.decision === "pending") {
      if (!forGood) continue;
      const decided = decideApproval(coordination, {
        approvalId: row.approval_id, decision: "granted", decidingPrincipal, seenOperationDigest: row.operation_digest,
      });
      if (!decided.ok) continue;
    }
    const task = getTask(runtime.db, row.task_id);
    const capabilityRef = readIsolationQuestion(row.operation_digest)?.covers;
    if (task?.executionNodeId === undefined || capabilityRef === undefined || taskDispatch.ready?.(capabilityRef) === false) continue;
    const resumed = resumeParkedTask(
      { coordination, dispatch: (job) => taskDispatch.dispatch(job) },
      { taskId: row.task_id, capabilityRef, executionNodeId: task.executionNodeId, authorizedByApprovalId: row.approval_id },
    );
    if (!resumed) continue;
    started += 1;
    answerApprovalDecision(services, () => now)(row.task_id, "granted");
    say?.(task.conversationId, ownerHostText(runtime).tasks.approvalRerunning);
  }
  return started;
}

/**
 * Approve the cards that ask nothing but this, once the standing answer is given. One after the other: each runs its
 * command and carries its conversation on. A card whose command the policy now asks about for another reason stays, and
 * who asked for it can be that reason (`askedBy`): the person may have chosen since to be asked about a program's.
 */
export async function releaseIsolationCards(
  services: Pick<NodeServices, "runtime">,
  now: Instant,
  askedBy: (card: { conversationId: string; approvalId: string }) => TurnOrigin | undefined,
  decide: (card: { conversationId: string; approvalId: string; digest: string }) => Promise<{ ok: true } | { ok: false; message: string }>,
): Promise<void> {
  const { db, identity } = services.runtime;
  if (!answeredForGood(services, now)) return;
  const policy = readExecutionPolicy({ db, now: () => now }, identity.ownerPrincipalId);
  for (const card of openIsolationQuestions(db, now)) {
    if (card.taskId !== undefined) continue;
    const origin = askedBy({ conversationId: card.scope, approvalId: card.approvalId });
    const { kind } = decideExecution({
      policy,
      action: { kind: "effect", category: card.effectCategory, operationDigest: card.operationDigest },
      intent: { kind: "interactive", ...(origin === undefined ? {} : { origin }) },
      reach: "unisolated",
    });
    if (kind !== "execute") continue;
    const answered = await decide({ conversationId: card.scope, approvalId: card.approvalId, digest: card.operationDigest })
      .catch((cause: unknown) => ({ ok: false as const, message: cause instanceof Error ? cause.message : String(cause) }));
    if (!answered.ok) process.stderr.write(`isolation: a waiting command could not be carried on (${answered.message})\n`);
  }
}
