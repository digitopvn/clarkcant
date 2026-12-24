import { isAbsolute } from "node:path";

import { SECRET_SHAPES, redactSecrets } from "@clarkcant/contracts";

import { plainTerminalText } from "../terminal-output.ts";

/** What of an agent's text is kept: readable, without the machine's own folders in it, and with no secret. */

/**
 * A value given to a name that says it is secret, as a settings listing or a command line writes it. Only names in
 * capitals, which is how such settings are written, so code that assigns to a variable is left alone. On a line of its
 * own the value is the rest of the line; inside other text it is the word after `=`.
 */
// Bounded on both sides, so a long run of capitals is not scanned once for every word in it.
const SECRET_NAME = String.raw`(?:[A-Z0-9_]{0,64}(?:SECRET|TOKEN|PASSWORD|PASSWD|APIKEY|CREDENTIALS?)[A-Z0-9_]{0,64}|[A-Z0-9_]{1,64}_(?:KEY|PWD))`;
/** A variable or a placeholder is not a value. */
const NOT_A_VALUE = String.raw`(?!\[redacted\]|[$<{])`;
const SET_ON_A_LINE = new RegExp(String.raw`^([ \t]*(?:export[ \t]+)?${SECRET_NAME}[ \t]*[=:][ \t]*)${NOT_A_VALUE}\S.*$`, "gmu");
const SET_IN_TEXT = new RegExp(String.raw`(?<![A-Za-z0-9_])(${SECRET_NAME}=)${NOT_A_VALUE}(?:"[^"\n]*"|'[^'\n]*'|[^\s"'\\;&|]+)`, "gu");

/** The shapes that are a secret even inside a file's name. The broader ones would take ordinary names with them. */
const IN_A_NAME = new Set(["jwt", "private-key", "aws-access-key", "github-token", "google-api-key", "sendgrid-key", "bearer", "url-credentials"]);
const KEY_AS_NAME = /\b(?:sk|rk)[-_](?:(?:live|test|proj|ant)[-_])?[A-Za-z0-9]{20,}\b/gu;
/** A path outside the copy that is under a person's home folder says who they are and how they keep their things. */
const HOMES = new Set(["home-path", "windows-path"]);

/** The same given on a command line, or in the query of an address. A variable or a placeholder is not a value. */
const FLAG_SECRET = /(?<![\w-])(--(?:password|passwd|token|secret|api-key|apikey|client-secret|access-token|auth-token)(?:[ \t]+|=))(?![-$<[])[^\s"']+/giu;
const QUERY_SECRET = /([?&](?:access_token|refresh_token|api_key|apikey|token|key|secret|password|signature|sig)=)(?![$<{[])[^&\s"'#]+/giu;

export function redactText(text: string): string {
  let clean = text;
  for (const shape of [SET_ON_A_LINE, SET_IN_TEXT, FLAG_SECRET, QUERY_SECRET]) clean = clean.replace(shape, "$1[redacted]");
  return redactSecrets(clean);
}

export function redactPath(path: string): string {
  let clean = path;
  // Inside the copy a folder may well be called `home`, so only a whole path is looked at for that.
  const whole = isAbsolute(path) || /^[A-Za-z]:/u.test(path);
  for (const { label, pattern } of SECRET_SHAPES) {
    if (IN_A_NAME.has(label) || (whole && HOMES.has(label))) clean = clean.replace(new RegExp(pattern.source, pattern.flags), "[redacted]");
  }
  return clean.replace(KEY_AS_NAME, "[redacted]");
}

const literal = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Name what is inside one of these folders from that folder, and the folder itself as `.`. */
export function relativeTo(folders: readonly string[]): (text: string) => string {
  // The longer spelling first, so a shorter one that starts it does not leave a half behind.
  const patterns = [...new Set(folders)].sort((a, b) => b.length - a.length)
    .map((folder) => new RegExp(`${literal(folder)}(?:[\\\\/](?=[^\\s'"])|(?![A-Za-z0-9_.-]))`, "gu"));
  return (text) => patterns.reduce((found, pattern) => found.replace(pattern, (match) => (/[\\/]$/u.test(match) ? "" : ".")), text);
}

/** What takes no room on a screen. */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/**
 * As a person would read it on paper, then without secrets. Escape codes go first: one inside a secret would hide it.
 * So would a character that takes no room. Those also join an emoji's parts, so they go only where removing them
 * uncovers a secret.
 */
export function readable(text: string): string {
  const plain = plainTerminalText(text);
  const kept = redactText(plain);
  const bare = plain.replace(UNSEEN, "");
  if (bare === plain) return kept;
  const uncovered = redactText(bare);
  return uncovered === kept.replace(UNSEEN, "") ? kept : uncovered;
}
