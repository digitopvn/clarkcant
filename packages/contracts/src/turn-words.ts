import { ATTACHMENT_LIMITS } from "./attachments.ts";
import { aboutPictures } from "./capture-about.ts";
import { foldRecallText, readRecallQuery } from "./scene-recall.ts";
import { foldForNumbers, onlyNaming, readPlaces, spellOutNumbers } from "./spoken-places.ts";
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
  /** `this`: pressed, chosen or open. `place`: where it was. `before`: what was in front of the person earlier. */
  by: "this" | "place" | "before";
  place: TurnPlace | null;
  /** How many were named, or `null` for "mấy cái này", "these". */
  count: number | null;
  /** The words between, which narrow it: "ảnh biển" in "cái ảnh biển này". Empty when there were none. */
  named: string;
  /** Set when a piece of something was meant and not the whole of it: "dòng này", "this section". */
  part: "row" | "section" | null;
}

export interface TurnWords {
  references: TurnReference[];
  /** Set only when the whole sentence is this verb and what it is done to, so nothing that was said is passed over. */
  verb: TurnVerb | null;
}

const PLACES: readonly (readonly [TurnPlace, string[][]])[] = [
  ["left", phrases("ngoài cùng bên trái, nằm bên trái, ở bên trái, bên trái, phía trái, bên tay trái, on the far left, on the left side, on the left, on left, at the left")],
  ["right", phrases("ngoài cùng bên phải, nằm bên phải, ở bên phải, bên phải, phía phải, bên tay phải, on the far right, on the right side, on the right, on right, at the right")],
  ["top", phrases("ở trên cùng, trên cùng, ở phía trên, phía trên, ở bên trên, bên trên, ở trên, at the very top, at the top, on the top, on top")],
  ["bottom", phrases("ở dưới cùng, dưới cùng, ở phía dưới, phía dưới, ở bên dưới, bên dưới, ở dưới, at the very bottom, at the bottom, on the bottom")],
  ["middle", phrases("ở chính giữa, chính giữa, nằm giữa, ở giữa, in the middle, in the center, in the centre")],
];
/** English puts the place in front: "the left one", "the top photo". */
const PLACED_FIRST: Readonly<Record<string, TurnPlace>> = {
  left: "left", leftmost: "left", right: "right", rightmost: "right", top: "top", topmost: "top", bottom: "bottom", middle: "middle",
};
const BEFORE = phrases("lúc nãy, hồi nãy, ban nãy, vừa nãy, khi nãy, trước đó, trước, from before, from earlier, before, earlier");
const BEFORE_FIRST = new Set(["previous", "earlier", "last"]);
const POINTING = ["này", "đó", "kia", "ấy"] as const;
const POINTING_FIRST = new Set(["this", "that", "these", "those"]);
const CLASSIFIERS = ["cái", "mục", "tấm", "bức", "chiếc", "thẻ", "món", "ô", "one", "ones", "item", "items", "thing", "things", "card", "cards"] as const;
/** Names for a piece of a thing. A canvas action is never done to one of these. */
const PART_NOUNS: Readonly<Record<string, "row" | "section">> = { dòng: "row", hàng: "row", row: "row", rows: "row", line: "row", lines: "row", phần: "section", đoạn: "section", section: "section", sections: "section" };
const MANY = ["mấy", "những", "các", "these", "those"] as const;
const CORRECTED = phrases("à không, a không, à nhầm, ý tôi là, ý mình là, no wait, no i mean, i mean, wait no");
const JOINS = ["và", "với", "cùng", "and", "with"] as const;

const VERBS: readonly (readonly [TurnVerb, string[][]])[] = [
  ["remove", phrases("xóa bỏ, xoá bỏ, xóa, xoá, gỡ bỏ, gỡ, bỏ, delete, remove, take away, get rid of")],
  ["open", phrases("mở to, mở ra, mở, phóng to, xem, open up, open, show me, show, zoom in on, focus on, go to")],
  ["select", phrases("chọn lấy, chọn, select, pick, choose")],
  ["group", phrases("gom nhóm, gom, nhóm, gộp, group")],
];
const POLITE_BEFORE = phrases("clark ơi, này clark, hey clark, clark, bạn, hãy, giúp tôi, giúp mình, giúp tui, làm ơn, vui lòng, please, can you, could you, would you, now, giờ, rồi");
const POLITE_AFTER = phrases(
  "giúp tôi, giúp mình, giúp tui, cho tôi, cho mình, cho tui, được không, đi nhé, đi nha, đi, nhé, nha, với, luôn, lại, ra, giùm, please, for me, now, " +
    "khỏi canvas, trên canvas, trong canvas, ra khỏi canvas, off the canvas, from the canvas, on the canvas, on canvas, thành một nhóm, thành nhóm, vào một nhóm, lại với nhau, với nhau, into a group, into one group, together",
);
const ARTICLES = new Set(["the", "a", "cả", "both", "all", "of"]);

const isNoun = (tokens: readonly Token[], at: number): boolean => {
  const token = tokens[at];
  if (token === undefined) return false;
  if (CLASSIFIERS.some((word) => same(token, word)) || Object.hasOwn(PART_NOUNS, token.word)) return true;
  // A name for a kind of thing, alone or as the end of one: "ảnh", "bảng", "screenshot", "biểu đồ".
  return readRecallQuery(token.word).terms.some((term) => term.looks.length > 0) || (at > 0 && readRecallQuery(`${tokens[at - 1]?.word ?? ""} ${token.word}`).terms.some((term) => term.words.length === 2));
};
const isClassifier = (token: Token | undefined): boolean => CLASSIFIERS.some((word) => same(token, word));

/** The number of things a word before the noun asks for. */
function countAt(tokens: readonly Token[], at: number): number | null | undefined {
  const token = tokens[at];
  if (token === undefined) return undefined;
  if (MANY.some((word) => same(token, word))) return null;
  if (same(token, "both")) return 2;
  const number = isClassifier(token) ? undefined : readPlaces(token.folded);
  return number?.length === 1 && (number[0] ?? 0) <= 20 ? number[0] : undefined;
}

interface Found extends TurnReference {
  from: number;
  to: number;
}

/** The noun a marker belongs to: the nearest name of a thing before it, with at most four words of its own between. */
function headBefore(tokens: readonly Token[], marker: number, stop: number): number | undefined {
  let head: number | undefined;
  for (let at = marker - 1; at >= Math.max(stop, marker - 6); at -= 1) {
    if (JOINS.some((word) => same(tokens[at], word)) || VERBS.some(([, among]) => among.some((phrase) => phrase.length === 1 && same(tokens[at], phrase[0] ?? "")) && at === stop)) break;
    if (isNoun(tokens, at)) head = at;
    if (isClassifier(tokens[at]) || Object.hasOwn(PART_NOUNS, tokens[at]?.word ?? "")) break;
  }
  return head;
}

/** Where the thing named from `at` on ends, or `at` when nothing there names one. The next thing named is not part of it. */
function nounEnd(tokens: readonly Token[], at: number): number {
  let end = at;
  for (let ahead = at; ahead < Math.min(tokens.length, at + 4); ahead += 1) {
    if (JOINS.some((word) => same(tokens[ahead], word)) || tokens[ahead]?.word === "the" || taken(tokens, ahead, CORRECTED) > 0) break;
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
    } else if (["ones", "items", "things", "rows", "lines", "sections"].includes(tokens[head]?.word ?? "")) count = null;
    while (from > stop && ARTICLES.has(tokens[from - 1]?.word ?? "")) from -= 1;
    return { by, place, count, named: spoken(tokens, head, at), part: partNamed(tokens, head, at), from, to: at + length };
  };

  for (const [place, among] of PLACES) {
    const length = taken(tokens, at, among);
    if (length > 0) return withHead("place", place, length);
  }
  if (POINTING.some((word) => same(token, word))) return withHead("this", null, 1);

  // English: the pointing word comes first and what it points at follows.
  if (POINTING_FIRST.has(token.word)) {
    const many = token.word === "these" || token.word === "those";
    let next = at + 1;
    const asked = countAt(tokens, next);
    if (asked !== undefined && asked !== null) next += 1;
    const to = nounEnd(tokens, next);
    const alone = to === next;
    // "That" also begins a clause, and "this" a time ("this week"). On its own it points only when nothing it could belong to follows.
    if (alone && next < tokens.length && !JOINS.some((word) => same(tokens[next], word)) && taken(tokens, next, POLITE_AFTER) === 0 && taken(tokens, next, CORRECTED) === 0) return undefined;
    return { by: "this", place: null, count: asked ?? (many ? null : 1), named: spoken(tokens, next, to), part: partNamed(tokens, next, to), from: at, to };
  }
  const first = Object.hasOwn(PLACED_FIRST, token.word) ? PLACED_FIRST[token.word] : undefined;
  if ((first !== undefined || BEFORE_FIRST.has(token.word)) && same(tokens[at - 1], "the")) {
    const to = nounEnd(tokens, at + 1);
    if (to === at + 1) return undefined;
    const many = ["ones", "items", "things", "cards", "rows", "lines", "sections"].includes(tokens[to - 1]?.word ?? "");
    return { by: first === undefined ? "before" : "place", place: first ?? null, count: many ? null : 1, named: spoken(tokens, at + 1, to), part: partNamed(tokens, at + 1, to), from: at - 1, to };
  }
  const before = taken(tokens, at, BEFORE);
  if (before === 0) return undefined;
  const found = withHead("before", null, before);
  // "Trước" and "before" on their own are times, not things, unless they follow the thing directly.
  return found !== undefined && (before > 1 || isNoun(tokens, at - 1)) ? found : undefined;
}

/** `undefined` when the sentence points at nothing. */
export function readTurnWords(text: string): TurnWords | undefined {
  if (text.length > 600) return undefined;
  const tokens = tokensOf(text);
  let start = 0;
  for (let length = taken(tokens, start, POLITE_BEFORE); length > 0; length = taken(tokens, start, POLITE_BEFORE)) start += length;
  let verb: TurnVerb | null = null;
  let stop = start;
  for (const [name, among] of VERBS) {
    const length = taken(tokens, start, among);
    if (length > stop - start) {
      verb = name;
      stop = start + length;
    }
  }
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
  // "Cái bên trái, à không, cái bên phải": what was taken back is not meant.
  const after = found.filter((reference) => reference.from >= corrected);
  const references = after.length > 0 ? after : found;
  if (references.length === 0) return undefined;

  let whole = verb !== null;
  for (let at = after.length > 0 && corrected > 0 ? corrected : stop; at < tokens.length && whole; ) {
    const reference = references.find((entry) => entry.from === at);
    const length = reference === undefined ? Math.max(JOINS.some((word) => same(tokens[at], word)) ? 1 : 0, taken(tokens, at, POLITE_AFTER)) : reference.to - at;
    // The verb may be said again after a correction: "xóa cái bên trái, à không, xóa cái bên phải".
    const again = length === 0 && at === corrected ? Math.max(0, ...VERBS.filter(([name]) => name === verb).map(([, among]) => taken(tokens, at, among))) : 0;
    if (length + again === 0) whole = false;
    at += length + again;
  }
  return {
    references: references.map(({ by, place, count, named, part }) => ({ by, place, count, named: onlyNaming(foldRecallText(named)) ? "" : named, part })),
    verb: whole && references.every((reference) => reference.part === null) ? verb : null,
  };
}

/**
 * A sentence as what to do and what to do it to, without the courtesies around it. `said` is the verb as it was heard,
 * because "bỏ" and "xóa" are one verb of the canvas and not always one meaning. `rest` is folded for reading numbers in.
 */
export function splitTurnVerb(sentence: string): { verb: TurnVerb | null; said: string; rest: string } {
  // First, so that the words read below and the numbers read in them stay one for one.
  const text = spellOutNumbers(sentence);
  const tokens = tokensOf(text);
  let start = 0;
  for (let length = taken(tokens, start, POLITE_BEFORE); length > 0; length = taken(tokens, start, POLITE_BEFORE)) start += length;
  let verb: TurnVerb | null = null;
  let from = start;
  for (const [name, among] of VERBS) {
    const length = taken(tokens, start, among);
    if (length > from - start) [verb, from] = [name, start + length];
  }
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
