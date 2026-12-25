import {
  type AppIntentDecision,
  type PhotoEditBinding,
  type PhotoEdits,
  type VoiceAttachmentSelection,
  type VoiceProgress,
  type VoiceProjectSelection,
  type VoiceState,
  type WebsiteEditOutcome,
  VOICE_ATTACHMENT_PICK_LIMIT,
  VOICE_ATTACHMENT_PICK_VERSION,
  VOICE_ATTACHMENT_SELECTION_VERSION,
  VOICE_PLAYBACK_VERSION,
  VOICE_PROGRESS_VERSION,
  VOICE_TRAY_VERSION,
  WIDGET_PERFORM_VERSION,
  appIntentDecisionSchema,
  conversationIdSchema,
  PHOTO_EDITS_VERSION,
  photoEditBindingSchema,
  photoEditResultSchema,
  photoEditsOf,
  photoEditsResultSchema,
  readWidgetPerformRequest,
  voiceAttachmentFreezeSchema,
  voiceAttachmentSelectionSchema,
  voiceProgressSchema,
  voiceProjectCheckSchema,
  voiceProjectCurrentSchema,
  voiceProjectSelectionSchema,
  voiceTraySchema,
  websiteEditBindingSchema,
  websiteEditRequestSchema,
  websiteReviewSchema,
} from "@clarkcant/contracts";

import type { WidgetPerformEvent } from "./frame-performs.ts";
import { readStoredLocale } from "./i18n/locale.ts";
import { CATALOGS } from "./i18n/messages.ts";
import { type MediaFocus, pageMediaFocus } from "./media-focus.ts";
import { createVoiceTurnScene } from "./voice-turn-scene.ts";
import type { WebsiteEditSelection, WebsiteReviewSelection } from "./website-reviews.ts";
import type { TurnScreen } from "./workspace/turn-screen.ts";

/**
 * The browser's half of a live voice session.
 *
 * Responsibilities, and deliberately only these: capture microphone audio, get it to the node as
 * PCM16 at 16 kHz, play what comes back, and report state. It knows nothing about the provider —
 * no key, no model id, no protocol beyond this repository's own control frames — which is the
 * whole reason the node sits in the middle.
 *
 * ## Why the sample rate is requested from the browser rather than converted here
 *
 * Resampling 48 kHz to 16 kHz by hand means aliasing unless a filter is written, and a hand-rolled
 * filter is a worse resampler than the one already in the browser. Asking for an `AudioContext` at
 * 16 kHz makes the browser do it properly. The rate is checked afterwards rather than trusted,
 * because an engine is allowed to ignore the request; when that happens a linear resampler runs
 * as a fallback and the caller is told, so a quality problem is visible instead of mysterious.
 *
 * File gestures use the PCM sample count after resampling. The worklet can still be accumulating
 * the next chunk, so this identifies a sent audio boundary, not the exact instant of speech.
 */

/** Provider-facing formats, mirrored from the adapter. The node re-checks them. */
const INPUT_SAMPLE_RATE_HZ = 16000;
const OUTPUT_SAMPLE_RATE_HZ = 24000;
const WEBSITE_EDIT_TIMEOUT_MS = 2000;

/** Live replies and the one-shot voice preview share the same mono PCM format. */
export function voicePlaybackBuffer(context: AudioContext, pcm: Int16Array): AudioBuffer {
  const buffer = context.createBuffer(1, pcm.length, OUTPUT_SAMPLE_RATE_HZ);
  const channel = buffer.getChannelData(0);
  for (let index = 0; index < pcm.length; index += 1) channel[index] = pcm[index]! / 32768;
  return buffer;
}

export interface VoiceTranscriptUpdate {
  role: "user" | "assistant" | "system";
  text: string;
  final: boolean;
}

/**
 * What stopped a session that the person can do something about, apart from its sentence: a microphone the browser or the
 * computer refused, one that is not there, and a session that ended on its own because it expired or lost its connection.
 */
export type VoiceTrouble = "microphone-denied" | "microphone-missing" | "ended";

/** The browser's own names for the two ways it gives no microphone. */
function microphoneTrouble(cause: unknown): VoiceTrouble | undefined {
  const name = cause instanceof Error || (typeof cause === "object" && cause !== null && "name" in cause) ? String((cause as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "microphone-denied";
  return name === "NotFoundError" || name === "NotReadableError" || name === "OverconstrainedError" ? "microphone-missing" : undefined;
}

export interface VoiceSessionEvents {
  onState(state: VoiceState): void;
  /** Older nodes can still carry ordinary speech and numbered retakes. */
  onWebsiteEditUnavailable?(): void;
  onTranscript(update: VoiceTranscriptUpdate): void;
  /** Display-only work on an accepted spoken turn. Speech and controls have their own frames. */
  onProgress?(frame: VoiceProgress): void;
  /** A native button press can still be waiting for release before the click changes the file order. */
  isAttachmentPickPending?(): boolean;
  /** The first request's file order is fixed. Storage still needs a separate receipt. */
  onPicksFrozen?(): void;
  /** Only the matching receipt for this request, once, in the order the person chose. */
  onAttachmentsUsed?(attachmentIds: readonly string[]): void;
  /**
   * Called once per audio frame received and scheduled for playback.
   *
   * Reported because "audio came back" is otherwise invisible: a session that receives nothing
   * and a session that receives silence look identical on screen, and this is what tells them
   * apart. A surface can show it as a level or a count.
   */
  onAudioFrame?(received: number): void;
  /**
   * A sentence the agent could not answer.
   *
   * Deliberately not `onError`: the session is still open and the microphone still works, so this is
   * one sentence that did not get through rather than a session that failed. The next sentence is
   * already being listened for.
   */
  onAnswerFailed?(input: { code: string; message: string }): void;
  /**
   * A decision the node made about a command it was given out loud.
   *
   * Passed on rather than acted on here: the session owns the microphone and the node owns what a command means,
   * and the page has one executor for both a click and a voice. Only `kind: "intent"` may be run.
   */
  onAppIntent?(decision: AppIntentDecision, saidAt?: number): void;
  /**
   * An action Clark asked a widget on this page to perform while answering what was said. Passed on to whoever can
   * reach the mounted frame, which reports what it answered over HTTP like the typed stream's page does. Only a session
   * given this handler tells the node it can run one (`widgetPerform` on the auth frame); one without it is sent none.
   */
  onWidgetPerform?(event: WidgetPerformEvent): void;
  /**
   * The node's account of a spoken widget action, once it has run.
   *
   * The node performs the action and reports the revision it landed on; the host re-reads the surface from that.
   * Without this the action really runs and the screen never shows it, which was measured: the node reported ok,
   * revision 7 to 8, "Da Doi khoang thoi gian", and the surface kept showing the week.
   */
  onWidgetActionResult?(
    result: { ok: boolean; say: string; instanceId?: string | undefined; revision?: number | undefined },
  ): void;
  /**
   * Called once per capture frame handed to the socket.
   *
   * The counterpart of `onAudioFrame`, and needed for the same reason: "the microphone is open"
   * and "audio is leaving" are different claims, and only the second one makes a voice session
   * work. A surface can show it; a test asserts it.
   */
  onCaptureFrame?(sent: number): void;
  /**
   * The loudness of each frame, in each direction, from 0 to 1.
   *
   * A voice interface with no reaction to the voice is a picture of a microphone. This is what lets a
   * surface show two facts a caller otherwise cannot see: that the microphone is hearing something, and
   * that the model is speaking. Reported per frame in both directions, and never derived from the frame
   * counts, which only say that audio is moving.
   */
  onLevel?(update: { source: "microphone" | "agent"; level: number }): void;
  /** Why the session stopped, when that is one of the things a person can put right. Comes before `onError`, if that does. */
  onTrouble?(trouble: VoiceTrouble): void;
  /** A refusal or transport failure, already worded for a person. */
  onError(message: string): void;
  /**
   * The node refused to open the session, with what it refused for.
   *
   * Separate from `onError` because a refusal is a thing the interface can act on rather than a failure: a node
   * with no credential for the live provider says which one it needs, and the person can supply it and try again.
   */
  onRefused?: (input: { code: string; message: string; reason?: string; credentialName?: string }) => void;
  onEnded(recordedMessages: number): void;
}

export interface VoiceProject {
  readonly selection: Readonly<VoiceProjectSelection>;
  /** Whether the original chip has stayed selected in the conversation that opened voice. */
  readonly current: () => boolean;
}

export interface StartVoiceSessionOptions {
  /** Suppress output before even the first audio frame can arrive. */
  repliesMuted?: boolean;
  /** The node's base URL, as the client already uses it for HTTP. */
  nodeBaseUrl: string;
  token: string;
  /** Omitted when the user has not started a conversation yet; the node then records nothing. */
  conversationId?: string;
  /** Omitted for ordinary voice, even when there are files waiting in the composer. */
  attachmentIds?: readonly string[];
  /** The initial files are candidates. Only explicitly picked ones may be used. */
  pickWhileSpeaking?: boolean;
  /** Only the dedicated project action opts in to one spoken code lookup. */
  project?: VoiceProject;
  /** The one visible preview at open, plus a local check run only when the node finalizes a retake. */
  websiteReview?: WebsiteReviewSelection;
  /** Swapping, leaving out and Undo, which stay on this page and need no picture the node holds. */
  websiteEdit?: WebsiteEditSelection;
  /** What this page shows and what is pressed on it, for sentences that point at something. */
  turnScreen?: TurnScreen;
  /** One spoken edit for a local preview. Exclusive of conversation and other selections. */
  photoEdit?: PhotoEditBinding;
  /** Synchronous. Everything one sentence asked for. Apply only if the preview that opened this session is still current. */
  onPhotoEdit?: (edits: PhotoEdits) => void;
  /** Cancel while opening, or at any time while the one-shot photo microphone is active. */
  signal?: AbortSignal;
  events: VoiceSessionEvents;
  /** Injection points, so this module is testable without a browser. */
  mediaFocus?: MediaFocus;
  mediaDevices?: Pick<MediaDevices, "getUserMedia">;
  createAudioContext?: (sampleRate: number) => AudioContext;
  createSocket?: (url: string) => WebSocket;
  /** Reports that the requested rate was refused and audio is being resampled in the client. */
  onSampleRateFallback?: (actualHz: number) => void;
}

export interface VoiceSession {
  readonly state: VoiceState;
  /** Whether the transcript of this session will be stored by the node. */
  readonly willRecord: boolean;
  setMuted(muted: boolean): void;
  /** Silence local playback only. The microphone, transcript and turn remain live. */
  setRepliesMuted(muted: boolean): void;
  /** Toggle one candidate in selection order. A false result leaves the selection unchanged. */
  pickAttachment?(attachmentId: string, eventTime?: number): boolean;
  /**
   * Say which widget the person is looking at, or that none is.
   *
   * An id and nothing else. The node builds the semantic view from what it holds, so a page cannot describe an
   * instance it does not own and cannot hand over a description that has gone stale. Sent when the focused surface
   * changes rather than with every sentence, because the answer only changes when somebody navigates.
   */
  focus(instanceId: string | undefined): void;
  /** Say which mini-app the person has open or selected, which is what "save this as a tool" means, or that none is. */
  miniApp?(instanceId: string | undefined): void;
  /**
   * Say how much the context tray holds and, in a session opened to speak about files, which of them the next sentence
   * is about. Answers whether the node keeps up with it: an older one goes on with the files the session was opened with.
   */
  tray?(tray: { items: number; attachmentIds: readonly string[] }): boolean;
  end(): Promise<void>;
}

function sameAttachmentIds(expected: readonly string[], received: unknown): boolean {
  return Array.isArray(received) && received.length === expected.length
    && expected.every((id, index) => id === received[index]);
}

/**
 * Open a voice session.
 *
 * Resolves once the node has accepted the session and capture has started, so a caller that gets a
 * session back knows audio is flowing. Anything that goes wrong before that rejects: a voice
 * button that appears to work while nothing is captured is the failure mode this avoids.
 */
export async function startVoiceSession(options: StartVoiceSessionOptions): Promise<VoiceSession> {
  options.signal?.throwIfAborted();
  const onPhotoEdit = options.onPhotoEdit;
  const photoEdit = options.photoEdit === undefined ? undefined : photoEditBindingSchema.safeParse(options.photoEdit).data;
  if ((options.photoEdit !== undefined || onPhotoEdit !== undefined)
    && (!photoEdit || typeof onPhotoEdit !== "function" || options.conversationId !== undefined
      || options.attachmentIds || options.pickWhileSpeaking || options.project || options.websiteReview || options.websiteEdit)) {
    throw new Error(CATALOGS[readStoredLocale()]["voice.startFailedGeneric"]);
  }
  const project = options.project;
  const projectSelection = project && voiceProjectSelectionSchema.safeParse(project.selection).data;
  if (project && (!projectSelection || projectSelection.conversationId !== options.conversationId
    || options.attachmentIds || options.pickWhileSpeaking || options.websiteReview || options.websiteEdit || !project.current())) {
    throw new Error(CATALOGS[readStoredLocale()]["voice.projectUnavailable"]);
  }
  let projectAvailable = !!projectSelection;
  const selection = options.attachmentIds === undefined
    ? undefined
    : voiceAttachmentSelectionSchema.safeParse({ version: VOICE_ATTACHMENT_SELECTION_VERSION, attachmentIds: options.attachmentIds });
  if ((selection !== undefined && (!selection.success || !options.conversationId))
    || (options.pickWhileSpeaking && (selection?.data?.attachmentIds.length ?? 0) < 2)) {
    throw new Error(CATALOGS[readStoredLocale()]["voice.filesInvalid"]);
  }
  const websiteReview = options.websiteReview && websiteReviewSchema.safeParse(options.websiteReview.review).data;
  if (options.websiteReview && (selection || !websiteReview || websiteReview.conversationId !== options.conversationId)) {
    throw new Error(CATALOGS[readStoredLocale()]["voice.reviewInvalid"]);
  }
  const edit = options.websiteEdit;
  let websiteEdit = edit && websiteEditBindingSchema.safeParse({ version: 2, revision: edit.revision, count: edit.count }).data;
  if (edit && (selection || !conversationIdSchema.safeParse(options.conversationId).success || !websiteEdit
    || (websiteReview && websiteReview.revision !== websiteEdit.revision))) {
    throw new Error(CATALOGS[readStoredLocale()]["voice.reviewInvalid"]);
  }
  const reviewCurrent = options.websiteReview?.current;
  let reviewAvailable = true;
  let frozenEdit: { requestId: string; deadline: number } | undefined;
  const discardReview = (): void => {
    reviewAvailable = false;
    frozenEdit = undefined;
  };
  let pendingFiles: VoiceAttachmentSelection | undefined = selection?.data;
  let picks = options.pickWhileSpeaking ? {
    ids: new Set<string>(), sequence: 0, through: 0,
    frames: [] as { at: number; through: number }[],
    pending: [] as { sequence: number; since: number; attachmentId: string; selected: boolean }[],
    firstAt: undefined as number | undefined,
    lastAt: 0,
  } : undefined;
  // In pick mode even an exact echo of all candidates is meaningless until the freeze is acknowledged.
  let receipts: (readonly string[])[] = picks === undefined && pendingFiles !== undefined ? [pendingFiles.attachmentIds] : [];
  /** Opened to speak about files that are all meant, so what is taken out of the tray meanwhile is taken off the next sentence. */
  const followsTray = picks === undefined && pendingFiles !== undefined;
  let trayUnderstood = false;
  /** When the last whole sentence began to be said. */
  let saidAt: number | undefined;
  const events = options.events;
  const mediaDevices = options.mediaDevices ?? navigator.mediaDevices;
  const mediaFocus = options.mediaFocus ?? pageMediaFocus;
  /** Gives the microphone back to the page. Set for as long as this session captures or is about to. */
  let releaseMicrophone: (() => void) | undefined;
  const createAudioContext =
    options.createAudioContext ?? ((sampleRate: number): AudioContext => new AudioContext({ sampleRate }));
  const createSocket = options.createSocket ?? ((url: string): WebSocket => new WebSocket(url));

  let state: VoiceState = "connecting";
  let muted = false;
  let repliesMuted = options.repliesMuted === true;
  let closed = false;

  const setState = (next: VoiceState): void => {
    if (state === next) return;
    state = next;
    events.onState(next);
  };

  const socket = createSocket(voiceSocketUrl(options.nodeBaseUrl));

  /**
   * The audio context is created here, synchronously, before anything is awaited.
   *
   * This is load-bearing rather than tidy. A browser ties the permission to start audio to the
   * user gesture that asked for it, and a context created after an `await` — after a socket
   * handshake, say — can be left suspended. A suspended context produces no audio and raises no
   * error, so the session looks connected, reports "listening", and captures nothing. That is
   * exactly what happened the first time this was run; see the session report.
   */
  let startingContext: AudioContext | undefined;
  let resumption: Promise<void>;
  try {
    startingContext = createAudioContext(INPUT_SAMPLE_RATE_HZ);
    resumption = startingContext.state === "running" ? Promise.resolve() : startingContext.resume();
  } catch (error) {
    // The transport does not own either resource until the opening handlers are installed.
    socket.close();
    void startingContext?.close().catch(() => undefined);
    throw error;
  }
  const context = startingContext;

  let stream: MediaStream | undefined;
  let capture: AudioWorkletNode | undefined;
  let ended: (() => void) | undefined;
  /** Sending is gated on this, so nothing is transmitted before the node has accepted the session. */
  let capturing = false;
  let captureStarted = false;

  /** Scheduled playback, kept so barge-in can silence the queue rather than talk over the user. */
  const playing = new Set<AudioBufferSourceNode>();
  let playbackGeneration = 0;
  let nextPlaybackAt = 0;
  let framesReceived = 0;
  let reportPlayback = false;
  let receiveProgress = false;
  let receivedThrough = 0;
  let decoding = 0;

  const stopPlayback = (): void => {
    // A Blob received before the interruption can finish decoding during the next reply.
    playbackGeneration += 1;
    decoding = 0;
    for (const source of playing) {
      try {
        source.stop();
      } catch {
        // A source that already finished cannot be stopped, which is not a problem worth
        // reporting: the outcome the caller wanted has already happened.
      }
    }
    playing.clear();
    nextPlaybackAt = 0;
  };

  const reportDrained = (): void => {
    if (!closed && reportPlayback && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "playback-drained", version: VOICE_PLAYBACK_VERSION, through: receivedThrough }));
    }
  };

  const play = (pcm: Int16Array): void => {
    const buffer = voicePlaybackBuffer(context, pcm);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    // Scheduled back to back rather than started immediately, so chunks play as one stream
    // instead of overlapping into noise.
    const startAt = Math.max(context.currentTime, nextPlaybackAt);
    source.start(startAt);
    nextPlaybackAt = startAt + buffer.duration;
    playing.add(source);
    source.onended = () => {
      // A stopped source can finish after another reply has started. Only the live queue can drain.
      if (playing.delete(source) && !playing.size && !decoding) reportDrained();
    };
    framesReceived += 1;
    events.onAudioFrame?.(framesReceived);
    events.onLevel?.({ source: "agent", level: rmsLevel(pcm) });
  };

  const turnScene = options.turnScreen && options.conversationId && !photoEdit ? createVoiceTurnScene({
    screen: options.turnScreen,
    conversationId: options.conversationId,
    send: (frame) => { if (!closed && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame)); },
    mark: (marker) => capture?.port.postMessage({ pick: marker }),
  }) : undefined;

  const stopCapture = (): void => {
    turnScene?.stop();
    capturing = false;
    picks = undefined;
    projectAvailable = false;
    discardReview();
    capture?.disconnect();
    capture = undefined;
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
    releaseMicrophone?.();
    releaseMicrophone = undefined;
  };

  let abortSession: (() => void) | undefined;
  const finish = async (recordedMessages?: number): Promise<void> => {
    if (closed) return;
    closed = true;
    if (abortSession) options.signal?.removeEventListener("abort", abortSession);
    stopCapture();
    stopPlayback();
    await context.close().catch(() => undefined);
    if (photoEdit) setState(recordedMessages === undefined ? "failed" : "ended");
    if (recordedMessages !== undefined) events.onEnded(recordedMessages);
    ended?.();
  };

  let closing: Promise<void> | undefined;
  const closeSession = (recordedMessages?: number): Promise<void> => {
    closing = finish(recordedMessages);
    socket.close();
    return closing;
  };

  let ready = false;
  /** What this node was told it may answer a photo sentence with. Without a word it is one edit of version 1. */
  let photoTakes: "removal" | "edits" | undefined;
  /** The edits in an answer to this very preview, in the form that was agreed on. */
  const photoAnswer = (control: unknown): PhotoEdits | undefined => {
    const several = photoTakes === "edits" ? photoEditsResultSchema.safeParse(control).data : undefined;
    const one = photoTakes === "edits" ? undefined : photoEditResultSchema.safeParse(control).data;
    if ((several ?? one)?.revision !== photoEdit?.revision || (one?.edit.kind === "select-removal" && !photoTakes)) return undefined;
    return several?.edits ?? (one && photoEditsOf(one.edit));
  };
  const opened = new Promise<void>((resolve, reject) => {
    const fail = (message = CATALOGS[readStoredLocale()]["voice.startFailedGeneric"]): void => {
      if (closed) return;
      void closeSession();
      events.onError(message);
      reject(new Error(message));
    };
    // Audio activation can reject before the gateway answers or before microphone permission.
    void resumption.catch(() => fail());
    abortSession = () => {
      void closeSession(photoEdit && capturing ? 0 : undefined);
      reject(options.signal?.reason);
    };
    options.signal?.addEventListener("abort", abortSession, { once: true });

    socket.addEventListener("open", () => {
      if (closed) return;
      if (photoEdit) {
        socket.send(JSON.stringify({ type: "auth", token: options.token, photoEdit }));
        return;
      }
      if (project && !project.current()) {
        fail(CATALOGS[readStoredLocale()]["voice.projectUnavailable"]);
        return;
      }
      // The first frame is the credential. It is not in the URL: URLs land in access logs, proxy
      // logs and browser history.
      socket.send(
        JSON.stringify({
          type: "auth",
          token: options.token,
          playbackVersion: VOICE_PLAYBACK_VERSION,
          ...(events.onProgress && options.conversationId && { progressVersion: VOICE_PROGRESS_VERSION, progressRevisions: true }),
          ...(options.conversationId === undefined ? {} : { conversationId: options.conversationId }),
          ...(pendingFiles === undefined ? {} : { attachmentSelection: pendingFiles }),
          ...(projectSelection && { projectSelection }),
          ...(websiteReview && { websiteReview }),
          ...(websiteEdit && { websiteEdit }),
          ...(picks === undefined ? {} : { attachmentPickVersion: VOICE_ATTACHMENT_PICK_VERSION }),
          ...(turnScene && { turnScene: turnScene.offer }),
          // This page can hand a perform of this version to a mounted frame and report back; the node sends none otherwise.
          ...(events.onWidgetPerform === undefined ? {} : { widgetPerform: WIDGET_PERFORM_VERSION }),
        }),
      );
    });

    socket.addEventListener("message", (event) => {
      if (closed) return;
      const control = typeof event.data === "string" ? safeJson(event.data) : undefined;
      if (photoEdit && control?.["type"] !== "ready") {
        // Nothing on this socket may play audio, dispatch an app command or start a second edit.
        const edits = photoAnswer(control);
        if (!edits || !capturing || muted || context.state !== "running"
          || !stream?.getTracks().some((track) => track.readyState === "live" && track.enabled && !track.muted)
          || options.signal?.aborted || socket.readyState !== WebSocket.OPEN) {
          fail();
          return;
        }
        void closeSession(0);
        onPhotoEdit?.(edits);
        return;
      }
      if (typeof event.data !== "string") {
        // End can still be waiting for the node's recorded message count.
        if (captureStarted && !capturing) return;
        const generation = playbackGeneration;
        receivedThrough += 1;
        if (repliesMuted) {
          reportDrained();
          return;
        }
        decoding += 1;
        void audioFrom(event.data).then((pcm) => {
          if (generation !== playbackGeneration) return;
          decoding -= 1;
          play(pcm);
        });
        return;
      }

      if (project && (control?.["type"] === "denied" || control?.["type"] === "error")
        && control["code"] === "VOICE_PROJECT_UNAVAILABLE") {
        const message = CATALOGS[readStoredLocale()]["voice.projectUnavailable"];
        if (control["type"] === "denied") events.onRefused?.({ code: "VOICE_PROJECT_UNAVAILABLE", message });
        fail(message);
        return;
      }
      switch (control?.["type"]) {
        case "ready": {
          if (photoEdit && (ready || control["photoEditVersion"] !== photoEdit.version || control["willRecord"] !== false)) {
            fail();
            return;
          }
          if (ready) return;
          if (projectSelection && control["projectSelectionVersion"] !== projectSelection.version) {
            fail(CATALOGS[readStoredLocale()]["voice.projectUnsupported"]);
            return;
          }
          if (project && !project.current()) {
            fail(CATALOGS[readStoredLocale()]["voice.projectUnavailable"]);
            return;
          }
          if (websiteEdit && control["websiteEditVersion"] !== websiteEdit.version) {
            websiteEdit = undefined;
            events.onWebsiteEditUnavailable?.();
          }
          if (websiteReview && control["websiteReviewVersion"] !== websiteReview.version) {
            fail(CATALOGS[readStoredLocale()]["voice.reviewUnsupported"]);
            return;
          }
          if (pendingFiles !== undefined && control["attachmentSelectionVersion"] !== VOICE_ATTACHMENT_SELECTION_VERSION) {
            fail(CATALOGS[readStoredLocale()]["voice.filesUnsupported"]);
            return;
          }
          if (picks && control["attachmentPickVersion"] !== VOICE_ATTACHMENT_PICK_VERSION) {
            fail(CATALOGS[readStoredLocale()]["voice.picksUnsupported"]);
            return;
          }
          ready = true;
          if (photoEdit && control["photoEditsVersion"] === PHOTO_EDITS_VERSION) {
            photoTakes = "edits";
            socket.send(JSON.stringify({ type: "photo-edits", version: PHOTO_EDITS_VERSION, revision: photoEdit.revision }));
          } else if (photoEdit && control["photoRemovalVersion"] === 1) {
            photoTakes = "removal";
            socket.send(JSON.stringify({ type: "photo-removal", ...photoEdit }));
          }
          reportPlayback = control["playbackVersion"] === VOICE_PLAYBACK_VERSION;
          trayUnderstood = control["trayVersion"] === VOICE_TRAY_VERSION && !photoEdit;
          receiveProgress = control["progressVersion"] === VOICE_PROGRESS_VERSION && !!events.onProgress;
          willRecord = control["willRecord"] === true;
          if (control["turnSceneVersion"] === turnScene?.offer.version) turnScene?.begin();
          void beginCapture(() => fail()).then(resolve).catch((cause: unknown) => {
            fail(cause instanceof Error ? cause.message : "the microphone could not be opened");
          });
          return;
        }
        case "check-voice-project": {
          if (!projectSelection || !capturing || socket.readyState !== WebSocket.OPEN) return;
          // Even a malformed check consumes the opening. A later request cannot claim another utterance.
          const available = projectAvailable;
          projectAvailable = false;
          const check = voiceProjectCheckSchema.safeParse(control).data;
          if (!check) return;
          const current = available && check.revision === projectSelection.revision
            && !muted && !options.signal?.aborted && project?.current() === true;
          socket.send(JSON.stringify(voiceProjectCurrentSchema.parse({ ...check, type: "voice-project-current", current })));
          return;
        }
        case "freeze-website-review":
        case "freeze-website-edit": {
          const editing = control["type"] === "freeze-website-edit";
          if (!(editing ? websiteEdit : websiteReview) || !capturing || socket.readyState !== WebSocket.OPEN) return;
          // Retaking and editing share one opening gesture. A second freeze cannot renew it.
          const available = reviewAvailable;
          discardReview();
          const requestId = websiteEditRequestSchema.shape.requestId.safeParse(control["requestId"]).data;
          if (!requestId || Object.keys(control).length !== 2) return;
          const check = editing ? edit?.current : reviewCurrent;
          const current = available && !muted && !options.signal?.aborted && check?.() === true;
          if (editing && current) frozenEdit = { requestId, deadline: performance.now() + WEBSITE_EDIT_TIMEOUT_MS };
          socket.send(JSON.stringify({ type: editing ? "website-edit-current" : "website-review-current", requestId, current }));
          return;
        }
        case "apply-website-edit": {
          if (!websiteEdit || !edit || !capturing || socket.readyState !== WebSocket.OPEN) return;
          const pending = frozenEdit;
          discardReview();
          const requestId = websiteEditRequestSchema.shape.requestId.safeParse(control["requestId"]).data;
          if (!requestId) return;
          const request = websiteEditRequestSchema.safeParse(control).data;
          const allowed = !!request && pending?.requestId === requestId && request.revision === websiteEdit.revision
            && performance.now() < pending.deadline && !muted && !options.signal?.aborted && edit.current();
          const outcome: WebsiteEditOutcome = allowed ? edit.apply(request.edit) : "unavailable";
          socket.send(JSON.stringify({ type: "website-edit-result", requestId, outcome }));
          return;
        }
        case "freeze-attachment-picks": {
          if (!picks || !capturing || socket.readyState !== WebSocket.OPEN) return;
          const request = voiceAttachmentFreezeSchema.safeParse(control);
          const attachmentIds = [...picks.ids];
          // A correction may already be crossing the wire. Never confirm an earlier or reordered selection.
          if (!request.success || request.data.sequence !== picks.sequence || picks.pending.length || events.isAttachmentPickPending?.()
            || picks.firstAt === undefined || performance.now() - picks.firstAt > 15_000
            || !sameAttachmentIds(attachmentIds, request.data.attachmentIds)) {
            fail(CATALOGS[readStoredLocale()]["voice.picksChanged"]);
            return;
          }
          socket.send(JSON.stringify({ ...request.data, type: "attachment-picks-frozen" }));
          receipts = [request.data.attachmentIds];
          picks = undefined;
          events.onPicksFrozen?.();
          return;
        }
        case "attachments-used": {
          // End stops input immediately. A stored turn can still be acknowledged before the socket ends.
          // The tray can have changed since the sentence was said, so any selection the node was given may come back.
          const used = pendingFiles && captureStarted ? receipts.find((ids) => sameAttachmentIds(ids, control["attachmentIds"])) : undefined;
          if (used) {
            pendingFiles = undefined;
            receipts = [];
            events.onAttachmentsUsed?.(used);
          }
          return;
        }
        case "denied": {
          // Reported with what the node refused for, because a refusal is something the interface can act on: a node
          // with no credential for the live provider says which one it needs, and the person can supply it and try
          // again. The session still fails, so the failure path below runs unchanged.
          events.onRefused?.({
            code: typeof control["code"] === "string" ? control["code"] : "VOICE_REFUSED",
            message:
              typeof control["message"] === "string"
                ? control["message"]
                : CATALOGS[readStoredLocale()]["voice.nodeRefused"],
            ...(typeof control["reason"] === "string" ? { reason: control["reason"] } : {}),
            ...(typeof control["credentialName"] === "string" ? { credentialName: control["credentialName"] } : {}),
          });
          fail(typeof control["message"] === "string" ? control["message"] : "the node refused the voice session");
          return;
        }
        case "state": {
          const reported = control["state"];
          // A provider may report listening before the node accepts files or the browser grants microphone access.
          if (!capturing || typeof reported !== "string") return;
          // Ended by the provider, not by the person: its time was up or its connection went.
          if (reported === "failed") events.onTrouble?.("ended");
          setState(reported as VoiceState);
          return;
        }
        case "playback-interrupted": {
          stopPlayback();
          return;
        }
        case "voice-progress": {
          if (!receiveProgress || !capturing || socket.readyState !== WebSocket.OPEN) return;
          const frame = voiceProgressSchema.safeParse(control).data;
          if (frame && frame.conversationId === options.conversationId) events.onProgress?.(frame);
          return;
        }
        case "transcript": {
          const text = typeof control["text"] === "string" ? control["text"] : "";
          if (control["role"] !== "assistant") {
            if (control["final"] === true) saidAt = turnScene?.began();
            else if (text.trim() !== "") turnScene?.words();
          }
          events.onTranscript({
            role: (control["role"] as VoiceTranscriptUpdate["role"]) ?? "user",
            text,
            final: control["final"] === true,
          });
          return;
        }
        case "app-intent": {
          const decision = control["decision"];
          // Validated rather than cast: this arrives from the node over a socket, and a decision that does not parse
          // is not permission. `runAppIntent` also refuses anything but `kind: "intent"`, so this is the second of
          // two independent checks that a page cannot act on a question.
          const parsed = appIntentDecisionSchema.safeParse(decision);
          if (parsed.success) events.onAppIntent?.(parsed.data, saidAt);
          return;
        }
        case "widget-perform": {
          // Validated like a decision: a request that does not parse is not one to hand to a widget. It is still answered
          // when its id can be read, because the node is waiting on that id.
          const read = readWidgetPerformRequest(control["request"]);
          if (read.kind === "request") events.onWidgetPerform?.({ type: "widget-perform", request: read.request });
          else if (read.kind === "unreadable") {
            events.onWidgetPerform?.({ type: "widget-perform-unreadable", performId: read.performId, report: read.report });
          }
          return;
        }
        case "widget-action-result": {
          // Already run on the node, which is why this reports rather than acts: re-reading the surface is the
          // host's job, and there is one host.
          const said = control["say"];
          const instanceId = control["instanceId"];
          const revision = control["revision"];
          events.onWidgetActionResult?.({
            ok: control["ok"] === true,
            say: typeof said === "string" ? said : "",
            ...(typeof instanceId === "string" ? { instanceId } : {}),
            ...(typeof revision === "number" ? { revision } : {}),
          });
          return;
        }
        case "ended": {
          if (!capturing) reject(new Error(CATALOGS[readStoredLocale()]["voice.startFailedGeneric"]));
          void finish(typeof control["recordedMessages"] === "number" ? control["recordedMessages"] : 0);
          return;
        }
        case "error": {
          if (pendingFiles !== undefined && control["code"] === "VOICE_ATTACHMENTS_UNAVAILABLE") {
            fail(typeof control["message"] === "string" ? control["message"] : CATALOGS[readStoredLocale()]["voice.filesInvalid"]);
            return;
          }
          events.onAnswerFailed?.({
            code: typeof control["code"] === "string" ? control["code"] : "VOICE_ERROR",
            message:
              typeof control["message"] === "string"
                ? control["message"]
                : CATALOGS[readStoredLocale()]["voice.nodeUnknownError"],
          });
          return;
        }
        default:
          if (control) turnScene?.frame(control);
          return;
      }
    });

    socket.addEventListener("close", () => {
      if (photoEdit) return fail();
      if (!closed) {
        if (!capturing) reject(new Error(CATALOGS[readStoredLocale()]["voice.startFailedGeneric"]));
        else events.onTrouble?.("ended");
        setState("failed");
        void finish(0);
      }
    });

    socket.addEventListener("error", () => {
      if (photoEdit) return fail();
      if (closed) return;
      events.onTrouble?.("ended");
      events.onError(CATALOGS[readStoredLocale()]["voice.connectionFailed"]);
    });
  });

  let willRecord = false;

  async function beginCapture(onDeviceLost: () => void): Promise<void> {
    // Taken before the device is asked for, so what else was capturing has stopped by then.
    const taken = mediaFocus.takeMicrophone({ owner: "assistant-voice", stop: () => void closeSession(0) });
    if (taken.ok) releaseMicrophone = taken.release;
    try {
      stream = await mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          // Speech, not music: the browser's own filters are better than anything written here, and
          // echo cancellation is what stops the model's voice being captured as the user's.
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (cause) {
      const trouble = microphoneTrouble(cause);
      if (trouble !== undefined && !closed) events.onTrouble?.(trouble);
      throw cause;
    }

    // Permission can arrive after cancellation. Release the newly granted tracks without connecting them.
    if (closed) {
      stopCapture();
      return;
    }
    if (photoEdit) {
      for (const track of stream.getTracks()) {
        track.onended = onDeviceLost;
        track.onmute = onDeviceLost;
      }
    }
    // Asked again before the first request is waited for. On a page nobody has touched the browser leaves that one
    // unanswered instead of refusing it, and grants one made with the microphone open, which settles both. A context
    // that stayed suspended would capture nothing while reporting that it was listening.
    if (context.state !== "running") await context.resume().catch(() => undefined);
    await resumption;
    if (closed) return;
    if (context.state !== "running") {
      throw new Error(
        "the browser would not start audio for this page, so the microphone cannot be captured; click the page and try again",
      );
    }
    if (context.sampleRate !== INPUT_SAMPLE_RATE_HZ) {
      options.onSampleRateFallback?.(context.sampleRate);
    }

    await context.audioWorklet.addModule(CAPTURE_WORKLET_URL);
    if (closed) return;
    capture = new AudioWorkletNode(context, "cc-capture");
    let captureFrames = 0;
    capture.port.onmessage = (event: MessageEvent<{ frame: Float32Array } | { pick: number }>) => {
      if (!capturing || muted || socket.readyState !== WebSocket.OPEN) return;
      if ("pick" in event.data) {
        if (turnScene?.marked(event.data.pick)) return;
        if (!picks || picks.pending[0]?.sequence !== event.data.pick) return;
        // All earlier PCM deliveries on the audio thread precede this echo. The next chunk
        // now bounds the activation even when the main thread had a backlog of worklet messages.
        socket.send(JSON.stringify({
          type: "attachment-pick", version: VOICE_ATTACHMENT_PICK_VERSION,
          ...picks.pending.shift(), through: picks.through,
        }));
        return;
      }
      const pcm = toPcm16(event.data.frame, context.sampleRate);
      if (pcm.length === 0) return;
      socket.send(pcm);
      turnScene?.sent(pcm.length);
      if (picks) {
        picks.through += pcm.length;
        picks.frames.push({ at: performance.now(), through: picks.through });
        if (picks.frames.length > 64) picks.frames.shift();
      }
      captureFrames += 1;
      events.onCaptureFrame?.(captureFrames);
      events.onLevel?.({ source: "microphone", level: rmsLevel(event.data.frame) });
    };

    const sourceNode = context.createMediaStreamSource(stream);
    sourceNode.connect(capture);
    // A worklet connected to nothing may never be pulled, so it is routed through a silent gain
    // into the destination. The gain is zero: this is a pump, not an output.
    const silent = context.createGain();
    silent.gain.value = 0;
    capture.connect(silent).connect(context.destination);
    capturing = true;
    captureStarted = true;
    setState("listening");
  }

  try {
    await opened;
  } finally {
    if (!photoEdit && abortSession) options.signal?.removeEventListener("abort", abortSession);
  }

  return {
    get state() {
      return state;
    },
    get willRecord() {
      return willRecord;
    },
    pickAttachment(attachmentId: string, eventTime?: number): boolean {
      if (!picks || !capture || !capturing || muted || socket.readyState !== WebSocket.OPEN
        || picks.sequence >= VOICE_ATTACHMENT_PICK_LIMIT || !pendingFiles?.attachmentIds.some((id) => id === attachmentId)) return false;
      // Two presses in the same audio chunk look identical to the node. A delayed correction
      // must invalidate the earlier selection, even if its freeze is already on the way.
      const now = performance.now();
      const at = eventTime ?? now;
      if (!Number.isFinite(at) || at < picks.lastAt || at > now) {
        void closeSession();
        events.onError(CATALOGS[readStoredLocale()]["voice.picksChanged"]);
        return false;
      }
      const selected = !picks.ids.has(attachmentId);
      // A DOM click can itself have waited in the event queue. Only count chunks already
      // delivered before its timestamp. Zero is a conservative bound if history ran out.
      const since = eventTime === undefined ? picks.through :
        picks.frames.findLast(({ at }) => at < eventTime)?.through ?? 0;
      picks.firstAt ??= at;
      picks.lastAt = at;
      picks.sequence += 1;
      picks.pending.push({ sequence: picks.sequence, since, attachmentId, selected });
      capture.port.postMessage({ pick: picks.sequence });
      if (selected) picks.ids.add(attachmentId);
      else picks.ids.delete(attachmentId);
      return true;
    },
    setRepliesMuted(next: boolean): void {
      if (closed || repliesMuted === next) return;
      repliesMuted = next;
      if (!next || (!playing.size && !decoding)) return;
      stopPlayback();
      reportDrained();
    },
    setMuted(next: boolean): void {
      if (photoEdit) {
        if (next && !closed) void closeSession(0);
        return;
      }
      muted = next;
      // Mute cancels an unresolved selection. Never acknowledge a freeze racing the mute frame.
      if (muted) {
        picks = undefined;
        projectAvailable = false;
        discardReview();
      }
      turnScene?.setMuted(muted);
      // Both layers: the track stops producing and the sender stops sending. A mute that depends
      // on one of them is a mute that fails when that one is the broken one.
      for (const track of stream?.getTracks() ?? []) track.enabled = !next;
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "mute", muted: next }));
    },
    focus(instanceId: string | undefined): void {
      if (photoEdit || socket.readyState !== WebSocket.OPEN) return;
      // Saying "nothing is focused" explicitly is not the same as never saying anything: a person who closes the
      // surface must stop being able to drive it out loud, and the node cannot tell "closed it" from "has not said
      // anything yet" unless the frame arrives.
      socket.send(JSON.stringify(instanceId === undefined ? { type: "focus" } : { type: "focus", instanceId }));
    },
    miniApp(instanceId: string | undefined): void {
      if (photoEdit || socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify(instanceId === undefined ? { type: "mini-app" } : { type: "mini-app", instanceId }));
    },
    tray({ items, attachmentIds }: { items: number; attachmentIds: readonly string[] }): boolean {
      if (!trayUnderstood || closed || socket.readyState !== WebSocket.OPEN) return false;
      const frame = voiceTraySchema.safeParse({
        type: "tray", version: VOICE_TRAY_VERSION, items, ...(followsTray ? { attachmentIds: [...attachmentIds] } : {}),
      });
      if (!frame.success) return false;
      const { attachmentIds: named } = frame.data;
      if (named !== undefined) {
        pendingFiles = named.length === 0 ? pendingFiles : { version: VOICE_ATTACHMENT_SELECTION_VERSION, attachmentIds: named };
        if (named.length > 0) receipts = [...receipts.slice(-7), named];
      }
      socket.send(JSON.stringify(frame.data));
      return true;
    },
    async end(): Promise<void> {
      if (closed) return closing;
      if (photoEdit) return closeSession(0);
      // Release both audio directions locally before waiting for the node.
      stopCapture();
      stopPlayback();
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "end" }));
      // Resolved by the node's acknowledgement, or by the socket closing. A wait with no timeout
      // would hang the UI on a node that has gone away.
      await Promise.race([
        new Promise<void>((resolve) => {
          ended = resolve;
        }),
        new Promise<void>((resolve) => setTimeout(resolve, 2000)),
      ]);
      socket.close();
      await finish(0);
    },
  };
}

/**
 * `http://host:port` becomes `ws://host:port/voice`, and https becomes wss.
 *
 * Plain `ws` is allowed **only** to a loopback node, mirroring the node's own rule that a public
 * listener requires an explicit acknowledgement. The token travels in the first frame, so an
 * unencrypted socket to a remote host would put it on the wire in clear text; refusing here means
 * that mistake is caught where it is made rather than by a reviewer noticing the scheme.
 */
export function voiceSocketUrl(nodeBaseUrl: string): string {
  const url = new URL("/voice", nodeBaseUrl);
  if (url.protocol === "https:") {
    url.protocol = "wss:";
    return url.toString();
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!["127.0.0.1", "::1", "localhost"].includes(host)) {
    throw new Error(
      `a voice session to ${host} needs https: the credential travels on this socket, and an unencrypted one would expose it`,
    );
  }

  url.protocol = "ws:";
  return url.toString();
}

/**
 * Float samples to little-endian PCM16.
 *
 * Clamped rather than wrapped: an out-of-range sample that wraps becomes a loud click, and a click
 * in a speech stream is exactly the kind of artefact that makes a recogniser produce nonsense.
 */
/**
 * The loudness of one frame, from 0 to 1.
 *
 * Root mean square rather than peak: a peak meter jumps to full on a single click, so a table being set
 * down reads as loud as speech. Normalised by the sample format's full scale, then scaled up, because the
 * RMS of ordinary speech is around 0.05 — on a bar chart that is indistinguishable from silence, and a
 * waveform nobody can see is worse than no waveform.
 */
export function rmsLevel(frame: Float32Array | Int16Array): number {
  if (frame.length === 0) return 0;
  // Scaled once rather than per sample: an `instanceof` inside the loop is a megabyte of comparisons a
  // second at this frame rate.
  const scale = frame instanceof Int16Array ? 1 / 32768 : 1;
  let sum = 0;
  for (let index = 0; index < frame.length; index += 1) {
    const sample = (frame[index] ?? 0) * scale;
    sum += sample * sample;
  }
  return Math.min(1, Math.sqrt(sum / frame.length) * 4);
}

export function toPcm16(frame: Float32Array, actualSampleRateHz: number): Int16Array {
  const samples =
    actualSampleRateHz === INPUT_SAMPLE_RATE_HZ ? frame : resample(frame, actualSampleRateHz, INPUT_SAMPLE_RATE_HZ);
  const pcm = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index] ?? 0));
    pcm[index] = Math.round(clamped * 32767);
  }
  return pcm;
}

/**
 * Linear interpolation, used only when the browser refuses the requested rate.
 *
 * Deliberately the simplest thing that works and honestly labelled: it has no anti-aliasing
 * filter, so it is not what should be used when the requested rate is honoured — which is why the
 * caller is told when this path is taken.
 */
function resample(frame: Float32Array, fromHz: number, toHz: number): Float32Array {
  const ratio = fromHz / toHz;
  const length = Math.floor(frame.length / ratio);
  const output = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio;
    const lower = Math.floor(position);
    const upper = Math.min(lower + 1, frame.length - 1);
    const weight = position - lower;
    output[index] = (frame[lower] ?? 0) * (1 - weight) + (frame[upper] ?? 0) * weight;
  }
  return output;
}

/** A received frame is PCM16 at 24 kHz; the socket delivers it as bytes. */
async function audioFrom(data: unknown): Promise<Int16Array> {
  const bytes = await binaryFrom(data);
  // A copy rather than a view: the buffer length is not guaranteed to be even, and Int16Array
  // throws on a misaligned view rather than truncating.
  return new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.byteLength - (bytes.byteLength % 2))));
}

async function binaryFrom(data: unknown): Promise<Uint8Array> {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof Blob !== "undefined" && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());

  // The socket is opened without `binaryType`, so a browser may hand back a Blob; anything else is
  // a transport this code does not understand and is refused rather than guessed at.
  throw new Error("the voice socket delivered a frame this client cannot read");
}

/**
 * Where the capture processor lives.
 *
 * A same-origin module, resolved by the bundler from this file's own location. It is deliberately
 * not a blob URL: the app's policy is `script-src 'self'`, a blob is not `'self'`, and the first
 * attempt at this failed for exactly that reason. Loosening the policy to let a worklet be built
 * from a string would trade a real protection for a convenience.
 */
const CAPTURE_WORKLET_URL = new URL("./voice-capture-worklet.js", import.meta.url).href;

function safeJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
