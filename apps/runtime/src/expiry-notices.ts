import { type Instant, type MessageBlock, type MessageRecord } from "@clarkcant/contracts";
import { applyTaskEvent } from "@clarkcant/core";
import { allRows, getTask, parseJson } from "@clarkcant/storage";

import { expireInstallApprovals } from "./application/install-approval.ts";
import { resumeAfterGapDecision } from "./capability-gap-resume.ts";
import { QUESTION_TTL_MS, expireQuestions, interactionFromBlock } from "./interactions.ts";
import { sweepExpiredCredentialRequests } from "./credential-requests.ts";
import { releaseFollowUps } from "./coding-agents/follow-up.ts";
import { releaseIsolationWaiters } from "./isolation-release.ts";
import { appendHostReply, interactionDepsFor } from "./routes/conversations.ts";
import { answerApprovalDecision } from "./delegation-handlers.ts";
import { ownerLocale } from "./host-text.ts";
import { noticeText } from "./notice-text.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import type { NodeServices } from "./services.ts";

/**
 * A notice for what nobody answered.
 *
 * A waiting item is derived and drops off the inbox the moment its deadline passes — silently, by design, so a
 * stale "waiting" is never shown. That silence is right for the list, and wrong on its own: a person who never
 * looked never learns that a command they might have wanted to run never ran, or that a question the agent
 * asked went unanswered and the turn it was blocking never continued. This sweep is the one place that says so,
 * once, pointing at the conversation the thing belonged to.
 *
 * It does not invent a new "expired" state. An approval already becomes `expired` the moment anything tries to
 * decide it past its deadline (`decideApprovalWithinTransaction`); this sweep only reads rows still sitting
 * `pending` past `expires_at` — nobody tried, so nobody wrote that — and reports them the same way. The one row it
 * does write `expired` is an install approval's, because its expiry is an outcome the install record audits. A question's
 * own `expireQuestions` already exists for exactly this (a tool-activity block recording `decision: "expired"`)
 * and is reused here rather than duplicated; it is idempotent, so a sweep that runs twice on the same question
 * writes that block once.
 */
export type ExpiryNoticeServices = Pick<NodeServices, "runtime" | "conductor" | "search" | "peerDelivery" | "taskDispatch"> & Partial<Pick<NodeServices, "projects" | "codingAgents">>;

/**
 * How far back the sweep looks for something that expired without anybody answering it.
 *
 * Bounded for the reason every inbox scan is: a node with years of history must not re-read all of it on every
 * tick. Wide enough that a sweep which missed a tick — the node was off, or this is the first one since start —
 * still catches what expired since the last time one actually ran.
 */
const EXPIRY_SCAN_WINDOW_MS = 24 * 60 * 60_000;

/** How many of the newest messages a scan reads. Matches the inbox's own bound, for the same reason. */
const RECENT_MESSAGES = 2000;

interface ExpiredApprovalRow {
  approval_id: string;
  task_id: string | null;
  operation_description: string;
  expires_at: string;
}

/**
 * Approvals still `pending` whose deadline has passed, each reported once.
 *
 * A task approval's conversation is its task's; a command approval's is wherever its card was written, found the
 * same way the inbox finds it for the still-open case. A capability approval (`task_id` and card both absent) has
 * no conversation to point at, so it is left out — the same reason the inbox never offers one without a card: a
 * pointer to nowhere is not a notice, it is noise. An install approval is the exception, settled below.
 *
 * A task approval also settles the task it belongs to, when that task is still `waiting_approval`: nobody
 * decided in time, so `run.approval_expired` is the honest terminal outcome rather than leaving the task parked
 * on a deadline that has already passed. Applied unconditionally and ignored when it fails - a task that moved on
 * some other way (cancelled, already resumed) has already left `waiting_approval`, and this sweep only reports
 * what nobody answered, it does not re-litigate a task that answered for itself in the meantime.
 */
function sweepExpiredApprovals(services: ExpiryNoticeServices, now: Instant): void {
  const since = new Date(Date.parse(now) - EXPIRY_SCAN_WINDOW_MS).toISOString();
  const rows = allRows<ExpiredApprovalRow>(
    services.runtime.db,
    `SELECT approval_id, task_id, operation_description, expires_at FROM approvals
       WHERE decision = 'pending' AND expires_at <= ? AND expires_at >= ?
       ORDER BY expires_at`,
    now,
    since,
  );
  if (rows.length === 0) return;
  // The titles are the owner's, in their language read now; each body is the request's own words, written when it was asked.
  const say = noticeText(ownerLocale(services.runtime)).expired;

  /*
   * An install the person's policy asked about has no conversation either, but it is not noise to leave out: the
   * person pressed Install and walked away, and nothing tells them it never happened. It becomes `expired` (and is
   * audited as such) here, once, and the notice says so without pointing anywhere but the inbox it is read in.
   */
  const expiredInstalls = expireInstallApprovals(
    services,
    rows.filter((row) => row.task_id === null),
  );
  for (const expired of expiredInstalls) {
    tryRecordNodeNotice(services, {
      sourceKind: "system",
      category: "alert",
      severity: "warning",
      title: say.install,
      body: expired.description,
      dedupKey: `expired:${expired.approvalId}`,
      at: now,
    });
    // A question a capability gap raised has a task waiting on it, which goes on without what was not answered.
    if (expired.gap !== undefined) {
      void resumeAfterGapDecision(services, {
        approvalId: expired.approvalId,
        packageId: expired.packageId,
        gap: expired.gap,
        answer: { ok: false, status: 409, code: "APPROVAL_EXPIRED", message: "nobody answered in time" },
      }).catch((cause: unknown) => {
        process.stderr.write(`capability gap: could not carry the conversation on: ${cause instanceof Error ? cause.message : String(cause)}\n`);
      });
    }
  }
  const settledInstalls = new Set(expiredInstalls.map((expired) => expired.approvalId));

  const cardConversations = findCardConversations(
    services,
    rows.filter((row) => row.task_id === null && !settledInstalls.has(row.approval_id)).map((row) => row.approval_id),
  );

  for (const row of rows) {
    if (settledInstalls.has(row.approval_id)) continue;
    if (row.task_id !== null) {
      const expired = applyTaskEvent(
        { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => now, newId: services.conductor.newId },
        row.task_id,
        "run.approval_expired",
      );
      // A task a peer handed over ended here: that peer's own task settles on it rather than waiting on.
      if (expired.ok && expired.changed) answerApprovalDecision(services, () => now)(row.task_id, "expired");
    }
    const conversationId =
      row.task_id === null ? cardConversations.get(row.approval_id) : getTask(services.runtime.db, row.task_id)?.conversationId;
    if (conversationId === undefined) continue;
    tryRecordNodeNotice(services, {
      sourceKind: "system",
      category: "alert",
      severity: "warning",
      title: say.approval,
      body: row.operation_description,
      conversationId,
      dedupKey: `expired:${row.approval_id}`,
      at: now,
    });
  }
}

/** The conversation each of these approval-card ids was written into, read from the newest messages. */
function findCardConversations(services: ExpiryNoticeServices, approvalIds: string[]): Map<string, string> {
  const found = new Map<string, string>();
  if (approvalIds.length === 0) return found;
  const wanted = new Set(approvalIds);
  const messages = allRows<{ conversation_id: string; document: string }>(
    services.runtime.db,
    `SELECT conversation_id, document FROM
      (SELECT rowid, conversation_id, document FROM messages ORDER BY rowid DESC LIMIT ?)
      WHERE document LIKE '%"approval-card"%'`,
    RECENT_MESSAGES,
  );
  for (const message of messages) {
    if (found.size === wanted.size) break;
    const record = parseJson<MessageRecord>(message.document, "messages.document");
    // SAFETY: as in inbox.ts's own card scan - a stored message is the node's own write, and only `type` and
    // `approvalId` are read here after `type` is checked.
    for (const block of record.blocks as unknown as Record<string, unknown>[]) {
      if (block.type !== "approval-card" || typeof block.approvalId !== "string") continue;
      if (!wanted.has(block.approvalId) || found.has(block.approvalId)) continue;
      found.set(block.approvalId, message.conversation_id);
    }
  }
  return found;
}

/**
 * The question ids a window of blocks shows as still waiting and past their own deadline.
 *
 * Mirrors the small detection `expireQuestions` (interactions.ts) does internally, kept separate here because
 * that function closes what it finds in the same call - there is no way to ask it "what would you close"
 * without it also writing the close. Recomputing it against the *windowed* set of blocks below, rather than
 * calling it and filtering the result, is what keeps a card outside the window from ever being read at all:
 * `expireQuestions` given only these blocks can only close a question this sweep actually looked at.
 */
function expiredCandidates(blocks: readonly MessageBlock[], now: Instant): string[] {
  const answered = new Set<string>();
  for (const block of blocks) {
    if (block.type !== "tool-activity" || block.name !== "ask_user_question") continue;
    const id = block.args.questionId;
    if (typeof id === "string" && id !== "") answered.add(id);
  }
  const expired: string[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    if (block.type !== "question-card" || seen.has(block.questionId)) continue;
    seen.add(block.questionId);
    if (answered.has(block.questionId)) continue;
    if (block.expiresAt !== undefined && block.expiresAt <= now) expired.push(block.questionId);
  }
  return expired;
}

/**
 * Questions still waiting whose deadline has passed, each closed (via `expireQuestions`) and reported once.
 *
 * Closing is not a side effect this sweep invents: a question left `waiting` past its `expiresAt` already reads
 * as closed everywhere else (`isWaiting` says so), and `expireQuestions` is the existing, idempotent way to make
 * the transcript agree by recording that nobody answered. This sweep is what makes that fact reach the person
 * instead of sitting silent in the conversation nobody is looking at.
 *
 * Two things this does that a direct call to `expireQuestions` would not:
 *
 *  - it only ever looks at blocks from messages inside the sweep's own window (`since` below), so a question
 *    card from weeks ago - well outside `RECENT_MESSAGES` worth of *recent* activity in an otherwise quiet
 *    conversation - is neither closed nor reported the first time this sweep happens to run past it;
 *  - it records the notice before writing the close. The dedup key (`expired:<id>`) makes recording it twice
 *    safe, so if the close write then fails, the next tick finds the same still-open, still-expired card and
 *    tries again - closing first would instead make the card "answered" for `expireQuestions`'s own purposes,
 *    and a notice that failed to write after that is gone for good.
 */
function sweepExpiredQuestions(services: ExpiryNoticeServices, now: Instant): void {
  const since = new Date(Date.parse(now) - QUESTION_TTL_MS - EXPIRY_SCAN_WINDOW_MS).toISOString();
  const messages = allRows<{ conversation_id: string; created_at: string; document: string }>(
    services.runtime.db,
    `SELECT conversation_id, created_at, document FROM
      (SELECT rowid, conversation_id, created_at, document FROM messages ORDER BY rowid DESC LIMIT ?)
      WHERE created_at >= ?`,
    RECENT_MESSAGES,
    since,
  );

  // The prompt has to be read from the card itself, before expiry closes it: `expireQuestions` reports only
  // which ids it closed, not what they asked. Every block in the window is kept, not only `question-card`
  // ones, because `expireQuestions` also needs the answer/cancel records to know a question is not actually
  // still open - both have to come from the same bounded window, or a windowed card could be reported
  // expired when it was in fact answered just outside it.
  const promptById = new Map<string, string>();
  const conversationByQuestionId = new Map<string, string>();
  const blocksByConversation = new Map<string, MessageBlock[]>();
  for (const message of messages) {
    const record = parseJson<MessageRecord>(message.document, "messages.document");
    const list = blocksByConversation.get(message.conversation_id);
    if (list === undefined) blocksByConversation.set(message.conversation_id, [...record.blocks]);
    else list.push(...record.blocks);
    for (const block of record.blocks) {
      const interaction = interactionFromBlock(block, message.conversation_id);
      if (interaction === undefined || promptById.has(interaction.questionId)) continue;
      promptById.set(interaction.questionId, interaction.prompt);
      conversationByQuestionId.set(interaction.questionId, message.conversation_id);
    }
  }

  const say = noticeText(ownerLocale(services.runtime)).expired;
  for (const conversationId of new Set(conversationByQuestionId.values())) {
    const windowedBlocks = blocksByConversation.get(conversationId) ?? [];
    for (const questionId of expiredCandidates(windowedBlocks, now)) {
      const prompt = promptById.get(questionId);
      tryRecordNodeNotice(services, {
        sourceKind: "system",
        category: "alert",
        severity: "warning",
        title: say.question,
        ...(prompt === undefined ? {} : { body: prompt }),
        conversationId,
        // Named, so the inbox can offer to ask it again (`noticeActionsFor`) and check that nobody has since.
        subject: { kind: "question", questionId, conversationId },
        dedupKey: `expired:${questionId}`,
        at: now,
      });
    }
    // `expireQuestions` is handed exactly this window's blocks, so it can only close what this sweep already
    // looked at and already recorded a notice for above - never a card outside the window.
    const deps = { ...interactionDepsFor(services, conversationId), now: () => now, blocks: () => windowedBlocks };
    expireQuestions(deps);
  }
}

/** One tick of the sweep: everything that expired unanswered, each reported once. Never throws. */
export function sweepExpired(services: ExpiryNoticeServices, now: Instant): void {
  // Also found here after a restart: a task the person allowed that had not started yet.
  releaseIsolationWaiters(services, now, (conversationId, text) => { appendHostReply(services, { conversationId, text, at: now }); });
  releaseFollowUps(services);
  sweepExpiredApprovals(services, now);
  sweepExpiredQuestions(services, now);
  sweepExpiredCredentialRequests(services, now);
}

/**
 * Start the periodic sweep. Unref'd, so it never keeps the process alive on its own, and stopped the same way
 * every other background interval on this node is: by the caller, when the node closes.
 */
export function startExpiryNoticeSweep(
  services: ExpiryNoticeServices,
  options: { intervalMs?: number; now?: () => Instant } = {},
): { stop: () => void } {
  const intervalMs = options.intervalMs ?? 60_000;
  const now = options.now ?? ((): Instant => new Date().toISOString() as Instant);
  const timer = setInterval(() => {
    try {
      sweepExpired(services, now());
    } catch (cause) {
      process.stderr.write(
        `expiry sweep: could not run (${cause instanceof Error ? cause.message : String(cause)})\n`,
      );
    }
  }, intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
