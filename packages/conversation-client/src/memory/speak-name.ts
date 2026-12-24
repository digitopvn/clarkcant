import { useEffect, useState } from "react";

import { onDesktopAway } from "../desktop-away.ts";
import type { LocaleChoice } from "../i18n/locale.ts";

/**
 * Saying a spelling aloud, with a voice this computer already has.
 *
 * Only a voice that speaks on the machine itself is used: some browsers offer voices that send the words to a service,
 * and how somebody's project sounds is not worth sending anywhere. With no such voice there is no button at all.
 */
export function localVoice(voices: readonly SpeechSynthesisVoice[], locale: LocaleChoice): SpeechSynthesisVoice | undefined {
  const matching = voices.filter((voice) => voice.localService && voice.lang.toLowerCase().split(/[-_]/u)[0] === locale);
  return matching.find((voice) => voice.default) ?? matching[0];
}

/** Speaks a text in the interface's language, or nothing when this computer has no voice of its own for it. */
export function useLocalVoice(locale: LocaleChoice): ((text: string) => void) | undefined {
  const [voice, setVoice] = useState<SpeechSynthesisVoice | undefined>(undefined);
  useEffect(() => {
    const speech = globalThis.speechSynthesis as SpeechSynthesis | undefined;
    if (speech === undefined) return;
    const look = (): void => { setVoice(localVoice(speech.getVoices(), locale)); };
    look();
    // Browsers fill the list after the page has loaded.
    speech.addEventListener("voiceschanged", look);
    const unwatch = onDesktopAway(() => { speech.cancel(); });
    return () => {
      unwatch();
      speech.removeEventListener("voiceschanged", look);
      speech.cancel();
    };
  }, [locale]);
  if (voice === undefined) return undefined;
  return (text) => {
    const said = new SpeechSynthesisUtterance(text);
    said.voice = voice;
    said.lang = voice.lang;
    globalThis.speechSynthesis.cancel();
    globalThis.speechSynthesis.speak(said);
  };
}
