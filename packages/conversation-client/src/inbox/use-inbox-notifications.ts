import { useEffect, useRef, useState, type RefObject } from "react";

import { inboxTargetSchema, parseInboxNotificationsPreference, type InboxNotificationsPreference, type WaitingItem } from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { desktopBridge, hasDesktopChrome } from "../desktop-compact.ts";
import type { WindowModeAttribute } from "../input-modality.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { useNodeEvents } from "../use-node-events.ts";
import { classifyDesktopNotifyResult, recordDesktopNotifyStatus } from "./desktop-notify-status.ts";
import { NEAR_EXPIRY_MS, decideInboxNotifications, notificationName, stillToTell, type InboxNotifyCandidate } from "./inbox-notify-decide.ts";
import { waitingKey } from "./inbox-model.ts";

/**
 * The OS/web notification for #171.
 *
 * Everything DOM- or Electron-shaped lives here rather than in `inbox-notify-decide.ts`: which channel a
 * platform gets, whether the document currently has focus, and the two ways a click can open the inbox. The
 * decision of *whether* to notify stays in the pure module so it can be tested without any of this.
 *
 * This reads for itself rather than sharing the header mark's `/inbox/summary`: the mark only ever needs two
 * counts, and deciding a notification needs the full waiting/notice lists and the stored preference, which
 * `/inbox/summary` does not carry. It reads when the node says the inbox changed (`useNodeEvents`), and keeps a
 * hidden page's event stream open only while a notification could be shown. The `/inbox` read runs even while no channel could deliver
 * (no granted web permission, or both channels off): the set of ids already seen has to keep tracking what the
 * person could already see in the app, or turning notifications on mid-session would either flood them with
 * everything that arrived while it was off, or — re-seeding at that moment instead — silently swallow whatever
 * lands in the seconds right after they turned it on.
 */

interface NotifyState {
  initialized: boolean;
  knownIds: Set<string>;
  remindedNearExpiryIds: Set<string>;
}

/**
 * Whether the in-app inbox mark does not already cover this: the tab is hidden, the window has no focus, or
 * the window is collapsed to its orb/compact chrome, which is the same "minimal" reading the issue names.
 */
function isDocumentHidden(windowMode: WindowModeAttribute): boolean {
  if (windowMode === "orb" || windowMode === "compact") return true;
  if (typeof document === "undefined") return false;
  if (document.hidden) return true;
  return typeof document.hasFocus === "function" && !document.hasFocus();
}

function webNotificationApi(scope: unknown = globalThis): typeof Notification | undefined {
  if (typeof scope !== "object" || scope === null) return undefined;
  const candidate = (scope as { Notification?: unknown }).Notification;
  return typeof candidate === "function" ? (candidate as typeof Notification) : undefined;
}

/**
 * Whether a notice could be shown outside this page now, by the channel this platform has.
 *
 * A browser on a phone or a tablet shows one only through a service worker, which this page does not have: it offers
 * the same constructor and refuses it when it is used. Such a screen says no, so that the one notice goes to a screen
 * that can show it.
 */
function channelOpen(preference: InboxNotificationsPreference): boolean {
  if (hasDesktopChrome()) return preference.os && desktopBridge()?.notify !== undefined;
  if (/Android|iPhone|iPad|iPod/u.test(navigator.userAgent)) return false;
  return preference.web && webNotificationApi()?.permission === "granted";
}

/**
 * `renotify` has been in every shipping browser's Notification API for years, but this repo's `lib.dom.d.ts`
 * does not declare it on `NotificationOptions`. Extending locally keeps the real DOM type for everything else
 * instead of widening to `Record<string, unknown>` or sprinkling `as` casts at each use site.
 */
type WebNotificationOptions = NotificationOptions & { renotify?: boolean };

/**
 * A notification's id as an inbox target, or nothing when it is not one — an id with characters the target grammar does
 * not allow opens the inbox at the top rather than being sent on as something the node would refuse.
 */
export function inboxTargetOf(id: unknown): string | undefined {
  const parsed = inboxTargetSchema.safeParse(id);
  return parsed.success ? parsed.data : undefined;
}

export interface UseInboxNotificationsInput {
  client: GatewayClient;
  t: (key: MessageKey) => string;
  windowMode: WindowModeAttribute;
  /**
   * Focuses the window (desktop click already did) and opens the inbox — the same path the header mark uses — on the
   * notice or waiting item the notification was about (`inboxTargetSchema`), when the click said which.
   */
  onOpenInbox: (target?: string) => void;
  /**
   * The conversations that new notices belong to, once per poll that found any. Something the node said on its own —
   * a reminder, work an automation started — lands in its conversation and in the inbox together; this is how a
   * conversation that is open reads itself again rather than waiting for a reload.
   */
  onNoticesArrived?: (conversationIds: readonly string[]) => void;
  /**
   * Everything waiting for the person, on every poll. A state rather than an arrival, so a conversation that could not
   * show a card yet (a reply being written, a read that failed) is told again by the next poll.
   */
  onWaiting?: (waiting: readonly WaitingItem[]) => void;
  /** The person's other screens: which of the notices that arrived are this one's to show, and whether it could. */
  screens?: {
    tells: (notices: readonly string[]) => Promise<readonly string[]>;
    canNotify: RefObject<boolean>;
    /** The person is at this screen: it speaks for itself, and the others are told nothing. */
    attended?: () => boolean;
  };
  /** The spoken delivery cue of this page (`spoken-cue.ts`). */
  spoken?: { cue: () => void; available: () => boolean };
}

/**
 * Reads the inbox and the stored preference whenever the inbox changes, and delivers whatever
 * `decideInboxNotifications` says is new.
 *
 * The first poll after mount only seeds what already exists — nothing notifies for a backlog that predates
 * this window opening, the same reasoning the header mark itself does not treat pre-existing counts as new
 * events.
 */
export function useInboxNotifications({
  client,
  t,
  windowMode,
  onOpenInbox,
  onNoticesArrived,
  onWaiting,
  screens,
  spoken,
}: UseInboxNotificationsInput): void {
  const stateRef = useRef<NotifyState>({ initialized: false, knownIds: new Set(), remindedNearExpiryIds: new Set() });
  const onOpenInboxRef = useRef(onOpenInbox);
  onOpenInboxRef.current = onOpenInbox;
  const onNoticesArrivedRef = useRef(onNoticesArrived);
  onNoticesArrivedRef.current = onNoticesArrived;
  const onWaitingRef = useRef(onWaiting);
  onWaitingRef.current = onWaiting;
  const screensRef = useRef(screens);
  screensRef.current = screens;
  const spokenRef = useRef(spoken);
  spokenRef.current = spoken;
  const windowModeRef = useRef(windowMode);
  windowModeRef.current = windowMode;
  const tRef = useRef(t);
  tRef.current = t;

  // Desktop notifications are click-through: the main process sends one event for whichever notification was clicked,
  // carrying the id it was shown with, and the inbox opens on that item. A shell from before targets sends no payload,
  // and the inbox then opens at the top as it always did. Subscribed once, not per notification, and unsubscribed on
  // cleanup so a remount never leaves a second, stale listener behind.
  useEffect(() => {
    const bridge = desktopBridge();
    if (bridge?.onNotificationClicked === undefined) return;
    const unsubscribe = bridge.onNotificationClicked((clicked) => onOpenInboxRef.current(inboxTargetOf(clicked?.target)));
    return () => unsubscribe();
  }, []);

  const [remindAt, setRemindAt] = useState<number>();
  // Whether a notification could be shown now, which is what keeps a hidden page listening.
  const canTell = useRef(false);

  const deliver = (candidate: InboxNotifyCandidate, preference: InboxNotificationsPreference): void => {
    if (hasDesktopChrome()) {
      if (!preference.os) return;
      const bridge = desktopBridge();
      if (bridge?.notify === undefined) return;
      // Not an app-level error, but kept so Settings can say why an OS toggle that is on shows nothing.
      // Only the id travels with it: the payload passes through the operating system, and what the inbox shows for
      // it is read from the node when it opens.
      const target = inboxTargetOf(candidate.id);
      bridge.notify({ title: candidate.title, body: candidate.body ?? "", ...(target === undefined ? {} : { target }) }).then(
        (answer) => recordDesktopNotifyStatus(classifyDesktopNotifyResult(answer)),
        () => recordDesktopNotifyStatus({ kind: "failed" }),
      );
      return;
    }

    if (!preference.web) return;
    const NotificationApi = webNotificationApi();
    if (NotificationApi === undefined || NotificationApi.permission !== "granted") return;
    try {
      // `tag` is the same id `decideInboxNotifications` already tracks: a second notification for the same
      // waiting item or notice replaces the first tab's copy instead of stacking one per open tab, and
      // `renotify` re-alerts for the one case that id legitimately fires twice — the near-expiry reminder.
      const options: WebNotificationOptions = { tag: candidate.id, renotify: candidate.reason === "near-expiry" };
      if (candidate.body !== undefined) options.body = candidate.body;
      const shown = new NotificationApi(candidate.title, options);
      shown.onclick = () => {
        shown.close();
        window.focus();
        onOpenInboxRef.current(inboxTargetOf(candidate.id));
      };
    } catch {
      // A browser that throws from the constructor (permission revoked mid-session, a platform quirk) is
      // treated the same as one that silently drops it.
    }
  };


  const poll = (live: () => boolean): Promise<void> =>
    client
      .preferences()
      .then((preferencesAnswer) => {
        const preference = parseInboxNotificationsPreference(
          preferencesAnswer.preferences.find((entry) => entry.key === "inbox.notifications")?.value,
        );
        if (!live()) return undefined;
        return client.inbox().then((inboxAnswer) => ({ preference, inboxAnswer }));
      })
      .then((result) => {
        if (!live() || result === undefined) return;
        const { preference, inboxAnswer } = result;
        const among = screensRef.current;
        // A screen that can say it is a screen that can tell, also with both notification channels off.
        const open = channelOpen(preference) || (preference.spoken && spokenRef.current?.available() === true);
        if (among !== undefined) among.canNotify.current = open;
        if (canTell.current !== open) {
          canTell.current = open;
          client.events.review();
        }
        const state = stateRef.current;
        onWaitingRef.current?.(inboxAnswer.waiting);
        // Nothing is written when a waiting item comes close to expiring, so that moment is timed here.
        const due = inboxAnswer.waiting
          .map((item) => (item.expiresAt === undefined ? Number.NaN : Date.parse(item.expiresAt) - NEAR_EXPIRY_MS - Date.parse(inboxAnswer.readAt)))
          .filter((ms) => ms > 0);
        setRemindAt(due.length === 0 ? undefined : Date.now() + Math.min(...due));

        if (!state.initialized) {
          for (const notice of inboxAnswer.notices) state.knownIds.add(`notice:${notice.noticeId}`);
          for (const item of inboxAnswer.waiting) state.knownIds.add(waitingKey(item));
          state.initialized = true;
          return;
        }

        const arrivedIn = new Set<string>();
        for (const notice of inboxAnswer.notices) {
          if (notice.conversationId !== undefined && !state.knownIds.has(`notice:${notice.noticeId}`)) {
            arrivedIn.add(notice.conversationId);
          }
        }

        const now = new Date();
        const decided = decideInboxNotifications({
          preference,
          notices: inboxAnswer.notices,
          waiting: inboxAnswer.waiting,
          knownIds: state.knownIds,
          remindedNearExpiryIds: state.remindedNearExpiryIds,
          now: inboxAnswer.readAt,
          nowLocalMinutes: now.getHours() * 60 + now.getMinutes(),
          documentHidden: isDocumentHidden(windowModeRef.current),
          t: tRef.current,
        });
        state.knownIds = decided.seenIds;
        state.remindedNearExpiryIds = decided.remindedNearExpiryIds;
        const here = among?.attended?.() === true;
        if (here && decided.cues.length > 0) spokenRef.current?.cue();
        const cues = here ? [] : decided.cues;
        if (decided.candidates.length > 0 || cues.length > 0) {
          // Every open screen found the same thing just now; the node says which one of them tells the person.
          const arrived = [...new Set([...decided.candidates, ...cues].map(notificationName))];
          void (among?.tells(arrived) ?? Promise.resolve(arrived)).then(async (named) => {
            const isMine = (candidate: Pick<InboxNotifyCandidate, "id" | "reason">): boolean => named.includes(notificationName(candidate));
            const mine = decided.candidates.filter(isMine);
            const aloud = cues.filter(isMine);
            if ((mine.length === 0 && aloud.length === 0) || !live()) return;
            // Waiting for another screen can take over a minute, and the person may have dealt with it there.
            const inbox = among === undefined ? inboxAnswer : await client.inbox().catch(() => inboxAnswer);
            if (!live()) return;
            for (const candidate of stillToTell(mine, inbox)) deliver(candidate, preference);
            if (stillToTell(aloud, inbox).length > 0) spokenRef.current?.cue();
          });
        }
        if (arrivedIn.size > 0) onNoticesArrivedRef.current?.([...arrivedIn]);
      });

  useNodeEvents(client, {
    topics: ["inbox.changed"],
    load: poll,
    whileHidden: () => canTell.current,
  });
  const pollRef = useRef(poll);
  pollRef.current = poll;
  useEffect(() => {
    if (remindAt === undefined) return;
    let waiting = true;
    // A timer past 2^31 ms fires at once, and no approval lives that long.
    // A node that cannot answer is not a reason to notify about nothing; the next change reads again.
    const timer = setTimeout(() => void pollRef.current(() => waiting).catch(() => undefined), Math.min(Math.max(0, remindAt - Date.now()) + 50, 2 ** 31 - 1));
    return () => {
      waiting = false;
      clearTimeout(timer);
    };
  }, [remindAt]);
}
