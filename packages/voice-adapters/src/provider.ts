import type { RealtimeContextUpdate, VoiceCapabilities, VoiceState, VoiceTranscriptFragment } from "@clarkcant/contracts";

/** Speech boundaries in 16 kHz input samples from the start of the current provider stream. */
export type VoiceActivity = { kind: "start" | "end"; sample: number } | { kind: "invalid" };

/**
 * Host context stated to a running session.
 *
 * `replace`: a newer snapshot takes the place of the older one. `append`: what was sent stays, so withdrawing anything
 * means closing the session.
 */
export interface VoiceContextChannel {
  readonly mode: "append" | "replace";
  /** Resolves with the revision the provider acknowledged. Resolving is the only evidence that it was applied. */
  apply(update: RealtimeContextUpdate): Promise<{ revision: number }>;
}

/**
 * The seam every voice provider sits behind.
 *
 * Deliberately small, and deliberately unaware of any provider: the adapter owns the wire, the
 * session owns durable intent, and the two meet here. A provider swap is a new implementation of
 * this interface and nothing else, which is what makes the decision in
 * `docs/research/adr-001-gemini-live-provider.md` reversible rather than permanent.
 *
 * `tokenProvider` rather than a token, because a credential that is passed once at construction
 * tends to end up in a field a logger can reach. Asking for it at connect time keeps the window
 * in which it exists as short as the caller wants it to be.
 */
export interface VoiceProviderAdapter {
  /** A rejected input can contain a correction. Do not resume it through another transcript. */
  readonly inputTooLong?: boolean;
  /**
   * Mid-session context, only where support has been verified for the provider and model. Absent: nothing is sent.
   */
  readonly context?: VoiceContextChannel;
  readonly provider: string;
  /**
   * What this provider can do, as it reports it.
   *
   * Read by the surface before it draws a control. A provider that cannot select a voice says so here,
   * and the surface then shows no selector rather than one that changes nothing.
   */
  readonly capabilities: VoiceCapabilities;
  /**
   * Which turn can still produce audio, even before the first frame.
   * Microphone input wins if it overlaps a requested reading.
   * Providers that report this notify listeners of "listening" when the turn
   * clears, including when it produced no audio and the state did not change.
   */
  readonly pendingOutput?: "microphone" | "speech" | undefined;
  connect(input: { sessionId: string; tokenProvider: () => Promise<string> }): Promise<void>;
  disconnect(): Promise<void>;
  sendAudio(frame: Uint8Array): void;
  /**
   * Say this text, in the provider's voice.
   *
   * The words belong to whoever produced the reply and the voice belongs to the provider, so the
   * call carries the exact text and nothing else: it is not a prompt, and nothing in it invites the
   * model to add, rephrase, answer or comment. Reading a reply aloud is the whole of its job, which
   * is why the reply itself is produced somewhere else.
   */
  speak(text: string): void;
  /**
   * Send user input text to the live session (for testing).
   *
   * Used by live-provider tests to inject utterances that the real model processes like spoken input.
   * The model receives this as a user message and responds, allowing test verification of routing
   * decisions. Not all providers may support this; it is optional per provider.
   */
  sendUserText?(text: string): void;
  /**
   * Audio coming back from the provider, as PCM16 at the provider's output rate.
   *
   * A callback rather than a queue the caller polls: the caller is a socket that has to forward
   * each chunk as it arrives, and a queue would add a polling interval to the one path where
   * latency is the whole experience.
   */
  onAudio(listener: (pcm16: Uint8Array) => void): () => void;
  /** Discard queued output on barge-in. A normal turn ending leaves its audio to play out. */
  onPlaybackInterrupted?(listener: () => void): () => void;
  /** Activity arrives independently of transcripts, sometimes after a final fragment. */
  onVoiceActivity?(listener: (event: VoiceActivity) => void): () => void;
  /** Provider events, already normalised to app shapes by this adapter. */
  onTranscript(listener: (fragment: VoiceTranscriptFragment) => void): () => void;
  onStateChange(listener: (state: VoiceState) => void): () => void;
  setMuted(muted: boolean): void;
}
