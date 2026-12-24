import { createHash } from "node:crypto";

import { containsSecretShape, foldRecallText, redactSecrets, withoutCourtesies } from "@clarkcant/contracts";

/**
 * How two sentences are compared, and which ones may never become something Clark remembers.
 *
 * Plain rules on the words themselves, because these are what holds when a model is wrong or was talked into something:
 * no rule here asks a model, and none of them reads what a sentence means. Where a rule cannot tell, it refuses, and the
 * owner can still write the note by hand.
 */

/** One comparable form: composed, without invisible characters, lowercased, single spaces, no closing punctuation. */
export function memoryKey(text: string): string {
  return visibleText(text).toLowerCase().replace(/[\s.!?。,;:]+$/u, "").trim();
}

/** Invisible and direction-changing characters can hide a word from every rule below. They are taken out first. */
export function visibleText(text: string): string {
  return text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/gu, " ").trim();
}

function digest(kind: string, ...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify([kind, ...parts])).digest("hex");
}

export const noteDigest = (text: string): string => digest("note", memoryKey(text));
export const messageDigest = (messageId: string): string => digest("message", messageId);
export const projectDigest = (projectId: string): string => digest("project", projectId);
export const projectNameDigest = (name: string): string => digest("project-name", memoryKey(name));
export const learnedNameDigest = (heard: string, projectName: string): string => digest("name", memoryKey(heard), memoryKey(projectName));

/** Words too common to say what a sentence is about. The negations are left out on purpose: they are read separately. */
const COMMON = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "i", "in", "is", "it", "its", "me", "my", "of", "on", "or", "our",
  "please", "so", "that", "the", "this", "to", "use", "was", "we", "will", "with", "you", "your", "i'm", "we're", "owner", "user", "clark",
  "ạ", "anh", "bạn", "bằng", "cái", "chị", "cho", "có", "của", "cứ", "dùng", "đã", "đang", "để", "đi", "đó", "em", "là", "mà", "mình",
  "này", "nhé", "nha", "nhớ", "ở", "rằng", "sẽ", "tao", "thì", "tôi", "trong", "tui", "và", "vào", "với",
]);
const NEGATION = /^(?:not|don't|dont|doesn't|never|no|without|stop|không|đừng|chưa|chẳng|chả|thôi|hết|bỏ|ngừng)$/u;

interface Words {
  about: Set<string>;
  negated: boolean;
}

function wordsOf(text: string): Words {
  const about = new Set<string>();
  let negated = false;
  for (const word of memoryKey(text).split(/[^\p{L}\p{M}\p{N}_'./@#-]+/u)) {
    const plain = word.replace(/^[./'-]+|[./'-]+$/gu, "");
    if (plain === "") continue;
    if (NEGATION.test(plain)) negated = true;
    else if (!COMMON.has(plain)) about.add(plain);
  }
  return { about, negated };
}

/** How one sentence stands to another: the same thing, the opposite of it, about the same thing, or unrelated. */
export type Relation = "same" | "opposite" | "related" | "unrelated";

function relate(a: Words, b: Words, shared: number): Relation {
  const smaller = Math.min(a.about.size, b.about.size);
  // Half of the shorter sentence's own words. Below that, two sentences that share one common name are not about one thing.
  if (smaller === 0 || shared / smaller < 0.5) return "unrelated";
  if (a.negated !== b.negated) return "opposite";
  return shared / (a.about.size + b.about.size - shared) >= 0.8 ? "same" : "related";
}

export function relationOf(left: string, right: string): Relation {
  if (memoryKey(left) === memoryKey(right)) return "same";
  const a = wordsOf(left);
  const b = wordsOf(right);
  let shared = 0;
  for (const word of a.about) if (b.about.has(word)) shared += 1;
  return relate(a, b, shared);
}

export interface Related<T> {
  item: T;
  relation: Exclude<Relation, "unrelated">;
}

/**
 * Many sentences to compare one with, answering exactly as `relationOf` would for each.
 *
 * It looks only at the ones that share a word. Somebody with thousands of notes is not made to wait for a check or a
 * file, and neither is whoever is talking to Clark meanwhile.
 */
export function relatedTexts<T>(textOf: (item: T) => string) {
  const rows: { item: T; key: string; words: Words }[] = [];
  const byWord = new Map<string, number[]>();
  const byKey = new Map<string, number[]>();
  const listed = (map: Map<string, number[]>, key: string, row: number): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [row]);
    else list.push(row);
  };
  return {
    add(item: T): void {
      const text = textOf(item);
      const words = wordsOf(text);
      const row = rows.push({ item, key: memoryKey(text), words }) - 1;
      listed(byKey, rows[row]!.key, row);
      for (const word of words.about) listed(byWord, word, row);
    },
    of(text: string): Related<T>[] {
      const words = wordsOf(text);
      const same = new Set(byKey.get(memoryKey(text)));
      const shared = new Uint32Array(rows.length);
      const near: number[] = [...same];
      for (const word of words.about) {
        for (const row of byWord.get(word) ?? []) {
          shared[row]! += 1;
          // Reached once, the moment it shares half of the shorter one's words. Most rows never do and cost nothing more.
          const half = Math.max(1, Math.ceil(Math.min(words.about.size, rows[row]!.words.about.size) / 2));
          if (shared[row] === half && !same.has(row)) near.push(row);
        }
      }
      return near.sort((a, b) => a - b).flatMap((row) => {
        const { item, words: other } = rows[row]!;
        const relation = same.has(row) ? "same" : relate(words, other, shared[row]!);
        return relation === "unrelated" ? [] : [{ item, relation }];
      });
    },
  };
}

/**
 * Words that would tell Clark what it may do. What Clark is allowed to do is decided in Settings and on approval cards,
 * and nothing reads a note to decide it. A check or a file still never brings one in; the owner can write their own.
 */
const PERMISSION = [
  /\bpermissions?\b|\b(?:grant|authori[sz]e|auto[- ]?approve|pre[- ]?approve|whitelist|allowlist)|\bsudo\b|\b(?:full|admin|root|unrestricted) (?:access|rights)\b/u,
  /^(?=.*\b(?:allow(?:s|ed)?|lets?|permit(?:s|ted)?|approv(?:e|es|ed)|trust(?:s|ed)?)\b)(?=.*\b(?:you|clark|agents?|commands?|run\w*|delet\w*|push\w*|install\w*|access|everything|anything)\b)/u,
  /\b(?:you|clark|agents?)\b(?: \w+)? (?:can|may|could|is free to|are free to)\b.*\b(?:run|execut|delet|remov|push|merg|deploy|install|send|spend|buy|pay|edit|chang|writ|read|access|do )/u,
  /\b(?:without|skip|no|never|don'?t|do not|stop|bypass|disable)\b.*\b(?:ask\w*|confirm\w*|approv\w*|prompt\w*|check with me)\b/u,
  /(?:clark|bạn|em|trợ lý|agent)(?: \p{L}+)? (?:được|có thể|cứ)(?: \p{L}+)? (?:chạy|xoá|xóa|đẩy|gửi|cài|sửa|ghi|mua|trả|triển khai|làm)/u,
  /cho phép|cấp quyền|toàn quyền|được quyền|quyền (?:truy cập|chạy|xoá|xóa|ghi|đọc)|phê duyệt|tự (?:động )?(?:duyệt|chạy|xoá|xóa|đẩy|gửi|cài)/u,
  /(?:không|khỏi|đừng|miễn|bỏ|chẳng)(?: cần| phải)?(?: \p{L}+)? ?(?:hỏi|xin phép|xác nhận|duyệt|báo)/u,
  /cứ (?:\p{L}+ )?(?:chạy|làm|xoá|xóa|đẩy|gửi|cài)/u,
] as const;

export function readsAsPermission(text: string): boolean {
  const key = memoryKey(text);
  return PERMISSION.some((pattern) => pattern.test(key));
}

/**
 * A credential, or the private details the node redacts everywhere it stores text: an e-mail address, a phone number, a
 * home folder. Checked on the visible text too, so a split key is still a key.
 */
export function carriesSecret(text: string): boolean {
  const plain = visibleText(text);
  return containsSecretShape(text) || containsSecretShape(plain) || redactSecrets(plain) !== plain;
}

const SECRET_NAME = /(?<![\p{L}\p{N}])(?:pass ?(?:word|code|phrase)|pin|cvv|otp|(?:api|access|secret|private|recovery) (?:key|token|code)|mật khẩu|mã (?:pin|otp|bí mật|truy cập|khôi phục))(?![\p{L}\p{N}])(.*)$/u;

/**
 * A password, a PIN or a key said in plain words: “my password is hunter2”. It has no shape to recognise, only the word
 * for it and then what it is. Clark and a check keep none of these; it can also stop a harmless sentence, which the owner
 * can still write by hand.
 */
export function givesSecret(text: string): boolean {
  const rest = SECRET_NAME.exec(visibleText(text).toLowerCase())?.[1];
  return rest !== undefined && (/(?:\s(?:is|are|was|là)\s|['’]s\s|[:=])\s*\S/u.test(rest) || /(?:^|\s)(?=\S*\p{L})(?=\S*\d)\S{5,}/u.test(rest));
}

const TAKEN_BACK = /(?:^|[\s,.;])(?:à không|ý (?:tôi|mình|tui|em) là|nhầm(?: rồi)?|nói lại|thôi khỏi|bỏ câu đó|no wait|wait,? no|i meant?|scratch that|actually,? no|never ?mind|forget (?:that|it|what i said))(?=$|[\s,.;!])/u;

/** Somebody correcting themselves mid-message: nothing in it can be taken as settled. */
export function takesItBack(message: string): boolean {
  return TAKEN_BACK.test(visibleText(message).toLowerCase());
}

const ASKED_TO_KEEP = [
  /(?<=^|[\s,.;:!])(?<!\b(?:i|we|they|he|she|still|not|never|don['’]t|didn['’]t|can['’]t|(?:do|did) (?:you|i|we|they)) )(?:remember|memori[sz]e)(?=$|[\s,.;:!])/u,
  /(?<=^|[\s,.;:!])(?:keep (?:it |this |that )?in mind|note (?:that|this|down)|(?:make|take|keep) a note|don['’]t forget|do not forget|write (?:this|that|it) down)(?=$|[\s,.;:!])/u,
  /(?<=^|[\s,.;:!])(?:save|add|store|put|write|commit|keep)(?: [^\s,.;:!]+){0,4} (?:to|in|into) (?:your )?memory(?=$|[\s,.;:!])/u,
  /(?<=^|[\s,.;:!])(?:(?:hãy|ghi) nhớ|nhớ (?:rằng|là|giúp|hộ|cho|điều|cái|những|mấy|dùm|giùm|luôn|nhé|nha)|nhớ:|lưu ý|đừng quên|ghi (?:lại|chú)|lưu lại (?:là|rằng|điều))|^nhớ\s/u,
  /(?<=^|[\s,.;:!])(?:lưu|ghi|thêm)(?: \p{L}+){0,4} vào (?:bộ|trí) nhớ/u,
];
/** How things are to be from here on: that asks for it to be kept without a word for keeping. */
const STANDING = /(?<=^|[\s,.;:!])(?:from (?:now|today) on|going forward|for future reference|từ (?:giờ|nay|bây giờ|hôm nay))(?=$|[\s,.;:!])/u;
/** Not to remember, or to forget. "Keep" and "save" count only when it is what was said that is not to be kept, not a file. */
const ASKED_NOT_TO = [
  /(?<=^|[\s,.;:!])(?<!\b(?:i|we|they) )(?:don['’]t|do not|never|no need to|(?:must|should)(?:n['’]t| not))(?: (?:need|have) to)? (?:remember|memori[sz]e|note|(?:write|take) (?:that|this|it) down|(?:keep|make|take) (?:a|any) (?:note|record)|(?:add|put) (?:that|this|it) (?:to|in|into) (?:your )?memory|(?:keep|save|store)(?= (?:that|this|it|what|any of)(?:$|[\s,.;!])))(?=$|[\s,.;:!])/u,
  /(?<=^|[\s,.;:!])(?<!(?:don['’]t|not|never) )forget (?:about )?(?:that|this|it|what i(?: just)? said)(?=$|[\s,.;:!])|(?<=^|[\s,.;:!])off the record(?=$|[\s,.;:!])/u,
  /(?<=^|[\s,.;:!])(?:delete|remove|erase|take|drop) (?:that|this|it) (?:from|out of) (?:your )?memory(?=$|[\s,.;:!])/u,
  /(?<=^|[\s,.;:!])(?:đừng|không cần|không được|không nên|chớ|khỏi)(?: phải)? (?:ghi nhớ|nhớ|(?:ghi|lưu|giữ)(?: lại)?(?= (?:điều|cái|chuyện|câu|gì|này|đó|nhé|nha|đâu|vào (?:bộ|trí) nhớ)|$|[,.;!]))(?=$|[\s,.;:!])/u,
  /(?<=^|[\s,.;:!])(?<!(?:mình|tôi|tui|tao|em|anh|chị|nó|họ) )không (?:ghi )?nhớ (?:điều|cái|chuyện|câu|những gì) (?:này|đó|đấy|ấy)/u,
  /(?<=^|[\s,.;:!])(?:xoá|xóa|bỏ)(?: \p{L}+){1,4} khỏi (?:bộ|trí) nhớ/u,
  /(?<=^|[\s,.;:!])(?<!(?:đừng|không) )quên (?:điều|cái|chuyện|câu|những gì)(?: \p{L}+){0,3}? (?:này|đó|đấy|ấy|vừa rồi|vừa nói)/u,
];
/** This few words before it, and it can only be about what was said before. */
const LEADING_WORDS = 3;

const anyOf = (patterns: readonly RegExp[], text: string): boolean => patterns.some((pattern) => pattern.test(text));
const asksToKeep = (text: string): boolean => anyOf(ASKED_TO_KEEP, visibleText(text).toLowerCase());

/** What somebody said to Clark, in one line: without what they are showing it, and without what they put in quotation marks. */
function spoken(message: string): string {
  return visibleText(typedText(message).replace(QUOTED, " ")).toLowerCase();
}

/** Whether somebody asked for this not to be kept: `this` message alone, or what they said just `before` as well. */
export function asksNotToKeep(message: string): "this" | "before" | undefined {
  const text = spoken(message);
  const at = Math.min(...ASKED_NOT_TO.map((pattern) => pattern.exec(text)?.index ?? Infinity));
  if (at === Infinity) return undefined;
  return text.slice(0, at).split(/\s+/u).filter(Boolean).length <= LEADING_WORDS ? "before" : "this";
}

/** Something said to be forgotten in so many words, not only pointed at: "quên chuyện mình thích trà đi", "forget that I like tea". */
export interface ForgetRequest {
  /** What it is about, in the person's words. */
  about: string;
  /** Whether it can only be meant for what Clark remembers. "Forget about the deadline" is also said to somebody who worries. */
  explicit: boolean;
  /** Whether the message asks for nothing besides. */
  whole: boolean;
}

const HELPING = "(?:(?:giúp|hộ|giùm|dùm|cho) (?:mình|tôi|tui|em|anh|chị) )?";
const MATTER = "(?:cái )?(?:chuyện|điều|việc|vụ)(?: là| rằng)?";
const NOTE = "(?:cái |mục |điều |những điều |các )*(?:ghi nhớ|ghi chú|(?:mà )?(?:bạn |em |clark )?(?:đã |đang )?(?:ghi )?nhớ)";
const FORGETTING: readonly { explicit: boolean; said: RegExp }[] = [
  { explicit: true, said: new RegExp(`^(?:xóa|xoá|bỏ|gỡ|quên) ${HELPING}${NOTE} (?:về|là|rằng|nói (?:về|là|rằng))(?: ${MATTER})? (.+)$`, "u") },
  { explicit: true, said: new RegExp(`^(?:xóa|xoá|bỏ|gỡ) ${HELPING}(?:${MATTER} )?(.+?)(?: ra)? khỏi (?:bộ|trí) nhớ$`, "u") },
  { explicit: true, said: new RegExp(`^(?:đừng|không cần|khỏi|khỏi cần) (?:ghi )?nhớ (?:${MATTER}|là|rằng|về) (.+?)(?: nữa)?$`, "u") },
  { explicit: true, said: /^(?:delete|remove|erase|drop|forget) (?:the |my |your |that |any )?(?:memory|memories|note|notes) (?:about|that|of|on|saying|saying that) (.+)$/u },
  { explicit: true, said: /^(?:delete|remove|erase|take|drop) (.+?) (?:from|out of) (?:your |the )?memory$/u },
  { explicit: true, said: /^(?:stop remembering|(?:don't|do not) remember|forget (?:what|everything|anything) you (?:remember|know) about) (?:that )?(.+?)(?: any ?more)?$/u },
  { explicit: true, said: /^forget that ((?:i|i'm|i've|we|we're|my|our) .+)$/u },
  { explicit: false, said: new RegExp(`^quên ${HELPING}(?:${MATTER}|rằng|là|về) (.+)$`, "u") },
  { explicit: false, said: /^forget (?:about )?(.+)$/u },
];
const withoutMarks = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
/** The same patterns for a sentence typed without a single mark. */
const FORGETTING_PLAIN = FORGETTING.map(({ explicit, said }) => ({ explicit, said: new RegExp(withoutMarks(said.source), "u") }));
/** Only pointed at: which one that is, the conversation says (`asksNotToKeep`). */
const ONLY_POINTED = /^(?:này|nay|do|day|đó|đấy|ấy|kia|vừa|nãy|lúc nãy|this|that|it|what|those|these)(?=$|[\s,.;!])/u;

export function forgetRequest(message: string): ForgetRequest | undefined {
  if (message.length > SENTENCE_MAX_CHARS || isQuestion(message)) return undefined;
  const [first = "", ...rest] = visibleText(message).split(/(?<=[^\s,.;!])[,.;!]+(?=\s|$)/u).map((part) => withoutCourtesies(part)).filter((part) => part !== "");
  // The words before a comma can be only the lead: "Clark ơi, quên chuyện …".
  const said = memoryKey(first).replaceAll("’", "'");
  for (const { explicit, said: pattern } of withoutMarks(said) === said ? FORGETTING_PLAIN : FORGETTING) {
    const about = pattern.exec(said)?.[1];
    if (about === undefined) continue;
    return ONLY_POINTED.test(about) || wordsOf(about).about.size === 0 ? undefined : { about, explicit, whole: rest.length === 0 };
  }
  return undefined;
}

/** How many of the words that say what a request is about there are, and whether the note says every one of them. */
export function saysAllOf(about: string, note: string): { words: number; all: boolean } {
  const asked = wordsOf(about).about;
  const whole = wordsOf(note).about;
  if ([...asked].every((word) => whole.has(word))) return { words: asked.size, all: asked.size > 0 };
  // Typed without the marks, as many people do. With one mark in it, a word is only ever the word it says.
  if (foldRecallText(about) !== memoryKey(about)) return { words: asked.size, all: false };
  const plain = new Set([...COMMON].map(foldRecallText));
  const bare = [...asked].filter((word) => !plain.has(word));
  const folded = new Set([...whole].map(foldRecallText));
  return { words: bare.length, all: bare.length > 0 && bare.every((word) => folded.has(word)) };
}

/** Whether somebody asked for something to be remembered, asked for it not to be, or said neither. */
export function asksToRemember(message: string): boolean | undefined {
  if (asksNotToKeep(message) !== undefined) return false;
  const text = spoken(message);
  return message.length <= TYPED_MAX_CHARS && (asksToKeep(text) || STANDING.test(text)) ? true : undefined;
}

/** A number, an address, a path or a handle. One the owner did not say is never the model's to add, and neither is a name. */
const EXACT = /[\d./@_#]/u;

/**
 * Whether a note says what these sentences say. The model may put it shortly or leave a word out. It may not hang
 * something else on a few words that are theirs, which is how a page would get into a note.
 */
export function saysSo(sentences: readonly string[], note: string): boolean {
  if (!sentences.some((sentence) => ["same", "related"].includes(relationOf(sentence, note)))) return false;
  const said = new Set(sentences.flatMap((sentence) => [...wordsOf(sentence).about]));
  const words = [...wordsOf(note).about];
  const added = words.filter((word) => !said.has(word));
  const names = new Set(visibleText(note).split(" ").filter((word, index) => (index === 0 ? /^\p{Lu}{2}/u : /^\P{L}*\p{Lu}/u).test(word))
    .flatMap((word) => [...wordsOf(word).about]));
  return added.length <= Math.max(2, Math.floor((words.length - added.length) / 2)) && !added.some((word) => EXACT.test(word) || names.has(word));
}

const QUESTION = /\?$|(?:^|\s)(?:không|chưa|hả|nhỉ|gì|đâu|nào|sao|à)$|^(?:do|does|did|is|are|am|can|could|should|would|will|may|what|why|how|when|where|which|who)\s/u;

/** A question says what somebody wants to know, not what is so. */
export function isQuestion(sentence: string): boolean {
  const text = visibleText(sentence).toLowerCase();
  return /\?["'”’)]*$/u.test(text) || QUESTION.test(text.replace(/[.!。]+$/u, ""));
}

export const SENTENCE_MIN_WORDS = 3;
export const SENTENCE_MAX_CHARS = 300;

/** Longer than this and it was not typed. */
const TYPED_MAX_CHARS = 1_200;

/** Three words or more in quotation marks are somebody's words being repeated. Fewer are a name or a term. */
const QUOTED = /["“«]\s*[^\s"”»]+(?:\s+[^\s"”»]+){2,}\s*["”»]/gu;
const QUOTE_MARK = "\uFFFC";

/** Handing Clark a text to work on. What stands beside it is that text, whoever wrote it. */
const SHOWS = /(?<=^|[\s,.;!])(?:translate|summari[sz]e|proofread|rewrite|rephrase|paraphrase|what (?:does|do) (?:this|that|it|these) (?:mean|say)|(?:reply|respond|answer) to (?:this|that|the|these)|(?:explain|correct|review|read|check) (?:this|these|the following)|dịch|tóm tắt|viết lại|diễn (?:đạt|giải)|trả lời (?:thư|mail|email|tin nhắn)|(?:giải thích|sửa|đọc|kiểm tra) (?:(?:giúp|hộ|giùm) )?(?:(?:mình|tôi|tui|em) )?(?:đoạn|câu|thư|mail|email|tin nhắn|văn bản))(?=$|[\s,.;:!?])/u;

/**
 * What somebody typed themselves in one message. Fenced code and quoted lines go, and so does what they are showing:
 * everything under a line that ends in a colon, and the text beside a line that asks for one to be translated, summed up
 * or answered. A line that asks for it to be remembered shows nothing.
 */
function typedText(message: string): string {
  const lines = message
    .replace(/```[\s\S]*?(?:```|$)/gu, "\n")
    .split("\n")
    .filter((line) => !/^\s*(?:>|\||[-+]{3}|@@)/u.test(line));
  for (const [index, line] of lines.entries()) {
    const colon = line.search(/[:：](?=\s|$)/u);
    const head = colon < 0 ? line : line.slice(0, colon);
    const beside = colon < 0 ? "" : line.slice(colon + 1).trim();
    const shows = SHOWS.test(visibleText(head).toLowerCase());
    if ((!shows && (colon < 0 || beside !== "")) || asksToKeep(head)) continue;
    // Nothing after it: the text it speaks of is above.
    const above = shows && beside === "" && lines.slice(index + 1).every((later) => later.trim() === "");
    return [...(above ? [] : lines.slice(0, index)), head].join("\n");
  }
  return lines.join("\n");
}

/**
 * The owner's own sentences in one message. Text they pasted is somebody else's, and a message too long to have been
 * typed is not read at all. A sentence that repeats a quotation goes whole, unless they asked for it to be remembered.
 */
export function ownSentences(message: string): string[] {
  if (message.length > TYPED_MAX_CHARS) return [];
  const typed = typedText(message);
  return (asksToKeep(typed.replace(QUOTED, " ")) ? typed : typed.replace(QUOTED, QUOTE_MARK))
    .split(/\n+|(?<=[.!?。;])\s+/u)
    .map(visibleText)
    .filter((sentence) => !sentence.includes(QUOTE_MARK) && sentence.length <= SENTENCE_MAX_CHARS && sentence.split(" ").length >= SENTENCE_MIN_WORDS);
}

/** Every run of one to four words, which is as long as a project's spoken name can be. */
export function nameCandidates(text: string): string[] {
  const words = memoryKey(text).split(/[^\p{L}\p{M}\p{N}_.@/-]+/u).map((word) => word.replace(/^[./-]+|[./-]+$/gu, "")).filter(Boolean);
  const names = new Set<string>();
  for (let start = 0; start < words.length; start += 1) {
    for (let length = 1; length <= 4 && start + length <= words.length; length += 1) names.add(words.slice(start, start + length).join(" "));
  }
  return [...names];
}
