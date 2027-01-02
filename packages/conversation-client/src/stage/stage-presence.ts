/**
 * What the parts of the stage tell each other, each drawn by a different part of the page: where the cards go, and what
 * the open voice session is doing.
 */
import { useSyncExternalStore } from "react";

import type { VoiceState } from "@clarkcant/contracts";

import { sameWords } from "./turn-view.ts";

function store<T>(initial: T): { get: () => T; set: (next: T) => void; use: () => T } {
  let value = initial;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const get = (): T => value;
  return {
    get,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    use: () => useSyncExternalStore(subscribe, get, () => initial),
  };
}

/** The places the stage keeps for what the transcript gives it. */
export interface StageSlots {
  /** The column beside the Orb, or above the other, for the first, third and fifth card. */
  readonly start: HTMLElement | null;
  readonly end: HTMLElement | null;
  /** The words beside the small Orb, while the chat is open. */
  readonly headline: HTMLElement | null;
  /** Open the chat drawer, where each step's arguments and result are. */
  readonly openChat: () => void;
}

const slots = store<StageSlots | undefined>(undefined);
export const showStageSlots = slots.set;
export const useStageSlots = slots.use;
/** Open the chat drawer, where the history is. Does nothing in the classic layout, which shows it already. */
export const openStageChat = (): void => slots.get()?.openChat();

const waiting = store(false);
/** Whether a card in the conversation waits for the person's answer. */
export const showStageWaiting = waiting.set;
export const useStageWaiting = waiting.use;

export interface StageVoice {
  readonly state: VoiceState;
  readonly muted: boolean;
  /** The session is out of the way, as a bar. */
  readonly collapsed: boolean;
  /** The words being heard now, while the sentence is still going. */
  readonly hearing: string | undefined;
  /** Open the whole voice screen. */
  readonly expand: () => void;
}

const voice = store<StageVoice | undefined>(undefined);
export const showStageVoice = voice.set;
export const useStageVoice = voice.use;

/** The sentences the microphone heard in this window, so a message can be said to have been spoken. */
const spoken = new Set<string>();

export function rememberSpoken(text: string): void {
  const words = sameWords(text);
  if (words !== "") spoken.add(words);
}

export function wasSpoken(text: string): boolean {
  return spoken.has(sameWords(text));
}
