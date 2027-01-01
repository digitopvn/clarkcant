import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";

import type { GatewayClient } from "./api.ts";
import {
  hasDesktopChrome,
  hasWindowControls,
  requestFullScreen,
  requestMinimize,
  type WindowMode,
  desktopBridge,
  type WindowModeAction,
  type WindowModeAnswer,
} from "./desktop-compact.ts";
import { detachShownWidget } from "./detach-shown-widget.ts";
import { clickAppIntent, runAppIntent, type AppIntentHost } from "./app-intents.ts";
import type { CanvasIntent } from "./canvas/canvas-intent.ts";
import type { LensIntent } from "./lens/lens-controller.ts";
import type { TrayCommand } from "./orb-tray/use-context-tray.ts";
import { runPhotoEdits } from "./photo-commands.ts";
import {
  type AppIntentDecision,
  type AppIntentKind,
  type ColorScheme,
  NOTICE_DISMISS_UNDO_WINDOW_MS,
  type NoticeOperationId,
  type NoticeOperationSource,
  type OrbProfileName,
  type SettingsTab,
} from "@clarkcant/contracts";
import { CLOSED_LIBRARY, applyLibraryAction, type SavedToolsView, type WidgetLibraryState } from "./widget-library/widget-library-state.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { nodeViewRefusalText, refusalReason, languageOf } from "./node-view-refusal.ts";
import { selectShellShown } from "./stage/shell-store.ts";
import { forgetConversationDraft } from "./saved-draft.ts";

/** The kinds whose outcome the model note beside the composer already shows, success or failure. */
const MODEL_SWITCH_KINDS: ReadonlySet<AppIntentKind> = new Set<AppIntentKind>(["model.cycle", "model.select"]);

// Allow a narrow sheet, but leave room for its header, scrollable tabs and live voice controls.
const SETTINGS_WINDOW_MINIMUM = { width: 320, height: 360 };

/** The node's own reason when it gave one, the generic sentence otherwise. */
function modelSwitchFailure(t: (key: MessageKey) => string, cause: unknown): string {
  return cause instanceof Error && cause.message !== "" ? refusalReason(cause, languageOf(t)) : t("intents.modelSwitchFailed");
}

/**
 * The Undo a dismissal by a sentence leaves in the conversation.
 *
 * `offered` while the node can still bring the notice back (`NOTICE_DISMISS_UNDO_WINDOW_MS` from when it said it had
 * dismissed it), `restoring` while that is on its way, then `restored`, `failed` or `expired`.
 */
export type NoticeUndoPhase = "offered" | "restoring" | "restored" | "failed" | "expired";

export interface NoticeUndo {
  noticeId: string;
  /** The transcript message it sits under: the newest one when the dismissal ran, which is Clark's reply about it. */
  afterMessageId: string | undefined;
  /** When the node said it was dismissed, in epoch milliseconds; the window runs from here. */
  offeredAt: number;
  phase: NoticeUndoPhase;
  /** What the line says: what the node did while the undo is offered, then how it ended. */
  text: string;
}

export interface AppIntentSurfacesState {
  uiCheckOpen: boolean;
  /** Settings borrowed the desktop window from the Orb or voice bar. */
  desktopSettings: boolean;
  setUiCheckOpen: (open: boolean) => void;
  settingsTab: SettingsTab | undefined;
  /** Counts requests to open the list of themes; Settings lands on it with focus on the theme in use. */
  themeGalleryRequest: number;
  /** Opens Settings on a tab, closing the inbox: the same state an "open settings" intent lands on. */
  openSettings: (tab?: SettingsTab) => Promise<void>;
  widgetLibrary: WidgetLibraryState;
  setWidgetLibrary: React.Dispatch<React.SetStateAction<WidgetLibraryState>>;
  openWidgetLibrary: (mode: "browse" | "develop") => void;
  /** Whether the inbox is open over the conversation. */
  inboxOpen: boolean;
  setInboxOpen: (open: boolean) => void;
  /**
   * The notice or waiting item the inbox was last opened on (`inboxTargetSchema`), from a clicked OS or web notification;
   * cleared once the panel has shown it.
   */
  inboxTarget: string | undefined;
  clearInboxTarget: () => void;
  /** Whether the library of what the person and Clark made is open over the conversation. */
  artifactsOpen: boolean;
  setArtifactsOpen: (open: boolean) => void;
  /** The view of the coding agents, when it is open, and the run it was asked to show. */
  agentView: { runId: string | undefined } | undefined;
  openAgentView: (runId?: string) => void;
  closeAgentView: () => void;
  intentNotice: string | undefined;
  deletionQuestion: Extract<AppIntentDecision, {kind: "needs-confirmation"}> | undefined;
  answeringDeletion: boolean;
  answerDeletion: (granted: boolean) => void;
  /** The Undo the latest typed or spoken dismissal left in the conversation, drawn under Clark's reply about it. */
  noticeUndo: NoticeUndo | undefined;
  /** Brings the dismissed notice back through the node's own restore, and says how that went on the same line. */
  undoNoticeDismissal: () => void;
  /** Shows a notice outside the click/voice/typed-command path, e.g. a voice session that failed to open. */
  setIntentNotice: (message: string) => void;
  /** Carry out a decision, whichever way it arrived (click, voice, or a typed command). */
  runIntent: (decision: AppIntentDecision) => void;
  /**
   * Ask the node what a click means, then do it; the logo goes home at once and tells the node at the same time
   * (`clickAppIntent`). `inboxTarget` goes only with `inbox.open`, `savedToolSource` only with `tools.save`.
   */
  clickIntent: (kind: AppIntentKind, extra?: { inboxTarget?: string; savedToolSource?: string }) => void;
  /** A command a typed message resolved to, to be carried out once the send that produced it settles. */
  pendingIntent: AppIntentDecision | undefined;
  setPendingIntent: (decision: AppIntentDecision | undefined) => void;
  /**
   * Bumped when the node reports that a spoken action has run.
   *
   * The pinned surface watches it and re-reads itself, which is what the click path does after
   * its own invoke. The alternative - the voice path writing the surface's state directly - would
   * be a second way to change the same state, and the two would drift.
   */
  liveRefresh: number;
  bumpLiveRefresh: () => void;
}

export interface AppIntentSurfacesDeps {
  /** Use the same read-back as the strip, including on shells that predate mode events. */
  requestMode: (action: WindowModeAction) => Promise<WindowModeAnswer>;
  currentMode: RefObject<WindowMode | undefined>;
  windowMode: WindowMode | undefined;
  fullScreen: boolean;
  /**
   * The translator, passed rather than read via `useT()`: this hook runs in `Conversation`'s own
   * body, before its `<LocaleProvider>` mounts.
   */
  t: (key: MessageKey) => string;
  client: GatewayClient;
  conversationId: string | undefined;
  /**
   * Whether a reply is being written in the conversation on screen, read when the logo leaves it: what the page says if
   * the node cannot be told names that reply (`intents.newConversationKeptReplying`).
   */
  replying?: boolean;
  restartSession: () => void;
  /**
   * Whether the page is still on the new conversation the logo started, with nothing sent in it, when the node's late
   * answer lands (`TurnSendState.watchNewStart`). Without it, what the page says is never held back.
   */
  watchNewStart?: () => () => boolean;
  attachmentInput: RefObject<HTMLInputElement | null>;
  setVoiceOpen: (open: boolean) => void;
  /**
   * Starts voice mode the same way the voice button does, ensuring a conversation exists first.
   *
   * Optional so a caller that has not wired voice at all (a fixture, a narrower embed) still gets a
   * working host: `runAppIntent` reports the limitation honestly rather than throwing. Rejects with the
   * reason when voice could not open.
   */
  openVoice?: () => Promise<void>;
  /** Stops the reply being written, the same call the Stop button makes. */
  stopTurn?: () => void;
  /** The inbox's "Ask Clark" for its newest notice; rejects with the reason when it cannot. */
  askAboutLatestNotice?: () => Promise<void>;
  /** The inbox's "It took effect" / "It did not take effect" for the effect the node named; rejects with the reason. */
  recordEffectOutcome?: (effectId: string, outcome: "confirmed" | "failed") => Promise<void>;
  /**
   * One of a notice's own actions, on the notice the node named; resolves to what the node did, rejects with why not.
   * `source` is given only for a press (the line's own "Undo"); otherwise the host says whether it was typed or spoken.
   */
  actOnNotice?: (noticeId: string, action: NoticeOperationId, source?: NoticeOperationSource) => Promise<string>;
  /** The newest message in the transcript on screen, read when a dismissal runs so its Undo sits under that reply. */
  latestMessageId?: () => string | undefined;
  /**
   * The model switches the hotkey makes (`useModelAlias`), so an intent that switches the model updates
   * the alias and note on screen exactly as the hotkey does.
   */
  cycleModel: () => Promise<string>;
  selectModel: (alias: string) => Promise<string>;
  /**
   * Saves an orb style through the preference the Settings control writes, and refreshes the orb on screen.
   * Resolves with the sentence to report; rejects with the node's reason. Optional so a host with nowhere to
   * save it is refused with a sentence instead of reporting a change that would not survive a reload.
   */
  selectOrbProfile?: (profile: OrbProfileName) => Promise<string>;
  /**
   * The appearance actions the theme picker and the light/dark control share (`appearance-actions.ts`). Optional for
   * the reason `selectOrbProfile` is: a host with no node has nowhere to keep a theme.
   */
  setTheme?: (themeRef: string, themeName: string | undefined) => Promise<string>;
  setColorScheme?: (scheme: ColorScheme) => void;
  resetAppearance?: () => Promise<void>;
  /** The canvas's own actions (`useCanvasSurface`), and how it is left. Absent where there is no canvas to open. */
  canvas?: { run: (intent: CanvasIntent) => Promise<string | void>; close: () => void } | undefined;
  /** This screen's own id, sent with its report of an action Clark asked for. */
  clientId?: string | undefined;
  /** The numbers on what is shown (`useTurnScreen`). */
  lens?: { run: (intent: LensIntent) => string } | undefined;
  /** The context tray's commands, for one that was typed or said (`useContextTray`). */
  tray?: ((command: TrayCommand) => Promise<string>) | undefined;
  /** The mini-app the person has open or selected, which "save this as a tool" is about; with none, the newest one is. */
  openMiniApp?: () => string | undefined;
  /** The newest mini-app in the conversation. */
  latestComposed?: () => string | undefined;
}

/**
 * Settings, the Widget Library and the app-intent registry, as one surface.
 *
 * Kept together because they share the one executor: a click, a spoken command and a typed
 * command that named "open settings" or "open the widget library" all have to land on the same
 * state, and a second copy of the wiring for any of them is the beginning of the two paths
 * drifting apart.
 */
export function useAppIntentSurfaces({
  requestMode,
  currentMode,
  windowMode,
  fullScreen,
  client,
  conversationId,
  replying = false,
  restartSession,
  watchNewStart,
  attachmentInput,
  setVoiceOpen,
  openVoice,
  stopTurn,
  askAboutLatestNotice,
  recordEffectOutcome,
  actOnNotice,
  latestMessageId,
  cycleModel,
  selectModel,
  selectOrbProfile,
  setTheme,
  setColorScheme,
  resetAppearance,
  canvas,
  clientId,
  lens,
  tray,
  openMiniApp,
  latestComposed,
  t,
}: AppIntentSurfacesDeps): AppIntentSurfacesState {
  const [uiCheckOpen, setUiCheckOpen] = useState(false);
  const [settingsWindow, setSettingsWindow] = useState<"opening" | "orb" | "compact" | "keep" | "closing">();
  const expanding = useRef<{ origin: "orb" | "compact"; result: Promise<WindowModeAnswer> }>(undefined);
  const returning = useRef<Promise<WindowModeAnswer>>(undefined);
  const surfaceRequest = useRef(0);
  const [pendingMode, setPendingMode] = useState<number>();
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [themeGalleryRequest, setThemeGalleryRequest] = useState(0);
  const [widgetLibrary, setWidgetLibrary] = useState<WidgetLibraryState>(CLOSED_LIBRARY);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [inboxTarget, setInboxTarget] = useState<string | undefined>(undefined);
  const clearInboxTarget = useCallback(() => setInboxTarget(undefined), []);
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const [agentView, setAgentView] = useState<{ runId: string | undefined } | undefined>(undefined);
  const closeAgentView = useCallback(() => setAgentView(undefined), []);
  const [intentNotice, setIntentNotice] = useState<string | undefined>(undefined);
  const [noticeUndo, setNoticeUndo] = useState<NoticeUndo | undefined>(undefined);
  const [pendingIntent, setPendingIntent] = useState<AppIntentDecision | undefined>(undefined);
  const [deletionQuestion, setDeletionQuestion] = useState<Extract<AppIntentDecision, {kind: "needs-confirmation"}> | undefined>(undefined);
  const [answeringDeletion, setAnsweringDeletion] = useState(false);
  const answeringDeletionRef = useRef(false);
  const currentConversation = useRef(conversationId);
  currentConversation.current = conversationId;
  const [liveRefresh, setLiveRefresh] = useState(0);
  const bumpLiveRefresh = useCallback(() => setLiveRefresh((count) => count + 1), []);

  // A resize can outlive the request for Settings. Only the latest surface may take focus.
  const cancelPendingSettings = useCallback((next: "navigation" | "window" = "navigation") => {
    const request = ++surfaceRequest.current;
    // A newer destination (e.g. a notification) needs the window even if the old
    // collapse is already on its way. An explicit mode request owns its own resize.
    if (next === "navigation") {
      void returning.current?.then(() => {
        if (surfaceRequest.current === request && (currentMode.current === "orb" || currentMode.current === "compact")) {
          void requestMode({ type: "expand" });
        }
      });
    }
    if (expanding.current) {
      expanding.current = undefined;
      setSettingsWindow(undefined);
    }
    return request;
  }, [currentMode, requestMode]);

  const openSettings = useCallback(async (tab?: SettingsTab): Promise<void> => {
    const request = ++surfaceRequest.current;
    const closing = returning.current;
    if (closing) {
      // The old normal read-back is provisional until the return to the Orb/bar settles.
      await closing;
      if (surfaceRequest.current !== request) throw new Error(t("intents.settingsSuperseded"));
    }
    const origin = expanding.current?.origin ?? currentMode.current;
    if (origin === "orb" || origin === "compact") {
      setSettingsWindow("opening");
      // Further tab requests share the resize, but only the newest one may select a tab.
      expanding.current ??= { origin, result: requestMode({ type: "expand" }) };
      const result = await expanding.current.result;
      if (surfaceRequest.current !== request) throw new Error(t("intents.settingsSuperseded"));
      expanding.current = undefined;
      if (!result.ok || result.mode !== "normal" || currentMode.current !== "normal") {
        setSettingsWindow(undefined);
        throw new Error(result.ok ? t("intents.settingsWindowUnavailable") : result.refused);
      }
      setSettingsWindow(origin);
      // Normal mode restores the actual previous bounds, which may be as small as the Orb.
      // With no panel opened the ordinary dismissal path returns to the original controls.
      if (result.bounds.width < SETTINGS_WINDOW_MINIMUM.width || result.bounds.height < SETTINGS_WINDOW_MINIMUM.height) {
        throw new Error(t("intents.settingsWindowTooSmall"));
      }
    } else if (closing) {
      // The shell did not collapse. Keep the live controls inside Settings without shrinking on dismissal.
      setSettingsWindow("keep");
    }
    setInboxOpen(false);
    setSettingsTab(tab);
    setUiCheckOpen(true);
  }, [currentMode, requestMode, t]);

  // Settings can hand off to the library or inbox. Leave that surface usable until it too closes.
  const panelOpen = uiCheckOpen || widgetLibrary.open || inboxOpen || artifactsOpen || agentView !== undefined;
  // Modals do not nest: whatever else opens over the conversation takes the artifact library's place.
  useLayoutEffect(() => {
    if (uiCheckOpen || widgetLibrary.open || inboxOpen) setArtifactsOpen(false);
  }, [uiCheckOpen, widgetLibrary.open, inboxOpen]);
  useLayoutEffect(() => {
    if (uiCheckOpen || widgetLibrary.open || inboxOpen || artifactsOpen) setAgentView(undefined);
  }, [artifactsOpen, uiCheckOpen, widgetLibrary.open, inboxOpen]);
  useLayoutEffect(() => {
    if (!settingsWindow || settingsWindow === "opening" || settingsWindow === "closing") return;
    if (windowMode === "orb" || windowMode === "compact") {
      // A newer host action owns the window. Never bring back a hidden modal on the next restore.
      setUiCheckOpen(false);
      setSettingsWindow(undefined);
    } else if (settingsWindow === "keep" || fullScreen || windowMode === "expanded") {
      // Full screen is independent of the named mode. Keep the controls in the dialog until dismissal.
      setSettingsWindow(panelOpen ? "keep" : undefined);
    } else if (!panelOpen && pendingMode === undefined) {
      setSettingsWindow("closing");
      returning.current = requestMode({ type: settingsWindow === "orb" ? "enter-orb" : "enter-compact" });
      void returning.current.then(() => {
        returning.current = undefined;
        setSettingsWindow(undefined);
      });
    }
  }, [fullScreen, panelOpen, pendingMode, requestMode, settingsWindow, windowMode]);

  const openWidgetLibrary = useCallback((mode: "browse" | "develop", target?: { definitionId?: string; family?: string }): void => {
    // Modals do not nest (see openSettings/openInbox below and WidgetLibrarySurface's own note on the same rule):
    // the library is a `role="dialog" aria-modal="true"` surface itself, so it closes the inbox rather than
    // stacking a second dialog with its own Escape and Tab trap over the first.
    cancelPendingSettings();
    setInboxOpen(false);
    setWidgetLibrary((current) => applyLibraryAction(current, { kind: "open", mode, ...(target === undefined ? {} : { target }) }));
  }, [cancelPendingSettings]);

  const openAgentView = useCallback((runId?: string): void => {
    cancelPendingSettings();
    setUiCheckOpen(false);
    setWidgetLibrary(CLOSED_LIBRARY);
    setInboxOpen(false);
    setArtifactsOpen(false);
    setAgentView({ runId });
  }, [cancelPendingSettings]);

  const openSavedTools = useCallback((tools: SavedToolsView): void => {
    cancelPendingSettings();
    setInboxOpen(false);
    // Said while Settings is open, it leaves that dialog rather than opening a second one over it.
    setUiCheckOpen(false);
    setWidgetLibrary((current) => applyLibraryAction(current, { kind: "open", mode: "browse", tools }));
  }, [cancelPendingSettings]);

  /**
   * Everything an intent can reach.
   *
   * The window commands are absent when there is no window: `runAppIntent` refuses a desktop
   * intent when the host has no method for it, so a browser saying "thu nhỏ cửa sổ" is refused
   * with a reason rather than reported as done. Defining these unconditionally would report
   * success for a resize that never happened, because the bridge call itself fails quietly.
   */
  const intentHost = useMemo<AppIntentHost>(() => {
    const desktop = hasDesktopChrome();
    const changeMode = async (type: "expand" | "enter-compact" | "enter-orb" | "fullscreen" | "windowed"): Promise<void> => {
      // Wait for the last explicit resize before deciding whether dismissal should
      // return to the Orb. An older response cannot release a newer request.
      const request = cancelPendingSettings("window");
      // Escape may already have sent the old return to the shell. Let it settle
      // before issuing the next resize, even on hosts that overlap requests.
      if (returning.current) {
        await returning.current;
        if (request !== surfaceRequest.current) throw new Error(t("intents.confirmFailed"));
      }
      setPendingMode(request);
      const result = type === "fullscreen" || type === "windowed"
        ? await requestFullScreen(type === "fullscreen")
        : await requestMode({ type });
      setPendingMode((pending) => pending === request ? undefined : pending);
      if (!result.ok) throw new Error(result.refused);
      // The OS can finish its bounded wait without actually changing the fullscreen flag.
      const applied = "fullScreen" in result
        ? result.fullScreen === (type === "fullscreen")
        : result.mode === (type === "expand" ? "normal" : type === "enter-orb" ? "orb" : "compact");
      if (!applied) throw new Error(t("intents.confirmFailed"));
      if (type !== "enter-compact" && type !== "enter-orb" && request === surfaceRequest.current) {
        setSettingsWindow((mode) => mode === "compact" || mode === "orb" ? "keep" : mode);
      }
    };
    // Minimize and full screen need a shell new enough to have them; an older one leaves both intents refused.
    const windowControls = hasWindowControls();
    return {
      openSettings,
      deleteConversation: async (id, permit) => {
        if (client === undefined || currentConversation.current !== id) throw new Error(t("intents.deleteUnconfirmed"));
        let result;
        try { result = await client.deleteConversation(id, permit); }
        catch (cause) {
          // An answer this app does not read also says which version is newer; the deletion stays unconfirmed either way.
          throw new Error(nodeViewRefusalText(cause, t, "intents.deleteUnconfirmed") ?? t("intents.deleteUnconfirmed"), { cause });
        }
        if (!result.deleted) {
          if (result.decision.kind === "needs-confirmation") {
            setDeletionQuestion(result.decision);
            return result.decision.readBack;
          }
          throw new Error(result.decision.kind === "refused" ? result.decision.say : t("intents.deleteUnconfirmed"));
        }
        forgetConversationDraft(id);
        if (currentConversation.current === id) {
          setVoiceOpen(false);
          restartSession();
        }
        return result.readBack;
      },
      openInbox: (target?: string) => {
        cancelPendingSettings();
        setUiCheckOpen(false);
        setWidgetLibrary(CLOSED_LIBRARY);
        // Only a notification's own target is kept; any other opening starts at the top of the list, as before.
        setInboxTarget(target);
        setInboxOpen(true);
      },
      goHome: () => {
        cancelPendingSettings();
        setArtifactsOpen(false);
        setAgentView(undefined);
        canvas?.close();
        restartSession();
      },
      openArtifacts: async () => {
        // The Orb and the voice bar have no room for a library, so the window grows first.
        if (currentMode.current === "orb" || currentMode.current === "compact") await changeMode("expand");
        cancelPendingSettings();
        setUiCheckOpen(false);
        setWidgetLibrary(CLOSED_LIBRARY);
        setInboxOpen(false);
        setArtifactsOpen(true);
      },
      openAgents: async () => {
        // As for the library: the Orb and the voice bar have no room for it.
        if (currentMode.current === "orb" || currentMode.current === "compact") await changeMode("expand");
        openAgentView();
      },
      openFilePicker: () => attachmentInput.current?.click(),
      endVoice: () => setVoiceOpen(false),
      // Closes whatever is on top of the conversation, without touching the conversation itself —
      // distinct from `goHome`, which leaves it.
      showConversation: () => {
        cancelPendingSettings();
        // An explicit return to the workspace needs the window that Settings borrowed.
        setSettingsWindow(undefined);
        setUiCheckOpen(false);
        setWidgetLibrary(CLOSED_LIBRARY);
        setInboxOpen(false);
        setArtifactsOpen(false);
        setAgentView(undefined);
        canvas?.close();
      },
      // Awaited, so "switched" is reported only once the pool has switched; a refusal becomes the run's reason.
      cycleModel: async () => {
        try {
          return await cycleModel();
        } catch (cause) {
          throw new Error(modelSwitchFailure(t, cause), { cause });
        }
      },
      selectModel: async (alias: string) => {
        try {
          return await selectModel(alias);
        } catch (cause) {
          throw new Error(modelSwitchFailure(t, cause), { cause });
        }
      },
      openWidgetLibrary,
      openSavedTools: (target) => openSavedTools(target !== undefined && "toolId" in target ? { view: "tool", toolId: target.toolId } : { view: "list", ...target }),
      ...(latestComposed === undefined ? {} : {
        saveAsTool: (named?: string) => {
          const open = named === undefined ? openMiniApp?.() : undefined;
          const instanceId = named ?? open ?? latestComposed();
          if (instanceId === undefined) throw new Error(t("savedTools.intent.nothingToSave"));
          openSavedTools({ view: "save", instanceId });
          // Clark asks without seeing the screen, so what it hears back says which one the form is about.
          return open === undefined ? undefined : t("savedTools.intent.savingOpen");
        },
      }),
      // The photo editor is a dialog over every panel, so nothing has to be put away for it.
      editPhoto: async (edits) => {
        const outcome = await runPhotoEdits(edits);
        if (!outcome?.done) throw new Error(outcome?.said ?? t("photo.noneOpen"));
        return outcome.said;
      },
      ...(openVoice === undefined ? {} : { openVoice }),
      ...(stopTurn === undefined ? {} : { stopTurn }),
      ...(askAboutLatestNotice === undefined ? {} : { askAboutLatestNotice }),
      ...(recordEffectOutcome === undefined ? {} : { recordEffectOutcome }),
      ...(actOnNotice === undefined ? {} : { actOnNotice }),
      ...(selectOrbProfile === undefined ? {} : { selectOrbProfile }),
      selectShell: (shell) => selectShellShown(client, shell, t),
      ...(setTheme === undefined ? {} : { setTheme }),
      ...(setColorScheme === undefined ? {} : { setColorScheme }),
      ...(resetAppearance === undefined ? {} : { resetAppearance }),
      // The canvas lies under every panel, so whatever was asked of it is only seen once they are out of the way.
      ...(canvas === undefined
        ? {}
        : {
            canvas: async (intent: CanvasIntent) => {
              // The Orb and the voice bar have no room for it, so the window grows first or the canvas is not opened.
              if (currentMode.current === "orb" || currentMode.current === "compact") await changeMode("expand");
              cancelPendingSettings();
              setUiCheckOpen(false);
              setWidgetLibrary(CLOSED_LIBRARY);
              setInboxOpen(false);
              setArtifactsOpen(false);
              setAgentView(undefined);
              return canvas.run(intent);
            },
          }),
      ...(lens === undefined
        ? {}
        : {
            lens: async (intent: LensIntent) => {
              // Numbers go on what is under the panels, so those are out of the way first. Nothing else about them moves anything.
              if (intent.kind === "lens.open") {
                if (currentMode.current === "orb" || currentMode.current === "compact") await changeMode("expand");
                cancelPendingSettings();
                setUiCheckOpen(false);
                setWidgetLibrary(CLOSED_LIBRARY);
                setInboxOpen(false);
                setArtifactsOpen(false);
                setAgentView(undefined);
              }
              return lens.run(intent);
            },
          }),
      ...(client === undefined
        ? {}
        : {
            stopAllWork: async () => {
              await client.emergencyStop();
            },
          }),
      // Nothing moves for it: the tray is where the person already sees it, on the Orb or above the composer.
      ...(tray === undefined ? {} : { tray }),
      // The list of themes is the theme picker in Settings, on Experience, with focus on the theme in use.
      openThemeGallery: async () => {
        await openSettings("experience");
        setWidgetLibrary(CLOSED_LIBRARY);
        setThemeGalleryRequest((count) => count + 1);
      },
      ...(desktop
        ? {
            expandWindow: () => changeMode("expand"),
            setMinimal: () => changeMode("enter-compact"),
            ...(desktopBridge()?.setWindowMode === undefined
              ? {}
              : {
                  showOrbWindow: async () => {
                    setUiCheckOpen(false);
                    await changeMode("enter-orb");
                  },
                }),
            detachWidget: () => detachShownWidget(t),
            quit: () => {
              window.close();
            },
          }
        : {}),
      /*
       * "Thu nhỏ cửa sổ" reads back as going to the taskbar, so it goes to the taskbar. It used to reach the voice bar
       * because the shell had no minimize verb; a shell without one now refuses the intent rather than doing
       * something other than what was read back.
       */
      ...(windowControls
        ? {
            // The taskbar does not own the window's size. Preserve its usual return on dismissal.
            minimiseWindow: async () => {
              const result = await requestMinimize();
              if (!result.ok) throw new Error(result.refused);
              if (!result.minimized) throw new Error(t("intents.confirmFailed"));
            },
            setFullScreen: (value: boolean) => changeMode(value ? "fullscreen" : "windowed"),
          }
        : {}),
    };
  }, [
    cancelPendingSettings,
    currentMode,
    openWidgetLibrary,
    openSavedTools,
    openAgentView,
    openMiniApp,
    latestComposed,
    openSettings,
    requestMode,
    attachmentInput,
    restartSession,
    setVoiceOpen,
    openVoice,
    stopTurn,
    askAboutLatestNotice,
    client,
    recordEffectOutcome,
    actOnNotice,
    cycleModel,
    selectModel,
    selectOrbProfile,
    setTheme,
    setColorScheme,
    resetAppearance,
    canvas,
    tray,
    t,
  ]);

  const runIntent = useCallback(
    (decision: AppIntentDecision): void => {
      if (decision.kind === "needs-confirmation" && decision.intent.kind === "conversation.delete") {
        if (decision.intent.conversationId === currentConversation.current) setDeletionQuestion(decision);
        return;
      }
      if (decision.kind === "intent" && decision.intent.kind === "conversation.delete") setDeletionQuestion(undefined);
      void runAppIntent(decision, intentHost).then((run) => {
        // Only a failure is announced: a command that worked is already visible as the panel that
        // just opened, or read back out loud by the voice surface. A model switch that failed already
        // says why in the note beside the model label - near the thing it is about - so it is not said twice.
        if (!run.ran && !(decision.kind === "intent" && MODEL_SWITCH_KINDS.has(decision.intent.kind))) {
          setIntentNotice(run.say);
        } else if (run.ran && decision.kind === "intent" && decision.intent.kind === "conversation.delete") {
          setIntentNotice(run.say);
        } else if (run.ran && decision.kind === "intent" && decision.intent.kind === "notice.act") {
          // A notice action leaves nothing on screen that says it happened — the inbox may not even be open — so what
          // the node did is said, in the same words the panel uses for the same press. A dismissal says it in the
          // conversation, under Clark's reply about it, with "Undo" for as long as the node can bring the notice back.
          const { noticeId, noticeAction } = decision.intent;
          if (noticeAction === "dismiss" && noticeId !== undefined && actOnNotice !== undefined) {
            setNoticeUndo({ noticeId, afterMessageId: latestMessageId?.(), offeredAt: Date.now(), phase: "offered", text: run.say });
          } else {
            setIntentNotice(run.say);
            // "Undo dismissing the notification" said instead of pressed: the Undo left for it has nothing left to offer.
            if (noticeAction === "restore" && noticeId !== undefined) {
              setNoticeUndo((shown) =>
                shown?.noticeId === noticeId && (shown.phase === "offered" || shown.phase === "restoring")
                  ? { ...shown, phase: "restored", text: t("inbox.act.undoRestored") }
                  : shown,
              );
            }
          }
        }
        // An action the agent asked for is reported back, run or not: the agent's tool is waiting to
        // tell the model whether the screen changed, and "sent" is not an answer it may give as "done".
        if (decision.kind === "intent" && decision.controlId !== undefined) {
          client.reportHostControl(decision.controlId, { ...run, ...(clientId === undefined ? {} : { clientId }) }).catch(() => undefined);
        }
      });
    },
    [client, intentHost, actOnNotice, latestMessageId, t, clientId],
  );

  const answerDeletion = useCallback((granted: boolean): void => {
    const question = deletionQuestion;
    if (client === undefined || question === undefined || answeringDeletionRef.current || question.intent.conversationId !== currentConversation.current) return;
    answeringDeletionRef.current = true;
    setAnsweringDeletion(true);
    void client.confirmAppIntent({confirmationToken: question.confirmationToken, decision: granted ? "granted" : "denied"})
      .then((decision) => {
        setDeletionQuestion(undefined);
        runIntent(decision);
      })
      .catch(() => {
        setDeletionQuestion(undefined);
        setIntentNotice(t("intents.confirmFailed"));
      })
      .finally(() => {
        answeringDeletionRef.current = false;
        setAnsweringDeletion(false);
      });
  }, [client, deletionQuestion, runIntent, t]);

  useEffect(() => { setDeletionQuestion(undefined); }, [conversationId]);

  const undoNoticeDismissal = useCallback((): void => {
    const current = noticeUndo;
    if (current?.phase !== "offered" || actOnNotice === undefined) return;
    // Only this Undo's own line changes, and only if it is still the one on screen when the answer comes.
    const settle = (phase: NoticeUndoPhase, text: string) =>
      setNoticeUndo((shown) => (shown?.offeredAt === current.offeredAt && shown.noticeId === current.noticeId ? { ...shown, phase, text } : shown));
    // Marked at once, so a second press cannot send a second restore while the first is on its way.
    setNoticeUndo({ ...current, phase: "restoring" });
    actOnNotice(current.noticeId, "restore", "click").then(
      () => settle("restored", t("inbox.act.undoRestored")),
      (cause: unknown) =>
        settle(
          "failed",
          cause instanceof Error && cause.message !== ""
            ? refusalReason(cause)
            : t("inbox.act.undoFailed").replace("{reason}", `${t("inbox.reason.unavailable")}.`),
        ),
    );
  }, [noticeUndo, actOnNotice, t]);

  // The undo is offered exactly as long as the node keeps the notice restorable, then says quietly that it has passed.
  useEffect(() => {
    if (noticeUndo?.phase !== "offered") return;
    const { offeredAt, noticeId } = noticeUndo;
    const timer = setTimeout(
      () =>
        setNoticeUndo((shown) =>
          shown?.phase === "offered" && shown.offeredAt === offeredAt && shown.noticeId === noticeId
            ? { ...shown, phase: "expired", text: t("inbox.act.undoExpired") }
            : shown,
        ),
      Math.max(0, offeredAt + NOTICE_DISMISS_UNDO_WINDOW_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [noticeUndo, t]);

  // It belongs to the conversation it was said in.
  useEffect(() => {
    setNoticeUndo(undefined);
  }, [conversationId]);

  const clickIntent = useCallback(
    (kind: AppIntentKind, extra?: { inboxTarget?: string; savedToolSource?: string }): void => {
      if (client === undefined) return;
      // The conversation the click was made in, read now: the logo leaves it before the node has answered.
      const request = {
        kind,
        source: "click" as const,
        ...(conversationId === undefined ? {} : { conversationId }),
        ...(extra?.inboxTarget === undefined ? {} : { inboxTarget: extra.inboxTarget }),
        ...(extra?.savedToolSource === undefined ? {} : { savedToolSource: extra.savedToolSource }),
      };
      // Only the logo is carried out before the node answers. Leaving the start screen for itself leaves nothing behind,
      // so there is nothing to say when the node could not be told.
      const leftConversation = kind === "nav.home" && conversationId !== undefined;
      // A notification or another navigation can take focus while the gear waits for the node.
      const surfaceAtClick = surfaceRequest.current;
      void clickAppIntent(kind, {
        managesWindow: hasDesktopChrome(),
        ask: () => client.sendAppIntent(request),
        run: (decision) => {
          if (kind === "settings.open" && surfaceAtClick !== surfaceRequest.current) {
            setIntentNotice(t("intents.settingsSuperseded"));
            return;
          }
          runIntent(decision);
        },
        ...(extra?.inboxTarget === undefined ? {} : { target: { inboxTarget: extra.inboxTarget } }),
        onLookupFailed: () => setIntentNotice(t("intents.commandLookupFailed")),
        ...(leftConversation
          ? { onUnrecorded: () => setIntentNotice(t(replying ? "intents.newConversationKeptReplying" : "intents.newConversationKept")) }
          : {}),
        ...(watchNewStart === undefined ? {} : { watchStart: watchNewStart }),
      });
    },
    [client, conversationId, replying, runIntent, setIntentNotice, t, watchNewStart],
  );

  // A notice is a remark about something that just happened, not a permanent line of text.
  useEffect(() => {
    if (intentNotice === undefined) return;
    const timer = setTimeout(() => setIntentNotice(undefined), 6000);
    return () => clearTimeout(timer);
  }, [intentNotice]);

  // A command that was typed and recognised is answered by the host, so the node sends the
  // decision with the timeline and it is carried out here — the same executor a spoken command
  // and a click use.
  useEffect(() => {
    if (pendingIntent === undefined) return;
    setPendingIntent(undefined);
    runIntent(pendingIntent);
  }, [pendingIntent, runIntent]);

  return {
    uiCheckOpen,
    desktopSettings: settingsWindow !== undefined,
    setUiCheckOpen,
    settingsTab,
    themeGalleryRequest,
    openSettings,
    widgetLibrary,
    setWidgetLibrary,
    openWidgetLibrary,
    inboxOpen,
    setInboxOpen,
    inboxTarget,
    clearInboxTarget,
    artifactsOpen,
    setArtifactsOpen,
    agentView,
    openAgentView,
    closeAgentView,
    intentNotice,
    deletionQuestion,
    answeringDeletion,
    answerDeletion,
    noticeUndo,
    undoNoticeDismissal,
    setIntentNotice,
    runIntent,
    clickIntent,
    pendingIntent,
    setPendingIntent,
    liveRefresh,
    bumpLiveRefresh,
  };
}
