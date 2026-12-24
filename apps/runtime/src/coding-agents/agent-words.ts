import { stripVTControlCharacters } from "node:util";

import { AGENT_WORDS_MAX, redactSecrets } from "@clarkcant/contracts";

import { fitHead } from "../card-text.ts";

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
/** A line with nothing in it to read: a rule, a fence, a lone bracket. */
const SAYS_SOMETHING = /[\p{L}\p{N}]/u;

/**
 * The last line of what an agent wrote, for a screen to quote while it works. It is text of a program this node does not
 * vouch for: one line of bounded length, without secrets, escape sequences or characters that change how it reads.
 */
export function quotableWords(text: string): string | undefined {
  const line = redactSecrets(stripVTControlCharacters(text)).split(/[\n\r\u2028\u2029]/u)
    .map((one) => one.replace(INVISIBLE, " ").replace(/\s+/gu, " ").trim())
    .findLast((one) => SAYS_SOMETHING.test(one) && !one.startsWith("```"));
  // Looked at again: a character that nobody sees can have kept a secret from being recognized.
  return line === undefined ? undefined : fitHead(redactSecrets(line), AGENT_WORDS_MAX);
}
