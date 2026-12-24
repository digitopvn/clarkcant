import { foldRecallText, TRAY_ITEMS_MAX, type AppIntent, type TrayPosition } from "@clarkcant/contracts";

/**
 * Which things in the context tray the words after a verb name: "ảnh thứ hai", "mục 1, 3 và 5", "the last two pictures".
 *
 * Every word has to be accounted for. A sentence with anything else in it names no place, and is left to Clark.
 */

const ORDINALS: Readonly<Record<string, number>> = {
  "dau tien": 1, dau: 1, "thu nhat": 1, "thu hai": 2, "thu nhi": 2, "thu ba": 3, "thu tu": 4, "thu bon": 4,
  "thu nam": 5, "thu sau": 6, "thu bay": 7, "thu tam": 8, "thu chin": 9, "thu muoi": 10,
  cuoi: -1, "cuoi cung": -1, "sau cung": -1,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, last: -1,
};
const NUMBERS: Readonly<Record<string, number>> = {
  mot: 1, hai: 2, ba: 3, bon: 4, nam: 5, sau: 6, bay: 7, tam: 8, chin: 9, muoi: 10,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const PICTURE = "(?:tam anh|tam hinh|buc anh|buc hinh|hinh anh|anh chup|anh|hinh|tam|picture|image|photo|screenshot)";
const ITEM = "(?:muc|cai|tep|file|doan chu|item|thing|one|text)";
/** "ảnh thứ hai", "mục số 2", "picture 2". */
const NAME_FIRST = new RegExp(`^(?:(${PICTURE})|${ITEM}) (?:so |number |no )?(.+)$`);
/** "the second picture", "2nd one", "the last". */
const PLACE_FIRST = new RegExp(`^(?:the )?(\\S+)(?: (?:(${PICTURE})|${ITEM}))?$`);

/** The things a sentence names. Below zero a place is counted from the end. */
export interface NamedPlaces {
  places: readonly number[];
  thing: "picture" | "item";
  /** By the number drawn on them, "ảnh 2 và 3", and not by their order, "ảnh thứ hai và thứ ba". */
  numbered: boolean;
}

export const own = <Value>(table: Readonly<Record<string, Value>>, key: string): Value | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

const isNumber = (said: string): boolean => /^\d+$/.test(said) || own(NUMBERS, said) !== undefined;

export function placeOf(said: string): number | undefined {
  const digits = said.replace(/^thu (?=\d)/, "").replace(/^(\d+)(?:st|nd|rd|th)$/, "$1");
  if (!/^\d{1,2}$/.test(digits)) return own(ORDINALS, said) ?? own(NUMBERS, said);
  const value = Number(digits);
  return value >= 1 && value <= TRAY_ITEMS_MAX ? value : undefined;
}

/** One thing: which, whether it was called a picture, and whether by a number, "ảnh 2", and not "ảnh thứ hai". */
export function onePlace(said: string, english: boolean): NamedPlaces | undefined {
  const [, picture, place = ""] = NAME_FIRST.exec(said) ?? [];
  const named = placeOf(place);
  if (named !== undefined) return { places: [named], thing: picture === undefined ? "item" : "picture", numbered: isNumber(place) };
  // English puts the place first. "Bỏ đầu" and "go first" name no thing at all.
  if (!english) return undefined;
  const [, ordinal = "", thing] = PLACE_FIRST.exec(said) ?? [];
  // A bare number is not a place: "bỏ hai" says nothing about the second thing. "The second" and "2nd" do.
  if (own(ORDINALS, ordinal) === undefined && !/^\d+(?:st|nd|rd|th)$/.test(ordinal)) return undefined;
  const asked = placeOf(ordinal);
  return asked === undefined ? undefined : { places: [asked], thing: thing === undefined ? "item" : "picture", numbered: false };
}

const THINGS = `(?:(${PICTURE})s?|${ITEM}s?)`;
/** "Hai ảnh cuối", "2 cái đầu tiên". */
const COUNT_THEN_END = new RegExp(`^(?:ca )?(\\S+) (?:cai )?${THINGS} (dau tien|dau|cuoi cung|cuoi|sau cung)$`);
/** "The last two pictures", "first 3". */
const END_THEN_COUNT = new RegExp(`^(?:the )?(first|last) (\\S+)(?: ${THINGS})?$`);
/** Between two of them. Two numbers side by side are two: the comma that stood there is gone by now. */
const AND = / (?:va|voi|cung voi|lan|and) |(?<=\d) (?=\d)/;
const TO = / (?:den|toi|to|through|thru) /;
const THING_FIRST = new RegExp(`^(?:(?:cac|nhung|may|ca|the|both) )?${THINGS} (?:(?:so|numbers?|no) )?(.+)$`);
const THING_LAST = new RegExp(`^(?:the )?(\\S+) ${THINGS}$`);

/** "Hai ảnh cuối": the places it covers, or none where no number of them is said. */
function atOneEnd(said: string): NamedPlaces | undefined {
  const [, before, one, where] = COUNT_THEN_END.exec(said) ?? [];
  const [, end, after, other] = END_THEN_COUNT.exec(said) ?? [];
  const count = before ?? after ?? "";
  const many = isNumber(count) ? placeOf(count) : undefined;
  if (many === undefined) return undefined;
  const last = end === "last" || (where !== undefined && !where.startsWith("dau"));
  return { places: Array.from({ length: many }, (_, index) => (last ? -1 - index : 1 + index)), thing: (one ?? other) === undefined ? "item" : "picture", numbered: false };
}

/**
 * Several things: "ảnh 2 và 3", "pictures 2 to 4", "the second and third pictures", "hai ảnh cuối".
 *
 * Without a word for the things, bare numbers name nothing in the tray, as "bỏ 2 và 3" can as well be about a list on the
 * screen, and neither do Vietnamese places: "thứ hai và thứ ba" are two days. `bare` says that nothing else can be meant.
 */
export function severalPlaces(said: string, { english, bare = false }: { english: boolean; bare?: boolean }): NamedPlaces | undefined {
  const run = atOneEnd(said);
  if (run !== undefined) return run;
  const places = new Set<number>();
  const things = new Set<NamedPlaces["thing"]>();
  let numbered = true;
  let named = 0;
  for (const part of said.split(AND)) {
    const [, first, rest] = THING_FIRST.exec(part) ?? [];
    const [, order, last] = rest === undefined ? (THING_LAST.exec(part) ?? []) : [];
    // "The third picture" is a place. "Three pictures" is how many, and says nothing about which.
    if (order !== undefined && isNumber(order)) return undefined;
    if ((rest ?? order) !== undefined) things.add((first ?? last) === undefined ? "item" : "picture");
    const ends = (rest ?? order ?? part).split(TO).map((end) => end.replace(/^(?:the|so) /, "").replace(new RegExp(`^${THINGS} (?=.)`), ""));
    const [from, to = from] = ends.map(placeOf);
    if (ends.length > 2 || from === undefined || to === undefined || (ends.length === 2 && (from < 1 || to <= from))) return undefined;
    named += ends.length;
    for (let place = from; place <= to; place += 1) places.add(place);
    numbered &&= ends.every((end, index) => isNumber(end) || [from, to][index] === -1);
  }
  if (named < 2 || things.size > 1 || (things.size === 0 && !bare && (numbered || !english))) return undefined;
  return { places: [...places], thing: [...things][0] ?? "item", numbered };
}

/** A sentence made ready to be read for several places: a comma between two of them is "and", and "2-4" is a range. */
export function foldPlaces(text: string): string | undefined {
  // "2.5" and "1/2" are one number each, and no place.
  if (/\d[./:]\d/.test(text)) return undefined;
  return foldRecallText(
    text
      .replace(/(\d)\s*(?:[-–—~]|\.{2,}|…)\s*(?=\d)/g, "$1 to ")
      .replace(/([\p{L}\p{M}\d]+)\s*[,;](?!\s*(?:and|và|va|&)(?:\s|$))/gu, (all, word: string) => (placeOf(foldRecallText(word)) === undefined ? all : `${word} và `)),
  ).replace(/ va$/, "");
}

/** How places go with an intent. One is `trayPosition`, which a page from before several could be named reads too. */
export function asTrayPlaces({ places, thing, numbered }: NamedPlaces, except?: NamedPlaces["thing"]): Pick<AppIntent, "trayPosition" | "trayPositions" | "trayExcept" | "trayThing" | "trayNumbered"> {
  const [only = 0] = places;
  return {
    ...(places.length === 1 && except === undefined ? { trayPosition: only as TrayPosition } : { trayPositions: [...places] }),
    ...(except === undefined ? {} : { trayExcept: except }),
    trayThing: thing,
    ...(numbered && thing === "picture" ? { trayNumbered: true } : {}),
  };
}
