/**
 * The one name in the code a person said, typed or spoken, read from their own words. A call may repeat it. It may not
 * put another in its place, go back to one they took back, or write out a spelling they never chose.
 */

import { CORRECTION, MAY_ADD } from "./corrections.ts";
import { CODING_AGENTS } from "./discovery.ts";

const WORD = /[\p{L}\p{M}\p{N}_$]+/gu;
const LONGEST_NAME = 8;
/**
 * Said right after a name, this takes it back. “Get user ID, à không, trên dev” corrects where and “…, à không, giao
 * Codex” corrects who, not which name; and in “get user ID nhầm kiểu” the word only says what is wrong with it.
 */
const NOT_THE_NAME = ["on", "onto", "in", "trên", "trong", "ở", "nhánh", "branch", "the", "giao", "nhờ", "bảo", "have", "ask", "let",
  "it", "that", "this", "we", "you", "they", "nhé", "nha",
  ...CODING_AGENTS.flatMap(({ spokenNames }) => spokenNames)].join("|");
const TAKEN_BACK = new RegExp(`^[\\s,;:.!?…-]*(?!nhầm\\s+(?!rồi)|(?:đổi|chuyển)\\s+sang|${MAY_ADD})${CORRECTION}[\\s,.…]+(?!(?:${NOT_THE_NAME})(?![\\p{L}\\p{N}_]))\\S`, "iu");
const CODE_NAME = "(?:[a-z][a-z0-9]*[A-Z]|[A-Za-z]+_[A-Za-z])[\\w$]*";
/** “Sửa getUserId ở Atlas, à không, getUserName”: further on, only another name that is written as one tells that this one is meant. */
const REPLACED_LATER = new RegExp(`^[^.!?;\\n]{0,60}${CORRECTION}[\\s,.…]+(?:(?:sửa|sua|fix|hàm|ham)\\s+)?(?<name>${CODE_NAME})`, "u");
/** “Fix getUserId no getUserName”: with no more said of the second name, the “no” is not about something the first lacks. */
const REPLACED_AT_ONCE = new RegExp(`^\\s+no\\s+(?<name>${CODE_NAME})\\s*(?:$|[,;:.!?…\\n]|(?:in|on|please|instead|ở|trong|trên|nhé)(?![\\p{L}\\p{N}_]))`, "u");
/** Not this one: “not getUserId”, “đừng đụng getUserId”. In “getUserName instead of getUserId” the work is about both. */
const RULED_OUT = new RegExp("(?:^|[\\s,;:.!?…(])(?:(?<!why )not|(?<!(?:à|a|ủa) )(?:không phải|khong phai)(?: (?:là|la))?|" +
  "(?:đừng|dung) (?:đụng|chạm|sửa|đổi|dung|cham|sua|doi)(?: (?:vào|tới|đến|vao|toi|den))?|(?:don['’]?t|do not|never) (?:touch|edit|change|fix))(?: (?:the|hàm|ham|function))?\\s*$", "iu");
const NOTHING_OF_IT = /^\s*(?:$|[,;:.!?…\n]|(?:nữa|mà|nhé|nha|nua|ma|nhe|but|instead|now|any ?more)(?![\p{L}\p{N}_]))/iu;

/** Compared without case, and without the marks nobody pronounces: “user id” is `user_id` and `userId`. */
export const foldedName = (name: string): string => name.toLowerCase().replace(/[\s`'"“”]+|\(\)$/gu, "");
const compact = (name: string): string => name.toLowerCase().replaceAll("_", "");

/** Where these words say the name: the last time they do, as it was said, and whether it was taken back after or ruled out. */
export function nameSaidIn(said: string, folded: string): { as: string; takenBack: boolean } | undefined {
  const text = said.normalize();
  const words = [...text.matchAll(WORD)].map((found) => ({ from: found.index, to: found.index + found[0].length, text: compact(found[0]) }));
  const wanted = compact(folded);
  let last: { from: number; to: number } | undefined;
  words.forEach(({ from }, at) => {
    let joined = "";
    for (const word of words.slice(at, at + LONGEST_NAME)) {
      joined += word.text;
      if (joined === wanted) last = { from, to: word.to };
      if (joined.length >= wanted.length) break;
    }
  });
  if (last === undefined) return undefined;
  const after = text.slice(last.to);
  const later = (REPLACED_LATER.exec(after) ?? REPLACED_AT_ONCE.exec(after))?.groups?.["name"];
  const takenBack = TAKEN_BACK.test(after) || (later !== undefined && compact(later) !== wanted) ||
    (RULED_OUT.test(text.slice(0, last.from)) && NOTHING_OF_IT.test(after));
  return { as: text.slice(last.from, last.to), takenBack };
}

/**
 * A name the call wrote out as code (`getUserId`, `user_id`) where the person only said its words, whose letters nobody
 * chose. One that starts with a capital is as often a product's (“TypeScript”), so it is left alone.
 */
export function spelledForThem(instructions: string, said: string): string | undefined {
  const theirs = new Set([...said.normalize().matchAll(WORD)].map(([word]) => word));
  return [...instructions.matchAll(/(?<![\w$./-])[A-Za-z_$][\w$]{2,79}/gu)].map(([word]) => word)
    .find((word) => /^[a-z][a-z0-9]*[A-Z]|[A-Za-z]_[A-Za-z]/u.test(word) && !theirs.has(word) && nameSaidIn(said, foldedName(word)) !== undefined);
}
