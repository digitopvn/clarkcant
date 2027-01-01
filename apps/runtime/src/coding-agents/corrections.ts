/**
 * How a person takes back or rules out a name they said, in Vietnamese and in English. One reading for everything a
 * coding agent can be started on: which agent, which project, which branch and which name in the code.
 */

/** The same Vietnamese words as they are typed without their marks, which many people do. */
const unmarked = (words: string): string => words.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
export const eitherWay = (words: readonly string[]): Set<string> => new Set([...words, ...words.map(unmarked)]);
export const typedEitherWay = (pattern: string): string => `(?:${pattern}|${unmarked(pattern)})`;

/** What takes back what was just said, and the small words that come with it. */
export const TAKES_BACK: ReadonlySet<string> = eitherWay([
  "không", "no", "nope", "mean", "meant", "sorry", "actually", "rather", "wait", "oops", "nhầm", "lộn", "khoan", "ý",
]);
const AROUND = eitherWay(["à", "i", "it", "that", "the", "make", "use", "to", "or", "phải", "mà", "là", "đã", "tôi", "mình", "tui", "xin", "lỗi", "ừ", "ừm", "ủa", "ấy", "um", "uh", "well", "oh"]);

const PAUSE = "[,;:.!?…—–\\n]";
/**
 * The words that take something back wherever they are said. A “không” with a comma after it does so only where a pause
 * comes before it too: in “Atlas có lỗi không, Borealis thì sao” it ends a question. “Thôi” needs that pause as well,
 * since it is “only” in “sửa Atlas thôi”, and so does “nhầm”, which tells what is broken in “Atlas hiện nhầm Borealis”.
 * “Chết” is an oops only by itself and straight after the name: anywhere else it tells what stopped working.
 */
export const CORRECTION = typedEitherWay(`(?:(?:à|ủa|ấy|ơ)\\s+không|(?<=(?:^|${PAUSE})\\s*)không\\s*[,.…]|` +
  `(?<![\\p{L}\\p{N}])(?:à|ủa|ấy|ơ)\\s+quên(?:\\s+mất)?(?![\\p{L}\\p{N}])|(?<=^\\s{0,3}${PAUSE}{1,9}\\s{0,3})chết(?:\\s+(?:rồi|cha|thật))?(?=\\s*${PAUSE})|` +
  "no(?:\\s*[,.…]|\\s+(?:wait|sorry|no)(?![\\p{L}\\p{N}]))|i\\s+meant?(?![\\p{L}\\p{N}])|scratch\\s+that|or\\s+rather|never\\s*mind|" +
  `(?<=${PAUSE}\\s*)(?:nope|actually|sorry|oops|correction|my\\s+(?:bad|mistake)|(?:hold|hang)\\s+on|wrong\\s+(?:one|project|repo|agent)|wait(?!\\s+(?:for|until|till)\\s)|` +
  "khoan(?:\\s+đã)?|xin\\s+lỗi|(?:đổi|chuyển)\\s+(?:lại|sang|qua)|(?:sửa\\s+lại|đúng\\s+hơn)\\s+là)(?![\\p{L}\\p{N}])|" +
  `(?:(?<=${PAUSE}\\s*)|à\\s+(?:mà\\s+)?)thôi(?![\\p{L}\\p{N}])|` +
  `(?:(?<=(?:^|${PAUSE})\\s*)|(?:à|ủa|ấy)\\s+)(?:(?:tôi|tớ|mình|tui|em|anh|chị)\\s+)?(?:nói\\s+)?nhầm(?:\\s+rồi)?(?![\\p{L}\\p{N}])|ý\\s+(?:tôi|tớ|mình|tui|em|anh|chị)\\s+là)`);

/** “À quên, nhớ viết test” adds something as often as it corrects, so these correct only with nothing but another name after them. */
export const MAY_ADD = `(?:\\p{L}+\\s+)?${typedEitherWay("(?:quên|chết)")}(?![\\p{L}\\p{N}])`;

const EDGE = "(?:^|[\\s,;:.!?…—–-])";
const PLACE = typedEitherWay("(?: (?:vào|tới|đến|ở|bên|trong|trên|in|on|the|project|dự án|repo|repository|kho))*");

/** Ends in a correction, with no more after it than leads to a name: “…, à không, giao Codex”, “no wait, fix it in Borealis”. */
const CORRECTED = new RegExp(`${EDGE}${CORRECTION}[\\s,.…—–-]*(?:(?:wait|no|make (?:it|that))[\\s,.…]*)?(?:${typedEitherWay(
  "thôi|hãy|để|giao|nhờ|bảo|cho|gọi|dùng|sửa|làm|xem|chuyển|ở|bên|trong|trên|qua|sang|của|là|dự án|project|repo|repository|kho|" +
  "have|ask|let|get|use|give it to|hand it to|fix|do|work|it|in|on|for|to|the")} ){0,4}$`, "u");
/** Says the whole request again after a correction that came right behind the name: “à không, sửa login ở Borealis”. */
const SAID_AGAIN = new RegExp(`^[\\s,;:.…—–-]*(?!${MAY_ADD})${CORRECTION}(?<again>[^.!?;\\n]*)\\s${typedEitherWay("ở|bên|trong|của|in|on|for|project|dự án|repo|repository")}\\s$`, "u");
/** With one of these the second name joins the first, or is not where the work goes. */
const JOINS = new RegExp(`(?<![\\p{L}\\p{N}])${typedEitherWay(
  "thêm|cả|cũng|và|với|rồi|lẫn|cùng|also|too|and|both|plus|then|đừng|chớ|không|not|don['’]?t|never|or|hay|hoặc")}(?![\\p{L}\\p{N}])`, "u");
const JOINED_AFTER = /^\s*(?:nữa|nua|too|also|as well)(?![\p{L}\p{N}])/u;
/**
 * “À quên, Borealis cũng lỗi” adds Borealis. After a real correction “cũng” only says that the second one will do: “Claude,
 * à không, Codex cũng làm được”.
 */
const MAY_HAVE_ADDED = new RegExp(`(?<!\\p{L})${typedEitherWay("(?:quên|chết)")}(?![\\p{L}\\p{N}])(?:[\\s,;:.…—–-]|${typedEitherWay("mất|rồi|cha|thật|ở|bên|trong|sửa")})*$`, "u");
const ALSO_AFTER = /^\s*(?:cũng|cung)(?! (?:\p{L}+ )?(?:được|duoc|ok|ổn|on|xong)(?![\p{L}\p{N}]))(?![\p{L}\p{N}])/u;
/** “No” at the start of a message answers Clark as often as it corrects the message before. */
const ANSWERS = /\n\s*(?:không|khong|no)[\s,.…]*(?:\p{L}+ ){0,2}$/u;
const NOTHING_ELSE_SAID = /^\s*(?:(?:nhé|nha|cơ|mà|đi|ạ|nhe|co|ma|di|a|please)\s*)?[.!…]*\s*(?:\n|$)/u;

/** Says of the person's own words that they were the wrong ones: “ý em là”, “mình nói nhầm”, “make it”. */
const MEANT = new RegExp(`^(?:make (?:it|that)|${typedEitherWay(
  "(?:(?:à|ủa|ấy|không|xin lỗi) )*(?:ý (?:tôi|tớ|mình|tui|em|anh|chị)(?: nói)? là|(?:(?:tôi|tớ|mình|tui|em|anh|chị) )?(?:nói )?nhầm(?: rồi)?)")})$`, "u");
const SLIP = new RegExp(`(?:^| )(?:mean|meant|sorry|actually|rather|oops|nope|mistake|my bad|(?:hold|hang) on|never ?mind|scratch that|${typedEitherWay("nhầm|lộn|khoan")})(?: |$)`, "u");
/** Whether somewhere in these words the person says that they misspoke. What was wrong is not always clear from them. */
export const saysSlip = (words: readonly string[]): boolean => SLIP.test(words.join(" "));

/**
 * “Nút này không làm gì”: with a part of an app before it in the clause, this tells what is broken. It is a request with a
 * word for one in between: “trang này nhớ không làm gì ở Atlas”, “trang chủ mình không làm gì”, but not “nút của mình”.
 */
export const APP_PART = "(?:(?:cái|các|mấy|những) )?(?:nút|phím|menu|form|link|trang|màn hình|lệnh|hàm|bấm|nhấn)" +
  "(?: (?!(?:và|nhưng|(?<!ghi )nhớ|hãy|xin|vui lòng|tạm thời|tuyệt đối|nhất định|thôi) |(?<!của )(?:tôi|tớ|tui|mình|em|anh|chị|bạn) không làm gì(?: |$))[^\\s,;:.!?…—–]+){0,5}";
const THING_BEFORE = `(?<!(?:^|${PAUSE}\\s*)${APP_PART} (?=không làm gì ))`;
/** “Trang login không làm gì ở Atlas nhé” asks for it too. */
const NOTHING_THERE = new RegExp(typedEitherWay(`không làm gì${PLACE} $`), "u");
const ASKS_FOR_IT = /^ (?:nhé|nha|nghe|nhe)(?![\p{L}\p{N}])/u;
/** Not this one, or no work there. What is said to be broken (“the buttons don't work in Atlas”) is not ruled out. */
const RULED_OUT = [
  `${EDGE}(?<!why )not(?: (?:the|project|repo|repository))* $`,
  `(?:^|${PAUSE}\\s*|(?:it['’]s|it is|that['’]s|but|and) )not${PLACE} $`,
  `${EDGE}(?:(?<!(?:^|[^\\p{L}])(?:à|a|ừ|ủa) )không phải(?: là)?|instead of|rather than|thay vì|thay cho)(?: (?:sửa|làm))?${PLACE} $`,
  `${EDGE}(?:đừng|chớ|(?<!(?:^|[^\\p{L}])(?:à|a|ừ|ủa|sao(?: mà)?) )${THING_BEFORE}không)(?: (?:nên|cần|muốn|được))? (?:sửa|làm|đụng|chạm|động|dùng)(?: (?:gì|việc))?${PLACE} $`,
  `(?:^|${PAUSE}\\s*|(?:but|and|please) )(?:don['’]?t|do not|never|stop) (?:(?:touch|us|edit|chang|fix|start|work)(?:e|ing)?(?: (?:anything|it))?|mak(?:e|ing) (?:any )?changes)${PLACE} $`,
  `${EDGE}(?:except|(?:anything|everything|all) but|trừ|ngoại trừ)(?: for)?${PLACE} $`,
  `(?:^|${PAUSE}\\s*|(?:but|and|please|nhưng|mà|thì) )(?:skip|forget|ignore|leave|bỏ(?: qua)?|khỏi(?: (?:sửa|làm|đụng))?|khoan (?:sửa|làm|đụng))${PLACE} $`,
].map((words) => new RegExp(typedEitherWay(words), "u"));
/** Right between two names, what was said of the first holds for the second: “không cần Claude hay Codex”. */
const LIKEWISE = new RegExp(`^ ${typedEitherWay("(?:hay|hoặc|và|với|lẫn|or|nor|and)")} $`, "u");
/** Said of all the names in a list, and not only of the last: “Claude, Codex đều không cần”, but not “giao Claude, Codex không cần”. */
const OF_ALL = /^ (?:đều|deu|are)/u;
const LISTED = /^ ?, $/u;
/** The name itself was ruled out, and not only something of it: “đừng đụng Atlas nữa”, but not “don't touch Atlas's tests”. */
const NOTHING_OF_IT = /^\s*(?:$|[,;:.!?…—–\n]|(?:nữa|mà|nhé|nha|đi|ra|nua|ma|nhe|di|alone|now|for now|any ?more|at all|but|instead)(?![\p{L}\p{N}]))/u;

/**
 * What the words between two names do to them: take the first back, rule the second out, or leave open which.
 *
 * “dev, không phải main” rules main out. “main, à không phải, dev” takes main back: `paused` is that comma, and without
 * it nobody can tell which of the two it is.
 */
export function correctionIn(between: readonly string[], paused: boolean): "takes-back" | "rules-out" | "either" | undefined {
  const said = between.join(" ");
  if (!paused && /(?:^| )(?:không phải(?: là)?|khong phai(?: la)?)$/u.test(said)) return /^(?:không|khong|chứ|chu) /u.test(said) ? "rules-out" : "either";
  if (MEANT.test(said)) return "takes-back";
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
  if (JOINED_AFTER.test(after) || (ALSO_AFTER.test(after) && MAY_HAVE_ADDED.test(between)) || (ANSWERS.test(between) && !NOTHING_ELSE_SAID.test(after))) return undefined;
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
 * are never read as a correction. `alsoRulesOut` is what else rules a name out, right before it or right after.
 */
export function whatStands<T>(said: string, mentions: readonly Said<T>[], alsoRulesOut?: { before: RegExp; after: RegExp }): { named: Set<T>; unclear: Set<T> } {
  const kept = new Set(mentions);
  const unclear = new Set<Said<T>>();
  const ruledOut = new Set<Said<T>>();
  const drop = (name: T, until: number): void => {
    for (const one of mentions.slice(0, until)) if (one.name === name) kept.delete(one);
  };
  mentions.forEach((mention, index) => {
    const before = mentions[index - 1];
    const between = said.slice(before?.to ?? 0, mention.from);
    const after = said.slice(mention.to);
    if (before !== undefined && ruledOut.has(before) && LIKEWISE.test(between)) ruledOut.add(mention);
    if (alsoRulesOut?.before.test(between) === true || RULED_OUT.some((words) => words.test(between)) ||
        (ASKS_FOR_IT.test(after) && NOTHING_THERE.test(between))) {
      ruledOut.add(mention);
      if (NOTHING_OF_IT.test(after)) drop(mention.name, index);
    }
    const dismissed = alsoRulesOut?.after.exec(after);
    if (dismissed) {
      ruledOut.add(mention);
      drop(mention.name, index);
      if (before !== undefined && (LIKEWISE.test(between) || (OF_ALL.test(dismissed[0]) && LISTED.test(between)))) drop(before.name, index);
    }
    if (ruledOut.has(mention)) kept.delete(mention);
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
  "(?:(?:dự án|project|repo|repository) (?<marked>[\\p{L}\\p{N}][^\\s,;:.!?…]*(?: [^\\s,;:.!?…]+){0,2})|(?!(?:nhé|nha|đi|vậy|nhe|di|vay|please|thanks|that|this|it|now|asap)(?![\\p{L}\\p{N}]))(?<bare>[\\p{L}\\p{N}][\\p{L}\\p{M}\\p{N}_-]*))" +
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
