import { type CellValue, type ColumnType, type DateOrder, type WrittenDateLocale, columnDateOrder, dateOrderOf, foldRecallText, isIsoDay, readWrittenDay } from "@clarkcant/contracts";

/**
 * Whether a value stands in what somebody wrote.
 *
 * People write "1.200.000", "1,200,000", "1,2 triệu" and "1tr2" for one amount, so a number is looked for in every way it
 * can be read, in either language's style. It only ever answers yes to a value that is there: one that somebody worked
 * out, rounded or made up is not.
 */

const SCALES: readonly (readonly [words: string, times: number])[] = [
  ["nghìn|ngàn|nghin|ngan|thousand|k", 1e3],
  ["triệu|trieu|million|mil|tr|m", 1e6],
  ["tỷ|tỉ|ty|ti|billion|bn|b", 1e9],
  ["trăm|tram|hundred", 100],
  ["chục|chuc", 10],
];
const SCALE_WORDS = SCALES.map(([words]) => words).join("|");
const timesOf = (word: string): number => SCALES.find(([words]) => words.split("|").includes(word))?.[1] ?? 1;

/** Digits as people group them, then what they count in, then the "2" of "1tr2" or the half of "2 triệu rưỡi". */
const NUMBER = new RegExp(
  `(?<![\\p{L}\\p{N}])(\\d{1,3}(?: \\d{3})+(?!\\p{N})|\\d+(?:[.,]\\d+)*)\\s*(?:(%|phần trăm|percent)|(${SCALE_WORDS})(?:\\s?(\\d{1,3})(?![\\p{N}.,])|\\s+(rưỡi|rưởi|ruoi))?(?!\\p{L}))?`,
  "gu",
);

/** Small numbers in words. "Một", "a" and "one" are left out: they stand in every sentence and count nothing. */
const NUMBER_WORDS: Readonly<Record<string, string>> = {
  hai: "2", ba: "3", bốn: "4", sáu: "6", bảy: "7", tám: "8", chín: "9", mười: "10",
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
};
const WORDED = new RegExp(`(?<!\\p{L})(${Object.keys(NUMBER_WORDS).join("|")})(?!\\p{L})`, "gu");
/** "Năm" is five and also a year: it is five only in front of something that is counted, never in "năm nay" or "5 năm". */
const FIVE = /(?<!\p{L})(?<!(?:mỗi|hằng|hàng|cả|trong|đầu|cuối|giữa|mấy|nhiều|theo|một|\d)\s)năm(?=\s+(?!nay|ngoái|sau|trước|tới|học|qua|này|kia|đó|nào|\d)\p{L})/gu;

const GROUPED = /^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/u;

/** Every number a stretch of digits can be: "1.200" is a thousand and two hundred to one person and one and a fifth to another. */
function readingsOf(digits: string): number[] {
  const plain = digits.replaceAll(" ", "");
  const marks = plain.replace(/\d/gu, "");
  if (marks === "") return [Number(plain)];
  const last = marks.at(-1) ?? "";
  const cut = plain.lastIndexOf(last);
  const readings: number[] = [];
  if (GROUPED.test(plain)) readings.push(Number(plain.replace(/[.,]/gu, "")));
  const whole = plain.slice(0, cut);
  // The last mark is a decimal one when it stands once, and what comes before it is digits or groups in the other style.
  if (marks.indexOf(last) === marks.length - 1 && (/^\d+$/u.test(whole) || GROUPED.test(whole))) readings.push(Number(`${whole.replace(/[.,]/gu, "")}.${plain.slice(cut + 1)}`));
  // Too long to be one amount: "950000,2026" is two cells of a row somebody pasted.
  if (readings.length === 0 || /^\d{4}/u.test(plain) || plain.length - cut > 4) readings.push(...plain.split(/[.,]/u).map(Number));
  return readings;
}

function numbersIn(text: string): number[] {
  const written = text.normalize("NFC").toLowerCase().replace(/[\u00a0\u202f]/gu, " ")
    .replace(WORDED, (word) => NUMBER_WORDS[word] ?? word).replace(FIVE, "5");
  const found: number[] = [];
  let before: { end: number; value: number; times: number } | undefined;
  for (const match of written.matchAll(NUMBER)) {
    const [whole, digits = "", percent, scale, more, half] = match;
    const readings = readingsOf(digits);
    found.push(...readings);
    if (percent !== undefined) found.push(...readings.map((value) => value / 100));
    let last: typeof before;
    if (scale !== undefined) {
      const times = timesOf(scale);
      const extra = half === undefined ? (more === undefined ? 0 : Number(more) / 10 ** more.length) : 0.5;
      const scaled = readings.map((value) => (value + extra) * times);
      found.push(...scaled, ...(extra === 0 ? [] : readings.map((value) => value + extra)));
      const [value] = scaled;
      if (value !== undefined) {
        // "2 triệu 500 nghìn" is one amount said in two parts.
        const sum = before !== undefined && before.times > times && written.slice(before.end, match.index).trim() === "" ? before.value + value : value;
        if (sum !== value) found.push(sum);
        last = { end: match.index + whole.length, value: sum, times };
      }
    }
    before = last;
  }
  return found;
}

const DAY_FORMS: readonly RegExp[] = [
  /(?<!\d)\d{4}\s?[-/.]\s?\d{1,2}\s?[-/.]\s?\d{1,2}(?!\d)/gu,
  /(?<![\d/.-])\d{1,2}\s?[-/.]\s?\d{1,2}(?:\s?[-/.]\s?(?:\d{4}|\d{2}))?(?![\d/-])/gu,
  /(?<!\d)\d{1,2}\s*(?:tháng|thg)\.?\s*\d{1,2}(?!\d)(?:\s*,?\s*(?:năm\s+)?\d{4})?/giu,
  /(?<!\d)\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?[a-z]{3,9}\.?(?:,?\s+\d{4})?/giu,
  /(?<!\p{L})[a-z]{3,9}\.?\s+\d{1,2}(?!\d)(?:st|nd|rd|th)?(?:,?\s+\d{4})?/giu,
];

/** Days as they were written; what comes without a year, or with a short one, is kept as it is. */
const daysIn = (text: string): string[] => DAY_FORMS.flatMap((form) => [...text.normalize("NFC").matchAll(form)].map(([day]) => day.trim()));

/** A written day with the year the value has, where the person left it out: "3/4" is said about this year or the next. */
function withYear(written: string, year: string): string {
  const short = /^(\d{1,2})\s?[-/.]\s?(\d{1,2})(?:\s?[-/.]\s?(\d{2}))?$/u.exec(written);
  if (short !== null) return `${String(short[1])}/${String(short[2])}/${short[3] === undefined ? year : `20${short[3]}`}`;
  return /\d{4}/u.test(written) ? written : `${written} ${year}`;
}

/** One thing somebody wrote: a message, or a file they gave. */
export interface WrittenText {
  holds: (value: CellValue, type: ColumnType) => boolean;
}

export function writtenText(text: string, locale: WrittenDateLocale): WrittenText {
  let numbers: number[] | undefined;
  let words: Set<string> | undefined;
  let days: { written: string[]; order: DateOrder | undefined } | undefined;
  const holdsNumber = (value: number) => {
    numbers ??= numbersIn(text);
    // A cost is often kept as a negative amount, and nobody says "minus" for one.
    const size = Math.abs(value);
    return numbers.some((entry) => Math.abs(entry - size) <= 1e-9 * Math.max(1, size));
  };
  const holdsWords = (value: string) => {
    words ??= new Set(foldRecallText(text).split(" "));
    const asked = foldRecallText(value);
    return asked !== "" && asked.split(" ").every((word) => words?.has(word) === true);
  };
  const holdsDay = (value: string) => {
    if (days === undefined) {
      const written = daysIn(text);
      days = { written, order: columnDateOrder(written) ?? dateOrderOf(locale) };
    }
    const { written, order } = days;
    return written.some((entry) => {
      const read = readWrittenDay(withYear(entry, value.slice(0, 4)), order);
      return read.kind === "day" && read.day === value;
    });
  };
  return {
    holds: (value, type) => {
      if (typeof value === "number") return holdsNumber(value);
      if (typeof value !== "string") return false;
      return type === "date" && isIsoDay(value) ? holdsDay(value) : holdsWords(value);
    },
  };
}
