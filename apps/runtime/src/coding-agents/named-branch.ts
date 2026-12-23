/**
 * The Git branch a person named in their own message, typed or spoken, read against the branches the project has.
 *
 * The words decide and nothing else does: a branch only counts when it is a real one and the person put it in the place
 * of a target. A name they took back (“main, à không, dev”) is gone, one they compare with or start from is not a
 * target, and two that both could be meant are never chosen between.
 */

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
const FILLER = new Set(["the", "a", "called", "named", "tên", "là"]);
/** How a person says the marks in a name. */
const SPOKEN_MARK = new Set(["slash", "dash", "hyphen", "underscore", "dot", "gạch", "ngang", "chéo", "dưới", "chấm", "xuyệt"]);
/** What takes back what was just said, and the small words that come with it. */
const TAKES_BACK = new Set(["không", "no", "mean", "meant", "sorry", "actually", "rather", "wait", "oops", "nhầm", "lộn", "ý"]);
const AROUND = new Set(["à", "a", "i", "it", "that", "make", "use", "to", "phải", "mà", "tôi", "mình", "xin", "lỗi", "ừ", "ừm", "um", "uh", "well", "oh"]);
/** Words after “on X” that leave X standing by itself. In “on main page” it names a page. */
const GOES_ON = new Set([
  "and", "then", "please", "with", "using", "by", "to", "for", "so", "but", "no", "not", "or", "sorry", "actually", "i", "instead", "only", "first",
  "now", "based", "in", "of", "from", "at", "branch", "thanks", "that", "where", "because", "when", "while", "as",
  "nhé", "nha", "giúp", "đi", "với", "và", "rồi", "thì", "để", "cho", "à", "a", "không", "chứ", "thôi", "luôn", "này", "của", "trong", "ở", "tại",
  "hay", "hoặc", "nhưng", "vì", "xong", "ngay", "nhe", "roi", "va",
]);
/** What can follow “branch” or “nhánh” without being its name. */
const NOT_A_NAME = new Set([
  ...GOES_ON, "is", "it", "was", "has", "have", "if", "off", "name", "names", "called", "named", "the", "this", "please", "protection", "strategy",
  "policy", "policies", "per", "theo", "ra", "ta", "sau", "khi", "kia", "nay", "sang", "hay", "nào", "mới", "khác", "đó", "riêng", "bất", "chính",
]);
const TAKEN_FROM = /(?:^| )(?:from|based(?: on)?|against|than|instead of|(?:compared?|diff)(?: it| that)? (?:to|with)|từ|dựa(?: trên| vào)?|so(?: sánh)? với|thay vì|thay cho)$/u;
const NOT_THERE = /(?:^| )(?:not|never|don['’]?t|do not|đừng|chớ|không phải)(?: \S+){0,4}$/u;

/**
 * What the words between two names do to them: take the first back, rule the second out, or leave open which.
 *
 * “dev, không phải main” rules main out. “main, à không phải, dev” takes main back: `paused` is that comma, and without
 * it nobody can tell which of the two it is.
 */
export function correctionIn(between: readonly string[], paused: boolean): "takes-back" | "rules-out" | "either" | undefined {
  if (!paused && /(?:^| )không phải(?: là)?$/u.test(between.join(" "))) {
    return between[0] === "không" || between[0] === "chứ" ? "rules-out" : "either";
  }
  return between.some((word) => TAKES_BACK.has(word)) && between.every((word) => TAKES_BACK.has(word) || AROUND.has(word))
    ? "takes-back" : undefined;
}

const letters = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/gu, "");

function wordsOf(said: string): Word[] {
  const words: Word[] = [];
  let end = 0;
  const text = said.normalize();
  for (const found of text.matchAll(/[\p{L}\p{M}\p{N}_](?:[\p{L}\p{M}\p{N}_./'’-]*[\p{L}\p{M}\p{N}_])?/gu)) {
    const written = found[0];
    const gap = text.slice(end, found.index);
    words.push({ text: written.toLowerCase(), written, opens: /[,;:.!?…\n()]/u.test(gap), begins: /[;.!?\n]/u.test(gap) });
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

function mentionsIn(words: readonly Word[], heads: readonly string[]): Mention[] {
  const mentions: Mention[] = [];
  for (let at = 0; at < words.length;) {
    const word = words[at];
    if (word === undefined) break;
    let name = at;
    let on = false;
    let called = false;
    // “on the branch called X”, “trên nhánh X”, “nhánh X”, “on X”.
    if (ON.has(word.text)) {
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
      const alone = after === undefined || after.opens || GOES_ON.has(after.text) || TAKES_BACK.has(after.text) || BRANCH.has(after.text);
      // “the dev branch”
      const branchAfter = after?.opens === false && after.text === "branch";
      mentions.push({
        from: at, to: found.to + (branchAfter ? 1 : 0), branch: found.branch, name: found.branch,
        meant: called || branchAfter || (on && introduced && alone),
      });
      at = found.to + (branchAfter ? 1 : 0);
      continue;
    }
    const named = words[name];
    if (called && introduced && named !== undefined && /^[\w./-]+$/u.test(named.written) &&
        (/[0-9_./-]/u.test(named.written) || !NOT_A_NAME.has(named.text))) {
      mentions.push({ from: at, to: name + 1, branch: undefined, name: named.written, meant: true });
      at = name + 1;
      continue;
    }
    at += 1;
  }
  return mentions;
}

export function branchNamedIn(said: string, heads: readonly string[]): NamedBranch {
  const words = wordsOf(said);
  const all = mentionsIn(words, heads);
  const targets: Mention[] = [];
  let last: Mention | undefined;
  for (const mention of all) {
    const stop = last?.to ?? 0;
    const before = clauseBefore(words, mention.from, stop);
    const between = last === undefined ? [] : words.slice(last.to, mention.from).map(({ text }) => text);
    const previous = last;
    const wasTarget = previous !== undefined && targets.at(-1) === previous;
    const change = previous === undefined ? undefined : correctionIn(between, words[mention.from]?.opens === true);
    last = mention;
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
    if (TAKEN_FROM.test(before) || NOT_THERE.test(before)) continue;
    // A second name right beside a target may be a correction nobody can hear as one, so it is not passed over.
    const beside = wasTarget && between.length <= 2 && !words.slice(previous.to, mention.from + 1).some(({ begins }) => begins);
    if (mention.meant || beside) targets.push(mention);
  }
  const missing = targets.find(({ branch }) => branch === undefined);
  if (missing !== undefined) return { kind: "unknown", name: missing.name };
  const branches = [...new Set(targets.flatMap(({ branch }) => branch ?? []))];
  const [one] = branches;
  if (one === undefined) return { kind: "none" };
  return branches.length === 1 ? { kind: "one", branch: one } : { kind: "several", branches };
}

/** The project's own branch for a name somebody gave, or undefined when it has none, or more than one that sounds so. */
export function branchCalled(name: string, heads: readonly string[]): string | undefined {
  const exact = heads.find((head) => head.toLowerCase() === name.normalize().trim().toLowerCase());
  if (exact !== undefined) return exact;
  const words = wordsOf(name);
  const found = nameAt(words, 0, heads);
  return found?.to === words.length ? found.branch : undefined;
}

/** Whether the person's message has this branch's name in it, and whether it only says not to use it. */
export function saysBranch(said: string, branch: string, heads: readonly string[]): "yes" | "no" | "not-that-one" {
  const words = wordsOf(said);
  const all = mentionsIn(words, heads);
  const wanted = all.flatMap((mention, index) =>
    (mention.branch === branch ? [!NOT_THERE.test(clauseBefore(words, mention.from, all[index - 1]?.to ?? 0))] : []));
  return wanted.length === 0 ? "no" : wanted.includes(true) ? "yes" : "not-that-one";
}
