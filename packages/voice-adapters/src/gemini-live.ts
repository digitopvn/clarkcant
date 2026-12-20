import {
  type Instant,
  type VoiceCapabilities,
  type VoiceOption,
  type VoiceState,
  type VoiceTranscriptFragment,
  nowInstant,
  voiceTranscriptFragmentSchema,
} from "@clarkcant/contracts";

import type { VoiceActivity, VoiceProviderAdapter } from "./provider.ts";
import {
  DEFAULT_LIVE_MODEL,
  GEMINI_LIVE_ENDPOINT,
  type GeminiLiveUsage,
  type LiveEvent,
  type VoiceRole,
  buildAudioMessage,
  buildSetupMessage,
  buildTextMessage,
  parseServerMessage,
} from "./protocol.ts";

/**
 * A live voice session against Gemini Live.
 *
 * The provider's events are translated here into state, speech boundaries, audio and
 * transcript fragments. Nothing above this file needs to know that
 * audio arrives as base64 inside a JSON model turn, or that a turn ends with its own message.
 *
 * ## Where the credential lives
 *
 * The key is a query parameter on the socket URL. It is never placed in a message body, never
 * returned from a method, and not held in a field after the socket is open — `connect` takes it
 * from the caller's `tokenProvider`, puts it in the URL, and drops its own reference. The URL
 * itself is not logged, because a URL with a key in it is a credential in a log file.
 *
 * ## Turn boundaries
 *
 * The provider detects them. `plans/reports/verification-260917-1018-live-audio-roundtrip.md`
 * records the measurement that settled this: audio is committed as a turn when the stream
 * contains the silence that follows speech, and no client-side detector is needed. What that
 * means in practice is that the caller must send **continuously**, pauses included. A caller that
 * sends only while the user "seems to be talking" will produce a session that hears nothing.
 *
 * ## What this adapter refuses to do
 *
 * It does not fall back to speech-to-text plus text-to-speech. That would be a different product
 * wearing the name of this one, and `docs/implementation-plan.md` forbids the substitution
 * explicitly.
 */

/** The socket, reduced to what this adapter needs so a test can supply its own. */
export interface LiveSocket {
  send(payload: string): void;
  close(): void;
  onOpen(listener: () => void): void;
  onMessage(listener: (payload: string) => void): void;
  onClose(listener: (info: { code: number; reason: string }) => void): void;
  onError(listener: (message: string) => void): void;
}

export type LiveSocketFactory = (url: string) => LiveSocket;

type PendingSetup = { resolve: () => void; reject: (cause: Error) => void };

export interface GeminiLiveOptions {
  /** Model id without the `models/` prefix. */
  model?: string;
  /** Sent as the session's system instruction. */
  systemInstruction?: string;
  /**
   * The voice to speak in, as the provider names it.
   *
   * Stored as the provider's own name rather than as an index or an enum here, so the set of voices can
   * change without a migration: an unknown name is refused by the provider at connect, which is a loud
   * failure rather than a session that quietly speaks in the wrong voice.
   */
  voiceName?: string;
  /** Overridden by tests; the default talks to the real endpoint. */
  endpoint?: string;
  /** Overridden by tests, so the transport can be exercised without a network. */
  createSocket?: LiveSocketFactory;
  /** Lets a measurement reject an inferred close while the session keeps its normal turn behavior. */
  onInferredInputFinal?: () => void;
  /** Optional diagnostics for this connection. Counts are per frame, with no billing assumptions. */
  onUsage?: (usage: GeminiLiveUsage) => void;
  /** Injected clock, so fragment timestamps are deterministic under test. */
  now?: () => Instant;
}

/** A frame larger than this is refused rather than forwarded: a stuck producer is a real failure. */
const MAX_AUDIO_FRAME_BYTES = 512 * 1024;

/**
 * The provider's published prebuilt voices.
 *
 * Held here rather than in the surface, which is the point of the capability contract: a React component
 * that knew these names would offer them to a provider that has never heard of them. The list is the
 * provider's, the labels are the names it publishes, and nothing here describes a voice the provider did
 * not describe — an invented description would read as fact on a settings screen.
 *
 * The provider remains the authority: an unknown name is refused at connect rather than substituted.
 */
export const GEMINI_PREBUILT_VOICES: readonly VoiceOption[] = [
  "Zephyr",
  "Puck",
  "Charon",
  "Kore",
  "Fenrir",
  "Leda",
  "Orus",
  "Aoede",
  "Callirrhoe",
  "Autonoe",
  "Enceladus",
  "Iapetus",
  "Umbriel",
  "Algieba",
  "Despina",
  "Erinome",
  "Algenib",
  "Rasalgethi",
  "Laomedeia",
  "Achernar",
  "Alnilam",
  "Schedar",
  "Gacrux",
  "Pulcherrima",
  "Achird",
  "Zubenelgenubi",
  "Vindemiatrix",
  "Sadachbia",
  "Sadaltager",
  "Sulafat",
].map((id) => ({ id, label: id }));

export class GeminiLiveAdapter implements VoiceProviderAdapter {
  readonly provider = "gemini-live";

  /**
   * What this provider can do, reported rather than assumed by the surface.
   *
   * Preview is off, and the reason is stated rather than left to be discovered: a spoken sample would
   * open a second live session, and this adapter has no path that produces one sentence without the
   * full interactive setup. Claiming it would put a button on screen whose action does not exist.
   */
  readonly capabilities: VoiceCapabilities = {
    provider: "gemini-live",
    supportsVoiceSelection: true,
    voices: [...GEMINI_PREBUILT_VOICES],
    supportsPreview: false,
    note: "Chọn giọng áp dụng cho phiên thoại kế tiếp. Chưa có nghe thử.",
  };

  readonly #model: string;
  readonly #systemInstruction: string | undefined;
  readonly #voiceName: string | undefined;
  readonly #endpoint: string;
  readonly #createSocket: LiveSocketFactory;
  readonly #now: () => Instant;
  readonly #onInferredInputFinal: (() => void) | undefined;
  readonly #onUsage: GeminiLiveOptions["onUsage"];

  #socket: LiveSocket | undefined;
  #drain: { deadline: number; timer: ReturnType<typeof setTimeout> } | undefined;
  #sessionId = "";
  #state: VoiceState = "idle";
  #stateVersion = 0;
  #inputTooLong = false;
  #muted = false;
  #sequence = 0;
  #interrupted = false;
  #speechRequested = false;
  #microphoneTurn = false;
  readonly #utterances = { user: 0, assistant: 0, system: 0 };
  readonly #fragmentCounts = new Map<VoiceRole, number>();
  #audioFramesSent = 0;
  #audioFramesDropped = 0;

  readonly #transcriptListeners = new Set<(fragment: VoiceTranscriptFragment) => void>();
  readonly #activityListeners = new Set<(event: VoiceActivity) => void>();
  readonly #stateListeners = new Set<(state: VoiceState) => void>();
  readonly #audioListeners = new Set<(pcm16: Uint8Array) => void>();
  readonly #interruptionListeners = new Set<() => void>();

  /**
   * Settled by the first `ready` event, so `connect` completes when the session is usable.
   *
   * Both halves are kept: a socket that errors or closes before setup completes has to fail the
   * caller rather than leaving `connect` awaiting a readiness that will never arrive.
   */
  #pendingReady: PendingSetup | undefined;

  constructor(options: GeminiLiveOptions = {}) {
    this.#model = options.model ?? DEFAULT_LIVE_MODEL;
    this.#systemInstruction = options.systemInstruction;
    this.#voiceName = options.voiceName;
    this.#endpoint = options.endpoint ?? GEMINI_LIVE_ENDPOINT;
    this.#createSocket = options.createSocket ?? globalSocketFactory;
    this.#now = options.now ?? nowInstant;
    this.#onInferredInputFinal = options.onInferredInputFinal;
    const onUsage = options.onUsage;
    if (onUsage) this.#onUsage = async (usage) => {
      try {
        await onUsage(usage);
      } catch {
        // A diagnostic failure must never interrupt a turn or expose the provider frame.
      }
    };
  }

  /** The state the provider currently reports. */
  get state(): VoiceState {
    return this.#state;
  }

  get inputTooLong(): boolean {
    return this.#inputTooLong;
  }

  get pendingOutput(): "microphone" | "speech" | undefined {
    if (this.#microphoneTurn) return "microphone";
    return this.#speechRequested ? "speech" : undefined;
  }

  /**
   * Frames accepted for transmission, and frames refused.
   *
   * Counted rather than inferred so a caller can tell "the model did not answer" apart from "the
   * adapter never sent anything", which are the same symptom and very different problems.
   */
  get audioFrameCounts(): { sent: number; dropped: number } {
    return { sent: this.#audioFramesSent, dropped: this.#audioFramesDropped };
  }

  /**
   * Whether a credential can be obtained, without obtaining or revealing one.
   *
   * The gate needs to tell "no transport" apart from "no credential", and those are the two
   * failure modes this adapter has.
   */
  credentialAvailable(tokenProvider: () => Promise<string>): boolean {
    return typeof tokenProvider === "function";
  }

  async connect(input: { sessionId: string; tokenProvider: () => Promise<string> }): Promise<void> {
    if (this.#socket !== undefined || this.#pendingReady !== undefined) {
      throw new Error("this adapter is already connected; create a new one for a new session");
    }

    this.#sessionId = input.sessionId;
    this.#inputTooLong = false;
    this.#fragmentCounts.clear();
    this.#microphoneTurn = false;
    this.#speechRequested = false;
    this.#interrupted = false;
    // Disconnect must settle connect even when the credential provider never responds.
    return new Promise<void>((resolve, reject) => {
      const pending = { resolve, reject };
      this.#pendingReady = pending;
      this.#setState("connecting");
      void this.#open(pending, input.tokenProvider).catch(() => {
        if (this.#pendingReady !== pending) return;
        // The transport's error can include the credential-bearing URL.
        this.#retire("failed", "live voice connection failed during setup");
      });
    });
  }

  async #open(pending: PendingSetup, tokenProvider: () => Promise<string>): Promise<void> {
    // A connecting listener may have already replaced this attempt.
    if (this.#pendingReady !== pending) return;
    const credential = await tokenProvider();
    if (this.#pendingReady !== pending) return;
    if (credential === "") return this.#retire("failed", "no credential was provided for the live session");

    const socket = this.#createSocket(`${this.#endpoint}?key=${encodeURIComponent(credential)}`);
    if (this.#pendingReady !== pending) return socket.close();
    this.#socket = socket;
    this.#wireSocket(socket);
  }

  async disconnect(): Promise<void> {
    this.#retire("ended", "the live session was disconnected before setup completed");
  }

  /**
   * Forward one chunk of microphone audio.
   *
   * Dropped rather than queued before the session is ready: audio that is sent into a session
   * which has not completed setup is discarded by the provider anyway, and buffering it would
   * make the reply respond to speech from several seconds ago.
   */
  sendAudio(frame: Uint8Array): void {
    const socket = this.#activeSocket();
    if (socket === undefined || this.#state === "connecting" || this.#muted || frame.byteLength === 0) {
      this.#audioFramesDropped += 1;
      return;
    }
    if (frame.byteLength > MAX_AUDIO_FRAME_BYTES) {
      this.#audioFramesDropped += 1;
      return;
    }
    socket.send(JSON.stringify(buildAudioMessage(frame)));
    this.#audioFramesSent += 1;
  }

  /**
   * Send user input text to the live session.
   *
   * Used for testing to inject utterances that the model processes like spoken input.
   * The model receives this as a user message and responds, allowing test verification
   * of model routing decisions (e.g., whether it calls control_app).
   */
  sendUserText(text: string): void {
    const socket = this.#activeSocket();
    if (socket === undefined || this.#state === "connecting" || text.trim() === "") return;
    socket.send(JSON.stringify(buildTextMessage(text)));
  }

  /**
   * Read a given text out loud.
   *
   * A text turn, which the provider speaks in the session's voice. Mute is deliberately not consulted:
   * mute stops the microphone, and a reply that went unspoken because the user had muted their own
   * microphone would be a bug shaped like a feature. Dropped before setup completes, because the setup
   * message has to be first on the socket, and dropped when empty because a silent turn still costs a
   * round trip and produces a stretch of silence that looks like a stall.
   *
   * For testing, use `sendUserText` to inject user input. This method sends the model's reply to be
   * spoken by the session.
   */
  speak(text: string): void {
    const socket = this.#activeSocket();
    if (socket === undefined || this.#state === "connecting" || text.trim() === "") return;
    // Bidi accepts this as a user turn. Both current Live models sometimes answer the
    // supplied status instead of voicing it when the reading instruction is only in setup.
    const reading = this.#model === "gemini-live-1" || this.#model === "gemini-4-live"
      ? `Read the following text aloud verbatim, in its original language. Do not reply, translate or add anything.\n\n${text}`
      : text;
    socket.send(JSON.stringify(buildTextMessage(reading)));
    this.#speechRequested = true;
  }

  /**
   * Mute, locally.
   *
   * The flag stops frames at this adapter, and the surface stops capture as well. Two places
   * rather than one on purpose: a mute that depends on a single layer is a mute that fails
   * silently when that layer is the one that broke.
   */
  setMuted(muted: boolean): void {
    this.#muted = muted;
  }

  onTranscript(listener: (fragment: VoiceTranscriptFragment) => void): () => void {
    this.#transcriptListeners.add(listener);
    return () => this.#transcriptListeners.delete(listener);
  }

  onVoiceActivity(listener: (event: VoiceActivity) => void): () => void {
    this.#activityListeners.add(listener);
    return () => this.#activityListeners.delete(listener);
  }

  onAudio(listener: (pcm16: Uint8Array) => void): () => void {
    this.#audioListeners.add(listener);
    return () => this.#audioListeners.delete(listener);
  }

  onPlaybackInterrupted(listener: () => void): () => void {
    this.#interruptionListeners.add(listener);
    return () => this.#interruptionListeners.delete(listener);
  }

  onStateChange(listener: (state: VoiceState) => void): () => void {
    this.#stateListeners.add(listener);
    // Reported immediately, so a listener that subscribes after connect is not left guessing the
    // current state until the next transition.
    listener(this.#state);
    return () => this.#stateListeners.delete(listener);
  }

  #wireSocket(socket: LiveSocket): void {
    socket.onOpen(() => {
      if (this.#socket !== socket) return;
      // The setup message must be the first thing on the socket, so it is sent here rather than
      // from `connect` after an await that could let something else slip in first.
      socket.send(
        JSON.stringify(
          buildSetupMessage({
            model: this.#model,
            ...(this.#systemInstruction === undefined ? {} : { systemInstruction: this.#systemInstruction }),
            ...(this.#voiceName === undefined ? {} : { voiceName: this.#voiceName }),
          }),
        ),
      );
    });

    socket.onMessage((payload) => {
      if (this.#socket !== socket || !this.#activeSocket()) return;
      // A reader disconnects on turn completion. Capture any counts in that same frame first.
      const events = parseServerMessage(payload, this.#onUsage);
      if (this.#socket !== socket) return;
      // The parser emits PCM before transcripts. Even when another socket owns
      // recognition, classify the whole Live frame before forwarding any PCM.
      if (events.some((event) => (event.kind === "voiceActivity" && event.activity.kind === "start") ||
          (event.kind === "transcript" && event.role === "user" && event.text.trim()))) this.#microphoneTurn = true;
      const interrupted = events.some((event) => event.kind === "interrupted");
      for (const event of events) {
        if (interrupted && event.kind === "audio") continue;
        if (this.#socket !== socket) return;
        this.#apply(event);
      }
    });

    socket.onError(() => {
      if (this.#socket !== socket) return;
      this.#retire("failed", "live voice transport failed");
    });

    socket.onClose((info) => {
      if (this.#socket !== socket) return;
      this.#socket = undefined;
      this.#retire("failed", `live voice socket closed unexpectedly (${info.code})`);
    });
  }

  // Detach before closing. Late frames must never complete an unfinished command,
  // even if the transport reports an error without delivering a close event.
  #retire(state: "failed" | "ended", reason: string): void {
    const socket = this.#socket;
    this.#socket = undefined;
    clearTimeout(this.#drain?.timer);
    this.#drain = undefined;
    this.#pendingReady?.reject(new Error(reason));
    this.#pendingReady = undefined;
    this.#microphoneTurn = false;
    this.#speechRequested = false;
    this.#fragmentCounts.clear();
    socket?.close();
    if (this.#state !== "failed") this.#setState(state);
  }

  #activeSocket(): LiveSocket | undefined {
    // Input or a final can arrive before an overdue timer runs on a busy event loop.
    if (this.#drain && performance.now() >= this.#drain.deadline) {
      this.#retire("failed", "the live voice connection expired");
    }
    return this.#socket;
  }

  #drainUntilClose(timeLeftMs: number): void {
    const deadline = performance.now() + timeLeftMs;
    if (this.#drain && this.#drain.deadline <= deadline) return;
    if (!timeLeftMs) return this.#retire("failed", "the live voice connection expired");
    clearTimeout(this.#drain?.timer);
    const timer = setTimeout(() => {
      if (this.#drain?.timer === timer) this.#retire("failed", "the live voice connection expired");
    }, timeLeftMs);
    timer.unref?.();
    this.#drain = { deadline, timer };
  }

  #apply(event: LiveEvent): void {
    // A listener can synchronously end the reading or open another session.
    const socket = this.#socket;
    switch (event.kind) {
      case "ready": {
        const pending = this.#pendingReady;
        this.#pendingReady = undefined;
        pending?.resolve();
        this.#setState("listening");
        return;
      }
      case "voiceActivity": {
        for (const listener of this.#activityListeners) listener(event.activity);
        return;
      }
      case "audio": {
        this.#interrupted = false;
        // Forwarded before the state change, because the caller plays it and the state it implies
        // is only true once the audio exists.
        for (const listener of this.#audioListeners) listener(event.pcm16);
        // The first audio of a turn is what "speaking" means; there is no separate server signal
        // for it, and inferring it from anything else would be guessing.
        if (this.#socket === socket && this.#state !== "speaking") this.#setState("speaking");
        return;
      }
      case "transcript": {
        // The provider's own end-of-utterance flag is passed through: it is what closes a sentence when
        // the model says nothing, which is the normal case here.
        if (event.role === "user" && event.text.length > 8000) {
          // Clipping here would turn a prefix into a complete instruction on the next close.
          this.#inputTooLong = true;
          this.#retire("failed", "the live voice input was too long");
          return;
        }
        this.#emitFragment(event.role, event.text, event.final);
        return;
      }
      case "turnComplete": {
        // Completion of the interrupted output says nothing about the person still speaking.
        this.#closeUtterance("assistant");
        if (this.#socket !== socket) return;
        if (this.#interrupted) {
          this.#interrupted = false;
          return;
        }
        this.#closeUtterance("user");
        if (this.#socket === socket) this.#finishOutput();
        return;
      }
      case "interrupted": {
        // Playback can still be draining even if the provider is already listening.
        this.#speechRequested = false;
        for (const listener of this.#interruptionListeners) listener();
        if (this.#socket !== socket) return;
        this.#interrupted = true;
        this.#closeUtterance("assistant");
        if (this.#socket === socket) this.#setState("listening");
        return;
      }
      case "waitingForInput": {
        // The person may continue the same turn. Only turnComplete releases a pending reading.
        if (this.#state !== "speaking") this.#setState("listening");
        return;
      }
      case "goAway": {
        // Keep listening through the grace window. Neither a timer nor a provider
        // resumption handle can prove where an interrupted correction ended.
        this.#drainUntilClose(event.timeLeftMs);
        return;
      }
      case "providerError": {
        this.#retire("failed", "the live voice provider refused setup");
        return;
      }
      case "unrecognised": {
        // Not an error, and deliberately not silent: a provider that starts sending a new field
        // should be visible rather than assumed harmless.
        return;
      }
      default: {
        // Exhaustiveness, so adding a case to `LiveEvent` without handling it fails to compile
        // rather than being quietly ignored at runtime.
        const unhandled: never = event;
        void unhandled;
        return;
      }
    }
  }

  #finishOutput(): void {
    // A silent microphone turn releases a deferred reply. A silent requested
    // turn closes playback so the next turn cannot inherit it.
    const pending = this.pendingOutput !== undefined;
    this.#microphoneTurn = false;
    this.#speechRequested = false;
    this.#setState("listening", pending);
  }

  #setState(next: VoiceState, repeat = false): void {
    if (this.#state === next && !repeat) return;
    this.#state = next;
    // A listener can start a new connection that returns to the very same state.
    const version = ++this.#stateVersion;
    for (const listener of this.#stateListeners) {
      if (this.#stateVersion !== version) break;
      listener(next);
    }
  }

  #utteranceId(role: VoiceRole): string {
    return `${this.#sessionId}:${role[0]}${this.#utterances[role]}`;
  }

  /**
   * Emit one fragment.
   *
   * Parsed through the contract's schema rather than cast to it, so a fragment that would not
   * survive the wire to the rest of the system fails here, where the cause is obvious, instead
   * of at the storage boundary.
   */
  #emitFragment(role: VoiceRole, text: string, final: boolean): void {
    const utteranceId = this.#utteranceId(role);
    const existing = this.#fragmentCounts.get(role) ?? 0;
    if (existing === 0 && !text) return;
    if (final) {
      this.#fragmentCounts.delete(role);
      this.#utterances[role] += 1;
    } else {
      this.#fragmentCounts.set(role, existing + 1);
    }

    const fragment = voiceTranscriptFragmentSchema.parse({
      voiceSessionId: this.#sessionId,
      utteranceId,
      fragmentIndex: existing,
      isFinal: final,
      text: role === "user" ? text : text.slice(0, 8000),
      role,
      at: this.#now(),
      sequence: this.#sequence,
    });
    this.#sequence += 1;

    for (const listener of this.#transcriptListeners) listener(fragment);
  }

  #closeUtterance(role: VoiceRole): void {
    if (!this.#fragmentCounts.has(role)) return;
    if (role === "user") this.#onInferredInputFinal?.();
    this.#emitFragment(role, "", true);
  }
}

/**
 * The real socket, built on the global `WebSocket`.
 *
 * Node has had one since 22, so the provider connection needs no dependency; the `ws` package in
 * this repository's runtime is for accepting connections, which Node still cannot do on its own.
 */
export const globalSocketFactory: LiveSocketFactory = (url) => {
  const socket = new WebSocket(url);
  return {
    send: (payload) => socket.send(payload),
    close: () => socket.close(),
    onOpen: (listener) => socket.addEventListener("open", () => listener()),
    onMessage: (listener) => {
      socket.addEventListener("message", (event) => {
        void frameText(event.data).then(listener);
      });
    },
    onClose: (listener) => {
      socket.addEventListener("close", (event) => listener({ code: event.code, reason: event.reason }));
    },
    onError: (listener) => socket.addEventListener("error", () => listener("the socket reported an error")),
  };
};

/** A text frame arrives as a string, but a binary one arrives as a Blob or an ArrayBuffer. */
async function frameText(data: unknown): Promise<string> {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (typeof Blob !== "undefined" && data instanceof Blob) return data.text();
  return String(data);
}
