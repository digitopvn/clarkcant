import { ATTACHMENT_LIMITS } from "./attachments.ts";
import { foldRecallText } from "./scene-recall.ts";
import { readPlaces } from "./spoken-places.ts";
import { phrases, same, taken, tokensOf, type Token } from "./word-tokens.ts";

/**
 * Pictures that were just taken and are said to be of something: "mấy ảnh trang giá vừa chụp", "the pricing page shots
 * I just took". Two halves: the words that say of what, and which pictures bear those words in their own name or in the
 * title of the window they were taken of. Nothing here looks at a picture, so what is not written anywhere stays unsure.
 */

export interface PicturesAbout {
  /** Where they are named, among the words of the sentence. */
  from: number;
  to: number;
  count: number | null;
  about: string;
}

const PICTURES = phrases("ảnh chụp màn hình, ảnh màn hình, hình chụp màn hình, ảnh chụp, hình chụp, ảnh, hình, screenshots, screenshot");
const TAKEN = phrases("vừa mới chụp, mới vừa chụp, vừa chụp, mới chụp");
const TAKER = phrases("mà, tôi, mình, tui, tao, em, bạn, chúng ta, chúng tôi");
const COUNTED_AS = phrases("tấm, bức, cái");
const SEVERAL = phrases("mấy, những, các, vài");
/** Straight after "vừa chụp" these begin what the pictures are of. */
const OF = phrases("về, của");
const OF_A_SCREEN = phrases("trang, màn hình, cửa sổ, ứng dụng, app, website, web");
/** None of these is part of what a picture is of: what is said goes on from here. */
const GOES_ON = phrases(
  "cho, vào, vô, lên, qua, sang, và, với, rồi, để, thành, này, đó, kia, ấy, nhé, nha, đi, giúp, giùm, luôn, hay, hoặc, thì, là, có, bị, được, lúc, hồi, hôm, ban, khi, ở, trong, bằng, đừng, không, khỏi, " +
    "to, and, into, in, on, with, for, please, then, so, or, but, because, now, is, are, was, were, i, we, it, them",
);
const DOING = phrases(
  "gửi, dùng, sử dụng, lấy, đính kèm, gắn, thêm, đưa, xem, đọc, mở, phân tích, tóm tắt, so sánh, chia sẻ, đăng, xóa, xoá, dịch, " +
    "send, show, share, give, bring, use, attach, include, add, take, upload, look at, look, read, open, post, analyze, analyse, compare, summarize, summarise, describe, explain, translate, " +
    "crop, check, review, see, get, find, grab, put, turn, make, edit, print, save, copy, move, insert, paste, delete, want, need",
);
/** What pages and screens are called, though a word of it alone would end what a picture is of or say to do something. */
const NAMES = phrases("thanh toán, thành viên, thành công, đăng nhập, đăng ký, đăng kí, đăng xuất, di động, mở rộng, dịch vụ, xem trước");
/** Whether the sentence goes on from this word, which is then no part of what the pictures are of. */
const leaves = (tokens: readonly Token[], at: number, words: readonly string[][]): boolean =>
  taken(tokens, at, words) > 0 && taken(tokens, at, NAMES) === 0 && (at === 0 || taken(tokens, at - 1, NAMES) === 0);
/** "Send Nam shots I just took": who gets them stands where what they are of would. */
const GIVING = phrases("send, show, share, give, bring");

const EN_PICTURES = phrases("screen shots, screen shot, screenshots, screenshot, shots, shot, photos, photo, pictures, picture");
const EN_TAKEN = phrases(
  ["", "that ", "which "].flatMap((that) => ["i", "we"].flatMap((who) => ["", "have ", "ve "].flatMap((have) => ["just", "recently"].flatMap((when) => ["took", "taken", "captured", "made"].map((took) => `${that}${who} ${have}${when} ${took}`))))).join(","),
);
const EN_OF = phrases("of, from, showing");
const THE = phrases("the, my, our, these, those, this, that, all, both, a, an");
const NEWEST = phrases("new, newest, latest, last, recent, other, same");
const EN_JOINED = phrases("with, of, from, and, or, but, please");
const EN_SEVERAL = phrases("few, couple, some, several");

/** As many words as one thing is named with. */
const ABOUT_MAX = 6;

const spoken = (tokens: readonly Token[]): string => tokens.map((token) => token.word).join(" ").slice(0, 80);
const numberIn = (token: Token | undefined): number | undefined => {
  const [number, ...more] = token === undefined ? [] : (readPlaces(token.folded) ?? []);
  return number === undefined || more.length > 0 || number > 20 ? undefined : Math.min(ATTACHMENT_LIMITS.maxPerMessage, Math.max(1, number));
};

/** What is named from `at` on, up to where the sentence goes on. */
function namedFrom(tokens: readonly Token[], at: number): Token[] {
  const start = at + taken(tokens, at, THE);
  let end = start;
  while (end < Math.min(tokens.length, start + ABOUT_MAX) && !leaves(tokens, end, GOES_ON) && !leaves(tokens, end, DOING)) end += 1;
  return tokens.slice(start, end);
}

function vietnamese(tokens: readonly Token[]): PicturesAbout | undefined {
  // Without any marks "anh" is a picture as often as a person; beside words that have theirs it is a person.
  const unmarked = tokens.every((token) => token.word === token.folded);
  for (let at = 1; at < tokens.length; at += 1) {
    const verb = taken(tokens, at, TAKEN);
    if (verb === 0) continue;
    let noun = -1;
    for (let back = at - 1; back >= Math.max(0, at - ABOUT_MAX - 5) && noun < 0 && !leaves(tokens, back, GOES_ON); back -= 1) {
      if (taken(tokens, back, PICTURES) > 0 && (unmarked || tokens[back]?.word !== "anh") && !same(tokens[back - 1], "chụp")) noun = back;
    }
    if (noun < 0) continue;
    // "Ảnh chụp màn hình" is one name, wherever in it the search came to rest.
    for (let back = noun - 1; back >= Math.max(0, noun - 3); back -= 1) if (back + taken(tokens, back, PICTURES) > noun) noun = back;
    const start = noun + taken(tokens, noun, PICTURES);
    let end = at;
    for (let back = end - 1; back >= start; back -= 1) if (back + taken(tokens, back, TAKER) === end) end = back;
    let named = tokens.slice(Math.min(start, end), end);
    let to = at + verb;
    if (named.length === 0) {
      const of = taken(tokens, to, OF);
      named = (of > 0 && taken(tokens, to + of, TAKER) === 0) || taken(tokens, to, OF_A_SCREEN) > 0 ? namedFrom(tokens, to + of) : [];
      if (spoken(named) === "màn hình") named = [];
      if (named.length > 0) to = tokens.indexOf(named.at(-1) as Token) + 1;
    }
    if (named.length === 0 || named.length > ABOUT_MAX) continue;
    let from = noun;
    if (taken(tokens, from - 1, COUNTED_AS) > 0) from -= 1;
    const several = taken(tokens, from - 1, SEVERAL) > 0;
    const number = several ? undefined : numberIn(tokens[from - 1]);
    return { from: several || number !== undefined ? from - 1 : from, to, count: several ? null : (number ?? 1), about: spoken(named) };
  }
  return undefined;
}

function english(tokens: readonly Token[]): PicturesAbout | undefined {
  /** How many a name for pictures that ends before `end` was said to be, with where that begins and what stands before it. */
  const counted = (noun: number, end: number): Omit<PicturesAbout, "to"> | undefined => {
    const words: Token[] = [];
    let count: number | null = tokens[end - 1]?.word.endsWith("s") === true ? null : 1;
    let from = noun;
    for (let back = noun - 1; back >= 0; back -= 1) {
      const number = numberIn(tokens[back]);
      const several = taken(tokens, back, EN_SEVERAL) > 0;
      if (number !== undefined || several) {
        count = number ?? null;
        from = back;
        break;
      }
      if (taken(tokens, back, THE) > 0) {
        from = back;
        break;
      }
      if (taken(tokens, back, NEWEST) > 0) continue;
      if (taken(tokens, back, EN_JOINED) > 0) break;
      if (taken(tokens, back, GIVING) > 0) return { from: noun, count, about: "" };
      if (taken(tokens, back, DOING) > 0) break;
      if (taken(tokens, back, GOES_ON) > 0 || words.length === ABOUT_MAX) return { from: noun, count, about: "" };
      words.unshift(tokens[back] as Token);
      from = back;
    }
    return { from, count, about: spoken(words) };
  };
  for (let at = 1; at < tokens.length; at += 1) {
    const verb = taken(tokens, at, EN_TAKEN);
    if (verb === 0) continue;
    const to = at + verb;
    const nounBefore = (end: number): number => [end - 2, end - 1].find((start) => start >= 0 && start + taken(tokens, start, EN_PICTURES) === end) ?? -1;
    const noun = nounBefore(at);
    if (noun >= 0) {
      const said = counted(noun, at);
      if (said !== undefined && said.about !== "") return { ...said, to };
      const of = taken(tokens, to, EN_OF);
      const named = of === 0 ? [] : namedFrom(tokens, to + of);
      if (said !== undefined && named.length > 0) return { ...said, to: tokens.indexOf(named.at(-1) as Token) + 1, about: spoken(named) };
      continue;
    }
    // "Screenshots of the pricing page I just took".
    for (let of = at - 2; of >= Math.max(1, at - ABOUT_MAX - 2); of -= 1) {
      const start = taken(tokens, of, EN_OF) > 0 ? nounBefore(of) : -1;
      const named = start < 0 ? [] : namedFrom(tokens.slice(0, at), of + 1);
      const said = named.length === 0 || named.at(-1) !== tokens[at - 1] ? undefined : counted(start, of);
      if (said !== undefined) return { ...said, to, about: spoken(named) };
    }
  }
  return undefined;
}

/** `undefined` when pictures just taken are not said to be of anything, or there are none in the sentence. */
export const aboutPictures = (tokens: readonly Token[]): PicturesAbout | undefined => vietnamese(tokens) ?? english(tokens);

/** What is written about a picture without looking at it. */
export interface CaptureShown {
  name: string;
  /** The title of the window it was taken of, when the capture kept one. */
  window?: string | undefined;
}

/** Words that nearly every capture of a screen could have. They never tell one from another. */
const TELLS_NOTHING = new Set(
  ("trang man hinh cua so ung dung anh hinh chup luc ngay page screen window app web website site image img photo picture shot screenshot screenshots capture cleanshot snip " +
    "at am pm on from of the a an and copy ban sao dsc png jpg jpeg webp").split(" "),
);
const tells = (token: Token): boolean => !TELLS_NOTHING.has(token.folded) && !/^\p{N}+$/u.test(token.folded);

/** Names run together are read as the words they are made of: "PricingPage2" is "pricing page 2". */
const written = ({ name, window = "" }: CaptureShown): Token[] =>
  tokensOf(`${name.replace(/\.[a-z0-9]{2,5}$/iu, "")} ${window}`.replace(/(\p{Ll})(?=\p{Lu})/gu, "$1 ").replace(/(\p{L})(?=\p{N})|(\p{N})(?=\p{L})/gu, "$1$2 "));

const marked = (tokens: readonly Token[]): boolean => tokens.some((token) => token.word !== token.folded);

/** Whether what is written says it, says part of it, says something else, or says nothing at all. */
function says(about: readonly Token[], shown: readonly Token[]): "all" | "some" | "else" | "nothing" {
  const telling = about.filter(tells);
  if (telling.length > 0 && telling.every(({ word }) => shown.some((token) => token.word === word))) return "all";
  // "Trang giá" is "trang-gia" in a name without marks, and is never "Trang gia đình", which has its own.
  const alike = marked(about) && marked(shown) ? ({ word }: Token): string => word : ({ folded }: Token): string => folded;
  const whole = about.length > 1 && telling.length > 0 && ` ${shown.map(alike).join(" ")} `.includes(` ${about.map(alike).join(" ")} `);
  if (whole) return "all";
  if (telling.some((word) => shown.some((token) => alike(token) === alike(word)))) return "some";
  return shown.some(tells) ? "else" : "nothing";
}

export interface CaptureChoice {
  /** Set when these are the ones that were meant, and nothing about the rest leaves that open. */
  sure: boolean;
  /** Their places in the list: the ones meant when it is sure, and otherwise what to ask about, likeliest first. */
  at: number[];
}

/** Which of these pictures, newest first, were called by these words. Being new is never a reason to be sure. */
export function chooseCaptures(about: string, count: number | null, shown: readonly CaptureShown[]): CaptureChoice {
  const words = tokensOf(about);
  const read = shown.map((entry, at) => ({ at, says: says(words, written(entry)) }));
  const only = (kind: ReturnType<typeof says>): number[] => read.filter((entry) => entry.says === kind).map(({ at }) => at);
  const named = only("all");
  // "The pricing page shots" is all of them, so one that bears no name of its own may be one more.
  const sure = named.length > 0 && (count === null ? only("some").length + only("nothing").length === 0 : named.length === count);
  if (sure || (count !== null && named.length > count)) return { sure, at: named };
  return { sure, at: [...named, ...only("some"), ...only("nothing"), ...only("else")] };
}

/** Whether these words are only a name of one of them, for an answer that calls a picture by its name. */
export function capturesCalled(words: string, shown: readonly CaptureShown[]): number[] {
  const said = tokensOf(words);
  if (!said.some(tells)) return [];
  return shown.flatMap((entry, at) => (said.every((word) => !tells(word) || written(entry).some((token) => token.folded === foldRecallText(word.word))) ? [at] : []));
}
