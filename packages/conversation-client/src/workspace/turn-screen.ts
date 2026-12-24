import { mayAskCanvas, mayMeanScreen, readCaptureWords, readTurnWords, takesBackLast, type TurnCaptureRefusal, type TurnSnapshot, type TurnTargets } from "@clarkcant/contracts";

import type { Press } from "./turn-presses.ts";
import { createScreenMemory } from "./turn-snapshot.ts";

/**
 * What this page can say about its screen to whoever has to know what a sentence points at.
 *
 * Speech and typing both ask here, so "xóa cái bên trái" means the same thing said or written. A spoken sentence asks
 * for the moment it began; a typed one is about the screen it was sent from.
 */

/** Often enough that a sentence begun just after a change is not taken to be about the screen before it. */
const LOOK_MS = 250;
/** A change that the canvas reports is looked at once it has been drawn. */
const DRAWN_MS = 50;

export type TurnMarks = Pick<TurnTargets, "state" | "targets">;
export interface TurnCaptures {
  /** The pictures that were meant. With `unsure`, the ones to ask about: they are not what was asked for until one is chosen. */
  attachmentIds: string[];
  refused: TurnCaptureRefusal | null;
}

export interface TurnScreen {
  readonly clientId: string;
  /** Remembers the screen and hears presses until the returned call, which forgets all of it. */
  remember: (onPress: (press: Press) => void) => () => void;
  /** The screen at a moment (`performance.now()`), or `null` for a page that does not know. */
  at: (time: number | null) => TurnSnapshot | null;
  /** For a typed message: the screen it is sent from, and only when its words point at something or ask something of the canvas in front. */
  forMessage: (text: string) => { snapshot: TurnSnapshot; captures: number | null | undefined; about?: string | undefined } | undefined;
  /** Stores the newest pictures of the folder the person allowed as files of this conversation: those `about` something, when it was said. */
  captures: (conversationId: string, count: number | null, about?: string) => Promise<TurnCaptures>;
  show: (marks: TurnMarks) => void;
}

export interface TurnScreenDeps {
  clientId: string;
  read: () => TurnSnapshot | null;
  /** Ends a movement of the view that is still being drawn. On the way, something else is the one on the left. */
  settle?: () => void;
  /** Whether numbers are up. Then a sentence can be about them without a word that points. */
  numbered?: () => boolean;
  /** Calls back whenever the canvas has changed. */
  onChange: (changed: () => void) => () => void;
  watchPresses: (heard: (press: Press) => void) => () => void;
  captures: TurnScreen["captures"];
  show: TurnScreen["show"];
  now?: () => number;
}

export function createTurnScreen({ clientId, read, settle, numbered = () => false, onChange, watchPresses, captures, show, now = () => performance.now() }: TurnScreenDeps): TurnScreen {
  const memory = createScreenMemory();
  const look = (since?: number): void => {
    const snapshot = read();
    if (snapshot !== null) memory.add(snapshot, now(), since);
  };
  return {
    clientId,
    remember(onPress) {
      let changed: ReturnType<typeof setTimeout> | undefined;
      look();
      const timer = setInterval(look, LOOK_MS);
      const stopHearing = onChange(() => {
        if (changed !== undefined) return;
        const since = now();
        changed = setTimeout(() => {
          changed = undefined;
          look(since);
        }, DRAWN_MS);
      });
      const stopWatching = watchPresses(onPress);
      return () => {
        clearInterval(timer);
        clearTimeout(changed);
        stopHearing();
        stopWatching();
        memory.clear();
      };
    },
    at: memory.at,
    forMessage(text) {
      const pictures = readCaptureWords(text);
      const points = pictures !== undefined || numbered() || readTurnWords(text) !== undefined;
      // What is called by its name can only be meant with the canvas in front. Whether it is there is for the node to find out.
      if (!points && !mayMeanScreen(text) && !mayAskCanvas(text)) return undefined;
      settle?.();
      const snapshot = read();
      // A take-back says which screen it is said at even from the conversation: another screen's change is not this one's to undo.
      return snapshot === null || (!points && !takesBackLast(text) && snapshot.surface !== "canvas") ? undefined : { snapshot, captures: pictures?.count, ...(pictures?.about !== undefined && { about: pictures.about }) };
    },
    captures,
    show,
  };
}
