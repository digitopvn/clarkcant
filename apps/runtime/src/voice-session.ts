import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { isDeepStrictEqual } from "node:util";

import {
  answerFromUtterance,
  type AppIntentDecision,
  type AttachmentRef,
  type WidgetPerformRequest,
  WIDGET_PERFORM_VERSION,
  type AppIntentResolution,
  type ConfirmationDecision,
  type ConversationId,
  type Instant,
  MACHINE_SURFACE_HEADER,
  machineSurfaceOf,
  type PhotoEditBinding,
  type PhotoEditResult,
  type PhotoEditsResult,
  PHOTO_EDITS_VERSION,
  photoEditBindingSchema,
  photoEditIntentOf,
  photoEdits,
  type QuestionKind,
  type RecognitionContext,
  type RecognitionProvenance,
  type RecognizedUtterance,
  type SemanticView,
  TURN_SCENE_VERSION,
  type TurnCaptureRefusal,
  type VoiceCapabilities,
  type VoiceProgress,
  type VoiceState,
  type WebsiteEditOutcome,
  type WebsiteReview,
  type WebsiteShotEdit,
  VOICE_ATTACHMENT_PICK_VERSION,
  VOICE_ATTACHMENT_SELECTION_VERSION,
  VOICE_PLAYBACK_VERSION,
  VOICE_PROGRESS_VERSION,
  VOICE_TRAY_VERSION,
  voicePreviewSchema,
  voiceAttachmentSelectionSchema,
  VOICE_PROJECT_SELECTION_VERSION,
  voiceProjectSelectionSchema,
  websiteEditBindingSchema,
  websiteEditOutcomeSchema,
  websiteReviewIntent,
  websiteReviewSchema,
  websiteShotEditIntent,
  nowInstant,
  openMiniAppSchema,
} from "@clarkcant/contracts";
import { type ModelTurnInput, getInstance, matchAppIntent, readWidgetStateRow, recordVoiceTranscript } from "@clarkcant/core";
import { getConversation, instanceIsInConversation, latestMessages, oneRow } from "@clarkcant/storage";
import {
  DEFAULT_LIVE_MODEL,
  GeminiLiveAdapter,
  type GeminiLiveUsage,
  type SettledUtterance,
  type SpeechRecognitionAdapter,
  UtteranceAudioBuffer,
  type UtteranceRetry,
  VoiceInputTooLongError,
  type VoiceProviderAdapter,
  settleUtterance,
  settleUtteranceNow,
  spokenSymbolCollisions,
} from "@clarkcant/voice-adapters";
import { type RawData, WebSocketServer, type WebSocket } from "ws";

import { hostText } from "./host-text.ts";
import { createReplyReader } from "./live-reply-reader.ts";
import { createVoiceContextBroker, type VoiceContextDelivery, type VoiceHostState } from "./voice-context.ts";
import { readVoicePreview, selectedVoice } from "./voice-preview.ts";
import { type SpeechLocale, spokenApprovalDecided, spokenApprovalQuestion } from "./application/action-speech.ts";
import { attachmentBytesMatch, resolveAttachmentRefs } from "./attachments.ts";
import type { PageNow } from "./app-intents.ts";
import { identifyCaller } from "./authorization.ts";
import { madeOnThisComputer } from "./exposure.ts";
import { interpretDecision } from "./spoken-decision.ts";
import { closeWithSession } from "./socket-sessions.ts";
import {
  describeVoiceWidgetAction,
  resolveVoiceWidgetAction,
  type VoiceWidgetAction,
  type VoiceWidgetRun,
} from "./widget-voice-action.ts";
import type { NodeServices } from "./services.ts";
import { forbidsCommands } from "./turn-command-limit.ts";
import { LiveShadow } from "./voice-live-shadow.ts";
import { hasPendingApproval } from "./inbox.ts";
import { SpokenTray } from "./spoken-tray.ts";
import { VoiceAttachmentPicks } from "./voice-attachment-picks.ts";
import type { LineCheck } from "./diff-anchor/turn.ts";
import type { MeantTurn } from "./scene-grounding/index.ts";
import type { TurnEvidence } from "./scene-grounding/resolve.ts";
import { settleSpokenTurn, VoiceTurnScene, type SpokenTurn } from "./scene-grounding/voice-turns.ts";
import { correctionTarget, mayRepeatImages, type PreviousImages, type SpokenFiles } from "./voice-image-correction.ts";
import { mayReadSymbols, prepareVoiceProject, selectedProject, voiceProjectRetry, type VoiceProject } from "./voice-project.ts";
import { currentProjectPrompt, projectCorrection } from "./local-project-turn.ts";
import { asksWhichWork } from "./work-cancellation.ts";
import { cancellableWork, isWorkStopRequest, spokenWorkName, workRevision } from "./work-stop-target.ts";
import { asksWorkProgress, spokenWorkProgress } from "./voice-work-progress.ts";
import { VoiceWebsiteRequest, websiteCorrection, websiteDestination } from "./voice-website-request.ts";
import { indexMessages } from "./session-search.ts";
import { missingVoiceAdditionTarget } from "./voice-steering.ts";
import { captureEdits, editAddition, editAdditionReply } from "./edit-addition.ts";
import { AGENT_SYMBOL_QUESTION, PROJECT_LOOKUP_QUESTION, README_QUESTION, SYMBOL_QUESTION, WORK_QUESTION } from "./interactions.ts";
import { readmeAnswerOf } from "./readme-question.ts";
import { beginActionRun, endActionRun } from "./application/action-runs.ts";
import { UNKNOWN_CALLER_BODY_LIMIT } from "./request-bounds.ts";
import { offerSocket } from "./socket-upgrades.ts";
import { stopTurnOnNode } from "./application/stop-turn.ts";
import { symbolEditAttempt } from "./symbol-edit-scope.ts";
import { ambiguousBranchEdit, isSymbolEdit, spokenSymbolAnswer, spokenWorkNumber, symbolSpeech } from "./spoken-symbol-turn.ts";
import { voiceWidgetTarget } from "./widget-semantic.ts";

/**
 * The voice socket.
 *
 * ## Why the node is in the path at all
 *
 * The browser must never hold a provider credential. A node-side proxy is what makes that true
 * without an ephemeral-token flow: the key lives in this process, the browser sends audio and
 * receives audio, and no credential of any kind reaches the page. That property is the reason
 * this file exists, and it is asserted by a test rather than assumed.
 *
 * ## The wire, browser side
 *
 * Text frames are JSON control messages; binary frames are always raw PCM16 audio.
 *
 * Client to node:
 *   `{ type: "auth", token, voicePreview: { version: 1, voiceName } }` — one complete PCM sample and close, no input
 *   `{ type: "auth", token, photoEdit }`        — exclusive one-shot preview, PCM input only after ready
 *   `{ type: "auth", token, conversationId?, widgetPerform?, attachmentSelection?, attachmentPickVersion?, websiteReview?, websiteEdit?, playbackVersion?, progressVersion? }` — must be the first frame, see below; `widgetPerform`
 *                                              names the `widget-perform` version the page runs, and only then is one sent
 *   `{ type: "focus", instanceId }`            — which widget the person is looking at, if any
 *   `{ type: "mini-app", instanceId }`         — which mini-app they have open or selected, if any: "save this as a tool"
 *   `{ type: "attachment-pick", version: 1, sequence, through, attachmentId, selected }`
 *   `{ type: "attachment-picks-frozen", version: 1, sequence, attachmentIds }`
 *   `{ type: "tray", version: 1, items, attachmentIds? }` — what the page's context tray holds now (`spoken-tray.ts`)
 *   `{ type: "website-review-current", requestId, current }` — only the original review can still be current
 *   `{ type: "website-edit-current", requestId, current }`
 *   `{ type: "website-edit-result", requestId, outcome }` — what came of that same request on this page
 *   `{ type: "playback-drained", version: 1, through }` — all output frames through this count have left the queue
 *   `{ type: "end" }`                          — end the session politely
 *   binary                                     — PCM16, 16 kHz, mono
 *
 * Node to client:
 *   `{ type: "ready", sessionId, inputSampleRateHz, photoEditVersion: 1, photoRemovalVersion: 1, photoEditsVersion: 2, willRecord: false }`
 *   A matching `{ type: "photo-removal", version: 1, revision }` before PCM opts into selection suggestions, and
 *   `{ type: "photo-edits", version: 2, revision }` in its place into everything one sentence asked for.
 *   `{ type: "photo-edit", version: 1, revision, edit }` — one local suggestion, then close
 *   `{ type: "photo-edit", version: 2, revision, edits }` — the same for a client that opted into several, one to four
 *   `{ type: "ready", sessionId, inputSampleRateHz, outputSampleRateHz, willRecord, attachmentSelectionVersion?, attachmentPickVersion?, websiteReviewVersion?, websiteEditVersion?, playbackVersion?, progressVersion?, trayVersion? }`
 *   `{ type: "voice-progress", version, conversationId, turnId, event }` — opt-in Chat display only, never speech or actions.
 *   `{ type: "freeze-attachment-picks", version: 1, sequence, attachmentIds }`
 *   `{ type: "freeze-website-review", requestId }`
 *   `{ type: "freeze-website-edit", requestId }`
 *   `{ type: "apply-website-edit", requestId, revision, edit }`
 *   `{ type: "attachments-used", attachmentIds }` — the user message containing these ids was stored
 *   `{ type: "denied", code, message, heldBy? }`
 *   `{ type: "state", state, acknowledgement?: true }`
 *   `{ type: "playback-interrupted" }`         — silence queued output and keep listening
 *   `{ type: "transcript", role, text, final, acknowledgement?: true }`
 *   `{ type: "app-intent", decision }`          — the application's answer to a command it was given
 *   `{ type: "widget-action-result", instanceId, revision, ok, say }` — what came of a spoken widget action
 *   `{ type: "widget-perform", request }`     — an action Clark asked a widget's frame to perform; the page reports back
 *   `{ type: "error", code, message }`
 *   `{ type: "ended", recordedMessages }`
 *   binary                                     — PCM16, 24 kHz, mono
 *
 * ## Why the token is not in the URL
 *
 * A browser `WebSocket` cannot set an `Authorization` header, so the credential has to travel
 * some other way, and the query string is the wrong answer: URLs are written to access logs, to
 * proxy logs, and to browser history. So the socket is accepted unauthenticated and **the first
 * frame must be the auth message**. Any binary frame that arrives before authentication is
 * refused and the socket is closed, because audio arriving from an unauthenticated peer is
 * either a bug or an attempt, and neither deserves a provider session.
 *
 * ## One session per node
 *
 * A second request is refused, naming the tab that holds the session, rather than being queued or
 * sharing. Two live sessions on one node would double the provider quota being spent with no way
 * for the operator to see it, and "who has the microphone" is a question the media-focus contract
 * already answers by naming the holder.
 */

/**
 * How often the node asks a socket to prove it is still reachable.
 *
 * The lease is released when a socket closes, and a close frame is not something a peer can be relied on
 * to send: a frozen path or a machine that loses power leaves the peer gone while the node's socket stays
 * open. With one live session per node that single dead peer then refuses every session afterwards, and
 * there is no way out of it short of restarting the node. Measured through a proxy that stops forwarding
 * without closing either side: the next session was refused `VOICE_SESSION_BUSY` naming the gone peer, and
 * it stayed held.
 *
 * An unanswered ping is the signal, because it is the smallest one that tells "gone" from "quiet": a browser
 * answers pings in the protocol rather than in page code, so a backgrounded tab answers exactly like a
 * focused one, and nothing here depends on the page running. A peer that cannot answer cannot be talked to
 * either, so its session is over even though its socket is not.
 *
 * Two intervals is the bound, so a gone peer frees the slot within about half a minute. That is deliberate on
 * both sides: shorter would start ending live sessions over a network stall that a voice call does not survive
 * anyway, and longer leaves somebody staring at "end it before starting another" with nothing to end.
 */
const DEFAULT_HEARTBEAT_MS = 15_000;

// Without a clean provider boundary, keep the transcript and let the spoken reply expire.
const MAX_DEFERRED_SPEECH_MS = 30_000;

/**
 * Hands a `widget-perform` to the page this voice session runs on. `true` when it went out on the open socket; `false`
 * when the session had already closed, so nothing reached a frame and nothing can have run.
 */
export type VoiceFrameSink = (request: WidgetPerformRequest) => boolean;

export interface VoiceGatewayOptions {
  server: Server;
  services: NodeServices;
  /**
   * Reads the provider credential.
   *
   * Injected rather than read here, so this module never touches the environment and a test can
   * supply one without a real key existing.
   */
  credential: () => string | undefined;
  /** Model id, without the `models/` prefix. */
  model?: string;
  /** Size and acknowledgement time of each context update a provider applied. No content. */
  onVoiceContext?: (delivery: VoiceContextDelivery) => void;
  /** Shortens the context broker's timers in a test. */
  contextBudget?: Parameters<typeof createVoiceContextBroker>[0]["budget"];
  /** Provider counters only. Never sent to the voice client or treated as a bill. */
  onLiveUsage?: (role: "microphone" | "reader", counts: GeminiLiveUsage) => void;
  /**
   * How often a socket is asked to prove it is reachable.
   *
   * Defaults to `DEFAULT_HEARTBEAT_MS`. A test shortens it rather than waiting half a minute for a property
   * that has nothing to do with the value.
   */
  heartbeatMs?: number;
  /**
   * What the person said, sent to the conversation the agent answers in.
   *
   * Injected rather than imported, because what this module needs from the rest of the node is one
   * function: here is a sentence, tell me what to say back. Injecting it is also what keeps the whole
   * voice path testable without a provider account and without a model.
   *
   * Absent means no agent is wired, and then the live model's own words are the answer, exactly as
   * before this channel existed.
   */
  answer?: (input: {
    conversationId: ConversationId;
    text: string;
    at: Instant;
    commandLimit?: { forbidden: boolean };
    websiteReview?: WebsiteReview;
    symbolCollisions?: ReturnType<typeof spokenSymbolCollisions>;
    voiceProject?: VoiceProject;
    /** The sentence was independent of the verified lookup present at speech onset. */
    independentOfLookup?: true;
    symbolEdit?: { selectionId?: string };
    symbolSignal?: AbortSignal;
    attachmentRefs?: readonly AttachmentRef[];
    onAttachmentsUsed?: (ids: string[], messageId: string) => void;
    /**
     * The answer as it is being written, for a caller already showing it.
     *
     * What arrives is the text so far rather than a fragment to append: the node accumulates, so a
     * consumer replaces what it shows instead of having to guess whether two updates overlap.
     */
    onText?: (text: string) => void;
    onProgress?: (frame: VoiceProgress) => void;
    voiceRevision?: ModelTurnInput["voiceRevision"];
    /** The recognizer's own words for this sentence, before any spelling was corrected, and which reading they are. */
    heard?: { text: string; revision: number };
    /** The microphone is at another machine than this node's. */
    elsewhere?: true;
    /**
     * Forwards a `control_app` decision made while answering this utterance, so it reaches the renderer
     * through the same wire frame a deterministic spoken app-command already uses - `{type: "app-intent",
     * decision}` - and from there the same `runAppIntent` executor a click or a typed command runs.
     *
     * The agent turn that answers a spoken sentence has the app-control tool available exactly as a typed
     * turn does; this is the one extra step voice needs, because a typed turn already reaches the browser
     * over the SSE stream this socket has no part in.
     */
    onAppIntent?: (decision: AppIntentDecision) => void;
    /**
     * Forwards an action Clark asked a widget's frame to perform while answering this utterance. The page showing
     * the widget hands it to the frame and reports what it answered over HTTP, exactly as for a typed turn. `false` when
     * the socket was already closed and nothing went out.
     */
    onWidgetPerform?: VoiceFrameSink;
    /**
     * The actions the focused widget offers, as `focusedWidgetContext` renders them, read when the turn starts: present
     * only when the sentence was said with a widget focused and named none of its labels. `undefined` when that widget is
     * no longer focused, or offers nothing Clark can perform, by then. Data about the widget, never guidance.
     */
    widgetContext?: () => string | undefined;
    widgetTarget?: ModelTurnInput["widgetTarget"];
    /** What the sentence points at, read again when the turn starts, and the host's word on how to use it. */
    pointed?: { note: string; data: () => string; things: NonNullable<ModelTurnInput["pointedAt"]> };
  }) => Promise<VoiceAnswerResult | undefined>;
  /** The sentence with a project name the owner corrected earlier put right, or nothing when there is none in it. */
  correctName?: (input: { conversationId: ConversationId; text: string }) => string | undefined;
  /**
   * Record the user's spoken decision on an operation.
   *
   * Injected for the same reason `answer` is: the node owns what a decision means - the digest, the expiry, the
   * receipt - and this module owns only the conversation that produced it.
   */
  decideApproval?: (input: {
    conversationId: ConversationId;
    approvalId: string;
    decision: "granted" | "denied";
    digest: string;
    /** Present when this page can run a `widget-perform`: an approved widget action is handed to its frame through it. */
    onWidgetPerform?: VoiceFrameSink;
  }) => Promise<{ ok: boolean; message: string }>;
  /**
   * Answer a question the agent asked, through the same route a click uses.
   *
   * Injected for the same reason `decideApproval` is, and to the same end: voice is a surface, not a second
   * mechanism. If this grew its own way of recording an answer, the two surfaces would eventually disagree about
   * what a person chose — and the transcript would be the place that disagreement showed up.
   */
  answerQuestion?: (input: {
    conversationId: ConversationId;
    questionId: string;
    cancel?: boolean;
    symbolSignal?: AbortSignal;
    commandLimit: { forbidden: boolean };
    text?: string;
    optionIds?: string[];
    confirmed?: boolean;
    /** What Clark asks this screen to do as it carries on. */
    onAppIntent?: (decision: AppIntentDecision) => void;
  }) => Promise<VoiceQuestionResult>;
  /**
   * What the conversation is still waiting for, when this session is not the one that asked.
   *
   * A card waiting in the conversation is waiting for whoever answers it: a person holding a microphone and looking
   * at that card expects the label to work, and a session that only remembered its own turn would read their answer
   * as a new request and leave the card standing. Asking the node is what makes "a click and a sentence are the same
   * act" true rather than a slogan.
   */
  pendingFor?: (conversationId: ConversationId) => PendingVoiceInteraction | undefined;
  /**
   * Whether an approval this session is about to take a sentence as the answer to still waits: pending and unexpired.
   *
   * A card can be decided by a click, or expire, while the session is listening for a yes or no. Asked before a
   * sentence is read as the answer, so a card that no longer waits does not swallow the person's next sentence.
   */
  approvalWaits?: (approvalId: string) => boolean;
  /** The person's language for what the session itself says about a decision or a failure. Vietnamese when absent. */
  speechLocale?: () => SpeechLocale;

  /**
   * What a sentence means to the application, as opposed to what it means to the agent.
   *
   * Injected for the same reason `answer` is: the node owns the registry and the matching rules, and this
   * module owns the conversation. `none` means the sentence was not a command and belongs to the agent, which
   * is what keeps "how do I look at the settings of this host" out of the app-control path.
   */
  resolveAppIntent?: (input: { text: string; conversationId: ConversationId } & PageNow) => AppIntentResolution;
  /**
   * Turn a pending confirmation into permission, or refuse it.
   *
   * This is the only way an executable decision reaches the page, and it can only be reached by a sentence said
   * while a token was waiting. A denial comes back as a refusal rather than as an error, because declining is a
   * complete answer to the question that was asked.
   */
  confirmAppIntent?: (input: { token: string; decision: ConfirmationDecision }) => AppIntentDecision;
  /**
   * Run a widget action the person asked for out loud.
   *
   * Injected like `decideApproval`, and for the same reason: the node owns whether an action may run - the owner
   * check, the revision it holds, the binding digest, and one effect per invocation - while this module owns the
   * conversation that asked. The point of it being one injected function is that a spoken action goes through the
   * function a click goes through rather than a second copy of those checks.
   */
  widgetAction?: (input: {
    conversationId: ConversationId;
    action: VoiceWidgetAction;
    focused: SemanticView | undefined;
    /**
     * Hands an offered action to the frame on the page this session runs on, as a typed turn's and an approval's
     * performs are. Present only when the page said it runs the `widget-perform` version (`auth.widgetPerform`); absent,
     * nobody can ask a frame and an offered action is refused before anything is sent.
     */
    onWidgetPerform?: VoiceFrameSink;
  }) => Promise<VoiceWidgetRun>;
  /**
   * The actions a focused widget offers Clark, rendered as a turn's data, or `undefined` when it offers none.
   *
   * Read when the agent's turn for a sentence that named none of the focused widget's labels starts, while that widget is
   * still focused and the page can hand a perform to a frame. With a rendering, the turn has it as data, and the agent may
   * perform one of the actions through `perform_widget_action` — the typed path, under the same execution policy and
   * card. Without one, the turn answers the sentence as any other.
   */
  focusedWidgetContext?: (input: { conversationId: ConversationId; instanceId: string }) => string | undefined;
  /**
   * What a finished sentence points at, out of what was on the screen when it began: a question or a canvas action of the
   * host's, or the things themselves for the agent. The typed message goes through the same reading.
   */
  meantBySentence?: (input: { conversationId: ConversationId; text: string; evidence: TurnEvidence | undefined; captures: TurnCaptureRefusal | null | undefined; candidates: readonly string[] | undefined }) => MeantTurn;
  /**
   * "This line" while a diff is open (`diff-anchor/turn.ts`). `check` answers `undefined` at once for any sentence that is
   * not about it; `meant` says what a sentence that is comes to.
   */
  diffLine?: {
    check: (input: { conversationId: ConversationId; text: string; withFiles: boolean }) => Promise<LineCheck> | undefined;
    meant: (input: { conversationId: ConversationId; text: string; check: LineCheck }) => MeantTurn | undefined;
    close: (conversationId: ConversationId) => void;
  };
  /** Injected by tests so the transport can be exercised without a provider. */
  createAdapter?: () => VoiceProviderAdapter;
  /** A separate adapter that accepts only reply text and identifies its speech frames. */
  createReader?: (voiceName?: string) => VoiceProviderAdapter;
  /** Opt in to overlap an empty reader handshake with provisional words. */
  prepareReply?: boolean;
  /** Speak receipt of each request before waiting for an agent. Local controls answer directly. */
  acknowledgeRequests?: boolean;
  /**
   * A dedicated recognizer for what the person says.
   *
   * Absent: the live session's own input transcription is the person's words, as it always was. Present: the same
   * audio goes to both for recognition failover, and the person's words and barge-in come from this
   * recognizer - its interim hypotheses shown as they change, and only its settled final utterance dispatched. If it
   * cannot open, or fails during the session, the live transcription takes over rather than the session going deaf.
   */
  createRecognizer?: () => SpeechRecognitionAdapter;
  /** How long an opened socket has to authenticate before it is closed. */
  authTimeoutMs?: number;
  /** How long the recognizer may take to open before the session opens on the live transcription instead. */
  recognizerStartTimeoutMs?: number;
  /**
   * The session vocabulary: bounded, ranked and redacted terms built on the node.
   *
   * Absent: no normalisation, the transcript is dispatched as heard. Present: every utterance, from either source,
   * is normalised against it before it is read as a command, an answer or a message.
   */
  recognitionContext?: (input: { conversationId: ConversationId | undefined; projectId?: string }) => Promise<RecognitionContext>;
  /** Recognize one completed utterance again when a technical span in it was unsure or ambiguous. Recognizer path only. */
  utteranceRetry?: UtteranceRetry;
  /**
   * What recognition and normalisation did to each dispatched utterance: the terms changed, never the sentence. A
   * consumer that logs it should log counts and rules, since a changed term is still a fragment of what was said.
   */
  onRecognition?: (provenance: RecognitionProvenance) => void;
  /**
   * Live-provider test utterance service.
   *
   * When present, the gateway will wire it up so queued utterances are sent to the live session
   * as user text input for the model to process.
   */
  voiceLiveUtterance?: { sendUserText?: (text: string) => void };
  now?: () => Instant;
  /** Path the socket is served on. */
  path?: string;
}

export interface VoiceGateway {
  /** How many sessions are live right now. */
  activeSessionCount(): number;
  /** The holder of the session, for a caller that needs to report it. */
  activeSessionHolder(): string | undefined;
  /**
   * What the configured provider can do, as it reports it.
   *
   * Read by the settings surface before it draws a voice control, so a provider that cannot select a voice
   * shows no selector rather than one that changes nothing. Constructs an adapter to ask it: construction
   * does not connect, and the alternative is duplicating a provider's capability list somewhere else, which
   * is the duplication this contract exists to prevent.
   */
  capabilities(): VoiceCapabilities;
  close(): Promise<void>;
}

/**
 * What the node is waiting for, as far as a voice session is concerned.
 *
 * One union for both shapes, because voice has exactly one job when something is pending: read it out and take
 * the spoken answer. An approval is a yes-or-no question; a question card is four kinds of question. The session
 * does not need to know more than how to phrase each one, and it deliberately does not get its own way of
 * recording either answer.
 */
export type PendingVoiceInteraction =
  /** `question` replaces the generic wording where the host has its own, as for a capability gap. */
  | { kind: "approval"; approvalId: string; digest: string; description: string; question?: string }
  | {
      kind: "question";
      questionId: string;
      questionType: QuestionKind;
      prompt: string;
      options: { id: string; label: string }[];
      allowOther: boolean;
      /** Spoken by the host, derived from the options so the words cannot drift from the card. */
      voicePrompt: string;
    };

/** A lookup returns its spoken result or the next question in place of an acknowledgement. */
export interface VoiceQuestionResult {
  ok: boolean;
  message: string;
  lookup?: {
    recordedMessages: number;
    question?: Extract<PendingVoiceInteraction, { kind: "question" }>;
  };
}

/** What the agent answered, and what its turn added to the conversation. */
export interface VoiceAnswerResult {
  /** The words to read back. Empty when the agent produced nothing worth saying. */
  reply: string;
  /**
   * What the agent asked for and is waiting on, if the person has not answered yet.
   *
   * A turn can end with something nobody has answered: a proposed command, or a question card. The person holding
   * a microphone is not going to click either, so the session asks out loud and takes the spoken answer — the
   * alternative is a card waiting for a press that voice mode never offers.
   */
  pendingInteraction?: PendingVoiceInteraction;
  /**
   * Messages this turn wrote to the conversation.
   *
   * Reported rather than recounted here, because the node knows what it stored and this module would
   * have to re-read the conversation to learn it.
   */
  recordedMessages: number;
}

/** Close codes. 1008 is a policy refusal; 1013 is "try again when something changes". */
const CLOSE_POLICY = 1008;
const CLOSE_TRY_LATER = 1013;
/** How long an opened socket has to authenticate before it is closed, like the node's other sockets. */
const AUTH_TIMEOUT_MS = 10_000;
/** The longest a dedicated recognizer may delay a session's `ready` before the session opens without it. */
const DEFAULT_RECOGNIZER_START_TIMEOUT_MS = 4000;
const PHOTO_CAPTURE_MS = 30_000;
/** An acknowledgement that arrives after the page was unresponsive cannot establish visibility. */
const REVIEW_TIMEOUT_MS = 2000;
const NO_JOBS = workRevision(undefined);

const ATTENTION_REPLY = { vi: "Tui đây.", en: "I'm here." };
type ConversationCue = "attention" | "pause" | "echo";
const cueWords = (text: string) => text.normalize().trim().replace(/\s+/gu, " ")
  .replace(/[.!?…。]+$/u, "").trimEnd().replace("’", "'").toLowerCase();

// Receipts never assert that a tool ran, or repeat arbitrary words from a transcript.
const RECEIPTS = {
  vi: ["Được, chờ tui chút!", "Rõ, để tui xem nhé.", "Được rồi, để tui xem nào."],
  en: ["Sure, one moment.", "Got it, let me check.", "Okay, give me a moment."],
} as const;

/** Match only whole, settled words before vocabulary correction. A request after the greeting still needs its own route. */
function conversationCue(text: string, echo: string | undefined): ConversationCue | undefined {
  const words = cueWords(text);
  if (echo && words === cueWords(echo)) return "echo";
  // Live can render the Vietnamese call phonetically. Never rewrite the name inside a command.
  if (/^(?:clark,? ơi|cờ lạc ơi|hey,? clark|(?:hey,? )?clark,? are you there)$/u.test(words)) return "attention";
  if (/^(?:(?:ờ,? )?để (?:mình|tôi|tui|anh|em) nghĩ|let me think)$/u.test(words)) return "pause";
  return undefined;
}

/**
 * What the live session is for.
 *
 * It is the voice, not the mind. Left to itself the model answers whatever it hears, and then the
 * same question has two answers in the room: the model's guess, made without any tool and without
 * the conversation, and the agent's, which is the only one of the two that read the files, ran the
 * command or knows what was said five minutes ago. So the session is told to transcribe and to read
 * back, and to leave answering to the agent.
 */
const VOICE_INSTRUCTION = [
  "Bạn là giọng nói của trợ lý, không phải bộ não của nó.",
  "Có hai loại đầu vào và hai việc khác nhau, đừng lẫn chúng với nhau.",
  /*
   * Silence while the person speaks.
   *
   * This used to ask the model to transcribe what it heard, and the transcription was already being made
   * without it: both transcription configs are on, and the provider's own reading of the input is what the
   * transcript is built from. So the only thing that instruction added was the model saying those words out
   * loud - the person's own sentence, read back to them by their assistant before it had any answer to give.
   */
  "Khi nghe tiếng người dùng nói: giữ im lặng, không nói gì, không chép lại, không trả lời, không hỏi lại, không bình luận.",
  "Khi nhận được một lượt văn bản: đó là câu trả lời của trợ lý, và việc của bạn là đọc nguyên văn đoạn văn đó ngay lập tức, không thêm bớt chữ nào.",
].join(" ");

/**
 * The name the live provider's credential is stored under.
 *
 * One name in one place, because three things have to agree about it: the node reads it at open time, the card asks
 * the person for it by this name, and the interface names it when voice cannot start without it.
 */
export const VOICE_CREDENTIAL_NAME = "gemini";

/**
 * What a spoken turn asks the agent for.
 *
 * The session reads the answer out loud, and a long answer is not a conversation: the person waits through it,
 * cannot skim it, and cannot skip a part they already understood. So the spoken turn asks for the short
 * version - the same facts in fewer words - while the full answer still belongs to the conversation, where it
 * can be read at whatever length it needs.
 */
export const VOICE_ANSWER_NOTE = [
  "Câu trả lời này sẽ được đọc to lên trong một phiên thoại.",
  "Hãy trả lời thật ngắn gọn: một tới ba câu, hoặc một đoạn dưới 60 từ.",
  "Vẫn phải đủ ý và không bỏ sót thông tin quan trọng; nếu thiếu chỗ nào thì nói ngắn rằng còn chi tiết trong hội thoại.",
  "Không dùng bảng, không liệt kê dài, không khối mã; nhiều bước thì nói gọn bằng lời.",
].join(" ");

export function attachVoiceGateway(options: VoiceGatewayOptions): VoiceGateway {
  const path = options.path ?? "/voice";
  const now = options.now ?? nowInstant;
  // Only the isolated reader can send PCM to the client. Supplied providers may
  // bring their own duplex implementation, and must keep their own instructions.
  const createReader = options.createReader ?? (options.createAdapter ? undefined
    : (voiceName?: string) => new GeminiLiveAdapter({
      ...voiceAdapterDefaults(options, "reader"), ...(voiceName && { voiceName }),
    }));
  const createAdapter = options.createAdapter ?? (() => new GeminiLiveAdapter(
    voiceAdapterDefaults(options, options.answer ? "microphone" : "reader"),
  ));
  // Audio arrives in chunks of a few kilobytes, so the bound for a caller nobody knows yet is ample afterwards too.
  const wss = new WebSocketServer({ noServer: true, maxPayload: UNKNOWN_CALLER_BODY_LIMIT });
  let active: { sessionId: string; holder: string } | undefined;
  let sessionCounter = 0;

  offerSocket(options.server, path, (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      void serve(ws, request);
    });
  });

  async function serve(ws: WebSocket, request: IncomingMessage): Promise<void> {
    sessionCounter += 1;
    const sessionId = `voice-${sessionCounter}`;
    const holder = `${request.socket.remoteAddress ?? "unknown"}#${sessionId}`;

    let authenticated = false;
    let preview = false;
    let photo: { revision: string; takes?: "removal" | "edits"; ready: boolean; started: boolean; expiresAt: number; timeout: ReturnType<typeof setTimeout> } | undefined;
    let projectMode = false;
    let projectOpening: { revision: string; pinned: VoiceProject; current: () => boolean } | undefined;
    // The pin is spent by the first request. The session stays about this project while the node still allows reading it.
    let contextProject: { pinned: VoiceProject; revision: string } | undefined;
    let conversationId: ConversationId | undefined;
    // This socket alone owns the selection. No persistent grant or implicit microphone attachment.
    let selection: SpokenFiles | undefined;
    let picks: VoiceAttachmentPicks | undefined;
    const tray = new SpokenTray();
    /** What the page showed as each sentence began. Absent for a page that cannot say. */
    let turnScene: VoiceTurnScene | undefined;
    let pickContextCurrent: (() => boolean) | undefined;
    let review: {
      binding: WebsiteReview | undefined;
      editRevision: string | undefined;
      /** How many pictures the page shows, when it can change them. */
      count: number | undefined;
      current: () => boolean;
      utteranceId?: string;
    } | undefined;
    let reviewReply: { type: string; settle: (reply?: Record<string, unknown>) => void } | undefined;
    let previousImages: PreviousImages | undefined;
    let sentence = 0;
    // Local conversation and progress checks don't replace the outstanding request.
    let requestTurn = 0;
    let localTurn = 0;
    let selectionFailed = false;
    const selectionLifetime = new AbortController();
    const selectedRefs = (id: string, ids: string[]) => resolveAttachmentRefs({
      db: options.services.runtime.db,
      principalId: options.services.runtime.identity.ownerPrincipalId,
      conversationId: id,
      ids,
    });
    /** Whether the page said it can hand a `widget-perform` to a mounted frame and report back (the auth frame). */
    let performsWidgets = false;
    let reportsProgress = false;
    let reportsRevisions = false;
    /** The `onWidgetPerform` a turn, a decided approval or a spoken press carries: present only when `performsWidgets`. */
    const frameSink = (): { onWidgetPerform?: VoiceFrameSink } =>
      performsWidgets ? { onWidgetPerform: (request) => send({ type: "widget-perform", request }) } : {};
    /** The person's language for what this session says itself about a decision or a failure. */
    const locale = (): SpeechLocale => options.speechLocale?.() ?? "vi";
    /** What the person reads when something broke here. The error's own words name files and storage, so they are not shown. */
    const FAILED = {
      vi: {
        turn: "Có lỗi trên máy chạy Clark. Bạn xem lại cuộc trò chuyện trước khi nói lại câu này.",
        reading: "Clark chưa đọc được câu trả lời thành tiếng. Bạn vẫn đọc được trên màn hình.",
      },
      en: {
        turn: "Something went wrong on the computer Clark runs on. Check the conversation before you say it again.",
        reading: "Clark could not read the answer aloud. You can still read it on the screen.",
      },
    } as const;
    const answerFailed = (what: "turn" | "reading", cause?: unknown): void => {
      // Only what kind of error it was: its message can repeat what the person said.
      if (cause !== undefined) process.stderr.write(`voice: a spoken turn failed (${cause instanceof Error ? cause.name : "unknown"})\n`);
      send({ type: "error", code: "VOICE_ANSWER_FAILED", message: FAILED[locale()][what] });
    };
    const selectionError = (): string => locale() === "en"
      ? "The files could not be attached. Your selection is still in the composer. Check the files and try again."
      : "Không thể đính kèm tệp. Các tệp đã chọn vẫn ở ô soạn tin. Hãy kiểm tra tệp rồi thử lại.";
    /** The second ask when a sentence did not decide a yes-or-no question, naming the two words that would. */
    const askAgain = (): string =>
      locale() === "en" ? "I did not catch that. Say “yes” or “no”, please." : "Tui chưa rõ ý bạn. Bạn nói “đồng ý” hoặc “không” giúp tui nhé.";
    let adapter: VoiceProviderAdapter | undefined;
    let reader: ReturnType<typeof createReplyReader> | undefined;
    let contextBroker: ReturnType<typeof createVoiceContextBroker> | undefined;

    /*
     * The person's words, when a dedicated recognizer hears them.
     *
     * `recognizer` is set only while it is the source: undefined before it opens, after it fails, and on a session
     * without one, and then the live transcription is the source exactly as before. Its final utterances are settled
     * one at a time and in order on `recognitionQueue`, and an utterance is dispatched once: `settledUtterances` drops
     * any revision of one already taken, which is what keeps a late or repeated final from becoming a second message.
     */
    let recognizer: SpeechRecognitionAdapter | undefined;
    let recognizerReady: Promise<void> | undefined;
    let cancelRecognizerStart: (() => void) | undefined;
    let recognitionQueue: Promise<void> = Promise.resolve();
    const settledUtterances = new Set<string>();
    /** Audio of the utterance being spoken, only while a retry can use it. */
    const utteranceAudio = options.utteranceRetry === undefined ? undefined : new UtteranceAudioBuffer();
    let muted = false;
    /** The session vocabulary, once built. Undefined: transcripts are dispatched as heard. */
    let recognitionContext: RecognitionContext | undefined;
    /** Set when the session starts closing, so a final the recognizer flushes on the way out is not dispatched. */
    let closing = false;
    const currentSession = () => !closing && active?.sessionId === sessionId && ws.readyState === ws.OPEN;

    /*
     * Whether the agent has asked for something to be said, and has not finished saying it.
     *
     * The voice channel carries exactly what the agent decided to say, and nothing the model volunteers. That rule
     * exists because of what a person heard: the live model is told to stay quiet while they talk, and a rule that
     * describes silence rather than the work gets said out loud - the instruction's own words came back through the
     * speaker over and over.
     */
    let providerState: VoiceState = "idle";
    let speech: "requested" | "playing" | "suppressed" | undefined;
    let deferred: { text: string; turn: number; expiresAt: number; acknowledgement: boolean } | undefined;
    let heldForEcho: { turn: number; reply: number; answer: typeof deferred } | undefined;
    const pendingSpeech = () => deferred && performance.now() < deferred.expiresAt ? deferred : undefined;
    const activeSpeech = () => speech !== undefined || pendingSpeech() !== undefined;
    // Detection can precede any words, and a final can wait in the recognition queue.
    // Neither a provider state change nor a late answer ends the new input.
    let inputEpoch = 0;
    let lastActivity = 0;
    let dispatchedEpoch = 0;
    type ProjectPrompt = ReturnType<typeof currentProjectPrompt>;
    // A round trip through another widget invalidates a request even if the original is focused again.
    let focusEpoch = 0;
    const focusedTarget = () => {
      if (!options.widgetAction || focusedInstanceId === undefined) return undefined;
      const target = voiceWidgetTarget(options.services.conductor, focusedInstanceId);
      return target && { ...target, focusEpoch };
    };
    type WidgetTarget = NonNullable<ReturnType<typeof focusedTarget>>;
    type WidgetPress = { action: VoiceWidgetAction; target: WidgetTarget };
    const stillFocused = (target: WidgetTarget | undefined) => isDeepStrictEqual(target, focusedTarget());
    type AnswerTarget = { current: () => boolean } & (
      { commandLimit: { forbidden: boolean } } | { edits: NonNullable<ReturnType<typeof captureEdits>> }
    );
    type Navigation = {
      request: VoiceWebsiteRequest;
      turnId?: VoiceProgress["turnId"];
      current: () => boolean;
      corrections: Array<{ text: string; at: Instant }>;
    };
    let navigation: Navigation | undefined;
    let navigationAtActivity: Navigation | undefined;
    let readingAcknowledgement = false;
    let receiptIndex = 0;
    type Onset = {
      heard?: true;
      spoken?: SpokenTurn;
      /** The line of an open diff this sentence is about, read before it was dispatched. */
      line?: LineCheck;
      /** Another speech start interrupted this receipt before Live settled the original words. */
      interruptedSite?: { offset: number; epoch: number; next?: Onset };
      navigation?: Navigation;
      // null means work existed but could not be bound to one authorized spoken reply.
      answerTarget?: AnswerTarget | null;
      epoch: number; reply: number | null; workQuestionId: string | undefined; jobs: string;
      attentionEcho: string | undefined;
      project: ProjectPrompt;
      approval: string | undefined;
      questionId: string | undefined;
      intent: string | undefined;
      widget: WidgetPress | undefined;
      focus: WidgetTarget | undefined;
      ambiguousFocus: boolean;
      ambiguousStart: boolean;
      fromShadow?: true;
    };
    const lookupPrompt = () => conversationId && !projectMode && !selection && options.services.conductor.resolveProjectCorrection
      ? currentProjectPrompt(options.services.projects, conversationId) : undefined;
    let projectAtActivity: ProjectPrompt;
    const workId = (card?: PendingVoiceInteraction) =>
      card?.kind === "question" && card.questionId.startsWith(WORK_QUESTION) ? card.questionId : undefined;
    const currentWorkId = () => conversationId && options.answerQuestion
      ? workId(options.pendingFor ? options.pendingFor(conversationId) : waiting) : undefined;
    const approvalKey = (card?: PendingVoiceInteraction) =>
      card?.kind === "approval" ? JSON.stringify([card.approvalId, card.digest]) : undefined;
    // A spoken approval can be local to this session while pendingFor lists questions.
    // When available, the conversation owns the latest question, including one changed by a click.
    const promptsNow = () => {
      const card = conversationId && options.pendingFor ? options.pendingFor(conversationId)
        : waiting?.kind === "question" ? waiting : undefined;
      const localApproval = waiting?.kind === "approval" && options.approvalWaits?.(waiting.approvalId) !== false;
      return {
        workQuestionId: options.answerQuestion ? workId(card) : undefined,
        approval: options.decideApproval ? approvalKey(localApproval ? waiting : card) : undefined,
        questionId: !localApproval && options.answerQuestion && card?.kind === "question" ? card.questionId : undefined,
        intent: waitingIntent,
        widget: waitingWidget,
        focus: focusedTarget(),
      };
    };
    let promptsAtActivity: ReturnType<typeof promptsNow> | undefined;
    // Activity has no utterance id. Several starts can precede the first delayed word.
    // Don't assign them to individual transcripts or use a later prompt to fill the gap.
    let startsWithoutWords = 0;
    let conflictingStarts = 0;
    let conflictingFocus = 0;
    let jobsAtActivity = NO_JOBS;
    let answerAtActivity: AnswerTarget | null | undefined;
    let replyNumber = 0;
    let outputFrames = 0;
    let reportsPlayback = false;
    let queuedUntil = 0;
    let interruptedAt: number | undefined;
    let requestedAttention: string | undefined;
    let audibleAttention: string | undefined;
    const requestSpeech = (text: string, acknowledgement: boolean): void => {
      // The first PCM frame can arrive before the provider reports "speaking".
      deferred = undefined;
      speech = "requested";
      // A final caption can overtake the audio for its acknowledgement. Keep
      // the label on the reading until its own first PCM frame arrives.
      readingAcknowledgement = acknowledgement;
      requestedAttention = acknowledgement || text === ATTENTION_REPLY.vi || text === ATTENTION_REPLY.en ? text : undefined;
      if (performance.now() >= queuedUntil) audibleAttention = undefined;
      try {
        if (reader) reader.read(text);
        else adapter?.speak(text);
      } catch {
        void reader?.stop();
        speech = undefined;
        answerFailed("reading");
      }
    };
    const settleSpeech = (playNext: boolean): void => {
      const next = pendingSpeech();
      speech = undefined;
      deferred = undefined;
      if (playNext && next) requestSpeech(next.text, next.acknowledgement);
    };
    const speakerFor = (turn: number, epoch: number, expiresAt?: number) => (text: string, acknowledgement = false): void => {
      if (!currentSession() || !text.trim() || (providerState !== "listening" && providerState !== "speaking")) return;
      const busy = reader ? reader.busy() : providerState === "speaking" || adapter?.pendingOutput !== undefined;
      // A local turn can finish before the original reply. Only that request may follow
      // it across a speech start, and only once all newer speech has settled.
      const followsLocalTurn = turn === requestTurn && turn < sentence;
      const unread = () => ({ text, turn, acknowledgement, expiresAt: expiresAt ?? performance.now() + MAX_DEFERRED_SPEECH_MS });
      if (followsLocalTurn && !muted && heldForEcho?.turn === turn && heldForEcho.reply === replyNumber) {
        heldForEcho.answer ??= unread();
        return;
      }
      const earlier = turn < sentence && dispatchedEpoch === inputEpoch &&
        (followsLocalTurn ? !muted : turn > localTurn && !busy && epoch >= lastActivity);
      if (!earlier && (epoch !== inputEpoch || turn !== sentence)) return;
      replyNumber += 1;
      interruptedAt = undefined;
      // The original reply can arrive during local speech. Queue it without truncating that
      // authorized stream. A newer request still closes playback to the previous turn.
      if (busy) {
        // A quick final result can arrive between the first and last syllables of
        // this turn's receipt. Let the reader finish it, then read the result once.
        if (!followsLocalTurn && !requestedAttention) speech = undefined;
        deferred = unread();
      } else requestSpeech(text, acknowledgement);
    };
    const speakReceipt = (turn: number, epoch: number, text: string) => {
      send({ type: "transcript", role: "assistant", text, final: true, acknowledgement: true });
      speakerFor(turn, epoch)(text, true);
    };
    // Match the spoken words before vocabulary correction. Folding diacritics would turn “đúng” into “dừng”.
    const bareStop = (text: string) => /^(?:stop|dừng(?:\s+lại)?)[.!?…。]*$/iu.test(text.trim().normalize("NFC"));
    const acknowledge = (onset: Onset, turn: number, receipt?: string) => {
      if (onset.heard || !currentSession() || muted || onset.epoch !== inputEpoch || turn !== sentence ||
          onset.fromShadow || onset.ambiguousStart || (providerState !== "listening" && providerState !== "speaking")) return;
      const replies = RECEIPTS[locale()];
      onset.heard = true;
      speakReceipt(turn, onset.epoch, receipt ?? replies[receiptIndex++ % replies.length]!);
    };
    const playing = (): boolean => activeSpeech() || performance.now() < queuedUntil;
    const interruptPlayback = (): void => {
      settleSpeech(false);
      void reader?.stop();
      queuedUntil = 0;
      if (!closing) send({ type: "playback-interrupted" });
    };
    const interruptForInput = (): void => {
      interruptedAt = performance.now();
      // The provider can interrupt before activity arrives. Hold the original answer
      // outside playback even if it only finishes while the echo is being transcribed.
      if (!muted && speech === "playing" && audibleAttention) {
        heldForEcho = { turn: requestTurn, reply: replyNumber, answer: deferred?.turn === requestTurn ? deferred : undefined };
      }
      interruptPlayback();
    };
    const noteInput = (source: "activity" | "words"): void => {
      // Only the first onset and its first words can belong to the interruption.
      if (inputEpoch !== dispatchedEpoch && (source === "activity" || inputEpoch !== lastActivity)) heldForEcho = undefined;
      inputEpoch++;
      if (source === "activity") {
        lastActivity = inputEpoch;
        navigationAtActivity = navigation;
        holdNavigation(navigationAtActivity);
        const prompts = promptsNow();
        // Noise may have no transcript. Extra starts for the same prompt cannot change
        // the target. If the target changes, withhold answers for the whole mixed group.
        const prior = promptsAtActivity;
        if (startsWithoutWords && prior && (prior.questionId !== prompts.questionId ||
          prior.intent !== prompts.intent || prior.widget !== prompts.widget || prior.approval !== prompts.approval)) {
          conflictingStarts = startsWithoutWords + 1;
        }
        if (startsWithoutWords && prior && !isDeepStrictEqual(prior.focus, prompts.focus)) {
          conflictingFocus = startsWithoutWords + 1;
        }
        // A second activity start before words arrive cannot select a replacement run.
        answerAtActivity = startsWithoutWords ? null : captureAnswer();
        promptsAtActivity = prompts;
        startsWithoutWords++;
        projectAtActivity = lookupPrompt();
        jobsAtActivity = workRevision(conversationId);
      }
      // A text-only connection never hears barge-in. The active recognizer
      // interrupts it, including audio already queued on the page.
      if (reader && playing() && (source === "activity" || speech === "playing" || !activeSpeech())) {
        interruptForInput();
        send({ type: "state", state: "listening" });
        return;
      }
      // A partial "stop" might still name a task. Withhold unstarted audio immediately,
      // but let the final transcript decide whether to send a playback interruption.
      if (source === "words" && speech === "requested") {
        void reader?.stop();
        // The disconnected reader will never report another listening boundary.
        deferred = undefined;
        speech = reader ? undefined : "suppressed";
        return;
      }
      if (pendingSpeech() || speech === "requested" || (speech === "playing" && audibleAttention)) interruptForInput();
    };
    // null means the first words arrived in silence. Only undefined lacks an observation.
    const playbackAtOnset = (): Onset => {
      const wasPlaying = playing();
      // A reply belongs to the prompt present at speech start, before any recognition queue.
      const atActivity = inputEpoch && inputEpoch === lastActivity;
      const prompts = startsWithoutWords && promptsAtActivity ? promptsAtActivity : promptsNow();
      const ambiguousStart = conflictingStarts > 0;
      const ambiguousFocus = conflictingFocus > 0;
      if (conflictingFocus) conflictingFocus--;
      if (conflictingStarts) conflictingStarts--;
      if (startsWithoutWords) startsWithoutWords--;
      const answerTarget = atActivity ? answerAtActivity : captureAnswer();
      const pendingOpen = atActivity ? navigationAtActivity : navigation;
      if (!atActivity) holdNavigation(pendingOpen);
      const jobs = atActivity ? jobsAtActivity : workRevision(conversationId);
      const project = atActivity ? projectAtActivity : lookupPrompt();
      noteInput("words");
      // A barge-in may precede the first transcript. Bound this fallback only until we hear words.
      const interrupted = interruptedAt !== undefined && performance.now() - interruptedAt < 2_000;
      const reply = wasPlaying || interrupted ? replyNumber : null;
      const attentionEcho = reply === null ? undefined : audibleAttention;
      const spoken = turnScene && { moment: turnScene.claim() };
      return { ...(spoken && { spoken }), ...(pendingOpen && { navigation: pendingOpen }), ...(answerTarget === undefined ? {} : { answerTarget }), epoch: inputEpoch, reply, attentionEcho, ...prompts, ambiguousStart, ambiguousFocus, jobs, project };
    };
    const prepareReply = (onset: Onset, words: string) => {
      if (options.prepareReply && (onset.reply === null || onset.navigation?.request.held) &&
          !muted && !closing && currentSession() && !bareStop(words)) {
        reader?.prepare();
      }
    };
    const silencePlayback = (raw: string, onset: number | null): boolean => {
      interruptedAt = undefined;
      if (onset === null || !bareStop(raw)) return false;
      // A late final still refers to the original speech, even after drain or a subsequent reply.
      if (onset === replyNumber && playing()) interruptPlayback();
      return true;
    };
    let livePlayback: Onset | undefined;
    let livePathRetryId: string | undefined;
    /** Keep the latest hypothesis and its own binding together through revisions, failover and close. */
    let pendingInterim: { id: string; text: string; onset: Onset; pathRetryId: string | undefined } | undefined;
    let liveText = "";
    let liveInput: { id: string; next: number } | undefined;
    let needsSpeechStart = false;
    let userText = "";
    // A correction belongs to the host reply visible when the provider heard it.
    // Both recognition and the answer itself may wait behind an unrelated turn.
    const projectRetryId = (text?: string, prompt?: ProjectPrompt) => {
      const { conductor, projects, runtime } = options.services;
      if (!conversationId || projectMode || selection || !conductor.resolveProjectCorrection) return;
      // Unfinished speech (including an open quote) only needs the original host prompt.
      if (text === undefined) return currentProjectPrompt(projects, conversationId)?.messageId;
      const { ownerPrincipalId, nodeId } = runtime.identity;
      return projectCorrection(projects, ownerPrincipalId, conversationId, {
        principal: { kind: "user", principalId: ownerPrincipalId, nodeId }, text, origin: "person", surface: "voice",
      }, prompt)?.messageId;
    };
    // A single word can start an unrelated command. Pin only a path while the words are
    // provisional, before a late reply can replace the host's retry in the conversation.
    const containsPath = (text: string) => /[\\/]/u.test(text);
    const pathRetryId = (text: string, onset: Onset | undefined) =>
      containsPath(text) ? onset?.project?.messageId ?? projectRetryId() : undefined;
    const keepUnanswered = (text: string, onset: Onset | undefined): void => {
      // A correction can outlive its prompt before the first slash or the final words.
      if (projectRetryId(text, onset?.project) || projectRetryId(text)) return;
      userText = userText === "" ? text : `${userText} ${text}`;
    };
    let assistantText = "";
    let recorded = false;
    /** Messages the agent's turns wrote, so the closing report counts what actually happened. */
    let answeredMessages = 0;
    /** What the agent asked for and is waiting on, if the person has not answered yet. */
    let waiting: PendingVoiceInteraction | undefined;
    // Reserve the whole exchange before another final can become an unrelated agent or widget turn.
    let checkingSymbol: { controller: AbortController; kind: "lookup" | "edit" } | undefined;
    /**
     * A token for a command that asked a question first.
     *
     * Held in the session rather than in the page, which is the point of the whole two-step: the page never
     * receives an executable quit, so nothing a page can do on its own ends the application.
     */
    let waitingIntent: string | undefined;
    /**
     * The widget the person is looking at, as an id and nothing else.
     *
     * Only the id crosses the wire, and the node builds the semantic view from what it holds. That is stricter than it
     * first looks: a page cannot describe an instance into existence, cannot describe one it does not own, and cannot
     * hand over a stale view - the view that decides what a sentence may do is the node's own reading. It is also less
     * to send, and the client has no mapper to keep in step with the contract.
     */
    let focusedInstanceId: string | undefined;
    let focusReported = false;
    let openMiniApp: string | undefined;
    /** A widget action that is waiting for a spoken yes, when the widget says it needs one. */
    let waitingWidget: WidgetPress | undefined;
    /**
     * Utterances are answered one at a time, in the order they were said.
     *
     * A second question asked while the first is still being answered would be spoken over it, and the
     * two replies would arrive in whatever order the work finished rather than the order the person
     * spoke. Chaining keeps the conversation in the order it happened.
     */
    let answerQueue: Promise<void> = Promise.resolve();
    const outstandingAnswers = new Set<{ forbidden: boolean }>();
    const queuedAnswers = new Set<AbortSignal>();
    let workAnswerThrough = 0;
    const queueModelAnswer = (forbidden: boolean, run: (limit: { forbidden: boolean }) => Promise<void>) => {
      const limit = { forbidden };
      outstandingAnswers.add(limit);
      return answerQueue.then(() => run(limit)).finally(() => { outstandingAnswers.delete(limit); });
    };

    /** Sends a frame to the page; `false` when the socket has closed and nothing went out. */
    const send = (payload: unknown): boolean => {
      if (ws.readyState !== ws.OPEN) return false;
      ws.send(JSON.stringify(payload));
      return true;
    };

    let forgetSession = (): void => undefined;
    // A socket holds memory from the moment it opens. One that never says who it is does not keep it.
    const authTimer = setTimeout(() => ws.close(4401, "unauthenticated"), options.authTimeoutMs ?? AUTH_TIMEOUT_MS);
    authTimer.unref();
    const deny = (code: string, message: string, extra: Record<string, unknown> = {}, closeCode = CLOSE_POLICY): void => {
      send({ type: "denied", code, message, ...extra });
      ws.close(closeCode, code);
    };

    const rejectProject = () => {
      if (closing) return;
      checkingSymbol?.controller.abort();
      deny("VOICE_PROJECT_UNAVAILABLE", locale() === "en"
        ? "I couldn't verify this project lookup. Your draft is unchanged. Select the project again to retry."
        : "Chưa xác minh được lần tra tên này. Bản nháp vẫn còn. Hãy chọn lại dự án để thử lại.");
    };

    // Capture the conversation before audio starts. Another client can also open a question
    // or approval without sending a message while this socket is waiting for the page.
    const unchangedConversation = (id: ConversationId): (() => boolean) => {
      const lastMessage = () => latestMessages(options.services.runtime.db, id, 1)[0]?.messageId;
      const original = lastMessage();
      return () => !waiting && !waitingWidget && !waitingIntent && !options.pendingFor?.(id) &&
        !hasPendingApproval(options.services, id, now()) && lastMessage() === original;
    };

    // Capture the identity before recognition can wait. A new reply in the same
    // conversation, even on a reused Pi session, must not inherit the follow-up.
    const captureAnswer = (): AnswerTarget | null | undefined => {
      const id = conversationId;
      if (!id) return;
      const control = options.services.turnControl;
      if (!outstandingAnswers.size) {
        if (control?.running().includes(id)) return null;
        const edits = captureEdits(options.services, id);
        if (!edits) return;
        const unchanged = unchangedConversation(id);
        if (!currentSession() || muted || !unchanged()) return null;
        return { edits, current: () => currentSession() && !muted && conversationId === id &&
          !outstandingAnswers.size && options.services.turnControl === control && unchanged() };
      }
      const [commandLimit] = outstandingAnswers;
      if (!commandLimit || outstandingAnswers.size !== 1 || !control?.watchAnswer || !currentSession() || muted ||
          waiting || waitingWidget || waitingIntent || options.pendingFor?.(id) || hasPendingApproval(options.services, id, now())) return null;
      const answering = control.watchAnswer(id);
      if (!answering()) return null;
      const unchanged = unchangedConversation(id);
      return {
        commandLimit,
        current: () => currentSession() && !muted && conversationId === id && options.services.turnControl === control &&
          outstandingAnswers.size === 1 && outstandingAnswers.has(commandLimit) && answering() && unchanged(),
      };
    };

    const forgetReview = (): void => {
      review = undefined;
      reviewReply?.settle();
    };
    // An intervening utterance can begin while the first final is still being settled or confirmed.
    const hearReview = (id: string): void => {
      if (!review) return;
      review.utteranceId ??= id;
      if (review.utteranceId !== id || reviewReply) forgetReview();
    };
    const reviewCurrent = () => currentSession() && !muted && sentence === 1 && review?.current();
    // A repeated check cannot double as a receipt. A missing or malformed receipt leaves the outcome unknown.
    const reviewExchange = (request:
      | { type: "check-voice-project"; requestId: string; revision: string }
      | { type: "freeze-website-review" | "freeze-website-edit"; requestId: string }
      | { type: "apply-website-edit"; requestId: string; revision: string; edit: WebsiteShotEdit },
    ): Promise<boolean | WebsiteEditOutcome | undefined> => new Promise((resolve) => {
      const type = request.type === "check-voice-project" ? "voice-project-current"
        : request.type === "freeze-website-review" ? "website-review-current"
        : request.type === "freeze-website-edit" ? "website-edit-current" : "website-edit-result";
      const binding = request.type === "check-voice-project" ? { revision: request.revision } : {};
      const flag = type === "website-edit-result" ? "outcome" : "current";
      const deadline = performance.now() + REVIEW_TIMEOUT_MS;
      const settle = (reply?: Record<string, unknown>) => {
        clearTimeout(timer);
        reviewReply = undefined;
        const value = flag === "outcome" ? websiteEditOutcomeSchema.safeParse(reply?.[flag]).data
          : typeof reply?.[flag] === "boolean" ? reply[flag] : undefined;
        resolve(value !== undefined && performance.now() < deadline &&
          isDeepStrictEqual(reply, { type, requestId: request.requestId, ...binding, [flag]: value }) ? value : undefined);
      };
      const timer = setTimeout(settle, REVIEW_TIMEOUT_MS);
      reviewReply = { type, settle };
      if (!send(request)) settle();
    });

    const editReview = async (edit: WebsiteShotEdit | "clarify", epoch: number): Promise<string> => {
      const said = hostText(locale()).captures.shotEdits;
      if (edit === "clarify") return said.clarify;
      const requestId = randomUUID();
      const { editRevision: revision, count } = review ?? {};
      const current = () => epoch === inputEpoch && reviewCurrent();
      if (!revision || !current() ||
        !await reviewExchange({ type: "freeze-website-edit", requestId }) || !current()) return said.unmatched;
      const outcome = await reviewExchange({ type: "apply-website-edit", requestId, revision, edit });
      return typeof outcome === "string" ? said.outcome(edit, outcome, count ?? 0) : said.unconfirmed;
    };

    const discardPicks = (clarification?: string): void => {
      if (closing) return;
      closing = true;
      selectionFailed = true;
      picks?.cancel();
      selectionLifetime.abort();
      const message = clarification ?? (locale() === "en"
        ? "I couldn’t match the files to this sentence. Your files are still in the composer. Choose them again as you speak."
        : "Tui chưa xác định được tệp cho câu này. Các tệp vẫn ở ô soạn tin. Bạn hãy chọn lại khi nói.");
      send({ type: "error", code: "VOICE_ATTACHMENTS_UNAVAILABLE", message });
      ws.close(CLOSE_POLICY, "VOICE_ATTACHMENTS_UNAVAILABLE");
    };

    const freezePicks = (): void => {
      if (!picks) return;
      const agreed = picks.freeze(send);
      if (!agreed) return discardPicks();
      recognitionQueue = recognitionQueue.then(async () => {
        const refs = await agreed;
        if (closing) return;
        if (!refs || !selection || !pickContextCurrent?.()) return discardPicks();
        selection = { ...selection, refs };
      }).catch(() => discardPicks());
    };

    // Only for a finished sentence, before it is handled and behind whatever was said before it.
    const settleScene = ({ spoken }: Onset, text: string): void => {
      const scene = turnScene;
      if (!scene || !spoken || !conversationId || pickContextCurrent) return;
      const askedIn = conversationId;
      scene.close(spoken.moment);
      recognitionQueue = recognitionQueue.then(() => settleSpokenTurn(scene, spoken, { text, conversationId: askedIn, files: !selection })).then((ids) => {
        const taken = ids && currentSession() && !selection ? selectedRefs(askedIn, ids) : undefined;
        if (taken?.ok) selection = { refs: taken.refs, expiresAt: Date.parse(now()) + 120_000 };
        else if (ids) spoken.captures = "failed";
      });
    };

    /** Read the pointed-at line from its diff before a sentence about it is dispatched; any other sentence goes on at once. */
    const withDiffLine = (onset: Onset, text: string, run: () => void): void | Promise<void> => {
      const withFiles = (selection?.refs.length ?? 0) > 0;
      const check = conversationId ? options.diffLine?.check({ conversationId, text, withFiles }) : undefined;
      if (check === undefined) return run();
      return check.then((line) => {
        onset.line = line;
        run();
      });
    };

    /** Who heard a transcript that came from the live session itself. */
    const liveSource = (): { provider: string; model: string } => ({
      provider: adapter?.provider ?? "gemini-live",
      model: options.model ?? DEFAULT_LIVE_MODEL,
    });

    // A project lookup binds the exact spoken identifier and branch. A glossary or retry must not replace either.
    const settledText = (original: string, { text, provenance }: SettledUtterance): string => {
      if (projectOpening && text !== original) {
        const { retry } = provenance;
        options.onRecognition?.({
          ...provenance, normalization: [],
          ...(retry?.outcome === "used-retry" && { retry: { ...retry, outcome: "kept-original" } }),
        });
        return original;
      }
      options.onRecognition?.(provenance);
      return text;
    };

    /**
     * A transcript with no audio of its own to recognize again, made canonical: normalised against the session
     * vocabulary, its provenance reported, and the canonical text returned. As heard when there is no vocabulary yet.
     */
    const canonicalWithoutRetry = (
      text: string,
      utteranceId: string,
      at: Instant,
      source: { provider: string; model: string },
    ): string => {
      const context = recognitionContext;
      if (context === undefined || text.trim() === "") return text;
      const settled = settleUtteranceNow({
        utterance: {
          voiceSessionId: sessionId,
          utteranceId,
          revision: 0,
          isFinal: true,
          text: text.slice(0, 8000),
          provider: source.provider,
          model: source.model,
          contextApplied: false,
          at,
          sequence: 0,
        },
        context,
      });
      return settledText(text, settled);
    };

    /** How many live-transcribed utterances this session has dispatched, for their provenance ids. */
    let liveUtterances = 0;
    /** The live reading the recognizer has not delivered yet: what takes over if the recognizer fails mid-sentence. */
    const liveShadow = new LiveShadow();
    let shadowHeardWithFocus = false;

    const holdNavigation = (pending: Navigation | undefined): void => {
      pending?.request.hold(() => {
        if (navigation === pending && currentSession()) unfinished();
      });
    };

    const recordCorrections = (pending: Navigation, id: ConversationId) => {
      // The conductor must append the original message first, even when another
      // answer keeps this request queued until after the spoken correction.
      if (!pending.turnId) return;
      for (const { text, at } of pending.corrections.splice(0)) {
        const messages = recordVoiceTranscript(options.services.conductor, {
          conversationId: id, userText: text, assistantText: "", at,
        });
        answeredMessages += messages.length;
        indexMessages(options.services.search, { conversationId: id, messages, at });
      }
      pending.current = unchangedConversation(id);
    };

    const unfinished = (): void => {
      if (navigation?.request.held) navigation.request.cancel();
      forgetReview();
      if (projectMode) return rejectProject();
      if (picks) return discardPicks();
      send({
        type: "error", code: "VOICE_ANSWER_FAILED",
        message: locale() === "en"
          ? "I missed part of that request and skipped it. Please say the whole sentence again."
          : "Tui không nghe đủ câu nên đã bỏ qua yêu cầu này. Bạn hãy nói lại cả câu.",
      });
    };

    // Live can take over while an earlier final is still being retried. Both sources must
    // enter the same queue with an immutable sentence, separate from the next live fragments.
    const dispatchSentence = (text: string, at: Instant, playbackOnly: boolean, onset: Onset, retryId?: string, heard = text, cue?: ConversationCue, revision = 0): void => {
      if (selectionFailed || (closing && pickContextCurrent)) return;
      if (closing) {
        if (!playbackOnly && !retryId && !cue) keepUnanswered(text, onset);
        return;
      }
      // A buffered Live reading can predate the current card and even the latest dedicated
      // interim. It cannot choose a job, answer a newly opened prompt or approve an action.
      // The shadow can combine readings from different utterances. It cannot prove which widget was addressed.
      if (onset.fromShadow && !playbackOnly && (waiting || waitingIntent || waitingWidget ||
        (options.widgetAction && (shadowHeardWithFocus || focusedInstanceId !== undefined || onset.focus)) ||
        (conversationId && options.pendingFor?.(conversationId)) || onset.workQuestionId || isWorkStopRequest(text))) {
        return unfinished();
      }
      if (!playbackOnly && !projectMode && missingVoiceAdditionTarget(heard)) return unfinished();
      if (pickContextCurrent && (playbackOnly || !pickContextCurrent())) return discardPicks();
      // Attachment turns bypass the project resolver. Withhold the receipt until the target is clear.
      if (!playbackOnly && selection && (ambiguousBranchEdit(heard) || (heard !== text && ambiguousBranchEdit(text)))) {
        return discardPicks(locale() === "en"
          ? "I heard more than one branch. Your files are still in the composer. Repeat the edit with just one branch."
          : "Tui nghe thấy nhiều tên nhánh. Tệp vẫn ở ô soạn tin. Hãy nói lại yêu cầu sửa với đúng một nhánh.");
      }
      // Shown and answered under the name the owner taught, never while something waits for these exact words.
      if (conversationId && !playbackOnly && !retryId && !cue && !projectMode && !selection && !pickContextCurrent &&
          !waiting && !waitingIntent && !waitingWidget) {
        text = options.correctName?.({ conversationId, text }) ?? text;
      }
      send({ type: "transcript", role: "user", text, final: true });
      sentence++;
      dispatchedEpoch = onset.epoch;
      const held = heldForEcho?.reply === onset.reply ? heldForEcho.answer : undefined;
      heldForEcho = undefined;
      if (sentence !== 1 || playbackOnly) forgetReview();
      const pending = onset.navigation;
      const target = pending && !cue && !playbackOnly && !retryId ? websiteCorrection(heard) : undefined;
      if (target !== undefined && pending && conversationId) {
        const { request } = pending;
        const en = locale() === "en";
        localTurn = sentence;
        if (!target || pending !== navigation || !pending.current() || !currentSession() || muted ||
            onset.ambiguousStart || onset.ambiguousFocus || onset.fromShadow || onset.epoch !== inputEpoch ||
            onset.focus || focusedTarget() || onset.approval || onset.questionId || onset.intent || onset.widget) {
          request.cancel();
          return unfinished();
        }
        if (request.dispatched) {
          const late = en
            ? "The first action has already been sent. Please repeat the new destination."
            : "Tui đã gửi lệnh trước rồi. Bạn nói lại trang mới cần mở nhé.";
          send({ type: "transcript", role: "assistant", text: late, final: true });
          speakerFor(sentence, onset.epoch)(late);
          return;
        }
        const prior = request.current();
        if (!request.replace(target, en)) return unfinished();
        pending.corrections.push({ text: heard, at });
        recordCorrections(pending, conversationId);
        if (pending.turnId && reportsProgress && prior !== request.current()) {
          const frame = { type: "voice-progress", version: VOICE_PROGRESS_VERSION, conversationId, turnId: pending.turnId } as const;
          if (reportsRevisions) send({ ...frame, event: { type: "revised" } });
          else {
            send({ ...frame, event: { type: "end" } });
            send({ ...frame, event: { type: "begin" } });
          }
        }
        const acknowledgement = en
          ? onset.heard ? `Switching to ${target}.` : `Got it, switching to ${target}.`
          : onset.heard ? `Để tui đổi sang ${target}.` : `Rõ, để tui đổi sang ${target}.`;
        speakReceipt(sentence, onset.epoch, acknowledgement);
        return;
      }
      // A new speech start may already be holding this same request while the
      // recognizer finishes the preceding sentence. Only the latest input can release it.
      if (onset.epoch === inputEpoch) pending?.request.resume();
      // Local turns can't consume a card, a selection receipt or an image correction.
      // Keep the original expiry and revalidate the files when the correction itself arrives.
      const progress = !cue && !playbackOnly && !projectMode && !selection && !pickContextCurrent &&
        !retryId && asksWorkProgress(text) && !projectRetryId(text, onset.project);
      if (conversationId && (cue || progress)) {
        localTurn = sentence;
        if (cue === "pause" || !currentSession() || muted) return;
        if (cue === "echo") {
          if (held?.turn === requestTurn && onset.reply === replyNumber &&
            onset.epoch === inputEpoch && performance.now() < held.expiresAt) {
            speakerFor(held.turn, onset.epoch, held.expiresAt)(held.text, held.acknowledgement);
          }
          return;
        }
        const reply = cue === "attention" ? ATTENTION_REPLY[locale()] : spokenWorkProgress(options.services, conversationId, locale(), {
          approval: promptsNow().approval !== undefined || hasPendingApproval(options.services, conversationId, now()),
          reply: outstandingAnswers.size > 0,
        });
        send({ type: "transcript", role: "assistant", text: reply, final: true });
        speakerFor(sentence, onset.epoch)(reply);
        return;
      }
      const addition = !playbackOnly && !projectMode && !selection && !pickContextCurrent && !retryId &&
        !onset.questionId && !onset.intent && !onset.approval && !onset.widget && editAddition(heard);
      if (conversationId && addition && (onset.jobs !== NO_JOBS || workRevision(conversationId) !== NO_JOBS ||
          onset.answerTarget !== undefined || outstandingAnswers.size > 0 ||
          options.services.turnControl?.running().includes(conversationId))) {
        localTurn = sentence;
        const turn = sentence;
        const say = speakerFor(turn, onset.epoch);
        const id = conversationId;
        const target = onset.answerTarget;
        const current = () => !!target && target.current() && onset.jobs === workRevision(id) &&
          !onset.fromShadow && !onset.ambiguousStart &&
          !onset.ambiguousFocus && !onset.focus && !focusedTarget() && !previousImages &&
          onset.epoch === inputEpoch && turn === sentence &&
          ("edits" in target || (onset.jobs === NO_JOBS && !target.commandLimit.forbidden));
        const feedback = (result: "queued" | "skipped" | "unknown" | "ambiguous") => {
          if (!currentSession() || muted || turn !== sentence || onset.epoch !== inputEpoch) return;
          const en = locale() === "en";
          const message = target && "edits" in target ? editAdditionReply(result, en) : result === "queued"
            ? en ? "I queued that addition for the current task." : "Tui đã gửi yêu cầu bổ sung vào hàng đợi của việc đang làm."
            : result === "skipped"
              ? en ? "I couldn't verify the same task, so I skipped that addition." : "Tui chưa xác minh được đúng việc nên đã bỏ qua yêu cầu bổ sung."
              : en ? "I couldn't verify delivery. Check the task before trying again." : "Tui chưa xác minh được việc gửi. Hãy kiểm tra tác vụ trước khi thử lại.";
          send({ type: "transcript", role: "assistant", text: message, final: true });
          say(message);
        };
        if (target && "edits" in target) {
          if (!current()) return feedback("skipped");
          void target.edits(addition, current).then(feedback, () => feedback("unknown"));
          return;
        }
        const control = options.services.turnControl;
        if (!target || !control || addition.file !== undefined || !current()) return feedback("skipped");
        void control.steer(id, addition.instruction, "person", { commandLimit: target.commandLimit, current }).then(
          (joined) => feedback(joined ? "queued" : "skipped"), () => feedback("unknown"),
        );
        return;
      }
      requestTurn = sentence;
      if (playbackOnly) previousImages = undefined;
      else ask(text, at, onset, retryId, { text: heard, revision });
    };
    const dispatchFailed = (cause: unknown): void => {
      // The action might already have started. Never re-dispatch on a routing error.
      answerFailed("turn", cause);
    };
    const queueCue = (text: string, at: Instant, onset: Onset): boolean => {
      if (!conversationId || projectMode) return false;
      const cue = conversationCue(text, onset.attentionEcho);
      if (!cue) return false;
      // A gesture is bound to this utterance. Never carry it over to a later request.
      if (picks) discardPicks();
      else recognitionQueue = recognitionQueue.then(() => dispatchSentence(text, at, false, onset, undefined, text, cue)).catch(dispatchFailed);
      return true;
    };
    // A job name or number can wait behind a recognizer retry. Keep Stop effective
    // until ask() takes over, and never let vocabulary correction pick a different job.
    const queueWorkChoice = (text: string, at: Instant, onset: Onset, retryId?: string): boolean => {
      if (!conversationId || (!onset.workQuestionId && !isWorkStopRequest(text))) return false;
      const invocationId = "spoken-choice:" + randomUUID();
      const guard = beginActionRun({ invocationId, conversationId });
      // A job named or numbered is not an answer about a line of a diff, and closes a question about one.
      options.diffLine?.close(conversationId);
      if (guard) recognitionQueue = recognitionQueue.then(() => {
        endActionRun(invocationId);
        if (!guard.signal.aborted && currentSession()) dispatchSentence(text, at, false, onset, retryId);
      }).catch(dispatchFailed);
      return true;
    };

    /**
     * Dispatch what the live transcription heard, in its canonical spelling.
     *
     * The sentence's one final user line is sent here, carrying the whole sentence as dispatched: the page replaces the
     * in-progress line with it, so the person reads what was answered, once, rather than the raw reading and then a
     * second, corrected copy of it.
     */
    const askLive = (at: Instant): void => {
      const heard = liveText.trim();
      if (!heard || closing) return;
      liveText = "";
      liveUtterances += 1;
      const id = `${sessionId}:l${liveUtterances}`;
      const onset = livePlayback ?? playbackAtOnset();
      const playbackOnly = silencePlayback(heard, onset.reply);
      const pathId = livePathRetryId;
      livePathRetryId = undefined;
      livePlayback = undefined;
      const split = onset.interruptedSite;
      if (split?.next) {
        // Both fragments belong to the same provider final. Keep the two
        // speech boundaries, and let only an explicit correction or echo
        // release the held destination. No provisional text reaches Pi.
        const original = heard.slice(0, split.offset).trim();
        const following = heard.slice(split.offset).trim();
        const next = split.next;
        const cue = conversationCue(following, next.attentionEcho);
        const target = websiteCorrection(following);
        if (!websiteDestination(original) || (!target && cue !== "echo") || next.epoch !== inputEpoch ||
            next.ambiguousStart || next.focus || next.approval || next.questionId || next.intent || next.widget ||
            pathId || muted || selection || picks || projectMode || waiting || waitingIntent || waitingWidget) return unfinished();
        recognitionQueue = recognitionQueue.then(() => {
          if (!currentSession() || next.epoch !== inputEpoch) return unfinished();
          const previous = navigation;
          dispatchSentence(original, at, false, onset);
          if (!navigation || navigation === previous || !navigation.request.held) return unfinished();
          dispatchSentence(following, at, false, { ...next, navigation }, undefined, following, cue);
        }).catch(dispatchFailed);
        return;
      }
      if (!playbackOnly && !pathId && queueCue(heard, at, onset)) return;
      const retryId = pathId ?? projectRetryId(heard, onset.project);
      freezePicks();
      if (!playbackOnly && queueWorkChoice(heard, at, onset, retryId)) return;
      if (!playbackOnly) settleScene(onset, heard);
      recognitionQueue = recognitionQueue.then(() => withDiffLine(onset, heard, () => {
        dispatchSentence(playbackOnly ? heard : canonicalWithoutRetry(heard, id, at, liveSource()), at, playbackOnly, onset, retryId, heard);
      })).catch(dispatchFailed);
    };

    /** Remember an utterance as dispatched, bounded so a long session does not grow this without end. */
    const markSettled = (utteranceId: string): void => {
      settledUtterances.add(utteranceId);
      if (settledUtterances.size > 256) {
        const oldest = settledUtterances.values().next().value;
        if (oldest !== undefined) settledUtterances.delete(oldest);
      }
    };

    const abandonLive = () => {
      if (liveInput) markSettled("live:" + liveInput.id);
      liveInput = undefined;
      liveText = "";
      livePlayback = undefined;
      livePathRetryId = undefined;
    };

    /**
     * One result from the dedicated recognizer.
     *
     * An interim is shown and replaced as it changes, and dispatches nothing. A final is taken once: it is settled -
     * normalised, and recognized again when a technical span in it was unsure - in the order it was said, and only then
     * becomes the person's sentence, through the same `ask` a live transcript goes through.
     */
    const onRecognized = (utterance: RecognizedUtterance): void => {
      if (closing || recognizer === undefined || settledUtterances.has(utterance.utteranceId)) return;
      if (needsSpeechStart) {
        markSettled(utterance.utteranceId);
        utteranceAudio?.clear();
        return;
      }
      if (utterance.text.trim()) hearReview(utterance.utteranceId);
      const interim = pendingInterim?.id === utterance.utteranceId ? pendingInterim : undefined;
      if (!utterance.isFinal) {
        if (utterance.text.trim()) {
          const onset = interim?.onset ?? playbackAtOnset();
          if (!interim) prepareReply(onset, utterance.text);
          pendingInterim = {
            id: utterance.utteranceId, text: utterance.text, onset,
            pathRetryId: interim?.pathRetryId ?? pathRetryId(utterance.text, onset),
          };
          send({ type: "transcript", role: "user", text: utterance.text, final: false });
        } else if (interim) {
          interim.text = "";
        }
        return;
      }
      markSettled(utterance.utteranceId);
      if (interim) pendingInterim = undefined;
      const audio = utteranceAudio?.take();
      const context = recognitionContext;
      if (utterance.text.trim() === "") return;
      // A reconnect timeout closes the recognizer's bookkeeping, not the person's sentence.
      // Retire this id and its audio without running an approval, retry, tool or agent turn.
      if (utterance.settledBy === "session-end") {
        // An undelivered prefix cannot be subtracted from a second reading ("do not say" + "yes").
        // The next id may still be its suffix. Wait for new speech before resuming either source.
        needsSpeechStart = true;
        liveShadow.take();
        abandonLive();
        return unfinished();
      }
      liveShadow.delivered(utterance.text);
      const onset = interim?.onset ?? playbackAtOnset();
      const playbackOnly = silencePlayback(utterance.text, onset.reply);
      if (!playbackOnly && !interim?.pathRetryId && queueCue(utterance.text.trim(), utterance.at, onset)) return;
      freezePicks();
      // A revision can drop the path separator and still contain the private folder name.
      const retryId = interim?.pathRetryId && !bareStop(utterance.text) ? interim.pathRetryId : projectRetryId(utterance.text, onset.project);
      if (!playbackOnly && queueWorkChoice(utterance.text.trim(), utterance.at, onset, retryId)) return;
      if (!playbackOnly) settleScene(onset, utterance.text);
      recognitionQueue = recognitionQueue
        .then(async () => {
          let text = utterance.text.trim();
          if (!playbackOnly && context !== undefined) {
            const settled = await settleUtterance({
              utterance,
              context,
              ...(audio === undefined ? {} : { audio }),
              ...(options.utteranceRetry === undefined ? {} : { retry: options.utteranceRetry }),
            }).catch((cause: unknown) => cause instanceof VoiceInputTooLongError ? cause : undefined);
            if (settled instanceof VoiceInputTooLongError) return rejectOversizedInput();
            if (settled !== undefined) text = settledText(text, settled);
          }
          await withDiffLine(onset, text, () => dispatchSentence(text, utterance.at, playbackOnly, onset, retryId, utterance.text, undefined, utterance.revision));
        })
        .catch(dispatchFailed);
    };

    /**
     * The recognizer stopped hearing. The live transcription is the source from here on, starting with its own
     * reading of the sentence in progress, so the utterance the person was in the middle of is still answered.
     */
    const recognizerLost = (): void => {
      const lost = recognizer;
      if (lost === undefined) return;
      if (projectMode) return rejectProject();
      forgetReview();
      if (picks) return discardPicks();
      recognizer = undefined;
      utteranceAudio?.clear();
      // Losing the recognizer is not a finalization event. Its provisional words (even a bare
      // "yes") must never enter ask(). Only the independent Live reading can take over.
      const { complete, partial, discardUntilFinal } = liveShadow.takeForFallback();
      const resume = (text: string) => {
        liveText = text;
        livePlayback = { ...(pendingInterim?.onset ?? playbackAtOnset()), fromShadow: true };
        livePathRetryId = pendingInterim?.pathRetryId ?? pathRetryId(text, livePlayback);
      };
      if (complete.length > 8000 || discardUntilFinal) unfinished();
      if (complete && complete.length <= 8000) {
        resume(complete);
        askLive(now());
      }
      if (discardUntilFinal) markSettled("live:" + discardUntilFinal);
      if (partial && partial.utteranceId === liveInput?.id) resume(partial.text);
      else abandonLive();
      pendingInterim = undefined;
      void lost.stop().catch(() => undefined);
      process.stderr.write("voice: the dedicated recognizer stopped, so this session continues on the live session's transcription\n");
    };

    /**
     * Record the session once.
     *
     * Guarded by a flag rather than by the socket's state, because both a polite end and a dropped
     * connection can reach here and a session recorded twice is worse than one not recorded.
     */
    const record = (): number => {
      if (recorded || !authenticated) return 0;
      recorded = true;
      // Ending before an agreed subset cancels the whole request, including unbound transcript fragments.
      // Local project lookups already stored accepted turns. Never persist an unbound fragment.
      if (projectMode) return answeredMessages;
      if (conversationId === undefined || pickContextCurrent) return 0;
      if (!livePathRetryId && liveText.trim() !== "") keepUnanswered(liveText.trim(), livePlayback);
      // A recognizer hypothesis that never became final is still something the person said, kept in its canonical
      // spelling like every other utterance.
      if (pendingInterim?.text.trim() && !pendingInterim.pathRetryId) {
        const leftover = canonicalWithoutRetry(pendingInterim.text, `${sessionId}:leftover`, now(), recognizer ?? liveSource());
        keepUnanswered(leftover, pendingInterim.onset);
        // Said so a kept sentence can be told apart from a finalized one. Never the words.
        process.stderr.write("voice: a hypothesis that never became final was kept in the conversation without acting on it\n");
      }
      pendingInterim = undefined;
      // With an agent in the path every answered utterance is already a message in the conversation,
      // written while it was being said. What the agent wrote is reported as it is, and whatever is
      // left over is what never became a message - a sentence the agent could not answer, or one that
      // arrived while no answer was possible. That is the floor this session must not fall through:
      // leaving it out once made a broken answer path look like a session where nobody spoke.
      if (options.answer !== undefined) {
        // Only the user's side can be a leftover here. The live model's own words are its reading of the
        // reply the agent already wrote, so keeping them would store the same answer twice - which is
        // exactly the duplicate that appeared when this fallback was added.
        if (userText.trim() === "") return answeredMessages;
        const leftover = recordVoiceTranscript(options.services.conductor, {
          conversationId,
          userText,
          assistantText: "",
          at: now(),
        });
        return answeredMessages + leftover.length;
      }
      if (userText.trim() === "" && assistantText.trim() === "") return 0;

      const messages = recordVoiceTranscript(options.services.conductor, {
        conversationId,
        userText,
        assistantText,
        at: now(),
      });
      return answeredMessages + messages.length;
    };

    /**
     * Send one finished utterance to the agent, then read its answer back.
     *
     * The utterance is taken from the accumulated fragments, because the adapter closes an utterance
     * with an empty final fragment rather than repeating the text in it.
     */
    const staleWidget = (say: (text: string) => void): void => {
      const message = locale() === "en"
        ? "The widget or selection changed. I didn't run the action. Select it again and repeat your request."
        : "Tiện ích hoặc vùng chọn đã thay đổi. Tui chưa thực hiện thao tác. Hãy chọn lại rồi nói lại yêu cầu.";
      send({ type: "transcript", role: "assistant", text: message, final: true });
      say(message);
    };

    /**
     * Run a widget action and report what came of it.
     *
     * One place, shared by the sentence that needs no confirmation and the one that does, so a confirmed action cannot
     * end up on a different route than an unconfirmed one.
     */
    const runWidgetAction = ({ action, target }: WidgetPress, say: (text: string) => void): void => {
      const run = options.widgetAction;
      const runIn = conversationId;
      if (run === undefined || runIn === undefined) return;
      answerQueue = answerQueue
        .then(async () => {
          if (!currentSession()) return;
          if (!stillFocused(target)) return staleWidget(say);
          const outcome = await run({
            conversationId: runIn,
            action,
            focused: target.view,
            ...frameSink(),
          });
          // The page is told what changed rather than that something changed: it updates the same state a click
          // updates, and it can only do that from the node's own account of the revision it landed on.
          send({
            type: "widget-action-result",
            ok: outcome.ok,
            say: outcome.say,
            ...(outcome.ok ? { instanceId: outcome.instanceId, revision: outcome.revision } : {}),
          });
          // The press placed an approval card, or found one waiting: the next sentence answers it, through the same
          // decision a click on the card makes, exactly as for a card an agent's turn placed. The press itself never
          // approves anything; only the person's next words can.
          if (outcome.ok && outcome.pendingInteraction !== undefined) waiting = outcome.pendingInteraction;
          send({ type: "transcript", role: "assistant", text: outcome.say, final: true });
          say(outcome.say);
        })
        .catch(() => {
          // The runner answers its own failures in the person's language; this is the last resort for one that threw
          // anyway. The session goes on, and the person hears that it failed rather than nothing at all.
          // The frame names the failure without its internals (a storage message, say).
          const failed =
            locale() === "en"
              ? "I could not handle that action because of an error on this machine. Check the conversation before trying again."
              : "Tui không xử lý được hành động đó vì một lỗi trên máy này. Bạn kiểm tra cuộc trò chuyện trước khi thử lại nhé.";
          send({ type: "error", code: "VOICE_WIDGET_ACTION_FAILED", message: failed });
          send({ type: "transcript", role: "assistant", text: failed, final: true });
          say(failed);
        });
    };

    const ask = (text: string, at: Instant, onset: Onset, retryId?: string, heard?: { text: string; revision: number }): void => {
      const { epoch } = onset;
      const turn = sentence;
      const say = speakerFor(turn, epoch);
      const previous = previousImages;
      previousImages = undefined;
      const askIn = conversationId;
      const vocabulary = recognitionContext;
      const answer = options.answer;
      // Only a sentence and a conversation are required to get this far. Whether an agent is wired is checked
      // further down, at the point that needs one: the command channel has nothing to do with the model, and a
      // node with no agent can still open Settings or resize its own window when asked out loud.
      if (text === "") return;
      if (askIn === undefined) {
        /*
         * Said, not swallowed.
         *
         * A session with no conversation has nowhere to put a sentence: the agent answers inside a conversation, and
         * without one the words were transcribed and then dropped. The person heard nothing at all - no reply, no
         * error, and a surface that read "listening" - which is what gets reported as "voice does not work".
         * Measured on this path: the same audio with a conversation bound produced the agent's answer and 468 KB of
         * speech back; without one it produced neither.
         */
        const unbound =
          "Cuộc nói chuyện này chưa gắn với hội thoại nào, nên tui không có chỗ để trả lời. Bạn bấm nói lại khi đang ở trong hội thoại giúp tui nhé.";
        send({ type: "transcript", role: "assistant", text: unbound, final: true });
        say(unbound);
        return;
      }

      // Recognition can split one request across finals. Tighten this session's running and
      // queued answers immediately, even if the next answer must wait for the first to finish.
      const forbidden = forbidsCommands(text);
      if (forbidden) for (const limit of outstandingAnswers) limit.forbidden = true;
      const staleCorrection = () => {
        if (!currentSession()) return;
        const said = locale() === "en"
          ? "The conversation changed. I skipped that correction. Ask me to find the project again."
          : "Cuộc trò chuyện đã thay đổi. Tui đã bỏ qua lời đính chính. Hãy yêu cầu tìm lại dự án.";
        send({ type: "transcript", role: "assistant", text: said, final: true });
        say(said);
      };
      // A verified lookup expects no bare answer. Classify the whole sentence against
      // the original result so a path-led new request is independent of a late reply.
      const correctionId = projectRetryId(text, onset.project);
      const independentOfLookup = onset.project?.explicitOnly && !correctionId;
      if (onset.project && independentOfLookup && retryId) {
        // Recognition may have dropped the correction cue, leaving only the private
        // path or a bare name. Never pass that fragment on as a fresh request.
        if (projectRetryId(text, { ...onset.project, explicitOnly: false })) return staleCorrection();
      } else if (retryId && retryId !== projectRetryId()) return staleCorrection();
      if (correctionId && (correctionId !== onset.project?.messageId || correctionId !== projectRetryId())) {
        return staleCorrection();
      }
      if (checkingSymbol) {
        checkingSymbol.controller.abort();
        const english = locale() === "en";
        // Aborting the check cannot recall a task that Pi already received.
        const notice = checkingSymbol.kind === "edit"
          ? english
            ? "I skipped the new request. Check the conversation to see if Pi's edit was queued. If it wasn't, choose the code name again and retry."
            : "Đã bỏ qua yêu cầu mới. Hãy xem trong cuộc trò chuyện yêu cầu Pi sửa tệp đã được xếp hàng chưa. Nếu chưa, hãy chọn lại tên mã rồi thử lại."
          : projectMode ? voiceProjectRetry(english) : english
            ? "Stopped checking the name. Repeat the request to start again."
            : "Đã dừng tra tên. Hãy nói lại yêu cầu để bắt đầu lại.";
        send({ type: "transcript", role: "assistant", text: notice, final: true });
        say(notice);
        return;
      }

      // A sentence said while something is pending is an answer, not a new request for the agent. The question need
      // not have been asked here: what is pending belongs to the conversation, so a card a click asked is answerable
      // by a sentence and a card this session asked is answerable by a click.
      // An approval this session remembers may have been decided by a click, or expired, since it was asked: then it no
      // longer waits, and the sentence is not an answer to it but whatever it is on its own.
      if (waiting?.kind === "approval" && options.approvalWaits?.(waiting.approvalId) === false) waiting = undefined;
      if (waiting?.kind === "question" && options.pendingFor) {
        const current = options.pendingFor(askIn);
        if (current?.kind !== "question" || current.questionId !== waiting.questionId) waiting = undefined;
      }
      const pending = waiting ?? options.pendingFor?.(askIn);
      // Plain words like “the second picture” are about the open preview, unless a question is waiting for its answer.
      const shown = pending || waitingWidget || waitingIntent ? undefined : review?.count;
      const reviewIntent = websiteReviewIntent(text, shown);
      const editIntent = websiteShotEditIntent(text, shown);
      // This microphone can only check the chip once and answer the resulting spelling card.
      // It never becomes a general-purpose microphone, even after a split transcript or a click.
      const opening = projectOpening;
      if (projectMode) {
        projectOpening = undefined;
        if (reviewIntent || editIntent || waitingWidget || waitingIntent || (opening
          ? pending || !opening.current()
          : waiting?.kind !== "question" || !waiting.questionId.startsWith(SYMBOL_QUESTION) || !options.answerQuestion)) {
          return rejectProject();
        }
      }
      if ((!reviewIntent && !editIntent) || reviewIntent === "clarify" || editIntent === "clarify" ||
        pending || waitingWidget || waitingIntent) forgetReview();
      // Preview edits stay on this page. Even an unavailable edit cannot answer a question,
      // consume selected files, run an app command or turn into an agent request.
      if (editIntent) {
        if (pickContextCurrent) return discardPicks();
        answerQueue = answerQueue.then(async () => {
          const said = await editReview(editIntent, epoch).finally(forgetReview);
          if (!currentSession()) return;
          send({ type: "transcript", role: "assistant", text: said, final: true });
          say(said);
        }).catch(dispatchFailed);
        return;
      }
      // A delayed transcript or a page's playback report cannot decide a pending question.
      if ((pending || waitingWidget || waitingIntent) && bareStop(text)) {
        // Playback interruptions were consumed at speech onset. An idle card must stay unanswered.
        // A newer card may now be visible, but Stop applies to this conversation’s entire queue.
        if ([...queuedAnswers].some((signal) => !signal.aborted)) {
          stopTurnOnNode(options.services, { conversationId: askIn, source: "voice" });
        }
        return;
      }
      const staleWorkChoice = () => {
        const said = locale() === "en"
          ? "I skipped that choice. Check the current list and choose one number."
          : "Tui đã bỏ qua lựa chọn đó. Hãy xem danh sách hiện tại và chọn một số.";
        send({ type: "transcript", role: "assistant", text: said, final: true });
        say(said);
      };
      if (onset.ambiguousStart && (pending || waitingWidget || waitingIntent)) {
        const said = locale() === "en"
          ? "I couldn't tell when that answer started, so I skipped it. Try again after the question. If this continues, restart voice."
          : "Tui không xác định được lúc bạn bắt đầu trả lời nên đã bỏ qua câu đó. Hãy chờ hỏi xong rồi trả lời lại. Nếu vẫn gặp lỗi, hãy bắt đầu nói chuyện lại.";
        send({ type: "transcript", role: "assistant", text: said, final: true });
        say(said);
        return;
      }
      if (onset.workQuestionId !== workId(pending)) return staleWorkChoice();
      if (options.decideApproval && onset.approval !== approvalKey(pending)) return unfinished();
      const questionId = options.answerQuestion && pending?.kind === "question" ? pending.questionId : undefined;
      const staleQuestion = () => {
        if (!currentSession()) return;
        const said = locale() === "en"
          ? "The question changed while you were speaking. I skipped that answer. Check the current question and answer again."
          : "Câu hỏi đã thay đổi khi bạn đang nói. Tui đã bỏ qua câu trả lời đó. Hãy kiểm tra câu hỏi hiện tại và trả lời lại.";
        send({ type: "transcript", role: "assistant", text: said, final: true });
        say(said);
      };
      // A Stop command in silence still belongs to the current conversation if a card
      // closed mid-sentence. Playback Stop and Stop on a waiting card were handled above.
      if (onset.intent !== waitingIntent || onset.widget !== waitingWidget || onset.questionId !== questionId) {
        const command = matchAppIntent(text);
        if (pending || waitingIntent || waitingWidget || command?.kind !== "intent" || command.intent.kind !== "turn.stop") {
          return staleQuestion();
        }
      }
      if (pending !== undefined && pending.kind === "approval" && options.decideApproval !== undefined) {
        const decide = options.decideApproval;
        const decision = interpretDecision(text);
        if (decision === undefined) {
          // One more try, in the same words. The operation is going to run on the machine, so a sentence that could
          // have meant anything does not decide it - and this says which two words would, because a person who just
          // said something reasonable should not have to guess why it was not understood.
          const again = askAgain();
          send({ type: "transcript", role: "assistant", text: again, final: true });
          say(again);
          return;
        }

        const sessionApproval = waiting === pending;
        waiting = undefined;
        answerQueue = answerQueue.then(async () => {
          if (options.approvalWaits?.(pending.approvalId) === false ||
            (!sessionApproval && onset.approval !== approvalKey(options.pendingFor?.(askIn)))) return unfinished();
          const decided = await decide({
            conversationId: askIn,
            approvalId: pending.approvalId,
            decision,
            digest: pending.digest,
            ...frameSink(),
          });
          // What the decision came to, as the node reports it: for a widget action, whether the widget did it and what it
          // answered. Never "running it now", which would be said before anyone knows.
          const said = decided.ok
            ? decided.message.trim() !== ""
              ? decided.message
              : spokenApprovalDecided(decision, locale())
            : locale() === "en"
              ? `Could not do it: ${decided.message}`
              : `Không thực hiện được: ${decided.message}`;
          send({ type: "transcript", role: "assistant", text: said, final: true });
          say(said);
        });
        return;
      }

      /*
       * A question, read against its own options.
       *
       * `answerFromUtterance` can only produce an answer the card offered, which is what lets the same route serve
       * a click and a sentence without being lenient about either. When the words do not fit, the question is asked
       * again with its options named: a question asked twice is recoverable, a misheard choice is not.
       */
      /*
       * A sentence said while the application is waiting to confirm a command answers that question.
       *
       * This sits after the approval branch on purpose: an operation that is about to run on the machine is the
       * more dangerous of the two questions waiting, so it is answered first and a sentence cannot decide both.
       * Only recognised words decide anything, and the confirmation is sent to the node, which spends the token -
       * so the executable decision comes back from the node rather than being assembled here.
       */
      const pendingIntent = waitingIntent;
      const confirmIntent = options.confirmAppIntent;
      if (pendingIntent !== undefined && confirmIntent !== undefined) {
        const decision = interpretDecision(text);
        if (decision === undefined) {
          const again = askAgain();
          send({ type: "transcript", role: "assistant", text: again, final: true });
          say(again);
          return;
        }

        waitingIntent = undefined;
        answerQueue = answerQueue.then(() => {
          const decided = confirmIntent({ token: pendingIntent, decision });
          send({ type: "app-intent", decision: decided });
          const said = decided.kind === "refused" ? decided.say : decided.readBack;
          send({ type: "transcript", role: "assistant", text: said, final: true });
          say(said);
          return Promise.resolve();
        });
        return;
      }

      /*
       * A sentence said while a widget action is waiting for a yes.
       *
       * The same rule as the other two questions: only recognised words decide anything, and anything else asks again
       * rather than being taken as agreement.
       */
      const pendingWidget = waitingWidget;
      if (pendingWidget !== undefined) {
        const decision = interpretDecision(text);
        if (decision === undefined) {
          const again = askAgain();
          send({ type: "transcript", role: "assistant", text: again, final: true });
          say(again);
          return;
        }
        waitingWidget = undefined;
        if (decision === "denied") {
          const said = locale() === "en" ? "Skipped. Nothing was run." : "Đã bỏ qua hành động đó.";
          send({ type: "transcript", role: "assistant", text: said, final: true });
          say(said);
          return;
        }
        if (onset.ambiguousFocus || !isDeepStrictEqual(pendingWidget.target, onset.focus)) return staleWidget(say);
        runWidgetAction(pendingWidget, say);
        return;
      }

      /*
       * A question, read against its own options.
       *
       * `answerFromUtterance` can only produce an answer the card offered, which is what lets the same route serve
       * a click and a sentence without being lenient about either. When the words do not fit, the question is asked
       * again with its options named: a question asked twice is recoverable, a misheard choice is not.
       */
      if (pending !== undefined && pending.kind === "question" && options.answerQuestion !== undefined) {
        const record = options.answerQuestion;
        const symbolChoice = pending.questionId.startsWith(SYMBOL_QUESTION);
        const workChoice = pending.questionId.startsWith(WORK_QUESTION);
        const readmeChoice = pending.questionId.startsWith(README_QUESTION);
        const numbered = symbolChoice || workChoice;
        const cancel = (numbered || readmeChoice) && /^(?:cancel|skip|bỏ qua|hủy|huỷ)(?: câu hỏi)?[.!?]?$/iu.test(text.trim().normalize());
        const byName = workChoice && spokenWorkName(text) !== undefined;
        const answer: ReturnType<typeof answerFromUtterance> = cancel ? {} : byName ? { text } : readmeChoice ? readmeAnswerOf(pending.options, text) : numbered ? (workChoice ? spokenWorkNumber : spokenSymbolAnswer)(pending.options, text) : answerFromUtterance(
          { questionType: pending.questionType, options: pending.options, allowOther: pending.allowOther },
          text,
        );
        if (answer === undefined) {
          const english = locale() === "en";
          const choices = pending.options.map((option) => option.label).join(", ");
          const named = pending.options.length === 0 ? "" : english ? ` It could be: ${choices}.` : ` Có thể là: ${choices}.`;
          const prompt = workChoice || readmeChoice || pending.questionId.startsWith(PROJECT_LOOKUP_QUESTION) ? pending.voicePrompt : pending.prompt + named;
          const again = english
            ? `I could not match that to the question. ${prompt}`
            : `Tui chưa khớp được câu trả lời với câu hỏi. ${prompt}`;
          send({ type: "transcript", role: "assistant", text: again, final: true });
          say(symbolChoice ? symbolSpeech(pending.options, english) : again);
          return;
        }

        if (!workChoice) waiting = undefined;
        const check = symbolChoice && !cancel ? new AbortController() : undefined;
        checkingSymbol = check ? { controller: check, kind: "lookup" } : undefined;
        // A card can open in chat while the microphone is still waiting for an earlier reply.
        // Stop reaches the queued answer here, then the model's own turn once record takes over.
        const queuedId = workChoice || pending.questionId.startsWith(PROJECT_LOOKUP_QUESTION) ? "spoken-answer:" + randomUUID() : undefined;
        const queued = queuedId ? beginActionRun({ invocationId: queuedId, conversationId: askIn }) : undefined;
        if (queuedId && !queued) return;
        if (queued) queuedAnswers.add(queued.signal);
        const releaseQueue = () => {
          if (queuedId && queued && queuedAnswers.delete(queued.signal)) endActionRun(queuedId);
        };
        answerQueue = queueModelAnswer(forbidden, async (commandLimit) => {
          releaseQueue();
          if (queued && (queued.signal.aborted || !currentSession())) return;
          if (workChoice) {
            // A correction during the wait invalidates both utterances. Neither can choose a job.
            if (muted || epoch !== inputEpoch || epoch <= workAnswerThrough || currentWorkId() !== pending.questionId) {
              if (epoch === inputEpoch && !muted) staleWorkChoice();
              return;
            }
            waiting = undefined;
          } else if (options.pendingFor && promptsNow().questionId !== pending.questionId) {
            // Another turn can replace the card while this answer waits behind it.
            return staleQuestion();
          }
          const recorded = await record({
            conversationId: askIn,
            commandLimit,
            questionId: pending.questionId,
            ...(cancel ? { cancel: true } : {}),
            ...(check ? { symbolSignal: check.signal } : {}),
            onAppIntent: (decision) => send({ type: "app-intent", decision }),
            ...(answer.text === undefined ? {} : { text: answer.text }),
            ...(answer.optionIds === undefined ? {} : { optionIds: answer.optionIds }),
            ...(answer.confirmed === undefined ? {} : { confirmed: answer.confirmed }),
          });
          if (check?.signal.aborted) return;
          if (recorded.lookup) {
            answeredMessages += recorded.lookup.recordedMessages;
            waiting = recorded.lookup.question;
            if (!recorded.message) return;
          }
          const said = workChoice || ((symbolChoice || readmeChoice || recorded.lookup) && recorded.ok) ? recorded.message : recorded.ok
            ? locale() === "en"
              ? "I recorded your answer."
              : "Đã ghi câu trả lời của bạn."
            : locale() === "en"
              ? `Could not record the answer: ${recorded.message}`
              : `Không ghi được câu trả lời: ${recorded.message}`;
          send({ type: "transcript", role: "assistant", text: said, final: true });
          const number = pending.options.findIndex((option) => option.id === answer.optionIds?.[0]) + 1;
          // Choosing a name for an agent starts it, and what it started is what is said.
          say(symbolChoice && recorded.ok && !cancel && !pending.questionId.startsWith(AGENT_SYMBOL_QUESTION)
            ? locale() === "en" ? `Selected number ${number}. No work started.` : `Đã chọn số ${number}. Chưa chạy tác vụ.`
            : said);
        }).finally(() => {
          releaseQueue();
          if (workChoice) workAnswerThrough = inputEpoch;
          if (check) checkingSymbol = undefined;
        }).catch(dispatchFailed);
        return;
      }

      /*
       * A spoken command to the application.
       *
       * Checked before the agent sees the sentence, because "mở settings" is not a question to answer. A refusal
       * is spoken and nothing happens, which is the issue's rule about not guessing at a command; `none` leaves the
       * sentence to the agent exactly as before.
       */
      // Explicit file picks and screenshot reviews are different targets. Neither can become
      // an app command or a focused widget action, even when the selected target is unavailable.
      if (reviewIntent && pickContextCurrent) return discardPicks();
      const symbolCollisions = vocabulary && !pickContextCurrent && !reviewIntent && isSymbolEdit(text)
        ? spokenSymbolCollisions(text, vocabulary) : [];
      const symbolEdit = projectMode ? undefined : symbolEditAttempt(options.services.conductor, askIn, text);
      // What the sentence points at, by what was on the screen when it began. A canvas action goes on like a spoken
      // command, and anything else reaches the agent with exactly those things beside it.
      const spoken = onset.spoken;
      // A line of an open diff was pointed at by hand, so it comes before anything read off the screen.
      const onLine = onset.line && !projectMode && !reviewIntent && (!pickContextCurrent || onset.line.state === "files" || onset.line.state === "closed")
        ? options.diffLine?.meant({ conversationId: askIn, text, check: onset.line }) : undefined;
      // Files picked while speaking are not sent with a change to a line: nothing is done and they stay in the composer.
      if (pickContextCurrent && onLine?.kind === "say") return discardPicks(onLine.say);
      const meant = onLine ?? (!spoken || symbolEdit || projectMode || pickContextCurrent || reviewIntent || symbolCollisions.length
        ? undefined : options.meantBySentence?.({ conversationId: askIn, text, evidence: spoken.evidence, captures: spoken.captures, candidates: spoken.candidates }));
      if (spoken && meant) turnScene?.show(spoken.moment.turn, meant.kind === "none" ? { state: "none", targets: [] } : meant.marks);
      if (meant?.kind === "say" || meant?.kind === "intent") {
        if (meant.kind === "intent") send({ type: "app-intent", decision: meant.decision });
        const said = meant.kind === "intent" ? meant.decision.readBack : meant.say;
        send({ type: "transcript", role: "assistant", text: said, final: true });
        say(said);
        return;
      }
      // Pictures that were asked about and have now been chosen go with this sentence like files that were picked for it.
      if (meant?.kind === "data" && meant.pictures) selection = { refs: meant.pictures, expiresAt: Date.parse(now()) + 120_000 };
      const pointed = meant?.kind === "data" ? { note: meant.note, data: meant.dataAtStart, things: meant.pointedAt } : undefined;
      const resolveIntent = pointed || symbolEdit || projectMode || pickContextCurrent || reviewIntent || symbolCollisions.length ? undefined : options.resolveAppIntent;
      if (resolveIntent !== undefined) {
        const resolved = resolveIntent({ text, conversationId: askIn, openMiniApp, trayItems: tray.items });
        if (resolved.kind !== "none") {
          if (resolved.kind === "needs-confirmation") waitingIntent = resolved.confirmationToken;
          // The decision is sent as its own frame so the page can act on the one member that is executable, and the
          // transcript carries the sentence so the timeline reads like a conversation.
          send({ type: "app-intent", decision: resolved });
          const said = resolved.kind === "refused" ? resolved.say : resolved.readBack;
          send({ type: "transcript", role: "assistant", text: said, final: true });
          say(said);
          return;
        }
      }

      /*
       * A spoken command about the widget that is open.
       *
       * After the questions that may be waiting, because a sentence said while one is waiting is an answer to it. The
       * action is resolved by the shared resolver: a sentence selects among the actions the focused instance offers,
       * and the binding id comes from that view rather than from the words. An unmatched sentence is the agent's, like
       * any sentence that is not a command: one Clark answers it whether a widget is open or not. When the widget that
       * was focused as it was said offers actions Clark can perform on a page that can reach its frame, the turn is given
       * those actions as data — read when the turn starts, so a widget closed or unfocused while it waited is not
       * described as on screen. No host heuristic guesses which action was meant, and the agent can only perform one
       * through the typed tool path. A withdrawn or ambiguous press ends here, even with an agent wired.
       */
      let focusedAtSentence: WidgetTarget | undefined;
      let widgetReceipt = false;
      const stopWork = isWorkStopRequest(text);
      if (!symbolEdit && !projectMode && !pickContextCurrent && !reviewIntent && !symbolCollisions.length && options.widgetAction !== undefined) {
        const target = onset.focus;
        const resolved = resolveVoiceWidgetAction({ utterance: text, focused: target?.view, locale: locale() });
        // “Please stop timer” can name an offered action. Only an unmatched job stop
        // uses the job's own target checks independently of changes to the widget.
        if ((resolved.ok || !stopWork) && (onset.ambiguousFocus || !stillFocused(target))) return staleWidget(say);
        if (resolved.ok) {
          if (!target) return staleWidget(say);
          const press = { action: resolved.action, target };
          if (resolved.action.requiresApproval) {
            // Asked before anything runs. A widget says which of its actions need a person, and a spoken sentence is
            // not a person deciding.
            waitingWidget = press;
            const question = describeVoiceWidgetAction(resolved.action, locale());
            send({ type: "transcript", role: "assistant", text: question, final: true });
            say(question);
            return;
          }
          runWidgetAction(press, say);
          return;
        }
        // Never let the model turn a withdrawn or ambiguous press back into a tool call.
        if (resolved.reason !== undefined || answer === undefined) {
          send({ type: "transcript", role: "assistant", text: resolved.say, final: true });
          say(resolved.say);
          return;
        }
        if (resolved.focused && !stopWork) focusedAtSentence = target;
        // "Cancel" can refer to an item in the open widget. Acknowledge hearing it only when
        // no job could be targeted. Keep the normal stop guards and the same routing below.
        widgetReceipt = stopWork && target !== undefined && !onset.ambiguousFocus && onset.jobs === NO_JOBS &&
          !asksWhichWork(text) && workRevision(askIn) === onset.jobs && stillFocused(target);
      }
      const focusedWidgetContext = options.focusedWidgetContext;
      // The focused widget's offered actions, read when the turn starts: only while the same widget is still focused,
      // on a session that is still open, and only for a page that can hand a perform to its frame.
      const widgetTarget = focusedAtSentence && {
        instanceId: focusedAtSentence.view.instanceId,
        current: () => performsWidgets && currentSession() && stillFocused(focusedAtSentence),
      };
      const widgetContext = widgetTarget && focusedWidgetContext
        ? () => widgetTarget.current()
          ? focusedWidgetContext({ conversationId: askIn, instanceId: widgetTarget.instanceId })
          : undefined
        : undefined;

      // The agent path needs an agent. This is the only branch that does, so the check lives here.
      if (answer === undefined) return;

      // Reserve before queuing. Two closely spaced finals must never send the same selection twice.
      const destination = !selection && previous ? correctionTarget(options.services, text, previous) : undefined;
      const correction = destination ? previous : undefined;
      const reserved = reviewIntent ? undefined : selection ?? correction;
      const checkPicks = pickContextCurrent;
      pickContextCurrent = undefined;
      if (!reviewIntent) {
        tray.take(selection?.refs.map((ref) => ref.attachmentId) ?? []);
        selection = undefined;
      }
      let accepted = false;
      let originalId: string | undefined;
      const rejectSelection = (): void => {
        selectionFailed = true;
        closing = true;
        const unavailable = locale() === "en"
          ? "The previous images can no longer be reused. Check the earlier request before selecting them again."
          : "Không thể dùng lại các ảnh vừa chọn. Hãy kiểm tra yêu cầu trước rồi chọn lại ảnh.";
        send({ type: "error", code: "VOICE_ATTACHMENTS_UNAVAILABLE", message: correction ? unavailable : selectionError() });
        ws.close(CLOSE_POLICY, "VOICE_ATTACHMENTS_UNAVAILABLE");
      };
      // A file edit can wait behind another answer. Stop and closing the mic must reach it while queued.
      const editRun = symbolEdit ? "spoken-edit:" + randomUUID() : undefined;
      const check = editRun ? beginActionRun({ invocationId: editRun, conversationId: askIn })
        : opening || (symbolCollisions.length && !reserved) ? new AbortController() : undefined;
      if (editRun && !check) return;
      checkingSymbol = check ? { controller: check, kind: editRun ? "edit" : "lookup" } : undefined;
      const workRun = stopWork ? "spoken-work:" + randomUUID() : undefined;
      const stopRequest = workRun ? beginActionRun({ invocationId: workRun, conversationId: askIn }) : undefined;
      if (workRun && !stopRequest) return;
      const websiteTarget = !reserved && !reviewIntent && !opening && !widgetTarget && !check && !stopWork &&
        !correctionId && !independentOfLookup && !forbidden && websiteDestination(text);
      // The next utterance can arrive before the conductor starts this request.
      // Install the revision before acknowledging it, not after a busy model drains.
      const split = onset.interruptedSite;
      const interrupted = split && (split.next?.epoch ?? split.epoch) === inputEpoch;
      if (websiteTarget && (!currentSession() || muted || (epoch !== inputEpoch && !interrupted) ||
          turn !== sentence || onset.fromShadow || onset.ambiguousStart)) return unfinished();
      const site: Navigation | undefined = websiteTarget ? {
        request: new VoiceWebsiteRequest(text, websiteTarget), current: unchangedConversation(askIn), corrections: [],
      } : undefined;
      if (site) {
        navigation = site;
        if (interrupted) {
          holdNavigation(site);
          navigationAtActivity = site;
        }
      }
      // A sentence queued behind an earlier request still deserves immediate
      // feedback. Never wait for Pi, or replay a receipt when the queue drains.
      if (options.acknowledgeRequests && !bareStop(text) && (!stopWork || (widgetReceipt && !reserved))) acknowledge(onset, turn);
      answerQueue = queueModelAnswer(
        forbidden,
        async (commandLimit) => {
          if (selectionFailed || (symbolEdit && (check?.signal.aborted || !currentSession()))) return;
          if (opening && (!opening.current() || !await reviewExchange({
            type: "check-voice-project", requestId: randomUUID(), revision: opening.revision,
          }) || !opening.current() || check?.signal.aborted || !currentSession())) return rejectProject();
          // A review request without a current preview goes to the host's clarification path. An echo
          // can invalidate the original binding, never supply a replacement.
          let websiteReview: WebsiteReview | undefined;
          if (reviewIntent) {
            if (review?.binding && reviewCurrent() &&
              await reviewExchange({ type: "freeze-website-review", requestId: randomUUID() }) && reviewCurrent()) {
              websiteReview = review.binding;
            }
            forgetReview();
            if (closing || ws.readyState !== ws.OPEN) return;
          }
          if (reserved !== undefined) {
            const ids = reserved.refs.map((ref) => ref.attachmentId);
            const current = (): boolean => {
              if (closing || ws.readyState !== ws.OPEN || Date.parse(now()) >= reserved.expiresAt) return false;
              if (checkPicks && !checkPicks()) return false;
              // Another client can reopen a question without sending a new user message during the file read.
              if (correction && (waiting || waitingWidget || waitingIntent || options.pendingFor?.(askIn) ||
                hasPendingApproval(options.services, askIn, now()) ||
                !mayRepeatImages(options.services, askIn, correction) ||
                correctionTarget(options.services, text, correction) !== destination)) return false;
              const resolved = selectedRefs(askIn, ids);
              return resolved.ok && isDeepStrictEqual(resolved.refs, reserved.refs);
            };
            // Recheck both sides of asynchronous I/O. A revoked file must never fall through as a text-only turn.
            if (!current() || !await attachmentBytesMatch(options.services.runtime.dataDir, reserved.refs, selectionLifetime.signal) || !current()) {
              if (closing || ws.readyState !== ws.OPEN) {
                selectionFailed = true;
                return;
              }
              rejectSelection();
              return;
            }
          }
          // Recheck immediately before the host accepts the words. The same question can have
          // several rejected attempts; a different retry must not inherit this answer.
          if (correctionId && (!currentSession() || projectRetryId(text) !== correctionId)) return staleCorrection();
          // A replacement can have the same name as a job that finished while this sentence waited.
          if (stopRequest && (stopRequest.signal.aborted || !currentSession() || muted || epoch !== inputEpoch)) return;
          if (stopRequest && onset.jobs !== workRevision(askIn)) {
            const changed = locale() === "en"
              ? "The job list changed. No stop was requested. Check which jobs are still running."
              : "Danh sách việc đã thay đổi. Chưa gửi yêu cầu dừng. Hãy kiểm tra những việc còn chạy.";
            send({ type: "transcript", role: "assistant", text: changed, final: true });
            say(changed);
            return;
          }
          // Accumulate here so the voice surface never needs to merge overlapping updates.
          let draft = "";
          const openingSite = site?.request;
          if (openingSite && (!currentSession() || muted || openingSite.current().signal.aborted)) return;
          const answerInput: Parameters<typeof answer>[0] = {
            conversationId: askIn,
            ...(independentOfLookup ? { independentOfLookup: true as const } : {}),
            ...(check ? { symbolCollisions, symbolSignal: symbolEdit
              ? AbortSignal.any([check.signal, selectionLifetime.signal]) : check.signal } : {}),
            ...(opening ? { voiceProject: opening.pinned } : {}),
            ...(symbolEdit ? { symbolEdit } : {}),
            text,
            at,
            commandLimit,
            ...(websiteReview ? { websiteReview } : {}),
            ...(reserved === undefined ? {} : {
              attachmentRefs: reserved.refs,
              onAttachmentsUsed: (attachmentIds: string[], messageId: string) => {
                if (accepted) return;
                accepted = true;
                if (correction) return;
                originalId = messageId;
                tray.used(attachmentIds);
                send({ type: "attachments-used", attachmentIds });
              },
            }),
            ...(openingSite && { voiceRevision: openingSite.current }),
            ...(heard && { heard }),
            ...(openingSite && !madeOnThisComputer(options.services.exposure, {
              remoteAddress: request.socket.remoteAddress, headers: request.headers,
            }) ? { elsewhere: true as const } : {}),
            ...((reportsProgress || openingSite) && {
              onProgress: (frame: VoiceProgress) => {
                if (!currentSession() || frame.conversationId !== askIn) return;
                if (reportsProgress) send(frame);
                if (site && frame.event.type === "begin") {
                  site.turnId = frame.turnId;
                  recordCorrections(site, askIn);
                  acknowledge(onset, turn);
                }
              },
            }),
            onText: (textSoFar) => {
              draft = textSoFar;
              if (draft.trim() === "") return;
              send({ type: "transcript", role: "assistant", text: draft, final: false });
            },
            // Reuses the same wire frame a deterministic spoken app-command already sends, so the browser
            // needs no new handler to run a `control_app` decision through `runAppIntent`.
            onAppIntent: (decision) => send({ type: "app-intent", decision }),
            // Only to a page that said it can hand one to a frame and report back: any other surface is sent none, and
            // the node learns at once that nobody can ask a frame rather than waiting on a report that cannot come.
            ...frameSink(),
            ...(widgetContext === undefined ? {} : { widgetContext }),
            ...(pointed && { pointed }),
            ...(widgetTarget && { widgetTarget }),
          };
          // Keep the original single await. A chained cleanup promise would let
          // a later final overtake speech selection for the preceding answer.
          const result = await answer(answerInput);
          if (reserved !== undefined && !accepted) {
            rejectSelection();
            return;
          }
          if (result === undefined || check?.signal.aborted) return;
          // A late reply must never re-arm an older selection after a newer request or Stop.
          if (reserved && originalId && turn === requestTurn && !closing && !result.pendingInteraction &&
            reserved.refs.every((ref) => ref.mime === "image/png")) {
            previousImages = { ...reserved, messageId: originalId, text };
          }
          answeredMessages += result.recordedMessages;
          const reply = openingSite?.refused ? (locale() === "en"
            ? "I couldn't verify the corrected destination. I didn't open it. Please say the full website address."
            : "Tui chưa xác minh được trang mới nên chưa mở. Bạn đọc đầy đủ tên miền nhé.") : result.reply.trim();
          // Preserve the stored text even when playback fails. A prompt takes
          // priority over the summary, including when there is no summary.
          if (reply) send({ type: "transcript", role: "assistant", text: reply, final: true });

          // A proposed command waits for a person. Asked here, in the same turn that produced it, because the
          // card is otherwise a click the voice mode cannot offer.
          let proposed = result.pendingInteraction;
          if (proposed?.kind === "question" && options.pendingFor) {
            // Several cards can be created in one turn. Read the same one a reply will answer.
            const latest = options.pendingFor(askIn);
            proposed = latest?.kind === "question" ? latest : undefined;
          }
          if (proposed !== undefined) {
            waiting = proposed;
            // Read from the card's own wording, so what is heard is what is on screen: an approval keeps its
            // yes-or-no phrasing, and a question is read through the host-generated voice prompt.
            const question =
              proposed.kind === "approval"
                ? (proposed.question ?? spokenApprovalQuestion(proposed.description, locale()))
                : proposed.voicePrompt;
            send({ type: "transcript", role: "assistant", text: question, final: true });
            say(proposed.kind === "question" && proposed.questionId.startsWith(SYMBOL_QUESTION)
              ? symbolSpeech(proposed.options, locale() === "en") : question);
          } else if (reply) say(reply);
        },
      ).finally(() => {
        if (site && navigation === site) {
          if (site.request.held) site.request.cancel();
          navigation = undefined;
        }
        if (workRun) endActionRun(workRun);
        if (editRun) endActionRun(editRun);
        if (check) checkingSymbol = undefined;
      }).catch((cause: unknown) => {
        if (reserved !== undefined && !accepted) {
          rejectSelection();
          return;
        }
        // A failed answer must not end the session. The microphone still works and the next sentence
        // deserves its own attempt, so this is reported and the queue moves on.
        answerFailed("turn", cause);
      });
    };

    let finishing = false;
    const finish = async (): Promise<void> => {
      if (finishing) return;
      finishing = true;
      closing = true;
      if (navigation?.request.held) navigation.request.cancel();
      if (photo) clearTimeout(photo.timeout);
      cancelRecognizerStart?.();
      if (projectMode) checkingSymbol?.controller.abort();
      forgetReview();
      picks?.cancel();
      turnScene?.drop();
      selectionLifetime.abort();
      contextBroker?.stop();
      const readingStopped = reader?.stop();
      const disconnecting = adapter?.disconnect().catch(() => undefined);
      // An utterance still settling - its retry is bounded - is waited for, so it is kept in the record instead of
      // lost between being heard and being dispatched.
      await recognitionQueue;
      const recordedMessages = photo || preview ? 0 : record();
      // Only the socket that owns the slot may release it. A refused second socket closes too,
      // and clearing the slot unconditionally here would end a session that is still running —
      // which is how this was found.
      if (active?.sessionId === sessionId) {
        active = undefined;
        if (!photo && options.voiceLiveUtterance) delete options.voiceLiveUtterance.sendUserText;
      }
      const stopping = recognizer;
      recognizer = undefined;
      utteranceAudio?.clear();
      await Promise.all([
        disconnecting,
        readingStopped,
        recognizerReady,
        stopping?.stop().catch(() => undefined),
      ]);
      if (!photo && !preview) send({ type: "ended", recordedMessages });
    };

    /** What this node holds for this socket now. A widget counts only when this conversation shows or pins it. */
    const hostState = (): VoiceHostState => {
      const { db, identity } = options.services.runtime;
      const id = conversationId;
      const authorized = id !== undefined && oneRow(db,
        "SELECT 1 FROM conversations JOIN conversation_authority USING (conversation_id, home_node_id) WHERE conversation_id = ? AND home_node_id = ?",
        id, identity.nodeId) !== undefined;
      if (!id || !authorized) return { authorized: false, work: { running: 0, queued: 0 }, approvalPending: false };
      const shown = (instanceId: string | undefined) =>
        instanceId !== undefined && instanceIsInConversation(db, { conversationId: id, instanceId }) ? instanceId : undefined;
      const focused = shown(focusedInstanceId);
      const instance = focused === undefined ? undefined : getInstance({ db, nodeId: identity.nodeId, now, newId: (prefix) => `${prefix}_${randomUUID()}` }, focused);
      const miniApp = shown(openMiniApp);
      const jobs = cancellableWork(id);
      return {
        authorized,
        conversationId: id,
        ...(contextProject && mayReadSymbols(options.services, contextProject.revision) &&
          selectedProject(options.services, contextProject.pinned.reference)?.repositoryId === contextProject.pinned.repositoryId &&
          { projectId: contextProject.pinned.reference.projectId }),
        ...(instance && {
          focus: {
            instanceId: instance.instanceId,
            revision: instance.revision,
            stateRevision: readWidgetStateRow(db, instance.instanceId)?.revision ?? 0,
            actions: instance.actionBindingIds.length,
          },
        }),
        ...(miniApp && { miniAppInstanceId: miniApp }),
        work: {
          running: jobs.filter((job) => job.state === "running").length,
          queued: jobs.filter((job) => job.state === "queued").length,
        },
        approvalPending: hasPendingApproval(options.services, id, now()),
      };
    };

    const rejectOversizedInput = () => {
      // Both readings heard the same audio. Neither can establish what the lost words changed.
      pendingInterim = undefined;
      abandonLive();
      void finish();
      deny("VOICE_INPUT_TOO_LONG", locale() === "en"
        ? "That request was too long to capture in full. I skipped it. Reopen voice and try a shorter sentence."
        : "Câu nói quá dài nên tui không nhận được đầy đủ và đã bỏ qua yêu cầu này. Hãy mở lại mic và nói ngắn hơn.");
    };

    // Use the same voice lease and input adapters, with no conversation, vocabulary, playback or
    // fallback. A provider's final is the only boundary. A pause or a partial can still precede a
    // correction, and the normal recognition queue can settle after the preview has gone away.
    async function listenForPhoto(binding: PhotoEditBinding, credential: string): Promise<void> {
      authenticated = true;
      active = { sessionId, holder };
      const fail = () => {
        if (!currentSession()) return;
        void finish();
        deny("VOICE_PHOTO_UNAVAILABLE", "Photo voice input ended. The preview is unchanged.");
      };
      const expiresAt = Date.parse(now()) + PHOTO_CAPTURE_MS;
      const startLimit = options.createRecognizer
        ? options.recognizerStartTimeoutMs ?? DEFAULT_RECOGNIZER_START_TIMEOUT_MS : PHOTO_CAPTURE_MS;
      photo = { revision: binding.revision, ready: false, started: false, expiresAt, timeout: setTimeout(fail, Math.min(startLimit, PHOTO_CAPTURE_MS)) };
      const stateChanged = (state: VoiceState) => {
        if (state === "failed" || state === "ended" || state === "reconnecting") fail();
      };
      let utteranceId: string | undefined;
      const sameInput = (input: { voiceSessionId: string; utteranceId: string }) => {
        utteranceId ??= input.utteranceId;
        return photo?.started && input.voiceSessionId === sessionId && input.utteranceId === utteranceId
          && Date.parse(now()) < expiresAt;
      };
      const complete = (text: string) => {
        const edits = photoEdits(text);
        if (photo?.takes === "edits") {
          send({ type: "photo-edit", version: PHOTO_EDITS_VERSION, revision: binding.revision, edits } satisfies PhotoEditsResult);
        } else {
          const suggested = photoEditIntentOf(edits);
          const edit = suggested.kind === "select-removal" && !photo?.takes ? { kind: "clarify" } as const : suggested;
          send({ type: "photo-edit", ...binding, edit } satisfies PhotoEditResult);
        }
        // Closing becomes visible synchronously, before any replay or stop-time final.
        void finish();
        ws.close(1000, "photo request finished");
      };
      const input = { sessionId, tokenProvider: async () => credential };
      try {
        if (options.createRecognizer) {
          recognizer = options.createRecognizer();
          recognizer.onStateChange(stateChanged);
          let revision = -1;
          recognizer.onUtterance((utterance) => {
            if (!currentSession()) return;
            if (!sameInput(utterance) || utterance.settledBy === "session-end" || utterance.revision <= revision) return fail();
            revision = utterance.revision;
            if (utterance.isFinal) complete(utterance.text);
          });
          if (currentSession()) await recognizer.start(input);
        } else {
          adapter = createAdapter();
          adapter.onStateChange(stateChanged);
          let next = 0;
          adapter.onTranscript((fragment) => {
            if (!currentSession() || fragment.role !== "user") return;
            if (!sameInput(fragment) || fragment.fragmentIndex !== next++) return fail();
            liveText += fragment.text;
            if (liveText.length > 8000) return fail();
            if (fragment.isFinal) complete(liveText);
          });
          if (currentSession()) await adapter.connect(input);
        }
      } catch {
        return fail();
      }
      if (!currentSession()) return;
      const remaining = expiresAt - Date.parse(now());
      if (remaining <= 0) return fail();
      clearTimeout(photo.timeout);
      photo.timeout = setTimeout(fail, remaining);
      photo.ready = send({ type: "ready", sessionId, inputSampleRateHz: 16000, photoEditVersion: 1, photoRemovalVersion: 1, photoEditsVersion: PHOTO_EDITS_VERSION, willRecord: false });
    }

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (closing || ws.readyState !== ws.OPEN) return;
      if (!authenticated) {
        if (isBinary) {
          // Audio before authentication never reaches the provider.
          deny("UNAUTHENTICATED", "the first frame must be an auth message, not audio");
          return;
        }
        void authenticate(data);
        return;
      }

      if (preview) {
        // A preview never consumes microphone frames, commands or follow-up messages.
        void finish();
        ws.close(1000, "preview cancelled");
        return;
      }
      if (photo) {
        // Older clients never opt in and must only receive what their strict v1 schema recognizes.
        if (!isBinary && photo.ready && !photo.started && !photo.takes && Date.parse(now()) < photo.expiresAt) {
          const option = safeJson(data.toString());
          const takes = option?.type === "photo-removal" && option.version === 1 ? "removal"
            : option?.type === "photo-edits" && option.version === PHOTO_EDITS_VERSION ? "edits" : undefined;
          if (option && takes && option.revision === photo.revision && Object.keys(option).length === 3) {
            photo.takes = takes;
            return;
          }
        }
        // End, mute, focus changes and any other control revoke this one-shot capture.
        if (!isBinary || !photo.ready || Date.parse(now()) >= photo.expiresAt) {
          void finish();
          ws.close(1000, "photo request cancelled");
          return;
        }
        const frame = new Uint8Array(data as Buffer);
        if (frame.byteLength === 0) return;
        photo.started = true;
        (recognizer ?? adapter)?.sendAudio(frame);
        return;
      }

      if (isBinary) {
        const frame = new Uint8Array(data as Buffer);
        if (picks && (muted || !picks.audio(frame.byteLength))) return discardPicks();
        turnScene?.audio(frame.byteLength);
        // Keep the microphone live for barge-in and recognition failover. The reader never gets this frame.
        adapter?.sendAudio(frame);
        if (recognizer !== undefined) {
          recognizer.sendAudio(frame);
          if (!muted) utteranceAudio?.push(frame);
        }
        return;
      }

      const control = safeJson(data.toString());
      if (reviewReply && control?.["type"] === reviewReply.type) {
        reviewReply.settle(control);
        return;
      }
      if (control?.["type"] === "tray") {
        const ids = tray.read(control);
        if (ids === undefined || conversationId === undefined || pickContextCurrent) return;
        const changed = selectedRefs(conversationId, ids);
        if (!changed.ok) return deny("VOICE_ATTACHMENTS_UNAVAILABLE", selectionError());
        selection = ids.length === 0 ? undefined : { refs: changed.refs, expiresAt: Date.parse(now()) + 120_000 };
        return;
      }
      if (turnScene?.frame(control)) return;
      if (control?.["type"] === "attachment-pick") {
        if (muted || !picks?.pick(control)) discardPicks();
        return;
      }
      if (control?.["type"] === "attachment-picks-frozen") {
        if (!picks?.confirm(control)) return discardPicks();
        picks = undefined;
        return;
      }
      if (control?.["type"] === "playback-drained") {
        if (reportsPlayback && control["version"] === VOICE_PLAYBACK_VERSION && control["through"] === outputFrames) queuedUntil = 0;
        return;
      }
      if (control?.["type"] === "end") {
        void finish().then(() => ws.close(1000, "ended by client"));
        return;
      }
      if (control?.["type"] === "mute") {
        if (projectMode && control["muted"] === true && (projectOpening || checkingSymbol)) return rejectProject();
        if (picks && control["muted"] === true) return discardPicks();
        // Mute is applied at the adapter as well as at the client's track. Two layers on purpose:
        // a mute that depends on one is a mute that fails silently when that one is broken.
        muted = control["muted"] === true;
        if (muted && navigation?.request.held) navigation.request.cancel();
        if (muted) {
          turnScene?.drop();
          void reader?.discardPreparation();
          forgetReview();
          heldForEcho = undefined;
          if (localTurn === sentence) deferred = undefined;
        }
        adapter?.setMuted(muted);
        // A mute ends what was being said: the recognizer is told the audio stopped, so the sentence before the mute is
        // finalized now rather than left open until the person speaks again and joined to whatever they say then.
        if (muted) recognizer?.endAudio?.();
        recognizer?.setMuted(muted);
        // Audio from before the mute is not kept across it: a retry never runs on words said while muted, or on a
        // sentence the mute cut in half.
        if (muted) utteranceAudio?.clear();
        return;
      }
      if (control?.["type"] === "focus") {
        // The id is all this takes, and the view is built from the node's own state when a sentence needs it. A frame
        // without a usable id clears the focus, so a spoken action then answers that nothing is open rather than
        // acting on an instance named by a page.
        const named = control["instanceId"];
        const next = typeof named === "string" && named.trim() !== "" ? named : undefined;
        if ((focusReported || review?.utteranceId) && next !== focusedInstanceId) forgetReview();
        if (next !== focusedInstanceId) focusEpoch++;
        focusReported = true;
        focusedInstanceId = next;
        contextBroker?.refreshSoon();
        return;
      }
      if (control?.["type"] === "mini-app") {
        openMiniApp = openMiniAppSchema.safeParse(control["instanceId"]).data;
        contextBroker?.refreshSoon();
        return;
      }
    });

    async function authenticate(data: RawData): Promise<void> {
      const message = safeJson(data.toString());
      if (message?.["type"] !== "auth") {
        deny("UNAUTHENTICATED", "the first frame must be an auth message");
        return;
      }

      const presented = message["token"];
      const who = identifyCaller(options.services, request.headers, typeof presented === "string" ? presented : undefined);
      if (!who.ok) {
        // Identical for a missing and a wrong token, as the HTTP gate is: distinguishing them
        // tells an attacker which half to work on.
        deny("UNAUTHENTICATED", "a valid bearer token is required to open a voice session");
        return;
      }
      clearTimeout(authTimer);
      // A signed-in browser's microphone stops with its session, wherever the session was ended from.
      forgetSession = closeWithSession(options.services.webAccess, who.caller, ws);

      if (active !== undefined) {
        deny(
          "VOICE_SESSION_BUSY",
          `this node already has a live voice session (${active.holder}); end it before starting another`,
          { heldBy: active.holder },
          CLOSE_TRY_LATER,
        );
        return;
      }

      const credential = options.credential();
      if (credential === undefined || credential === "") {
        deny(
          "VOICE_NOT_CONFIGURED",
          "this node has no credential for the live voice provider",
          // Machine-readable, because the interface has something useful to do about it: the name is what a
          // credential card asks for, and a person reading "no credential" alone has to guess which one.
          { reason: "missing-credential", credentialName: VOICE_CREDENTIAL_NAME },
          CLOSE_TRY_LATER,
        );
        return;
      }

      if (message["voicePreview"] !== undefined) {
        const binding = voicePreviewSchema.safeParse(message["voicePreview"]).data;
        const capabilities = createAdapter().capabilities;
        if (!binding || !createReader || !capabilities.supportsPreview || machineSurfaceOf(request.headers[MACHINE_SURFACE_HEADER])
          || Object.keys(message).some((key) => !["type", "token", "voicePreview"].includes(key))) {
          return deny("VOICE_PREVIEW_UNAVAILABLE", "A voice preview requires a supported provider and no other input.");
        }
        const name = selectedVoice(options.services.runtime, capabilities);
        if (name !== binding.voiceName) return deny("VOICE_SELECTION_UNAVAILABLE", "Select an available voice and try again.");
        authenticated = true;
        preview = true;
        active = { sessionId, holder };
        const sample = await readVoicePreview({
          create: () => createReader(name ?? undefined), sessionId, tokenProvider: async () => credential,
          locale: locale(), signal: selectionLifetime.signal,
        });
        if (!currentSession()) return;
        void finish();
        if (!sample) return deny("VOICE_PREVIEW_FAILED", "The voice preview could not be played.");
        ws.send(sample, { binary: true });
        ws.close(1000, "preview complete");
        return;
      }

      if (message["photoEdit"] !== undefined) {
        const binding = photoEditBindingSchema.safeParse(message["photoEdit"]).data;
        if (!binding || machineSurfaceOf(request.headers[MACHINE_SURFACE_HEADER])
          || Object.keys(message).some((key) => !["type", "token", "photoEdit"].includes(key))) {
          deny("VOICE_PHOTO_UNAVAILABLE", "A photo request needs one local preview and no other selection.");
          return;
        }
        return listenForPhoto(binding, credential);
      }

      const requested = message["conversationId"];
      conversationId = typeof requested === "string" && requested !== "" ? (requested as ConversationId) : undefined;
      performsWidgets = message["widgetPerform"] === WIDGET_PERFORM_VERSION;
      reportsProgress = message["progressVersion"] === VOICE_PROGRESS_VERSION && conversationId !== undefined && options.answer !== undefined;
      reportsRevisions = reportsProgress && message["progressRevisions"] === true;
      reportsPlayback = message["playbackVersion"] === VOICE_PLAYBACK_VERSION;

      if (conversationId && options.meantBySentence) turnScene = VoiceTurnScene.open(message["turnScene"], send);

      if (message["attachmentSelection"] !== undefined) {
        const parsed = voiceAttachmentSelectionSchema.safeParse(message["attachmentSelection"]);
        const selected = parsed.success && conversationId !== undefined && options.answer !== undefined
          ? selectedRefs(conversationId, parsed.data.attachmentIds) : undefined;
        if (!selected?.ok) {
          deny("VOICE_ATTACHMENTS_UNAVAILABLE", selectionError());
          return;
        }
        selection = { refs: selected.refs, expiresAt: Date.parse(now()) + 120_000 };
        tray.follow();
      }

      if (message["attachmentPickVersion"] !== undefined) {
        const id = conversationId;
        if (!id || !selection || selection.refs.length < 2 || message["attachmentPickVersion"] !== VOICE_ATTACHMENT_PICK_VERSION) {
          deny("VOICE_ATTACHMENTS_UNAVAILABLE", selectionError());
          return;
        }
        const unchanged = unchangedConversation(id);
        const expiresAt = selection.expiresAt;
        picks = new VoiceAttachmentPicks(selection.refs);
        pickContextCurrent = () => unchanged() && Date.parse(now()) < expiresAt;
        if (!pickContextCurrent()) {
          deny("VOICE_ATTACHMENTS_UNAVAILABLE", selectionError());
          return;
        }
      }

      projectMode = message["projectSelection"] !== undefined;
      if (projectMode) {
        const selected = voiceProjectSelectionSchema.safeParse(message["projectSelection"]).data;
        if (!conversationId || !selected || selected.conversationId !== conversationId || selection ||
            !options.answer || machineSurfaceOf(request.headers[MACHINE_SURFACE_HEADER]) ||
            message["websiteReview"] !== undefined || message["websiteEdit"] !== undefined) return rejectProject();
        const unchanged = unchangedConversation(conversationId);
        const expires = Date.parse(now()) + 120_000;
        const current = () => Date.parse(now()) < expires && !muted && unchanged();
        if (!current()) return rejectProject();
        // Reserve the single voice slot before asynchronous Git reads. No provider sees audio yet.
        authenticated = true;
        active = { sessionId, holder };
        const pinned = await prepareVoiceProject(options.services, selected, selectionLifetime.signal).catch(() => undefined);
        if (!currentSession()) return;
        if (!pinned || !current()) return rejectProject();
        projectOpening = { revision: selected.revision, pinned, current };
        contextProject = { pinned, revision: selected.revision };
      }

      const canReview = !projectMode && options.answer !== undefined && !selection && !machineSurfaceOf(request.headers[MACHINE_SURFACE_HEADER]);
      const reviewOffered = canReview && message["websiteReview"] !== undefined;
      // A valid offer negotiates the protocol even when a pending question needs the microphone.
      // Only a current conversation can keep a target for the first utterance.
      let editOffered = false;
      if (canReview && conversationId && (reviewOffered || message["websiteEdit"] !== undefined)) {
        const shots = websiteReviewSchema.safeParse(message["websiteReview"]).data;
        const binding = shots?.conversationId === conversationId ? shots : undefined;
        const edit = websiteEditBindingSchema.safeParse(message["websiteEdit"]).data;
        const editRevision = edit && (!reviewOffered || binding?.revision === edit.revision) &&
          getConversation(options.services.runtime.db, conversationId) ? edit.revision : undefined;
        editOffered = editRevision !== undefined;
        if (binding || editRevision) {
          const current = unchangedConversation(conversationId);
          if (current()) review = { binding, editRevision, count: editRevision && edit ? edit.count : binding?.shots.length, current };
        }
      }

      authenticated = true;
      active = { sessionId, holder };
      adapter = createAdapter();
      let gatewayReady = false;
      const failStartup = (): void => {
        if (!currentSession()) return;
        void finish();
        // A transport failure can include the credential-bearing URL.
        deny("VOICE_CONNECT_FAILED", "the live voice session could not be opened", {}, CLOSE_TRY_LATER);
      };

      // Wire up live-provider test utterance injection if the service is available.
      //
      // This does not forward the words into the Gemini socket: `inputTranscription` is the
      // provider transcribing audio it heard, and Gemini never emits it for a `clientContent` text
      // turn, so a real session given only text produces no "user" transcript fragment, `ask()` is
      // never reached and the injected words vanish after a 200 with nothing downstream of it. A
      // real spoken utterance already goes through exactly that fragment-then-`ask()` path once the
      // provider transcribes the audio; this test seam already has the finished sentence, so there
      // is nothing left for a network round trip to prove; it takes the same last step the real path
      // takes once transcription is done, and puts the real agent model in charge of the decision.
      if (options.voiceLiveUtterance !== undefined) {
        options.voiceLiveUtterance.sendUserText = (text: string) => {
          if (!currentSession()) return;
          forgetReview();
          liveText += text;
          askLive(now());
        };
      }

      adapter.onStateChange((state) => {
        if (!currentSession()) return;
        // Live can connect and then stop while the recognizer is still opening. The page
        // starts microphone capture on ready and ignores provider states before that.
        if (state === "failed" && adapter?.inputTooLong) return rejectOversizedInput();
        if (!gatewayReady && (state === "failed" || state === "ended")) return failStartup();
        if (state === "failed" || state === "reconnecting" || state === "ended") {
          heldForEcho = undefined;
          forgetReview();
          if (projectMode) return rejectProject();
          if (picks) return discardPicks();
        }
        if (reader) {
          if (state === "speaking" || (state === "listening" && providerState === "listening")) return;
          if (state !== "listening") {
            void reader.stop();
            settleSpeech(false);
          }
          providerState = state;
          send({ type: "state", state });
          return;
        }
        providerState = state;
        // Providers may announce speech before or after their first frame.
        // Label a requested reading once, immediately before its first PCM.
        if (state === "speaking" && (speech === "requested" || speech === "playing")) return;
        send({ type: "state", state });
        if (state === "speaking" || (state === "listening" && adapter?.pendingOutput !== undefined)) return;
        settleSpeech(state === "listening");
      });
      if (!currentSession()) return;
      adapter.onPlaybackInterrupted?.(() => {
        if (reader || !currentSession()) return;
        // Refuse trailing chunks until the next say(), even if the provider's state did not change.
        // A provider may already be listening while the browser still has queued audio.
        if (!playing()) return;
        interruptForInput();
      });
      const play = (pcm16: Uint8Array) => {
        if (!currentSession() || (speech !== "requested" && speech !== "playing")) return;
        if (speech === "requested") {
          send({ type: "state", state: "speaking", ...(readingAcknowledgement && { acknowledgement: true }) });
          audibleAttention = requestedAttention;
        }
        speech = "playing";
        // Audio goes back as a binary frame, not as JSON: base64 inside a control message would
        // inflate every chunk by a third and put a string conversion on the latency path.
        if (ws.readyState === ws.OPEN) {
          outputFrames += 1;
          // Older pages cannot report drain. Estimate their remaining PCM16 queue at 24 kHz, mono.
          queuedUntil = reportsPlayback ? Infinity : Math.max(queuedUntil, performance.now()) + pcm16.byteLength / 48;
          ws.send(pcm16, { binary: true });
        }
      };
      if (createReader) {
        // Each reply opens a fresh reader. Keep the chosen voice stable until the next session.
        const name = selectedVoice(options.services.runtime, adapter.capabilities);
        if (name === undefined) {
          void finish();
          return deny("VOICE_SELECTION_UNAVAILABLE", locale() === "en"
            ? "Your saved voice is unavailable. Choose another voice in Settings and try again."
            : "Giọng đã lưu hiện không có. Hãy chọn giọng khác trong Cài đặt rồi thử lại.");
        }
        reader = createReplyReader({
          create: () => createReader(name ?? undefined), sessionId, tokenProvider: async () => credential, timeoutMs: MAX_DEFERRED_SPEECH_MS, play,
          settled: (outcome) => {
            if (!currentSession()) return;
            send({ type: "state", state: "listening" });
            if (outcome === "interrupted") return interruptPlayback();
            // A failed local reading owns only that connection. The original answer
            // hasn't been read yet. Consume it once, on its own reader, while still current.
            const original = deferred?.turn === requestTurn && (localTurn === sentence || !!requestedAttention) &&
              dispatchedEpoch === inputEpoch && !muted;
            settleSpeech(outcome === "completed" || original);
            if (outcome === "failed") answerFailed("reading");
          },
        });
      } else {
        adapter.onAudio((pcm) => {
          if (adapter?.pendingOutput !== "microphone") play(pcm);
        });
      }
      adapter.onTranscript((fragment) => {
        if (!currentSession()) return;
        if (fragment.role === "user") {
          // Track ids and indices before the two paths diverge. A replay cannot become new
          // speech when a recognizer drops and a missing prefix might have been a negation.
          const id = "live:" + fragment.utteranceId;
          if (settledUtterances.has(id)) return;
          if (needsSpeechStart) {
            markSettled(id);
            return;
          }
          if (liveInput && liveInput.id !== fragment.utteranceId) {
            abandonLive();
            if (!recognizer) unfinished();
            if (closing || projectMode) return;
          }
          liveInput ??= { id: fragment.utteranceId, next: 0 };
          if (fragment.fragmentIndex !== liveInput.next++) {
            abandonLive();
            if (!recognizer) unfinished();
            return;
          }
          if (fragment.isFinal) {
            markSettled(id);
            liveInput = undefined;
          }
          if (recognizer) {
            // Keep the independent reading for failover without dispatching it as well.
            if (focusedInstanceId !== undefined && fragment.text.trim()) shadowHeardWithFocus = true;
            liveShadow.hear(fragment);
            return;
          }
          if (liveText.length + fragment.text.length > 8000) {
            abandonLive();
            return unfinished();
          }
          if (fragment.text.trim()) hearReview(fragment.utteranceId);
          if (!liveText.trim() && fragment.text.trim()) {
            livePlayback = playbackAtOnset();
            if (!fragment.isFinal) prepareReply(livePlayback, fragment.text);
          } else if (livePlayback?.interruptedSite && fragment.text.trim()) {
            livePlayback.interruptedSite.next ??= playbackAtOnset();
          }
          liveText += fragment.text;
          if (!fragment.isFinal) livePathRetryId ??= pathRetryId(liveText, livePlayback);
          // Words are forwarded as they arrive, as the in-progress line. The final line is the whole sentence and is
          // sent when it is taken, so the provider's close - which carries no words - is not forwarded on its own.
          if (fragment.text !== "") send({ type: "transcript", role: fragment.role, text: fragment.text, final: false });
          // The final fragment of an utterance is the adapter saying this one is complete, so this is
          // where a sentence becomes a message.
          if (fragment.isFinal) askLive(fragment.at);
          return;
        }
        // Discard the microphone model's own output before buffering or forwarding it.
        if (fragment.role === "assistant" && options.answer !== undefined) return;
        if (fragment.role === "assistant") assistantText += fragment.text;
        send({ type: "transcript", role: fragment.role, text: fragment.text, final: fragment.isFinal });
      });

      /*
       * The vocabulary is built while the providers connect, and a failure to build it leaves the session as it was
       * before vocabularies existed: transcripts dispatched as heard.
       */
      const buildContext = options.recognitionContext;
      const contextReady =
        buildContext === undefined
          ? Promise.resolve()
          : buildContext({ conversationId, ...(projectOpening && { projectId: projectOpening.pinned.reference.projectId }) }).then(
              (context) => {
                if (currentSession()) recognitionContext = context;
              },
              () => undefined,
            );

      /*
       * The dedicated recognizer, opened beside the live session. It becomes the source of the person's words only once
       * it is listening; one that cannot open leaves the live transcription as the source, and the session still opens.
       */
      const startRecognizer = async (): Promise<void> => {
        const create = options.createRecognizer;
        if (create === undefined) return;
        let candidate: SpeechRecognitionAdapter | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        // One deadline covers both the vocabulary and the connection. Ending the session releases
        // either wait, even when a provider cannot settle its own start until stop is called.
        const interrupted = new Promise<never>((_, reject) => {
          cancelRecognizerStart = () => reject(new Error("the session ended"));
          timer = setTimeout(() => reject(new Error("the recognizer did not open in time")), options.recognizerStartTimeoutMs ?? DEFAULT_RECOGNIZER_START_TIMEOUT_MS);
        });
        try {
          await Promise.race([contextReady, interrupted]);
          if (!currentSession()) return;
          candidate = create();
          let unavailable = false;
          candidate.onUtterance(onRecognized);
          candidate.onStateChange((state) => {
            if (!currentSession()) return;
            if (state === "failed" || state === "ended") {
              if (state === "failed" && candidate?.inputTooLong) return rejectOversizedInput();
              if (recognizer === candidate) return recognizerLost();
              // A terminal callback can race the continuation of a successful start.
              unavailable = true;
              cancelRecognizerStart?.();
            }
            if (recognizer === candidate && state === "reconnecting") {
              if (projectMode) return rejectProject();
              forgetReview();
              if (picks) return discardPicks();
            }
          });
          if (unavailable) return;
          const context = recognitionContext;
          await Promise.race([
            candidate.start({ sessionId, tokenProvider: async () => credential, ...(context === undefined ? {} : { context }) }),
            interrupted,
          ]);
          if (!currentSession() || unavailable) return;
          candidate.setMuted(muted);
          recognizer = candidate;
        } catch {
          if (!currentSession()) return;
          // Named without the provider's message: a transport error can carry the request it failed on.
          process.stderr.write("voice: the dedicated recognizer could not open, so this session uses the live session's transcription\n");
        } finally {
          cancelRecognizerStart = undefined;
          if (timer !== undefined) clearTimeout(timer);
          if (candidate !== undefined && candidate !== recognizer) await candidate.stop().catch(() => undefined);
        }
      };
      recognizerReady = startRecognizer();

      try {
        // The adapter asks for the credential rather than being handed one at construction, so
        // the window in which it exists is the length of this call.
        await Promise.all([adapter.connect({ sessionId, tokenProvider: async () => credential }), recognizerReady]);
      } catch {
        return failStartup();
      }
      if (!currentSession()) return;

      if (picks && !(recognizer ?? adapter).onVoiceActivity) return discardPicks();
      // Live takes over immediately if the dedicated recognizer fails. Count only
      // activity from the current input, including before its first transcript.
      const watchInput = (source: SpeechRecognitionAdapter | VoiceProviderAdapter) => {
        source.onVoiceActivity?.((event) => {
          if (!currentSession() || source !== (recognizer ?? adapter)) return;
          if (event.kind === "start") {
            needsSpeechStart = false;
            noteInput("activity");
            if (!recognizer && livePlayback?.heard && !livePlayback.navigation && websiteDestination(liveText)) {
              livePlayback.interruptedSite ??= { offset: liveText.trimStart().length, epoch: inputEpoch };
            }
            // Some providers deliver the first words and the end marker together.
            // Overlap just the empty handshake with speech when preparation is enabled.
            if (options.prepareReply && options.acknowledgeRequests && !muted && !projectMode &&
                !picks && !selection && !playing()) reader?.prepare();
          }
          // Live can report a pause seconds before it finalizes the words. Only
          // give neutral feedback here. Never submit text, resolve a target or
          // release a held tool until the normal final transcript arrives.
          if (event.kind === "end" && options.acknowledgeRequests && options.answer && conversationId &&
              reader && !reader.busy() && !playing() && !projectMode && !picks && !selection &&
              !needsSpeechStart && !waiting && !waitingIntent && !waitingWidget) {
            const split = livePlayback?.interruptedSite;
            const partial = recognizer ? pendingInterim?.text : split ? liveText.trimStart().slice(split.offset) : liveText;
            const onset = recognizer ? pendingInterim?.onset : split ? split.next : livePlayback;
            if (onset && partial?.trim() && !onset.approval && !onset.intent && !onset.widget &&
                !onset.questionId && !onset.focus && !onset.ambiguousFocus && !onset.project &&
                !bareStop(partial) && !isWorkStopRequest(partial) && !asksWorkProgress(partial) &&
                !conversationCue(partial, onset.attentionEcho) && !editAddition(partial)) {
              if (split || onset.navigation) {
                if (websiteCorrection(partial)) acknowledge(onset, sentence, locale() === "en" ? "Got it." : "Rõ rồi.");
              } else acknowledge(onset, sentence);
            }
          }
          turnScene?.activity(event);
          if (picks && !picks.activity(event)) discardPicks();
        });
      };
      watchInput(adapter);
      if (recognizer) watchInput(recognizer);
      if (projectMode && !projectOpening?.current()) return rejectProject();
      if (review?.editRevision && !review.current()) forgetReview();
      gatewayReady = send({
        type: "ready",
        playbackVersion: VOICE_PLAYBACK_VERSION,
        ...(reportsProgress && { progressVersion: VOICE_PROGRESS_VERSION }),
        sessionId,
        ...(options.answer === undefined ? {} : { attachmentSelectionVersion: VOICE_ATTACHMENT_SELECTION_VERSION }),
        trayVersion: VOICE_TRAY_VERSION,
        ...(projectMode ? { projectSelectionVersion: VOICE_PROJECT_SELECTION_VERSION } : {}),
        ...(picks ? { attachmentPickVersion: VOICE_ATTACHMENT_PICK_VERSION } : {}),
        ...(turnScene ? { turnSceneVersion: TURN_SCENE_VERSION } : {}),
        ...(reviewOffered ? { websiteReviewVersion: 1 } : {}),
        ...(editOffered ? { websiteEditVersion: 2 } : {}),
        inputSampleRateHz: 16000,
        outputSampleRateHz: 24000,
        // Reported rather than assumed, so a client that opened voice without a conversation knows
        // the transcript will not be stored instead of finding out later.
        willRecord: conversationId !== undefined,
      });
      // Only a provider that can take context mid-session is told anything about the workspace.
      if (gatewayReady && adapter.context) {
        contextBroker = createVoiceContextBroker({
          channel: adapter.context,
          read: hostState,
          reset: () => {
            if (!currentSession()) return;
            void finish();
            deny("VOICE_CONTEXT_CHANGED", locale() === "en"
              ? "What voice was allowed to see has changed, so I closed this session. The conversation is kept. Open voice again to continue."
              : "Những gì phiên thoại được phép biết đã thay đổi nên tui đã đóng phiên này. Cuộc trò chuyện vẫn còn. Hãy mở lại mic để tiếp tục.",
              {}, CLOSE_TRY_LATER);
          },
          ...(options.onVoiceContext && { delivered: options.onVoiceContext }),
          ...(options.contextBudget && { budget: options.contextBudget }),
        });
        contextBroker.start();
      }
    }

    /*
     * Reachable is not the same as present.
     *
     * Without this, a peer that vanished without closing holds the node's only voice slot until somebody
     * restarts the node — see `DEFAULT_HEARTBEAT_MS` for the measurement, which found the slot released after
     * about two intervals. Two intervals is the bound: one to
     * ask, one to notice nobody answered.
     *
     * Terminating rather than closing is deliberate. A peer that does not answer a ping is not reading a close
     * frame either, and `terminate` is what runs the release path below.
     */
    let awaitingPong = false;
    const heartbeat = setInterval(() => {
      if (awaitingPong) {
        ws.terminate();
        return;
      }
      awaitingPong = true;
      ws.ping();
    }, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);

    ws.on("pong", () => {
      awaitingPong = false;
    });

    ws.on("close", () => {
      clearTimeout(authTimer);
      forgetSession();
      clearInterval(heartbeat);
      void finish();
    });

    ws.on("error", () => {
      void finish();
    });
  }

  return {
    activeSessionCount: () => (active === undefined ? 0 : 1),
    activeSessionHolder: () => active?.holder,
    capabilities: () => {
      const capabilities = createAdapter().capabilities;
      return createReader ? capabilities : { ...capabilities, supportsPreview: false };
    },
    close: async () => {
      // Releases the only lease this gateway holds. Set before anything that can block, so a
      // shutdown that later times out still leaves the slot free for the node's next session.
      active = undefined;

      /*
       * `wss.close(cb)` alone waits for every client's closing handshake to finish before its
       * callback runs, and `ws`'s own per-socket close timer only fires after 30s — long past
       * what a node shutdown can afford to block on. A peer that stops reading (network death, a
       * killed tab) never answers a close frame, so terminating every client outright and
       * bounding the wait is what keeps shutdown itself bounded; `terminate()` drops the
       * connection immediately and is what removes it from `wss.clients`, which is what lets
       * `wss.close(cb)`'s callback fire.
       */
      for (const client of wss.clients) client.terminate();

      const CLOSE_TIMEOUT_MS = 2000;
      await Promise.race([
        new Promise<void>((resolve) => wss.close(() => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, CLOSE_TIMEOUT_MS)),
      ]);
    },
  };
}

/** The microphone can wait for turnComplete when no final transcription flag arrives.
 * Silence can leave the turn open for seconds. Bound the discarded reply instead.
 * Only use this with host answers and a separate reader, never for spoken output.
 */
export function voiceAdapterDefaults(
  options: Pick<VoiceGatewayOptions, "model" | "onLiveUsage">,
  role: "microphone" | "reader" = "reader",
): ConstructorParameters<typeof GeminiLiveAdapter>[0] {
  const model = options.model ?? DEFAULT_LIVE_MODEL;
  const isolated = role === "microphone" && (model === "gemini-live-1" || model === "gemini-4-live");
  return {
    ...(options.onLiveUsage && { onUsage: (counts: GeminiLiveUsage) => options.onLiveUsage?.(role, counts) }),
    systemInstruction: isolated
      ? "You are an audio input acknowledgement device. For every audio input, including requests, commands, questions and other languages, say only OK. Never answer or perform the user's request."
      : VOICE_INSTRUCTION,
    ...(options.model === undefined ? {} : { model: options.model }),
  };
}

function safeJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
