import type { SceneItemContents, SceneItemLook } from "./scene-contents.ts";

/**
 * Finding something on a canvas from how a person speaks of it: "quay lại ảnh hồi nãy", "the budget table", "lịch họp".
 *
 * The node reads a typed or spoken sentence with this and the screen searches with it, so both find the same thing. It
 * is a deterministic match over names, the first line of each item's content and what its tables are called; no model is
 * asked, and nothing here decides more than which item to look at. Where the words do not settle it, `recallSettles` says
 * so, and the sentence is Clark's to answer.
 */

export interface RecallCandidate extends Pick<SceneItemContents, "look" | "name" | "summary" | "headings" | "conversationTitle"> {
  itemId: string;
  /** What the person called it, which goes before its own name. */
  title: string | null;
  groupTitle: string | null;
  /** When this screen last had it in front of the person; else when it last changed. */
  usedAt: string;
}

export interface RecallMatch {
  itemId: string;
  /** How much of what was asked this item answers, from 0 to 1. */
  coverage: number;
  score: number;
}

/** Lowercase, without tone marks, one space between words: how a transcriber that drops marks and a person who types them meet. */
export function foldRecallText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Each written with its marks, so "Anh Tuấn" in a sentence that has them is a person and not a photo. */
const LOOK_WORDS: Readonly<Record<SceneItemLook, readonly string[]>> = {
  image: ["ảnh", "hình", "hình ảnh", "tấm ảnh", "tấm hình", "bức ảnh", "bức hình", "ảnh chụp", "photo", "picture", "image", "screenshot", "gallery"],
  video: ["video", "phim", "clip", "đoạn phim", "movie"],
  audio: ["âm thanh", "nhạc", "bài hát", "ghi âm", "audio", "music", "song", "recording", "podcast"],
  document: ["tài liệu", "văn bản", "document", "doc", "pdf"],
  chart: ["biểu đồ", "đồ thị", "chart", "graph", "plot"],
  table: ["bảng", "bảng số liệu", "table", "spreadsheet"],
  calendar: ["lịch", "calendar", "schedule"],
  map: ["bản đồ", "map"],
  board: ["bảng việc", "bảng công việc", "board", "kanban"],
  form: ["biểu mẫu", "form"],
  list: ["danh sách", "list", "checklist", "todo"],
  diagram: ["sơ đồ", "diagram", "flowchart"],
  timeline: ["dòng thời gian", "timeline"],
  code: ["code", "mã nguồn", "diff"],
  app: ["app", "ứng dụng", "mini app", "công cụ", "tool", "widget"],
  card: ["thẻ", "card"],
  note: ["ghi chú", "note", "memo"],
  conversation: ["hội thoại", "cuộc trò chuyện", "conversation", "chat"],
  task: ["việc", "công việc", "nhiệm vụ", "task"],
  work: ["việc nền", "việc chạy nền", "background work", "job"],
  file: ["tệp", "file"],
};

const RECENT_WORDS: readonly string[] = [
  "hoi nay", "luc nay", "ban nay", "khi nay", "vua nay", "vua roi", "vua xem", "moi xem", "moi day", "truoc do", "gan day",
  "from earlier", "from before", "earlier", "just now", "a moment ago", "a while ago", "recent", "previous",
  "i was looking at", "i just had", "we just had",
];

/**
 * Words that carry nothing about which item is meant, each as it is written. Without its marks "chợ", "nhà" or "vé" is
 * one of them, so a word that was written with marks is one only when it is this very word.
 */
const FILLER_WORDS = (
  "cái chiếc tấm bức cuốn con những các một đó kia ấy này của tôi mình tui về trên trong ở lên lại xem mở tìm cho với đi nhé nha giúp " +
  "có nói là coi nhìn được nhỉ canvas the that this those a an my our from on of in to one me show find open please item mục " +
  "about with for by at is are called named titled which has"
).split(" ");
const FILLER = new Set(FILLER_WORDS);
const FILLER_UNMARKED = new Set(FILLER_WORDS.map(foldRecallText));

/** A word as it was written, whichever way its tone mark was put: "hoà" and "hòa" are one, "ảnh" and "anh" are not. */
const asWritten = (word: string): string => {
  const parts = word.toLowerCase().replace(/đ/g, "d\u0335").normalize("NFD");
  return `${parts.replace(/\p{M}/gu, "")}${[...(parts.match(/\p{M}/gu) ?? [])].sort().join("")}`;
};
const hasMarks = (text: string): boolean => /đ|\p{M}/iu.test(text.normalize("NFD"));
/** Whether one of the two was typed or heard without any marks, or they agree on them. */
const sameMarks = (one: readonly string[] | null, other: readonly string[] | null): boolean => one === null || other === null || one.every((word, at) => word === other[at]);

/** `written` is `null` in a sentence without any marks, where a word can be any that looks like it. */
type Term = { words: readonly string[]; written: readonly string[] | null; looks: readonly SceneItemLook[] };
export interface RecallQuery {
  terms: readonly Term[];
  /** The person means something they had before, so the newest one goes first. */
  recent: boolean;
}

const PHRASES: ReadonlyMap<string, readonly { look: SceneItemLook; written: readonly string[] }[]> = (() => {
  const phrases = new Map<string, { look: SceneItemLook; written: readonly string[] }[]>();
  for (const [look, names] of Object.entries(LOOK_WORDS) as [SceneItemLook, readonly string[]][]) {
    for (const name of names) phrases.set(foldRecallText(name), [...(phrases.get(foldRecallText(name)) ?? []), { look, written: name.split(" ").map(asWritten) }]);
  }
  return phrases;
})();
const RECENT_PHRASES = [...RECENT_WORDS].sort((a, b) => b.length - a.length).map((phrase) => phrase.split(" "));
const LONGEST_PHRASE = Math.max(...[...PHRASES.keys()].map((phrase) => phrase.split(" ").length));

export function readRecallQuery(text: string): RecallQuery {
  const folded = foldRecallText(text);
  // The same words with their marks, one for one with those without them.
  const marked = text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim().split(" ");
  const written = hasMarks(text) ? marked.map(asWritten) : [];
  let words = folded === "" ? [] : folded.split(" ").map((word, at, all) => ({ word, written: written.length === all.length ? (written[at] ?? word) : null, filler: marked.length === all.length && marked[at] !== word ? FILLER.has(marked[at] ?? "") : FILLER_UNMARKED.has(word) }));
  let recent = false;
  for (const phrase of RECENT_PHRASES) {
    for (let at = 0; at <= words.length - phrase.length; ) {
      if (phrase.every((word, offset) => words[at + offset]?.word === word)) {
        recent = true;
        words = [...words.slice(0, at), ...words.slice(at + phrase.length)];
      } else at += 1;
    }
  }
  const terms: Term[] = [];
  for (let at = 0; at < words.length; ) {
    const { word, filler, written } = words[at] ?? { word: "", filler: true, written: null };
    let taken = 0;
    // "The" is also the unmarked word for a card. On its own it says nothing; within a longer name it still counts.
    for (let length = Math.min(LONGEST_PHRASE, words.length - at); length > (filler ? 1 : 0) && taken === 0; length -= 1) {
      const phrase = words.slice(at, at + length).map((entry) => entry.word);
      const marks = words.slice(at, at + length).flatMap((entry) => entry.written ?? []);
      const own = marks.length === length ? marks : null;
      const looks = PHRASES.get(phrase.join(" "))?.filter((name) => sameMarks(own, name.written)) ?? PHRASES.get(phrase.join(" ").replace(/s$/, ""));
      if (looks === undefined || looks.length === 0) continue;
      terms.push({ words: phrase, written: own, looks: looks.map(({ look }) => look) });
      taken = length;
    }
    if (taken === 0) {
      if (!filler) terms.push({ words: [word], written: written === null ? null : [written], looks: [] });
      taken = 1;
    }
    at += taken;
  }
  return { terms, recent };
}

/** Whether a description says what kind of thing it is of: a photo, a table, a note. */
export const recallSaysKind = (query: string): boolean => readRecallQuery(query).terms.some((term) => term.looks.length > 0);

const FIELDS: readonly { read: (item: RecallCandidate) => string | null; whole: number; start: number; own: boolean }[] = [
  { read: (item) => item.title, whole: 8, start: 5, own: true },
  { read: (item) => item.name, whole: 6, start: 4, own: true },
  { read: (item) => item.groupTitle, whole: 3, start: 2, own: true },
  { read: (item) => item.summary, whole: 3, start: 2, own: false },
  { read: (item) => item.headings?.join(" ") ?? null, whole: 3, start: 2, own: false },
  { read: (item) => item.conversationTitle, whole: 1, start: 1, own: false },
];

interface Words {
  words: readonly string[];
  written: readonly string[] | null;
}
function wordsOf(text: string): Words {
  const marked = text.normalize("NFC").replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim().split(" ");
  return { words: marked.map(foldRecallText), written: hasMarks(text) ? marked.map(asWritten) : null };
}

/** How an item answers one term. */
interface Answer {
  score: number;
  /** With the marks it was said with, as far as there are any to go by. */
  marks: boolean;
  /** By what it is or is called, not only by something in it. */
  own: boolean;
}
const NO_ANSWER: Answer = { score: 0, marks: false, own: false };
const better = (one: Answer, other: Answer): Answer => (Number(one.marks) - Number(other.marks) || one.score - other.score) >= 0 ? one : other;

/** How well an item's own words answer one term. */
function saidAnswer(term: Term, fields: readonly Words[]): Answer {
  let best = NO_ANSWER;
  fields.forEach(({ words, written }, index) => {
    const { whole, start, own } = FIELDS[index] ?? { whole: 0, start: 0, own: false };
    words.forEach((word, from) => {
      if (term.words.every((part, offset) => words[from + offset] === part)) {
        best = better(best, { score: whole, marks: sameMarks(term.written, written?.slice(from, from + term.words.length) ?? null), own });
      } else if (term.words.length === 1 && word.startsWith(term.words[0] ?? " ")) best = better(best, { score: start, marks: true, own });
    });
  });
  return best;
}

/**
 * The items a description fits, best first. `[]` when it fits none.
 *
 * An item has to answer at least half of what was said. Between two that answer as much, the better match wins, unless
 * the person said it was from before, in which case the one they had most recently does. `current` is what is in front of
 * them: "the photo from before" is never the photo they are looking at.
 *
 * What a word is taken for depends on what else there is. "Ảnh" is not the "Anh" of a note about Anh Tuấn while something
 * answers it as it was written, and a word for a kind of thing is not one that is only written in a thing while there is
 * something of that kind.
 */
export function recallSceneItems(query: string | RecallQuery, items: readonly RecallCandidate[], current?: string | null): RecallMatch[] {
  const { terms, recent } = typeof query === "string" ? readRecallQuery(query) : query;
  if (terms.length === 0 && !recent) return [];
  const among = recent ? items.filter((item) => item.itemId !== current) : items;
  const answers = among.map((item) => {
    const fields = FIELDS.map((field) => wordsOf(field.read(item) ?? ""));
    // A thing with tables in it answers "the table", after one that is a table itself.
    const holds = (item.headings?.length ?? 0) > 0;
    return terms.map((term) => {
      const is = term.looks.includes(item.look) ? 6 : holds && term.looks.includes("table") ? 1 : 0;
      return better(saidAnswer(term, fields), { score: is, marks: is > 0, own: is > 0 });
    });
  });
  // One thing is of one kind, and it is said first: in "ghi chu anh Tuan" the photo is somebody's name.
  const kind = terms.findIndex((term) => term.looks.length > 0);
  const counts = terms.map((_, at) => {
    const all = answers.flatMap((row) => row[at] ?? []);
    const [marks, own] = [all.some((answer) => answer.marks), at === kind && all.some((answer) => answer.marks && answer.own)];
    return (answer: Answer): number => ((marks && !answer.marks) || (own && !answer.own) ? 0 : answer.score);
  });
  const found = among.flatMap((item, index) => {
    const scores = counts.map((count, at) => count(answers[index]?.[at] ?? NO_ANSWER));
    const coverage = terms.length === 0 ? 1 : scores.filter((score) => score > 0).length / terms.length;
    if (coverage < 0.5) return [];
    return [{ itemId: item.itemId, coverage, score: scores.reduce((sum, score) => sum + score, 0), usedAt: Date.parse(item.usedAt) || 0 }];
  });
  found.sort((a, b) => b.coverage - a.coverage || (recent ? 0 : b.score - a.score) || b.usedAt - a.usedAt || (a.itemId < b.itemId ? -1 : 1));
  return found.map(({ itemId, coverage, score }) => ({ itemId, coverage, score }));
}

/**
 * The one item a description can only mean, or `undefined` when several answer it equally well.
 *
 * "The photo from before" with two photos is never settled here: which one was before is a matter of what the person had
 * open, and only their screen knows that.
 */
export function onlyRecalledItem(query: string, matches: readonly RecallMatch[]): string | undefined {
  const [first, second] = matches;
  if (first === undefined) return undefined;
  if (second !== undefined && first.coverage === second.coverage && readRecallQuery(query).recent) return undefined;
  if (second === undefined || first.coverage > second.coverage || (first.coverage === second.coverage && first.score > second.score)) return first.itemId;
  return undefined;
}

/**
 * Whether the words alone are enough to act on, so nobody has to be asked.
 *
 * They are when one item answers all of them and none other does as well, and when several do but the person said it was
 * from before, which their screen settles. They are not when nothing answers, when two things answer equally well, or
 * when a word is left over: "the payroll table" is not the budget because both are tables, and "the quote from Việt Đức"
 * is not the one from Hoà Phát because both are quotes.
 */
export function recallSettles(query: string, matches: readonly RecallMatch[]): boolean {
  const [best] = matches;
  if (best === undefined || best.coverage < 1) return false;
  return readRecallQuery(query).recent || onlyRecalledItem(query, matches) !== undefined;
}
