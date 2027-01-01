/**
 * The Git branch a person named in their own message, typed or spoken, read against the branches the project has.
 *
 * The words decide and nothing else does: a branch only counts when it is a real one and the person put it in the place
 * of a target. A name they took back (“main, à không, dev”) is gone, one they compare with or start from is not a
 * target, and two that both could be meant are never chosen between.
 */

import { APP_PART, correctionIn, saysSlip, TAKES_BACK, typedEitherWay } from "./corrections.ts";

export type NamedBranch =
  | { kind: "none" }
  | { kind: "one"; branch: string }
  | { kind: "several"; branches: string[] }
  /** Named as a branch, and this project has none called that. */
  | { kind: "unknown"; name: string };

interface Word {
  /** Lower case. A branch is found whatever case it was typed or heard in: a project never has two that differ in case alone. */
  text: string;
  written: string;
  /** A comma, a full stop or a new line stands before it. */
  opens: boolean;
  /** It begins a sentence of its own. */
  begins: boolean;
}

interface Mention {
  /** Where it starts, with the words that introduce it, and the word after it. */
  from: number;
  to: number;
  branch: string | undefined;
  name: string;
  /** Said where a target is said, as opposed to a word that happens to be a branch's name. */
  meant: boolean;
}

const LONGEST_NAME = 6;
const BRANCH = new Set(["branch", "nhánh", "nhanh"]);
const ON = new Set(["on", "onto", "trên", "tren", "sang"]);
type BranchContext = "work" | "apply" | "undo";
// A destination for finished changes is not the base of a task like “merge dev into main”.
const INTO = new Set(["to", "into", "vào", "vao", "lên", "len", "tới"]);
// “Apply from dev to main” names a source. “Undo the change from dev” names the folder to edit.
const FROM = new Set(["from", "từ", "tu", "khỏi", "khoi"]);
const EXCLUDED = /(?:^| )(?:off|away from|except|excluding|avoid|tránh|tranh|ngoại trừ|ngoai tru|trừ|tru)(?: the)?$/u;
const PROJECT = new Set(["project", "folder", "repo", "repository", "workspace", "dự", "du", "thư", "thu"]);
const FILLER = new Set(["the", "a", "called", "named", "tên", "là"]);
/** How a person says the marks in a name. */
const SPOKEN_MARK = new Set(["slash", "dash", "hyphen", "underscore", "dot", "gạch", "ngang", "chéo", "dưới", "chấm", "xuyệt"]);
/** Words after “on X” that leave X standing by itself. In “on main page” it names a page. */
const GOES_ON = new Set([
  "and", "then", "please", "with", "using", "by", "to", "for", "so", "but", "no", "not", "or", "sorry", "actually", "i", "instead", "only", "first",
  "now", "based", "in", "of", "from", "at", "branch", "thanks", "that", "where", "because", "when", "while", "as",
  "nhé", "nha", "giúp", "đi", "với", "và", "rồi", "thì", "để", "cho", "à", "a", "không", "chứ", "thôi", "luôn", "này", "của", "trong", "ở", "tại",
  "hay", "hoặc", "nhưng", "vì", "xong", "ngay", "nhe", "roi", "va", "thay", "bằng",
]);
/** What can follow “branch” or “nhánh” without being its name. */
const NOT_A_NAME = new Set([
  ...GOES_ON, "is", "it", "was", "has", "have", "if", "off", "name", "names", "called", "named", "the", "this", "please", "protection", "strategy",
  "policy", "policies", "per", "theo", "ra", "ta", "sau", "khi", "kia", "nay", "sang", "hay", "nào", "mới", "khác", "đó", "riêng", "bất", "chính",
]);
const TAKEN_FROM = /(?:^| )(?:from|based(?: on)?|against|than|(?:compared?|diff)(?: it| that)? (?:to|with)|từ|dựa(?: trên| vào)?|so(?: sánh)? với)$/u;
const NOT_THERE = /(?:^| )(?:(?:(?<!why )(?:not|don['’]?t|do not)|never|đừng|chớ|không phải)(?: \S+){0,4}|instead of|thay vì|thay cho)$/u;
/**
 * “Không làm trên main”. After “à” the same word takes something back instead: “à không, làm trên dev”. “Chạy” and “động”
 * say it only with nothing before them: “build không chạy trên main” tells what is wrong there.
 */
const NOT_DONE_THERE = new RegExp("(?:(?:^| )(?<!(?:^| )(?:à|a|ừ|ủa|sao) )không (?:được |nên |muốn |cần )?(?:làm|sửa|dùng|đụng|chạm)" +
  "|^(?:(?:nhưng|mà|và|thì|nhớ|tôi|mình|tui|em|anh) )*không (?:được |nên |muốn |cần )?(?:động|chạy)" +
  // Typed without its marks. “Dung” alone is as often “dùng”, so it counts only with what is not to be done.
  "|(?:^| )(?:dung|(?<!(?:^| )(?:a|u|ua|sao) )khong) (?:duoc |nen |muon |can )?(?:lam|sua|dung|cham))(?: (?:gì|việc|thẳng|trực tiếp|gi|viec|thang|truc tiep))?$", "u");
/** “The app does not build on main”, “test không chạy trên dev”: what is broken there, and no word against working there. */
const BROKEN_THERE = new RegExp("(?:^| )(?:" +
  "(?:(?:does|did|can|could) not|cannot|(?:they|these|those|[a-z]+s) (?:don['’]?t|do not)) (?:even |really |always )?(?:run|work|build|pass|compile|start|load|show|render|open|deploy)" +
  "|(?<!(?:^| )(?:we|you|i|am) )(?:is|are|was|were) not (?:even |really |always )?(?:running|working|building|passing|compiling|starting|loading|showing|rendering|opening|deploying)" +
  "|(?<!^|(?:^| )(?:à|a|ừ|ủa|nhưng|mà|và|thì|nhớ|tôi|mình|tui|em|anh) )không (?:còn )?(?:chạy|động|hoạt động|build|pass|lên|hiện))(?: \\S+){0,3}$" +
  `|^${typedEitherWay(`${APP_PART} không làm gì`)}$`, "u");
/** Said of the very name that follows, and of nothing done to it. */
const NOT_THIS = /(?:^| )(?:not|không phải(?: là)?|khong phai(?: la)?|instead of|thay vì|thay vi|thay cho)$/u;
/** Work done in a copy never does these to a branch, so ruling them out does not rule out starting from it. */
const SENT_TO = /(?:^| )(?:push|merge|commit|deploy|release|đẩy|gộp|đưa|phát hành)(?: |$)/u;

const letters = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/gu, "");

function wordsOf(said: string): Word[] {
  const words: Word[] = [];
  let end = 0;
  const text = said.normalize();
  for (const found of text.matchAll(/[\p{L}\p{M}\p{N}_](?:[\p{L}\p{M}\p{N}_./'’-]*[\p{L}\p{M}\p{N}_])?/gu)) {
    const written = found[0];
    const gap = text.slice(end, found.index);
    // Three dots are a pause in a sentence, not its end: “on main... dev”.
    words.push({ text: written.toLowerCase(), written, opens: /[,;:.!?…\n()]/u.test(gap), begins: /[;!?\n]|(?<!\.)\.(?!\.)/u.test(gap) });
    end = found.index + written.length;
  }
  return words;
}

/** The longest run of words from `at` that is a branch's name, as written or with its marks spoken. */
function nameAt(words: readonly Word[], at: number, heads: readonly string[]): { branch: string; to: number } | undefined {
  const first = words[at];
  if (first === undefined) return undefined;
  const exact = heads.find((head) => head.toLowerCase() === first.text);
  let best = exact === undefined ? undefined : { branch: exact, to: at + 1 };
  let spelled = "";
  for (let to = at; to < Math.min(words.length, at + LONGEST_NAME); to += 1) {
    const word = words[to];
    if (word === undefined || (to > at && word.opens)) break;
    if (to > at && SPOKEN_MARK.has(word.text)) continue;
    // A letter outside a branch's alphabet ends it: “nhánh dev nhé” is not a longer name.
    if (!/^[a-z0-9_./-]+$/u.test(word.text)) break;
    spelled += letters(word.text);
    const same = heads.filter((head) => letters(head) === spelled);
    // A name that is written out wins over one that only sounds the same.
    if ((to > at || best === undefined) && same.length === 1 && same[0] !== undefined) best = { branch: same[0], to: to + 1 };
  }
  return best;
}

/** The words of the same clause before `at`, no further back than another branch that was named there. */
function clauseBefore(words: readonly Word[], at: number, stop: number): string {
  let from = at;
  while (from > stop && from > 0 && words[from]?.opens !== true) from -= 1;
  return words.slice(from, at).map(({ text }) => text).join(" ");
}

function mentionsIn(words: readonly Word[], heads: readonly string[], context: BranchContext = "work"): Mention[] {
  const mentions: Mention[] = [];
  const alone = (after: Word | undefined) => after === undefined || after.opens || GOES_ON.has(after.text) || TAKES_BACK.has(after.text) || BRANCH.has(after.text);
  for (let at = 0; at < words.length;) {
    const word = words[at];
    if (word === undefined) break;
    let name = at;
    let on = false;
    let called = false;
    // “on the branch called X”, “trên nhánh X”, “nhánh X”, “on X”.
    const destination = context !== "work" && (ON.has(word.text) || INTO.has(word.text) || (context === "undo" && FROM.has(word.text)));
    if (ON.has(word.text) || destination) {
      on = true;
      name += 1;
      while (FILLER.has(words[name]?.text ?? "") && words[name]?.opens !== true) name += 1;
    }
    if (BRANCH.has(words[name]?.text ?? "") && (name === at || words[name]?.opens !== true) && words[at - 1]?.text !== "chi") {
      called = words[name]?.text !== "nhanh";
      on ||= !called;
      name += 1;
      while (FILLER.has(words[name]?.text ?? "") && words[name]?.opens !== true) name += 1;
    }
    const introduced = name > at && words[name]?.opens !== true;
    const found = introduced || name === at ? nameAt(words, name, heads) : undefined;
    if (found !== undefined) {
      const after = words[found.to];
      // “the dev branch”
      const branchAfter = after?.opens === false && after.text === "branch";
      mentions.push({
        from: at, to: found.to + (branchAfter ? 1 : 0), branch: found.branch, name: found.branch,
        meant: called || branchAfter || (on && introduced && (alone(after) || destination)),
      });
      at = found.to + (branchAfter ? 1 : 0);
      continue;
    }
    const named = words[name];
    // “To staging” can name an absent branch. “I want to apply Claude's changes” does not name one.
    const absent = destination && alone(words[name + 1]) && !PROJECT.has(named?.text ?? "");
    if (introduced && named !== undefined && (called || absent) && /^[\w./-]+$/u.test(named.written) &&
        (/[0-9_./-]/u.test(named.written) || !NOT_A_NAME.has(named.text))) {
      mentions.push({ from: at, to: name + 1, branch: undefined, name: named.written, meant: true });
      at = name + 1;
      continue;
    }
    at += 1;
  }
  return mentions;
}

export function branchNamedIn(said: string, heads: readonly string[], context: BranchContext = "work"): NamedBranch {
  const words = wordsOf(said);
  const all = mentionsIn(words, heads, context);
  const targets: Mention[] = [];
  /** Where something is broken. That is where the work is, unless they also say where to do it. */
  const broken: Mention[] = [];
  let last: Mention | undefined;
  /** “Dev, no, not dev, main”: the target was taken back, and what comes next stands in its place. */
  let vacant = false;
  for (const mention of all) {
    const stop = last?.to ?? 0;
    const before = clauseBefore(words, mention.from, stop);
    const between = last === undefined ? [] : words.slice(last.to, mention.from).map(({ text }) => text);
    const previous = last;
    const wasTarget = previous !== undefined && targets.at(-1) === previous;
    const change = previous === undefined ? undefined : correctionIn(between, words[mention.from]?.opens === true);
    last = mention;
    if (context !== "work" && EXCLUDED.test(before)) continue;
    if (wasTarget && mention.branch === previous.branch && NOT_THIS.test(between.join(" "))) {
      targets.pop();
      vacant = true;
      continue;
    }
    if (wasTarget && change === "rules-out") continue;
    if (wasTarget && change === "either") {
      targets.push(mention);
      continue;
    }
    if (change === "takes-back") {
      if (wasTarget) targets.pop();
      targets.push(mention);
      continue;
    }
    if (mention.meant && BROKEN_THERE.test(before)) {
      broken.push(mention);
      continue;
    }
    if (TAKEN_FROM.test(before) || NOT_THERE.test(before) || (targets.length === 0 && NOT_DONE_THERE.test(before))) continue;
    // A second name right beside a target may be a correction nobody can hear as one, so it is not passed over.
    const beside = wasTarget && (between.length <= 2 || (words[mention.from]?.opens === true && saysSlip(between))) &&
      !words.slice(previous.to, mention.from + 1).some(({ begins }) => begins);
    if (mention.meant || beside || vacant) {
      targets.push(mention);
      vacant = false;
    }
  }
  if (targets.length === 0) targets.push(...broken);
  const missing = targets.find(({ branch }) => branch === undefined);
  if (missing !== undefined) return { kind: "unknown", name: missing.name };
  const branches = [...new Set(targets.flatMap(({ branch }) => branch ?? []))];
  const [one] = branches;
  if (one === undefined) return { kind: "none" };
  return branches.length === 1 ? { kind: "one", branch: one } : { kind: "several", branches };
}

const saysNotThere = (before: string): boolean => !BROKEN_THERE.test(before) && (NOT_THERE.test(before) || NOT_DONE_THERE.test(before));

/** The project's own branch for a name somebody gave, or undefined when it has none, or more than one that sounds so. */
export function branchCalled(name: string, heads: readonly string[]): string | undefined {
  const exact = heads.find((head) => head.toLowerCase() === name.normalize().trim().toLowerCase());
  if (exact !== undefined) return exact;
  const words = wordsOf(name);
  const found = nameAt(words, 0, heads);
  return found?.to === words.length ? found.branch : undefined;
}

/** Whether the person's message has this branch's name in it, and whether what it says of it last is not to use it. */
export function saysBranch(said: string, branch: string, heads: readonly string[]): "yes" | "no" | "not-that-one" {
  const last = saidOf(said, branch, heads).at(-1);
  if (last === undefined) return "no";
  return saysNotThere(last.before) ? "not-that-one" : "yes";
}

/** Whether the person said not to work on this branch. “Don't push to main” does not say that: a copy of main never does. */
export function rulesOutBranch(said: string, branch: string, heads: readonly string[], context: BranchContext = "work"): boolean {
  const last = saidOf(said, branch, heads, context).at(-1);
  if (last === undefined) return false;
  const { before, meant } = last;
  return (context !== "work" && EXCLUDED.test(before)) || NOT_THIS.test(before) || (meant && !SENT_TO.test(before) && saysNotThere(before));
}

function saidOf(said: string, branch: string, heads: readonly string[], context: BranchContext = "work"): { before: string; meant: boolean }[] {
  const words = wordsOf(said);
  const all = mentionsIn(words, heads, context);
  return all.flatMap((mention, index) =>
    (mention.branch === branch ? [{ before: clauseBefore(words, mention.from, all[index - 1]?.to ?? 0), meant: mention.meant }] : []));
}
