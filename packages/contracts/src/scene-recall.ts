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

const LOOK_WORDS: Readonly<Record<SceneItemLook, readonly string[]>> = {
  image: ["anh", "hinh", "hinh anh", "tam anh", "tam hinh", "buc anh", "buc hinh", "anh chup", "photo", "picture", "image", "screenshot", "gallery"],
  video: ["video", "phim", "clip", "doan phim", "movie"],
  audio: ["am thanh", "nhac", "bai hat", "ghi am", "audio", "music", "song", "recording", "podcast"],
  document: ["tai lieu", "van ban", "document", "doc", "pdf"],
  chart: ["bieu do", "do thi", "chart", "graph", "plot"],
  table: ["bang", "bang so lieu", "table", "spreadsheet"],
  calendar: ["lich", "calendar", "schedule"],
  map: ["ban do", "map"],
  board: ["bang viec", "bang cong viec", "board", "kanban"],
  form: ["bieu mau", "form"],
  list: ["danh sach", "list", "checklist", "todo"],
  diagram: ["so do", "diagram", "flowchart"],
  timeline: ["dong thoi gian", "timeline"],
  code: ["code", "ma nguon", "diff"],
  app: ["app", "ung dung", "mini app", "cong cu", "tool", "widget"],
  card: ["the", "card"],
  note: ["ghi chu", "note", "memo"],
  conversation: ["hoi thoai", "cuoc tro chuyen", "conversation", "chat"],
  task: ["viec", "cong viec", "nhiem vu", "task"],
  work: ["viec nen", "viec chay nen", "background work", "job"],
  file: ["tep", "file"],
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
  "cái chiếc tấm bức cuốn con những các một đó kia ấy này của tôi mình về trên trong ở lên lại xem mở tìm cho với đi nhé nha giúp " +
  "canvas the that this those a an my our from on of in to one me show find open please item mục"
).split(" ");
const FILLER = new Set(FILLER_WORDS);
const FILLER_UNMARKED = new Set(FILLER_WORDS.map(foldRecallText));

type Term = { words: readonly string[]; looks: readonly SceneItemLook[] };
export interface RecallQuery {
  terms: readonly Term[];
  /** The person means something they had before, so the newest one goes first. */
  recent: boolean;
}

const PHRASES: ReadonlyMap<string, readonly SceneItemLook[]> = (() => {
  const phrases = new Map<string, SceneItemLook[]>();
  for (const [look, words] of Object.entries(LOOK_WORDS) as [SceneItemLook, readonly string[]][]) {
    for (const word of words) phrases.set(word, [...(phrases.get(word) ?? []), look]);
  }
  return phrases;
})();
const RECENT_PHRASES = [...RECENT_WORDS].sort((a, b) => b.length - a.length).map((phrase) => phrase.split(" "));
const LONGEST_PHRASE = Math.max(...[...PHRASES.keys()].map((phrase) => phrase.split(" ").length));

export function readRecallQuery(text: string): RecallQuery {
  const folded = foldRecallText(text);
  // The same words with their marks, one for one with those without them.
  const marked = text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim().split(" ");
  let words = folded === "" ? [] : folded.split(" ").map((word, at, all) => ({ word, filler: marked.length === all.length && marked[at] !== word ? FILLER.has(marked[at] ?? "") : FILLER_UNMARKED.has(word) }));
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
    const { word, filler } = words[at] ?? { word: "", filler: true };
    let taken = 0;
    // "The" is also the unmarked word for a card. On its own it says nothing; within a longer name it still counts.
    for (let length = Math.min(LONGEST_PHRASE, words.length - at); length > (filler ? 1 : 0) && taken === 0; length -= 1) {
      const phrase = words.slice(at, at + length).map((entry) => entry.word);
      const looks = PHRASES.get(phrase.join(" ")) ?? PHRASES.get(phrase.join(" ").replace(/s$/, ""));
      if (looks === undefined) continue;
      terms.push({ words: phrase, looks });
      taken = length;
    }
    if (taken === 0) {
      if (!filler) terms.push({ words: [word], looks: [] });
      taken = 1;
    }
    at += taken;
  }
  return { terms, recent };
}

const FIELDS: readonly { read: (item: RecallCandidate) => string | null; whole: number; start: number }[] = [
  { read: (item) => item.title, whole: 8, start: 5 },
  { read: (item) => item.name, whole: 6, start: 4 },
  { read: (item) => item.groupTitle, whole: 3, start: 2 },
  { read: (item) => item.summary, whole: 3, start: 2 },
  { read: (item) => item.headings?.join(" ") ?? null, whole: 3, start: 2 },
  { read: (item) => item.conversationTitle, whole: 1, start: 1 },
];

/** How well an item's own words answer one term. */
function saidScore(term: Term, fields: readonly (readonly string[])[]): number {
  let best = 0;
  fields.forEach((words, index) => {
    const { whole, start } = FIELDS[index] ?? { whole: 0, start: 0 };
    const at = words.findIndex((_, from) => term.words.every((word, offset) => words[from + offset] === word));
    if (at !== -1) best = Math.max(best, whole);
    else if (term.words.length === 1 && words.some((word) => word.startsWith(term.words[0] ?? " "))) best = Math.max(best, start);
  });
  return best;
}

/**
 * The items a description fits, best first. `[]` when it fits none.
 *
 * An item has to answer at least half of what was said. Between two that answer as much, the better match wins, unless
 * the person said it was from before, in which case the one they had most recently does. `current` is what is in front of
 * them: "the photo from before" is never the photo they are looking at.
 */
export function recallSceneItems(query: string | RecallQuery, items: readonly RecallCandidate[], current?: string | null): RecallMatch[] {
  const { terms, recent } = typeof query === "string" ? readRecallQuery(query) : query;
  if (terms.length === 0 && !recent) return [];
  const found = items.flatMap((item) => {
    if (recent && item.itemId === current) return [];
    const fields = FIELDS.map((field) => foldRecallText(field.read(item) ?? "").split(" "));
    const said = terms.map((term) => saidScore(term, fields));
    // A thing with tables in it answers "the table", after one that is a table itself.
    const holds = (item.headings?.length ?? 0) > 0;
    const scores = terms.map((term, index) => Math.max(said[index] ?? 0, term.looks.includes(item.look) ? 6 : holds && term.looks.includes("table") ? 1 : 0));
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
