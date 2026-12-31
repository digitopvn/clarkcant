import { createHash, randomUUID } from "node:crypto";

import type { AppIntentLocale, EffectCategory, Principal } from "@clarkcant/contracts";
import { decideApproval, decideExecution, readExecutionPolicy, recordEffectExecution, requestApproval, type CoordinationDeps } from "@clarkcant/core";
import { appendAuditEvent, oneRow } from "@clarkcant/storage";

import { asksForSignInCode, classifyCommand } from "../preflight.ts";
import type { AgentQuestion } from "./protocol.ts";
import { agentTexts } from "./texts.ts";
import { stopHolding } from "../application/emergency-stop.ts";

/**
 * What a running agent asks before going past its limits, put to the person through the node's own approvals.
 *
 * The process stays alive while the question waits, so an answer goes back to that process and to nothing else. Every
 * question covers one act: a yes is never remembered, and a question nobody answered in time, or whose run ended, is a
 * no. The person's policy can refuse a kind of effect outright; it cannot answer yes in their place here, because what
 * is being asked is to leave the limits they chose for the agent.
 */

/** Marks an approval that belongs to a live process rather than to a task parked for one. */
export const AGENT_REQUEST_DIGEST = "sha256:agent-request:";
/** One about writing files: it names them, and nobody here knows yet what would be written. */
export const AGENT_FILES_DIGEST = `${AGENT_REQUEST_DIGEST}files:`;
const TTL_MS = 10 * 60_000;
/** One run may have this many questions open. An agent that asks more at once is not asking a person any more. */
const MAX_OPEN = 4;

export interface AskingRun {
  runId: string;
  taskId: string;
  conversationId: string;
  agent: string;
  /** The system keeps its process in its copy as well, so a yes reaches only as far as that. */
  held: boolean;
}

export type AgentRequestDecision =
  | { ok: true; conversationId: string; agent: string }
  | { ok: false; code: string; message: string };

export interface AgentRequests {
  ask(run: AskingRun, question: AgentQuestion): Promise<boolean>;
  /** The person's decision, checked against what they saw. Undefined when the approval is not one of these. */
  decide(input: {
    taskId: string; approvalId: string; decision: "granted" | "denied"; decidingPrincipal: Principal; seenOperationDigest: string;
  }): AgentRequestDecision | undefined;
  /** The run ended or is being stopped: whatever it was still asking is answered no. */
  close(runId: string): void;
}

function categoryOf(question: AgentQuestion): EffectCategory {
  if (question.kind === "files") return "local-write";
  if (question.kind === "network") return "external-write";
  const category = classifyCommand(question.target ?? "").effectCategory;
  // Reading is something it can already do inside its limits. One that has to leave them is not only a read.
  return category === "read" ? "local-write" : category;
}

export function createAgentRequests(deps: {
  coordination: () => CoordinationDeps;
  ownerPrincipalId: () => string | undefined;
  locale: () => AppIntentLocale;
  onWaiting: (input: { taskId: string; conversationId: string; approvalId: string; message: string }) => void;
  ttlMs?: number;
}): AgentRequests {
  const waiting = new Map<string, { run: AskingRun; answer: (allowed: boolean) => void }>();
  const ttlMs = deps.ttlMs ?? TTL_MS;

  const audit = (run: AskingRun, summary: string, outcome: "done" | "refused"): void => {
    const principalId = deps.ownerPrincipalId();
    const coordination = deps.coordination();
    if (principalId === undefined || !coordination.db.isOpen) return;
    try {
      appendAuditEvent(coordination.db, {
        auditId: coordination.newId("audit"), principalId, nodeId: coordination.nodeId, kind: "approval",
        summary: `task ${run.taskId}: ${run.agent} ${summary}`, outcome, ref: run.runId, at: coordination.now(),
      });
    } catch {
      // The approval row keeps the decision when the trail cannot be written.
    }
  };

  /** Nobody can decide it any more, so its row must not go on reading as something to decide. */
  const retire = (approvalId: string): void => {
    const { db } = deps.coordination();
    if (!db.isOpen) return;
    db.prepare("UPDATE approvals SET decision = 'expired' WHERE approval_id = ? AND decision = 'pending'").run(approvalId);
  };

  const decide: AgentRequests["decide"] = (input) => {
    const coordination = deps.coordination();
    const row = oneRow<{ operation_digest: string; effect_category: EffectCategory; task_id: string | null }>(
      coordination.db, "SELECT operation_digest, effect_category, task_id FROM approvals WHERE approval_id = ?", input.approvalId,
    );
    if (row === undefined || !row.operation_digest.startsWith(AGENT_REQUEST_DIGEST)) return undefined;
    const entry = waiting.get(input.approvalId);
    if (row.task_id !== input.taskId || (entry !== undefined && entry.run.taskId !== input.taskId)) {
      return { ok: false, code: "APPROVAL_FORGED", message: "that approval does not belong to this task" };
    }
    if (entry === undefined) {
      return { ok: false, code: "TASK_NOT_WAITING", message: "the agent is no longer waiting for this answer; nothing was changed" };
    }
    const { approvalId, decision, decidingPrincipal, seenOperationDigest } = input;
    if (decision === "granted" && stopHolding(coordination.db, coordination.nodeId) !== undefined) {
      return { ok: false, code: "EMERGENCY_STOPPED", message: "an emergency stop is holding new work back; nothing was decided, so resume first" };
    }
    const decided = decideApproval(coordination, { approvalId, decision, decidingPrincipal, seenOperationDigest });
    if (!decided.ok) {
      if (decided.code === "APPROVAL_EXPIRED") entry.answer(false);
      return { ok: false, code: decided.code, message: decided.message };
    }
    const allowed = decision === "granted";
    if (allowed) {
      recordEffectExecution(coordination, {
        principalId: decidingPrincipal.principalId,
        mode: readExecutionPolicy(coordination, decidingPrincipal.principalId).mode,
        decision: { kind: "execute", reason: "the person allowed this one request", audit: true },
        category: row.effect_category, operationDigest: row.operation_digest, conversationId: entry.run.conversationId,
        description: `${entry.run.agent} request in task ${input.taskId}`, approvedBy: "person",
      });
    }
    audit(entry.run, allowed ? "was allowed one request by the person" : "was refused one request by the person", allowed ? "done" : "refused");
    entry.answer(allowed);
    return { ok: true, conversationId: entry.run.conversationId, agent: entry.run.agent };
  };

  return {
    async ask(run, question) {
      const coordination = deps.coordination();
      const principalId = deps.ownerPrincipalId();
      if (principalId === undefined || !coordination.db.isOpen) return false;
      if ([...waiting.values()].filter((entry) => entry.run.runId === run.runId).length >= MAX_OPEN) return false;
      const category = categoryOf(question);
      // Not the person's to grant to an agent: the code is for them alone.
      if (question.kind === "command" && asksForSignInCode(question.target ?? "")) {
        audit(run, "was refused a browser sign-in code, which only the person may ask for", "refused");
        return false;
      }
      // Nothing about one question can be answered by a decision made about another, even one worded the same.
      const operationDigest = `${question.kind === "files" ? AGENT_FILES_DIGEST : AGENT_REQUEST_DIGEST}${run.runId}:${createHash("sha256").update(JSON.stringify([randomUUID(), question])).digest("hex")}`;
      const policy = decideExecution({
        policy: readExecutionPolicy(coordination, principalId),
        action: { kind: "effect", category, operationDigest },
        intent: { kind: "interactive", origin: "person" },
      });
      if (policy.kind === "deny") {
        audit(run, `was refused one request by policy (${category})`, "refused");
        return false;
      }
      const message = agentTexts(deps.locale()).request(run.agent, question, run.held);
      const { approvalId } = requestApproval(coordination, {
        taskId: run.taskId, operationDigest, operationDescription: message, effectCategory: category, ttlMs,
      });
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          audit(run, "got no answer to one request in time", "refused");
          answer(false);
        }, ttlMs);
        timer.unref();
        const answer = (allowed: boolean): void => {
          if (!waiting.delete(approvalId)) return;
          clearTimeout(timer);
          if (!allowed) retire(approvalId);
          resolve(allowed);
        };
        waiting.set(approvalId, { run, answer });
        try {
          deps.onWaiting({ taskId: run.taskId, conversationId: run.conversationId, approvalId, message });
        } catch {
          // The inbox still lists it; the line in the conversation is a pointer to it.
        }
      });
    },
    decide,
    close(runId) {
      for (const { run, answer } of [...waiting.values()]) if (run.runId === runId) answer(false);
    },
  };
}
