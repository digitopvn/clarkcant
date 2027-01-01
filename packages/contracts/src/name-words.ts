import { foldRecallText } from "./scene-recall.ts";
import { ASKED_LAST, CORRECTED, CORRECTED_BY, HESITATIONS, LEFT_ASIDE, POLITE_AFTER, POLITE_BEFORE, RATHER, REFUSING } from "./turn-phrases.ts";
import { phrases, taken, tokensOf, type Token } from "./word-tokens.ts";

/**
 * What a whole sentence asks about a name Clark learned: keep it, keep it only here, forget it, or say which ones there
 * are. It reads the words only. Whether there is such a name, and which project it means, is the node's to know.
 */
export interface NameRequest {
  ask: "everywhere" | "here" | "forget" | "list";
  /** "this name", the one just spoken of without saying so ("ừ, nhớ đi"), one that is spelled out, or all of them. */
  meant: "this" | "just" | "called" | "all";
  /** As it was said, in lower case and without punctuation. Only with `called`. */
  name?: string;
  /** What it is said to stand for: "nhớ Clark Can là clarkcant". */
  project?: string;
}

const NAME = phrases("tên gọi, cách gọi, tên, name, nickname");
const PROJECT = phrases("dự án, kho git, the project, project, the repo, the repository, repo, repository");
const POINTED = phrases("này, đó, kia, ấy, vừa rồi, vừa sửa, mới sửa, trên, you just learned, i just corrected, just now");
const DETERMINERS = phrases("cái, cả cái, the, this, that");
const KEEP = phrases("ghi nhớ, nhớ lấy, nhớ, lưu lại, lưu, remember, save");
/** These say other things too, so they need the word "tên" or "name" beside them. */
const HOLD = phrases("giữ lại, giữ, dùng, sử dụng, keep, use");
const FORGET = phrases("quên, forget");
const TAKE_AWAY = phrases("bỏ, xóa, xoá, gỡ, drop, delete, remove");
const CALL = phrases("gọi, hiểu, call, treat");
const IT = phrases("nó, cái này, cái đó, it, this, that");
const ONLY = phrases("chỉ, only");
const HERE = phrases("ở đây, tại đây, trong cuộc trò chuyện này, cho cuộc trò chuyện này, ở cuộc trò chuyện này, only here, here, in this chat, in this conversation, for this chat, for this conversation");
const EVERYWHERE = phrases(
  "luôn, mọi lúc, ở mọi nơi, mọi nơi, ở mọi cuộc trò chuyện, cho mọi cuộc trò chuyện, trong mọi cuộc trò chuyện, trên máy này, cho lần sau, lần sau, everywhere, always, for next time, next time, on this device, in every conversation, in every chat, for good",
);
const MEANS = phrases("có nghĩa là, nghĩa là, tức là, là, means, is, as, refers to, stands for");
/** Said on their own these mean something else as well: "không nhớ" is "I do not remember". */
const FLAT_REFUSALS = phrases("đừng có, đừng, khỏi cần, khỏi, không cần, don t, dont, do not, no need to");
/** An answer before the request: "ừ, nhớ tên này", "thôi, quên đi". */
const ANSWERED = phrases("à thôi, thôi, never mind, nevermind, actually, no, yes, yeah, yep, sure, vâng, dạ, đúng rồi, đúng, đồng ý, được");
const ANY_MORE = phrases("nữa, any more, anymore, any longer");

/** How a name is said: nobody says a hyphen or a capital. */
export const saidName = (name: string): string => tokensOf(name).map((token) => token.word).join(" ");

const LISTED = new RegExp(
  "^(?:(?:cho (?:toi|minh|tui|em|anh|chi) )?(?:xem|liet ke|doc|ke) )?(?:tat ca )?(?:cac|nhung|may) (?:cai )?ten(?: goi)?(?: du an)?(?: nao| gi)?(?: ma)? (?:ban|clark|em)?(?: ?(?:da|dang))? ?(?:nho|ghi nho|hoc|luu)(?: duoc)?$" +
    "|^(?:(?:ban|clark|em) )?(?:(?:da|dang|con) )?(?:nho|ghi nho|hoc|luu)(?: duoc)? (?:(?:nhung|cac|may|bao nhieu) )?ten(?: goi)?(?: du an)? (?:nao|gi)$" +
    "|^(?:what|which)(?: project)? names (?:do|did|have) (?:you|clark) (?:remember|remembered|learn|learned|save|saved|keep|kept)$" +
    "|^(?:list|show|read)(?: me)?(?: all)?(?: the| your)?(?: project)? names (?:that )?(?:you|clark)(?: have|ve)? (?:remember|remembered|learned|saved|kept)$" +
    "|^(?:list|show|read)(?: me)?(?: all)?(?: the| your)? (?:remembered|learned|saved)(?: project)? names$",
);

const heard = (tokens: readonly Token[], from: number, to: number): string => tokens.slice(from, to).map((token) => token.word).join(" ");

/** How many words one of these takes right before `to`, and not before `from`. */
const endingWith = (tokens: readonly Token[], from: number, to: number, among: readonly (readonly string[])[]): number =>
  among.find((phrase) => to - phrase.length >= from && taken(tokens, to - phrase.length, [phrase]) === phrase.length)?.length ?? 0;

/** Past every one of these phrases that stands from `at` on. */
function past(tokens: readonly Token[], at: number, among: readonly (readonly string[])[]): number {
  let from = at;
  for (let length = taken(tokens, from, among); length > 0; length = taken(tokens, from, among)) from += length;
  return from;
}

/** Where each word of a sentence stands in it, one for one with its tokens. */
const spansOf = (said: string) => Array.from(said.matchAll(/[\p{L}\p{N}\p{M}]+/gu), (match) => [match.index, match.index + match[0].length] as const);

const BEFORE_A_REQUEST = [...ANSWERED, ...POLITE_BEFORE].sort((a, b) => b.length - a.length);

export function readNameRequest(text: string): NameRequest | undefined {
  if (text.length > 160) return undefined;
  if (LISTED.test(foldRecallText(text).replace(/^(?:clark oi|nay clark|hey clark|ok|cho (?:toi|minh|tui) hoi) /, "").replace(/ (?:vay|the|a|nhe|nha|roi|please|now)$/, ""))) {
    return { ask: "list", meant: "all" };
  }
  const tokens = tokensOf(text);
  let to = tokens.length;
  // "Quên tên này được không" asks whether it can be done, and everybody who says it wants it done.
  to -= endingWith(tokens, 0, to, ASKED_LAST);
  let place: "here" | "everywhere" | undefined;
  for (;;) {
    const here = endingWith(tokens, 0, to, HERE);
    const everywhere = endingWith(tokens, 0, to, EVERYWHERE);
    const length = here || everywhere || endingWith(tokens, 1, to, POLITE_AFTER);
    if (length === 0) break;
    if (here > 0) place = "here";
    else if (everywhere > 0) place ??= "everywhere";
    to -= length;
  }
  let at = past(tokens, 0, BEFORE_A_REQUEST);
  const only = taken(tokens, at, ONLY);
  at += only;
  if (at >= to) return only > 0 && place === "here" ? { ask: "here", meant: "just" } : undefined;
  const refusal = taken(tokens, at, REFUSING);
  const flat = refusal > 0 && taken(tokens, at, FLAT_REFUSALS) === refusal;
  at += refusal;
  const keep = taken(tokens, at, KEEP);
  const forget = taken(tokens, at, FORGET);
  const call = refusal > 0 ? taken(tokens, at, CALL) : 0;
  const needsNoun = taken(tokens, at, HOLD) || (refusal > 0 ? 0 : taken(tokens, at, TAKE_AWAY));
  const verb = keep || forget || call || needsNoun;
  if (verb === 0) return undefined;
  const drops = refusal > 0 ? forget === 0 : forget > 0 || (needsNoun > 0 && taken(tokens, at, HOLD) === 0);
  at += verb;
  const always = taken(tokens, at, EVERYWHERE);
  if (always > 0 && at + always <= to) {
    place ??= "everywhere";
    at += always;
  }
  if (refusal > 0) to -= endingWith(tokens, at, to, ANY_MORE);
  // "Chỉ dùng tên này" says which name, not where.
  if (only > 0 && place !== "here") return undefined;
  const ask = drops ? "forget" : place === "here" ? "here" : "everywhere";

  if (call > 0) {
    const [said, means] = parted(tokens, at, to);
    return said === undefined || means === undefined ? undefined : { ask: "forget", meant: "called", name: means, project: said };
  }
  if (at >= to) return needsNoun > 0 || (refusal > 0 && !flat) ? undefined : { ask, meant: "just" };
  const determined = taken(tokens, at, DETERMINERS);
  const noun = taken(tokens, at + determined, NAME);
  if (noun === 0) {
    if (needsNoun > 0) return undefined;
    if (taken(tokens, at, IT) === to - at) return refusal > 0 && !flat ? undefined : { ask, meant: "just" };
    // "Remember that Clark Can means clarkcant".
    const from = at + taken(tokens, at, phrases("rằng, that"));
    const [said, means] = parted(tokens, from, to);
    if (said === undefined) return undefined;
    return { ask, meant: "called", name: said, ...(means === undefined ? {} : { project: means }) };
  }
  at += determined + noun;
  // "This name" in English points before the word, "tên này" after it.
  const pointed = determined > 0 && ["this", "that"].includes(tokens[at - noun - 1]?.word ?? "");
  if (at >= to) return pointed || drops ? { ask, meant: "this" } : undefined;
  if (taken(tokens, at, POINTED) === to - at) return { ask, meant: "this" };
  at += taken(tokens, at, PROJECT);
  const [said, means] = parted(tokens, at, to);
  return said === undefined ? undefined : { ask, meant: "called", name: said, ...(means === undefined ? {} : { project: means }) };
}

/** "Clark Can là clarkcant" as its two sides, or the one there is. */
function parted(tokens: readonly Token[], from: number, to: number): [string | undefined, string | undefined] {
  for (let at = from + 1; at < to - 1; at += 1) {
    const length = taken(tokens, at, MEANS);
    if (length === 0) continue;
    const next = at + length + taken(tokens, at + length, PROJECT);
    if (next < to) return [heard(tokens, from, at), heard(tokens, next, to)];
  }
  return [from < to ? heard(tokens, from, to) : undefined, undefined];
}

/** What says that the name which follows is the right one. */
const SAYING = phrases(
  "mình nói là, mình nói, tôi nói là, tôi nói, tui nói là, tui nói, em nói, anh nói, chị nói, tên là, tên đúng là, đúng ra là, phải là, là, i said, i meant, i mean, it s, it is, its, that s, the name is, use, " +
    "ý tôi là, ý mình là, ý tui là, ý em là, ý anh là, ý chị là, ý là",
);

/** How many words from `at` set aside what follows them. "Không phải, là …" is two things said, not "không phải là". */
function asideAt(tokens: readonly Token[], at: number): number {
  const length = taken(tokens, at, LEFT_ASIDE);
  return tokens.slice(at, at + length - 1).some((token) => token.pause) ? 0 : length;
}

export interface NameCorrection {
  /** The name in its own letters. */
  name: string;
  /** Whether the sentence says that something was wrong. Without that it is only a name. */
  corrected: boolean;
}

/**
 * The name a correction puts in place of the one that was heard: "nhầm rồi, clarkcant", "no, I said clarkcant", "không
 * phải Clark Can mà là clarkcant". Nothing when it only says what is not meant. The caller checks that there is one.
 */
export function readNameCorrection(text: string): NameCorrection | undefined {
  const said = text.normalize("NFC");
  const tokens = tokensOf(said);
  const spans = spansOf(said);
  if (said.length > 200 || said.includes("?") || spans.length !== tokens.length) return undefined;
  let at = 0;
  let corrected = false;
  while (at < tokens.length) {
    const hesitation = taken(tokens, at, HESITATIONS);
    const marker = Math.max(taken(tokens, at, CORRECTED), taken(tokens, at, CORRECTED_BY), taken(tokens, at, SAYING));
    // "À không phải" is "à" and "không phải", not "à không".
    if (hesitation > 0 && asideAt(tokens, at + hesitation) > 0) {
      at += hesitation;
      continue;
    }
    const aside = asideAt(tokens, at);
    // "Không phải Clark Can mà là clarkcant": what stands between is the wrong one. Without a right one there is nothing to use.
    if (aside >= marker && aside > 0 && tokens[at + aside - 1]?.pause !== true && taken(tokens, at + aside, SAYING) === 0) {
      let next = at + aside + 1;
      while (next < tokens.length && taken(tokens, next, RATHER) === 0 && tokens[next - 1]?.pause !== true) next += 1;
      if (next >= tokens.length) return undefined;
      at = next + taken(tokens, next, RATHER);
      corrected = true;
    } else if (marker > 0 || hesitation > 0) {
      at += Math.max(marker, hesitation);
      corrected ||= marker > 0;
    } else break;
  }
  if (at >= tokens.length) return undefined;
  let to = tokens.length;
  // "clarkcant chứ không phải Clark Can".
  for (let index = at + 1; index < to; index += 1) {
    if (taken(tokens, index, LEFT_ASIDE) > 0) {
      to = index;
      corrected = true;
    }
  }
  for (let length = endingWith(tokens, at + 1, to, POLITE_AFTER); length > 0; length = endingWith(tokens, at + 1, to, POLITE_AFTER)) to -= length;
  const project = taken(tokens, at, PROJECT);
  if (at + project < to) at += project;
  const [from] = spans[at]!;
  const [, end] = spans[to - 1]!;
  return { name: said.slice(from, end), corrected };
}

/** A sentence in its own letters, without the courtesies and hesitations around what it says. */
export function withoutCourtesies(text: string): string {
  const said = text.normalize("NFC");
  const tokens = tokensOf(said);
  const spans = spansOf(said);
  if (spans.length !== tokens.length) return said.trim();
  const from = past(tokens, 0, BEFORE_A_REQUEST);
  let to = tokens.length;
  for (let length = endingWith(tokens, from + 1, to, POLITE_AFTER); length > 0; length = endingWith(tokens, from + 1, to, POLITE_AFTER)) to -= length;
  return from >= to ? "" : said.slice(spans[from]![0], spans[to - 1]![1]);
}
