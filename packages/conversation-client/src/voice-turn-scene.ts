import { TURN_SCENE_LIMITS, TURN_SCENE_VERSION, turnSceneFromNodeSchema, type TurnSceneFromPage, type TurnSceneOffer } from "@clarkcant/contracts";

import type { TurnScreen } from "./workspace/turn-screen.ts";

/**
 * The page's half of "what was meant when they began to speak".
 *
 * The node hears speech begin in the audio and asks what was on the screen at that sample. The page knows when each piece
 * of audio left, so it can turn a sample into a moment and look that moment up. A press is placed the same way round:
 * by the audio sent before it, and by the audio the capture thread had passed when it answered a marker.
 *
 * Nothing here reads words. It answers what it is asked, once, and forgets everything when the microphone is muted.
 */

const SAMPLES_PER_MS = 16;
/** Audio sent is remembered this long, as long as the screen is. */
const KEPT_MS = 20_000;
/** Noise that never became words is not part of a sentence begun this long after it. The node leaves it out as well. */
const STALE_NOISE_MS = 5_000;

interface Marked {
  marker: number;
  since: number;
  ref: string;
  label: string;
}

export interface VoiceTurnScene {
  /** For the first frame of the session. */
  offer: TurnSceneOffer;
  /** The node understands this, so the page starts to remember. */
  begin: () => void;
  /** One piece of audio has just left. */
  sent: (samples: number) => void;
  /** The capture thread answered a marker. `false` when it was not one of these. */
  marked: (marker: number) => boolean;
  /** A frame from the node. `false` when it was not one of these. */
  frame: (control: Record<string, unknown>) => boolean;
  setMuted: (muted: boolean) => void;
  /** Words that are not final yet have come: what is being said is a sentence, however long it takes. */
  words: () => void;
  /** When the words that are final now began to be said (`performance.now()`), as far as is known. */
  began: () => number | undefined;
  stop: () => void;
}

export function createVoiceTurnScene(deps: {
  screen: TurnScreen;
  conversationId: string;
  send: (frame: TurnSceneFromPage) => void;
  /** Asks the capture thread to answer with this number, in order with the audio. Negative, to tell it from a file's. */
  mark: (marker: number) => void;
  now?: () => number;
}): VoiceTurnScene {
  const { screen, conversationId, send, mark, now = () => performance.now() } = deps;
  const version = TURN_SCENE_VERSION;
  let through = 0;
  /** What had left by the time the oldest remembered piece did. */
  let before = 0;
  const frames: { at: number; through: number }[] = [];
  let pending: Marked[] = [];
  let markers = 0;
  let sequence = 0;
  let asked: number[] = [];
  let begun = false;
  let forget: (() => void) | undefined;
  /** When it last began to listen, once the screen had been looked at. */
  let listening = 0;
  /** When each stretch of speech began whose words are not final yet. */
  let beginnings: number[] = [];
  /** Whether words have come since the first of those. */
  let worded = false;

  const answerPresses = (): void => {
    if (pending.length > 0) return;
    for (const turn of asked) send({ type: "turn-presses-sent", version, turn, sequence });
    asked = [];
  };
  const start = (): void => {
    if (forget !== undefined) return;
    forget = screen.remember(({ ref, label, at }) => {
      if (pending.length >= TURN_SCENE_LIMITS.presses) return;
      markers += 1;
      const since = frames.findLast((frame) => frame.at < at)?.through ?? before;
      pending.push({ marker: markers, since, ref, label: label.slice(0, TURN_SCENE_LIMITS.labelChars) });
      mark(-markers);
    });
    listening = now();
  };
  const drop = (): void => {
    forget?.();
    forget = undefined;
    pending = [];
    // Whoever waits is told that nothing more is coming.
    answerPresses();
  };
  /**
   * When a sample was heard. Before what is remembered, or ahead of what has left, there is no such moment.
   *
   * A piece can arrive a little sooner than it takes to say, which would date its first samples to before the microphone
   * was open. Someone who speaks at once spoke to the screen that was there when it opened.
   */
  const momentOf = (sample: number | null): number | null => {
    const frame = sample === null ? undefined : frames.find((entry) => entry.through >= sample);
    if (frame === undefined || sample === null || sample < before) return null;
    const heard = frame.at - (frame.through - sample) / SAMPLES_PER_MS;
    return frame.at < listening ? heard : Math.max(heard, listening);
  };

  return {
    offer: { version, clientId: screen.clientId },
    begin() {
      begun = true;
      start();
    },
    sent(samples) {
      through += samples;
      const at = now();
      frames.push({ at, through });
      while (frames[0] !== undefined && at - frames[0].at > KEPT_MS) before = frames.shift()?.through ?? before;
    },
    marked(marker) {
      if (marker >= 0) return false;
      if (pending[0]?.marker !== -marker) return true;
      const [{ since, ref, label }] = pending.splice(0, 1) as [Marked];
      // Counted as it leaves, so one that was dropped by a mute leaves no hole behind it.
      sequence += 1;
      send({ type: "turn-press", version, clientId: screen.clientId, sequence, since, through, ref, label });
      answerPresses();
      return true;
    },
    frame(control) {
      const parsed = turnSceneFromNodeSchema.safeParse(control);
      if (!parsed.success) return typeof control["type"] === "string" && control["type"].startsWith("turn-");
      const message = parsed.data;
      if (message.type === "turn-targets") screen.show({ state: message.state, targets: message.targets });
      else if (message.type === "turn-scene-ask") {
        const moment = momentOf(message.sample);
        if (moment !== null) beginnings = [...beginnings.filter((at) => worded || moment - at <= STALE_NOISE_MS), moment];
        send({ type: "turn-scene", version, turn: message.turn, snapshot: forget === undefined ? null : screen.at(moment) });
      }
      else if (message.type === "turn-presses-ask") {
        asked.push(message.turn);
        answerPresses();
      } else {
        const { turn } = message;
        void screen.captures(conversationId, message.count, message.about).then(
          (captures) => send({ type: "turn-captures", version, turn, ...captures } as TurnSceneFromPage),
          () => send({ type: "turn-captures", version, turn, attachmentIds: [], refused: "failed" }),
        );
      }
      return true;
    },
    words: () => void (worded = true),
    began() {
      // The earliest: speech that paused and went on is one sentence.
      const first = beginnings.length === 0 ? undefined : Math.min(...beginnings);
      beginnings = [];
      worded = false;
      return first;
    },
    setMuted(muted) {
      beginnings = [];
      worded = false;
      if (muted) drop();
      else if (begun) start();
    },
    stop() {
      begun = false;
      drop();
    },
  };
}
