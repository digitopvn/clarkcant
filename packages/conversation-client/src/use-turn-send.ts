import { useCallback, useEffect, useRef, useState } from "react";

import {
  GatewayError,
  replyWasCutOff,
  type GatewayClient,
  type ResolvedDataset,
  type SendMessageResult,
  type SnapshotPresentationResponse,
  type Timeline,
} from "./api.ts";
import { carriesMessage,  chipsAfterAnswer, readyAttachmentIds, readyChipIds, type AttachmentChip } from "./attachments.ts";
import { liveReferences } from "./composer-trigger.ts";
import type { ChosenReference } from "./use-composer-references.ts";
import { applyLiveEvent, type LiveSegment } from "./live-reply.ts";
import { followsAfterScroll, reportScroll, stillFollowsBottom, type ScrollReport } from "./follow-bottom.ts";
import { answerWidgetPerform } from "./frame-performs.ts";
import { holdsSent } from "./timeline-window.ts";
import { runAppIntentAtOnce, typedCommandRunAtOnce } from "./app-intents.ts";
import { ATTACHMENT_LIMITS, TURN_SCENE_VERSION, WEB_SESSION_ERRORS, type AppIntentDecision, type ComposerReference, type TurnSceneSent, type WebsiteReview, parseSlashCommand, websiteReviewIntent, websiteShotEditIntent } from "@clarkcant/contracts";
import type { MessageKey } from "./i18n/messages.ts";
import { websiteEditSaid } from "./website-preview-shots.ts";
import type { WebsiteEditSelection } from "./website-reviews.ts";
import type { TurnScreen } from "./workspace/turn-screen.ts";
import { refusalReason } from "./node-view-refusal.ts";

/** The node's own sentence for a refused send; the code in front of it belongs in a log, not the status line. */
function sendFailure(cause: unknown, t: (key: MessageKey) => string): string {
  // The path in the message is one on the person's own device, and what to do about it is theirs to read in their language.
  if (cause instanceof GatewayError && cause.code === WEB_SESSION_ERRORS.localPath) return t("webAccess.path.notOnNode");
  if (cause instanceof GatewayError) return refusalReason(cause);
  // fetch rejects with a TypeError when the request never reached the node ("Failed to fetch", "Load failed"): the
  // browser's own words, in English, say nothing about what was kept or what to do next.
  if (cause instanceof TypeError) return t("shell.send.unreachable");
  return refusalReason(cause);
}

export interface TurnSendState {
  busy: boolean;
  error: string | undefined;
  setError: (message: string | undefined) => void;
  /**
   * Whether the files on the composer are there because a command answered the last message: commands carry no
   * files, so they were kept for the next one, and the composer says so beside them.
   */
  chipsKept: boolean;
  /** The message the user just sent, drawn before the node has confirmed anything about it. */
  pendingUser: { text: string; files?: string[] } | undefined;
  /** The reply as it arrives, in the order the turn produces it. */
  live: LiveSegment[];
  /** The reply still has a row of its own to be drawn in: busy, and not yet stored. */
  writing: boolean;
  /**
   * Sends a message. With `references`, the message is a standalone one a surface composed — "Ask Clark" about a
   * notice — carrying exactly those references and leaving the composer as it was: the draft, its chips and its
   * references are the person's, and a message they did not write must not send or clear them.
   */
  send: (text: string, options?: SendOptions) => Promise<void>;
  /**
   * Stops the reply being written, answering whether one was running.
   *
   * The send that is waiting on it is not abandoned: the node ends the stream with its own record, the partial reply
   * labelled as stopped, and that is what replaces the live text. Cancelling the request here instead would drop the
   * record and leave the reader guessing what the node kept.
   */
  stop: () => Promise<boolean>;
  /**
   * Back to the start screen, with a new session.
   *
   * Deliberately not a delete: the conversation stays in the node's history, because that is a
   * record of what happened rather than a draft to discard. This only stops the interface from
   * showing it, and the next message opens a new one.
   */
  restartSession: () => void;
  /**
   * Captures the current conversation and turn. The check expires on a restart, a conversation change or a send,
   * so neither a late restart remark nor a notice lookup can interrupt newer work.
   */
  watchNewStart: () => () => boolean;
  /** The scroll container, and the reader's own decision to follow the bottom or not. */
  scroller: React.RefObject<HTMLDivElement | null>;
  /**
   * Whether the reader is at the bottom and following it, asked at the moment something arrives; the transcript keeps
   * them there when rows change height.
   */
  followsBottomNow: () => boolean;
}

export interface SendOptions {
  demo?: boolean;
  references?: readonly ComposerReference[];
  /** The files on the composer stay there, wherever they are: a command carries none. */
  leaveFiles?: boolean;
  /** A surface's own message that takes the files on the composer with it, because they are what it is about. */
  withFiles?: boolean;
  /** Only the person's typed request or the review's Retake button may refer to the open pictures of a website. */
  readWebsiteReview?: () => WebsiteReview | undefined;
  /** The same pictures, for the edits that stay on this page. */
  editWebsiteReview?: () => WebsiteEditSelection | undefined;
}

export interface TurnSendDeps {
  client: GatewayClient;
  /** What this page shows, for a message whose words point at something on it. */
  turnScreen?: TurnScreen;
  conversationId: string | undefined;
  setConversationId: (id: string | undefined) => void;
  onConversationReady: ((conversationId: string) => void) | undefined;
  onSessionReset: (() => void) | undefined;
  applyTimeline: (next: Timeline) => void;
  timeline: Timeline | undefined;
  setTimeline: (timeline: Timeline | undefined) => void;
  chips: readonly AttachmentChip[];
  dispatchChips: (action: { type: "sent"; chipIds: readonly string[] } | { type: "cleared" }) => void;
  /** The chips as they are now, read when a command's late answer could clear the ones attached after its Enter. */
  readChips: () => readonly AttachmentChip[];
  /** Stores files attached for the next message again in a new conversation, after a restart left theirs (`carryOver`). */
  carryChips: (chips: readonly AttachmentChip[]) => void;
  /**
   * What the person chose after `/` or `@`. A send carries the ones whose token is in the text it sends, so a message
   * sent from a suggestion chip or a card never picks up a reference that belongs to the draft.
   */
  chosenReferences: readonly ChosenReference[];
  /** The mini-app open or selected when the message is sent, which "save this as a tool" is about. */
  openMiniApp?: () => string | undefined;
  /** How many things the context tray holds, so "bỏ ảnh thứ hai" is read as about the tray only while it holds some. */
  trayItems?: () => number;
  /** A send the node accepted used them up; a refused one keeps them, with the draft, for the next try. */
  onReferencesSent: () => void;
  beginHeroExit: () => void;
  resetHero: () => void;
  setDatasets: (datasets: Record<string, ResolvedDataset>) => void;
  setSnapshots: (snapshots: Record<string, SnapshotPresentationResponse>) => void;
  setPendingIntent: (decision: AppIntentDecision | undefined) => void;
  /**
   * The one executor, run now rather than after the next render: `/new` during a reply goes home before anything typed
   * after it can land in the conversation being left.
   */
  runIntent: (decision: AppIntentDecision) => void;
  /** A short remark beside the composer, such as why a command typed during a reply has to wait for it. */
  onNotice: (text: string) => void;
  /**
   * Empties the composer draft once a send is accepted, and on a restart.
   *
   * A draft that outlives its send is one Enter away from sending the same message again, and in
   * Autonomous mode that repeats whatever the message asked for.
   */
  clearDraft: () => void;
  /** The composer draft as it is now, read when a command's late answer could clear it. */
  readDraft: () => string;
  /** A failed send puts the user's text back into the composer draft, beside what was typed meanwhile (`restoredDraft`). */
  onSendFailed: (originalText: string) => void;
  /** The reply was cut off on its way here, after the node took the message: the page goes on looking for the answer. */
  onCutOff?: () => void;
  /** The interface language, for a failure the node did not word itself. */
  t: (key: MessageKey) => string;
}

/**
 * The draft after a send gives its text back: what was typed while it was in flight stays, below the older text. A send
 * of files alone has no text, so it changes nothing.
 */
export function restoredDraft(current: string, restored: string): string {
  if (restored.trim() === "" || current === restored) return current;
  return current.trim() === "" ? restored : `${restored}\n${current}`;
}

/**
 * Sending a turn, and everything that follows from having sent one.
 *
 * The busy flag, the placeholder the user's own message draws as, the reply as it streams in, and
 * the scroll position's own decision to follow it or not, are one lifecycle: they start together
 * when `send` is called and they end together when the node answers or refuses. Splitting them
 * further would mean threading the same session generation guard through several hooks instead of
 * one.
 */
export function useTurnSend({
  client,
  turnScreen,
  conversationId,
  setConversationId,
  onConversationReady,
  onSessionReset,
  applyTimeline,
  timeline,
  setTimeline,
  chips,
  dispatchChips,
  readChips,
  carryChips,
  chosenReferences,
  openMiniApp,
  trayItems,
  onReferencesSent,
  beginHeroExit,
  resetHero,
  setDatasets,
  setSnapshots,
  setPendingIntent,
  runIntent,
  onNotice,
  clearDraft,
  readDraft,
  onSendFailed,
  onCutOff,
  t,
}: TurnSendDeps): TurnSendState {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [chipsKept, setChipsKept] = useState(false);
  // Once the person has removed the files that were kept, there is nothing left for the note to be about; a file added
  // after that is a new one, not one a command left behind.
  useEffect(() => {
    if (!chips.some((chip) => chip.state === "ready")) setChipsKept(false);
  }, [chips]);
  const [pendingUser, setPendingUser] = useState<{ text: string; files?: string[]; after: number } | undefined>(undefined);
  const [live, setLive] = useState<LiveSegment[]>([]);
  /** The node's record of the reply is in the timeline, though the stream it came on may not have closed yet. */
  const [replyStored, setReplyStored] = useState(false);
  /** Set by a reply that was cut off, until the node's record of its message has been read again. */
  const cutOff = useRef(false);
  useEffect(() => {
    if (!cutOff.current) return;
    cutOff.current = false;
    setPendingUser(undefined);
    setError(undefined);
  }, [timeline]);
  const scroller = useRef<HTMLDivElement>(null);
  /**
   * Whether the reader is at the bottom of the transcript.
   *
   * Following is something the reader chooses by being at the bottom, not a property of the
   * transcript: a streamed answer grows on every delta, and a view that follows it unconditionally
   * pulls the page back down each time someone scrolls up to read what came before.
   */
  const followBottom = useRef(true);
  /** Where the view was when the last scroll event was read, so a scroll not yet reported is not overruled. */
  const reported = useRef<ScrollReport>({ top: 0, layout: 0 });
  const followsBottomNow = useCallback((): boolean => {
    const node = scroller.current;
    if (node !== null && !stillFollowsBottom(followBottom.current, reported.current, node)) followBottom.current = false;
    return followBottom.current;
  }, []);
  /**
   * Which session the interface is showing.
   *
   * Incremented by a restart, and captured by anything that is about to write a result back. A
   * reply that arrives after the user restarted belongs to a conversation they have left, so it is
   * dropped rather than drawn into the fresh start screen.
   *
   * Only `restartSession` and unmounting increment it; a restart clears `busy` as it does. The busy guard at the end of
   * `send` depends on that: a send that finds the generation changed leaves `busy` alone because the restart already
   * reset it. Anything else that increments the generation on a mounted page must reset `busy` too, or a stale send
   * would leave Stop on screen for good.
   */
  const sessionGeneration = useRef(0);
  /** The replies still being read, so leaving a session or the page lets go of their connections. */
  const streams = useRef(new Set<AbortController>());
  const dropStreams = useCallback((): void => {
    for (const stream of streams.current) stream.abort();
    streams.current.clear();
  }, []);
  useEffect(() => () => {
    // A reply read by a page that is gone must not write into the one that replaced it.
    sessionGeneration.current += 1;
    dropStreams();
  }, [dropStreams]);
  /**
   * Moves on whenever the page leaves the start a restart made: another restart, a message sent, or a conversation
   * opened or created some other way (voice, a file). A remark about leaving that lands later is said only if this has
   * not moved since (`watchNewStart`).
   */
  const startMark = useRef(0);
  /** The conversation on screen now, for a late answer that must not point at the one the person is already in. */
  const conversationNow = useRef(conversationId);
  conversationNow.current = conversationId;
  useEffect(() => {
    if (conversationId !== undefined) startMark.current += 1;
  }, [conversationId]);
  const watchNewStart = useCallback((): (() => boolean) => {
    const mark = startMark.current;
    return () => startMark.current === mark;
  }, []);

  /*
   * Reading away from the bottom stops the following; coming back to it starts it again. A step of the transcript's own
   * glide, reported after more of the reply landed below, is neither (`followsAfterScroll`).
   */
  useEffect(() => {
    const node = scroller.current;
    if (node === null) return;
    const onScroll = (): void => {
      followBottom.current = followsAfterScroll(followBottom.current, reported.current, node);
      reported.current = reportScroll(node);
    };
    reported.current = reportScroll(node);
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => node.removeEventListener("scroll", onScroll);
  }, []);

  const send = useCallback(
    async (text: string, options: SendOptions = {}) => {
      const trimmed = text.trim();
      const standalone = options.references !== undefined;
      // Files can be the whole message: the person's own send with something ready and not kept for every message.
      const wordless = trimmed === "";
      if (wordless && (standalone || busy || options.leaveFiles === true || !carriesMessage(chips.filter((chip) => chip.state === "ready")))) return;
      // A surface's own message waits for the reply being written; only something the person typed can be a command.
      if (busy && standalone) return;
      // Keep a local edit out of the message stream. The composer can hold unrelated files and references.
      if (!standalone && options.editWebsiteReview) {
        const shown = conversationId ? options.editWebsiteReview() : undefined;
        // “The second picture” is about the open preview, unless the message has pictures of its own.
        const edit = websiteShotEditIntent(trimmed, chips.length ? undefined : shown?.count);
        if (edit) {
          const outcome = edit === "clarify" || !shown ? "unavailable" : shown.apply(edit);
          if (outcome === "applied") clearDraft();
          onNotice(websiteEditSaid(t, edit, outcome, shown?.count));
          return;
        }
      }
      if (busy) {
        /*
         * A command typed while a reply is being written, "dừng lại" above all.
         *
         * The node decides whether the sentence is a command, the same way it does for a click or a spoken one, and
         * the answer is carried out by the one executor. Anything that is not a command keeps its text in the
         * composer as before: a second turn cannot start until this one ends.
         */
        const slash = parseSlashCommand(trimmed);
        if (conversationId === undefined) {
          // The first message is still on its way, so there is no conversation yet to decide a command in: a slash
          // command waits in the draft like any other, and the person is told so rather than Enter doing nothing.
          if (slash !== undefined) onNotice(t("intents.commandWaits").replace("{command}", `/${slash.command}`));
          return;
        }
        /*
         * `/new` is the logo: the new conversation starts now, through the same path, and the node is told at the same
         * time. Waiting for its answer left a window in which a message typed next was checked as a command in the
         * conversation being left, and the late restart then emptied the composer. The node's read-back still says
         * that the reply goes on in the conversation left behind, which /sessions reopens; when the node cannot be told,
         * the page says what it knows itself: leaving did not stop that reply, and the conversation is kept.
         */
        const atOnce = typedCommandRunAtOnce(slash);
        if (atOnce !== undefined) {
          const left = conversationId;
          void runAppIntentAtOnce(atOnce, {
            ask: () => client.sendAppIntent({ text: trimmed, source: "chat", conversationId, trayItems: trayItems?.() }),
            run: runIntent,
            onRecorded: (decision) => onNotice(decision.readBack),
            onUnrecorded: () => onNotice(t("intents.newConversationKeptReplying")),
            watchStart: watchNewStart,
            // Sent, or elsewhere, before the node answered: the remark is gone, but where the reply went still holds.
            // Nothing is said once the person is back in that conversation, which then answers for itself.
            onMovedOn: () => {
              if (conversationNow.current !== left) onNotice(t("intents.leftConversationKept"));
            },
          });
          return;
        }
        const sameTurn = watchNewStart();
        const decision = await client
          .sendAppIntent({ text: trimmed, source: "chat", conversationId, trayItems: trayItems?.() })
          .catch(() => undefined);
        // The decision belongs to the turn that requested it, including its draft and notices.
        if (!sameTurn()) return;
        /*
         * `/settings` is an app intent and comes back as one. Any other slash command is answered in the
         * conversation, which has to wait for this reply: it stays in the draft, and the person is told why, rather than
         * Enter seeming to do nothing.
         */
        if (decision === undefined || decision.kind === "none") {
          if (slash !== undefined) onNotice(t(decision === undefined ? "intents.commandLookupFailed" : "intents.commandWaits").replace("{command}", `/${slash.command}`));
          return;
        }
        /*
         * The command stayed in the composer while the node read it, and the person may have edited it since: going home
         * on "về trang chủ" while they were already typing the next message. Text that is no longer the command is theirs,
         * so the intent runs now and the draft is put back after it, rather than the restart emptying it without a word.
         * Files attached since Enter are the next message's too: a restart that left the conversation they were stored in
         * has them stored again in the new one (`carryChips`), so "xem file này" does not point at a file that is gone.
         * One still uploading into the conversation left behind travels too, stored again from the bytes it was uploading.
         * This holds whether or not the text was edited.
         */
        const typedSince = readDraft();
        const edited = typedSince.trim() !== trimmed;
        const attachedSince = readChips().filter((chip) => !chips.some((was) => was.id === chip.id));
        if (edited || attachedSince.length > 0) {
          const generation = sessionGeneration.current;
          runIntent(decision);
          // The command's own sentence is not kept; only what came after it.
          if (edited) onSendFailed(typedSince);
          else clearDraft();
          if (sessionGeneration.current !== generation) carryChips(attachedSince);
          return;
        }
        clearDraft();
        setPendingIntent(decision);
        return;
      }

      // A selected file still uploading must remain with this draft, rather than being silently omitted from a turn.
      // The same for one that has not left this browser, which `useSendWithFiles` uploads first.
      const carriesFiles = (!standalone || options.withFiles === true) && options.leaveFiles !== true;
      if (carriesFiles && chips.some((chip) => chip.state === "checking" || chip.state === "local" || chip.state === "again")) return;

      // Capture before clearing the draft or following the new message moves the review off screen.
      const websiteReview = options.readWebsiteReview && conversationId && (standalone || !chips.length)
        && typeof websiteReviewIntent(trimmed) === "object" ? options.readWebsiteReview() : undefined;
      // The same moment, for the same reason: "cái bên trái" is about the screen the message is sent from.
      const pointing = standalone ? undefined : turnScreen?.forMessage(trimmed);
      setBusy(true);
      setError(undefined);
      startMark.current += 1;
      // Cleared here, after the guard above: a send refused for being empty or for arriving while
      // another turn is busy keeps its text. A send that fails later gets it back from `onSendFailed`.
      if (!standalone) {
        clearDraft();
        setChipsKept(false);
      }
      // Drawn from here rather than from the node's answer: the user's own message is not in
      // doubt, and waiting for the round trip to show it makes the interface feel slower than it
      // is.
      // In a conversation not read yet, an older message with the same words cannot be told from this one.
      setPendingUser({ text: trimmed, ...(wordless && { files: chips.filter((chip) => chip.state === "ready").map((chip) => chip.filename) }), after: timeline?.window?.toSequence ?? (conversationId === undefined ? -1 : Number.POSITIVE_INFINITY) });
      // Sending is a decision to be at the newest turn, whatever the view was doing before it.
      followBottom.current = true;
      if (scroller.current !== null) reported.current = reportScroll(scroller.current);
      setLive([]);
      setReplyStored(false);
      beginHeroExit();
      const generation = sessionGeneration.current;
      /** The node's answer, read once the stream has ended: it says whether a message was stored or a command answered. */
      let answered: SendMessageResult | undefined;
      try {
        const attachmentIds = carriesFiles ? readyAttachmentIds(chips) : [];
        const sentChipIds = carriesFiles ? readyChipIds(chips) : [];
        const references = options.references ?? liveReferences(trimmed, chosenReferences).map((entry) => entry.ref);
        const target = conversationId ?? (await client.createConversation("Conversation")).conversationId;
        // The user may have restarted while the conversation was being created or the model was
        // answering. Everything after this point belongs to the session they left.
        if (sessionGeneration.current !== generation) return;
        if (conversationId === undefined) {
          setConversationId(target);
          onConversationReady?.(target);
        }
        // "Đây là ảnh vừa chụp" with a picture on the message is about that one, so none is looked for.
        const taken = pointing?.captures === undefined || attachmentIds.length > 0 ? undefined : await turnScreen?.captures(target, pointing.captures, pointing.about);
        if (sessionGeneration.current !== generation) return;
        const stream = new AbortController();
        streams.current.add(stream);
        await client.streamMessage(
          target,
          trimmed,
          {
            signal: stream.signal,
            onTargets: (marks) => {
              if (sessionGeneration.current === generation) turnScreen?.show(marks);
            },
            onEvent: (event) => {
              // An action Clark asked a widget on this page to perform: handed to its mounted frame, and what the frame
              // answered is reported back, because the node is waiting to tell Clark. Not a transcript segment either.
              // Answered before the session check, always: a page that moved on says so (`SURFACE_GONE`) instead of
              // leaving the node to wait for a report that would never come.
              if (event.type === "widget-perform" || event.type === "widget-perform-unreadable") {
                void answerWidgetPerform(event, (performId, report) => client.reportWidgetPerform(performId, report), {
                  stale: sessionGeneration.current !== generation,
                });
                return;
              }
              if (sessionGeneration.current !== generation) return;
              // An agent-issued app-control action is not a transcript segment: it is handed straight
              // to the same `pendingIntent` slot a typed command uses, so it reaches the one executor
              // (`runAppIntent`) rather than being replayed from `live` on a later render.
              if (event.type === "host-control") {
                setPendingIntent(event.decision);
                return;
              }
              setLive((segments) => applyLiveEvent(segments, event));
            },
            onDone: (result) => {
              answered = result;
              if (sessionGeneration.current !== generation) return;
              // The node's own record replaces both placeholders in one update, so the reply is
              // never on screen twice: the stored message and the text that stood in for it change
              // together.
              applyTimeline(result.timeline);
              setPendingUser(undefined);
              setLive([]);
              // Busy lasts until the stream closes; the row standing in for the reply must not, or an empty
              // "thinking" row follows the stored reply.
              setReplyStored(true);
              // `/thinking high` changed what the next turn runs with; the statusline names it, so it reads it again.
              if (parseSlashCommand(trimmed)?.command === "thinking") client.notifyModelChange();
            },
          },
          {
            ...(options.demo === undefined ? {} : { demo: options.demo }), references: [...references],
            // Pictures that may be the ones meant are only asked about: the message does not carry them.
            attachmentIds: [...attachmentIds, ...(taken?.refused === null ? taken.attachmentIds : [])].slice(0, ATTACHMENT_LIMITS.maxPerMessage),
            ...(pointing && { turnScene: { version: TURN_SCENE_VERSION, snapshot: pointing.snapshot, captures: taken?.refused ?? null, ...(taken?.refused === "unsure" && { candidates: taken.attachmentIds as NonNullable<TurnSceneSent["candidates"]> }) } }),
            ...(websiteReview?.conversationId === target ? { websiteReview } : {}), openMiniApp: openMiniApp?.(), trayItems: trayItems?.(),
          },
        ).finally(() => streams.current.delete(stream));
        // Cleared only after the send succeeded: a failed send leaves the chips stored on the node,
        // so the person can press send again rather than attaching the same file a second time. A command the host
        // answered carries no files, so they stay for the next message, and the composer says why they are still there.
        // A reply from a session the person already restarted away from touches nothing here: the restart dropped that
        // session's chips, and the ones on screen now belong to the new conversation. Only the files this message
        // carried leave: one attached while the reply was being written belongs to the next message.
        if (sessionGeneration.current !== generation) return;
        if (!standalone) {
          const keep = attachmentIds.length > 0 && answered !== undefined && chipsAfterAnswer(answered) === "kept";
          if (keep) setChipsKept(true);
          else dispatchChips({ type: "sent", chipIds: sentChipIds });
          onReferencesSent();
        } else if (carriesFiles) dispatchChips({ type: "sent", chipIds: sentChipIds });
      } catch (cause) {
        if (sessionGeneration.current !== generation) return;
        if (replyWasCutOff(cause)) {
          // Taken, and being answered: the text and its files are the conversation's now. What stood in for the message
          // stays until the node's record of it is read again, so nothing the person wrote leaves the screen meanwhile.
          if (!standalone) {
            dispatchChips({ type: "sent", chipIds: carriesFiles ? readyChipIds(chips) : [] });
            onReferencesSent();
          } else if (carriesFiles) dispatchChips({ type: "sent", chipIds: readyChipIds(chips) });
          setLive([]);
          cutOff.current = true;
          setError(t("webAccess.reply.cutOff"));
          onCutOff?.();
          return;
        }
        // The draft is restored so a failed send does not lose the user's text. A standalone message was never in it.
        if (!standalone) onSendFailed(trimmed);
        setPendingUser(undefined);
        setLive([]);
        setError(sendFailure(cause, t));
        // The first message of a conversation took the start screen with it; refused, it leaves nothing in its place,
        // so the start screen comes back with the text, rather than an empty page with the composer at its foot.
        if ((timeline?.messages.length ?? 0) === 0) resetHero();
        return;
      } finally {
        // A send from a session the person already left has no say over this one: the restart ended its busy state,
        // and a newer send may be running in the new conversation.
        if (sessionGeneration.current === generation) setBusy(false);
      }

      // The done frame can arrive a render before the stream closes. Publish its command only after
      // clearing busy so a follow-up such as "Ask Clark" can send its own message.
      const decision = answered?.appIntent;
      if (decision !== undefined && decision.kind !== "none") setPendingIntent(decision);
    },
    [
      applyTimeline,
      beginHeroExit,
      busy,
      carryChips,
      chips,
      chosenReferences,
      clearDraft,
      client,
      conversationId,
      dispatchChips,
      onConversationReady,
      onCutOff,
      onNotice,
      onReferencesSent,
      onSendFailed,
      openMiniApp,
      trayItems,
      readChips,
      readDraft,
      resetHero,
      setConversationId,
      setPendingIntent,
      runIntent,
      t,
      timeline,
      turnScreen,
      watchNewStart,
    ],
  );

  const restartSession = useCallback((): void => {
    // Measured first, so the composer's return to the middle of the screen is a move rather than a
    // jump: a restart is the same layout change in the opposite direction.
    resetHero();
    sessionGeneration.current += 1;
    dropStreams();
    startMark.current += 1;
    setConversationId(undefined);
    setTimeline(undefined);
    setDatasets({});
    setSnapshots({});
    clearDraft();
    // A new conversation starts without the files that were waiting in the one left behind.
    dispatchChips({ type: "cleared" });
    setChipsKept(false);
    setError(undefined);
    setBusy(false);
    // Back to the start screen, with the orb returning to the middle: the phase is the same fact as
    // an empty timeline, and leaving it behind is what would strand the orb at the foot of the page.
    setPendingUser(undefined);
    setLive([]);
    onSessionReset?.();
  }, [clearDraft, dispatchChips, dropStreams, onSessionReset, resetHero, setConversationId, setDatasets, setSnapshots, setTimeline]);

  const stop = useCallback(async (): Promise<boolean> => {
    // Nothing to stop before the conversation exists or once the reply has ended: a quiet no-op, not an error.
    if (!busy || conversationId === undefined) return false;
    try {
      return (await client.stopTurn(conversationId)).stopped;
    } catch (cause) {
      setError(sendFailure(cause, t));
      return false;
    }
  }, [busy, client, conversationId, t]);

  // Once a read has brought the stored message, that one is the message on screen.
  const shownPending = pendingUser !== undefined && !holdsSent(timeline, pendingUser) ? pendingUser : undefined;

  return { busy, error, setError, chipsKept, pendingUser: shownPending, live, writing: busy && !replyStored, send, stop, restartSession, watchNewStart, scroller, followsBottomNow };
}
