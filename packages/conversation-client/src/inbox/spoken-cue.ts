import { useEffect, useRef, useState } from "react";

import { onDesktopAway, desktopIsAway } from "../desktop-away.ts";
import type { LocaleChoice } from "../i18n/locale.ts";
import { localVoice } from "../memory/speak-name.ts";

/**
 * The spoken delivery cue: one short sentence saying that there is a result, never what the result is.
 *
 * Spoken by a voice that runs on this computer, so nothing is sent anywhere, and never over the person: while they are
 * talking, here or on another screen, the cue waits and is said once when they stop, however many results arrived.
 */

/** How soon a cue held back for a talk on another screen is tried again. */
const ELSEWHERE_MS = 15_000;

export interface SpokenCueDeps {
  /** Says the sentence. False when this computer has no voice of its own for it. */
  say: () => boolean;
  /** Stops what is being said. */
  hush: () => void;
  /** The person is talking on this screen. */
  talkingHere: () => boolean;
  talkingElsewhere: () => Promise<boolean>;
  /** The computer is locked or asleep: a cue then is dropped, and the inbox keeps the result. */
  away: () => boolean;
  later: (run: () => void, ms: number) => () => void;
}

export interface SpokenCue {
  cue: () => void;
  /** Called when the person starts or stops talking here, or leaves the computer. */
  changed: () => void;
  stop: () => void;
}

export function createSpokenCue(deps: SpokenCueDeps): SpokenCue {
  let pending = false;
  let asking = false;
  let stopped = false;
  let cancelLater: (() => void) | undefined;

  const flush = async (): Promise<void> => {
    if (!pending || asking || stopped || deps.talkingHere()) return;
    if (deps.away()) {
      pending = false;
      return;
    }
    asking = true;
    cancelLater?.();
    cancelLater = undefined;
    const elsewhere = await deps.talkingElsewhere().catch(() => false);
    asking = false;
    if (stopped || !pending || deps.talkingHere() || deps.away()) return;
    if (elsewhere) {
      cancelLater = deps.later(() => void flush(), ELSEWHERE_MS);
      return;
    }
    pending = false;
    deps.say();
  };

  return {
    cue: () => {
      pending = true;
      void flush();
    },
    changed: () => {
      // The microphone must not hear Clark, and a locked computer stays quiet.
      if (deps.talkingHere() || deps.away()) deps.hush();
      void flush();
    },
    stop: () => {
      stopped = true;
      cancelLater?.();
      deps.hush();
    },
  };
}

const speechOf = (): SpeechSynthesis | undefined => (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;

/** The cue for one page. `available` says whether this computer has a voice of its own that could say it. */
export function useSpokenCue(input: {
  locale: LocaleChoice;
  text: string;
  talking: boolean;
  talkingElsewhere: () => Promise<boolean>;
}): { cue: () => void; available: () => boolean } {
  const latest = useRef(input);
  latest.current = input;
  const saying = useRef(false);
  const queue = useRef<SpokenCue | undefined>(undefined);
  const [port] = useState(() => {
    const voice = (): SpeechSynthesisVoice | undefined => localVoice(speechOf()?.getVoices() ?? [], latest.current.locale);
    return {
      cue: () => queue.current?.cue(),
      available: () => voice() !== undefined,
      say: (): boolean => {
        const speech = speechOf();
        const chosen = voice();
        if (speech === undefined || chosen === undefined) return false;
        const said = new SpeechSynthesisUtterance(latest.current.text);
        said.voice = chosen;
        said.lang = chosen.lang;
        saying.current = true;
        said.onend = () => (saying.current = false);
        speech.speak(said);
        return true;
      },
    };
  });
  useEffect(() => {
    const made = createSpokenCue({
      say: port.say,
      // Only what this cue is saying: another voice on the page is not its to stop.
      hush: () => {
        if (!saying.current) return;
        saying.current = false;
        speechOf()?.cancel();
      },
      talkingHere: () => latest.current.talking,
      talkingElsewhere: () => latest.current.talkingElsewhere(),
      away: () => desktopIsAway(),
      later: (run, ms) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    });
    queue.current = made;
    const unwatch = onDesktopAway(made.changed);
    return () => {
      unwatch();
      made.stop();
      queue.current = undefined;
    };
  }, [port]);
  useEffect(() => queue.current?.changed(), [input.talking]);
  return port;
}
