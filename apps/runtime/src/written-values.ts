import { type CellValue, type ColumnType, type DateOrder, type WrittenDateLocale, columnDateOrder, dateOrderOf, foldRecallText, isIsoDay, readWrittenDay } from "@clarkcant/contracts";

import { keepsEveryDigit } from "./saved-tools/values.ts";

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

/**
 * Digits as people group them, then what they count in, then the "2" of "1tr2" or the half of "2 triệu rưỡi". A number
 * that stands apart, as in "1 triệu 250" and "500k 2 đêm", is only looked at here: it may also be one of its own.
 */
const NUMBER = new RegExp(
  `(?<![\\p{L}\\p{N}])(\\d{1,3}(?: \\d{3})+(?!\\p{N})|\\d+(?:[.,]\\d+)*)\\s*(?:(%|phần trăm|percent)|(${SCALE_WORDS})(?:(\\d{1,3})(?![.,]?\\p{N})|\\s+(rưỡi|rưởi|ruoi)|(?=\\s(\\d{1,3})(?![.,]?\\p{N})(?!\\s*(?:%|(?:phần trăm|percent|${SCALE_WORDS})(?!\\p{L}))))|)(?!\\p{L}))?`,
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
  // One that would be rounded is no reading of what is written.
  return writingsOf(digits).filter(keepsEveryDigit).map(Number);
}

function writingsOf(digits: string): string[] {
  const plain = digits.replaceAll(" ", "");
  const marks = plain.replace(/\d/gu, "");
  if (marks === "") return [plain];
  const last = marks.at(-1) ?? "";
  const cut = plain.lastIndexOf(last);
  const readings: string[] = [];
  if (GROUPED.test(plain)) readings.push(plain.replace(/[.,]/gu, ""));
  const whole = plain.slice(0, cut);
  // The last mark is a decimal one when it stands once, and what comes before it is digits or groups in the other style.
  if (marks.indexOf(last) === marks.length - 1 && (/^\d+$/u.test(whole) || GROUPED.test(whole))) readings.push(`${whole.replace(/[.,]/gu, "")}.${plain.slice(cut + 1)}`);
  // Too long to be one amount: "950000,2026" is two cells of a row somebody pasted.
  if (readings.length === 0 || /^\d{4}/u.test(plain) || plain.length - cut > 4) readings.push(...plain.split(/[.,]/u));
  return readings;
}

/** A number somebody wrote, with the words right before and after it when it is a small one that can count something. */
interface WrittenNumber {
  value: number;
  counts?: { before: string; after: string };
}

/** The word of a label in front of a number, as in "số đêm: 2". In "3 đêm 2 phòng" it belongs to the number before it. */
const WORD_BEFORE = /(?<!\d[ \t]*)(?<!\p{L})(\p{L}+)[ \t]*:?[ \t]*$/u;
const WORD_AFTER = /^[ \t]*(\p{L}+)/u;

function numbersIn(text: string): WrittenNumber[] {
  const written = text.normalize("NFC").toLowerCase().replace(/[\u00a0\u202f]/gu, " ")
    .replace(WORDED, (word) => NUMBER_WORDS[word] ?? word).replace(FIVE, "5");
  const found: WrittenNumber[] = [];
  const add = (values: readonly number[]): void => void found.push(...values.map((value) => ({ value })));
  let before: { end: number; value: number; times: number } | undefined;
  for (const match of written.matchAll(NUMBER)) {
    const [whole, digits = "", percent, scale, more, half, apart] = match;
    const readings = readingsOf(digits);
    if (/^\d{1,2}$/u.test(digits) && percent === undefined && scale === undefined) {
      const counts = {
        before: foldRecallText(WORD_BEFORE.exec(written.slice(Math.max(0, match.index - 40), match.index))?.[1] ?? ""),
        after: foldRecallText(WORD_AFTER.exec(written.slice(match.index + digits.length, match.index + 40))?.[1] ?? ""),
      };
      found.push(...readings.map((value) => ({ value, counts })));
    } else add(readings);
    if (percent !== undefined) add(readings.map((value) => value / 100));
    let last: typeof before;
    if (scale !== undefined) {
      const times = timesOf(scale);
      const extra = half === undefined ? (more === undefined ? 0 : Number(more) / 10 ** more.length) : 0.5;
      const scaled = readings.map((value) => (value + extra) * times);
      add([...scaled, ...(extra === 0 ? [] : readings.map((value) => value + extra))]);
      if (apart !== undefined) add(readings.map((value) => (value + Number(apart) / 10 ** apart.length) * times));
      const [value] = scaled;
      if (value !== undefined) {
        // "2 triệu 500 nghìn" is one amount said in two parts.
        const sum = before !== undefined && before.times > times && written.slice(before.end, match.index).trim() === "" ? before.value + value : value;
        if (sum !== value) add([sum]);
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

/** A written day with its short year in full, or with this year where the person left it out. */
function withYear(written: string, year: string | undefined): string {
  const short = /^(\d{1,2})\s?[-/.]\s?(\d{1,2})(?:\s?[-/.]\s?(\d{2}))?$/u.exec(written);
  const said = short?.[3] === undefined ? year : `20${short[3]}`;
  if (said === undefined || /\d{4}/u.test(written)) return written;
  return short === null ? `${written} ${said}` : `${String(short[1])}/${String(short[2])}/${said}`;
}

/** How many words may stand between the two parts of a name: "khách sạn Sông Hương và Mường Thanh" names both hotels. */
const WORDS_BETWEEN = 8;

/**
 * Whether a name was said from here on: its words one after another, or in two parts close by. Two single words are no
 * name, or "Hoà Phát và Việt Đức" would hold "Hoà Đức", and a long file would hold anything made of common words.
 */
function saidFrom(said: readonly string[], start: number, asked: readonly string[]): boolean {
  let first = 0;
  while (first < asked.length && said[start + first] === asked[first]) first += 1;
  if (first === asked.length) return asked[0] !== "";
  if (asked.length < 3) return false;
  for (let split = first; split > 0; split -= 1) {
    const rest = asked.slice(split);
    for (let gap = 1; gap <= WORDS_BETWEEN; gap += 1) if (rest.every((word, offset) => said[start + split + gap + offset] === word)) return true;
  }
  return false;
}

/** The words, folded, that name a column, and those that name the other things its table counts. */
export interface CountedIn {
  own: ReadonlySet<string>;
  others: ReadonlySet<string>;
}

/** One thing somebody wrote: a message, or a file they gave. */
export interface WrittenText {
  /** With `counted`, the 2 of "2 phòng" is the rooms of a table that counts rooms, and not its nights. */
  holds: (value: CellValue, type: ColumnType, counted?: CountedIn) => boolean;
}

/** “2 phòng”, and “số phòng: 2” with no word after it. In “phòng 2 đêm” and “đặt phòng 2 ngày” the 2 is not the rooms. */
const countsAnother = ({ counts }: WrittenNumber, { own, others }: CountedIn): boolean =>
  counts !== undefined && !own.has(counts.after) && !own.has(counts.before) && (others.has(counts.after) || (counts.after === "" && others.has(counts.before)));

/** `at` is when it was written: a day said without its year is one of that year, the one before or the one after. */
export function writtenText(text: string, locale: WrittenDateLocale, at?: string): WrittenText {
  let numbers: WrittenNumber[] | undefined;
  let words: { said: string[]; places: Map<string, number[]> } | undefined;
  let days: { written: string[]; order: DateOrder | undefined } | undefined;
  const holdsNumber = (value: number, counted: CountedIn | undefined) => {
    numbers ??= numbersIn(text);
    // A cost is often kept as a negative amount, and nobody says "minus" for one.
    const size = Math.abs(value);
    // Only what counting in binary leaves: a đồng more on two billion is another amount.
    return numbers.some((entry) => Math.abs(entry.value - size) <= 1e-14 * Math.max(1, size) && (counted === undefined || !countsAnother(entry, counted)));
  };
  const holdsWords = (value: string) => {
    if (words === undefined) {
      words = { said: foldRecallText(text).split(" "), places: new Map() };
      for (const [index, word] of words.said.entries()) {
        const seen = words.places.get(word);
        if (seen === undefined) words.places.set(word, [index]);
        else seen.push(index);
      }
    }
    const { said, places } = words;
    const asked = foldRecallText(value).split(" ");
    return (places.get(asked[0] ?? "") ?? []).some((start) => saidFrom(said, start, asked));
  };
  const holdsDay = (value: string) => {
    if (days === undefined) {
      const written = daysIn(text);
      days = { written, order: columnDateOrder(written) ?? dateOrderOf(locale) };
    }
    const { written, order } = days;
    const year = value.slice(0, 4);
    const near = Math.abs(Number(year) - Number((at ?? new Date().toISOString()).slice(0, 4))) <= 1;
    return written.some((entry) => {
      const read = readWrittenDay(withYear(entry, near ? year : undefined), order);
      return read.kind === "day" && read.day === value;
    });
  };
  return {
    holds: (value, type, counted) => {
      if (typeof value === "number") return holdsNumber(value, counted);
      if (typeof value !== "string") return false;
      return type === "date" && isIsoDay(value) ? holdsDay(value) : holdsWords(value);
    },
  };
}
