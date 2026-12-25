import { type ReactElement, type ReactNode, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";

import { VOICE_ATTACHMENT_PICK_LIMIT, type AppIntentDecision, type VoiceProgress, type VoiceState } from "@clarkcant/contracts";

import type { GatewayClient } from "./api.ts";
import type { VoiceAttachments } from "./attachments.ts";
import { desktopIsAway, onDesktopAway } from "./desktop-away.ts";
import { answerWidgetPerform } from "./frame-performs.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { applyVoiceProgress, type LiveVoiceReply } from "./live-reply.ts";
import { Orb } from "./Orb.tsx";
import type { ResolvedOrbProfile } from "./orb-profile.ts";
import { useStageView } from "./stage/shell-store.ts";
import { rememberSpoken, showStageVoice } from "./stage/stage-presence.ts";
import { VoiceUnavailable } from "./voice-unavailable.tsx";
import type { VoiceProject, VoiceSession, VoiceTranscriptUpdate, VoiceTrouble } from "./voice-session.ts";
import type { WebsiteEditSelection, WebsiteReviewSelection } from "./website-reviews.ts";
import { isInDialog, keepTabIn } from "./tab-loop.ts";
import type { TurnScreen } from "./workspace/turn-screen.ts";

/**
 * Voice, as its own screen.
 *
 * The session itself lived in a card inside settings, which was the wrong place for it twice over: a
 * settings panel is where configuration lives, and a voice conversation is not configuration; and the
 * microphone button in the composer was disabled with a tooltip, so the one control a user would press
 * to start talking was the one control that did nothing.
 *
 * This is the surface that button opens. It covers the conversation rather than sitting beside it,
 * because speaking and reading are different modes and a half-screen version of both is worse than
 * either — which is what the design reference asks for, including the waveform, the live transcript and
 * the three controls.
 *
 * Two states are honest rather than decorative: the waveform is driven by the loudness of actual frames
 * in both directions, so it moves when the microphone hears something and when the model speaks, and a
 * session with no node behind it says what is missing instead of showing a microphone that records
 * nothing.
 */

/** How many bars the waveform has. The design's number, and it is what fits the width at this size. */
export const WAVEFORM_BARS = 23;

/**
 * The bar heights for a history of levels, tallest in the middle.
 *
 * The envelope is what makes a waveform read as one: a row of bars that all follow the same number is a
 * level meter, and a level meter is not what the design draws. The newest level is the loudest the bars
 * get, and the taper towards the ends is fixed, so the shape stays recognisable while the sound changes.
 *
 * Pure, so the shape can be asserted without an audio device.
 */
export function waveformBars(levels: readonly number[], count = WAVEFORM_BARS): number[] {
  const middle = (count - 1) / 2;
  return Array.from({ length: count }, (_, index) => {
    // Newest samples at the ends so the row reads as a wave passing through, oldest in the middle.
    const sample = levels[levels.length - 1 - Math.abs(index - middle)] ?? 0;
    const envelope = 1 - Math.abs(index - middle) / (middle + 1);
    // A floor so the row is always visible: silence is still a microphone that is open.
    return Math.max(0.06, Math.min(1, sample) * (0.35 + 0.65 * envelope));
  });
}

const STATE_WORD_KEYS: Record<VoiceState, MessageKey> = {
  idle: "voice.state.idle",
  connecting: "voice.state.connecting",
  listening: "voice.state.listening",
  thinking: "voice.state.thinking",
  speaking: "voice.state.speaking",
  reconnecting: "voice.state.reconnecting",
  ended: "voice.state.ended",
  failed: "voice.state.failed",
};

const TROUBLE_WORDS: Record<VoiceTrouble, MessageKey> = {
  "microphone-denied": "tray.trouble.micDenied",
  "microphone-missing": "tray.trouble.micMissing",
  ended: "tray.trouble.ended",
};

/** Whose key a credential name stands for, as its owner writes its own name. */
const KEY_OWNERS: Readonly<Record<string, string>> = { gemini: "Google Gemini" };

/**
 * Fold one transcript update into what is on screen.
 *
 * A non-final update is the same sentence still being written, and it carries the text so far rather than a
 * fragment to append - so it replaces the entry before it. Appending instead produces a wall of fragments,
 * each one the answer as it stood a moment ago, which is what "streaming" looks like when it is done wrong.
 *
 * A final update settles the line in progress rather than adding a second one: the sentence as it was finally heard
 * (or corrected) replaces its interim reading, so one thing said is one line. A final without words only closes the
 * line in progress, and is nothing to show on its own.
 *
 * A corrected user transcript can arrive after the answer starts. An assistant final, though, can be a local
 * reply to a new question while the earlier answer is still streaming. Never fold it across that question.
 */
export function foldTranscriptUpdate(
  current: readonly VoiceTranscriptUpdate[],
  update: VoiceTranscriptUpdate,
): VoiceTranscriptUpdate[] {
  const at = update.final
    ? current.findLastIndex((line) => line.role === update.role || (update.role === "assistant" && line.role === "user" && line.final))
    : current.length - 1;
  const line = at >= 0 ? current[at] : undefined;
  const empty = update.text.trim() === "";
  if (line !== undefined && line.role === update.role && !line.final) {
    const next = [...current];
    next[at] = update.final && empty ? { ...line, final: true } : update;
    return next;
  }
  if (update.final && empty) return [...current];
  return [...current, update];
}

/** Keep the live region mounted between replies. An interim or a new request clears the prior outcome. */
export function VoiceReviewOutcome({ latest, problem, nativeCollapsed }: {
  latest: VoiceTranscriptUpdate | undefined;
  problem: string | undefined;
  nativeCollapsed?: boolean;
}): ReactElement {
  const message = problem ?? (latest?.role === "assistant" && latest.final ? latest.text : undefined);
  return (
    <p
      className={nativeCollapsed ? "cc-sr-only" : "cc-voice-review-outcome"}
      role="status"
      aria-atomic="true"
      tabIndex={message && !nativeCollapsed ? 0 : undefined}
    >
      {message}
    </p>
  );
}

/**
 * Whether there is a voice conversation here, or one on its way. A view whose session failed or ended has none. One with
 * its microphone off still does: the node keeps one session at a time, so another screen has to take this one over.
 */
export const isLive = (state: VoiceState): boolean => state !== "idle" && state !== "ended" && state !== "failed";

type VoiceFiles = Pick<VoiceAttachments, "attachmentIds" | "filenames" | "pickWhileSpeaking" | "previews">;

function VoiceFilePicker({ files, noteId, listening, frozen, presses, onPick }: {
  files: VoiceFiles;
  noteId: string;
  listening: boolean;
  frozen: boolean;
  presses: RefObject<Set<number | "Space">>;
  onPick: (id: string, eventTime: number) => boolean;
}): ReactElement {
  const t = useT();
  const [picks, setPicks] = useState<string[]>([]);
  const [changes, setChanges] = useState(0);
  const limit = changes >= VOICE_ATTACHMENT_PICK_LIMIT;
  const disabled = !listening || frozen || limit;
  // Keep activation on native click. A drag can end outside the picker without clicking anything.
  useEffect(() => {
    const held = presses.current;
    const release = (event: PointerEvent) => { held.delete(event.pointerId); };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    return () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      held.clear();
    };
  }, [presses]);
  return (
    <>
      <p className="cc-voice-sub" role="status" id={noteId} data-voice-attachments="pending">
        {t(frozen ? "voice.picksFrozen" : limit ? "voice.picksLimit" : "voice.pickFiles")}
      </p>
      <div className="cc-voice-picks" role="group" aria-labelledby={noteId}>
        {files.attachmentIds.map((id, index) => {
          const position = picks.indexOf(id);
          const url = files.previews?.get(id);
          return (
            <button
              key={id}
              type="button"
              className="cc-action cc-voice-pick"
              autoFocus={index === 0}
              aria-pressed={position >= 0}
              aria-disabled={disabled}
              onPointerDown={(event) => {
                if (!disabled && event.button === 0) presses.current.add(event.pointerId);
              }}
              onKeyDown={(event) => {
                if (!disabled && event.key === " ") presses.current.add("Space");
              }}
              onKeyUp={(event) => {
                if (event.key === " ") presses.current.delete("Space");
              }}
              onBlur={() => { presses.current.delete("Space"); }}
              aria-description={fillMessage(t("composer.attachments.position"), {
                index: position >= 0 ? position + 1 : index + 1,
                count: position >= 0 ? picks.length : files.attachmentIds.length,
              })}
              onClick={(event) => {
                if (disabled || !onPick(id, event.timeStamp)) return;
                setChanges((n) => n + 1);
                setPicks((current) => current.includes(id) ? current.filter((pick) => pick !== id) : [...current, id]);
              }}
            >
              <span aria-hidden="true">{position >= 0 ? position + 1 : "+"}</span>
              {url !== undefined && <img className="cc-chip-preview" src={url} alt="" draggable={false} />}
              <bdi>{files.filenames[index]}</bdi>
            </button>
          );
        })}
        <span className="cc-sr-only" role="status">
          {picks.length > 0 && (
            <>{t("composer.attachments.order")} · <bdi>{picks.map((id) => files.filenames[files.attachmentIds.indexOf(id)]).join(", ")}</bdi></>
          )}
        </span>
      </div>
    </>
  );
}

export interface VoiceOverlayProps {
  /** Absent when this surface has no node to talk to; it can then only describe the gap. */
  client?: GatewayClient;
  /** Omitted before the first message of a conversation; the node then records nothing. */
  conversationId?: string;
  /** The files chosen at open, independent of later changes in the composer. */
  selectedFiles?: VoiceFiles;
  selectedProject?: VoiceProject;
  websiteReview?: WebsiteReviewSelection;
  websiteEdit?: WebsiteEditSelection;
  /** What is on the page behind this, for a sentence that points at something there. */
  turnScreen?: TurnScreen;
  onAttachmentsUsed?: (attachmentIds: readonly string[]) => void;
  /** What the context tray holds now: how many things, and the files among them that are ready to go with a sentence. */
  trayNow?: { items: number; attachmentIds: readonly string[]; filenames: readonly string[] } | undefined;
  /** The context tray itself, drawn under the Orb. */
  tray?: ReactNode;
  /** What Clark last asked or made that needs a look or a press, so nobody has to open the chat for it. */
  answer?: ReactNode;
  /** Files dropped or pasted anywhere on this screen. A paste is only ever the person's own: nothing reads the clipboard. */
  onFiles?: ((files: readonly File[], way: "drop" | "paste") => void) | undefined;
  /** Whether the microphone is on, for something outside that would start a session in this one's place. */
  onMicrophone?: ((on: boolean) => void) | undefined;
  /** This view is still open and its session failed or ended, so the person is not talking to Clark here. */
  onOver?: ((over: boolean) => void) | undefined;
  /** Starting again is a press like the first: another screen may have the talk by now, and is asked about. */
  askFirst?: ((open: () => void) => void) | undefined;
  /** Leaves the voice mode. The session is ended with it, never left recording behind a closed view. */
  onClose: (intent: { focusComposer: boolean }) => void;
  /**
   * The conversation gained a message while this session was open.
   *
   * The voice socket writes its messages through the same turn a typed message takes, but it is a
   * different socket: nothing on it draws the conversation, so the surface that owns the timeline has to
   * be told to read it again.
   */
  onAnswered?: () => void;
  /** A throttled read for legacy transcripts and a follow-up if the immediate read misses the answer. */
  onProgress?: () => void;
  /** The same live row Chat uses for a typed turn, independent of the spoken transcript. */
  onLiveReply?: (reply: LiveVoiceReply | undefined) => void;
  /**
   * A decision the node made about a command spoken during this session.
   *
   * Handed to whoever owns the executor rather than acted on here: one function runs an intent whether it came from
   * a click or a voice, and this overlay is deliberately not that function.
   */
  onAppIntent?: (decision: AppIntentDecision, saidAt?: number) => void;
  /**
   * A spoken widget action has run on the node; the host should re-read the surface. Typed structurally so this prop
   * does not depend on the session module's exported shape.
   */
  onWidgetActionResult?:
    | ((result: { ok: boolean; say: string; instanceId?: string | undefined; revision?: number | undefined }) => void)
    | undefined;
  /**
   * The widget on screen, if any.
   *
   * An id, because the node builds the view it decides against from what it holds. Passed down rather than read from
   * the client here: this overlay owns the microphone, and what is on screen belongs to the surface behind it.
   */
  focusedInstanceId?: string | undefined;
  /** The mini-app the person has open or selected, if any: the one "save this as a tool" is about when it is said. */
  openMiniApp?: string | undefined;
  /**
   * Start out of the way, showing only the bar.
   *
   * The collapsed presentation is what the desktop window becomes when it shrinks, and this is how a browser can
   * be put into it too - without pretending to have a shell, and without the test inventing a second bar.
   */
  startCollapsed?: boolean | undefined;
  /** Something the person asked for is open under this screen, which steps aside for it once. */
  aside?: boolean;
  /** Present while the native window is collapsed. Restoring it never reopens the voice socket. */
  onRestoreWindow?: (() => void) | undefined;
  /** The Settings dialog can take the controls without taking ownership of the session. */
  settingsHost?: HTMLDivElement | null;
  requires?: string;
  unblockedBy?: string;
  /**
   * The personalized orb, the same resolved profile the conversation draws.
   *
   * Voice is another mode for the same Clark, so the orb it shows is the one the person chose, including a
   * stored reduced-motion choice; without it the style would vanish the moment someone started talking.
   */
  orbProfile?: ResolvedOrbProfile | undefined;
}

// Keep the choice for this window, including when site storage is disabled.
// Opening another session is still an explicit action.
const quietWindows = new WeakMap<Window, boolean>();
const quietKey = "cc_quiet_replies";

function readQuietPreference(): boolean {
  if (typeof window === "undefined") return false;
  const current = quietWindows.get(window);
  if (current !== undefined) return current;
  try {
    return window.sessionStorage.getItem(quietKey) === "1";
  } catch {
    return false;
  }
}

export function VoiceOverlay({
  client,
  conversationId,
  selectedFiles,
  selectedProject,
  websiteReview,
  websiteEdit,
  turnScreen,
  onAttachmentsUsed,
  trayNow,
  tray,
  answer,
  onFiles,
  onMicrophone,
  onOver,
  askFirst = (open) => open(),
  onClose,
  onAnswered,
  onProgress,
  onLiveReply,
  onAppIntent,
  onWidgetActionResult,
  focusedInstanceId,
  openMiniApp,
  startCollapsed = false,
  aside = false,
  onRestoreWindow,
  settingsHost,
  requires,
  unblockedBy,
  orbProfile,
}: VoiceOverlayProps): ReactElement {
  const t = useT();
  const effectiveRequires = requires ?? t("voice.defaultRequires");
  const effectiveUnblockedBy = unblockedBy ?? t("voice.defaultUnblockedBy");
  const [state, setState] = useState<VoiceState>("connecting");
  const [muted, setMuted] = useState(false);
  const [repliesMuted, setRepliesMuted] = useState(readQuietPreference);
  const [soundReady, setSoundReady] = useState(false);
  const [filesUsed, setFilesUsed] = useState<readonly string[]>();
  const [picksFrozen, setPicksFrozen] = useState(false);
  /** Every file this view was told of, by its id, for as long as it is open. */
  const namesById = useRef(new Map<string, string>());
  const pickPresses = useRef(new Set<number | "Space">());
  const fileNoteId = useId();
  const projectNoteId = useId();
  const endButton = useRef<HTMLButtonElement>(null);
  /**
   * Whether the session is out of the way.
   *
   * The session keeps running while it is collapsed: this hides the body, not the microphone.
   */
  // On the stage, plain talking starts as the bar: the stage's Orb shows the session and the work stays in sight. A
  // session with files or a project to show opens whole, as it does elsewhere.
  const onStage = useStageView().active && selectedFiles === undefined && selectedProject === undefined && !settingsHost;
  // A full-screen voice surface or a native Orb hides the review. Restoring it cannot revive a spoken reference.
  const [minimized, setMinimized] = useState(startCollapsed || !!websiteReview || !!websiteEdit || onStage);
  const startedOnStage = useRef(onStage);
  // What the person asked to see is under this screen, so it makes way as it opens. They may still bring it back.
  useEffect(() => {
    if (aside) setMinimized(true);
  }, [aside]);
  const reviewCovered = useRef(false);
  const nativeCollapsed = onRestoreWindow !== undefined;
  const collapsed = minimized || nativeCollapsed;
  const expandButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // It covers what had the keyboard, so the keyboard comes along. A control that asked for it as it opened keeps it.
    if (!collapsed && dialog.current?.contains(document.activeElement) === false) dialog.current.focus({ preventScroll: true });
  }, [collapsed]);
  useLayoutEffect(() => {
    if (nativeCollapsed) {
      reviewCovered.current = true;
      expandButton.current?.focus({ preventScroll: true });
    }
  }, [nativeCollapsed]);
  const wasInSettings = useRef(false);
  useEffect(() => {
    // The portal replaced the original voice button. Restore focus after the modal's
    // cleanup, unless another dialog took its place.
    if (wasInSettings.current && !settingsHost && !document.activeElement?.closest('[aria-modal="true"]')) {
      expandButton.current?.focus({ preventScroll: true });
    }
    wasInSettings.current = !!settingsHost;
  }, [settingsHost]);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  /** Why there is no session, when that is something the person can put right from here. */
  const [trouble, setTrouble] = useState<VoiceTrouble | undefined>(undefined);
  const troubleBlock = useRef<HTMLDivElement>(null);
  // Why it stopped is above what was being read, which may have been scrolled to.
  useEffect(() => {
    void troubleBlock.current?.scrollIntoView({ block: "nearest" });
  }, [trouble]);
  /** Raised by the person's own press on "try again". Nothing else opens the microphone a second time. */
  const [attempt, setAttempt] = useState(0);
  /** The microphone was turned off because the window was hidden, and says so until it is turned on again. */
  const [mutedWhileHidden, setMutedWhileHidden] = useState(false);
  /** The computer was locked or slept: the microphone and Clark's voice are off until the person turns one on. */
  const [left, setLeft] = useState(false);
  const leftRef = useRef(false);
  leftRef.current = left;
  /** Whether that happened while there was no session yet to turn off. */
  const leftWhileOpening = useRef(false);
  /**
   * The credential the node refused the session for, when it refused for one.
   *
   * A refusal is not the same as a failure: a node with no key for the live provider is asking a question, and the
   * person can answer it here rather than reading that voice does not work and guessing why.
   */
  const [needsKey, setNeedsKey] = useState<string | undefined>(undefined);
  const [keyDraft, setKeyDraft] = useState("");
  const [keySaved, setKeySaved] = useState(false);
  const [editUnavailable, setEditUnavailable] = useState(false);
  const [keyStatus, setKeyStatus] = useState<string | undefined>(undefined);
  /**
   * A sentence the agent could not answer.
   *
   * Kept apart from `problem`, which means the session itself failed: this one leaves the microphone
   * open and the next sentence gets its own attempt, so it must not read as a broken session.
   */
  const [answerProblem, setAnswerProblem] = useState<string | undefined>(undefined);
  const [utterances, setUtterances] = useState<VoiceTranscriptUpdate[]>([]);
  const [recordedMessages, setRecordedMessages] = useState<number | undefined>(undefined);
  const [bars, setBars] = useState<number[]>(() => waveformBars([0, 0, 0, 0, 0]));
  const [level, setLevel] = useState(0);
  /**
   * Frame counts in both directions.
   *
   * Published as attributes because "the microphone is open" and "audio is actually moving" are
   * different claims, and only the second one is a working session. The browser suite reads them; a
   * person debugging a silent session reads them.
   */
  const [frames, setFrames] = useState({ captured: 0, heard: 0 });

  const sessionRef = useRef<VoiceSession | undefined>(undefined);
  /**
   * Tell the node which widget is on screen.
   *
   * Sent whenever the focus changes, and once more by `start` the moment the session exists. The second send is
   * what makes it reach the node: the session comes into existence after this component has rendered, and by then the
   * node has usually reported "listening" already, so the state the session opens with is not a change and no effect
   * re-runs for it. Without that send the first spoken action on an open widget was answered as if nothing were open,
   * and later ones only when a state change happened to render between two frames - a race a slower machine lost on
   * every sentence. The ref carries the focus to `start`, which is not re-created when the focus changes.
   */
  const focusedRef = useRef(focusedInstanceId);
  focusedRef.current = focusedInstanceId;
  useEffect(() => {
    sessionRef.current?.focus(focusedInstanceId);
  }, [focusedInstanceId]);
  const openMiniAppRef = useRef(openMiniApp);
  openMiniAppRef.current = openMiniApp;
  useEffect(() => {
    sessionRef.current?.miniApp?.(openMiniApp);
  }, [openMiniApp]);
  const trayRef = useRef(trayNow);
  trayRef.current = trayNow;
  const trayKey = trayNow === undefined ? "" : [trayNow.items, ...trayNow.attachmentIds].join(" ");
  /** Files that were taken out of the tray never go with the next sentence, also where the node cannot be told so. */
  const tellTray = (session: VoiceSession | undefined): void => {
    const now = trayRef.current;
    if (session === undefined || now === undefined) return;
    if (session.tray?.(now) === true || selectedFiles === undefined || selectedFiles.pickWhileSpeaking === true || filesUsed !== undefined) return;
    if (selectedFiles.attachmentIds.every((id) => now.attachmentIds.includes(id))) return;
    endSession();
    onClose({ focusComposer: true });
  };
  useEffect(() => {
    tellTray(sessionRef.current);
    // The key is everything the node is told. What tells it is the same whichever render made it.
  }, [trayKey, filesUsed]);
  /** Rolling levels, newest last. A ref because it is read per frame and only summarised into bars. */
  const levels = useRef<number[]>(new Array(WAVEFORM_BARS).fill(0));

  const opening = useRef<AbortController | undefined>(undefined);
  const endSession = useCallback((): void => {
    opening.current?.abort();
    const session = sessionRef.current;
    sessionRef.current = undefined;
    setSoundReady(false);
    void session?.end().catch(() => undefined);
    setMuted(false);
  }, []);

  const quietWhileHidden = (session: VoiceSession, listening: boolean): void => {
    session.setRepliesMuted(true);
    if (!listening) return;
    session.setMuted(true);
    setMuted(true);
    setMutedWhileHidden(true);
  };

  const quietWhileAway = (session: VoiceSession): void => {
    session.setRepliesMuted(true);
    session.setMuted(true);
    setMuted(true);
    setLeft(true);
  };

  const start = (signal: AbortSignal): void => {
    if (client === undefined || signal.aborted) return;
    /*
     * A session with no conversation cannot answer.
     *
     * The node answers a spoken sentence inside the conversation the agent works in, so without one it transcribes the
     * sentence and drops it: no reply, no error, and a surface that looks like it is listening. Saying so here is the
     * difference between a person who knows what is missing and a person who reports that voice does not work.
     */
    if (conversationId === undefined) {
      setProblem(t("voice.noSessionNoConversation"));
      setState("failed");
      return;
    }
    setProblem(undefined);
    setTrouble(undefined);
    setNeedsKey(undefined);
    setKeyStatus(undefined);
    setKeySaved(false);
    setMutedWhileHidden(false);
    setLeft(false);
    leftWhileOpening.current = desktopIsAway();
    setAnswerProblem(undefined);
    setRecordedMessages(undefined);
    setUtterances([]);
    levels.current = new Array(WAVEFORM_BARS).fill(0);
    setState("connecting");
    setSoundReady(false);

    // Only this socket can advance its row. A status question or an interruption may
    // finish a spoken transcript while the original work is still running.
    let liveReply: LiveVoiceReply | undefined;
    const clearReply = () => {
      if (signal.aborted || !liveReply) return;
      liveReply = undefined;
      onLiveReply?.(undefined);
    };

    void client
      .openVoiceSession({
        conversationId,
        repliesMuted,
        signal,
        ...(turnScreen && { turnScreen }),
        ...(selectedProject && { project: selectedProject }),
        ...(selectedFiles === undefined ? {} : { attachmentIds: selectedFiles.attachmentIds }),
        ...(selectedFiles?.pickWhileSpeaking ? { pickWhileSpeaking: true } : {}),
        ...(websiteReview && !selectedFiles && {
          websiteReview: { review: websiteReview.review, current: () => !reviewCovered.current && websiteReview.current() },
        }),
        ...(websiteEdit && !selectedFiles && {
          websiteEdit: { ...websiteEdit, current: () => !reviewCovered.current && websiteEdit.current() },
        }),
        events: {
          onState: setState,
          ...(onLiveReply && {
            onProgress: (frame: VoiceProgress) => {
              if (signal.aborted) return;
              const next = applyVoiceProgress(liveReply, frame);
              if (next === liveReply) return;
              liveReply = next;
              onLiveReply(next);
              // Both the original words and each accepted correction belong to the stored timeline.
              if (frame.event.type === "begin" || frame.event.type === "revised" || frame.event.type === "end") onAnswered?.();
              if (frame.event.type === "end") onProgress?.();
            },
          }),
          onWebsiteEditUnavailable: () => setEditUnavailable(true),
          isAttachmentPickPending: () => pickPresses.current.size > 0,
          onPicksFrozen: () => setPicksFrozen(true),
          onAttachmentsUsed: (attachmentIds) => {
            // The receipt only clears the original chip ids, even when the overlay has just closed.
            onAttachmentsUsed?.(attachmentIds);
            if (signal.aborted) return;
            setFilesUsed(attachmentIds);
            onAnswered?.();
          },
          onTranscript: (update) => {
            // A transcript means the path is working again, so a failure from an earlier sentence is
            // no longer news.
            setAnswerProblem(undefined);
            setUtterances((current) => foldTranscriptUpdate(current, update));
            // Older nodes and commands without a progress stream still rely on throttled reads.
            if (!liveReply || liveReply.messageId) onProgress?.();
            if (update.role === "assistant" && update.final) onAnswered?.();
          },
          onLevel: ({ level: heard }) => {
            const history = levels.current;
            //
            // Held for a few frames rather than shown for one.
            //
            // The session reports a level for the microphone and for its own voice, and audio arrives in bursts:
            // a bar that falls straight back to zero between them is a bar that looks broken while the thing it
            // is following is still talking - which is what the reading voice looked like.
            const previous = history[history.length - 1] ?? 0;
            history.push(Math.max(heard, previous * 0.6));
            if (history.length > WAVEFORM_BARS) history.shift();
            setLevel(heard);
            setBars(waveformBars(history));
          },
          onCaptureFrame: (sent) => setFrames((current) => ({ ...current, captured: sent })),
          onAnswerFailed: (failure) => setAnswerProblem(failure.message),
          ...(onAppIntent === undefined ? {} : { onAppIntent }),
          ...(onWidgetActionResult === undefined ? {} : { onWidgetActionResult }),
          // What Clark asked a widget on this page to perform while answering: the same hand-off a typed turn makes.
          onWidgetPerform: (event) => {
            void answerWidgetPerform(event, (performId, report) => client.reportWidgetPerform(performId, report));
          },
          onAudioFrame: (received) => setFrames((current) => ({ ...current, heard: received })),
          onTrouble: (kind) => {
            if (signal.aborted) return;
            setTrouble(kind);
            // The provider is gone but this side would go on listening: let the microphone go before saying it is off.
            if (kind === "ended") void sessionRef.current?.end().catch(() => undefined);
          },
          onError: (message) => {
            clearReply();
            setProblem(message);
            setState("failed");
            sessionRef.current = undefined;
          },
          onRefused: (refusal) => {
            // Only the refusal that has something to do about it sets this: the name comes from the node, so the field
            // asks for the credential the node actually wants rather than for one this code assumes.
            if (refusal.reason === "missing-credential" && refusal.credentialName !== undefined) {
              setNeedsKey(refusal.credentialName);
            }
          },
          onEnded: (count) => {
            clearReply();
            setRecordedMessages(count);
            setState("ended");
            sessionRef.current = undefined;
            // A sentence the agent could not answer is still written, by the fallback, when the session
            // closes. Asking once more here is what makes that visible without a reload.
            onAnswered?.();
          },
        },
      })
      .then((session) => {
        if (signal.aborted) {
          void session.end().catch(() => undefined);
          return;
        }
        sessionRef.current = session;
        setSoundReady(true);
        // Before the first captured audio leaves the page: the session resolves in the same turn capture starts, and
        // the frames go out on this socket in order, so the node knows the focus before it can hear a sentence.
        session.focus(focusedRef.current);
        session.miniApp?.(openMiniAppRef.current);
        // The window may have been hidden since the person asked for this, and nobody is there to be heard.
        if (leftWhileOpening.current) quietWhileAway(session);
        else if (document.hidden) quietWhileHidden(session, true);
        tellTray(session);
        setState(session.state);
      })
      .catch((cause: unknown) => {
        if (signal.aborted) return;
        // The node's refusal is worded for a person, so it is shown as it arrived.
        setProblem(cause instanceof Error ? cause.message : t("voice.startFailedGeneric"));
        setState("failed");
        sessionRef.current = undefined;
      });
  };

  const leave = (): void => {
    endSession();
    onClose({ focusComposer: nativeCollapsed });
  };
  const leaveNow = useRef(leave);
  leaveNow.current = leave;
  const covers = !collapsed && !settingsHost;
  useEffect(() => {
    if (!covers) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const here = dialog.current;
      if (here === null || event.defaultPrevented) return;
      // One that opened over this has the keyboard, and gives it back.
      if ([...document.querySelectorAll('[aria-modal="true"]')].some((other) => other !== here)) return;
      if (event.key === "Tab") keepTabIn(event, here);
      const at = document.activeElement;
      if (event.key !== "Escape" || here.contains(at)) return;
      event.preventDefault();
      // From a question drawn above this, it leads back here. The question still waits, and nothing here has ended.
      if (isInDialog(here, at)) here.focus({ preventScroll: true });
      // The keyboard's place can go away with a control. Escape still means this.
      else if (!event.repeat) leaveNow.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [covers]);

  // The owner unmounts this overlay on a conversation switch. Home can clear the visible id
  // during an ordinary spoken command. Keep its socket alive to deliver the read-back.
  // During React's development effect replay the first signal is already cancelled by the microtask.
  useEffect(() => {
    const controller = new AbortController();
    opening.current = controller;
    queueMicrotask(() => start(controller.signal));
    return endSession;
  }, [client, endSession, attempt]);

  const toggleReplies = (): void => {
    const session = sessionRef.current;
    if (!session) return;
    // Off because of the lock, it is on again with one press, which changes nothing about the person's own choice.
    const next = !(repliesMuted || left);
    session.setRepliesMuted(next);
    setRepliesMuted(next);
    setLeft(false);
    quietWindows.set(window, next);
    try {
      if (next) window.sessionStorage.setItem(quietKey, "1");
      else window.sessionStorage.removeItem(quietKey);
    } catch {
      // The current window can still remember the choice.
    }
  };

  const toggleMute = useCallback((): void => {
    const next = !muted;
    setMuted(next);
    setMutedWhileHidden(false);
    sessionRef.current?.setMuted(next);
    if (next || !leftRef.current) return;
    setLeft(false);
    sessionRef.current?.setRepliesMuted(quietRef.current);
  }, [muted]);

  const live = isLive(state);
  const micOn = live && !muted;
  useEffect(() => {
    onOver?.(!live);
    return () => onOver?.(false);
  }, [live, onOver]);
  useEffect(() => {
    onMicrophone?.(micOn);
    return () => onMicrophone?.(false);
  }, [micOn, onMicrophone]);
  /*
   * A hidden window neither listens nor speaks. What was being read stops, the microphone goes off, and coming back
   * turns neither on: the person does, when they are looking again. What is answered meanwhile is there to read.
   */
  const quietRef = useRef(repliesMuted);
  quietRef.current = repliesMuted;
  useEffect(() => {
    const onVisibility = (): void => {
      const session = sessionRef.current;
      if (session === undefined) return;
      if (!document.hidden) {
        session.setRepliesMuted(quietRef.current || leftRef.current);
        return;
      }
      quietWhileHidden(session, micOn);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [micOn]);
  /*
   * A locked or sleeping computer is the same, with nobody there at all. It also holds Clark's voice after the person is
   * back: the window may never have been hidden, and an answer read out to whoever unlocks is not theirs to start.
   */
  useEffect(() => onDesktopAway(() => {
    const session = sessionRef.current;
    if (session === undefined) leftWhileOpening.current = true;
    else quietWhileAway(session);
  }), []);
  const speakerOff = repliesMuted || left;
  // A pinned file, or one attached since, goes with the next sentence as the first ones did.
  const again = filesUsed !== undefined && selectedFiles?.pickWhileSpeaking !== true && (trayNow?.attachmentIds.length ?? 0) > 0;
  const fileState = filesUsed && !again ? "used" : live ? "pending" : "kept";
  const picking = selectedFiles?.pickWhileSpeaking && fileState === "pending";
  useEffect(() => {
    // The focused choice disappears on a receipt or a failed selection. Keep Escape and Tab in the voice surface.
    if (selectedFiles?.pickWhileSpeaking && !picking && document.activeElement === document.body) {
      endButton.current?.focus();
    }
  }, [picking, selectedFiles]);
  // A file added since the Orb opened has its name in the tray only, which is empty again once the file has gone.
  for (const known of [selectedFiles, trayNow]) known?.attachmentIds.forEach((id, index) => namesById.current.set(id, known.filenames[index] ?? ""));
  // What is in the tray now, once it is known: one taken out since is not going with the sentence any more.
  const filenames = selectedFiles === undefined ? [] : filesUsed === undefined || again
    ? (selectedFiles.pickWhileSpeaking === true ? undefined : trayNow?.filenames) ?? selectedFiles.filenames
    : filesUsed.flatMap((id) => namesById.current.get(id) ?? []);
  const latestUser = [...utterances].reverse().find((utterance) => utterance.role === "user");
  // What the stage draws of this session (`stage/stage-presence.ts`). Nothing reads it in the classic layout.
  const hearing = live && latestUser !== undefined && !latestUser.final ? latestUser.text : undefined;
  const heard = latestUser?.final ? latestUser.text : undefined;
  useEffect(() => {
    if (heard !== undefined) rememberSpoken(heard);
  }, [heard]);
  useEffect(() => {
    showStageVoice({ state, muted, collapsed, hearing, expand: () => setMinimized(false) });
  }, [collapsed, hearing, muted, state]);
  useEffect(() => () => showStageVoice(undefined), []);
  // The bar has no room to say what went wrong or to ask for a key, so those open the screen that does.
  const needsScreen = trouble !== undefined || needsKey !== undefined || state === "failed";
  useEffect(() => {
    if (startedOnStage.current && needsScreen) setMinimized(false);
  }, [needsScreen]);
  // The bar covers the command bar the keyboard was in, so the keyboard comes to the bar.
  useEffect(() => {
    if (startedOnStage.current) expandButton.current?.focus({ preventScroll: true });
  }, []);
  const latestAgent = [...utterances].reverse().find((utterance) => utterance.role === "assistant");
  const compactReview = collapsed && !!websiteEdit;

  /*
   * What is said belongs on screen: things in the tray must not push the words, and Clark's answer to them, under the
   * controls. A line is brought in as it begins and followed while its end is in view, so somebody who went back up to
   * the tray meanwhile is left there.
   */
  const spokenBody = useRef<HTMLDivElement>(null);
  const spokenLines = useRef({ count: 0, followed: true, top: 0 });
  const lineEnd = (): HTMLElement | undefined => [...(spokenBody.current?.querySelectorAll<HTMLElement>("[data-voice-transcript], [data-voice-transcript-agent]") ?? [])].at(-1);
  const followEnd = (): void => {
    // The person may have gone back up without that scroll having been reported yet.
    noteSpokenPosition();
    if (!spokenLines.current.followed) return;
    void lineEnd()?.scrollIntoView({ block: "nearest" });
    // Noted now: the person can go back up before the scroll of our own has been reported.
    spokenLines.current.top = spokenBody.current?.scrollTop ?? 0;
  };
  useEffect(() => {
    const began = utterances.length !== spokenLines.current.count;
    spokenLines.current.count = utterances.length;
    // A line is brought in as it begins, wherever the person was.
    if (began) {
      spokenLines.current.followed = true;
      spokenLines.current.top = 0;
    }
    followEnd();
  }, [utterances]);
  // Only going back up stops the following: what grows under a scroll of our own must not read as the person leaving.
  const noteSpokenPosition = (): void => {
    const body = spokenBody.current;
    const end = lineEnd()?.getBoundingClientRect().bottom;
    if (body === null) return;
    const wentUp = body.scrollTop < spokenLines.current.top;
    spokenLines.current.top = body.scrollTop;
    if (end === undefined) return;
    if (end <= body.getBoundingClientRect().bottom + 1) spokenLines.current.followed = true;
    else if (wentUp) spokenLines.current.followed = false;
  };
  /** A picture of the tray is drawn after its row, and can arrive once the words are already in view under it. */
  const followPicture = (event: SyntheticEvent): void => {
    if (event.target instanceof Element && event.target.matches(".cc-chip-preview")) followEnd();
  };

  if (client === undefined) {
    return (
      <div className="cc-voice-scrim" role="presentation" onClick={() => onClose({ focusComposer: true })}>
        <div className="cc-voice" role="dialog" aria-modal="true" aria-label={t("voice.dialogLabel")} data-voice-state="unavailable" onClick={(event) => event.stopPropagation()}>
          <div className="cc-voice-body">
            <VoiceUnavailable requires={effectiveRequires} unblockedBy={effectiveUnblockedBy} />
            <div className="cc-voice-controls">
              <button type="button" className="cc-voice-action" data-voice-type-instead="true" onClick={() => onClose({ focusComposer: true })}>
                <span className="cc-voice-action-icon" aria-hidden="true">⌨</span>
                {t("voice.typeInstead")}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const status = (
    <div className="cc-voice-status">
      <span className="cc-dot" data-state={muted ? "connecting" : live ? "ready" : "offline"} aria-hidden="true" />
      <span data-voice-state-label={state}>{muted && live ? t("voice.micOff") : t(STATE_WORD_KEYS[state])}</span>
      {/* Said apart from the microphone: one is what Clark hears, the other what is played here. */}
      {speakerOff && live && <span className="cc-voice-speaker" data-voice-speaker="off">{t("tray.speakerOff")}</span>}
      {collapsed && trayNow !== undefined && trayNow.items > 0 && (
        <span className="cc-voice-tray-count" data-voice-tray-count={trayNow.items}>
          {fillMessage(t(trayNow.items === 1 ? "tray.countOne" : "tray.count"), { count: trayNow.items })}
        </span>
      )}
    </div>
  );
  // On the small bar no button shows its word, so that the row is even. The pointer still finds it.
  const wordless = (key: MessageKey): string | undefined => (collapsed ? t(key) : undefined);
  const controls = (
    <footer className="cc-voice-controls">
      <button
        type="button"
        className="cc-voice-action"
        data-voice-mute="true"
        data-muted={muted ? "true" : "false"}
        aria-label={muted ? t("voice.unmute") : t("voice.mute")}
        title={wordless(muted ? "voice.unmute" : "voice.mute")}
        onClick={toggleMute}
        disabled={!live || state === "connecting"}
      >
        <span className="cc-voice-action-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <rect x="9" y="2" width="6" height="13" rx="3" />
            <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6" />
            {muted && <path d="M3 3l18 18" />}
          </svg>
        </span>
        <span className="cc-voice-action-text">{muted ? t("voice.unmute") : t("voice.mute")}</span>
      </button>
      {!nativeCollapsed && (
        <button
          type="button"
          className="cc-voice-action"
          data-voice-reply-sound="true"
          aria-pressed={speakerOff}
          aria-label={t("voice.quietReplies")}
          title={t("voice.quietReplies")}
          disabled={!live || !soundReady}
          onClick={toggleReplies}
        >
          <span className="cc-voice-action-icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 9h4l5-4v14l-5-4H3Z" />
              <path d={speakerOff ? "m16 9 6 6m0-6-6 6" : "M16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"} />
            </svg>
          </span>
          <span className="cc-voice-action-text">{t("voice.quietReplies")}</span>
        </button>
      )}
      {!settingsHost && (
        <button
          type="button"
          className="cc-voice-action"
          data-voice-minimize="true"
          ref={expandButton}
          aria-pressed={collapsed}
          aria-expanded={!collapsed}
          aria-label={collapsed ? t("voice.expand") : t("voice.collapse")}
          title={wordless("voice.expand")}
          onClick={() => {
            if (collapsed) reviewCovered.current = true;
            setMinimized(!collapsed);
            onRestoreWindow?.();
          }}
        >
          <span className="cc-voice-action-icon" aria-hidden="true">{collapsed ? "▣" : "▭"}</span>
          <span className="cc-voice-action-text">{collapsed ? t("voice.expand") : t("voice.collapse")}</span>
        </button>
      )}
      <button
        type="button"
        className="cc-voice-action cc-voice-action-end"
        data-voice-end="true"
        ref={endButton}
        autoFocus={!settingsHost && (!!selectedProject || (selectedFiles !== undefined && !picking))}
        aria-label={t("voice.end")}
        title={wordless("voice.end")}
        onClick={() => {
          endSession();
          onClose({ focusComposer: false });
        }}
      >
        <span className="cc-voice-action-icon" aria-hidden="true">✕</span>
        <span className="cc-voice-action-text">{t("voice.end")}</span>
      </button>
      {!settingsHost && (
        <button
          type="button"
          className="cc-voice-action"
          data-voice-type-instead="true"
          aria-label={t("voice.typeInstead")}
          title={wordless("voice.typeInstead")}
          onClick={() => {
            endSession();
            onClose({ focusComposer: true });
          }}
        >
          <span className="cc-voice-action-icon" aria-hidden="true">⌨</span>
          <span className="cc-voice-action-text">{t("voice.typeInstead")}</span>
        </button>
      )}
    </footer>
  );
  if (settingsHost) {
    return createPortal(
      <div role="group" aria-label={t("voice.dialogLabel")} data-voice-state={state}>
        {status}
        {controls}
      </div>,
      settingsHost,
    );
  }

  return (
    <div className="cc-voice-scrim" role="presentation" data-voice-collapsed={collapsed ? "true" : "false"}>
      <section
        ref={dialog}
        className="cc-voice"
        role="dialog"
        // Out of the way it is a bar, and the page above it is there to be read and used.
        aria-modal={collapsed ? undefined : true}
        tabIndex={-1}
        aria-label={t("voice.dialogLabel")}
        aria-describedby={selectedProject ? projectNoteId : selectedFiles ? fileNoteId : undefined}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            // A key held since a question or a dialog above this had the keyboard was pressed for that.
            if (!event.repeat) leave();
          }
        }}
        onDragOver={(event) => {
          if (onFiles !== undefined && event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (onFiles === undefined || event.dataTransfer.files.length === 0) return;
          event.preventDefault();
          onFiles([...event.dataTransfer.files], "drop");
        }}
        onPaste={(event) => {
          if (onFiles === undefined || event.clipboardData.files.length === 0) return;
          event.preventDefault();
          onFiles([...event.clipboardData.files], "paste");
        }}
        data-voice-state={state}
        data-voice-level={level.toFixed(2)}
        data-voice-capture-frames={frames.captured}
        data-voice-audio-frames={frames.heard}
      >
        <header className="cc-voice-head">
          <div className="cc-brand">
            <Orb size={22} className="cc-orb" label="" {...(orbProfile === undefined ? {} : { profile: orbProfile })} />
            {selectedProject ? (
              <bdi id={projectNoteId} data-voice-project="true" title={`@${selectedProject.selection.label}`}>
                @{selectedProject.selection.label}
              </bdi>
            ) : <span>ClarkCant</span>}
          </div>
          {status}
        </header>

        <div className="cc-voice-body" ref={spokenBody} onScroll={noteSpokenPosition} onLoadCapture={followPicture}>
          <div className="cc-voice-orb" data-voice-orb="true" style={{ transform: `scale(${(1 + level * 0.06).toFixed(3)})` }}>
            <Orb
              size={190}
              className="cc-voice-orb-canvas"
              label=""
              {...(orbProfile === undefined ? {} : { profile: orbProfile })}
            />
          </div>

          <h1 className="cc-voice-headline">
            {state === "connecting"
              ? t("voice.state.connecting")
              : state === "failed"
              ? t("voice.headline.failed")
              : state === "ended"
                ? t("voice.headline.ended")
                : muted
                  ? t("voice.micOff")
                  : t("voice.headline.listening")}
          </h1>
          {selectedProject && live && !muted && !latestUser && (
            <p className="cc-voice-sub" role="status">{t("voice.projectHint")}</p>
          )}
          {live && state !== "connecting" && ((!picking && !selectedProject && answer === undefined && !(trayNow !== undefined && trayNow.items > 0)) || muted) && <p className="cc-voice-sub">{muted ? t(left ? "tray.awayMic" : mutedWhileHidden ? "tray.hiddenMic" : "voice.sub.muted") : t("voice.sub.active")}</p>}
          {picking ? (
            <VoiceFilePicker
              files={selectedFiles}
              noteId={fileNoteId}
              listening={state === "listening" && !muted && frames.captured > 0}
              frozen={picksFrozen}
              presses={pickPresses}
              onPick={(id, eventTime) => sessionRef.current?.pickAttachment?.(id, eventTime) === true}
            />
          ) : filenames.length > 0 && (
            // The tray under the Orb lists the same files, and an answer needs the room: then this is only for a screen reader.
            <p className={answer !== undefined || (fileState === "pending" && trayNow !== undefined && trayNow.items > 0) ? "cc-sr-only" : "cc-voice-sub"} role="status" id={fileNoteId} data-voice-attachments={fileState}>
              {t(filenames.length === 1 ? "voice.fileOne" : "voice.fileMany")
                .replace("{count}", String(filenames.length))}
              {" · "}<bdi>{filenames.join(", ")}</bdi>{" · "}
              {t(fileState === "used" ? "voice.filesUsed" : fileState === "pending" ? "voice.filesPending" : "voice.filesKept")}
            </p>
          )}

          {/* Why it is not listening comes before what it would have been told about. */}
          {(trouble !== undefined || needsKey !== undefined) ? (
            <div ref={troubleBlock} className="cc-voice-trouble" data-voice-trouble={trouble ?? "no-provider"}>
              <p className="cc-voice-problem" role="alert" data-voice-problem="true">
                {t(trouble === undefined ? "tray.trouble.provider" : TROUBLE_WORDS[trouble])} {t("tray.trouble.stillType")}
              </p>
              {/* The one next step. With no key it is the key, below, and this only once there is one. */}
              {(trouble !== undefined || keySaved) && (
                <button type="button" className="cc-action" data-emphasis="primary" data-voice-try-again="true" onClick={() => askFirst(() => setAttempt((count) => count + 1))}>
                  {t(trouble === "microphone-denied" || trouble === "microphone-missing" ? "tray.tryAgain" : "tray.startAgain")}
                </button>
              )}
            </div>
          ) : problem !== undefined && (
            <p className="cc-voice-problem" role="alert" data-voice-problem="true">
              {problem}{!selectedFiles && !selectedProject ? ` — ${effectiveUnblockedBy}` : null}
            </p>
          )}
          {needsKey !== undefined && client !== undefined && (
            <form
              className="cc-credential-form"
              data-voice-key-ask={needsKey}
              onSubmit={(event) => {
                event.preventDefault();
                const value = keyDraft.trim();
                if (value === "") return;
                const name = needsKey;
                client
                  .putCredential({ fields: [{ name, value }] })
                  .then((result) => {
                    // The draft is cleared the moment it is sent, and only the name comes back: the node never hands a
                    // secret back, so there is nothing here to show a second time.
                    setKeyDraft("");
                    setKeySaved(result.names.includes(name));
                    setKeyStatus(
                      result.names.includes(name)
                        ? t("voice.keySaved")
                        : t("voice.keySentNoName"),
                    );
                  })
                  .catch(() => setKeyStatus(t("voice.keySaveFailed")));
              }}
            >
              <label className="cc-credential-field">
                <span>{t("voice.credentialLabel").replace("{name}", KEY_OWNERS[needsKey] ?? needsKey)}</span>
                <input
                  type="password"
                  name={needsKey}
                  autoComplete="off"
                  data-voice-key-field={needsKey}
                  value={keyDraft}
                  onChange={(event) => setKeyDraft(event.target.value)}
                />
              </label>
              <button
                type="submit"
                className="cc-voice-action"
                disabled={keyDraft.trim() === ""}
                data-voice-key-submit="true"
              >
                {t("voice.saveKey")}
              </button>
            </form>
          )}
          {editUnavailable && !compactReview && <p role="status">{t("voice.editUnavailable")}</p>}
          {keyStatus !== undefined && (
            <p className="cc-freshness" data-voice-key-status="true">
              {keyStatus}
            </p>
          )}

          {tray}

          <div className="cc-voice-wave" data-voice-wave="true" aria-hidden="true">
            {bars.map((height, index) => (
              // `transform: scaleY()` rather than `height`: the bar's box stays full height and only the
              // paint scales, which the browser can animate without laying the row out again every frame.
              <span key={index} className="cc-voice-bar" style={{ transform: `scaleY(${height.toFixed(3)})` }} />
            ))}
          </div>

          {problem === undefined && answerProblem !== undefined && (
            <p className="cc-voice-problem" role="alert" data-voice-answer-problem="true">
              {live ? t("voice.answerProblem").replace("{message}", answerProblem) : answerProblem}
            </p>
          )}

          {problem === undefined && latestUser !== undefined && (
            <p className="cc-voice-transcript" data-voice-transcript="true">
              “{latestUser.text === "" ? "…" : latestUser.text}”
            </p>
          )}
          {!compactReview && problem === undefined && latestAgent !== undefined && (
            <p className="cc-voice-transcript-agent" data-voice-transcript-agent="true">
              {latestAgent.text}
            </p>
          )}

          {answer !== undefined && answer !== null && (
            <section className="cc-voice-answer" data-voice-answer="true" aria-label={t("tray.result")}>{answer}</section>
          )}

          {state === "ended" && (
            <p className="cc-voice-note" data-voice-ended="true">
              {recordedMessages === 0
                ? t("voice.endedNone")
                : t("voice.endedCount").replace("{count}", String(recordedMessages))}
            </p>
          )}
          {live && conversationId !== undefined && (
            <p className="cc-voice-note" data-voice-records-as-spoken="true">
              {t("voice.recordsAsSpoken")}
            </p>
          )}
          {live && conversationId === undefined && (
            <p className="cc-voice-note" data-voice-will-record="false">
              {t("voice.willNotRecord")}
            </p>
          )}
        </div>

        {compactReview && (
          <VoiceReviewOutcome
            latest={utterances.at(-1)}
            problem={problem ?? answerProblem ?? (editUnavailable && !utterances.length ? t("voice.editUnavailable") : undefined)}
            nativeCollapsed={nativeCollapsed}
          />
        )}
        {controls}
      </section>
    </div>
  );
}
