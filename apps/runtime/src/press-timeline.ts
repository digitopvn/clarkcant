/**
 * When something was pressed, on the clock of what was being said.
 *
 * A page and a node do not share a clock, and a press and the audio around it reach the node over different paths. So a
 * press is placed by audio: how many samples the page had sent before it, and how many when the audio thread answered.
 * Both numbers are counted again here, and a press that does not follow the one before it is refused rather than guessed
 * at. Files chosen while speaking and things pressed on the canvas are placed by this one count.
 */

/** A transcript may come late. Presses are still used this long after the first of them, by the clock and by the audio. */
export const PRESS_WINDOW_MS = 15_000;
/** How long the page has to answer a question about its own presses. */
export const PRESS_RESPONSE_MS = 4_000;
/** Audio arrives as 16-bit mono at 16 kHz. */
export const SAMPLES_PER_MS = 16;
const LARGEST_FRAME = 512 * 1024;

export interface PressMark {
  sequence: number;
  since: number;
  through: number;
}

export class PressTimeline {
  #through = 0;
  #sequence = 0;
  #since = 0;

  /** Samples received so far. */
  get through(): number {
    return this.#through;
  }

  /** The number of the last press that was taken. */
  get sequence(): number {
    return this.#sequence;
  }

  /** One frame of audio. `false` when it is not one. */
  audio(bytes: number): boolean {
    if (!bytes || bytes > LARGEST_FRAME || bytes % 2 !== 0) return false;
    this.#through += bytes / 2;
    return true;
  }

  /** Whether this press comes straight after the last one taken and was marked by the audio that has arrived. */
  follows({ sequence, since, through }: PressMark, notBefore = 0): boolean {
    return since <= through && since >= notBefore && since >= this.#since && through === this.#through && sequence === this.#sequence + 1;
  }

  take({ sequence, since }: Pick<PressMark, "sequence" | "since">): void {
    this.#sequence = sequence;
    this.#since = since;
  }

  /** Whether a press is still recent enough for what is being said now. */
  recent(press: { sample: number; at: number }): boolean {
    return performance.now() - press.at <= PRESS_WINDOW_MS && this.#through - press.sample <= PRESS_WINDOW_MS * SAMPLES_PER_MS;
  }
}
