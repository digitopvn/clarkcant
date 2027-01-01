import {
  type EffectCategory,
  type InboxResponse,
  type InboxSummary,
  type Instant,
  type LeftOut,
  type MessageRecord,
  type Notice,
  type WaitingItem,
} from "@clarkcant/contracts";
import { readDirectory, type DirectoryIndexState } from "@clarkcant/core";
import {
  allRows,
  countUnreadNotifications,
  latestMessagesContaining,
  listNoticeSuppressions,
  listNotifications,
  listSkippedVersions,
  listSnoozedNotifications,
  oneRow,
  openTaskFollowUps,
  parseJson,
} from "@clarkcant/storage";

import { listPendingInstallApprovals } from "./application/install-approval.ts";
import { listPendingCapabilityApprovals } from "./application/package-install.ts";
import { pendingCredentialRequests } from "./credential-requests.ts";
import { QUESTION_TTL_MS, pendingForConversation } from "./interactions.ts";
import { noticeActionsFor } from "./notice-actions.ts";
import { newPartsOf } from "./package-new-parts.ts";
import { noticeReachChange, noticeUnreadFields } from "./package-reach-change.ts";
import { CUT_MARK } from "./card-text.ts";
import { AGENT_FILES_DIGEST, AGENT_REQUEST_DIGEST } from "./coding-agents/agent-requests.ts";
import { askedOnce } from "./isolation-question.ts";
import { interactionDepsFor } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";

/**
 * What the inbox reads: what is waiting for the person, and the notices they have not dismissed.
 *
 * ## Waiting items are derived, every time
 *
 * Nothing here stores "this approval is pending". An approval's state is its row in `approvals`; the operation it
 * would run is the card in its transcript; a question's state is its card and the answer record that may follow
 * it. The inbox reads those back on each request, which costs a few bounded queries and buys the one property that
 * matters: it can never show an approval as open after it was decided on the card, or hide one the card still
 * shows. The alternative — a status row updated from every decision path — is a second copy of the truth, and the
 * copy is what drifts.
 *
 * ## Why the scans are bounded
 *
 * Every waiting thing has a deadline. A command approval expires with its row; a question with its card
 * (`QUESTION_TTL_MS`). So only recent messages can hold something still open, and neither scan reads history: both
 * read the newest `RECENT_MESSAGES` rows by `rowid`, the table's own b-tree, so a node with years of history reads
 * the same bounded window as a new one. A filter on `created_at` alone would not do that - the column has no index,
 * so it scans every message the node ever wrote, on a route the header polls every few seconds.
 *
 * The command-approval scan is also not narrowed by the approval's time, because the two clocks are not the same
 * event. A card's message is stamped when its turn wrote it, which is before the approval row
 * it carries is requested — a millisecond before in a fast turn, longer in a slow one. A window starting at the
 * approval's `requested_at` therefore misses the very card it is looking for.
 */
export type InboxServices = Pick<NodeServices, "runtime" | "conductor" | "search">;

/**
 * How many of the newest messages a scan reads, newest first by insertion order.
 *
 * An approval still in time was raised minutes ago, so its card is among the latest messages the node wrote unless
 * thousands were written since; that is the one case where an open approval is left to its card and not repeated
 * here. `rowid` order is the table's own b-tree, so the bound costs what it says whatever the history's size.
 */
const RECENT_MESSAGES = 2000;

const PENDING_CARD_ROWS = `FROM approvals WHERE task_id IS NULL AND decision = 'pending' AND expires_at > ?`;
// A task parked for an approval, or one still running whose coding agent asks to go past its limits.
const PENDING_TASK_ROWS = `FROM approvals JOIN tasks USING (task_id)
  WHERE decision = 'pending' AND expires_at > ? AND (state = 'waiting_approval'
    OR (state = 'running' AND operation_digest LIKE '${AGENT_REQUEST_DIGEST}%'))`;

/**
 * Does this conversation still have an approval the person can decide? Use the decision route's
 * per-conversation window so traffic elsewhere cannot push a live card out of view.
 */
export function hasPendingApproval(services: NodeServices, conversationId: string, now: Instant): boolean {
  const { db } = services.runtime;
  if (oneRow(db, `SELECT 1 ${PENDING_TASK_ROWS} AND conversation_id = ? LIMIT 1`, now, conversationId)) return true;
  // Skip the transcript entirely when there are no pending card approvals.
  if (!oneRow(db, `SELECT 1 ${PENDING_CARD_ROWS} LIMIT 1`, now)) return false;

  const pending = db.prepare(`SELECT 1 ${PENDING_CARD_ROWS} AND approval_id = ?`);
  return latestMessagesContaining(db, conversationId, '"approval-card"', RECENT_MESSAGES).some(({ blocks }) =>
    blocks.some((block) =>
      block.type === "approval-card" && typeof block.payload === "string" && typeof block.approvalId === "string" &&
      pending.get(now, block.approvalId) !== undefined,
    ),
  );
}

interface ApprovalRow {
  approval_id: string;
  operation_digest: string;
  operation_description: string;
  requested_at: string;
  expires_at: string;
}

/**
 * Command approvals the agent asked for in any conversation, still undecided and still in time.
 *
 * Found through their card rather than through the row alone: the card is where the operation's payload lives, and
 * `decideApprovalForNode` refuses an approval whose card it cannot find. A row with no card would be a button that
 * can only fail, so it is not offered. A capability approval from an install has no card and is read below instead;
 * an approval a dispatched task raised (`task_id` set) is read by `pendingTaskApprovals` below, through its own
 * decide route rather than through a card — a worker process never wrote one.
 */
function pendingCommandApprovals(services: InboxServices, now: Instant): WaitingItem[] {
  const rows = allRows<ApprovalRow>(
    services.runtime.db,
    `SELECT approval_id, operation_digest, operation_description, requested_at, expires_at
      ${PENDING_CARD_ROWS}
      ORDER BY requested_at`,
    now,
  );
  if (rows.length === 0) return [];
  const byId = new Map(rows.map((row) => [row.approval_id, row]));

  const messages = allRows<{ conversation_id: string; document: string }>(
    services.runtime.db,
    `SELECT conversation_id, document FROM
      (SELECT rowid, conversation_id, document FROM messages ORDER BY rowid DESC LIMIT ?)
      WHERE document LIKE '%"approval-card"%'
      ORDER BY rowid DESC`,
    RECENT_MESSAGES,
  );

  const items: WaitingItem[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    const record = parseJson<MessageRecord>(message.document, "messages.document");
    // SAFETY: a stored message's blocks are the node's own writes; only the fields read below are trusted, and each
    // is checked for its type before it is used.
    for (const block of record.blocks as unknown as Record<string, unknown>[]) {
      if (block.type !== "approval-card" || typeof block.approvalId !== "string") continue;
      const row = byId.get(block.approvalId);
      if (row === undefined || seen.has(row.approval_id)) continue;
      seen.add(row.approval_id);
      const command = commandOf(block.payload);
      const cut = command === undefined || command.length > COMMAND_MAX;
      items.push({
        kind: "command-approval",
        approvalId: row.approval_id,
        conversationId: message.conversation_id,
        description: row.operation_description,
        ...(command === undefined ? {} : { command: command.slice(0, COMMAND_MAX) }),
        ...(cut ? { leftOut: "command" as const } : {}),
        operationDigest: row.operation_digest,
        requestedAt: row.requested_at as Instant,
        expiresAt: row.expires_at as Instant,
      });
    }
  }
  return items;
}

/** The most of a command line the inbox carries. The card in the conversation has all of it. */
const COMMAND_MAX = 2_000;

/** The command line a card will run, read from its payload, so the decision is made on the words themselves. */
function commandOf(payload: unknown): string | undefined {
  if (typeof payload !== "string") return undefined;
  try {
    const parsed = JSON.parse(payload) as { command?: unknown };
    return typeof parsed.command === "string" && parsed.command !== "" ? parsed.command : undefined;
  } catch {
    return undefined;
  }
}

interface TaskApprovalRow {
  approval_id: string;
  task_id: string;
  conversation_id: string;
  operation_digest: string;
  operation_description: string;
  effect_category: string;
  requested_at: string;
  expires_at: string;
}

/**
 * Approvals a dispatched task raised through the execution-policy gate (`task-dispatch.ts`), still undecided and
 * still in time.
 *
 * Unlike a command approval, there is no card: the worker process that needed the capability has no way to write
 * one, and the approval exists only as its row in `approvals`. Decided through `POST
 * /tasks/:taskId/approvals/:approvalId/decide`, which re-checks the digest itself rather than a card's payload.
 *
 * Also read back against the task itself, not only the approval row: `decideTaskApprovalForNode` refuses a
 * decision once the task has left `waiting_approval` (cancelled, already resumed, already settled by expiry), so
 * an approval whose task moved on is not decidable even while its row still reads `pending` - the row alone is
 * a stale echo, not something to offer. A task that no longer exists is left out entirely rather than shown with
 * nowhere to point.
 */
function pendingTaskApprovals(services: InboxServices, now: Instant): WaitingItem[] {
  const rows = allRows<TaskApprovalRow>(
    services.runtime.db,
    `SELECT approval_id, task_id, conversation_id, operation_digest, operation_description, effect_category, requested_at, expires_at
       ${PENDING_TASK_ROWS}
       ORDER BY requested_at`,
    now,
  );
  const items: WaitingItem[] = [];
  for (const row of rows) {
    const leftOut = leftOutOf(row);
    items.push({
      kind: "task-approval",
      approvalId: row.approval_id,
      taskId: row.task_id,
      conversationId: row.conversation_id,
      description: row.operation_description,
      ...(leftOut === undefined ? {} : { leftOut }),
      operationDigest: row.operation_digest,
      effectCategory: row.effect_category as EffectCategory,
      requestedAt: row.requested_at as Instant,
      expiresAt: row.expires_at as Instant,
    });
  }
  return items;
}

/** What the question of a task leaves out: the writes an agent only names, or the end of a sentence that was cut to fit. */
function leftOutOf(row: Pick<TaskApprovalRow, "operation_digest" | "operation_description">): LeftOut | undefined {
  if (row.operation_digest.startsWith(AGENT_FILES_DIGEST)) return "changes";
  return row.operation_description.includes(CUT_MARK) ? "description" : undefined;
}

/** Questions the agent is waiting on, in conversations that asked one recently enough for it to still be open. */
function pendingQuestions(services: InboxServices, now: Instant): WaitingItem[] {
  const since = new Date(Date.parse(now) - QUESTION_TTL_MS).toISOString();
  const conversations = allRows<{ conversation_id: string }>(
    services.runtime.db,
    `SELECT DISTINCT conversation_id FROM
      (SELECT rowid, conversation_id, created_at, document FROM messages ORDER BY rowid DESC LIMIT ?)
      WHERE created_at >= ? AND document LIKE '%"question-card"%'`,
    RECENT_MESSAGES,
    since,
  ).map((row) => row.conversation_id);
  // The one kind of question without a time limit stands as long as the work it is about.
  const held = openTaskFollowUps(services.runtime.db, services.runtime.identity.nodeId).flatMap(({ state, conversationId }) => state === "held" ? [conversationId] : []);

  return [...new Set([...conversations, ...held])].flatMap((conversationId) =>
    pendingForConversation({ ...interactionDepsFor(services, conversationId), now: () => now }).map(
      (question): WaitingItem => ({
        kind: "question",
        questionId: question.questionId,
        conversationId,
        prompt: question.prompt,
        requestedAt: question.createdAt,
        ...(question.expiresAt === undefined ? {} : { expiresAt: question.expiresAt }),
      }),
    ),
  );
}

/**
 * Capability approvals an install left open: node-scoped, answered through the same route Settings uses. Read at the
 * inbox's own `now`, like the other two kinds, so all three agree on what is still in time.
 */
function pendingCapabilityApprovals(services: InboxServices, now: Instant): WaitingItem[] {
  return listPendingCapabilityApprovals(services, now).map((approval) => ({
    kind: "capability-approval",
    approvalId: approval.approvalId,
    packageId: approval.packageId,
    version: approval.version,
    ref: approval.ref,
    description: approval.description,
    operationDigest: approval.operationDigest,
    requestedAt: approval.requestedAt as Instant,
    expiresAt: approval.expiresAt as Instant,
  }));
}

/**
 * Everything waiting for the person, oldest request first, so the list reads in the order things were asked. What a
 * computer that cannot isolate commands makes the host ask is in it once, however many conversations and tasks wait.
 */
export function waitingItems(services: InboxServices, now: Instant): WaitingItem[] {
  const items: WaitingItem[] = [
    ...pendingCommandApprovals(services, now),
    ...pendingCapabilityApprovals(services, now),
    ...listPendingInstallApprovals(services, now),
    ...pendingTaskApprovals(services, now),
    ...pendingQuestions(services, now),
    ...pendingCredentialRequests(services, now).map((request): WaitingItem => ({ kind: "credential-request", ...request })),
  ];
  return askedOnce(items.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt)));
}

/**
 * The inbox at `now`. A snoozed notice is read back as it stands at that moment: out of `notices` and `unread` while
 * its time is ahead, back in both once it has passed — nothing runs when it comes due, so there is no timer to miss.
 */
export function readInbox(services: InboxServices, now: Instant, limit = 50): InboxResponse {
  const { db } = services.runtime;
  const principalId = services.runtime.identity.ownerPrincipalId;
  // Read once per inbox read, and only when an update notice needs it.
  let index: DirectoryIndexState | undefined;
  const directory = (): DirectoryIndexState => (index ??= readDirectory({ env: process.env, dataDir: services.runtime.dataDir }));
  const context = {
    nodeId: services.runtime.identity.nodeId,
    now,
    newParts: (packageId: string) => newPartsOf(services.runtime, packageId, directory()),
  };
  const withActions = (notice: Notice): Notice => {
    const isPackageUpdate = notice.category === "update" && notice.subject?.kind === "package";
    const reachChange = isPackageUpdate ? noticeReachChange(services.runtime, notice, directory()) : undefined;
    const unreadFields = isPackageUpdate ? noticeUnreadFields(notice, directory()) : undefined;
    const parts = notice.subject?.kind === "package-parts" ? context.newParts(notice.subject.packageId) : undefined;
    return {
      ...notice,
      actions: noticeActionsFor(db, principalId, notice, context),
      ...((parts?.state === "offered" || parts?.state === "listing-changed") && parts.view !== undefined ? { newParts: parts.view } : {}),
      ...(reachChange === undefined ? {} : { reachChange }),
      ...(unreadFields === undefined ? {} : { unreadFields }),
    };
  };
  return {
    waiting: waitingItems(services, now),
    notices: listNotifications(db, principalId, limit, now).map(withActions),
    unread: countUnreadNotifications(db, principalId, now),
    snoozed: listSnoozedNotifications(db, principalId, now).map(withActions),
    suppressions: listNoticeSuppressions(db, principalId),
    skippedVersions: listSkippedVersions(db, principalId),
    readAt: now,
  };
}

export function inboxSummary(services: InboxServices, now: Instant): InboxSummary {
  return {
    waiting: waitingItems(services, now).length,
    unread: countUnreadNotifications(services.runtime.db, services.runtime.identity.ownerPrincipalId, now),
  };
}
