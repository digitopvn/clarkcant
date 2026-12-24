import type { TurnVerb, TurnWords } from "@clarkcant/contracts";

import type { TurnEvidence, TurnTarget } from "./resolve.ts";

/**
 * A question about which thing was meant, while it waits for its answer.
 *
 * It keeps the sentence it is about, so the answer finishes what was asked for instead of starting over. It is held in
 * memory for one conversation, taken when anything is said or typed there, and gone after two minutes. Taking it is what
 * makes an answer count once: the same words again find no question.
 */
export interface TargetQuestion {
  sentence: string;
  words: TurnWords;
  evidence: TurnEvidence;
  /** What each thing the sentence names was found to be. The one at `at` is what is being asked. */
  settled: (TurnTarget[] | undefined)[];
  at: number;
  kind: "which" | "gone" | "changed";
  options: TurnTarget[];
  /** Already asked about. Nothing is asked twice. */
  asked: readonly number[];
  /** The sentence corrects the one before it, which was carried out and is taken back when this is. */
  instead?: true;
}

const ANSWER_MS = 120_000;
const HELD_MAX = 100;

/** Questions of one kind while they wait, one for each conversation. */
function shelf<Question>() {
  const waiting = new Map<string, { question: Question; until: number }>();
  return {
    ask(conversationId: string, question: Question, now: number): void {
      waiting.delete(conversationId);
      waiting.set(conversationId, { question, until: now + ANSWER_MS });
      for (const [id, held] of waiting) if (held.until <= now || waiting.size > HELD_MAX) waiting.delete(id);
    },
    take(conversationId: string, now: number): Question | undefined {
      const held = waiting.get(conversationId);
      waiting.delete(conversationId);
      return held !== undefined && held.until > now ? held.question : undefined;
    },
    waits: (conversationId: string, now: number): boolean => (waiting.get(conversationId)?.until ?? 0) > now,
    drop: (conversationId: string): void => void waiting.delete(conversationId),
  };
}

/**
 * What the last sentence did on the canvas and the screen it was said at, while the next one may still take it back or
 * say what was meant instead. `clientId` is missing only when the screen that carried it out did not name itself.
 */
const dones = shelf<{ verb: TurnVerb | "change"; clientId: string | undefined }>();
export const keepDone = dones.ask;
export const takeDone = dones.take;

const targets = shelf<TargetQuestion>();
export const askTarget = targets.ask;
export const takeTargetQuestion = targets.take;
export const targetAsked = targets.waits;
/** Nothing waits any more in this conversation. Muting does not do this: a question can also be answered by typing or by a press. */
export const dropTargetQuestion = targets.drop;

/** Which of the pictures just taken were meant, while it waits. The pictures are files of the conversation and nobody has been given them. */
export interface PictureQuestion {
  sentence: string;
  evidence: TurnEvidence | undefined;
  attachmentIds: readonly string[];
}
const pictures = shelf<PictureQuestion>();
export const askPictures = pictures.ask;
export const takePictureQuestion = pictures.take;
