import {
  VOICE_ATTACHMENT_PICK_VERSION,
  type AttachmentRef,
  voiceAttachmentPickSchema,
  voiceAttachmentPicksFrozenSchema,
} from "@clarkcant/contracts";
import type { VoiceActivity } from "@clarkcant/voice-adapters";

// A provider final may arrive late. Bound explicit picks by elapsed time and audio, independently.
const WINDOW_MS = 15_000;
const RESPONSE_MS = 4000;

/** Single socket, single utterance. Keep the selected revisions, never a pointer or audio history. */
export class VoiceAttachmentPicks {
  readonly #available: Map<string, AttachmentRef>;
  readonly #chosen = new Map<string, AttachmentRef>();
  #through = 0;
  #sequence = 0;
  #first: { sample: number; at: number } | undefined;
  #lastLowerBound = 0;
  #lastUpperBound: number | undefined;
  #speechStart: number | undefined;
  #speechEnded = false;
  #frozen = false;
  #responseDeadline = Infinity;
  #propose: (() => void) | undefined;
  #respond: ((matched: boolean) => void) | undefined;

  constructor(refs: ReadonlyArray<AttachmentRef>) {
    this.#available = new Map(refs.map((ref) => [ref.attachmentId, ref]));
  }

  audio(bytes: number): boolean {
    if (!bytes || bytes > 512 * 1024 || bytes % 2 !== 0) return false;
    this.#through += bytes / 2;
    // A button press between two chunks may fall anywhere in the next chunk.
    if (this.#first) this.#lastUpperBound ??= this.#through;
    return this.#fresh();
  }

  activity(event: VoiceActivity): boolean {
    if (event.kind === "invalid" || this.#speechEnded || !Number.isSafeInteger(event.sample) ||
      event.sample < 0 || event.sample > this.#through) return false;
    if (event.kind === "start") {
      if (this.#speechStart !== undefined || (this.#first && this.#first.sample < event.sample)) return false;
      this.#speechStart = event.sample;
      return true;
    }
    // The recognizer may report both edges long after the audio. Every toggle, including
    // corrections, must fit inside one measured interval. A second start is ambiguous.
    if (this.#speechStart === undefined || event.sample <= this.#speechStart ||
      this.#lastUpperBound === undefined || this.#lastUpperBound > event.sample || !this.#fresh()) return false;
    this.#speechEnded = true;
    this.#propose?.();
    return true;
  }

  #fresh(): boolean {
    const now = performance.now();
    // Timers may fire late on a busy node. A delayed frame cannot extend either wait.
    return !this.#first || (now <= this.#responseDeadline && now - this.#first.at <= WINDOW_MS &&
      this.#through - this.#first.sample <= WINDOW_MS * 16);
  }

  pick(input: unknown): boolean {
    const parsed = voiceAttachmentPickSchema.safeParse(input);
    if (!parsed.success || this.#frozen || this.#speechEnded || !this.#fresh()) return false;
    const { attachmentId, since, through, sequence, selected } = parsed.data;
    const ref = this.#available.get(attachmentId);
    // Consecutive worklet markers can still describe DOM presses delivered out of order.
    if (!ref || since > through || since < (this.#speechStart ?? 0) || since < this.#lastLowerBound ||
      through !== this.#through || sequence !== this.#sequence + 1 ||
      selected === this.#chosen.has(attachmentId)) return false;
    this.#first ??= { sample: since, at: performance.now() };
    this.#lastLowerBound = since;
    this.#lastUpperBound = undefined;
    this.#sequence = sequence;
    if (selected) this.#chosen.set(attachmentId, ref);
    else this.#chosen.delete(attachmentId);
    return true;
  }

  /** Freeze synchronously, before language normalization or any earlier queued work. A gesture
   * still crossing the wire must invalidate the proposal instead of silently dropping the last file. */
  freeze(send: (frame: unknown) => boolean): Promise<AttachmentRef[] | undefined> | undefined {
    if (this.#frozen || !this.#through || !this.#chosen.size || !this.#fresh()) return;
    this.#frozen = true;
    const refs = [...this.#chosen.values()];
    return new Promise((resolve) => {
      this.#responseDeadline = performance.now() + RESPONSE_MS;
      let timeout = setTimeout(() => this.cancel(), RESPONSE_MS);
      this.#respond = (matched) => {
        clearTimeout(timeout);
        this.#respond = undefined;
        this.#propose = undefined;
        resolve(matched ? refs : undefined);
      };
      this.#propose = () => {
        clearTimeout(timeout);
        this.#responseDeadline = performance.now() + RESPONSE_MS;
        timeout = setTimeout(() => this.cancel(), RESPONSE_MS);
        if (!send({
          type: "freeze-attachment-picks", version: VOICE_ATTACHMENT_PICK_VERSION,
          sequence: this.#sequence, attachmentIds: [...this.#chosen.keys()],
        })) this.cancel();
      };
      // Dedicated transcription can finalize text before the corresponding audio endpoint arrives.
      if (this.#speechEnded) this.#propose();
    });
  }

  confirm(input: unknown): boolean {
    const parsed = voiceAttachmentPicksFrozenSchema.safeParse(input);
    if (!this.#speechEnded || !this.#respond || !this.#fresh() || !parsed.success || parsed.data.sequence !== this.#sequence) return false;
    const ids = parsed.data.attachmentIds;
    if (ids.length !== this.#chosen.size || ![...this.#chosen.keys()].every((id, i) => id === ids[i])) return false;
    this.#respond(true);
    return true;
  }

  cancel(): void {
    this.#respond?.(false);
  }
}
