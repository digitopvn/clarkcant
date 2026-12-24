import { foldRecallText } from "./scene-recall.ts";

/**
 * Numbers, ranges and exceptions as people say them: "2 đến 5 trừ 3", "số 2 với số 7", "two to four except three".
 *
 * One reading for every list Clark numbers. The canvas reads it over the places of its items, and the numbers drawn on
 * whatever is on the screen are read with it too, so the same words never choose differently in two places.
 */

const UNITS: Readonly<Record<string, number>> = Object.fromEntries(
  [
    ["mot", "one", "first"],
    ["hai", "two", "second"],
    ["ba", "three", "third"],
    ["bon", "four", "fourth"],
    ["nam", "five", "fifth"],
    ["sau", "six", "sixth"],
    ["bay", "seven", "seventh"],
    ["tam", "eight", "eighth"],
    ["chin", "nine", "ninth"],
  ].flatMap((words, index) => words.map((word) => [word, index + 1])),
);
const TEENS: Readonly<Record<string, number>> = Object.fromEntries(
  "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ").map((word, index) => [word, index + 10]),
);
const TENS: Readonly<Record<string, number>> = Object.fromEntries(
  "twenty thirty forty fifty sixty seventy eighty ninety".split(" ").map((word, index) => [word, (index + 2) * 10]),
);
/** How the last word of a Vietnamese number changes after "mười" and "mươi": mười lăm, hai mươi mốt, hai mươi tư. */
const AFTER_TEN: Readonly<Record<string, number>> = { ...UNITS, lam: 5, nham: 5, tu: 4 };

/** How the Vietnamese numbers are written, by what is left of them without their marks. */
const WRITTEN: Readonly<Record<string, readonly string[]>> = {
  mot: ["một", "mốt"], hai: ["hai"], ba: ["ba"], bon: ["bốn"], nam: ["năm"], sau: ["sáu"], bay: ["bảy", "bẩy"], tam: ["tám"], chin: ["chín"], muoi: ["mười", "mươi"], lam: ["lăm"], nham: ["nhăm"],
};
/** A letter no word ends in. It keeps a word that only looks like a number from being read as one. */
const NOT_A_NUMBER = "\u02bc";

/** "Hai mốt" and "ba lăm" are said for "hai mươi mốt" and "ba mươi lăm": these last words follow nothing but a ten. */
const TWICE = /(?<![\p{L}\p{N}\p{M}])(hai|ba|bốn|sáu|bảy|bẩy|tám|chín)\s+(?=\1(?![\p{L}\p{N}\p{M}]))/gu;
const SHORT_TENS = /(?<![\p{L}\p{N}\p{M}])(hai|ba|bốn|năm|sáu|bảy|bẩy|tám|chín)\s+(?=(?:mốt|lăm|nhăm|tư)(?![\p{L}\p{N}\p{M}]))/gu;

/**
 * What is only told by a comma or left out in speech, written as words: "hai, năm" is a list and "hai năm" is a length
 * of time, "the first, three" is two numbers and "the first three" is a count, "hai mốt" is twenty one and "hai hai" twenty two.
 * "Đâu" asks where something is, and loses its mark to "đầu", which counts from the front.
 */
export const spellOutNumbers = (text: string): string =>
  text
    .normalize("NFC")
    .replace(/,\s*(?=n[ăa]m(?![\p{L}\p{N}\p{M}]))/giu, " va ")
    .replace(/(?<=(?<!\p{L})(?:first|last))\s*,/giu, " and ")
    .replace(SHORT_TENS, "$1 mươi ")
    .replace(TWICE, "$1 mươi ")
    .replace(/(?<!\p{L})đâu(?!\p{L})/giu, `đâu${NOT_A_NUMBER}`);

/**
 * A sentence without its marks, to look for numbers in. "Sau" is later and "bà" is a grandmother, though both fold to a
 * number: in a sentence that is written with its marks, a word is a number only when it is written as one.
 */
export function foldForNumbers(text: string): string {
  // "Send number 4 to Nam": inside a sentence, a capital makes it a name.
  const words = spellOutNumbers(text).replace(/(?<=[\p{L}\p{N}] )Nam(?![\p{L}\p{N}\p{M}])/gu, `Nam${NOT_A_NUMBER}`).toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).flatMap((word) => (word === "" ? [] : [{ word, folded: foldRecallText(word) }]));
  const written = words.some(({ word, folded }) => word !== folded);
  return words
    .map(({ word, folded }) => (Object.hasOwn(WRITTEN, folded) && (written || word !== folded) && WRITTEN[folded]?.includes(word) !== true ? `${folded}${NOT_A_NUMBER}` : folded))
    .join(" ");
}
/** The words of `foldForNumbers` as they fold, for whatever is not a number. */
export const withoutNumberMarks = (folded: string): string => folded.replaceAll(NOT_A_NUMBER, "");

const NAMING = new Set("so muc cac nhung cai thu tu va cung voi the number numbers item items from and also with tren canvas".split(" "));
const UP_TO = new Set(["den", "toi", "to", "through", "thru", "until"]);
const LEADING_IN = "(?:(?:ma|nhung|thi|va|chi|and|but|just|only) )*";
const EXCEPT = new RegExp(`(?: |^)${LEADING_IN}(?:ngoai tru|tru ra|tru|khong lay|bo|except for|except|but not|excluding|without|minus)(?: |$)`);
/** These also mean other things ("ảnh không có người", "small but sharp"), so they leave something out only before numbers. */
const EXCEPT_NUMBERS = new RegExp(`(?: |^)${LEADING_IN}(?:khong co|khong tinh|khong gom|khong ke|bo qua|bo ra|chua|leaving out|leave out|skipping|skip|not including|not counting|apart from|other than|but|not)(?: |$)`);
const EVERYTHING = /^(?:tat ca|toan bo|het|moi (?:thu|cai|muc|so)|all of|all|everything|every(?: single)?(?: one| thing| item| number)?|each(?: one)?|the (?:whole )?lot)(?: |$)/;
/** What everything is said to be, when nothing more is said of it: "tất cả mấy cái này", "all of them". */
const THESE = new Set("may nay kia ay chung no het ca them these those of".split(" "));
/** A list no one numbers past this. A longer range is a misheard number, not a request for thousands of things. */
const LONGEST_RANGE = 300;

/** The number that starts at one word, and how many words it takes: "12", "mười hai", "hai mươi lăm", "twenty three". */
function numberAt(words: readonly string[], at: number): { value: number; length: number } | undefined {
  const [first = "", second = "", third = ""] = words.slice(at, at + 3);
  if (/^\d{1,3}$/.test(first)) return { value: Number(first), length: 1 };
  if (first === "muoi") return Object.hasOwn(AFTER_TEN, second) ? { value: 10 + (AFTER_TEN[second] ?? 0), length: 2 } : { value: 10, length: 1 };
  if (Object.hasOwn(TEENS, first)) return { value: TEENS[first] ?? 0, length: 1 };
  if (Object.hasOwn(TENS, first)) {
    const unit = Object.hasOwn(UNITS, second) ? (UNITS[second] ?? 0) : 0;
    return { value: (TENS[first] ?? 0) + unit, length: unit === 0 ? 1 : 2 };
  }
  if (!Object.hasOwn(UNITS, first)) return undefined;
  const value = UNITS[first] ?? 0;
  if (second !== "muoi" || value < 2) return { value, length: 1 };
  return Object.hasOwn(AFTER_TEN, third) ? { value: value * 10 + (AFTER_TEN[third] ?? 0), length: 3 } : { value: value * 10, length: 2 };
}

/** "Hai năm", "10 năm": one number and then "năm" straight after it is how long something lasts, and names nothing. */
function lastsYears(folded: string): boolean {
  const words = folded.trim().split(" ");
  return words.length > 1 && words.at(-1) === "nam" && numberAt(words.slice(0, -1), 0)?.length === words.length - 1;
}

/** "Hai mục", "5 cái", "3 items": how many there are to be, and not which. */
const countsThings = (folded: string): boolean => {
  const words = folded.trim().split(" ");
  return words.length > 1 && /^(?:cai|muc|items?|numbers)$/.test(words.at(-1) ?? "") && numberAt(words.slice(0, -1), 0)?.length === words.length - 1;
};

/** Folded words that are only numbers, in the order said, or `undefined` when anything else is among them. */
export function readPlaces(folded: string): number[] | undefined {
  const words = folded.split(" ").filter((word, index, all) => word !== "" && (!NAMING.has(word) || (word === "tu" && all[index - 1] === "muoi")));
  if (words.length === 0 || lastsYears(folded) || countsThings(folded)) return undefined;
  const numbers: number[] = [];
  for (let at = 0; at < words.length; ) {
    const ranged = UP_TO.has(words[at] ?? "");
    const read = numberAt(words, ranged ? at + 1 : at);
    if (read === undefined) return undefined;
    if (ranged) {
      const from = numbers.at(-1);
      if (from === undefined || Math.abs(read.value - from) > LONGEST_RANGE) return undefined;
      for (let value = from; value !== read.value; ) numbers.push((value += read.value > from ? 1 : -1));
    } else numbers.push(read.value);
    at += read.length + (ranged ? 1 : 0);
  }
  return numbers;
}

export interface WordsWithExceptions {
  /** What is asked for, without the word for everything. Empty when only that, or only an exception, was said. */
  wanted: string;
  /** Whether everything was asked for: said outright, or by naming only what to leave out. */
  everything: boolean;
  /** What to leave out of it. Empty when nothing was. */
  unwanted: string;
}

/** "tất cả ảnh trừ số 3" as what is wanted and what is not, both folded. */
export function splitExceptions(words: string): WordsWithExceptions {
  const folded = ` ${foldRecallText(spellOutNumbers(words))} `;
  // "Từ ba đến tám, trừ số sáu ra": the last word belongs to the one that leaves out.
  const after = (split: RegExpExecArray): string => folded.slice(split.index + split[0].length).trim().replace(/ (?:ra|di)$/, "");
  const numbered = EXCEPT_NUMBERS.exec(folded);
  const split = EXCEPT.exec(folded) ?? (numbered !== null && readPlaces(countFromEnds(after(numbered), [])) !== undefined ? numbered : null);
  const asked = (split === null ? folded : folded.slice(0, split.index)).trim();
  const named = asked.replace(EVERYTHING, "").trim();
  const everything = named !== asked || (asked === "" && split !== null);
  const these = split !== null && everything && named.split(" ").every((word) => NAMING.has(word) || THESE.has(word) || (word === "do" && !/đỏ/iu.test(words.normalize("NFC"))));
  return { wanted: these ? "" : named, everything, unwanted: split === null ? "" : after(split) };
}

const CARDINAL = "(?:\\d{1,3}|(?:(?:hai|ba|bon|nam|sau|bay|tam|chin) )?muoi(?: (?:mot|hai|ba|bon|tu|nam|lam|nham|sau|bay|tam|chin))?|mot|hai|ba|bon|nam|sau|bay|tam|chin|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?: (?:one|two|three|four|five|six|seven|eight|nine))?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)";
const THING = "(?:cai|so|muc|o|tam|ones?|numbers?|items?|things?)";
const FROM_AN_END = {
  /** "the first three", "the last one". */
  counted: new RegExp(`(?<= )(first|last) (${CARDINAL})(?: ${THING})?(?= )`, "g"),
  /** "3 cái đầu", "ba cái cuối cùng", "two last ones". "Số 5 đâu" asks where number five is, and has no word for a thing there. */
  counting: new RegExp(`(?<= )(${CARDINAL}) (?:(?:cai|so|muc|tam) (dau tien|dau|sau cung|cuoi cung|cuoi)|(?:o )?(dau tien|sau cung|cuoi cung|last|first)(?: ${THING})?)(?= )`, "g"),
  onward: new RegExp(`(?<= )(?:(?:tu|from|starting at|starting from|bat dau tu) )?(?:(?:so|muc|number|item) )?(${CARDINAL}) (?:tro(?! xuong| lai)(?: di| len| ve sau)?|(?:cho )?(?:den|toi) (?:het|cuoi(?: cung)?)|onwards?|and (?:up|above|onwards?|later|after)|or (?:higher|above|later)|(?:to|until|through) the end)(?= )`, "g"),
  /** "On" is only this after "from": "put 5 on the left" goes nowhere near the end. */
  fromOn: new RegExp(`(?<= )from (?:(?:number|item) )?(${CARDINAL}) (?:on|up)(?= )`, "g"),
  upTo: new RegExp(`(?<= )(?:tu dau (?:cho )?(?:den|toi)|(?:from )?the (?:start|beginning) (?:to|until|through)|up (?:to|until)|everything up to) (?:(?:so|muc|number|item) )?(${CARDINAL})(?= )`, "g"),
  downward: new RegExp(`(?<= )(?:(?:tu|from) )?(?:(?:so|muc|number|item) )?(${CARDINAL}) (?:tro xuong|tro lai|and (?:below|under|down)|or (?:lower|below))(?= )`, "g"),
  first: new RegExp(`(?<= )(?:cai|so|muc|o|tam) dau tien(?= )`, "g"),
  last: new RegExp(`(?<= )(?:(?:cai|so|muc|o|tam) (?:cuoi cung|sau cung|cuoi)|last(?: ${THING})?)(?= )`, "g"),
} as const;

/**
 * "The first three", "ba cái cuối", "từ 6 trở đi" as the numbers they come to out of `available`, in folded words. A
 * number that is not there stays in, so that it is refused like any other. With nothing available, any numbers do.
 */
export function countFromEnds(folded: string, available: Iterable<number>): string {
  const there = [...available].sort((a, b) => a - b);
  const value = (words: string): number => numberAt(words.split(" "), 0)?.value ?? 0;
  const list = (numbers: readonly number[]): string => numbers.join(" ");
  const first = (count: number): string => list(count > there.length ? [...there, there.length === 0 ? 1 : count, ...(there.length === 0 && count > 1 ? [2] : [])] : there.slice(0, count));
  const last = (count: number): string => (count > there.length ? first(count) : list(there.slice(there.length - count)));
  const beyond = (from: number, keep: (number: number) => boolean): string => list(there.length === 0 ? [from, from + 1] : [from, ...there.filter((number) => number !== from && keep(number))]);
  // A count of none is no count, and what was said is left as it was.
  const some = (words: string, whole: string, then: (count: number) => string): string => (value(words) > 0 ? then(value(words)) : whole);
  return ` ${folded} `
    .replace(FROM_AN_END.counted, (whole, end: string, count: string) => some(count, whole, end === "first" ? first : last))
    .replace(FROM_AN_END.counting, (whole, count: string, near: string | undefined, far: string | undefined) => some(count, whole, /^(?:dau|first)/.test(near ?? far ?? "") ? first : last))
    .replace(FROM_AN_END.onward, (whole, from: string) => some(from, whole, (start) => beyond(start, (number) => number > start)))
    .replace(FROM_AN_END.fromOn, (whole, from: string) => some(from, whole, (start) => beyond(start, (number) => number > start)))
    .replace(FROM_AN_END.upTo, (whole, to: string) => some(to, whole, (end) => beyond(end, (number) => number < end)))
    .replace(FROM_AN_END.downward, (whole, to: string) => some(to, whole, (end) => beyond(end, (number) => number < end)))
    .replace(FROM_AN_END.first, () => first(1))
    .replace(FROM_AN_END.last, () => last(1))
    .trim();
}

/** Whether what is left after "everything" adds nothing to it: "tất cả các mục", "all the items". */
export const onlyNaming = (folded: string): boolean => folded.split(" ").every((word) => word === "" || NAMING.has(word));

export type PlaceChoice =
  | { ok: true; places: number[] }
  /** Something other than numbers was said. */
  | { ok: false; why: "not-numbers" }
  /** Numbers nothing carries, or the same one twice, so what was heard is not what is there. */
  | { ok: false; why: "unknown" | "repeated"; places: number[] };

/**
 * Exactly the numbers that were said, out of the ones there are.
 *
 * A number that is not there is never skipped over: "3 tới 40" with thirty things was misheard, or was said of a list
 * that has changed since, and taking the part that fits would choose something nobody asked for.
 */
export function choosePlaces(words: string, available: Iterable<number>): PlaceChoice {
  const { wanted, everything, unwanted } = splitExceptions(words);
  const there = new Set(available);
  const named = wanted === "" || (everything && onlyNaming(wanted)) ? [] : readPlaces(countFromEnds(wanted, there));
  const left = unwanted === "" ? [] : readPlaces(countFromEnds(unwanted, there));
  if (named === undefined || left === undefined || (named.length === 0 && !everything)) return { ok: false, why: "not-numbers" };
  const unknown = [...new Set([...named, ...left].filter((place) => !there.has(place)))];
  if (unknown.length > 0) return { ok: false, why: "unknown", places: unknown };
  for (const said of [named, left]) {
    const twice = [...new Set(said.filter((place, index) => said.indexOf(place) !== index))];
    if (twice.length > 0) return { ok: false, why: "repeated", places: twice };
  }
  const without = new Set(left);
  const places = (named.length === 0 ? [...there] : named).filter((place) => !without.has(place)).sort((a, b) => a - b);
  return { ok: true, places };
}
