import { stripVTControlCharacters } from "node:util";

import { AGENT_WORDS_MAX, redactSecrets } from "@clarkcant/contracts";

import { fitHead } from "../card-text.ts";

/** What takes no room on a screen. Removed, not made a space, so that a secret it was put inside is whole again. */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
/** A control character that does not end a line. */
const CONTROL = /[\p{Cc}]/gu;
/** A line with nothing in it to read: a rule, a fence, a lone bracket. */
const SAYS_SOMETHING = /[\p{L}\p{N}]/u;

/**
 * The last line of what an agent wrote, for a screen to quote while it works. It is text of a program this node does not
 * vouch for: one line of bounded length, without secrets, escape sequences or characters that change how it reads.
 */
export function quotableWords(text: string): string | undefined {
  const line = redactSecrets(stripVTControlCharacters(text).replace(UNSEEN, "")).split(/[\n\r\u2028\u2029]/u)
    .map((one) => one.replace(CONTROL, " ").replace(/\s+/gu, " ").trim())
    .findLast((one) => SAYS_SOMETHING.test(one) && !one.startsWith("```"));
  // Looked at again: what stood between two lines' worth of characters is one space now.
  return line === undefined ? undefined : fitHead(redactSecrets(line), AGENT_WORDS_MAX);
}
