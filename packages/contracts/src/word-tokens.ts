import { foldRecallText } from "./scene-recall.ts";

/** The words of a sentence, for the readers that look at what was said and never at what is on the screen. */
export interface Token {
  word: string;
  folded: string;
  /** Whether a comma, a full stop or the like stood after it. A transcript may have none, so nothing may depend on one being there. */
  pause: boolean;
}

export const tokensOf = (text: string): Token[] =>
  Array.from(text.normalize("NFC").toLowerCase().matchAll(/([\p{L}\p{N}\p{M}]+)([^\p{L}\p{N}\p{M}]*)/gu), ([, word = "", after = ""]) => ({
    word,
    folded: foldRecallText(word),
    pause: /[,.;:!?…](?=\s|$)|[–—\n]/u.test(after),
  }));

/**
 * One word as it was written, or without any marks when the transcriber dropped them. "Đỏ" is not "đó": a word written
 * with marks is only ever the word it says.
 */
export const same = (token: Token | undefined, written: string): boolean =>
  token !== undefined && (token.word === written || (token.word === token.folded && token.folded === foldRecallText(written)));

export const phrases = (list: string): string[][] =>
  list
    .split(",")
    .map((phrase) => phrase.trim().split(/\s+/))
    .sort((a, b) => b.length - a.length);

/** How many tokens from `at` one of these phrases takes, the longest first, or 0. */
export function taken(tokens: readonly Token[], at: number, among: readonly (readonly string[])[]): number {
  return among.find((phrase) => phrase.every((word, offset) => same(tokens[at + offset], word)))?.length ?? 0;
}
