/**
 * The few words that are read about a pointed-at line of a diff: that a sentence means it, that it only asks about it,
 * and that it answers the yes-or-no question Clark asked about it. Everything else in the sentence is Clark's to read.
 */
import { interpretDecision } from "../spoken-decision.ts";

const flat = (text: string): string => text.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();

const VI_LINE = /(?<![\p{L}\p{N}])dòng (?:code |mã )?(?:này|đó|kia|ấy|đang chọn|đã chọn|vừa chọn|vừa bấm)(?![\p{L}\p{N}])/u;
/** A sentence with no marks at all: "sua dong nay". One with marks has to say "dòng" with its own. */
const PLAIN_LINE = /(?<![a-z0-9])dong (?:code )?(?:nay|do|kia|ay|dang chon|da chon|vua chon|vua bam)(?![a-z0-9])/u;
const EN_LINE = /\b(?:(?:this|that) (?:line|row of code)|the (?:selected|highlighted|chosen) line)\b/u;

/** Whether a sentence speaks of "this line". */
export function mentionsDiffLine(text: string): boolean {
  const said = flat(text);
  return VI_LINE.test(said) || EN_LINE.test(said) || (/^[\p{ASCII}]*$/u.test(said) && PLAIN_LINE.test(said));
}

const QUESTION_START = /^(?:what|why|how|who|when|does|do|is|are|can you (?:explain|tell)|could you (?:explain|tell)|explain|tell me|giải thích|tại sao|vì sao|sao)(?![\p{L}\p{N}])/u;
const QUESTION_WORDS = /(?<![\p{L}\p{N}])(?:là gì|làm gì|để làm|nghĩa là|tại sao|vì sao|giải thích|thế nào|ra sao)(?![\p{L}\p{N}])/u;

/**
 * Whether the sentence asks about the line rather than for a change to it. Anything that does not read plainly as a
 * question is taken for a request, so the doubtful case is the one Clark states back before acting.
 */
export function asksAboutLine(text: string): boolean {
  const said = flat(text);
  return /[?？]["'”’)\s]*$/u.test(said) || QUESTION_START.test(said) || QUESTION_WORDS.test(said);
}

const NO = /^(?:không(?:,)? (?:phải|đúng)(?: (?:dòng|chỗ) (?:này|đó))?|khong (?:phai|dung)(?: dong (?:nay|do))?|sai(?: rồi| dòng| dòng rồi)?|not (?:this|that)(?: line| one)?|wrong(?: line| one)?|that'?s wrong)$/u;
const YES = /^(?:(?:đúng|dung)(?: rồi| roi)?(?: (?:sửa|sua|làm|lam|đổi|doi)(?: đi| di)?)?|sửa đi|sua di|yes(?: (?:edit|change|do) it)?|(?:that'?s )?(?:right|correct)|edit it|change it)$/u;

/** A yes or a no to what Clark said it understood, or `undefined` for a sentence that is something else. */
export function readLineAnswer(text: string): "yes" | "no" | undefined {
  if (/[?？]/u.test(text)) return undefined;
  const bare = flat(text)
    .replace(/[.!,;:…]+/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/(?: (?:nhé|nhe|nha|ạ|please|thanks))+$/u, "")
    .trim();
  if (NO.test(bare)) return "no";
  if (YES.test(bare)) return "yes";
  const decision = interpretDecision(bare);
  return decision === undefined ? undefined : decision === "granted" ? "yes" : "no";
}
