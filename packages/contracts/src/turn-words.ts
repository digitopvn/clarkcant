import { ATTACHMENT_LIMITS } from "./attachments.ts";
import { aboutPictures } from "./capture-about.ts";
import { foldRecallText, readRecallQuery } from "./scene-recall.ts";
import { foldForNumbers, onlyNaming, readPlaces, spellOutNumbers } from "./spoken-places.ts";
import {
  ALL_OF, ARTICLES, ASKED_LAST, BEFORE, BEFORE_FIRST, BESIDE, BRINGING_BACK, CLASSIFIERS, CORRECTED, CORRECTED_BY, ENDS_FIRST, ENDS_LAST, ENGLISH_PLACE, HANDLING, HESITATIONS, IN_HAND, IT, JOINS, JUST_DONE, LARGEST, LARGEST_FIRST, LEFT_ASIDE, MAKING, MANY,
  NTH_AFTER, NTH_FIRST, OF_IT, OTHER_VERBS, PLACED_FIRST, PLACES, POINTING, POINTING_FIRST, POLITE_AFTER, POLITE_BEFORE, RATHER, REFUSING, REMAINING, SIZES, SMALLEST, SMALLEST_FIRST, SPOKEN_TO, TIMES, UNDOING, VERBS, VERBS_AROUND, WITHDRAWN,
} from "./turn-phrases.ts";
import { phrases, same, taken, tokensOf, type Token } from "./word-tokens.ts";

/**
 * What a sentence points at: "xóa cái bên trái", "so sánh cái này với cái kia", "open the one before", "mấy ảnh vừa chụp".
 *
 * This reads words and nothing else. It does not know what is on the screen, so it never says which thing is meant, and
 * a sentence that only looks like pointing ("cái này là gì?" with nothing chosen) is told apart by whoever does know.
 * Both languages are read by one list, because people mix them: "delete cái bên trái", "mở cái on the right".
 */

export const TURN_PLACES = ["left", "right", "top", "bottom", "middle"] as const;
export type TurnPlace = (typeof TURN_PLACES)[number];

/** What can be done to a thing on the canvas by its id, whichever way it was named. */
export type TurnVerb = "open" | "remove" | "select" | "group";

export interface TurnReference {
  /** `this`: pressed, chosen or open. `place`: where it was. `before`: what was in front of the person earlier. `name`: what it is called. */
  by: "this" | "place" | "before" | "name";
  place: TurnPlace | null;
  /** How many were named, or `null` for "mấy cái này", "these". */
  count: number | null;
  /** The words between, which narrow it: "ảnh biển" in "cái ảnh biển này". Empty when there were none. */
  named: string;
  /** Set when a piece of something was meant and not the whole of it: "dòng này", "this section". */
  part: "row" | "section" | null;
  /** With `top` or `bottom`: which end of it, "góc trên bên phải". */
  corner?: "left" | "right";
  /** What the place is seen from: "bên phải ảnh biển". A `null` place beside this is anywhere next to it. */
  near?: TurnReference;
  /** Not the one in hand: `there` for "cái kia" and "the other one", `rest` for all that is left, "mấy cái còn lại". */
  away?: "there" | "rest";
  /** Which one in the order they stand in, `-1` for the last. */
  nth?: number;
  size?: "largest" | "smallest";
}

export interface TurnWords {
  references: TurnReference[];
  /** Set only when the whole sentence is this verb and what it is done to, so nothing that was said is passed over. */
  verb: TurnVerb | null;
  /** The request was taken back before the sentence ended: "xóa cái này, à mà thôi". */
  withdrawn?: true;
  /** The sentence says not to: "đừng xóa cái bên trái". */
  refused?: true;
}

const isNoun = (tokens: readonly Token[], at: number): boolean => {
  const token = tokens[at];
  if (token === undefined) return false;
  if (CLASSIFIERS.some((word) => same(token, word)) || Object.hasOwn(PART_NOUNS, token.word)) return true;
  // A name for a kind of thing, alone or as the end of one: "ảnh", "bảng", "screenshot", "biểu đồ".
  return readRecallQuery(token.word).terms.some((term) => term.looks.length > 0) || (at > 0 && readRecallQuery(`${tokens[at - 1]?.word ?? ""} ${token.word}`).terms.some((term) => term.words.length === 2));
};
/** Names for a piece of a thing. A canvas action is never done to one of these. */
const PART_NOUNS: Readonly<Record<string, "row" | "section">> = { dòng: "row", hàng: "row", row: "row", rows: "row", line: "row", lines: "row", phần: "section", đoạn: "section", section: "section", sections: "section" };
const isClassifier = (token: Token | undefined): boolean => CLASSIFIERS.some((word) => same(token, word));
const isJoin = (token: Token | undefined): boolean => JOINS.some((word) => same(token, word));

/** The number of things a word before the noun asks for. */
function countAt(tokens: readonly Token[], at: number): number | null | undefined {
  const token = tokens[at];
  if (token === undefined) return undefined;
  if (MANY.some((word) => same(token, word))) return null;
  if (same(token, "both")) return 2;
  // "Đổi tên cái này": a name, though without its mark it is written like the English number.
  if (token.folded === "ten" && (token.word !== "ten" || ["doi", "dat", "lai"].includes(tokens[at - 1]?.folded ?? ""))) return undefined;
  const number = isClassifier(token) ? undefined : readPlaces(token.folded);
  return number?.length === 1 && (number[0] ?? 0) <= 20 ? number[0] : undefined;
}

interface Found extends TurnReference {
  from: number;
  to: number;
}

/** The verb that begins at `at`, the longest one, and how many words it takes. */
function verbAt(tokens: readonly Token[], at: number): { verb: TurnVerb; length: number } | undefined {
  let longest: { verb: TurnVerb; length: number } | undefined;
  for (const [verb, among] of VERBS) {
    const length = taken(tokens, at, among);
    if (length > (longest?.length ?? 0)) longest = { verb, length };
  }
  return taken(tokens, at, OTHER_VERBS) > (longest?.length ?? 0) ? undefined : longest;
}

/** Where the request itself begins, after a greeting, a filler and "tôi muốn". */
function pastLead(tokens: readonly Token[]): number {
  let at = 0;
  for (;;) {
    const length = taken(tokens, at, POLITE_BEFORE);
    const spokenTo = length > 0 ? 0 : taken(tokens, at, SPOKEN_TO);
    if (length > 0 && verbAt(tokens, at) === undefined) at += length;
    else if (spokenTo > 0 && verbAt(tokens, at + spokenTo) !== undefined) at += spokenTo;
    else return at;
  }
}

/** Whether nothing but courtesies stands from `at` on. */
function onlyPolite(tokens: readonly Token[], at: number): boolean {
  let end = at;
  for (let length = taken(tokens, end, POLITE_AFTER); length > 0; length = taken(tokens, end, POLITE_AFTER)) end += length;
  return end >= tokens.length;
}

/** The noun a marker belongs to: the nearest name of a thing before it, with at most four words of its own between. */
function headBefore(tokens: readonly Token[], marker: number, stop: number): number | undefined {
  let head: number | undefined;
  for (let at = marker - 1; at >= Math.max(stop, marker - 6); at -= 1) {
    if (isJoin(tokens[at]) || VERBS.some(([, among]) => among.some((phrase) => phrase.length === 1 && same(tokens[at], phrase[0] ?? "")) && at === stop)) break;
    if (isNoun(tokens, at)) head = at;
    if (isClassifier(tokens[at]) || Object.hasOwn(PART_NOUNS, tokens[at]?.word ?? "")) break;
  }
  return head;
}

/** Where the thing named from `at` on ends, or `at` when nothing there names one. The next thing named is not part of it. */
function nounEnd(tokens: readonly Token[], at: number): number {
  let end = at;
  for (let ahead = at; ahead < Math.min(tokens.length, at + 4); ahead += 1) {
    if (isJoin(tokens[ahead]) || tokens[ahead]?.word === "the" || taken(tokens, ahead, CORRECTED) > 0 || (ahead > at && tokens[ahead - 1]?.pause === true) || BESIDE.some(({ among }) => taken(tokens, ahead, among) > 0)) break;
    if (isNoun(tokens, ahead)) end = ahead + 1;
  }
  return end;
}

/** The piece that was named: before the pointing word in Vietnamese, last in English. */
const partNamed = (tokens: readonly Token[], from: number, to: number): "row" | "section" | null =>
  tokens.slice(from, to).map((token) => (Object.hasOwn(PART_NOUNS, token.word) ? PART_NOUNS[token.word] : undefined)).find((part) => part !== undefined) ?? null;

const spoken = (tokens: readonly Token[], from: number, to: number): string =>
  tokens
    .slice(from, to)
    .filter((token) => !isClassifier(token) && !ARTICLES.has(token.word) && !Object.hasOwn(PART_NOUNS, token.word))
    .map((token) => token.word)
    .join(" ");

const SEVERAL = new Set(["ones", "items", "things", "cards", "rows", "lines", "sections"]);

/** Words that go on to something else after a place: they name nothing it could be seen from. */
const GOES_ON = phrases("rồi, xong, sau đó, để, vì, nếu, thì, là, có, bị, được, nhưng, mà, sang, vào, cho, thành, bằng, theo, then, to, so, because, if, but, is, are, was, in, into, as, by, for, or, hay, hoặc");

/** What a place is seen from, when the sentence names that straight after it: "bên phải ảnh biển", "next to this one". */
function anchorAt(tokens: readonly Token[], at: number): Found | undefined {
  const from = at + taken(tokens, at, OF_IT);
  const over = (index: number): boolean =>
    index >= tokens.length || (index > from && tokens[index - 1]?.pause === true) || isJoin(tokens[index]) || onlyPolite(tokens, index) || taken(tokens, index, CORRECTED) > 0 || taken(tokens, index, GOES_ON) > 0 || taken(tokens, index, LEFT_ASIDE) > 0;
  if (tokens[at - 1]?.pause === true || over(from)) return undefined;
  for (let marker = from; marker < Math.min(tokens.length, from + 6) && !over(marker); marker += 1) {
    const pointed = referenceAt(tokens, marker, from);
    if (pointed !== undefined) return pointed.from === from ? pointed : undefined;
  }
  let to = from;
  while (!over(to)) to += 1;
  const named = spoken(tokens, from, to);
  return named === "" ? undefined : { by: "name", place: null, count: 1, named, part: null, from, to };
}

const bare = ({ from: _from, to: _to, ...reference }: Found): TurnReference => ({ ...reference, named: onlyNaming(foldRecallText(reference.named)) ? "" : reference.named });

function referenceAt(tokens: readonly Token[], at: number, stop: number): Found | undefined {
  const token = tokens[at];
  if (token === undefined) return undefined;
  const withHead = (by: Found["by"], place: TurnPlace | null, length: number): Found | undefined => {
    const head = headBefore(tokens, at, stop);
    if (head === undefined) {
      // "Xóa bên trái": the place is all there is, straight after what to do with it.
      return by === "place" && at === stop && stop > 0 ? { by, place, count: 1, named: "", part: null, from: at, to: at + length } : undefined;
    }
    let from = head;
    let count: number | null = 1;
    const asked = head > stop ? countAt(tokens, head - 1) : undefined;
    if (asked !== undefined) {
      from = head - 1;
      count = asked;
    } else if (SEVERAL.has(tokens[head]?.word ?? "")) count = null;
    while (from > stop && ARTICLES.has(tokens[from - 1]?.word ?? "")) from -= 1;
    return { by, place, count, named: spoken(tokens, head, at), part: partNamed(tokens, head, at), from, to: at + length };
  };
  /** The same place, seen from what is named after it. */
  const seenFrom = (found: Found | undefined): Found | undefined => {
    const anchor = found === undefined ? undefined : anchorAt(tokens, found.to);
    return found === undefined || anchor === undefined ? found : { ...found, near: bare(anchor), to: anchor.to };
  };

  for (const { place, among } of BESIDE) {
    const length = taken(tokens, at, among);
    if (length === 0) continue;
    const found = seenFrom(withHead("place", place, length));
    // With nothing named it is seen from what is in hand: "xóa cái bên cạnh".
    if (found !== undefined && found.near === undefined && (found.place === null || tokens[found.to - 1]?.word === "of")) return place === null ? { ...found, near: { by: "this", place: null, count: 1, named: "", part: null } } : undefined;
    if (found !== undefined) return found;
  }
  for (const { place, corner, among } of PLACES) {
    const length = taken(tokens, at, among);
    if (length === 0) continue;
    const found = withHead("place", place, length);
    if (found !== undefined && corner !== undefined) return { ...found, corner };
    // "On the right" is seen from something only with "of", and then it was read above. What is between two others is not read at all.
    if (place === "middle") return found !== undefined && anchorAt(tokens, found.to) !== undefined ? undefined : found;
    return ENGLISH_PLACE.has(token.word) ? found : seenFrom(found);
  }
  if (POINTING.some((word) => same(token, word))) {
    if (TIMES.some((word) => same(tokens[at - 1], word))) return undefined;
    const found = withHead("this", null, 1);
    return found !== undefined && same(token, "kia") ? { ...found, away: "there" } : found;
  }
  const remaining = taken(tokens, at, REMAINING);
  if (remaining > 0) {
    const found = withHead("this", null, remaining);
    return found === undefined ? undefined : { ...found, away: found.count === null ? "rest" : "there" };
  }

  // English: the pointing word comes first and what it points at follows.
  if (POINTING_FIRST.has(token.word)) {
    const many = token.word === "these" || token.word === "those";
    let next = at + 1;
    const asked = countAt(tokens, next);
    if (asked !== undefined && asked !== null) next += 1;
    const to = nounEnd(tokens, next);
    const alone = to === next;
    let from = at;
    while (from > stop && ARTICLES.has(tokens[from - 1]?.word ?? "")) from -= 1;
    // "That" also begins a clause, and "this" a time ("this week"). On its own it points only when nothing it could belong to follows.
    if (alone && next < tokens.length && tokens[next - 1]?.pause !== true && !isJoin(tokens[next]) && taken(tokens, next, POLITE_AFTER) === 0 && taken(tokens, next, CORRECTED) === 0 && taken(tokens, next, LEFT_ASIDE) === 0) return undefined;
    return { by: "this", place: null, count: asked ?? (many ? null : 1), named: spoken(tokens, next, to), part: partNamed(tokens, next, to), from, to };
  }
  if ((token.word === "other" || token.word === "others") && same(tokens[at - 1], "the")) {
    const asked = countAt(tokens, at + 1);
    const next = at + (asked === undefined || asked === null ? 1 : 2);
    const to = nounEnd(tokens, next);
    const many = token.word === "others" || SEVERAL.has(tokens[to - 1]?.word ?? "");
    if (to === next && token.word === "other" && asked === undefined) return undefined;
    return { by: "this", place: null, count: asked ?? (many ? null : 1), named: spoken(tokens, next, to), part: partNamed(tokens, next, to), away: many ? "rest" : "there", from: at - 1, to };
  }
  const first = Object.hasOwn(PLACED_FIRST, token.word) ? PLACED_FIRST[token.word] : undefined;
  if ((first !== undefined || BEFORE_FIRST.has(token.word)) && same(tokens[at - 1], "the")) {
    const across = first === "top" || first === "bottom" ? PLACED_FIRST[tokens[at + 1]?.word ?? ""] : undefined;
    const corner = across === "left" || across === "right" ? across : undefined;
    const next = at + (corner === undefined ? 1 : 2);
    const to = nounEnd(tokens, next);
    if (to === next) return undefined;
    const many = SEVERAL.has(tokens[to - 1]?.word ?? "");
    return { by: first === undefined ? "before" : "place", place: first ?? null, count: many ? null : 1, named: spoken(tokens, next, to), part: partNamed(tokens, next, to), ...(corner === undefined ? {} : { corner }), from: at - 1, to };
  }
  const before = taken(tokens, at, BEFORE);
  if (before === 0) return undefined;
  const found = withHead("before", null, before);
  // "Trước" and "before" on their own are times, not things, unless they follow the thing directly.
  return found !== undefined && (before > 1 || isNoun(tokens, at - 1)) ? found : undefined;
}

/** Whether what stands from `at` to the end only takes the request back: "thôi khỏi", "à mà thôi", "actually don't". */
function takesBack(tokens: readonly Token[], at: number): boolean {
  let from = at;
  while (taken(tokens, from, HESITATIONS) > 0 || same(tokens[from], "mà")) from += Math.max(1, taken(tokens, from, HESITATIONS));
  // "Xóa cái này thôi" is "only this one". After a pause, or after "à mà", the same word gives it up.
  if (same(tokens[from], "thôi") && (tokens[from - 1]?.pause === true || same(tokens[from - 1], "mà")) && onlyPolite(tokens, from + 1)) return true;
  const corrected = taken(tokens, from, CORRECTED);
  if (corrected > 0 && onlyPolite(tokens, from + corrected)) return true;
  const back = taken(tokens, from, WITHDRAWN);
  if (back === 0) return false;
  const rest = from + back + (verbAt(tokens, from + back)?.length ?? 0);
  return onlyPolite(tokens, rest) || ((same(tokens[rest], "nó") || ["it", "that", "nữa"].includes(tokens[rest]?.word ?? "")) && onlyPolite(tokens, rest + 1));
}

/** How many words from `at` say that what follows is meant instead, or 0. */
function correctionAt(tokens: readonly Token[], at: number, named: (at: number) => boolean): number {
  const always = taken(tokens, at, CORRECTED);
  if (always > 0) return always;
  const length = taken(tokens, at, CORRECTED_BY);
  if (length === 0) return 0;
  let next = at + length;
  // "Không phải, cái bên phải" takes the one before back. Without the pause it is the next one that is not meant.
  if (taken(tokens, at, LEFT_ASIDE) === length && tokens[next - 1]?.pause !== true) return 0;
  for (let filler = taken(tokens, next, HESITATIONS); filler > 0; filler = taken(tokens, next, HESITATIONS)) next += filler;
  return named(next) || named(next + (verbAt(tokens, next)?.length ?? 0)) ? next - at : 0;
}

/**
 * The words from `from` to `to` as one thing said without pointing: "nó", "cả hai", "cái thứ hai", "ảnh to nhất", or what
 * it is called.
 */
function namedBy(tokens: readonly Token[], from: number, to: number): Found | undefined {
  const words = tokens.slice(from, to);
  const whole = (among: readonly string[][]): boolean => taken(words, 0, among) === words.length;
  const it = IT.find(({ among }) => whole(among));
  if (it !== undefined) return { by: "this", place: null, count: it.count, named: "", part: null, from, to };
  let start = 0;
  let count: number | null = 1;
  const all = taken(words, 0, ALL_OF);
  if (all > 0) [start, count] = [all, null];
  const asked = countAt(words, start);
  if (asked !== undefined && start + 1 < words.length) [start, count] = [start + 1, all > 0 && asked === null ? null : asked];
  const left = words.slice(start);
  const one = (more: Pick<TurnReference, "nth" | "size">, at: number, end: number): Found => ({ by: "place", place: null, count: 1, named: spoken(left, at, end), part: null, ...more, from, to });
  const endsWith = (among: readonly string[][]): number => among.find((phrase) => phrase.length < left.length && taken(left, left.length - phrase.length, [phrase]) > 0)?.length ?? 0;
  if (left.some((token) => isNoun([token], 0))) {
    for (const [among, more] of [[ENDS_FIRST, { nth: 1 }], [ENDS_LAST, { nth: -1 }], [LARGEST, { size: "largest" }], [SMALLEST, { size: "smallest" }]] as const) {
      const length = endsWith(among);
      if (length > 0) return one(more, 0, left.length - length);
    }
    const [ordinal, last] = left.slice(-2);
    if (left.length > 2 && same(ordinal, "thứ") && last !== undefined) {
      const nth = /^\d{1,2}$/.test(last.word) ? Number(last.word) : Object.entries(NTH_AFTER).find(([word]) => same(last, word))?.[1];
      if (nth !== undefined && nth > 0) return one({ nth }, 0, left.length - 2);
    }
    const at = ARTICLES.has(left[0]?.word ?? "") ? 1 : 0;
    const word = left[at]?.word ?? "";
    if (at + 1 < left.length) {
      if (Object.hasOwn(NTH_FIRST, word)) return one({ nth: NTH_FIRST[word] ?? 1 }, at + 1, left.length);
      if (LARGEST_FIRST.has(word) || SMALLEST_FIRST.has(word)) return one({ size: LARGEST_FIRST.has(word) ? "largest" : "smallest" }, at + 1, left.length);
    }
  }
  const named = spoken(left, 0, left.length);
  return named === "" ? undefined : { by: "name", place: null, count, named, part: null, from, to };
}

/** A verb as somebody would say it, to stand in front of words that left it out. */
const asked = (verb: TurnVerb): Token[] => tokensOf(VERBS.find(([name]) => name === verb)?.[1].at(-1)?.join(" ") ?? "");

/**
 * The same words with what to do first, for the two ways that say it elsewhere: "cái này xóa đi", "take this off the
 * canvas". Read as they were said when that makes no more of them.
 */
function verbFirst(text: string): Token[][] {
  const tokens = tokensOf(text);
  const start = pastLead(tokens);
  if (verbAt(tokens, start) !== undefined) return [];
  const orders: Token[][] = [];
  for (const { verb, before, after } of VERBS_AROUND) {
    const begins = taken(tokens, start, before);
    for (let at = start + begins + 1; begins > 0 && at < tokens.length; at += 1) {
      const ends = taken(tokens, at, after);
      if (ends > 0 && onlyPolite(tokens, at + ends)) orders.push([...asked(verb), ...tokens.slice(start + begins, at), ...tokens.slice(at + ends)]);
    }
  }
  // "Cái này xóa được không?" asks whether it can be.
  if (text.includes("?")) return orders;
  for (let at = start + 1; at < tokens.length; at += 1) {
    const length = verbAt(tokens, at)?.length ?? 0;
    if (length === 0 || !onlyPolite(tokens, at + length) || taken(tokens, at + length, ASKED_LAST) > 0) continue;
    const end = same(tokens[at - 1], "thì") ? at - 1 : at;
    orders.push([...tokens.slice(at, at + length), ...tokens.slice(start, end), ...tokens.slice(at + length)]);
    break;
  }
  return orders;
}

/** One reading of the words in this order. With `names`, a thing may also be called by its name or its order. */
function readOrder(tokens: readonly Token[], names: boolean): TurnWords | undefined {
  const start = pastLead(tokens);
  const refusing = taken(tokens, start, REFUSING);
  const refused = refusing > 0 && verbAt(tokens, start + refusing) !== undefined;
  const leading = verbAt(tokens, start);
  let verb = leading?.verb ?? null;
  const stop = start + (leading?.length ?? 0);

  const found: Found[] = [];
  let corrected = -1;
  for (let at = stop; at < tokens.length; ) {
    const length = taken(tokens, at, CORRECTED);
    if (length > 0) {
      corrected = at + length;
      at = corrected;
      continue;
    }
    const reference = referenceAt(tokens, at, Math.max(stop, found.at(-1)?.to ?? 0, corrected));
    if (reference === undefined) at += 1;
    else {
      found.push(reference);
      at = reference.to;
    }
  }
  const pointed = (at: number): Found | undefined => found.find((reference) => reference.from === at);

  let kept: Found[] = [];
  const aside: Found[] = [];
  let whole = verb !== null;
  let withdrawn = false;
  /** Whether the next thing is not meant, and whether a word or a pause stands between it and the last one. */
  let leaving = false;
  let apart = true;
  let called = false;
  const mean = (reference: Found): void => {
    // Two things run together, one of them by its name, are more likely one thing this does not know.
    if (!apart && (called || reference.by === "name")) whole = false;
    called = reference.by === "name";
    (leaving ? aside : kept).push(reference);
    leaving = false;
    apart = tokens[reference.to - 1]?.pause === true;
  };
  for (let at = stop; at < tokens.length; ) {
    const reference = pointed(at);
    if (reference !== undefined) {
      mean(reference);
      at = reference.to;
      continue;
    }
    const some = kept.length + aside.length > 0;
    if (some && takesBack(tokens, at)) {
      withdrawn = true;
      break;
    }
    const instead = correctionAt(tokens, at, (next) => some && (pointed(next) !== undefined || (names && next < tokens.length)));
    if (instead > 0) {
      // "Cái bên trái, à không, cái bên phải": what was taken back is not meant, and the verb may be said again or be another.
      kept = [];
      at += instead;
      const again = verbAt(tokens, at);
      verb = verb === null ? null : (again?.verb ?? verb);
      whole = verb !== null;
      at += verb === null ? 0 : (again?.length ?? 0);
      apart = true;
      continue;
    }
    const not = taken(tokens, at, LEFT_ASIDE);
    if (not > 0 && (names || pointed(at + not) !== undefined)) {
      leaving = true;
      apart = true;
      at += not;
      continue;
    }
    const joined = isJoin(tokens[at]) ? 1 : aside.length > 0 ? taken(tokens, at, RATHER) : 0;
    if (joined > 0 || taken(tokens, at, POLITE_AFTER) > 0) {
      apart ||= joined > 0;
      at += joined || taken(tokens, at, POLITE_AFTER);
      continue;
    }
    // "Xóa cái này và mở lịch": another request, and not two things.
    if (!names || verb === null || verbAt(tokens, at) !== undefined) {
      whole = false;
      at += 1;
      continue;
    }
    let to = at + 1;
    while (to < tokens.length && pointed(to) === undefined && tokens[to - 1]?.pause !== true && !isJoin(tokens[to]) && !onlyPolite(tokens, to) && correctionAt(tokens, to, (next) => next < tokens.length) === 0 && taken(tokens, to, LEFT_ASIDE) === 0 && !takesBack(tokens, to)) to += 1;
    const called = namedBy(tokens, at, to);
    if (called === undefined) whole = false;
    else mean(called);
    at = to;
  }
  // Only what is not meant was named, or what was meant instead is not something this reads.
  const references = kept.length > 0 ? kept : corrected > 0 ? [] : aside;
  if (references.length === 0) return undefined;
  const several = references.filter((reference) => reference.by === "this").length > 1;
  return {
    references: references.map((reference) => {
      const { away, ...rest } = bare(reference);
      // "Cái này với cái kia": the second is simply the next one that was pointed at.
      return away === undefined || (away === "there" && several) ? rest : { ...rest, away };
    }),
    verb: whole && !askedLast(tokens) && kept.length > 0 && references.every((reference) => reference.part === null) ? verb : null,
    ...(withdrawn ? { withdrawn } : {}),
    ...(refused ? { refused } : {}),
  };
}

/** "Bạn xóa ảnh biển à?" asks whether it was done. Without its mark the word is "ạ" as often, and that is a courtesy. */
export const asksWhether = (text: string): boolean => askedLast(tokensOf(text));
const askedLast = (tokens: readonly Token[]): boolean => tokens.at(-1)?.word === "à";

/** Whether a sentence only takes back what was done a moment ago: "hoàn tác", "à nhầm", "put it back", "đừng xóa". */
export function takesBackLast(text: string): boolean {
  if (text.length > 120 || text.includes("?")) return false;
  const tokens = tokensOf(text);
  return [0, pastLead(tokens)].some((from) => {
    const undoing = taken(tokens, from, UNDOING);
    const after = from + undoing + (verbAt(tokens, from + undoing)?.length ?? 0);
    const again = taken(tokens, from, BRINGING_BACK);
    return (undoing > 0 && (onlyPolite(tokens, after) || takesUp(tokens, after))) || (again > 0 && takesUp(tokens, from + again));
  });
}
const takesUp = (tokens: readonly Token[], at: number): boolean => {
  const length = taken(tokens, at, JUST_DONE);
  return length > 0 && onlyPolite(tokens, at + length);
};

/**
 * What a sentence says was meant instead of what was just done: "à không, cái bên phải", "nhầm, ảnh núi mới đúng". `verb`
 * is what was done, and is meant again unless another is said. Empty when it corrects nothing.
 */
export function readTurnCorrections(text: string, verb: TurnVerb): TurnWords[] {
  if (text.length > 300 || text.includes("?")) return [];
  const tokens = tokensOf(text);
  let at = 0;
  for (let length = taken(tokens, at, HESITATIONS); length > 0 && taken(tokens, at, CORRECTED) === 0; length = taken(tokens, at, HESITATIONS)) at += length;
  const length = Math.max(taken(tokens, at, CORRECTED), taken(tokens, at, CORRECTED_BY));
  if (length === 0 || at + length >= tokens.length) return [];
  // "Không phải cái bên trái, cái bên phải": run together with "không phải", the first is what was not meant.
  const not = tokens[at + length - 1]?.pause === true ? 0 : taken(tokens, at, LEFT_ASIDE);
  if (not < length) at += length;
  // "Không xóa ảnh núi" says not to, where "không, xóa ảnh núi" says what was meant.
  if (not < length && tokens[at - 1]?.pause !== true && taken(tokens, at - length, REFUSING) >= length && verbAt(tokens, at) !== undefined) return [];
  const rest = tokens.slice(at);
  const said = verbAt(rest, pastLead(rest)) === undefined ? [...asked(verb), ...rest] : rest;
  const pointed = readOrder(said, false);
  return [...(pointed?.verb != null ? [pointed] : []), ...requestsIn(said)];
}

/** `undefined` when the sentence points at nothing. */
export function readTurnWords(text: string): TurnWords | undefined {
  if (text.length > 600) return undefined;
  const said = readOrder(tokensOf(text), false);
  return said?.verb != null ? said : (verbFirst(text).map((tokens) => readOrder(tokens, false)).find((read) => read?.verb != null) ?? said ?? inHand(tokensOf(text)));
}

/** "Dời nó sang trái", "rename this to Budget", "làm chúng to hơn": Clark's to do, and about the things in hand. */
function inHand(tokens: readonly Token[]): TurnWords | undefined {
  const start = pastLead(tokens);
  const handled = taken(tokens, start, HANDLING);
  const at = start + (handled || taken(tokens, start, MAKING));
  const [held] = IN_HAND.map(({ count, among }) => ({ count, length: taken(tokens, at, among) })).sort((a, b) => b.length - a.length);
  if (at === start || held === undefined || held.length === 0 || (handled === 0 && taken(tokens, at + held.length, SIZES) === 0)) return undefined;
  return { references: [{ by: "this", place: null, count: held.count, named: "", part: null }], verb: null };
}

/**
 * A whole request for the canvas that says what it means by its name, its order or a plain "it": "xóa ảnh biển", "delete
 * the second one", "gom bảng giá với cái này". Every way it can be read, the likeliest first: only whoever knows what is
 * on the canvas can tell a name with "và" in it from two names, or a name from the rest of another sentence.
 */
export function readTurnRequests(text: string): TurnWords[] {
  if (text.length > 300) return [];
  return [tokensOf(text), ...verbFirst(text)].flatMap(requestsIn);
}

function requestsIn(tokens: readonly Token[]): TurnWords[] {
  const read = readOrder(tokens, true);
  if (read?.verb == null) return [];
  const [only] = read.references;
  // "Nhóm ảnh lại": one of them makes no group, so it is all of that kind.
  if (read.verb === "group" && read.references.length === 1 && only?.by === "name") return [{ ...read, references: [{ ...only, count: only.count === 1 ? null : only.count }] }];
  const names = read.references.length > 1 && read.references.every((reference) => reference.by === "name");
  const from = pastLead(tokens);
  let to = tokens.length;
  while (to > from && onlyPolite(tokens, to - 1)) to -= 1;
  const one = names ? namedBy(tokens, from + (verbAt(tokens, from)?.length ?? 0), to) : undefined;
  return [...(one?.by === "name" ? [{ ...read, references: [bare(one)] }] : []), read];
}

/**
 * Whether what is on the screen can decide what a sentence means. Asked before the screen is read at all, so a sentence
 * that names nothing there is never answered with what the person was looking at.
 */
export const mayMeanScreen = (text: string): boolean =>
  readTurnWords(text) !== undefined || readTurnRequests(text).length > 0 || readTurnCorrections(text, "remove").length > 0 || takesBackLast(text);

/**
 * A sentence as what to do and what to do it to, without the courtesies around it. `said` is the verb as it was heard,
 * because "bỏ" and "xóa" are one verb of the canvas and not always one meaning. `rest` is folded for reading numbers in.
 */
export function splitTurnVerb(sentence: string): { verb: TurnVerb | null; said: string; rest: string } {
  // First, so that the words read below and the numbers read in them stay one for one.
  const text = spellOutNumbers(sentence);
  const tokens = tokensOf(text);
  const start = pastLead(tokens);
  const leading = verbAt(tokens, start);
  const verb = leading?.verb ?? null;
  const from = start + (leading?.length ?? 0);
  let end = tokens.length;
  for (let at = from; at < end; at += 1) {
    let to = at;
    for (let length = taken(tokens, to, POLITE_AFTER); length > 0; length = taken(tokens, to, POLITE_AFTER)) to += length;
    // Only at the very end: "với" also joins two numbers.
    if (to === tokens.length) end = at;
  }
  const folded = foldForNumbers(text).split(" ");
  return { verb, said: tokens.slice(start, from).map((token) => token.folded).join(" "), rest: folded.slice(from, end).join(" ") };
}

/** Ways to call off a question that was asked: nothing is done, and it is not asked again. */
const CALLED_OFF = /^(?:thoi|bo qua|huy|huy bo|khong|khong can|dung|cancel|never mind|nevermind|skip|no|none|forget it)(?: (?:di|nhe|nha|cam on|thanks|thank you|it|that))*$/;
/** "Đúng" is yes, and folds to the same letters as "dừng" and "đừng". Without its marks it could be either, and then nothing is done. */
const SAID_YES = /^\P{L}*đúng(?!\p{L})/iu;
export const callsOff = (text: string): boolean => CALLED_OFF.test(foldRecallText(text)) && !SAID_YES.test(text.normalize("NFC"));
/** "Dừng" or "đừng" written with its mark. Where the words fold to a yes, as in "dạ đừng ạ", it is a no all the same. */
export const saysStop = (text: string): boolean => /(?<!\p{L})[dđ]ừng(?!\p{L})/iu.test(text.normalize("NFC"));

export interface TurnCaptureWords {
  /** How many, or `null` for "the ones just taken". */
  count: number | null;
  /** What they are said to be of, in the person's words: "trang giá". The newest ones are then not simply the ones meant. */
  about?: string;
}
const TAKEN = /(?:^| )(?:(\d{1,2}|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi|may|nhung|cac|vai|tam|buc) )?(?:tam |buc |cai )?(anh|hinh|anh man hinh|anh chup man hinh|anh chup|hinh chup|screenshot|screenshots)(?: man hinh)?(?: (?:ma |toi |minh |tui |tao )*)?(?: ?)(?:vua|moi)(?: moi)? chup(?: |$)/;
const TAKEN_EN = /(?:^| )(?:the |my |these |those )?(?:last |latest )?(?:(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|few|couple of) )?(photo|photos|picture|pictures|screenshot|screenshots|shot|shots) (?:that )?(?:i|we)(?: have|ve)? (?:just|recently) (?:took|taken|captured|made)(?: |$)/;

/** Refused, and then what is refused: "đừng gửi", "không cần xem", "do not use". "Đừng quên gửi" refuses nothing of the kind. */
const REFUSED = phrases("đừng, không cần, khỏi cần, khỏi, không được, không nên, không muốn, không, don t, dont, do not, no need to, never, without");
const REFUSED_AFTER = phrases("đừng, không cần, khỏi cần, khỏi, don t, dont, do not, no need to, never");
const USING = phrases(
  "gửi, dùng, sử dụng, lấy, đính kèm, kèm, gắn, thêm, đưa, xem, nhìn, đọc, mở, tải, phân tích, tóm tắt, so sánh, chia sẻ, đăng, đụng, động, xóa, xoá, " +
    "send, use, using, attach, include, add, take, upload, look, read, open, show, share, post, analyze, analyse, compare, bring, touch, delete",
);
/** Straight before the pictures these leave out exactly those. */
const LEFT_OUT = phrases("ngoại trừ, trừ, bỏ qua, không phải, without, except for, except, ignore, skip, leave out, not");
const INSTEAD = phrases("mà, nhưng, chỉ, hãy, but, just, only, instead");
/** Refusing this keeps the pictures, and they may still be what the rest of the sentence is about. */
const DELETING = phrases("xóa, xoá, delete");
const GOING_ON = phrases("mà, nhưng, chỉ, hãy, cứ, rồi, và, but, and, just, then, please, instead");
/** After a verb with no thing of its own, where the thing goes or a word that stands for it. */
const FOR_THEM = phrases("vào, cho, lên, qua, sang, nó, chúng, hết, luôn, vô, it, them, to, into, in, for, as, on");
const ANOTHER_THING = phrases("ảnh, hình, tệp, file, tài liệu, photo, photos, picture, pictures, image, images, screenshot, screenshots, document, report");
const FILLERS = ["có", "phải", "to", "the", "all", "of", "thì", "là", "này", "đó", "nhé", "it", "that"] as const;

/** "Khách gửi ảnh vừa chụp cho tôi": pictures somebody else took and sent, and none of the person's own. */
const SOMEBODY = phrases("khách hàng, khách, sếp, đối tác, đồng nghiệp, họ");
const HAS = phrases("vừa mới, vừa, mới, đã, có");
const SENDING = phrases("gửi, đưa, chuyển, đăng, chia sẻ");
function sentByAnother(tokens: readonly Token[]): boolean {
  const who = taken(tokens, 0, SOMEBODY);
  return who > 0 && taken(tokens, who + taken(tokens, who, HAS), SENDING) > 0;
}

/** Whether words after "đừng xóa ảnh vừa chụp" go on to ask for something with those pictures: "thêm vào README", "add it to …". */
function goesOnWithThem(among: readonly Token[], start: number): boolean {
  let at = start;
  for (let length = taken(among, at, GOING_ON); length > 0; length = taken(among, at, GOING_ON)) at += length;
  const verb = taken(among, at, DELETING) > 0 ? 0 : taken(among, at, USING);
  const after = at + verb;
  return verb > 0 && (after === among.length || taken(among, after, FOR_THEM) > 0) && !among.slice(after).some((_, offset) => taken(among, after + offset, ANOTHER_THING) > 0);
}

/** Whether the pictures named from `from` to `to` are the ones a sentence says not to use. `later` is what follows, by its commas. */
function leftOut(tokens: readonly Token[], from: number, to: number, later: readonly (readonly Token[])[]): boolean {
  const [next = [], afterNext = []] = later;
  const past = (among: readonly Token[], at: number): number => {
    let end = at;
    while (FILLERS.some((word) => same(among[end], word))) end += 1;
    return end;
  };
  /** Where a refusal that starts at `at` ends, or 0. "Không mở được" is a picture that will not open, not one to leave alone. */
  const refusal = (among: readonly Token[], at: number, words: readonly string[][]): number => {
    const length = taken(among, at, words);
    const verb = length === 0 ? 0 : past(among, at + length);
    const using = length === 0 ? 0 : taken(among, verb, USING);
    return using === 0 || same(among[verb + using], "được") ? 0 : verb + using;
  };
  /** Only their deletion was refused, by the words that end at `end`. */
  const keeps = (among: readonly Token[], end: number): boolean => DELETING.some((words) => words.every((word, index) => same(among[end - words.length + index], word)));
  for (let at = 0; at < from; at += 1) {
    const length = taken(tokens, at, LEFT_OUT);
    if (length > 0 && past(tokens, at + length) >= from) return true;
    // "Sao không gửi ảnh vừa chụp" wants them sent.
    const end = same(tokens[at - 1], "sao") || same(tokens[at - 1], "why") ? 0 : refusal(tokens, at, REFUSED);
    if (end > 0 && end <= from && !tokens.slice(end, from).some((_, offset) => taken(tokens, end + offset, INSTEAD) > 0)) {
      return !(keeps(tokens, end) && goesOnWithThem(...(past(tokens, to) < tokens.length ? [tokens, to] as const : [next, 0] as const)));
    }
  }
  // "Ảnh vừa chụp thì đừng gửi": they come first, and the refusal is all that is said of them.
  if (from > 0) return false;
  const rest = past(tokens, to);
  const [said, end, then] = rest < tokens.length ? [tokens, refusal(tokens, rest, REFUSED_AFTER), next] as const : [next, refusal(next, past(next, 0), REFUSED_AFTER), afterNext] as const;
  return end > 0 && !(keeps(said, end) && goesOnWithThem(then, 0));
}

/**
 * "Mấy ảnh vừa chụp", "hai ảnh màn hình tôi vừa chụp", "the 3 screenshots I just took": pictures newly in the approved
 * folder. A sentence that says not to use them asks for none.
 */
export function readCaptureWords(text: string): TurnCaptureWords | undefined {
  const parts = text.split(/[,.;:!?\n]+/).filter((part) => part.trim() !== "");
  for (const [at, part] of parts.entries()) {
    const later = parts.slice(at + 1, at + 3).map(tokensOf);
    const said = tokensOf(part);
    if (sentByAnother(said)) continue;
    const of = aboutPictures(said);
    if (of !== undefined) {
      if (!leftOut(said, of.from, of.to, later)) return { count: of.count, about: of.about };
      continue;
    }
    const folded = foldRecallText(part);
    const match = TAKEN.exec(folded) ?? TAKEN_EN.exec(folded);
    if (match === null) continue;
    const before = folded.slice(0, match.index).split(" ").filter(Boolean).length;
    const words = match[0].trim().split(" ").length;
    if (!leftOut(said, before, before + words, later)) return howMany(match);
  }
  return undefined;
}

function howMany(match: RegExpExecArray): TurnCaptureWords {
  const [, said, noun = ""] = match;
  const number = said === undefined || said === "tam" || said === "buc" ? undefined : readPlaces(said);
  if (number?.length === 1) return { count: Math.min(ATTACHMENT_LIMITS.maxPerMessage, Math.max(1, number[0] ?? 1)) };
  if (said !== undefined && number === undefined && said !== "tam" && said !== "buc") return { count: null };
  // One picture unless it was said as several. Vietnamese does not mark it, so an unmarked "ảnh vừa chụp" is the newest one.
  return { count: noun.endsWith("s") ? null : 1 };
}
