/**
 * How a person takes back or rules out a name they said, in Vietnamese and in English. One reading for everything a
 * coding agent can be started on: which agent, which project, which branch and which name in the code.
 */

/** What takes back what was just said, and the small words that come with it. */
export const TAKES_BACK: ReadonlySet<string> = new Set([
  "không", "no", "mean", "meant", "sorry", "actually", "rather", "wait", "oops", "nhầm", "lộn", "ý",
]);
const AROUND = new Set(["à", "a", "i", "it", "that", "make", "use", "to", "phải", "mà", "là", "tôi", "mình", "xin", "lỗi", "ừ", "ừm", "ủa", "um", "uh", "well", "oh"]);

/**
 * The words that take something back wherever they are said. A “không” with a comma after it does so only where a pause
 * comes before it too: in “Atlas có lỗi không, Borealis thì sao” it ends a question.
 */
export const CORRECTION = "(?:(?:à|ủa)\\s+không|(?<=(?:^|[,;:.!?…—–\\n])\\s*)không\\s*[,.…]|no(?:\\s*[,.…]|\\s+(?:wait|sorry))|i\\s+mean|scratch\\s+that|" +
  "(?:à\\s+)?nhầm(?:\\s+rồi)?|ý\\s+(?:tôi|mình|em|anh)\\s+là)";

const PAUSE = "[,;:.!?…—–\\n]";
const EDGE = "(?:^|[\\s,;:.!?…—–-])";
const PLACE = "(?: (?:vào|tới|đến|ở|bên|trong|trên|in|on|the|project|dự án|repo|repository|kho))*";

/** Ends in a correction, with no more after it than leads to a name: “…, à không, giao Codex”, “no wait, fix it in Borealis”. */
const CORRECTED = new RegExp(`${EDGE}${CORRECTION}[\\s,.…—–-]*(?:wait[\\s,.…]*)?` +
  "(?:(?:thôi|hãy|để|giao|nhờ|bảo|cho|gọi|dùng|sửa|làm|xem|ở|bên|trong|trên|qua|sang|của|là|dự án|project|repo|repository|kho|" +
  "have|ask|let|get|use|give it to|hand it to|fix|do|work|it|in|on|for|to|the) ){0,4}$", "u");
/** Says the whole request again after a correction that came right behind the name: “à không, sửa login ở Borealis”. */
const SAID_AGAIN = new RegExp(`^[\\s,;:.…—–-]*${CORRECTION}(?<again>[^.!?;\\n]*)\\s(?:ở|bên|trong|của|in|on|for|project|dự án|repo|repository)\\s$`, "u");
/** With one of these the second name joins the first, or is not where the work goes. */
const JOINS = /(?<![\p{L}\p{N}])(?:thêm|cả|cũng|và|với|rồi|lẫn|cùng|also|too|and|both|plus|then|đừng|chớ|không|not|don['’]?t|never|or|hay|hoặc)(?![\p{L}\p{N}])/u;
const JOINED_AFTER = /^\s*(?:nữa|too|also|as well)(?![\p{L}\p{N}])/u;
/** “No” at the start of a message answers Clark as often as it corrects the message before. */
const ANSWERS = /\n\s*(?:không|no)[\s,.…]*(?:\p{L}+ ){0,2}$/u;
const NOTHING_ELSE_SAID = /^\s*(?:(?:nhé|nha|cơ|mà|đi|ạ|please)\s*)?[.!…]*\s*(?:\n|$)/u;

/** Not this one, or no work there. What is said to be broken (“the buttons don't work in Atlas”) is not ruled out. */
const RULED_OUT = [
  `${EDGE}(?<!why )not(?: (?:the|project|repo|repository))* $`,
  `(?:^|${PAUSE}\\s*|(?:it['’]s|it is|that['’]s|but|and) )not${PLACE} $`,
  `${EDGE}(?:(?<!(?:à|a|ừ|ủa) )không phải(?: là)?|instead of|rather than|thay vì|thay cho)(?: (?:sửa|làm))?${PLACE} $`,
  `${EDGE}(?:đừng|chớ|(?<!(?:à|a|ừ|ủa|sao) )không)(?: (?:nên|cần|muốn|được))? (?:sửa|làm|đụng|chạm|động|dùng)(?: (?:gì|việc))?${PLACE} $`,
  `(?:^|${PAUSE}\\s*|(?:but|and|please) )(?:don['’]?t|do not|never|stop) (?:touch|us|edit|chang|fix|start|work)(?:e|ing)?(?: (?:anything|it))?${PLACE} $`,
].map((words) => new RegExp(words, "u"));
/** The name itself was ruled out, and not only something of it: “đừng đụng Atlas nữa”, but not “don't touch Atlas's tests”. */
const NOTHING_OF_IT = /^\s*(?:$|[,;:.!?…—–\n]|(?:nữa|mà|nhé|nha|now|any ?more|at all|but|instead)(?![\p{L}\p{N}]))/u;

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

/** One place where a name was said. */
export interface Said<T> {
  name: T;
  from: number;
  to: number;
}

function changeBetween(between: string, after: string): ReturnType<typeof correctionIn> {
  if (JOINED_AFTER.test(after) || (ANSWERS.test(between) && !NOTHING_ELSE_SAID.test(after))) return undefined;
  const words = between.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const change = correctionIn(words, new RegExp(`${PAUSE}\\s*$`, "u").test(between));
  const again = SAID_AGAIN.exec(between)?.groups?.["again"];
  if (change === "takes-back" || CORRECTED.test(between) || (again !== undefined && !JOINS.test(again))) return "takes-back";
  return words.length === 1 && words[0] === "not" ? "rules-out" : change;
}

/**
 * Which of the names a person said still stand: not taken back (“Claude, à không, Codex”), nor ruled out (“Codex, not
 * Claude”). The last word on a name counts, so one said again afterwards stands again. `unclear` are two of which one
 * was taken back, when the words do not say which.
 *
 * `said` is lower case. The mentions are in the order they were said, and a name's own words belong to its mention: they
 * are never read as a correction.
 */
export function whatStands<T>(said: string, mentions: readonly Said<T>[], alsoRulesOut?: RegExp): { named: Set<T>; unclear: Set<T> } {
  const kept = new Set(mentions);
  const unclear = new Set<Said<T>>();
  const drop = (name: T, until: number): void => {
    for (const one of mentions.slice(0, until)) if (one.name === name) kept.delete(one);
  };
  mentions.forEach((mention, index) => {
    const before = mentions[index - 1];
    const between = said.slice(before?.to ?? 0, mention.from);
    const after = said.slice(mention.to);
    if (alsoRulesOut?.test(between) === true) kept.delete(mention);
    if (RULED_OUT.some((words) => words.test(between))) {
      kept.delete(mention);
      if (NOTHING_OF_IT.test(after)) drop(mention.name, index);
    }
    if (before === undefined || before.name === mention.name) return;
    const change = changeBetween(between, after);
    if (change === "rules-out") kept.delete(mention);
    else if (change === "either") unclear.add(before).add(mention);
    else if (change === "takes-back") {
      // “Atlas app, à không, Borealis”: with a project called “app” too, both words were one place, and both are gone.
      for (let at = index - 1; at >= 0; at -= 1) {
        const one = mentions[at];
        const next = mentions[at + 1];
        if (one === undefined || next === undefined) break;
        const joined = said.slice(one.to, next.from);
        if (at < index - 1 && (JOINS.test(joined) || new RegExp(PAUSE, "u").test(joined))) break;
        drop(one.name, index);
      }
    }
  });
  const names = (all: Iterable<Said<T>>): Set<T> => new Set([...all].map(({ name }) => name));
  return { named: names([...kept].filter((one) => !unclear.has(one))), unclear: names([...unclear].filter((one) => kept.has(one))) };
}

const REPLACED = new RegExp(`^[\\s,;:.…—–-]*(?:${CORRECTION}|(?:oh )?(?:sorry|actually|oops)(?=[\\s,]))[\\s,.…—–-]*` +
  "(?:(?:(?:sửa|làm|xem|để|hãy|fix|work|do|it) )*(?:ở|bên|trong|qua|sang|của|là|in|for) (?:the )?)?" +
  "(?:(?:dự án|project|repo|repository) (?<marked>[\\p{L}\\p{N}][^\\s,;:.!?…]*(?: [^\\s,;:.!?…]+){0,2})|(?<bare>[\\p{L}\\p{N}][\\p{L}\\p{M}\\p{N}_-]*))" +
  "(?: (?:nhé|nha|cơ|đi|ạ|please|instead))?\\s*(?:[,;:.!?…]|$)", "u");

/**
 * The word a person put in a name's place right after saying it, when nothing here goes by that word: “Atlas, à không,
 * Borealis” on a node that has no Borealis. `next` is where the next known name is said, whose own words are not that word.
 */
export function replacedBy(said: string, to: number, next: number | undefined): string | undefined {
  const line = said.slice(to).split("\n", 1)[0] ?? "";
  const words = REPLACED.exec(line);
  if (words === null || (next !== undefined && to + words[0].length > next)) return undefined;
  const found = words.groups;
  return found?.["marked"] ?? found?.["bare"];
}
