import { foldRecallText, readRecallQuery, readTurnWords, splitTurnVerb, withoutNumberMarks, type TurnVerb } from "@clarkcant/contracts";

/**
 * Whether what was said next only answers "which one?".
 *
 * A question about removing something waits for its answer while the person may already be talking about something else.
 * "Đừng xóa ảnh núi", "gửi ảnh núi cho Nam" and "ảnh núi chụp ở đâu?" all name one of the things that were asked about,
 * and none of them is a yes to removing it. So a sentence is an answer only when every word of it is part of saying which:
 * one word that is not understood may be the one that reverses it.
 */

/** Said before the answer itself. */
const LEAD = /^(?:(?:ừ|ờ|à|vâng|dạ|ý tôi là|ý mình là|là|yes|yeah|ok|okay|i mean|it's|it’s|that's|that’s)(?=[\s,.:])[\s,.:]+)+/iu;
/** Words around a name that add nothing to it. */
const AROUND = new Set("cai chiec tam buc muc mon the o nay do kia ay no day ne chu la a an one ones thing item card this that it".split(" "));
/** Two of those that say something else as they are written: "no" is not "nọ", and "à" at the end asks back. */
const NOT_AROUND: ReadonlyMap<string, string> = new Map([["no", "no"], ["à", "a"]]);

export interface Answer {
  /** The words that say which, folded for reading numbers in. */
  which: string;
  /** Whether they are only a name of these, a place or a pointing word. */
  names: (said: readonly (string | null)[]) => boolean;
}

/** `undefined` when it asks for something else to be done than what the question is about. */
export function readAnswer(text: string, verb: TurnVerb | null): Answer | undefined {
  const bare = text.normalize("NFC").trim().replace(LEAD, "");
  const { verb: said, rest } = splitTurnVerb(bare);
  if (said !== null && said !== "select" && said !== verb) return undefined;
  return {
    which: rest,
    names(known) {
      if (readTurnWords(said === null ? `chọn ${bare}` : bare)?.verb != null) return true;
      const turned = new Set(bare.toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).flatMap((word) => NOT_AROUND.get(word) ?? []));
      const words = new Set(known.flatMap((name) => foldRecallText(name ?? "").split(" ")));
      return withoutNumberMarks(rest).split(" ").every((word) => words.has(word) || (AROUND.has(word) && !turned.has(word)) || readRecallQuery(word).terms.some((term) => term.looks.length > 0));
    },
  };
}
