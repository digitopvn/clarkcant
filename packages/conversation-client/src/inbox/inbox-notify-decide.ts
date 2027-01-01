import {
  NOTICE_BODY_MAX,
  NOTICE_TITLE_MAX,
  redactSecrets,
  type InboxNotificationGroup,
  type InboxNotificationsPreference,
  type Notice,
  type WaitingItem,
} from "@clarkcant/contracts";

import type { MessageKey } from "../i18n/messages.ts";
import { effectCategoryLabels, timeLeft, waitingKey } from "./inbox-model.ts";

/**
 * Which notice or waiting item earns an OS/web notification, apart from the polling and the delivery API so the
 * node-only suite can hold it.
 *
 * Deciding is pure: everything the outside world could disagree about — the clock, whether the document has
 * focus, which ids already fired — arrives as a parameter, and the caller (`use-inbox-notifications.ts`) is the
 * only place that reads `Date.now()`, `document.hidden` or `Notification`. That split is what makes "tắt một
 * nhóm thì không có thông báo cho nhóm đó" and "nhắc một lần khi việc chờ còn ≤ 1 phút" testable without a DOM.
 */

/** How close to expiry a waiting item has to be before it earns its one reminder. */
export const NEAR_EXPIRY_MS = 60_000;

/**
 * Which group a notice belongs to, in the product's own words rather than the wire's.
 *
 * A notice from another paired node, or one this node already tags `originNodeId`, is "other devices" even
 * though the pairing feature it will eventually come from (#170) is not built yet — the toggle exists ahead of
 * its producer on purpose (see `otherDevices` in `packages/contracts/src/preferences.ts`). `update` is its own
 * group because a person who wants to know about approvals but not about package updates is a common split.
 * `alert` (`apps/runtime/src/expiry-notices.ts`'s "expired without a decision" notices) belongs with
 * `waitingApprovals` rather than background results: it reports on the very approval or question that group's
 * toggle already covers, so a person who muted waiting-item notifications does not still hear about one expiring
 * unanswered. Everything else — a finished background task — is a "background result": the node did something
 * on its own and is reporting back.
 */
export function groupForNotice(notice: Notice): InboxNotificationGroup {
  if (notice.originNodeId !== undefined || notice.category === "message") return "otherDevices";
  if (notice.category === "update") return "updates";
  if (notice.category === "alert") return "waitingApprovals";
  return "backgroundResults";
}

/** Every waiting item is something the person must decide or answer, so every kind shares one group. */
const WAITING_GROUP: InboxNotificationGroup = "waitingApprovals";

/** A clock reading such as `"22:00"` into minutes since local midnight. */
export function minutesOfDay(time: string): number {
  const [hoursPart, minutesPart] = time.split(":");
  return Number.parseInt(hoursPart ?? "0", 10) * 60 + Number.parseInt(minutesPart ?? "0", 10);
}

/**
 * Whether `nowMinutes` falls inside a quiet-hours window that may cross midnight, such as 22:00 to 07:00.
 *
 * Equal bounds mean quiet hours cover nothing: a zero-width window is how the settings toggle expresses "off"
 * without a separate `enabled` check leaking into this function too.
 */
export function isWithinQuietHours(nowMinutes: number, startMinutes: number, endMinutes: number): boolean {
  if (startMinutes === endMinutes) return false;
  if (startMinutes < endMinutes) return nowMinutes >= startMinutes && nowMinutes < endMinutes;
  return nowMinutes >= startMinutes || nowMinutes < endMinutes;
}

/** Redacts, then bounds — in that order, so a secret that would have been cut off is still caught. */
function boundedText(text: string, max: number): string {
  const redacted = redactSecrets(text);
  return redacted.length > max ? `${redacted.slice(0, max - 1)}…` : redacted;
}

/**
 * A waiting item's title, reusing the exact words the inbox panel already renders for the same kind — a person
 * who glances at the OS notification and then opens the panel sees the same sentence twice, not two summaries
 * of the same thing that might not agree.
 *
 * A capability approval's title is its own plain-language `description`, the same text the panel's own
 * `cc-card-title` shows: the package id and capability ref are progressive disclosure behind the panel's own
 * `<details>`, so a notification that put them in the title would leak more than the panel's default row does.
 * A task approval's title names the category in the same shared label the rule editor and the panel use
 * (`effectCategoryLabels`), never the raw `EffectCategory` wire slug. An install approval's is the panel's own
 * "Install {name} {version}?" title, and its body what the listing says the package asks for.
 */
function installTitle(item: Extract<WaitingItem, { kind: "install-approval" }>, t: (key: MessageKey) => string): string {
  return t("inbox.install.title").replace("{name}", item.displayName).replace("{version}", item.version);
}

function waitingTitle(item: WaitingItem, t: (key: MessageKey) => string): string {
  switch (item.kind) {
    case "command-approval":
      return t("inbox.command.title");
    case "capability-approval":
      return boundedText(item.description, NOTICE_TITLE_MAX);
    case "install-approval":
      return boundedText(installTitle(item, t), NOTICE_TITLE_MAX);
    case "task-approval":
      return t("inbox.task.title").replace("{capability}", effectCategoryLabels(t)[item.effectCategory]);
    case "question":
      return t("inbox.question.title");
    case "credential-request":
      return t("inbox.credential.title");
  }
}

/**
 * A waiting item's body: the description or prompt a person already reads in the panel, never the raw
 * `command` a command-approval carries — that field exists so the card can run what it shows, not so a
 * notification can repeat it outside the app. A command approval's own `description` can still be model-written
 * text describing the command in ways that echo it, so its body is the same "time left" sentence the panel
 * shows underneath the card instead — internal to no one, and never the command.
 */
function waitingBody(item: WaitingItem, now: string, t: (key: MessageKey) => string): string | undefined {
  if (item.kind === "command-approval") return timeLeft(item.expiresAt, now, t);
  if (item.kind === "install-approval") {
    const asks =
      item.permissions.length === 0 ? t("inbox.install.asksNothing") : t("inbox.install.asks").replace("{permissions}", item.permissions.join(", "));
    return boundedText(asks, NOTICE_BODY_MAX);
  }
  const text = item.kind === "question" || item.kind === "credential-request" ? item.prompt : item.description;
  return text.length === 0 ? undefined : boundedText(text, NOTICE_BODY_MAX);
}

/** One thing this poll decided is worth telling the person about outside the app. */
export interface InboxNotifyCandidate {
  /** Stable across polls for the same underlying notice or waiting item — `notice:<id>` or the waiting key. */
  id: string;
  group: InboxNotificationGroup;
  title: string;
  body: string | undefined;
  /** A fresh item, or a waiting item close enough to expiry to earn its one reminder. */
  reason: "new" | "near-expiry";
}

export interface DecideInboxNotificationsInput {
  preference: InboxNotificationsPreference;
  notices: readonly Notice[];
  waiting: readonly WaitingItem[];
  /** Ids already known from an earlier poll — a known id notifies again only for a near-expiry reminder. */
  knownIds: ReadonlySet<string>;
  /** Waiting ids that already received their one near-expiry reminder. */
  remindedNearExpiryIds: ReadonlySet<string>;
  /** The instant this poll read the inbox, for comparing against a waiting item's `expiresAt`. */
  now: string;
  /** Minutes since local midnight at `now`, for quiet hours — kept separate so a test never has to fake a timezone. */
  nowLocalMinutes: number;
  /**
   * Whether the person cannot already see this from the in-app mark: the document is hidden, unfocused, or the
   * window is in orb/compact mode. When this is `false` the in-app mark already covers it and nothing here
   * should duplicate it outside the app.
   */
  documentHidden: boolean;
  t: (key: MessageKey) => string;
}

export interface DecideInboxNotificationsOutput {
  candidates: InboxNotifyCandidate[];
  /**
   * New background results worth saying aloud, whether or not the page is in front: ids only, since what is said never
   * carries what the result is. Empty unless the person turned speaking on.
   */
  cues: Pick<InboxNotifyCandidate, "id" | "reason">[];
  /** Every id present this poll, notices and waiting items alike — the caller's next `knownIds`. */
  seenIds: Set<string>;
  /** This poll's near-expiry reminders, already pruned to ids still present — the caller's next value, whole. */
  remindedNearExpiryIds: Set<string>;
}

/**
 * Decides which notices and waiting items earn a notification this poll.
 *
 * Membership tracking (`seenIds`) is unconditional: an item is "known" the first time it is seen regardless of
 * whether a group, quiet hours or the channel switches would have allowed a notification for it, so turning a
 * group back on never floods the person with everything that arrived while it was off. Only the *candidates*
 * list is gated by group, quiet hours, the document-hidden signal and having at least one channel enabled.
 */
export function decideInboxNotifications(input: DecideInboxNotificationsInput): DecideInboxNotificationsOutput {
  const { preference, notices, waiting, knownIds, t } = input;
  const seenIds = new Set<string>();
  const candidates: InboxNotifyCandidate[] = [];
  const cues: Pick<InboxNotifyCandidate, "id" | "reason">[] = [];

  const presentWaitingKeys = new Set(waiting.map(waitingKey));
  const remindedNearExpiryIds = new Set([...input.remindedNearExpiryIds].filter((id) => presentWaitingKeys.has(id)));

  const anyChannelEnabled = preference.os || preference.web;
  const quiet =
    preference.quietHours.enabled &&
    isWithinQuietHours(
      input.nowLocalMinutes,
      minutesOfDay(preference.quietHours.start),
      minutesOfDay(preference.quietHours.end),
    );
  const mayNotify = anyChannelEnabled && !quiet && input.documentHidden;

  for (const notice of notices) {
    const id = `notice:${notice.noticeId}`;
    seenIds.add(id);
    // Already read by the time this poll first sees it: a kind the person asked not to hear about (the node writes
    // those read), a dismissal brought back, or one read on another surface. Telling them about it again would be
    // the interruption they already had or already turned down. A snoozed notice comes back unread, so it does notify.
    if (knownIds.has(id) || notice.readAt !== undefined) continue;
    const group = groupForNotice(notice);
    if (!preference.groups[group]) continue;
    if (preference.spoken && !quiet && group === "backgroundResults") cues.push({ id, reason: "new" });
    if (!mayNotify) continue;
    candidates.push({
      id,
      group,
      title: boundedText(notice.title, NOTICE_TITLE_MAX),
      body: notice.body === undefined ? undefined : boundedText(notice.body, NOTICE_BODY_MAX),
      reason: "new",
    });
  }

  for (const item of waiting) {
    const id = waitingKey(item);
    seenIds.add(id);
    if (!mayNotify || !preference.groups[WAITING_GROUP]) continue;

    const msLeft = item.expiresAt === undefined ? undefined : Date.parse(item.expiresAt) - Date.parse(input.now);
    const nearExpiry = msLeft !== undefined && msLeft > 0 && msLeft <= NEAR_EXPIRY_MS && !remindedNearExpiryIds.has(id);
    const isNew = !knownIds.has(id);
    if (!isNew && !nearExpiry) continue;

    const reason = isNew ? "new" : "near-expiry";
    const title = reason === "near-expiry" ? `${t("inbox.notify.nearExpiry")}${waitingTitle(item, t)}` : waitingTitle(item, t);
    candidates.push({
      id,
      group: WAITING_GROUP,
      title,
      body: waitingBody(item, input.now, t),
      reason,
    });
    if (nearExpiry) remindedNearExpiryIds.add(id);
  }

  return { candidates, cues, seenIds, remindedNearExpiryIds };
}

/** One notification as every screen names it. The reminder about a thing is not the news of it. */
export const notificationName = ({ reason, id }: Pick<InboxNotifyCandidate, "reason" | "id">): string => `${reason}:${id}`;

/** Those of `candidates` that still wait for the person: not answered, read or put away on another screen meanwhile. */
export function stillToTell<T extends Pick<InboxNotifyCandidate, "id">>(candidates: readonly T[], inbox: { notices: readonly Notice[]; waiting: readonly WaitingItem[] }): T[] {
  const open = new Set([
    ...inbox.waiting.map(waitingKey),
    ...inbox.notices.filter(({ readAt }) => readAt === undefined).map(({ noticeId }) => `notice:${noticeId}`),
  ]);
  return candidates.filter(({ id }) => open.has(id));
}
