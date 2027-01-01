import { callsOff, choosePlaces, countFromEnds, foldForNumbers, foldRecallText, readPlaces, readRegionRef, sayNumbers, splitExceptions, splitTurnVerb, withoutNumberMarks, type AppIntent, type TurnLens, type TurnVerb } from "@clarkcant/contracts";

import { comparedPair, putRight, twoDigits } from "./put-right.ts";

/**
 * What is said while there are numbers on the screen.
 *
 * "3 tới 8 trừ số 6", "thêm số 9", "bỏ số 4", "hoàn tác" and "thôi" are about the choice, and change nothing but that.
 * "Xóa số 2" and "so sánh 2 với 7" name things by their numbers: those go on as things that were pointed at, through the
 * same checks as "cái này", and never as an action of their own.
 *
 * A number nobody drew, one said twice and one whose thing is gone or has changed are each refused with the numbers there
 * are. No part of a sentence is carried out in place of the whole.
 */
export type LensTurn =
  | { kind: "say"; say: string }
  | { kind: "intent"; intent: AppIntent }
  | { kind: "things"; verb: TurnVerb | null; numbers: number[] };

/** "3-8" is a range though its dash is not a word, and "the third one" has no number one in it. */
const ranged = (text: string): string =>
  comparedPair(text).replace(/(\d)\s*[-–—]\s*(?=\d)/g, "$1 to ").replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth) ones?\b/gi, "$1");

const UNDO = /^(?:hoan tac|hoan tac lua chon|quay lai lua chon truoc|tra lai nhu cu|undo|undo that|undo it|undo the selection|undo the choice|back to the previous choice)$/;
const NOTHING = /^(?:bo chon|bo chon het|bo chon tat ca|bo het|khong chon gi|chon lai tu dau|clear|clear it|clear the selection|clear the choice|deselect|deselect all|deselect everything|unselect all|unselect everything|select nothing|choose nothing|start over)$/;
const TAKE = /^(?:(?:lay ra|lay|giu lai|giu|danh dau|to sang|chon|(?:toi |minh |tui )?(?:muon|can)|cho (?:toi|minh|tui)|la|lai|take|keep|highlight|mark|use|dung|just|only|chi|grab|get|give me|i want|i need|i d like|i ll take|con(?= so )) )+/;
const ADD = /^(?:lay them|chon them|them ca|them|va ca|va|ca|cho them|cho|add|also|plus|and) (.+)$/;
const ADDED = /(?: (?:nua|vao|too|as well))+$/;
/** Said of the choice whatever else the word can mean. */
const DROP = /^(?:bo chon|bo bot|bo qua|bo|bot|tru ra|tru di|tru|khong lay|khong can|khong chon|dung lay|dung chon|loai|drop|except|except for|without|minus|not|deselect|unselect|exclude|leave out|take out|skip|don t (?:take|choose|select)|take(?= .+ out$)) (.+)$/;
const DROPPED = /(?: (?:ra|di|nua|khoi lua chon|from the choice|from the selection|out|any ?more))+$/;
/** "Trừ số 4 ra, còn lại lấy hết": what is said of the others is what leaving one out already means. */
const THE_OTHERS = /(?: (?:thi|va))? (?:con lai|the rest|the others)(?: (?:thi|la))?(?: (?:lay|giu|chon))?(?: (?:het|tat ca))?$/;
/** "Thay số 4 bằng số 5", "swap 4 for 5": one number taken for another in what is chosen. */
const SWAPPED = /^(?:thay|doi|chuyen|replace|change|swap|switch) (.+) (?:bang|thanh|sang|qua|with|for|to|by) (.+)$/;
/** Also words for taking something off the canvas. They are about the choice only while more than these is chosen. */
const EITHER = new Set(["go", "go bo", "remove", "take away"]);

/** The numbers themselves, and not what they are on: "xóa hết các số", "delete all the numbers". */
const THE_NUMBERS = /^(?:(?:tat ca|toan bo|het|all|of|every|cac|nhung|may|con|the|these|those) )*(?:so|number|numbers)(?: (?:nay|do|kia|ay))?$/;
const PUT_AWAY = /^(?:tat|an|cat|dep|dong|clear|hide|turn off|put away) (.+)$/;

/** Verbs after which a bare number is one of these: "so sánh 2 với 7". */
const TALK = ["so sanh", "doi chieu", "tom tat", "giai thich", "phan tich", "doc", "dich", "noi ve", "ke ve", "khac nhau giua", "compare", "contrast", "summarize", "summarise", "explain", "describe", "analyze", "analyse", "translate", "read", "tell me about", "difference between", "differences between"].map((verb) => verb.split(" "));
const MARK = new Set(["so", "muc", "number", "numbers", "item", "items"]);
/** "Doanh số 3 tháng" has no number three in it, and "issue số 3" is the number of something that is not on the screen. */
const NOT_A_MARK = new Set([
  "doanh", "tham", "ham", "chi", "ti", "ty", "he", "ma", "dan", "mot", "diem", "da", "thong", "tong", "hang", "phone", "serial",
  "bai", "ban", "buoc", "cau", "chuong", "cong", "dieu", "don", "ghe", "khoan", "lop", "nha", "phong", "tap", "trang", "tuyen", "xe",
  "account", "bug", "chapter", "episode", "flight", "gate", "house", "invoice", "issue", "order", "page", "pr", "question", "request", "room", "step", "ticket", "track", "version",
]);
const AFTER = /^(?:nghin|ngan|trieu|ty|ti|dong|do|thang|nam|tuan|ngay|gio|phut|giay|phan|lan|cai|tam|buc|nay|kia|ay|percent|days?|weeks?|months?|years?|hours?|minutes?|dollars?|times|ones?|things?|of)$/;
const DOCUMENT = "(?:(?:the|this|that|our|my|your|an?|ban|cai|file|tep|cuon|quyen) ){0,2}(?:hop dong|tai lieu|van ban|bao cao|nghi dinh|thong tu|luat|quy dinh|quy che|dieu le|dieu khoan|bien ban|phu luc|hoa don|de xuat|ke hoach|chinh sach|noi quy|sach|giao trinh|huong dan|pdf|readme|email|contract|agreement|document|report|policy|proposal|plan|spec|invoice|appendix|law|book|paper|article|guide|manual|handbook|letter|terms)";
/** "Mục 3 của hợp đồng", "item 3 in the contract": the number is one of the document's own and not of the screen. */
const IN_A_DOCUMENT = new RegExp(`^(?:cua (?!(?:canvas|man hinh|bang|danh sach|toi|minh|tui|may|nhung|cac|cai)(?: |$))|(?:o )?(?:trong|in|inside|from|under) ${DOCUMENT}(?: |$))`);
/** The same said the other way round: "trong hợp đồng, mục 3", "theo hợp đồng thì mục 3". */
const UNDER_A_DOCUMENT = new RegExp(`(?:^| )(?:trong|theo|o|in|from|under) ${DOCUMENT}(?: (?:nay|do|kia|ay|thi|co|what|does|is|says?|the)){0,3}$`);
/** "Thêm" is more and "chung" is common, so these are read as they are written. "Chúng tôi" is us. */
const THEM = /(?:^| )(?:chúng(?! (?:tôi|ta|mình|tui|tớ|em|con|cháu)(?: |$))|cả hai|them|both)(?: |$)/;
const THEM_UNMARKED = /(?:^| )(?:chung(?! (?:toi|ta|minh|tui|to|em|con|chau|cu)(?: |$))|ca hai|them|both)(?: |$)/;
const ONLY_THEM = /^(?:chung|chung no|them|both|ca hai)$/;
/** Whether what was chosen is spoken of: "so sánh chúng", "compare them", "gửi cả hai cho Nam". */
function speaksOfThem(text: string): boolean {
  const words = text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
  return (words === foldRecallText(text) ? THEM_UNMARKED : THEM).test(words);
}

/** "Ô 5" is number five while the numbers are on squares. At any other time a square is somebody else's. */
const SQUARE = /(?<![\p{L}\p{N}\p{M}])(?:ô|o|cells?|squares?|box|boxes)\s+(?:số\s+|so\s+|thứ\s+|thu\s+|numbers?\s+)?(?=(?:\d|một|hai|ba|bốn|năm|sáu|bảy|bẩy|tám|chín|mot|bon|nam|sau|bay|tam|chin|one|two|three|four|five|six|seven|eight|nine)(?![\p{L}\p{M}]))/giu;
/** "Ô thứ tư", "the fifth square": which of the squares, by its place in them. */
const NTH_VI = /(?<![\p{L}\p{N}\p{M}])(?:ô|o)\s+(?:thứ|thu)\s+(?:(nhất|nhat)|(nhì|nhi)|(tư))(?![\p{L}\p{M}])/giu;
const NTH_EN = /\b(?:(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|(\d{1,2})(?:st|nd|rd|th))\s+(?:cells?|squares?|box|boxes)\b/gi;
const numberSquares = (text: string): string =>
  text.normalize("NFC")
    .replace(NTH_VI, (_, first?: string, second?: string) => `số ${first !== undefined ? "1" : second !== undefined ? "2" : "4"}`)
    .replace(NTH_EN, (_, word?: string, digits?: string) => `number ${word ?? digits ?? ""}`)
    // A mark put into "o thu nam" would make the rest read as written with marks, where "nam" is no five.
    .replace(SQUARE, (square) => (/\sthu\s/i.test(square) ? "so " : "số "));
const onSquares = (lens: TurnLens): boolean => lens.entries.every((entry) => readRegionRef(entry.ref) !== undefined);

/** "Chia ô số 5", "divide number 5 into squares": the one thing a grid is asked for. */
const DIVIDE = /^(?:chia (?:thanh )?o|chia luoi|ke o|ke luoi|put a grid (?:on|over)|(?:divide|split)(?= .+ into (?:squares|a grid)$)) (.+?)(?: (?:ra|ra di|into squares|into a grid))?$|^chia (.+?) (?:thanh|ra) (?:cac |nhieu |9 |chin )?o$/;

/** Whether a sentence could be about numbers at all, for when it is not known yet whether there are any. */
export function mayNameNumbers(text: string): boolean {
  const folded = foldForNumbers(numberSquares(text));
  if (folded.split(" ").some((word) => readPlaces(word) !== undefined) || UNDO.test(foldRecallText(text)) || countFromEnds(folded, []) !== folded) return true;
  // "Gom lại" and "delete them" are about what was chosen by number, when something was.
  const { verb, rest } = splitTurnVerb(text);
  return verb !== null && (rest === "" || ONLY_THEM.test(rest));
}

/** Said straight before a number, these mean anything but that one. */
const LEFT_OUT = /(?: |^)(?:ngoai tru|tru ra|tru|khong tinh|khong ke|khong lay|except|except for|excluding|without|minus|but|but not|apart from|other than)$/;
/** Whether a number starts at a word, with or without a word for number before it. */
const namesNumber = (words: readonly string[], at: number): boolean => readPlaces(words[at] ?? "") !== undefined || (MARK.has(words[at] ?? "") && readPlaces(words[at + 1] ?? "") !== undefined);
const COUNTED_FROM_AN_END = /(?:^| )(?:first|last|dau|dau tien|cuoi|cuoi cung)(?: \S+)?$/;
/** What may follow such a count when it is of the numbers. "The first two chapters" are chapters. */
const GOES_ON = /^(?:ve|cho|theo|voi|bang|thanh|gium|giup|nhe|di|va|roi|about|in|into|for|to|with|and|by|then|please)$/;

/** Words that say which numbers, and the word after them. */
interface Numbered {
  said: string;
  end: number;
}

/** "All but number 4" from `at` on, up to the last word that still says which. */
function allButWithin(words: readonly string[], at: number): Numbered | undefined {
  for (let end = Math.min(words.length, at + 30); end > at; end -= 1) {
    const said = words.slice(at, end).join(" ");
    const { everything, wanted, unwanted } = splitExceptions(said);
    if (!everything || wanted !== "" || unwanted === "" || withoutNumberMarks(said).startsWith("tru ")) continue;
    const read = choosePlaces(said, []);
    if (!read.ok && read.why !== "not-numbers") return { said, end };
  }
  return undefined;
}

/** Each place in a sentence that names numbers: "mở số 3 rồi xóa số 2" asks for two things, each with its own. */
function numbersWithin(folded: string): string[] {
  const words = folded.split(" ");
  const found: string[] = [];
  for (let at = 0; ; ) {
    const next = numbersFrom(words, at);
    if (next === undefined) return found;
    found.push(next.said);
    at = next.end;
  }
}

/** The first words from `from` on that only name numbers, and nothing for "2 ảnh" or "số 3 tháng". */
function numbersFrom(words: readonly string[], from: number): Numbered | undefined {
  for (let at = from; at < words.length; at += 1) {
    const allBut = allButWithin(words, at);
    if (allBut !== undefined) return allBut;
    // "Gửi bảng giá trừ số 4": what it is left out of has no numbers, and the one number said is the one that is not meant.
    if (at > 0 && namesNumber(words, at) && LEFT_OUT.test(withoutNumberMarks(words.slice(0, at).join(" ")))) return undefined;
    const marked = MARK.has(words[at] ?? "") && !NOT_A_MARK.has(words[at - 1] ?? "");
    const told = !marked && TALK.some((verb) => at >= verb.length && verb.every((word, offset) => words[at - verb.length + offset] === word));
    if ((!marked && !told) || UNDER_A_DOCUMENT.test(withoutNumberMarks(words.slice(Math.max(0, at - 8), at).join(" ")))) continue;
    for (let end = Math.min(words.length, at + 30); end > at; end -= 1) {
      const said = words.slice(at, end).join(" ");
      const read = choosePlaces(said, []);
      if (read.ok || read.why === "not-numbers") continue;
      const several = read.why === "repeated" || read.places.length > 1;
      const next = withoutNumberMarks(words[end] ?? "");
      if (next !== "" && COUNTED_FROM_AN_END.test(withoutNumberMarks(said)) && !GOES_ON.test(next)) break;
      if (AFTER.test(next) || (told && end < words.length && !several) || IN_A_DOCUMENT.test(withoutNumberMarks(words.slice(end, end + 6).join(" ")))) break;
      return { said, end };
    }
  }
  return undefined;
}

/**
 * "Xóa hết" and "delete them all" with some of them chosen: exactly those, less any that are left out by number. Nothing
 * when none is chosen, and nothing when what is left out is not one of them, since everything there is was meant then.
 */
function allChosen(words: string, chosen: readonly number[]): number[] | undefined {
  const { wanted, everything, unwanted } = splitExceptions(words.replace(/^(?:them|these|those|chung no|chung) /, ""));
  if (chosen.length === 0 || !everything || !/^(?:of )?(?:|them|these|those|chung no|chung)$/.test(wanted)) return undefined;
  const without = unwanted === "" ? undefined : choosePlaces(unwanted, chosen);
  if (without === undefined) return [...chosen];
  const left = without.ok ? chosen.filter((number) => !without.places.includes(number)) : [];
  return left.length === 0 ? undefined : left;
}

export function readLensTurn(sentence: string, lens: TurnLens, locale: "vi" | "en"): LensTurn | undefined {
  if (sentence.length > 600) return undefined;
  if (callsOff(sentence)) return { kind: "intent", intent: { kind: "lens.close" } };
  const said = putRight(sentence);
  const turn = readPutRight(said, lens, locale);
  const chooses = turn?.kind === "things" || (turn?.kind === "intent" && turn.intent.kind === "lens.choose");
  const digits = chooses ? twoDigits(said) : undefined;
  return digits !== undefined && lens.entries.some((entry) => entry.number === digits.one) ? { kind: "say", say: refusals(lens, locale).either(digits.one, digits.two) } : turn;
}

function readPutRight(sentence: string, lens: TurnLens, locale: "vi" | "en"): LensTurn | undefined {
  const squares = onSquares(lens);
  const text = squares ? numberSquares(sentence) : sentence;
  const { verb, said, rest } = splitTurnVerb(ranged(text));
  const whole = `${said} ${rest}`.trim();
  if (UNDO.test(whole)) return lens.undoable ? { kind: "intent", intent: { kind: "lens.undo" } } : undefined;
  const choose = (numbers: Iterable<number>): LensTurn => ({ kind: "intent", intent: { kind: "lens.choose", lensId: lens.lensId, lensNumbers: [...new Set(numbers)].sort((a, b) => a - b) } });
  if (NOTHING.test(whole)) return choose([]);

  if (THE_NUMBERS.test(verb === "remove" ? rest : (PUT_AWAY.exec(whole)?.[1] ?? ""))) return { kind: "intent", intent: { kind: "lens.close" } };

  const say = refusals(lens, locale);
  const standing = new Set(lens.entries.filter((entry) => entry.stands).map((entry) => entry.number));
  /** Exactly these numbers, a refusal that says why not, or nothing when the words are not numbers. */
  const read = (words: string): { numbers: number[] } | { say: string } | undefined => {
    const choice = choosePlaces(words, lens.entries.map((entry) => entry.number));
    if (!choice.ok) return choice.why === "not-numbers" ? undefined : { say: choice.why === "unknown" ? say.unknown(choice.places) : say.repeated(choice.places) };
    const gone = choice.places.filter((number) => !standing.has(number));
    // "Tất cả" is all there are now. A number that was said is that number and no other.
    if (gone.length > 0 && !splitExceptions(words).everything) return { say: say.gone(gone) };
    const numbers = choice.places.filter((number) => standing.has(number));
    return numbers.length === 0 ? { say: say.none } : { numbers };
  };
  const about = (words: string, then: (numbers: number[]) => LensTurn): LensTurn | undefined => {
    const found = read(words);
    if (found === undefined) return undefined;
    return "say" in found ? { kind: "say", say: found.say } : then(found.numbers);
  };
  // A square is divided by choosing it: that is what the next, smaller ones come from.
  const nearer = squares ? /^(?:chia|divide|split) (.+?)(?: (?:ra|into squares|thanh o))?$/.exec(foldForNumbers(text))?.[1] : undefined;
  const chosenOnes = nearer === undefined ? undefined : about(nearer, choose);
  if (chosenOnes !== undefined) return chosenOnes;
  const divided = DIVIDE.exec(foldForNumbers(text));
  const divides = divided === null ? undefined : about(divided[1] ?? divided[2] ?? "", (numbers) => (numbers.length === 1 ? { kind: "intent", intent: { kind: "lens.divide", lensId: lens.lensId, lensNumbers: numbers } } : { kind: "say", say: say.one }));
  if (divides !== undefined) return divides;
  const without = (numbers: readonly number[]): LensTurn => choose((lens.chosen.length > 0 ? lens.chosen : [...standing]).filter((number) => !numbers.includes(number)));

  const swap = lens.chosen.length > 0 && verb === null ? SWAPPED.exec(whole) : null;
  const old = swap === null ? undefined : read(swap[1] ?? "");
  const fresh = swap === null ? undefined : read(swap[2] ?? "");
  if (old !== undefined && fresh !== undefined && "numbers" in old && old.numbers.every((number) => lens.chosen.includes(number))) {
    return "say" in fresh ? { kind: "say", say: fresh.say } : choose([...lens.chosen.filter((number) => !old.numbers.includes(number)), ...fresh.numbers]);
  }

  const dropped = DROP.exec(whole.replace(THE_OTHERS, ""))?.[1]?.replace(DROPPED, "");
  // "Bỏ cái cuối cùng": the last of what is chosen, once something is.
  const drops = dropped === undefined ? undefined : about(lens.chosen.length > 0 ? countFromEnds(dropped, lens.chosen) : dropped, without);
  if (drops !== undefined) return drops;
  if (verb === null || verb === "select") {
    const added = ADD.exec(rest)?.[1]?.replace(ADDED, "");
    const adds = added === undefined ? undefined : about(added, (numbers) => choose([...lens.chosen, ...numbers]));
    if (adds !== undefined) return adds;
    const chosen = about(rest.replace(TAKE, "").replace(ADDED, ""), (numbers) => choose(ADDED.test(rest) ? [...lens.chosen, ...numbers] : numbers));
    if (chosen !== undefined) return chosen;
  } else {
    // "Gom lại", "delete them": what is chosen is what it is done to. "Bỏ đi" could be about the choice itself, so it needs a name.
    const only = rest.replace(DROPPED, "");
    const bare = only === "" && (verb === "group" || verb === "remove") && !EITHER.has(said) && said !== "bo";
    if (lens.chosen.length > 0 && (bare || (ONLY_THEM.test(only) && speaksOfThem(text)))) {
      return about(lens.chosen.join(" "), (numbers) => ({ kind: "things", verb, numbers }));
    }
    const all = allChosen(rest.replace(DROPPED, ""), lens.chosen);
    if (all !== undefined && !/ (?:canvas|man hinh|screen)(?: |$)/.test(foldRecallText(text))) return about(all.join(" "), (numbers) => ({ kind: "things", verb, numbers }));
    const things = about(only, (numbers) =>
      EITHER.has(said) && numbers.length < lens.chosen.length && numbers.every((number) => lens.chosen.includes(number)) ? without(numbers) : { kind: "things", verb, numbers },
    );
    if (things !== undefined) return things;
  }
  const mentioned = numbersWithin(foldForNumbers(ranged(text))).flatMap((words) => read(words) ?? []);
  const refusal = mentioned.find((each) => "say" in each);
  if (refusal !== undefined) return { kind: "say", say: refusal.say };
  if (mentioned.length > 0) return { kind: "things", verb: null, numbers: [...new Set(mentioned.flatMap((each) => ("numbers" in each ? each.numbers : [])))] };
  // "So sánh chúng", with a choice made: they are what was chosen, as "mấy cái này" would be.
  if (lens.chosen.length > 0 && speaksOfThem(text)) return about(lens.chosen.join(" "), (numbers) => ({ kind: "things", verb: null, numbers }));
  return undefined;
}

/** Why numbers whose things have gone or changed since the sentence began are not used. */
export const numbersGone = (lens: TurnLens, numbers: number[], locale: "vi" | "en"): string =>
  refusals({ ...lens, entries: lens.entries.map((entry) => (numbers.includes(entry.number) ? { ...entry, stands: false } : entry)) }, locale).gone(numbers);

function refusals(lens: TurnLens, locale: "vi" | "en"): { unknown: (numbers: number[]) => string; repeated: (numbers: number[]) => string; gone: (numbers: number[]) => string; either: (one: number, two: [number, number]) => string; none: string; one: string } {
  const there = sayNumbers(lens.entries.filter((entry) => entry.stands).map((entry) => entry.number), locale);
  if (locale === "en") {
    const available = there === "" ? "None of the numbers stands any more. Say “number everything” for new ones." : `The numbers there are: ${there}.`;
    return {
      unknown: (numbers) => `There is no number ${sayNumbers(numbers, "en")}, so I have not chosen anything. ${available}`,
      repeated: (numbers) => `You said ${sayNumbers(numbers, "en")} twice, so I have not chosen anything. ${available}`,
      gone: (numbers) => `Number ${sayNumbers(numbers, "en")} no longer points at what it did, so I have not done anything. ${there === "" ? available : `${available} Say “number everything again” for new ones.`}`,
      either: (one, [first, second]) => `Do you mean number ${one}, or numbers ${first} and ${second}? I have not chosen anything.`,
      one: `I can divide one thing at a time, so I have not divided anything. ${available}`,
      none: `That leaves no number to choose. ${available}`,
    };
  }
  const available = there === "" ? "Không còn số nào đúng nữa. Bạn nói “đánh số lại” để tui đánh số mới nhé." : `Đang có số ${there}.`;
  return {
    unknown: (numbers) => `Không có số ${sayNumbers(numbers, "vi")} nên tui chưa chọn gì. ${available}`,
    repeated: (numbers) => `Bạn nói số ${sayNumbers(numbers, "vi")} hai lần nên tui chưa chọn gì. ${available}`,
    gone: (numbers) => `Số ${sayNumbers(numbers, "vi")} không còn chỉ đúng mục lúc đầu nữa nên tui chưa làm gì. ${there === "" ? available : `${available} Bạn nói “đánh số lại” nếu muốn số mới nhé.`}`,
    either: (one, [first, second]) => `Bạn muốn nói số ${one}, hay số ${first} và số ${second}? Tui chưa chọn gì.`,
    one: `Mỗi lần tui chỉ chia ô được một mục nên tui chưa chia gì. ${available}`,
    none: `Như vậy thì không còn số nào để chọn. ${available}`,
  };
}
