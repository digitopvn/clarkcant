import { choosePlaces } from "@clarkcant/contracts";

/**
 * Sentences about numbers as they are really said: with small words around them, and put right halfway through.
 *
 * "Xóa số 4, à không, số 5" is "xóa số 5". The number that was taken back is never acted on, and what was to be done stays
 * when only the number was corrected.
 */

const EDGE = "(?<![\\p{L}\\p{N}\\p{M}])";
const END = "(?![\\p{L}\\p{N}\\p{M}])";
/** Any one number as it is written in a sentence, for telling where the first of them is. */
const NUMBER = `${EDGE}(?:\\d+|một|hai|ba|bốn|năm|sáu|bảy|bẩy|tám|chín|mười|mot|bon|nam|sau|bay|tam|chin|muoi|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty)${END}`;
const MARKS = `(?:${EDGE}(?:số|so|mục|muc|number|item|cái|cai|the)\\s+)*`;
const HAS_NUMBER = new RegExp(NUMBER, "iu");

/** Small words that say nothing about which: "dạ", "ừm", "ok" before, and "ạ", "thôi", "only" after. */
const BEFORE_IT = /^[\s,.…]*(?:dạ|vâng|ờ|ừ|ừm|à|ơ|thôi thì|vậy thì|thế thì|ok|okay|oke|uh|um|uhm|er|well|yes|yeah|alright|all right)[\s,.…]+(?=\S)/iu;
const AFTER_IT = /(?<=\S)[\s,]+(?:ạ|thôi|vậy|nhá|nhé|nha|là được|là đủ|mới đúng|mới phải|only|alone|please)[\s.!…]*$/iu;

/** What is said before saying it right. For a plain "không" or "no", only the comma after it tells it from "số 4 không mở được". */
const TAKEN_BACK = new RegExp(
  "(?:^|[\\s,.…]+)(?:" +
    [
      "(?:à|a|ơ|ấy|ủa|ờ|ừm) (?:không phải|không|khong|nhầm rồi|nhầm|nham|lộn|quên)",
      "(?:nhầm rồi|nhầm|nói nhầm|nói lộn)(?=\\s*,)",
      "(?:ý|y) (?:tôi|toi|mình|minh|tui|em|anh|chị|tớ) (?:nói |noi )?(?:là|la)",
      "ý là|nói lại là|sửa lại là",
      "(?:no|oh|oops|sorry|wait)(?:,? (?:no|wait|sorry|i mean|i meant))+",
      "i mean|i meant|scratch that|make that|or rather|oops",
      "(?:không|no|sorry|actually|rather|wait)(?=\\s*,)",
    ].join("|") +
    ")(?=[\\s,.…])[\\s,.…]*",
  "giu",
);
/** "Không phải số 4 mà là số 5", "not four, five". More than one bare number after the comma could all be what is left out. */
const NOT_THAT = new RegExp(
  `^(?:không phải|khong phai|not)(?: là| la)? ${MARKS}${NUMBER}(?:\\s*,\\s*(?:(?:mà là|mà|nhưng|but|it's)\\s+)?|\\s+(?:mà là|ma la|mà|ma|nhưng|but|rather)\\s+)(${MARKS}${NUMBER}|(?:số|number)\\s.+)$`,
  "iu",
);
const INSTEAD_OF = new RegExp(`\\s*,?\\s*(?:thay vì|thay cho|chứ không phải|instead of|rather than|and not|, not) ${MARKS}${NUMBER}$`, "iu");
const FIRST_NUMBER = new RegExp(`${MARKS}${NUMBER}`, "iu");

/** Whether it begins with which ones, and with nothing to do to them: "số 5", "the last one", "tất cả trừ 3". */
const namesPlaces = (text: string): boolean => leading(text)?.trim() === "" || (({ ok, ...choice }) => ok || ("why" in choice && choice.why !== "not-numbers"))(choosePlaces(text, []));

/** The words before the first number and its marks, or nothing when there is no number. */
const leading = (text: string): string | undefined => {
  const at = FIRST_NUMBER.exec(text)?.index;
  return at === undefined ? undefined : text.slice(0, at);
};

export function putRight(sentence: string): string {
  let text = sentence.normalize("NFC").trim();
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(BEFORE_IT, "");
    if (HAS_NUMBER.test(text)) text = text.replace(AFTER_IT, "");
  }
  const marks = [...text.matchAll(TAKEN_BACK)].filter((mark) => mark.index + mark[0].length < text.length);
  const [first, last] = [marks[0], marks.at(-1)];
  if (first !== undefined && last !== undefined && (last.index === 0 || HAS_NUMBER.test(text.slice(0, last.index)))) {
    const instead = text.slice(last.index + last[0].length);
    // Another verb in what is said instead takes the place of the first one.
    text = `${namesPlaces(instead) ? (leading(text.slice(0, first.index)) ?? "") : ""}${instead}`;
  }
  return (NOT_THAT.exec(text)?.[1] ?? text).replace(INSTEAD_OF, "").trim();
}

const COMPARED = new RegExp(`${EDGE}((?:compare|contrast) ${MARKS}${NUMBER}) to (?=${MARKS}${NUMBER}(?!.*${EDGE}(?:except|but|without|minus|trừ)${END}))`, "iu");
/** "Compare 2 to 7" is those two. "Compare numbers 2 to 7" and "compare 2-7" are all from one to the other. */
export const comparedPair = (text: string): string => text.replace(COMPARED, "$1 with ");

const DIGITS: Readonly<Record<string, number>> = { một: 1, hai: 2, ba: 3, bốn: 4, năm: 5, sáu: 6, bảy: 7, bẩy: 7, tám: 8, chín: 9, bon: 4, sau: 6, bay: 7, tam: 8, chin: 9 };
const WORDS = /[\p{L}\p{N}\p{M}]+|[^\s\p{L}\p{N}\p{M}]+/gu;
/**
 * Exactly two spoken digits with nothing between them: "hai bảy" is 27 as well as 2 and 7. Three in a row are a list, and
 * "hai mốt" can only be 21.
 */
export function twoDigits(text: string): { one: number; two: [number, number] } | undefined {
  const words = text.normalize("NFC").toLowerCase().match(WORDS) ?? [];
  const digit = (at: number): number => DIGITS[words[at] ?? ""] ?? 0;
  const counted = (at: number): boolean => digit(at) > 0 || /^(?:mười|mươi|muoi)$/.test(words[at] ?? "");
  const at = words.findIndex((_, index) => digit(index) > 1 && digit(index + 1) > 1 && digit(index) !== digit(index + 1) && !counted(index - 1) && !counted(index + 2));
  return at === -1 ? undefined : { one: digit(at) * 10 + digit(at + 1), two: [digit(at), digit(at + 1)] };
}
