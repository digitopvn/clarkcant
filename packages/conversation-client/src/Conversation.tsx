import { type CSSProperties, type ReactElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  type AttachmentRef,
  type NoticeOperationId,
  type NoticeOperationSource,
  type OrbProfileName,
  type WaitingItem,
  attachmentRefSchema,
  nodeIdSchema,
  readNodeView,
} from "@clarkcant/contracts";

import type { GatewayClient, Timeline } from "./api.ts";
import type { SurfaceBlockRef } from "./blocks.tsx";
import { agentStateFrom, windowModeFrom } from "./input-modality.ts";
import type { ResolvedOrbProfile } from "./orb-profile.ts";
import { selectOrbProfileShown } from "./use-orb-profile.ts";
import { Markdown } from "./markdown.tsx";
import { Orb } from "./Orb.tsx";
import { DesktopContextTray } from "./DesktopContextTray.tsx";
import { onDesktopAway } from "./desktop-away.ts";
import { guardPresses } from "./press-guard.ts";
import { LocalPhotoTray, type LocalPhotos } from "./LocalPhotoTray.tsx";
import { useTypewriterPlaceholder } from "./typewriter.ts";
import { VoiceOverlay } from "./VoiceOverlay.tsx";
import { SettingsPanel } from "./settings/SettingsPanel.tsx";
import { WidgetLibrarySurface } from "./widget-library/WidgetLibrarySurface.tsx";
import { AgentView } from "./agents/agent-view.tsx";
import { ArtifactLibrary } from "./artifact-library/artifact-library.tsx";
import { requestDraft } from "./dashboard/draft-request.ts";
import { useLibraryHost } from "./artifact-library/use-library-host.ts";
import { applyLibraryAction } from "./widget-library/widget-library-state.ts";
import { COMPOSED, newestComposed } from "./saved-tools/newest-composed.ts";
import { useOpenSavedTool } from "./saved-tools/use-open-saved-tool.ts";
import { usePlaceWidget } from "./widget-library/use-place-widget.ts";
import { attachedPrompt, continuePrompt, explainPrompt } from "./selection.ts";
import { SelectionToolbar } from "./selection-toolbar.tsx";
import { DesktopControls, useDesktopWindow } from "./desktop-chrome.tsx";
import { DotGrid } from "./dot-grid.tsx";
import { returnFocusTarget } from "./Modal.tsx";
import { ConversationHeader, SettingsButton } from "./ConversationHeader.tsx";
import { InboxPanel } from "./inbox/inbox-panel.tsx";
import { canOpenOtherConversation, reconcileAlreadyRecorded, sanitizeReason, waitingWithoutCard } from "./inbox/inbox-model.ts";
import { useInboxNoticeActions } from "./inbox/use-inbox-notice-actions.ts";
import { useSpokenCue } from "./inbox/spoken-cue.ts";
import { useInboxNotifications } from "./inbox/use-inbox-notifications.ts";
import { ConversationHeroEmptyState } from "./ConversationHeroEmptyState.tsx";
import { ConversationComposerBar } from "./ConversationComposerBar.tsx";
import { ConversationPinSurfaces } from "./ConversationPinSurfaces.tsx";
import { ConversationLiveReplyRow } from "./ConversationLiveReplyRow.tsx";
import { followScrollBehavior, scrollAsTranscript } from "./follow-bottom.ts";
import { sweepLeftDrafts } from "./left-drafts.ts";
import { visibleVoiceReply } from "./live-reply.ts";
import { JumpToLatest } from "./VirtualTranscript.tsx";
import { StageShell } from "./stage/stage-shell.tsx";
import { StageTranscript } from "./stage/stage-transcript.tsx";
import { SurfaceViewStoreProvider, createSurfaceViewStore } from "./surface-view-state.tsx";
import { NoticeUndoRow } from "./NoticeUndoRow.tsx";
import { useAppearance } from "./use-appearance.ts";
import { chooseThemeShown, resetAppearanceShown } from "./appearance-actions.ts";
import { useTheme } from "./use-theme.ts";
import { useLocale } from "./i18n/use-locale.ts";
import { AgentAvatarProvider } from "./AgentAvatar.tsx";
import { LocaleProvider } from "./i18n/locale-context.tsx";
import { StopLatchBanner } from "./StopLatchBanner.tsx";
import { useConnectionStatus } from "./use-connection-status.ts";
import { useNodeEvents } from "./use-node-events.ts";
import { ConnectionNotice } from "./connection-notice.tsx";
import { useActiveModel } from "./use-active-model.ts";
import { modelSwitchShortcut, useModelAlias } from "./use-model-alias.ts";
import type { PhotoMicrophone, PhotoVoiceClient } from "./use-photo-voice.ts";
import { useDynamicSuggestions } from "./use-dynamic-suggestions.ts";
import { useInputModalityState } from "./use-input-modality-state.ts";
import { usePolicyModeState } from "./use-policy-mode-state.ts";
import { useConversationTimeline } from "./use-conversation-timeline.ts";
import { useHeroOrbLayout, ORB_BALL_RADIUS, ORB_DRAW_SIZE, ORB_RADIUS } from "./use-hero-orb-layout.ts";
import { useAttachmentComposer } from "./use-attachment-composer.ts";
import { useComposerReferences } from "./use-composer-references.ts";
import { useVoiceSession } from "./use-voice-session.ts";
import { useAppIntentSurfaces } from "./use-app-intent-surfaces.ts";
import { useTurnScreen } from "./use-turn-screen.ts";
import { restoredDraft, useTurnSend } from "./use-turn-send.ts";
import { useSendWithFiles } from "./use-send-with-files.ts";
import { useRememberedDraft, useSavedDraft } from "./use-saved-draft.ts";
import { useLookForReply, useRefreshOnReturn, useReplyElsewhere } from "./use-reply-elsewhere.ts";
import { useBlockActions } from "./use-block-actions.ts";
import { DiffReviewHost } from "./diff-review/diff-review-sheet.tsx";
import { createWebsiteReviews } from "./website-reviews.ts";
import { useComposerTextareaHeight } from "./use-composer-textarea-height.ts";
import { useSurfaceRenderer } from "./use-surface-renderer.tsx";
import { CanvasMark, CanvasPutProvider, OrbCanvasButton } from "./canvas/canvas-entry.tsx";
import { CanvasView } from "./canvas/canvas-view.tsx";
import type { CanvasHome } from "./canvas/canvas-widget.tsx";
import type { CanvasIntent } from "./canvas/canvas-intent.ts";
import { ChatSurface } from "./canvas/chat-surface.tsx";
import { LiveSurfacesProvider } from "./canvas/live-surfaces.tsx";
import { useCanvas } from "./canvas/use-canvas.ts";
import { carriesMessage, readyAttachmentIds, voiceAttachments } from "./attachments.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { LensOverlay } from "./lens/lens-overlay.tsx";
import { OrbAnswer, orbAnswer } from "./orb-tray/orb-answer.tsx";
import { useContextTray, type TrayCommand } from "./orb-tray/use-context-tray.ts";
import { PhoneWork } from "./workspace/projection/phone-work.tsx";
import { useScreenShape } from "./workspace/projection/screen-shape.ts";
import { ScreensNotice } from "./workspace/projection/screens-notice.tsx";
import { useScreens } from "./workspace/projection/use-screens.ts";
import { TurnMarksView } from "./workspace/turn-marks.tsx";
import { refusalReason } from "./node-view-refusal.ts";

/**
 * Conversation surface.
 *
 * One timeline, one composer, an optional pin shelf, and a status that never claims more
 * than it knows. There is no session picker and no sidebar, because the blueprint's
 * position is that the conversation is the interface: extra navigation is a cost the user
 * pays to learn the tool, not a feature.
 *
 * Two behaviours are load-bearing rather than cosmetic:
 *
 *   - **The status dot reports the gateway, not the model.** "Ready" means the runtime
 *     answered; it does not mean a provider credential is configured, and the empty state
 *     says so when nothing can answer.
 *   - **Suggestion chips are labelled as samples.** Clicking one runs a scripted recipe, so
 *     the label has to be visible before the click, not a footnote after it.
 *
 * The component itself is now a thin composition of hooks (`use-*.ts`, one state group per
 * concern) and presentational pieces (`Conversation*.tsx`, `TimelineMessageRow.tsx`). What used
 * to be one 2200-line function with 37 states is now the wiring between roughly a dozen focused
 * pieces, each of which can be read, tested and changed on its own.
 */
export interface ConversationProps {
  localPhotos?: LocalPhotos;
  client: GatewayClient;
  /** Pre-existing conversation, or `undefined` to create one on first send. */
  conversationId?: string;
  /**
   * The home the desktop shell handed this window over for. With it, the message being written is kept in this profile
   * through a restart, for this home only. A browser is not handed one.
   */
  homeId?: string;
  /** Injected so tests can assert behaviour without waiting on a wall clock. */
  onTimelineChange?: (timeline: Timeline) => void;
  /** Called once a conversation exists, so the host can remember it across reloads. */
  onConversationReady?: (conversationId: string) => void;
  /**
   * Called when the session is restarted, so the host can forget what it remembered.
   *
   * The conversation id lives in the host's storage rather than here, and a restart that left it
   * behind would be undone by the next reload: the start screen would appear, and then the old
   * conversation would come back. Clearing it is the host's job because remembering it is.
   */
  onSessionReset?: () => void;
  /** Loads an existing conversation on mount instead of starting empty. */
  initialAfter?: number;
  /**
   * The personalized orb, resolved by the host from the stored preferences.
   *
   * Passed down rather than read here: the conversation is rendered many times per turn, and a component
   * that fetched its own preferences would rebuild the orb's GPU program on whatever schedule its own
   * re-renders happened to follow.
   */
  orbProfile?: ResolvedOrbProfile;
  /**
   * Called after a settings write that changes the orb.
   *
   * Writing a profile has to change the orb that is on screen rather than the one that appears after a
   * reload, and only the host that resolved the profile can re-resolve it. Resolves with the profile now drawn,
   * and rejects when it could not be read back, so a caller never reports a change the screen did not make.
   */
  onOrbChange?: () => Promise<ResolvedOrbProfile>;
  /**
   * Whether this node has no model, so a turn that needs one would fail.
   *
   * Passed down rather than discovered here, because the answer comes from the node's own readiness report and
   * this surface has no business asking a second time. When it is true the empty state says what is missing and
   * offers the control that fixes it, which is the difference between a setup step and a dead end.
   */
  needsModel?: boolean;
  /**
   * Called when the person may just have given the node its model, so the host asks the node again. Without it the start
   * screen would go on saying a model is missing until a reload.
   */
  onSetupChange?: () => void;
  /**
   * Opens another conversation from the inbox, a command card or the start screen.
   *
   * The host owns which conversation is on screen, the way it owns remembering it, so switching is its job. Absent,
   * the inbox does not offer to open other conversations rather than offering a button that does nothing.
   */
  onOpenConversation?: (conversationId: string) => void;
}

/**
 * The keys of the questions the empty composer types at the user, one at a time, in the catalog's own order.
 *
 * Asked as questions rather than shown as commands, because the empty state is a prompt for what to
 * say and a list of instructions reads as a menu of the only four things that work.
 */
const PLACEHOLDER_PHRASE_KEYS = ["composer.placeholder.1", "composer.placeholder.2", "composer.placeholder.3"] as const;
/** How often one waiting card that is missing is read for. */
const CARD_READS_MAX = 3;

const NO_MESSAGES: Timeline["messages"] = [];

/** How far down the page an element is laid out, which a transform drawing it elsewhere does not change. */
const layoutTop = (element: HTMLElement | null): number =>
  element === null ? 0 : element.offsetTop + layoutTop(element.offsetParent as HTMLElement | null);

export function Conversation({
  client,
  localPhotos,
  conversationId: initialConversationId,
  homeId,
  onTimelineChange,
  onConversationReady,
  onSessionReset,
  orbProfile,
  onOrbChange,
  needsModel,
  onSetupChange,
  onOpenConversation,
}: ConversationProps): ReactElement {
  const modality = useInputModalityState();
  const { policyMode, refresh: refreshPolicyMode } = usePolicyModeState(client);
  const connection = useConnectionStatus(client);
  const { themeChoice, resolvedTheme, applyThemeChoice } = useTheme();
  const appearance = useAppearance(client);
  const localeState = useLocale();
  const { modelAlias, aliasModel, modelNote, cycleModel, selectModel } = useModelAlias(client, localeState.t);
  const active = useActiveModel(client);
  const activeModel = active?.model;
  const nodeId = active?.nodeId;
  const waitingForNode = active === undefined;

  const canvas = useCanvas(client, initialConversationId, localeState.t);
  const screenShape = useScreenShape();
  const turnScreen = useTurnScreen(client, canvas, localeState);
  const canvasReach = useMemo(() => ({ shownElsewhere: canvas.running }), [canvas.running]);
  const {
    conversationId,
    setConversationId,
    timeline,
    setTimeline,
    datasets,
    setDatasets,
    refreshDataset,
    snapshots,
    setSnapshots,
    applyTimeline,
    refreshTimeline,
    hasOlder,
    olderLoading,
    olderFailed,
    loadOlder,
    reportPresent,
    instanceById,
    imageUrl,
    mediaUrls,
  } = useConversationTimeline(client, initialConversationId, onTimelineChange, (missing) => {
    if (missing) onSessionReset?.();
    appIntents.setIntentNotice(localeState.t("shell.hero.conversationUnavailable"));
  }, canvasReach);
  /** The view state of this conversation's transcript surfaces, for the session (`surface-view-state.tsx`). */
  const surfaceViews = useMemo(() => createSurfaceViewStore(), [conversationId]);
  const pendingReviews = useMemo(() => createWebsiteReviews(conversationId), [client, conversationId]);
  const websiteReviews = useMemo(() => {
    if (waitingForNode) return { ...pendingReviews, waitingForNode };
    // A retry after an outage must not replace an active in-memory preview or upload.
    if (!pendingReviews.inUse() && conversationId && nodeId && nodeIdSchema.safeParse(nodeId).success) {
      try {
        return createWebsiteReviews(conversationId, { nodeId, storage: window.sessionStorage });
      } catch {
        // Some webviews deny access to session storage itself.
      }
    }
    return pendingReviews;
  }, [pendingReviews, conversationId, nodeId, waitingForNode]);

  const blocks = timeline?.messages ?? NO_MESSAGES;
  canvas.chat.current = { conversationId, messages: blocks };
  const pins = timeline?.pins ?? [];
  const focusedInstanceId = pins.find((pin) => pin.displayMode === "expanded")?.instanceId;
  // What is open on its own comes before what is only chosen on the canvas beside it, but not when the canvas covers it.
  const chatCovered = canvas.open && canvas.place === "instead";
  const expandedMiniApp = !chatCovered && canvas.presented === undefined && focusedInstanceId !== undefined && instanceById.get(focusedInstanceId)?.definitionId === COMPOSED ? focusedInstanceId : undefined;
  const miniAppNow = useRef<string | undefined>(undefined);
  miniAppNow.current = expandedMiniApp ?? canvas.miniApp;
  const openMiniApp = useCallback(() => canvas.workingView() ?? miniAppNow.current, [canvas.workingView]);

  const { heroPhase, shell, heroOrb, composerWrap, orbPlacement, beginHeroExit, resetHero } = useHeroOrbLayout(
    blocks.length,
    chatCovered,
  );

  /**
   * A counter that tells the header's background mark to read again now.
   *
   * The mark polls, because it is a glance at a number rather than a stream. Polling alone would miss work that is
   * shorter than the interval, so the action that starts work says so and the mark reads immediately instead of
   * waiting for the next tick.
   */
  const [backgroundTick, setBackgroundTick] = useState(0);
  /** The same, for the inbox mark: bumped when the inbox panel changed something the mark counts. */
  const [inboxTick, setInboxTick] = useState(0);
  /** Bumped when a notice changed from outside the inbox panel (a sentence), so an open panel reads again. */
  const [inboxPanelRefresh, setInboxPanelRefresh] = useState(0);
  /** What was being written here before a reload, a sign-in or a restart of the desktop app. */
  const keeping = { webSession: client.isWebSession, homeId };
  const remembered = useRememberedDraft(keeping, initialConversationId);
  const [draft, setDraft] = useState(remembered.text);
  /** The draft as last drawn, for a send whose late answer has to know whether it was edited since (`readDraft`). */
  const draftNow = useRef(draft);
  draftNow.current = draft;

  /**
   * The control that opened the expanded live view.
   *
   * Focus has to come back somewhere specific when that view closes: a keyboard user who lands on
   * `<body>` after Escape has to re-navigate the whole page to get where they were.
   */
  const liveTrigger = useRef<HTMLElement | null>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const askAboutLatestNotice = useRef<(() => Promise<void>) | undefined>(undefined);
  const recordEffectOutcome = useRef<((effectId: string, outcome: "confirmed" | "failed") => Promise<void>) | undefined>(
    undefined,
  );
  const actOnNotice = useRef<((noticeId: string, action: NoticeOperationId, source?: NoticeOperationSource) => Promise<string>) | undefined>(
    undefined,
  );
  /** The newest message on screen, kept for the moment a dismissal runs (see `latestMessageId` below). */
  const latestMessageId = useRef<string | undefined>(undefined);
  latestMessageId.current = blocks.at(-1)?.messageId;
  /** The hidden file input the `+` button opens, so the button itself is a real `<button>`. */
  const attachmentInput = useRef<HTMLInputElement>(null);

  useComposerTextareaHeight(composerInput, draft);

  const {
    chips,
    dispatchChips,
    dragging,
    setDragging,
    addFiles,
    uploadHeld,
    removeChip,
    addStored,
    carryOver,
  } = useAttachmentComposer({
    holdFiles: client.isWebSession,
    remembered: remembered.chips,
    client,
    conversationId,
    onConversationCreated: (id) => {
      setConversationId(id);
      onConversationReady?.(id);
    },
    onErrorCleared: () => setError(undefined),
    t: localeState.t,
  });

  /**
   * The context tray: these chips, and what the desktop brought in and nobody attached yet. Taking a file out here also
   * takes it out of what the open microphone is about, which only a session that is choosing files cannot follow.
   */
  const pickingFiles = useRef<readonly string[]>([]);
  const takeChip = useCallback((id: string): void => {
    if (pickingFiles.current.includes(id)) closeVoice.current();
    removeChip(id);
  }, [removeChip]);
  const closeVoice = useRef<() => void>(() => undefined);
  const contextTray = useContextTray({ chips, dispatchChips, addFiles, uploadHeld, removeChip: takeChip, conversationId, locale: localeState.locale, t: localeState.t });
  const trayCount = useRef(0);
  trayCount.current = contextTray.count;
  /** When the command being carried out was sent or began to be said: it is about the tray as it was then. */
  const trayAskedAt = useRef<number | undefined>(undefined);

  useSavedDraft({ keeping, client, conversationId, text: draft, chips, remembered: remembered.chips, dispatchChips });

  /** The chips as last drawn, for a send whose late answer has to know which were attached since (`readChips`). */
  const chipsNow = useRef(chips);
  chipsNow.current = chips;

  const references = useComposerReferences({ client, conversationId, draft, setDraft, input: composerInput });

  // Typed words this browser set down for a note or a form that was never drawn again go after a week.
  useEffect(() => sweepLeftDrafts(), []);

  /*
   * A file a widget in a detached window attached: the desktop hands it to this window, which owns the composer. Only
   * into the conversation it was attached in — a window that has since moved to another one does not take it.
   */
  useEffect(() => {
    const bridge = (window as unknown as { clarkcant?: { onArtifactAttached?: (listener: (payload: unknown) => void) => () => void } }).clarkcant;
    if (typeof bridge?.onArtifactAttached !== "function") return;
    return bridge.onArtifactAttached((payload) => {
      const pushed = payload as { conversationId?: unknown; attachmentRef?: unknown } | undefined;
      if (pushed === undefined || conversationId === undefined || pushed.conversationId !== conversationId) return;
      const parsed = readNodeView(attachmentRefSchema, pushed.attachmentRef);
      if (!parsed.success) return;
      const { attachmentId, filename, mime, sizeBytes } = parsed.data;
      addStored({ attachmentId, filename, mime, sizeBytes });
    });
  }, [addStored, conversationId]);

  const elsewhere = useReplyElsewhere(timeline);
  const {
    busy,
    error,
    setError,
    chipsKept,
    pendingUser,
    live,
    writing,
    send: sendNow,
    stop,
    restartSession,
    watchNewStart,
    scroller,
    followsBottomNow,
  } = useTurnSend({
    client,
    turnScreen: turnScreen.screen,
    conversationId,
    setConversationId,
    onConversationReady,
    onSessionReset,
    applyTimeline,
    timeline,
    setTimeline,
    chips,
    dispatchChips,
    readChips: () => chipsNow.current,
    carryChips: carryOver,
    chosenReferences: references.chosen,
    openMiniApp,
    trayItems: () => {
      trayAskedAt.current = performance.now();
      return trayCount.current;
    },
    onReferencesSent: references.clear,
    beginHeroExit,
    resetHero,
    t: localeState.t,
    setDatasets,
    setSnapshots,
    setPendingIntent: (decision) => appIntents.setPendingIntent(decision),
    runIntent: (decision) => appIntents.runIntent(decision),
    onNotice: (text) => appIntents.setIntentNotice(text),
    clearDraft: () => setDraft(""),
    readDraft: () => draftNow.current,
    onSendFailed: (originalText) => {
      setDraft((current) => restoredDraft(current, originalText));
      connection.doubt();
    },
    onCutOff: elsewhere.follow,
  });
  /**
   * A reply this page did not ask for, or lost sight of: it is waited for, and can be stopped, like its own. A message
   * sent meanwhile goes to the node, which joins it to that reply or answers it next, as it does for any second client.
   */
  const awaited = elsewhere.running && !busy;
  useLookForReply(awaited, refreshTimeline);
  useRefreshOnReturn(client.isWebSession && !busy, refreshTimeline);
  /*
   * What the node or another surface writes here - a command line, an automation, a channel, another tab - is read as
   * it happens, and so is a package or service coming or going, which decides what a widget's buttons can do. While
   * this page's own reply streams it is left until the reply is done.
   */
  const writtenMeanwhile = useRef(false);
  useNodeEvents(client, {
    topics: ["conversation.updated", "readiness.changed"],
    enabled: conversationId !== undefined,
    readOnStart: false,
    fallbackMs: 0,
    accepts: (event) => event.conversationId === undefined || event.conversationId === conversationId,
    load: () => {
      if (busy) writtenMeanwhile.current = true;
      else refreshTimeline();
    },
  });
  useEffect(() => {
    if (busy || !writtenMeanwhile.current) return;
    writtenMeanwhile.current = false;
    refreshTimeline();
  }, [busy, refreshTimeline]);
  const send = useSendWithFiles({
    chips,
    uploadHeld,
    send: sendNow,
    busy,
    readDraft: () => draftNow.current,
    onPickFirst: () => appIntents.setIntentNotice(localeState.t("webAccess.files.pickFirst")),
  });

  /*
   * A widget button's call or workflow that is still waiting on the node is something this conversation is doing, so
   * Stop is offered for it as for a reply, and reaches the same node stop: that stops the reply and every action running
   * in the conversation. The button then says what the stop meant for its effect.
   */
  const [actionRunning, setActionRunning] = useState(false);
  const stopConversation = (): void => {
    if (busy) {
      void stop();
      return;
    }
    if ((awaited || actionRunning) && conversationId !== undefined) {
      void client.stopTurn(conversationId).catch((cause: unknown) => setError(refusalReason(cause)));
    }
  };

  const soleReference = references.live.length === 1 && !chips.length ? references.live[0]?.ref : undefined;
  const {
    voiceOpen,
    voiceOpening,
    voiceReply: spoken,
    setVoiceReply,
    setVoiceOpen,
    selectedFiles,
    selectedProject,
    openVoiceWithProject,
    websiteReview,
    websiteEdit,
    openVoiceWithFiles,
    talkAboutFiles,
    voiceSessionKey,
    compactSurface,
    openVoice,
    scheduleVoiceRefresh,
  } = useVoiceSession({
    client,
    conversationId,
    project: soleReference?.kind === "project" && !busy && !actionRunning ? soleReference : undefined,
    watchNewStart,
    websiteReviews,
    onConversationCreated: (id) => {
      setConversationId(id);
      onConversationReady?.(id);
    },
    onOpenFailed: (message) => appIntents.setIntentNotice(message),
    refreshTimeline,
    t: localeState.t,
  });

  /** Whether a notice could be shown outside this page, kept by the hook that shows them. */
  const canNotify = useRef(false);
  /** The voice view is open and its session failed or ended, so the person is not talking here. */
  const [voiceOver, setVoiceOver] = useState(false);
  /** The microphone of the photo editor, which is a talk like any other. */
  const [photoMicrophone, setPhotoMicrophone] = useState<PhotoMicrophone>();
  /** The one that was closed because the person went on elsewhere: "go on here" is about that photo, while it is open. */
  const photoLeft = useRef<PhotoMicrophone>(undefined);
  const screens = useScreens({
    client,
    clientId: canvas.clientId,
    conversationId,
    voice: voiceOpening || (voiceOpen && !voiceOver) || photoMicrophone !== undefined,
    canNotify,
    onLetGo: () => {
      photoLeft.current = photoMicrophone;
      photoMicrophone?.stop();
      setVoiceOpen(false);
    },
    open: () => (photoLeft.current?.again() === true ? undefined : openVoice()),
  });
  const { talk } = screens;
  const askFirst = (open: () => void): void => void talk(open);
  /** Where the keyboard was when the person asked to talk. It goes back there, unless they chose to type instead. */
  const talkedFrom = useRef<Element | null>(null);
  const talkFromHere: typeof talk = (open) => {
    if (!voiceOpen) talkedFrom.current = document.activeElement;
    return talk(open);
  };
  const talked = useRef(false);
  useEffect(() => {
    if (talked.current && !voiceOpen && document.activeElement === document.body) returnFocusTarget(talkedFrom.current)?.focus({ preventScroll: true });
    talked.current = voiceOpen;
  }, [voiceOpen]);
  const openVoiceNow = useRef(openVoice);
  openVoiceNow.current = openVoice;
  const photoVoice = useMemo<PhotoVoiceClient>(
    () => ({
      openVoiceSession: (options) => client.openVoiceSession(options),
      talk: (open) => {
        // Closing the photo while the node is still being asked takes the press back. Only "go on here", pressed on the
        // question after that, is a wish to talk without the photo.
        let pressed = true;
        void talk(() => (open() || pressed ? undefined : openVoiceNow.current())).finally(() => void (pressed = false));
      },
      onMicrophone: setPhotoMicrophone,
    }),
    [client, talk],
  );
  closeVoice.current = () => setVoiceOpen(false);
  pickingFiles.current = selectedFiles?.pickWhileSpeaking === true ? selectedFiles.chipIds : [];
  /*
   * Asking out loud about what is in the tray. The ordinary microphone never carries a file, so this opens a session that
   * does, once everything asked for is with the message. It takes the place of an ordinary one that is already open.
   *
   * Attaching can take a while. Closing the Orb, letting the microphone go, hiding the window or locking the computer meanwhile takes the
   * request back: the things stay in the tray, and nothing listens until the person asks again.
   */
  const [talkAsked, setTalkAsked] = useState(false);
  const talkTurn = useRef(0);
  const dropTalk = useCallback((): void => {
    talkTurn.current += 1;
    setTalkAsked(false);
  }, []);
  useEffect(() => {
    if (!voiceOpen) dropTalk();
  }, [dropTalk, voiceOpen]);
  useEffect(() => onDesktopAway(dropTalk), [dropTalk]);
  // A widget that changes its height moves what is around it: the host's decisions are not taken by a run of presses.
  useEffect(guardPresses, []);
  useEffect(() => {
    if (!talkAsked || (voiceOpen && chips.some((chip) => chip.state === "checking"))) return;
    setTalkAsked(false);
    // The Orb was closed, the window hidden or the talk went to another screen meanwhile: nothing opens by itself.
    if (document.hidden || !voiceOpen) return;
    const files = voiceAttachments(chips.filter((chip) => chip.state === "ready"));
    if (files !== undefined) talkAboutFiles(files);
  });
  const { press: pressTray, run: runTray } = contextTray;
  const waitingCount = contextTray.rows.filter((row) => row.state === "suggested" || row.chip.state === "local").length;
  const talkAboutTray = (): void => {
    if (waitingCount === 0) {
      setTalkAsked(true);
      return;
    }
    const turn = talkTurn.current;
    // One press, and its words say both: attach these and listen. What could not be attached is said in the tray instead.
    void pressTray({ kind: "tray.attach" }).then((attached) => {
      if (attached && turn === talkTurn.current) setTalkAsked(true);
    });
  };
  const microphoneOn = useRef(false);
  const [listening, setListening] = useState(false);
  const onMicrophone = useCallback((on: boolean) => {
    if (microphoneOn.current && !on) dropTalk();
    microphoneOn.current = on;
    setListening(on);
  }, [dropTalk]);
  const voiceFollowsTray = selectedFiles !== undefined && selectedFiles.pickWhileSpeaking !== true;
  const followsTray = useRef(voiceFollowsTray);
  followsTray.current = voiceFollowsTray;
  /** The same commands typed or said. "Attach these", said to an open microphone, is about what is said next. */
  const commandTray = useCallback(async (command: TrayCommand): Promise<string> => {
    const turn = talkTurn.current;
    const said = await runTray(command, trayAskedAt.current);
    if (command.kind === "tray.attach" && microphoneOn.current && !followsTray.current && turn === talkTurn.current) setTalkAsked(true);
    return said;
  }, [runTray]);

  const voiceReply = visibleVoiceReply(spoken, blocks);
  // Both streams follow the same reader's choice. A spoken reply never owns the typed send's busy state.
  useEffect(() => {
    const node = scroller.current;
    // The start screen with no model yet keeps the card that says so in view instead (below).
    if (node === null || !followsBottomNow() || (heroPhase === "shown" && needsModel === true)) return;
    scrollAsTranscript(node, { top: node.scrollHeight, behavior: followScrollBehavior(node) });
  }, [followsBottomNow, live, pendingUser, scroller, timeline, voiceReply]);

  // The start screen is read rather than followed: the card that says a model is missing, and fixes it, is in view,
  // the nearest way there and never past its top. The room above it is still being laid out when it arrives, so it is
  // brought back whenever that room changes.
  useEffect(() => {
    const node = scroller.current;
    if (node === null || heroPhase !== "shown" || needsModel !== true) return;
    const setup = node.querySelector<HTMLElement>("[data-needs-model]");
    if (setup === null) return;
    const room = new ResizeObserver(() => {
      if (!followsBottomNow()) return;
      // Where the card is laid out, not where its entrance is drawing it.
      const at = layoutTop(setup) - layoutTop(node);
      const top = Math.min(at, Math.max(node.scrollTop, at + setup.offsetHeight - node.clientHeight));
      scrollAsTranscript(node, { top, behavior: "instant" });
    });
    // Observing reports both once straight away.
    room.observe(node);
    room.observe(setup);
    return () => room.disconnect();
  }, [followsBottomNow, heroPhase, needsModel, scroller]);

  const desktop = useDesktopWindow();
  const askedAbout = screens.asking;
  const { ask: askWindow, collapsed: windowCollapsed } = desktop;
  useEffect(() => {
    // The small Orb window has no room for a question, and a press that shows nothing looks like one that did nothing.
    if (askedAbout !== undefined && windowCollapsed) askWindow({ type: "expand" });
  }, [askWindow, askedAbout, windowCollapsed]);
  const orbSettings = useRef<HTMLButtonElement>(null);
  const [settingsVoiceHost, setSettingsVoiceHost] = useState<HTMLDivElement | null>(null);
  const switchGuard = {
    busy,
    voiceOpen: voiceOpen || voiceOpening,
    draftNonEmpty: draft.trim() !== "",
    hasAttachments: chips.length > 0,
  };
  const dynamicSuggestions = useDynamicSuggestions(
    client,
    heroPhase === "shown",
    canOpenOtherConversation(switchGuard),
    onOpenConversation,
    localeState.locale,
  );
  const appIntents = useAppIntentSurfaces({
    requestMode: desktop.ask,
    currentMode: desktop.currentMode,
    windowMode: desktop.mode,
    fullScreen: desktop.fullScreen,
    t: localeState.t,
    client,
    canvas: canvas.intents,
    clientId: canvas.clientId,
    lens: turnScreen.lens,
    tray: commandTray,
    conversationId,
    replying: busy,
    restartSession,
    watchNewStart,
    attachmentInput,
    setVoiceOpen,
    // Reuses the same path the voice button already takes, so a `voice.open` intent - from a click, a
    // typed command, or the main agent's `control_app` - ensures a conversation exists first exactly as
    // clicking the button does. A surface that could not open is a failed run, not a done one.
    openVoice: async () => {
      const failed = await talkFromHere(openVoice);
      if (failed !== undefined) throw new Error(failed);
    },
    // "Dừng lại", typed or said, reaches the same call as the Stop button.
    stopTurn: () => stopConversation(),
    // Read through a ref: the inbox actions need this hook's own inbox state, so they are made below it.
    askAboutLatestNotice: async () => {
      await askAboutLatestNotice.current?.();
    },
    // "It took effect", typed or said, reaches the same person-only route as the inbox's two buttons.
    recordEffectOutcome: async (effectId, outcome) => {
      await recordEffectOutcome.current?.(effectId, outcome);
    },
    // "Dismiss the latest notification", typed or said: the notice's own action, through the route the panel uses.
    actOnNotice: async (noticeId, action, source) => {
      if (actOnNotice.current === undefined) throw new Error(localeState.t("shell.intent.notInbox"));
      return actOnNotice.current(noticeId, action, source);
    },
    // Read when a dismissal runs: by then Clark's reply about it is the newest message, and its Undo goes under it.
    latestMessageId: () => latestMessageId.current,
    // The hotkey's own switches, so the alias and note on screen follow an agent's switch too.
    cycleModel,
    selectModel,
    /*
     * The orb style an agent or a spoken request asks for, saved with the same preference write the Settings
     * control makes and then shown with the same refresh. Offered only when the host can refresh the orb: a
     * style that was saved but not drawn until the next reload would make "done" untrue on screen.
     *
     * "Done" waits for the refresh to answer with the style now drawn; see `selectOrbProfileShown`.
     */
    ...(onOrbChange === undefined
      ? {}
      : {
          selectOrbProfile: (profile: OrbProfileName) =>
            selectOrbProfileShown(profile, {
              write: (name) => client.writePreference("orb.profile", name),
              refresh: onOrbChange,
              t: localeState.t,
            }),
        }),
    /*
     * The theme, stored through the preference write the theme picker makes and redrawn through the same appearance
     * read; light and dark through the same call as the Settings control. See `appearance-actions.ts`.
     */
    setTheme: (themeRef: string, themeName: string | undefined) =>
      chooseThemeShown(themeRef, themeName, {
        write: (ref) => client.writePreference("experience.themeRef", ref),
        refresh: appearance.refresh,
        t: localeState.t,
      }),
    setColorScheme: applyThemeChoice,
    resetAppearance: () =>
      resetAppearanceShown({
        write: (ref) => client.writePreference("experience.themeRef", ref),
        refresh: appearance.refresh,
        t: localeState.t,
        applyColorScheme: applyThemeChoice,
      }),
    openMiniApp,
    latestComposed: () => newestComposed(timeline),
  });
  const { clickIntent, openSettings, setWidgetLibrary } = appIntents;
  /** Straight to where a model is added. A window that could not grow to show it says so beside the composer. */
  const openModelSettings = useCallback(() => {
    void openSettings("ai").catch((cause: unknown) => setError(refusalReason(cause)));
  }, [openSettings]);
  // A model is added in Settings or on a card in the conversation, so either one is a reason to ask again, and only
  // while the node is known to have none.
  const settingsOpen = appIntents.uiCheckOpen;
  const written = timeline?.messages.length ?? 0;
  useEffect(() => {
    if (needsModel === true && !settingsOpen) onSetupChange?.();
  }, [needsModel, onSetupChange, settingsOpen, written]);
  const saveAsTool = useCallback((instanceId: string) => clickIntent("tools.save", { savedToolSource: instanceId }), [clickIntent]);
  const openSavedTool = useOpenSavedTool({
    client,
    conversationId,
    onConversationCreated: (id) => {
      setConversationId(id);
      onConversationReady?.(id);
    },
    applyTimeline,
    onOpened: () => setWidgetLibrary((current) => applyLibraryAction(current, { kind: "close" })),
  });
  const placeWidget = usePlaceWidget({
    client,
    conversationId,
    onConversationCreated: (id) => {
      setConversationId(id);
      onConversationReady?.(id);
    },
    applyTimeline,
    onPlaced: (instanceId) => {
      setWidgetLibrary((current) => applyLibraryAction(current, { kind: "close" }));
      // The library closed over a screen that is gone, so focus goes to what was added: its button that opens it.
      // Two frames, so that the closing library has handed focus back before it is taken here.
      requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-open-live="${instanceId}"]`)?.focus()));
    },
  });
  // Asking Clark for a widget is a message of its own: it takes neither the draft nor the files with it. While a reply
  // is being written it waits in the composer instead, so it is never dropped.
  const askForWidget = (text: string): void => {
    if (busy) setDraft((current) => (current.trim() === "" ? text : `${current}\n${text}`));
    else void send(text, { references: [] });
  };
  // Read by the library while it reads back through the conversation, after each page is drawn.
  const newestLibraryHistory = useRef({ messages: blocks, hasOlder, olderFailed });
  newestLibraryHistory.current = { messages: blocks, hasOlder, olderFailed };
  const library = useLibraryHost({
    conversationId,
    onOpenConversation,
    maySwitch: canOpenOtherConversation(switchGuard),
    openSavedTool: (toolId) => appIntents.setWidgetLibrary((current) => applyLibraryAction(current, { kind: "open", mode: "browse", tools: { view: "tool", toolId } })),
    history:
      timeline === undefined
        ? undefined
        : {
            messages: () => newestLibraryHistory.current.messages,
            hasOlder: () => newestLibraryHistory.current.hasOlder,
            olderFailed: () => newestLibraryHistory.current.olderFailed,
            loadOlder,
          },
    setDraft,
    composerInput,
    showComposer: () => setVoiceOpen(false),
    t: localeState.t,
    turn: { busy, sentText: pendingUser?.text, segments: live, stop },
  });

  /**
   * What the agent is doing, as one state rather than several flags a stylesheet would have to combine.
   *
   * Every input is a state a hook above already holds. Nothing is promoted to `success`: there is
   * no real completion signal here yet, and a state published without one is the interface
   * claiming to know something it does not.
   */
  const noticeActions = useInboxNoticeActions({
    client,
    busy,
    watchTurn: watchNewStart,
    inboxOpen: appIntents.inboxOpen,
    closeInbox: () => appIntents.setInboxOpen(false),
    send,
    insertReference: references.insert,
    composerInput,
    t: localeState.t,
    refreshTimeline,
    onInboxChanged: () => setInboxTick((tick) => tick + 1),
    refreshInboxPanel: () => setInboxPanelRefresh((tick) => tick + 1),
    locale: localeState.locale,
  });
  askAboutLatestNotice.current = noticeActions.askAboutLatestNotice;
  // A typed command arrives while the voice screen is closed, a spoken one while it is open: that is the surface the
  // person answered from, and the node records it beside the answer. A press says so itself.
  actOnNotice.current = (noticeId, action, source) => noticeActions.actOnNotice(noticeId, action, source ?? (voiceOpen ? "voice" : "chat"));
  // The same rule for "it took effect", typed or said.
  recordEffectOutcome.current = async (effectId, outcome) => {
    try {
      await noticeActions.reconcile(effectId, outcome, voiceOpen ? "voice" : "chat");
    } catch (cause) {
      throw new Error(
        reconcileAlreadyRecorded(cause)
          ? localeState.t("inbox.reconcileFailed.already")
          : localeState.t("inbox.reconcileFailed").replace("{reason}", sanitizeReason(cause) ?? localeState.t("inbox.reason.unavailable")),
        { cause },
      );
    }
  };

  const agentState = agentStateFrom({
    failed: error !== undefined,
    listening,
    busy,
    tooling: live.some((segment) => segment.kind === "tool"),
    responding: live.some((segment) => segment.kind === "text" || segment.kind === "reasoning"),
  });

  const blockActions = useBlockActions({
    client,
    conversationId,
    timeline,
    applyTimeline,
    refreshTimeline,
    setError,
    send: (text, options) => void send(text, options),
    websiteReviews,
    replying: busy || actionRunning || voiceOpen,
    t: localeState.t,
    runIntent: appIntents.runIntent,
    // An install the execution policy asked about waits in the inbox; the marketplace card leads there.
    openInbox: (target) => appIntents.clickIntent("inbox.open", { inboxTarget: target }),
    onInboxChanged: () => setInboxTick((tick) => tick + 1),
    openModelSettings,
    ...(onOpenConversation === undefined
      ? {}
      : {
          // The same guard as the inbox's button: a switch must not drop a draft, files or a voice session unasked.
          openConversation: (id: string) => {
            if (id !== conversationId && !canOpenOtherConversation(switchGuard)) {
              appIntents.setIntentNotice(localeState.t("inbox.openConversation.blocked"));
              return;
            }
            onOpenConversation(id);
          },
        }),
    newConversation: restartSession,
    addFiles,
    chips,
  });

  const renderSurface = useSurfaceRenderer({
    t: localeState.t,
    client,
    conversationId,
    timeline,
    instanceById,
    snapshots,
    datasets,
    refreshDataset,
    imageUrl,
    mediaUrls,
    applyTimeline,
    setError,
    liveTrigger,
    onActionsRunningChange: setActionRunning,
    onSaveTool: saveAsTool,
  });
  /** The same renderer, making way in the transcript for a widget the canvas is drawing. */
  const renderChatSurface = useCallback(
    (input: SurfaceBlockRef) => (
      <ChatSurface instanceId={input.instanceId} canvas={canvas.controller}>
        {renderSurface(input)}
      </ChatSurface>
    ),
    [canvas.controller, renderSurface],
  );

  // The button does what "đánh số lên" does.
  const numberScreen = useCallback(() => {
    try {
      turnScreen.lens.run({ kind: "lens.open" });
    } catch (cause) {
      appIntents.setIntentNotice(refusalReason(cause));
    }
  }, [appIntents.setIntentNotice, turnScreen.lens]);
  const keepNumbered = useCallback(
    (itemIds: string[]) => {
      turnScreen.lens.close();
      void canvas.controller.run({ kind: "canvas.select", canvasItemIds: itemIds as NonNullable<CanvasIntent["canvasItemIds"]> }).catch((cause: unknown) => appIntents.setIntentNotice(refusalReason(cause)));
    },
    [appIntents.setIntentNotice, canvas.controller, turnScreen.lens],
  );

  // What Clark answered while the chat is closed, or still waits to be told, is on the Orb with the buttons it has here.
  const orbOpenedAfter = useRef<string | undefined>(undefined);
  if (!voiceOpen) orbOpenedAfter.current = blocks.at(-1)?.messageId;
  const answered = voiceOpen ? orbAnswer(blocks, orbOpenedAfter.current, blockActions.answeredQuestions ?? []) : undefined;
  const readyChips = chips.filter((chip) => chip.state === "ready");
  const trayFiles = voiceAttachments(readyChips);
  const trayNow = { items: contextTray.count, attachmentIds: trayFiles?.attachmentIds ?? [], filenames: trayFiles?.filenames ?? [] };

  const shownInstanceId = canvas.presented ?? focusedInstanceId;
  turnScreen.shown.current = { scroller, shownInstanceId, attachmentIds: readyAttachmentIds(chips) };
  const attachArtifact = useCallback(
    ({ attachmentId, filename, mime, sizeBytes }: AttachmentRef) => addStored({ attachmentId, filename, mime, sizeBytes }),
    [addStored],
  );
  const canvasHome = useMemo<CanvasHome>(
    () => ({
      client,
      conversationId,
      renderSurface,
      instanceById,
      messages: blocks,
      views: surfaceViews,
      applyTimeline,
      refreshTimeline,
      liveRefresh: appIntents.liveRefresh,
      onAttachArtifact: attachArtifact,
    }),
    [client, conversationId, renderSurface, instanceById, blocks, surfaceViews, applyTimeline, refreshTimeline, appIntents.liveRefresh, attachArtifact],
  );
  const pinnedBeside = useMemo(
    () => (canvas.place === "beside" ? { ...canvas.controller, running: canvas.running } : undefined),
    [canvas.controller, canvas.place, canvas.running],
  );
  const wasCollapsed = useRef(false);
  const wasDesktopSettings = useRef(false);
  useLayoutEffect(() => {
    // Returning from Settings remounts the Orb buttons, so the modal's saved opener is gone.
    if (!appIntents.desktopSettings && !voiceOpen) {
      if (wasDesktopSettings.current && desktop.mode === "orb") orbSettings.current?.focus({ preventScroll: true });
      if ((wasCollapsed.current || wasDesktopSettings.current) && !desktop.collapsed) {
        composerInput.current?.focus({ preventScroll: true });
      }
    }
    wasCollapsed.current = desktop.collapsed;
    wasDesktopSettings.current = appIntents.desktopSettings;
  }, [appIntents.desktopSettings, desktop.collapsed, desktop.mode, voiceOpen]);
  const windowMode = windowModeFrom({
    desktopMode: desktop.mode,
    compactSurface,
    voiceOpen,
    hasFocusedPin: focusedInstanceId !== undefined,
  });
  // The node wrote something in these conversations by itself; the open one is read again when it is among them.
  const readAgainIn = (conversationIds: readonly string[]): void => {
    if (conversationId !== undefined && conversationIds.includes(conversationId)) refreshTimeline();
  };
  // What waits for the person here can be newer than the last read. Read again only while its card is missing, since a
  // read that brings nothing still moves the page under the person; a reply being written is left to bring its own.
  const cardReads = useRef(new Map<string, number>());
  const showWaiting = (waiting: readonly WaitingItem[]): void => {
    // No timeline at all is a conversation not read yet, such as one an attachment or Voice has just opened.
    if (busy || conversationId === undefined || (timeline !== undefined && timeline.conversationId !== conversationId)) return;
    const missing = waitingWithoutCard(waiting, conversationId, timeline?.messages ?? [])
      // A card further back than the pages held would otherwise be asked for on every poll.
      .filter((key) => (cardReads.current.get(key) ?? 0) < CARD_READS_MAX);
    if (missing.length === 0) return;
    for (const key of missing) cardReads.current.set(key, (cardReads.current.get(key) ?? 0) + 1);
    refreshTimeline();
  };
  const spokenCue = useSpokenCue({
    locale: localeState.locale,
    text: localeState.t("inbox.notify.spokenCue"),
    // Held back while the person is talking, and said when they stop.
    talking: voiceOpening || (voiceOpen && !voiceOver) || photoMicrophone !== undefined,
    talkingElsewhere: screens.otherTalks,
  });
  useInboxNotifications({
    client,
    t: localeState.t,
    windowMode,
    screens: { tells: screens.tells, attended: screens.attended, canNotify },
    spoken: spokenCue,
    // A notification leads to what it was about: the inbox opens on that notice or waiting item.
    onOpenInbox: (target) => appIntents.clickIntent("inbox.open", target === undefined ? undefined : { inboxTarget: target }),
    onNoticesArrived: readAgainIn,
    onWaiting: showWaiting,
  });
  // Re-derived from the current locale on every render rather than memoized: a language switch mid-typewriter
  // must show the new language's phrases, not finish the cycle in the one that was active when it started.
  const placeholderPhrases = PLACEHOLDER_PHRASE_KEYS.map((key) => localeState.t(key));
  const placeholder = useTypewriterPlaceholder(placeholderPhrases, heroPhase === "shown" && draft === "");
  const showTimeline = blocks.length > 0 || pendingUser !== undefined || busy || awaited || voiceReply !== undefined;
  const newestVoice = voiceReply ? `${voiceReply.turnId}|${voiceReply.segments.length}` : "";
  // The Undo a dismissal by a sentence left, under the reply that said so: the last row with that message's id.
  const noticeUndo = appIntents.noticeUndo;
  const undoIndex = noticeUndo === undefined ? -1 : blocks.findLastIndex((message) => message.messageId === noticeUndo.afterMessageId);
  const undoNoticeDismissal = appIntents.undoNoticeDismissal;
  // Memoised: the transcript is, and a fresh element here on every streamed delta would draw it again each time.
  const noticeUndoRow = useMemo(
    () =>
      noticeUndo === undefined ? null : (
        <NoticeUndoRow key={`${noticeUndo.noticeId}-${String(noticeUndo.offeredAt)}`} undo={noticeUndo} onUndo={undoNoticeDismissal} />
      ),
    [noticeUndo, undoNoticeDismissal],
  );

  const canvasView = {
    controller: canvas.controller,
    clientId: canvas.clientId,
    home: canvasHome,
    composerWrap,
    voiceOpen,
    replying: busy || awaited,
    beside: canvas.place === "beside",
    onOpenConversation,
    onClose: canvas.controller.close,
    onNumber: numberScreen,
  };
  // The canvas's place on a phone: the same work and things as a list, with the cards of this conversation in it.
  const phoneWork =
    screenShape === "phone" ? (
      <PhoneWork
        {...canvasView}
        blockActions={blockActions}
        onOpenWaiting={(target) => appIntents.clickIntent("inbox.open", { inboxTarget: target })}
        mayLeave={canOpenOtherConversation(switchGuard)}
        keepsCopy={client.isWebSession}
      />
    ) : undefined;

  return (
    <LocaleProvider value={localeState}>
    <AgentAvatarProvider profile={orbProfile}>
    <LiveSurfacesProvider>
    <CanvasPutProvider value={canvas.puts}>
    <div
      className="cc-shell"
      data-view={heroPhase === "shown" ? "hero" : "conversation"}
      // The composer steps aside while a voice session is open. It cannot be covered reliably - the panel is
      // narrower than the input it sits over - so it is taken out of the way instead, which is also what the
      // mode means: while the microphone is open, the thing you talk to is not the text box.
      data-voice-open={voiceOpen ? "true" : "false"}
      data-compact={desktop.collapsed || compactSurface ? "true" : "false"}
      data-settings-window={appIntents.desktopSettings || undefined}
      data-input-modality={modality}
      data-agent-state={agentState}
      data-window-mode={windowMode}
      data-policy-mode={policyMode}
      data-canvas-open={canvas.open ? canvas.place : undefined}
      data-screen-shape={screenShape}
      {...(!voiceOpen && (heroPhase === "shown" || desktop.collapsed) ? localPhotos?.zone : {})}
      ref={shell}
      style={{ "--cc-orb-dock": "720px" } as CSSProperties}
    >
      {localPhotos?.editor}
      <ConversationHeader
        client={client}
        connection={connection.state}
        backgroundTick={backgroundTick}
        onWorkMoved={readAgainIn}
        conversationId={conversationId}
        onOpenConversation={canOpenOtherConversation(switchGuard) ? onOpenConversation : undefined}
        // A new message may be an approval card or a question, which is what the mark counts first.
        inboxRefreshKey={`${inboxTick}:${blocks.length}`}
        shell={shell}
        orbProfile={orbProfile}
        onHome={() => appIntents.clickIntent("nav.home")}
        onOpenSettings={() => appIntents.clickIntent("settings.open")}
        onOpenInbox={() => appIntents.clickIntent("inbox.open")}
        canvasMark={<CanvasMark canvas={canvas} />}
      />
      <StopLatchBanner client={client} refreshKey={`${inboxTick}:${connection.state}`} />
      <ConnectionNotice
        status={connection}
        onCheckNow={connection.checkNow}
        // "Try now" goes away with the notice once the node answers: the person was about to write, so focus goes to
        // the composer, or to the conversation when the composer cannot take it (the microphone is open).
        onFocusLost={() => {
          const input = composerInput.current;
          input?.focus();
          if (input === null || input.ownerDocument.activeElement !== input) scroller.current?.focus();
        }}
      />

      {/* Focusable as a fallback target: when the control that opened the live view, or "Try now", is gone from
          the document, focus has to land somewhere meaningful rather than on the body. */}
      <div className="cc-body">
        <StageShell
          client={client}
          compact={desktop.collapsed || compactSurface}
          connection={connection.state}
          listening={listening}
          hero={heroPhase === "shown"}
          working={busy || actionRunning || awaited}
          workKey={backgroundTick}
          orbProfile={orbProfile}
          resolvedTheme={resolvedTheme}
          onToggleScheme={applyThemeChoice}
          // Like the composer's label: no model is named while the node says one still has to be chosen.
          model={needsModel === true ? undefined : modelAlias ?? activeModel?.id}
          modelShortcut={needsModel === true || modelAlias === undefined ? undefined : modelSwitchShortcut(typeof navigator === "undefined" ? undefined : navigator.platform)}
          onOpenModel={() => void appIntents.openSettings("ai")}
          onTalk={() => void talkFromHere(openVoice)}
          onOpenLibrary={() => appIntents.clickIntent("artifacts.open")}
          conversationId={conversationId}
          onOpenAgents={appIntents.openAgentView}
          onManageAgents={() => void appIntents.openSettings("control")}
          onStop={stopConversation}
          composerInput={composerInput}
          references={references}
          messages={timeline?.messages ?? []}
        />
        <div className="cc-scroll" ref={scroller} tabIndex={-1}>
          <ConversationHeroEmptyState
            localAction={localPhotos && !voiceOpen && !localPhotos.drafts.items.length && !localPhotos.drafts.invalid
              ? <LocalPhotoTray photos={localPhotos} compact /> : null}
            heroPhase={heroPhase}
            heroOrb={heroOrb}
            needsModel={needsModel}
            onOpenSettings={openModelSettings}
            dynamicSuggestions={dynamicSuggestions}
            onSend={(text, options) => void send(text, options)}
          />

          {showTimeline && (
            <div className="cc-timeline" aria-live="polite" aria-relevant="additions">
              <SurfaceViewStoreProvider store={surfaceViews}>
                <StageTranscript
                  key={conversationId ?? ""}
                  pending={pendingUser !== undefined}
                  messages={blocks}
                  renderSurface={renderChatSurface}
                  blockActions={blockActions}
                  client={client}
                  undoIndex={undoIndex}
                  undoRow={noticeUndoRow}
                  scroller={scroller}
                  followsBottomNow={followsBottomNow}
                  hasOlder={hasOlder}
                  olderLoading={olderLoading}
                  olderFailed={olderFailed}
                  loadOlder={loadOlder}
                  onPresentChange={reportPresent}
                />
              </SurfaceViewStoreProvider>
              {/* Its reply is not on screen (a dismissal said while a reply was being written): it goes after the rest. */}
              {undoIndex === -1 && noticeUndoRow}

              {pendingUser !== undefined && (
                <article className="cc-row" data-role="user" data-pending="true" style={{ "--cc-enter-delay": "0ms" } as CSSProperties}>
                  <div className="cc-bubble" data-bubble="user">
                    {pendingUser.files === undefined ? <Markdown text={pendingUser.text} /> : <p data-pending-files="true">{pendingUser.files.join(", ")}</p>}
                  </div>
                </article>
              )}

              {writing && <ConversationLiveReplyRow live={live} />}
              {awaited && !voiceOpen && !voiceReply && (
                <>
                  <ConversationLiveReplyRow live={[]} />
                  <p className="cc-reply-elsewhere" role="status" data-reply-elsewhere="true">
                    {localeState.t("webAccess.reply.elsewhere")}
                  </p>
                </>
              )}
              {voiceReply && (
                <ConversationLiveReplyRow key={voiceReply.turnId} live={voiceReply.segments} settled={!!voiceReply.messageId} />
              )}
            </div>
          )}
          {showTimeline && (
            <JumpToLatest scroller={scroller} newest={`${blocks.at(-1)?.messageId ?? ""}|${String(live.length)}|${pendingUser === undefined ? "" : "pending"}|${newestVoice}`} />
          )}
        </div>

        <ConversationPinSurfaces
          client={client}
          conversationId={conversationId}
          pins={pins}
          instanceById={instanceById}
          liveRefresh={appIntents.liveRefresh}
          applyTimeline={applyTimeline}
          setError={setError}
          liveTrigger={liveTrigger}
          scroller={scroller}
          onAttachArtifact={attachArtifact}
          covered={canvas.open && canvas.place === "instead"}
          canvas={pinnedBeside}
        />
        <CanvasView {...canvasView} phone={phoneWork} />
        <LensOverlay lens={turnScreen.lens} onUse={canvas.open && screenShape !== "phone" ? keepNumbered : undefined} />

        <TurnMarksView
          store={turnScreen.marks}
          root={turnScreen.root}
          // The same as saying it. What is being written, and its files, stay where they are.
          onChoose={(number) => void sendNow(fillMessage(localeState.t("turn.answer"), { number }), { references: [], leaveFiles: true })}
        />

        {localPhotos && !voiceOpen && (localPhotos.drafts.items.length > 0 || localPhotos.drafts.invalid) && (
          <LocalPhotoTray photos={localPhotos} />
        )}
        {!voiceOpen && <DesktopContextTray tray={contextTray} placement="composer" />}
        <ConversationComposerBar
          composerWrap={composerWrap}
          composerInput={composerInput}
          attachmentInput={attachmentInput}
          dragging={dragging}
          setDragging={setDragging}
          addFiles={addFiles}
          chips={chips}
          chipNumber={contextTray.numberOf}
          chipsKept={chipsKept}
          onMoveChip={selectedFiles === undefined ? (id, by) => dispatchChips({ type: "move", id, by }) : undefined}
          onPinChip={(id, pinned) => void pressTray({ kind: pinned ? "tray.pin" : "tray.unpin", key: id })}
          // A failed copy of something still in the tray is not a thing of its own there, so it is only taken off the message.
          onRemoveChip={(id) => (contextTray.rows.some((row) => row.key === id) ? void pressTray({ kind: "tray.remove", key: id }) : takeChip(id))}
          {...(client.isWebSession
            ? {
                destination: {
                  label: active?.label ?? localeState.t("webAccess.files.thatNode"),
                  maybeHere: client.nodeOnThisMachine(),
                  upload: () => void uploadHeld(),
                },
              }
            : {})}
          references={references}
          draft={draft}
          setDraft={setDraft}
          placeholder={placeholder}
          // Stop takes the place of a Send that has nothing to send; a message being written keeps its Send.
          busy={busy || actionRunning || (awaited && draft.trim() === "" && !carriesMessage(chips))}
          onSubmit={() => void send(draft, {
            readWebsiteReview: () => websiteReviews.capture()?.review,
            editWebsiteReview: () => websiteReviews.captureEdit(),
          })}
          onStop={() => {
            stopConversation();
            // Back to where the next message is written: the Stop button turns back into Send, which is disabled
            // on an empty draft and would otherwise leave focus on a control that does nothing.
            composerInput.current?.focus();
          }}
          onOpenVoice={() => void talkFromHere(openVoice)}
          onOpenVoiceWithFiles={(files) => void talkFromHere(() => openVoiceWithFiles(files))}
          onOpenVoiceWithProject={() => void talkFromHere(openVoiceWithProject)}
          voiceOpening={voiceOpening || voiceOpen}
          photoVoiceClient={voiceOpening || voiceOpen ? undefined : photoVoice}
          photoService={conversationId === undefined ? undefined : { client, conversationId, onOpenSettings: openModelSettings }}
          modelAlias={needsModel === true ? undefined : modelAlias}
          aliasModel={aliasModel}
          modelNote={modelNote}
          activeModel={activeModel}
          error={error}
          messages={timeline?.messages ?? []}
        />
      </div>

      {/*
        The window's own chrome, when there is a window to be dragged and resized. It renders nothing in a
        browser, so this is one line rather than a branch around the whole conversation.
      */}
      <DesktopControls
        windowState={desktop}
        voiceOpen={voiceOpen}
        trayItems={contextTray.count}
        orbProfile={orbProfile}
        notice={appIntents.intentNotice}
        recovery={localPhotos?.recovery}
        settingsButton={
          <>
            <SettingsButton orb ref={orbSettings} onClick={() => appIntents.clickIntent("settings.open")} />
            <OrbCanvasButton canvas={canvas} onClick={() => appIntents.clickIntent("canvas.open")} />
          </>
        }
      />
      {/* The field parts around the ball, a little wider than it, so the glass never has dots showing through it. */}
      <DotGrid
        clearing={
          orbPlacement === undefined
            ? undefined
            : { x: orbPlacement.x, y: orbPlacement.y, radius: ORB_BALL_RADIUS * orbPlacement.scale * 1.35 }
        }
      />

      {/*
        The one orb. It is not two elements that swap places with a transition between them: it is a
        single canvas that moves, which is what makes the move look like one, and what keeps the
        shader's own animation continuous across the change of screen.
      */}
      {orbPlacement !== undefined && (
        <div className="cc-orb-stage">
          <div
            className="cc-stage-orb"
            data-docked={orbPlacement.docked ? "true" : "false"}
            style={{
              left: `${orbPlacement.x}px`,
              top: `${orbPlacement.y}px`,
              transform: `translate(-50%, -50%) scale(${orbPlacement.scale})`,
            }}
          >
            <Orb
              size={ORB_DRAW_SIZE}
              layoutScale={orbPlacement.scale}
              radius={ORB_RADIUS}
              className="cc-empty-orb"
              label={localeState.t("shell.hero.orbLabel")}
              maxPixelRatio={1.25}
              pointerTarget={shell}
              {...(orbProfile === undefined ? {} : { profile: orbProfile })}
            />
          </div>
        </div>
      )}

      {/*
        What a command could not do here, or why it was refused. Rendered beside the panel rather than inside it, so
        a window command failing in a browser is still visible when no panel is open.
      */}
      {appIntents.intentNotice !== undefined && (
        <p className="cc-intent-notice" data-intent-notice="true" role="status">
          {appIntents.intentNotice}
        </p>
      )}

      <ScreensNotice
        screens={screens}
        conversationId={conversationId}
        onOpenConversation={canOpenOtherConversation(switchGuard) ? onOpenConversation : undefined}
        onFailed={(reason) => appIntents.setIntentNotice(reason)}
      />

      {appIntents.deletionQuestion !== undefined && (
        <section className="cc-intent-notice cc-delete-question" data-over-dialogs data-owner="host" data-host-card="approval" data-decision="pending" aria-label={localeState.t("intents.deletionQuestion")} aria-busy={appIntents.answeringDeletion}>
          <strong>{localeState.t("intents.deletionQuestion")}</strong>
          <p>{appIntents.deletionQuestion.readBack}</p>
          <button type="button" disabled={appIntents.answeringDeletion} onClick={() => appIntents.answerDeletion(false)}>
            {localeState.t("intents.cancel")}
          </button>{" "}
          <button type="button" disabled={appIntents.answeringDeletion} onClick={() => appIntents.answerDeletion(true)}>
            {appIntents.answeringDeletion ? localeState.t("intents.deleting") : localeState.t("intents.delete")}
          </button>
        </section>
      )}

      <SettingsPanel
        open={appIntents.uiCheckOpen}
        voiceHostRef={voiceOpen && appIntents.desktopSettings ? setSettingsVoiceHost : undefined}
        {...(appIntents.settingsTab === undefined ? {} : { openAt: appIntents.settingsTab })}
        themeGalleryRequest={appIntents.themeGalleryRequest}
        onClose={() => appIntents.setUiCheckOpen(false)}
        client={client}
        themeChoice={themeChoice}
        resolvedTheme={resolvedTheme}
        onThemeChoice={applyThemeChoice}
        appearance={appearance}
        {...(onOrbChange === undefined ? {} : { onOrbChange })}
        orbProfileKey={orbProfile?.key}
        onPolicyChange={refreshPolicyMode}
        onCanvasChange={() => void canvas.refreshOffered().catch(() => undefined)}
        onOpenWidgetLibrary={appIntents.openWidgetLibrary}
      />

      <InboxPanel
        open={appIntents.inboxOpen}
        onClose={() => appIntents.setInboxOpen(false)}
        client={client}
        conversationId={conversationId}
        onTimeline={applyTimeline}
        {...(onOpenConversation === undefined ? {} : { onOpenConversation })}
        {...(screenShape === "phone" ? { onShowConversation: canvas.controller.close } : {})}
        onChanged={() => setInboxTick((tick) => tick + 1)}
        switchGuard={switchGuard}
        onAskClark={noticeActions.askClark}
        onAddToContext={noticeActions.addToContext}
        onReconcile={(effectId, outcome) => noticeActions.reconcile(effectId, outcome, "click")}
        onOpenSettings={appIntents.openSettings}
        refreshKey={inboxPanelRefresh}
        {...(appIntents.inboxTarget === undefined ? {} : { target: appIntents.inboxTarget })}
        onTargetShown={appIntents.clearInboxTarget}
      />

      {/* The Widget Library, beside the conversation rather than in place of it. */}
      <WidgetLibrarySurface
        state={appIntents.widgetLibrary}
        client={client}
        savedTools={{ hasConversation: conversationId !== undefined, onOpen: openSavedTool }}
        placing={{ onPlace: placeWidget, onAskClark: askForWidget }}
        onAction={(action) => appIntents.setWidgetLibrary((current) => applyLibraryAction(current, action))}
      />

      {/* What the person and Clark made. */}
      {appIntents.artifactsOpen && <ArtifactLibrary client={client} onClose={() => appIntents.setArtifactsOpen(false)} {...library} />}
      {appIntents.agentView && (
        <AgentView
          client={client}
          conversationId={conversationId}
          runId={appIntents.agentView.runId}
          onClose={appIntents.closeAgentView}
          onManage={() => {
            appIntents.closeAgentView();
            void appIntents.openSettings("control");
          }}
          onMessage={requestDraft}
        />
      )}

      {/*
        What a highlighted passage can be turned into.

        Beside the transcript rather than inside it, and beside the voice screen rather than within it: a selection
        belongs to the text on screen, not to whichever surface happens to be open over it.
      */}
      <SelectionToolbar
        container={scroller}
        also=".cc-onstage-result"
        onAttach={(text) => setDraft((current) => attachedPrompt(text, current))}
        onExplain={(text) => void send(explainPrompt(text, localeState.t))}
        onContinue={(text) => void send(continuePrompt(text, localeState.t))}
        canBackground={conversationId !== undefined}
        onBackground={async (text) => {
          if (conversationId === undefined) return;
          await client.startBackground({ conversationId, text });
          setBackgroundTick((tick) => tick + 1);
        }}
      />

      {/* Outside the cards: a change stays open line by line when its card has left the stage for a new turn. */}
      <DiffReviewHost
        api={client.diffAnchor}
        actions={blockActions.gitObservation}
        conversationId={conversationId}
        changeKey={String(written)}
        busy={busy}
        messages={timeline?.messages ?? []}
        // Its own sentence: the composer's draft and files stay the person's.
        send={(text) => void send(text, { references: [] })}
      />

      {voiceOpen && (
        <VoiceOverlay
          key={voiceSessionKey}
          client={client}
          tray={
            <DesktopContextTray
              tray={contextTray}
              placement="orb"
              talk={selectedProject || websiteReview || websiteEdit ? undefined : { following: voiceFollowsTray, listening, uploadTo: active?.label, start: () => (listening ? talkAboutTray() : askFirst(talkAboutTray)) }}
              onPickFiles={() => attachmentInput.current?.click()}
            />
          }
          trayNow={trayNow}
          onFiles={contextTray.addFiles}
          onMicrophone={onMicrophone}
          onOver={setVoiceOver}
          askFirst={askFirst}
          answer={
            answered === undefined ? undefined : (
              <OrbAnswer
                key={answered.messageId}
                store={surfaceViews}
                message={answered}
                index={0}
                renderSurface={renderChatSurface}
                blockActions={blockActions}
                client={client}
                settled={false}
              />
            )
          }
          settingsHost={appIntents.uiCheckOpen && !desktop.collapsed ? settingsVoiceHost : null}
          startCollapsed={compactSurface}
          aside={canvas.open}
          onRestoreWindow={desktop.collapsed ? () => desktop.ask({ type: "expand" }) : undefined}
          {...(conversationId === undefined ? {} : { conversationId })}
          turnScreen={turnScreen.screen}
          onAnswered={refreshTimeline}
          onProgress={scheduleVoiceRefresh}
          onLiveReply={setVoiceReply}
          {...(selectedProject && { selectedProject })}
          {...(websiteReview && { websiteReview })}
          {...(websiteEdit && { websiteEdit })}
          {...(selectedFiles === undefined ? {} : {
            selectedFiles,
            onAttachmentsUsed: (attachmentIds: readonly string[]) =>
              // Whatever was added to the tray since went along too, and is as gone from it as the first ones.
              dispatchChips({ type: "sent", chipIds: voiceFollowsTray ? chipsNow.current.map(({ id }) => id) : selectedFiles.chipIds, attachmentIds }),
          })}
          onAppIntent={(decision, saidAt) => {
            trayAskedAt.current = saidAt;
            appIntents.runIntent(decision);
          }}
          onWidgetActionResult={appIntents.bumpLiveRefresh}
          // What the person has in front of them is what a spoken action is about.
          {...(shownInstanceId === undefined ? {} : { focusedInstanceId: shownInstanceId })}
          openMiniApp={miniAppNow.current}
          {...(orbProfile === undefined ? {} : { orbProfile })}
          onClose={({ focusComposer }) => {
            setVoiceOpen(false);
            if (settingsVoiceHost) {
              settingsVoiceHost.closest(".cc-modal")?.querySelector<HTMLButtonElement>(".cc-modal-head button")?.focus();
              return;
            }
            if (desktop.collapsed && focusComposer) desktop.ask({ type: "expand" });
            if (focusComposer || selectedFiles || selectedProject) composerInput.current?.focus();
          }}
        />
      )}
    </div>
    </CanvasPutProvider>
    </LiveSurfacesProvider>
    </AgentAvatarProvider>
    </LocaleProvider>
  );
}
