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

const EN_THE_LINE = "(?:(?:this|that) (?:line|row of code)|the (?:selected|highlighted|chosen) line)";
const VI_THE_LINE = "dòng (?:code |mã )?(?:này|đó|kia|ấy|đang chọn|đã chọn|vừa chọn|vừa bấm)";
const VI_ME = "(?:mình|tôi|tui|em|anh|chị)";

/*
 * The whole sentences that only ask about a line. A sentence is matched from its first word to its last, so anything
 * added to one of these ("… and rename it", "… , make it shorter") is no longer on the list and is read back first.
 */
const EN_QUESTIONS = [
  `what does L (?:do|mean)(?: here)?`,
  `what(?: is|['’]s) L(?: (?:for|doing|about))?(?: here)?`,
  `what(?: is|['’]s) (?:happening|going on) (?:on|in|at) L`,
  `what happens (?:on|in|at) L`,
  `how does L work`,
  `why is L (?:here|there|like this)`,
  `(?:(?:can|could|would) you )?(?:please )?(?:explain|tell me about) L(?: to me)?`,
  `(?:(?:can|could|would) you )?(?:please )?(?:explain|tell me) what L (?:does|means)`,
].map((form) => `(?:(?:(?:hey |ok |okay )?clark|so|and|please) )?${form.replaceAll("L", EN_THE_LINE)}(?: please)?`);

const VI_QUESTIONS = [
  `L(?: đang)? (?:làm|để làm|dùng để làm|dùng làm|là để làm) (?:cái )?gì(?: ở đây)?`,
  `L (?:là|nghĩa là|có nghĩa là|có nghĩa|có ý nghĩa là) (?:cái )?gì`,
  `L(?: hoạt động| chạy)? (?:thế nào|như thế nào|ra sao)`,
  `(?:hãy )?giải thích(?: (?:giúp|hộ|cho) ${VI_ME}(?: về)?)? L(?: (?:giúp|cho|hộ) ${VI_ME})?(?: (?:đi|với))?`,
  `(?:tại sao|vì sao|sao) (?:lại )?có L(?: ở đây)?`,
  `(?:tại sao|vì sao|sao) L (?:lại )?(?:vậy|thế|như vậy|như thế|ở đây|viết vậy|viết thế|viết như vậy)`,
  `L sao lại (?:vậy|thế|như vậy|như thế)`,
].map((form) => `(?:(?:cho ${VI_ME} hỏi|clark ơi|clark) )?${form.replaceAll("L", VI_THE_LINE)}(?: (?:vậy|thế|ạ|nhỉ|nhé|nha|hả|á))*`);

const unmarked = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
const whole = (forms: string[]): RegExp => new RegExp(`^(?:${forms.join("|")})$`, "u");
const QUESTION = whole([...EN_QUESTIONS, ...VI_QUESTIONS]);
/** For a sentence typed or heard with no marks at all: "dong nay lam gi". */
const PLAIN_QUESTION = whole(VI_QUESTIONS.map(unmarked));

/**
 * Whether the sentence only asks about the line. An allow-list, not a search for a question word: "do change this line",
 * "why not rename it" and "can this line return 50?" all read like questions and ask for a change. Whatever is not
 * plainly one of the listed questions is taken for a request, which Clark states back before anything reaches the model.
 */
export function asksAboutLine(text: string): boolean {
  const said = flat(text).replace(/[,;:]/gu, " ").replace(/\s+/gu, " ").replace(/[\s?？!.…。]+$/u, "");
  return QUESTION.test(said) || (/^[\p{ASCII}]*$/u.test(said) && PLAIN_QUESTION.test(said));
}

const NO = /^(?:không(?:,)? (?:phải|đúng)(?: (?:dòng|chỗ) (?:này|đó))?|khong (?:phai|dung)(?: dong (?:nay|do))?|sai(?: rồi| dòng| dòng rồi)?|not (?:this|that)(?: line| one)?|wrong(?: line| one)?|that'?s wrong)$/u;
const YES = /^(?:(?:đúng|dung)(?: rồi| roi)?(?: (?:sửa|sua|làm|lam|đổi|doi)(?: đi| di)?)?|sửa đi|sua di|yes(?: (?:edit|change|do) it)?|(?:that'?s )?(?:right|correct)|edit it|change it)$/u;

const STOP = /^(?:stop(?: (?:it|now|that|generating|writing))?|cancel(?: (?:it|that))?|dừng(?: (?:lại|đi|lại đi|trả lời|viết))?|(?:ngừng|ngưng)(?: lại)?|thôi(?: đi)?|khoan(?: đã)?|(?:hủy|huỷ)(?: đi)?|dung lai|ngung lai|thoi|khoan da|huy)$/u;

/** An answer without its punctuation and courtesy. */
function answerWords(text: string): string {
  return flat(text)
    .replace(/[.!?？,;:…。]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^please /u, "")
    .replace(/(?: (?:nhé|nhe|nha|ạ|please|thanks))+$/u, "");
}

/** A word that stops something. It is never the answer to the line question: it goes where it would without one. */
export function isBareStop(text: string): boolean {
  return STOP.test(answerWords(text));
}

/** A yes or a no to what Clark said it understood, or `undefined` for a sentence that is something else. */
export function readLineAnswer(text: string): "yes" | "no" | undefined {
  if (/[?？]/u.test(text) || isBareStop(text)) return undefined;
  const bare = answerWords(text);
  if (NO.test(bare)) return "no";
  if (YES.test(bare)) return "yes";
  const decision = interpretDecision(bare);
  return decision === undefined ? undefined : decision === "granted" ? "yes" : "no";
}
