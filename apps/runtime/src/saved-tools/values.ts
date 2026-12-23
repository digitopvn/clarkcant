import type { SavedToolCell, SavedToolFieldType, SavedToolUnit } from "@clarkcant/contracts";

/**
 * What a column of written values means: its type, its unit, and whether the writing leaves room for two readings.
 *
 * Two people write the same number differently, and the same writing can be two numbers: "1.250" is one and a quarter or
 * one thousand two hundred and fifty, and "03/04" is two days. A column is read as a whole, because one value in it often
 * settles the rest. When nothing in it does, that is the answer, and the person is asked.
 */

export type DecimalMark = "dot" | "comma";
export type DateOrder = "day-first" | "month-first";

export interface ColumnProfile {
  type: SavedToolFieldType | "mixed" | "empty";
  /** Every unit the values or the heading name. More than one is a column that cannot be added up. */
  units: SavedToolUnit[];
  /** Set when the values can be read two ways and nothing in the column says which. */
  unclear?: "decimal" | "date-order";
  decimal: DecimalMark;
  dateOrder: DateOrder;
  filled: number;
}

/* ------------------------------------------------------------------ *
 * Units
 * ------------------------------------------------------------------ */

const CURRENCY_WORDS: Readonly<Record<string, string>> = {
  "₫": "VND", "đ": "VND", vnd: "VND", "vnđ": "VND", "đồng": "VND",
  $: "USD", "us$": "USD", usd: "USD",
  "€": "EUR", eur: "EUR", "£": "GBP", gbp: "GBP", "¥": "JPY", jpy: "JPY", yen: "JPY",
  "cn¥": "CNY", cny: "CNY", rmb: "CNY", "₩": "KRW", krw: "KRW", "฿": "THB", thb: "THB",
  "s$": "SGD", sgd: "SGD", "a$": "AUD", aud: "AUD", "c$": "CAD", cad: "CAD", "hk$": "HKD", hkd: "HKD",
  "nt$": "TWD", twd: "TWD", "₹": "INR", inr: "INR", "₱": "PHP", php: "PHP", rp: "IDR", idr: "IDR", rm: "MYR", myr: "MYR",
  chf: "CHF", nzd: "NZD", sek: "SEK", nok: "NOK", dkk: "DKK",
};

/** Currencies nobody writes a fraction of, so a mark in one is a thousands mark. */
const WHOLE_CURRENCIES = new Set(["VND", "JPY", "KRW", "IDR"]);

/** Measures by what they measure, each with its size in the first one. Only these can be turned into one another. */
const MEASURES: readonly Readonly<Record<string, number>>[] = [
  { m: 1, km: 1000, cm: 0.01, mm: 0.001, mi: 1609.344, ft: 0.3048, in: 0.0254, yd: 0.9144 },
  { kg: 1, g: 0.001, mg: 0.000001, t: 1000, lb: 0.45359237, oz: 0.028349523125 },
  { l: 1, ml: 0.001, "m³": 1000 },
  { h: 1, min: 1 / 60, s: 1 / 3600 },
  { "m²": 1, "km²": 1_000_000, ha: 10_000 },
  { "%": 1 },
  { "°C": 1 },
  { "°F": 1 },
];
const MEASURE_WORDS: Readonly<Record<string, string>> = {
  "giờ": "h", hour: "h", hours: "h", hrs: "h", hr: "h", "phút": "min", mins: "min", minutes: "min", "giây": "s", sec: "s",
  miles: "mi", mile: "mi", feet: "ft", lbs: "lb", pounds: "lb", "lít": "l", litre: "l", liter: "l", "tấn": "t", m2: "m²", m3: "m³", km2: "km²",
};
const MEASURE_SYMBOLS = new Map(MEASURES.flatMap((family) => Object.keys(family).map((symbol) => [symbol.toLowerCase(), symbol] as const)));

/** The unit a word names, or nothing. A word that is not a known unit is left as a word, never guessed at. */
export function unitOfWord(word: string): SavedToolUnit | undefined {
  const key = word.trim().toLowerCase().normalize("NFC");
  if (key === "") return undefined;
  const code = Object.hasOwn(CURRENCY_WORDS, key) ? CURRENCY_WORDS[key] : undefined;
  if (code !== undefined) return { kind: "currency", code };
  const symbol = (Object.hasOwn(MEASURE_WORDS, key) ? MEASURE_WORDS[key] : undefined) ?? MEASURE_SYMBOLS.get(key);
  return symbol === undefined ? undefined : { kind: "measure", symbol };
}

/**
 * The unit a part or a column of a mini-app is said to be in. Its maker named it, so a word this file does not know
 * ("triệu đồng", "rolls") is still a unit: left out, other data would stand under it without a question.
 */
export function unitNamed(word: string): SavedToolUnit | undefined {
  const symbol = word.trim();
  return unitOfWord(symbol) ?? (symbol === "" || symbol.length > 16 ? undefined : { kind: "measure", symbol });
}

/**
 * The unit a heading names: "Cost (USD)", "Distance [km]", "Chi phí, VND". A currency is also read from a bare word, for
 * nobody has a column called "Amount USD" about anything else; a bare "t", "in" or "s" is more likely a word.
 */
export function unitOfHeading(heading: string): SavedToolUnit | undefined {
  for (const match of heading.matchAll(/[([]\s*([^)\]]{1,12})\s*[)\]]/gu)) {
    const unit = unitOfWord(match[1] ?? "");
    if (unit !== undefined) return unit;
  }
  const last = /[,/:]\s*([^\s,/:]{1,8})\s*$/u.exec(heading)?.[1];
  const named = last === undefined ? undefined : unitOfWord(last);
  if (named !== undefined) return named;
  for (const word of heading.split(/[\s_-]+/u)) {
    const unit = unitOfWord(word);
    if (unit?.kind === "currency" && (word.length === 3 || /[^\p{L}\d]/u.test(word))) return unit;
  }
  return undefined;
}

export function sameUnit(a: SavedToolUnit | undefined, b: SavedToolUnit | undefined): boolean {
  return unitKey(a) === unitKey(b);
}

export function unitKey(unit: SavedToolUnit | undefined): string {
  if (unit === undefined) return "";
  return unit.kind === "currency" ? unit.code : unit.symbol;
}

/** The size of one measure in another when both measure the same thing. Never offered for a currency: a rate is a fact of the day. */
export function measureRate(from: SavedToolUnit, to: SavedToolUnit): number | undefined {
  if (from.kind !== "measure" || to.kind !== "measure") return undefined;
  const family = MEASURES.find((sizes) => sizes[from.symbol] !== undefined && sizes[to.symbol] !== undefined);
  if (family === undefined) return undefined;
  return (family[from.symbol] as number) / (family[to.symbol] as number);
}

/** Whether words mention a unit, by its code, its symbol or its name: "Chi phí (₫)" speaks of VND. */
export function mentionsUnit(text: string, unit: SavedToolUnit): boolean {
  const key = unitKey(unit);
  return text.split(/[\s(),[\]/:;]+/u).some((word) => word !== "" && unitKey(unitOfWord(word)) === key);
}

/* ------------------------------------------------------------------ *
 * Numbers and dates
 * ------------------------------------------------------------------ */

const DOT_DECIMAL = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/u;
const COMMA_DECIMAL = /^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/u;
const SPACES = /[\s\u00a0\u202f']/gu;

interface WrittenNumber {
  body: string;
  negative: boolean;
  unit?: SavedToolUnit;
}

/** The digits, sign and unit of a written number. A unit word this file does not know makes it text, not a number. */
function writtenNumber(text: string): WrittenNumber | undefined {
  const match = /^([-−+])?\s*([^\d\s.,+−-][^\d]{0,7}?)?\s*([-−+])?\s*(\d[\d.,\s\u00a0\u202f']*)([^\d]{0,12})$/u.exec(text.trim());
  if (match === null) return undefined;
  const words = [match[2], match[5]].map((word) => (word ?? "").trim()).filter((word) => word !== "");
  if (words.length > 1) return undefined;
  const unit = words[0] === undefined ? undefined : unitOfWord(words[0]);
  if (words[0] !== undefined && unit === undefined) return undefined;
  // Only money is written in front of its number. "T1" and "m2" are names of things, not a tonne and two metres.
  if (unit?.kind === "measure" && (match[2] ?? "").trim() !== "") return undefined;
  const signs = [match[1], match[3]].filter((sign) => sign !== undefined);
  if (signs.length > 1) return undefined;
  return {
    body: (match[4] ?? "").replace(SPACES, ""),
    negative: signs[0] !== undefined && signs[0] !== "+",
    ...(unit === undefined ? {} : { unit }),
  };
}

function numberFrom(written: WrittenNumber, decimal: DecimalMark): number | undefined {
  const { body } = written;
  if (!(decimal === "dot" ? DOT_DECIMAL : COMMA_DECIMAL).test(body)) return undefined;
  const plain = decimal === "dot" ? body.replaceAll(",", "") : body.replaceAll(".", "").replace(",", ".");
  const value = Number(plain);
  return Number.isFinite(value) ? (written.negative ? -value : value) : undefined;
}

export function readNumber(cell: SavedToolCell | undefined, decimal: DecimalMark): number | undefined {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : undefined;
  if (typeof cell !== "string") return undefined;
  const written = writtenNumber(cell);
  return written === undefined ? undefined : numberFrom(written, decimal);
}

function realDay(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const two = (value: number): string => String(value).padStart(2, "0");

/** A date as `YYYY-MM-DD`, or an instant that carries its own offset, unchanged. */
export function readDate(cell: SavedToolCell | undefined, order: DateOrder): string | undefined {
  if (typeof cell !== "string") return undefined;
  const text = cell.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u.test(text)) {
    const [year, month, day] = text.slice(0, 10).split("-").map(Number) as [number, number, number];
    return realDay(year, month, day) && !Number.isNaN(Date.parse(text)) ? text : undefined;
  }
  const yearFirst = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/u.exec(text);
  const yearLast = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/u.exec(text);
  let parts: [number, number, number] | undefined;
  if (yearFirst !== null) parts = [Number(yearFirst[1]), Number(yearFirst[2]), Number(yearFirst[3])];
  else if (yearLast !== null) {
    const [first, second, year] = [Number(yearLast[1]), Number(yearLast[2]), Number(yearLast[3])];
    parts = order === "day-first" ? [year, second, first] : [year, first, second];
  }
  if (parts === undefined || !realDay(...parts)) return undefined;
  return `${String(parts[0])}-${two(parts[1])}-${two(parts[2])}`;
}

const YES = new Set(["true", "yes", "có", "đúng"]);
const NO = new Set(["false", "no", "không", "sai"]);

export function readBoolean(cell: SavedToolCell | undefined): boolean | undefined {
  if (typeof cell === "boolean") return cell;
  if (typeof cell !== "string") return undefined;
  const word = cell.trim().toLowerCase().normalize("NFC");
  return YES.has(word) ? true : NO.has(word) ? false : undefined;
}

export function isBlank(cell: SavedToolCell | undefined): boolean {
  return cell === null || cell === undefined || (typeof cell === "string" && cell.trim() === "");
}

/* ------------------------------------------------------------------ *
 * A whole column
 * ------------------------------------------------------------------ */

function decimalOf(cells: readonly SavedToolCell[], units: readonly SavedToolUnit[]): { decimal: DecimalMark; unclear: boolean } {
  const written = cells.flatMap((cell) => {
    const read = typeof cell === "string" ? writtenNumber(cell) : undefined;
    return read === undefined ? [] : [read];
  });
  const fits = (decimal: DecimalMark): boolean => written.every((value) => numberFrom(value, decimal) !== undefined);
  const dot = fits("dot");
  const comma = fits("comma");
  if (dot !== comma) return { decimal: dot ? "dot" : "comma", unclear: false };
  if (!dot || written.every((value) => numberFrom(value, "dot") === numberFrom(value, "comma"))) return { decimal: "dot", unclear: false };
  // Both readings fit and differ, so every mark stands before exactly three digits. A currency without fractions has
  // only one honest reading of that.
  if (units.length === 1 && units[0]?.kind === "currency" && WHOLE_CURRENCIES.has(units[0].code)) {
    return { decimal: written.some((value) => value.body.includes(".")) ? "comma" : "dot", unclear: false };
  }
  return { decimal: "dot", unclear: true };
}

function dateOrderOf(cells: readonly SavedToolCell[]): { order: DateOrder; unclear: boolean } {
  const fits = (order: DateOrder): boolean => cells.every((cell) => readDate(cell, order) !== undefined);
  const day = fits("day-first");
  const month = fits("month-first");
  if (day !== month) return { order: day ? "day-first" : "month-first", unclear: false };
  const differ = cells.some((cell) => readDate(cell, "day-first") !== readDate(cell, "month-first"));
  return { order: "day-first", unclear: day && differ };
}

/** Read a column's values together. `heading` is its name, which often carries the unit the values leave out. */
export function profileColumn(heading: string, cells: readonly (SavedToolCell | undefined)[]): ColumnProfile {
  const filled = cells.filter((cell): cell is Exclude<SavedToolCell, null> => !isBlank(cell));
  const units = new Map<string, SavedToolUnit>();
  let numbers = 0;
  for (const cell of filled) {
    if (typeof cell === "number") numbers += 1;
    else if (typeof cell === "string") {
      const written = writtenNumber(cell);
      if (written === undefined) continue;
      numbers += 1;
      if (written.unit !== undefined) units.set(unitKey(written.unit), written.unit);
    }
  }
  const base = { decimal: "dot", dateOrder: "day-first", filled: filled.length } as const;
  if (filled.length === 0) return { ...base, type: "empty", units: [] };
  if (filled.every((cell) => readBoolean(cell) !== undefined)) return { ...base, type: "boolean", units: [] };

  const dates = filled.filter((cell) => readDate(cell, "day-first") !== undefined || readDate(cell, "month-first") !== undefined).length;
  if (dates === filled.length) {
    const { order, unclear } = dateOrderOf(filled);
    const timed = filled.some((cell) => typeof cell === "string" && cell.includes("T"));
    return { ...base, type: timed ? "datetime" : "date", units: [], dateOrder: order, ...(unclear ? { unclear: "date-order" as const } : {}) };
  }
  if (numbers > 0) {
    const named = unitOfHeading(heading);
    if (units.size === 0 && named !== undefined) units.set(unitKey(named), named);
    const found = [...units.values()];
    const { decimal, unclear } = decimalOf(filled, found);
    const read = filled.filter((cell) => readNumber(cell, decimal) !== undefined).length;
    if (read === filled.length) {
      return { ...base, type: "number", units: found, decimal, ...(unclear ? { unclear: "decimal" as const } : {}) };
    }
    // Mostly numbers with some words is a numeric column with something wrong in it, not a column of text.
    if (read * 2 >= filled.length) return { ...base, type: "mixed", units: found, decimal };
  }
  return { ...base, type: "text", units: [] };
}

/* ------------------------------------------------------------------ *
 * Writing a value out
 * ------------------------------------------------------------------ */

export function roundFor(value: number, unit: SavedToolUnit | undefined): number {
  const places = unit?.kind === "currency" ? (WHOLE_CURRENCIES.has(unit.code) ? 0 : 2) : 6;
  const scale = 10 ** places;
  const scaled = Math.round(value * scale) / scale;
  return Number.isFinite(scaled) ? scaled : value;
}

/** A number with its unit, the way the reader's language writes it. */
export function writeQuantity(value: number, unit: SavedToolUnit | undefined, locale: string): string {
  const format: Intl.NumberFormatOptions = unit?.kind === "currency"
    ? { style: "currency", currency: unit.code, ...(WHOLE_CURRENCIES.has(unit.code) ? { maximumFractionDigits: 0 } : {}) }
    : { maximumFractionDigits: 6 };
  const text = new Intl.NumberFormat(locale === "vi" ? "vi-VN" : "en-US", format).format(value).replaceAll("\u00a0", " ");
  if (unit?.kind !== "measure") return text;
  return unit.symbol === "%" ? `${text}%` : `${text} ${unit.symbol}`;
}

/** A unit as a short label: `USD`, `km`. */
export const unitLabel = (unit: SavedToolUnit): string => unitKey(unit);
