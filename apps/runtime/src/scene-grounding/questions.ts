import type { TurnWords } from "@clarkcant/contracts";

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
}

const ANSWER_MS = 120_000;
const HELD_MAX = 100;
const waiting = new Map<string, { question: TargetQuestion; until: number }>();

export function askTarget(conversationId: string, question: TargetQuestion, now: number): void {
  waiting.delete(conversationId);
  waiting.set(conversationId, { question, until: now + ANSWER_MS });
  for (const [id, held] of waiting) if (held.until <= now || waiting.size > HELD_MAX) waiting.delete(id);
}

export function takeTargetQuestion(conversationId: string, now: number): TargetQuestion | undefined {
  const held = waiting.get(conversationId);
  waiting.delete(conversationId);
  return held !== undefined && held.until > now ? held.question : undefined;
}

export const targetAsked = (conversationId: string, now: number): boolean => (waiting.get(conversationId)?.until ?? 0) > now;
/** Nothing waits any more in this conversation. Muting does not do this: a question can also be answered by typing or by a press. */
export const dropTargetQuestion = (conversationId: string): void => void waiting.delete(conversationId);
