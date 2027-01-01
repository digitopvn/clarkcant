import { STUDIO_LIBRARY_SENTENCES } from "./artifact-kinds-studio.ts";
import { selfWordForms } from "./self-words.ts";

/**
 * The sentences that open the library.
 *
 * Only a whole sentence counts, so "open my documents" is the app's and "open my documents folder in the terminal"
 * stays a request for work. The words are the ones people already use: nobody has to know what the library is called.
 *
 * Kept apart from the phrase table because "của tôi" is part of what these ask. The table reads it as courtesy and
 * trims it, which would let "mở tài liệu giúp tôi" (help me open a document) through as this command.
 */

/** Bare spellings: lower case, without tone marks, as `normaliseIntentText` writes them. */
const LIBRARY_SENTENCES: ReadonlySet<string> = new Set([
  ...STUDIO_LIBRARY_SENTENCES,
  "open my documents",
  "show my documents",
  "my documents",
  "open my library",
  "show my library",
  "open my spreadsheets",
  "show my spreadsheets",
  "open my sheets",
  "show my sheets",
  "mo bang tinh cua toi",
  "xem bang tinh cua toi",
  "mo cac bang tinh cua toi",
  "open the library",
  "open library",
  "open artifacts",
  "open my artifacts",
  "show my artifacts",
  "show what we made",
  "show me what we made",
  "mo tai lieu cua toi",
  "xem tai lieu cua toi",
  "mo cac tai lieu cua toi",
  "xem cac tai lieu cua toi",
  "tai lieu cua toi",
  "mo thu vien",
  "xem thu vien",
  "mo thu vien cua toi",
  "xem thu vien cua toi",
  "mo artifact",
  "mo nhung gi toi da tao",
  "xem nhung gi toi da tao",
].flatMap(selfWordForms));

/** Courtesy that does not change what was asked. */
const POLITE_ENDINGS: readonly string[] = [" giup toi", " cho toi", " di", " nhe", " nha", " please", " for me"].flatMap(selfWordForms);

/** A normalised sentence without its punctuation and courtesy, for a command that only counts as a whole sentence. */
export function bareSentence(normalised: string): string {
  const unpunctuated = (text: string): string => text.replace(/[.!?,;:]+$/g, "").trim();
  let sentence = unpunctuated(normalised);
  for (let changed = true; changed; ) {
    changed = false;
    for (const ending of POLITE_ENDINGS) {
      if (sentence.endsWith(ending)) {
        sentence = unpunctuated(sentence.slice(0, -ending.length));
        changed = true;
      }
    }
  }
  return sentence;
}

/** Whether a normalised sentence asks, as a whole, for the library. */
export function asksForLibrary(normalised: string): boolean {
  return LIBRARY_SENTENCES.has(bareSentence(normalised));
}
