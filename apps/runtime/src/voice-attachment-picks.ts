import {
  VOICE_ATTACHMENT_PICK_VERSION,
  type AttachmentRef,
  voiceAttachmentPickSchema,
  voiceAttachmentPicksFrozenSchema,
} from "@clarkcant/contracts";
import type { VoiceActivity } from "@clarkcant/voice-adapters";

import { PRESS_RESPONSE_MS, PressTimeline } from "./press-timeline.ts";

/** Single socket, single utterance. Keep the selected revisions, never a pointer or audio history. */
export class VoiceAttachmentPicks {
  readonly #available: Map<string, AttachmentRef>;
  readonly #chosen = new Map<string, AttachmentRef>();
  readonly #timeline = new PressTimeline();
  #first: { sample: number; at: number } | undefined;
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
    if (!this.#timeline.audio(bytes)) return false;
    // A button press between two chunks may fall anywhere in the next chunk.
    if (this.#first) this.#lastUpperBound ??= this.#timeline.through;
    return this.#fresh();
  }

  activity(event: VoiceActivity): boolean {
    if (event.kind === "invalid" || this.#speechEnded || !Number.isSafeInteger(event.sample) ||
      event.sample < 0 || event.sample > this.#timeline.through) return false;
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
    // Timers may fire late on a busy node. A delayed frame cannot extend either wait.
    return !this.#first || (performance.now() <= this.#responseDeadline && this.#timeline.recent(this.#first));
  }

  pick(input: unknown): boolean {
    const parsed = voiceAttachmentPickSchema.safeParse(input);
    if (!parsed.success || this.#frozen || this.#speechEnded || !this.#fresh()) return false;
    const { attachmentId, since, through, sequence, selected } = parsed.data;
    const ref = this.#available.get(attachmentId);
    // Consecutive worklet markers can still describe DOM presses delivered out of order.
    if (!ref || !this.#timeline.follows({ sequence, since, through }, this.#speechStart) ||
      selected === this.#chosen.has(attachmentId)) return false;
    this.#first ??= { sample: since, at: performance.now() };
    this.#lastUpperBound = undefined;
    this.#timeline.take({ sequence, since });
    if (selected) this.#chosen.set(attachmentId, ref);
    else this.#chosen.delete(attachmentId);
    return true;
  }

  /** Freeze synchronously, before language normalization or any earlier queued work. A gesture
   * still crossing the wire must invalidate the proposal instead of silently dropping the last file. */
  freeze(send: (frame: unknown) => boolean): Promise<AttachmentRef[] | undefined> | undefined {
    if (this.#frozen || !this.#timeline.through || !this.#chosen.size || !this.#fresh()) return;
    this.#frozen = true;
    const refs = [...this.#chosen.values()];
    return new Promise((resolve) => {
      this.#responseDeadline = performance.now() + PRESS_RESPONSE_MS;
      let timeout = setTimeout(() => this.cancel(), PRESS_RESPONSE_MS);
      this.#respond = (matched) => {
        clearTimeout(timeout);
        this.#respond = undefined;
        this.#propose = undefined;
        resolve(matched ? refs : undefined);
      };
      this.#propose = () => {
        clearTimeout(timeout);
        this.#responseDeadline = performance.now() + PRESS_RESPONSE_MS;
        timeout = setTimeout(() => this.cancel(), PRESS_RESPONSE_MS);
        if (!send({
          type: "freeze-attachment-picks", version: VOICE_ATTACHMENT_PICK_VERSION,
          sequence: this.#timeline.sequence, attachmentIds: [...this.#chosen.keys()],
        })) this.cancel();
      };
      // Dedicated transcription can finalize text before the corresponding audio endpoint arrives.
      if (this.#speechEnded) this.#propose();
    });
  }

  confirm(input: unknown): boolean {
    const parsed = voiceAttachmentPicksFrozenSchema.safeParse(input);
    if (!this.#speechEnded || !this.#respond || !this.#fresh() || !parsed.success || parsed.data.sequence !== this.#timeline.sequence) return false;
    const ids = parsed.data.attachmentIds;
    if (ids.length !== this.#chosen.size || ![...this.#chosen.keys()].every((id, i) => id === ids[i])) return false;
    this.#respond(true);
    return true;
  }

  cancel(): void {
    this.#respond?.(false);
  }
}
