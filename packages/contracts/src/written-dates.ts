/**
 * Reading a day the way people write one, and writing it back in their language.
 *
 * A day is kept as `YYYY-MM-DD`, which is the same for everybody and sorts as text. "3/4/2026" is the third of April to
 * one person and the fourth of March to another, so what can be two days is given back as both and never as one of them.
 */

export type WrittenDateLocale = "en" | "vi";
export type DateOrder = "day-first" | "month-first";

export type DateReading =
  | { kind: "day"; day: string }
  /** The same writing, day first and month first. */
  | { kind: "either"; days: [dayFirst: string, monthFirst: string] }
  | { kind: "none" };

const two = (value: number): string => String(value).padStart(2, "0");

/** A day as `YYYY-MM-DD`, or undefined when the calendar has no such day. */
export function isoDay(year: number, month: number, day: number): string | undefined {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return `${String(year).padStart(4, "0")}-${two(month)}-${two(day)}`;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** Whether a value is a day the way days are kept. */
export function isIsoDay(value: unknown): value is string {
  const match = typeof value === "string" ? ISO.exec(value) : null;
  return match !== null && isoDay(Number(match[1]), Number(match[2]), Number(match[3])) !== undefined;
}

const YEAR_FIRST = /^(\d{4})\s?[-/.]\s?(\d{1,2})\s?[-/.]\s?(\d{1,2})$/u;
const YEAR_LAST = /^(\d{1,2})\s?[-/.]\s?(\d{1,2})\s?[-/.]\s?(\d{4})$/u;
const VI_WORDS = /^(?:ngày\s+)?(\d{1,2})\s*(?:tháng|thg)\.?\s*(\d{1,2})\s*,?\s*(?:năm\s+)?(\d{4})$/iu;
const EN_DAY_FIRST = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})\.?,?\s+(\d{4})$/iu;
const EN_MONTH_FIRST = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/iu;
const EN_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function monthOf(word: string): number {
  const name = word.toLowerCase();
  return EN_MONTHS.findIndex((month) => month === name || month.slice(0, 3) === name || (name === "sept" && month === "september")) + 1;
}

/**
 * Read one written day.
 *
 * `order` settles what digits alone leave open. A date in words, or one that starts with its year, never needs it, and
 * digits that make a day only one way are read that way whatever the order says.
 */
export function readWrittenDay(text: string, order?: DateOrder): DateReading {
  const written = text.normalize("NFC").trim();
  const day = (year: string | undefined, month: number, at: string | undefined): DateReading => {
    const read = month === 0 ? undefined : isoDay(Number(year), month, Number(at));
    return read === undefined ? { kind: "none" } : { kind: "day", day: read };
  };
  const yearFirst = YEAR_FIRST.exec(written);
  if (yearFirst !== null) return day(yearFirst[1], Number(yearFirst[2]), yearFirst[3]);
  const vi = VI_WORDS.exec(written);
  if (vi !== null) return day(vi[3], Number(vi[2]), vi[1]);
  const dayFirst = EN_DAY_FIRST.exec(written);
  if (dayFirst !== null) return day(dayFirst[3], monthOf(dayFirst[2] ?? ""), dayFirst[1]);
  const monthFirst = EN_MONTH_FIRST.exec(written);
  if (monthFirst !== null) return day(monthFirst[3], monthOf(monthFirst[1] ?? ""), monthFirst[2]);
  const digits = YEAR_LAST.exec(written);
  if (digits === null) return { kind: "none" };
  const [first, second, year] = [Number(digits[1]), Number(digits[2]), Number(digits[3])];
  const asDay = isoDay(year, second, first);
  const asMonth = isoDay(year, first, second);
  if (asDay === undefined && asMonth === undefined) return { kind: "none" };
  if (asDay === undefined || asMonth === undefined || asDay === asMonth) return { kind: "day", day: (asDay ?? asMonth) as string };
  if (order !== undefined) return { kind: "day", day: order === "day-first" ? asDay : asMonth };
  return { kind: "either", days: [asDay, asMonth] };
}

/**
 * How somebody writing in this language orders a day in digits, or undefined when they may mean either: Vietnamese is
 * always written day first, while English is written both ways.
 */
export const dateOrderOf = (locale: WrittenDateLocale): DateOrder | undefined => (locale === "vi" ? "day-first" : undefined);

/**
 * The order a column of days was written in, when one of them settles it: "25/04/2026" can only be day first, so the
 * "03/04/2026" above it is too. A column that holds both kinds settles nothing.
 */
export function columnDateOrder(values: readonly unknown[]): DateOrder | undefined {
  let dayFirst = false;
  let monthFirst = false;
  for (const value of values) {
    const digits = typeof value === "string" ? YEAR_LAST.exec(value.trim()) : null;
    if (digits === null) continue;
    if (Number(digits[1]) > 12) dayFirst = true;
    if (Number(digits[2]) > 12) monthFirst = true;
  }
  return dayFirst === monthFirst ? undefined : dayFirst ? "day-first" : "month-first";
}

/** A kept day in the reader's language. Anything that is not one is given back as it is. */
export function writeDay(value: string, locale: WrittenDateLocale): string {
  if (!isIsoDay(value)) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}

/** A kept day as somebody types one, which reads back as the same day: "03/04/2026" in Vietnamese, "Apr 3, 2026" in English. */
export function typedDay(value: string, locale: WrittenDateLocale): string {
  const [year, month, day] = value.split("-");
  return locale === "vi" && isIsoDay(value) ? `${String(day)}/${String(month)}/${String(year)}` : writeDay(value, locale);
}

/** How many days lie from one day to another; negative when the second is earlier. */
export function daysBetween(from: string, to: string): number | null {
  if (!isIsoDay(from) || !isIsoDay(to)) return null;
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
