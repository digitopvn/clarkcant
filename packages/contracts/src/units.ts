/**
 * The units an amount is written in, and which words name the same one.
 *
 * "₫", "đ", "VND" and "đồng" are one unit, and "giờ" and "h" are another. Amounts are compared by the unit and never by
 * the word, so two spellings are no conflict and two currencies always are.
 */
export type NamedUnit = { kind: "currency"; code: string } | { kind: "measure"; symbol: string };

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
export const WHOLE_CURRENCIES: ReadonlySet<string> = new Set(["VND", "JPY", "KRW", "IDR"]);

/** Measures by what they measure, each with its size in the first one. Only these can be turned into one another. */
export const UNIT_MEASURES: readonly Readonly<Record<string, number>>[] = [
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
const MEASURE_SYMBOLS = new Map(UNIT_MEASURES.flatMap((family) => Object.keys(family).map((symbol) => [symbol.toLowerCase(), symbol] as const)));

/** The unit a word names, or nothing. A word that is not a known unit is left as a word, never guessed at. */
export function unitOfWord(word: string): NamedUnit | undefined {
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
export function unitNamed(word: string): NamedUnit | undefined {
  const symbol = word.trim();
  return unitOfWord(symbol) ?? (symbol === "" || symbol.length > 16 ? undefined : { kind: "measure", symbol });
}

export function sameUnit(a: NamedUnit | undefined, b: NamedUnit | undefined): boolean {
  return unitKey(a) === unitKey(b);
}

export function unitKey(unit: NamedUnit | undefined): string {
  if (unit === undefined) return "";
  return unit.kind === "currency" ? unit.code : unit.symbol;
}
