import { ISOLATION_QUESTION_DIGEST, type EffectCategory, type Instant } from "@clarkcant/contracts";
import { decideExecution, type ExecutionQuestion } from "@clarkcant/core";
import { allRows, type Database, oneRow } from "@clarkcant/storage";

/**
 * The one question a computer that cannot isolate a command makes the host ask: may commands run here anyway.
 *
 * It is about the computer rather than the command, so it is asked once while it is unanswered. A conversation has one
 * card for it, a task has one approval, and the inbox shows the oldest of them all; the rest wait behind it. Everything
 * here is read from the approval rows, so a restart changes nothing: the digest says which question it is, who waits
 * for the answer (`scope`, a conversation or a task) and what a plain yes covers (`covers`).
 */

/** An approval card holds no longer digest than this (`approvalCardBlockSchema`). */
const CARD_DIGEST_MAX = 120;

/** How long a task waits for the answer. A day, because the person may be away for as long as its schedule is. */
export const ISOLATION_WAIT_MS = 24 * 60 * 60_000;

/** Whether the only reason to ask is that this computer cannot isolate it: one that could would have run it unasked. */
export function asksOnlyForIsolation(question: ExecutionQuestion): boolean {
  return (
    question.reach === "unisolated" &&
    decideExecution(question).kind === "ask" &&
    decideExecution({ ...question, reach: "project" }).kind === "execute"
  );
}

/**
 * The digest of a card that asks it, for the one command the card shows. Nothing for a conversation id that would make
 * it longer than a card holds: that command is then asked about by its own digest, with no standing answer to give.
 */
export function isolationCardDigest(conversationId: string, commandDigest: string): string | undefined {
  const digest = `${ISOLATION_QUESTION_DIGEST}${conversationId}:${commandDigest.replace(/^sha256:/u, "")}`;
  return digest.length > CARD_DIGEST_MAX || conversationId.includes(":") ? undefined : digest;
}

/** Whether a card's digest is this question about exactly this command. */
export function isIsolationCardFor(operationDigest: string, commandDigest: string): boolean {
  return readIsolationQuestion(operationDigest)?.covers === commandDigest.replace(/^sha256:/u, "");
}

/** The digest of a task's approval. A yes covers the commands of the task, which runs again as this capability. */
export function isolationTaskDigest(taskId: string, capabilityRef: string): string {
  return `${ISOLATION_QUESTION_DIGEST}${taskId}:${capabilityRef}`;
}

/** What a digest of this question names, or nothing when it is about something else. */
export function readIsolationQuestion(operationDigest: string): { scope: string; covers: string } | undefined {
  if (!operationDigest.startsWith(ISOLATION_QUESTION_DIGEST)) return undefined;
  const named = operationDigest.slice(ISOLATION_QUESTION_DIGEST.length);
  const colon = named.indexOf(":");
  return colon <= 0 ? undefined : { scope: named.slice(0, colon), covers: named.slice(colon + 1) };
}

export interface OpenIsolationQuestion {
  approvalId: string;
  operationDigest: string;
  scope: string;
  /** Set when a task waits; otherwise the scope is the conversation its card is in. */
  taskId?: string;
  effectCategory: EffectCategory;
}

/** Every one of these questions still undecided and in time, oldest first. */
export function openIsolationQuestions(db: Database, now: Instant): OpenIsolationQuestion[] {
  return allRows<{ approval_id: string; operation_digest: string; task_id: string | null; effect_category: EffectCategory }>(
    db,
    `SELECT approval_id, operation_digest, task_id, effect_category FROM approvals
       WHERE decision = 'pending' AND expires_at > ? AND substr(operation_digest, 1, ?) = ?
       ORDER BY requested_at, approval_id`,
    now,
    ISOLATION_QUESTION_DIGEST.length,
    ISOLATION_QUESTION_DIGEST,
  ).flatMap((row) => {
    const named = readIsolationQuestion(row.operation_digest);
    return named === undefined
      ? []
      : [{
          approvalId: row.approval_id,
          operationDigest: row.operation_digest,
          scope: named.scope,
          ...(row.task_id === null ? {} : { taskId: row.task_id }),
          effectCategory: row.effect_category,
        }];
  });
}

/** How many of a conversation's newest messages are searched for a question's card, which was asked minutes ago. */
const RECENT_MESSAGES = 200;

/**
 * Whether the person can see a conversation's card. It is saved with the answer that raised it, so until that answer is
 * written only the tool that asked knows about it, and an answer that failed took its card with it.
 */
export function isolationCardSaved(db: Database, conversationId: string, approvalId: string): boolean {
  return (
    oneRow(
      db,
      `SELECT 1 FROM (SELECT document FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT ?) WHERE instr(document, ?) > 0 LIMIT 1`,
      conversationId,
      RECENT_MESSAGES,
      approvalId,
    ) !== undefined
  );
}

/** Close a question whose card nobody can see, so the next command may ask again. */
export function withdrawIsolationQuestion(db: Database, approvalId: string): void {
  db.prepare("UPDATE approvals SET decision = 'expired' WHERE approval_id = ? AND decision = 'pending'").run(approvalId);
}

/** Whether the person already said yes for this task. It covers the task's commands until the task ends. */
export function taskMayRunUnisolated(db: Database, taskId: string): boolean {
  const prefix = `${ISOLATION_QUESTION_DIGEST}${taskId}:`;
  return (
    oneRow(
      db,
      `SELECT 1 FROM approvals WHERE task_id = ? AND decision = 'granted' AND substr(operation_digest, 1, ?) = ? LIMIT 1`,
      taskId,
      prefix.length,
      prefix,
    ) !== undefined
  );
}

/** The waiting list with this question in it once: the oldest stands for every conversation and task that waits for it. */
export function askedOnce<Item extends object>(oldestFirst: readonly Item[]): Item[] {
  let shown = false;
  return oldestFirst.filter((item) => {
    if (!("operationDigest" in item) || readIsolationQuestion(String(item.operationDigest)) === undefined) return true;
    const first = !shown;
    shown = true;
    return first;
  });
}
