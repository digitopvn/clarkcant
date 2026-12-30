import { typedEitherWay } from "./corrections.ts";
import type { CodingAgentAdapter } from "./protocol.ts";

/**
 * An agent's name as a transcript writes it. Speech recognition knows no “Claude Code” in a Vietnamese sentence and
 * spells the sound, or puts a word it knows there: “cờ lốt”, “cô đéc”, “Cloud Code”. Those stand for the agent only
 * where the sentence gives it work or waits for it. “Trang Cloud Code” and “deploy lên cloud” are about something else.
 */

/** Words as names are compared: lower case, one space between them, and none of the hyphens a recognizer puts in. */
export const plainWords = (words: string): string => words.normalize("NFKC").toLowerCase().replace(/[\s_-]+/gu, " ");

export const WORD_EDGE = { before: "(?<![\\p{L}\\p{N}])", after: "(?![\\p{L}\\p{N}])" } as const;

/** Matches nowhere: for an agent no transcript spelling is known for. */
const NOTHING = { sound: "(?!)", word: "(?!)" } as const;

/** What a transcript writes for this agent. The group `word` is there when it is also a word that means something else. */
export const heard = ({ heardAs = NOTHING }: Pick<CodingAgentAdapter, "heardAs">, before: string, after: string): RegExp =>
  new RegExp(`${before}(?:${heardAs.sound}|(?<word>${heardAs.word}))${after}`, "gu");

const GIVES = "giao(?: (?:luôn|tiếp|lại))?(?: (?:việc|nó|vụ|cái|phần)(?: (?:này|đó|kia))?)?(?: (?:cho|qua))?|nhờ|bảo|kêu|ask|tell|(?<!(?:i|we|you|they|to|already|still) )have|let";
const LEADS_TO_IT = `${GIVES}|gọi|để|cho|dùng|hỏi|đợi|chờ|khi(?: nào)?|sau khi|thì|rồi|và|cả|lẫn|với|hay|hoặc|thôi|khỏi|không cần|chưa cần|không phải|` +
  "get|use|call|once|when|after|until|(?:give|hand|pass) (?:it|this|that)(?: (?:over|on))? to|and|or|then|both|not|without";
const CALLED = "(?: (?:con|thằng|anh|chị|em|bạn|ông|cái|agent|the))?";
const NEW_START = "(?:^|[,;:.!?…\\n] ?)(?:(?:à|ừ|ok|okay|vậy|rồi|thôi|này|hey|please|không|no|nhầm|sorry|actually)[, ]+)*";
const led = (words: string): RegExp => new RegExp(`(?:(?:^|[\\s,;:.!?…(])${typedEitherWay(`(?:${words})`)}${typedEitherWay(CALLED)}|${NEW_START}${typedEitherWay(CALLED)}) ?$`, "u");
const LED_TO = led(LEADS_TO_IT);
const GIVEN_TO = led(GIVES);

const HELPERS = "(?:,? (?:to|please|hãy|đi|giúp|hộ|giùm|(?:giúp|hộ|giùm|cho) (?:tôi|mình|tui|tớ|em|anh)|tiếp tục|has|is|will|can|should|and|đã|cũng|cứ|sẽ|also))*";
const DOES = "làm|sửa|viết|rà|xem|kiểm|review|đọc|thêm|chạy|tiếp|xong|hoàn (?:thành|tất)|thử|tìm|tạo|xoá|xóa|đổi|refactor|nối|nhận|lo|dừng|" +
  "fix|write|check|add|read|go|do|does|done|finish(?:ed|es)?|make|look|find|update|change|build|test|implement|carry|continue|take|work|stop";
const WORKS = new RegExp(`^${typedEitherWay(HELPERS)} ${typedEitherWay(`(?:${DOES})`)}(?![\\p{L}\\p{N}])`, "u");
/** Nothing follows that would make the name part of another one, such as “Cloud Code extension”. */
const ENDS = new RegExp(`^ ?(?:$|[,;:.!?…\\n]|${typedEitherWay("(?:đi|nhé|nha|nào|ạ|và|với|hay|hoặc|rồi|đâu|nữa|and|or|then|please|now|instead|for (?:it|this|that))")}(?![\\p{L}\\p{N}]))`, "u");

/** Whether the words around such a spelling ask for the agent. A word of its own needs both: work given to it, and that work. */
export function isAskedFor(before: string, after: string, word: boolean): boolean {
  if (word) return GIVEN_TO.test(before) && WORKS.test(after);
  return LED_TO.test(before) && (WORKS.test(after) || ENDS.test(after));
}

/** The same words with the agent's own name in place of what was heard, for a sentence that is already about one at work. */
export function withOwnNames(agents: readonly Pick<CodingAgentAdapter, "displayName" | "heardAs">[], said: string): string {
  return agents.reduce((words, agent) => words.replace(heard(agent, WORD_EDGE.before + "(?:", ")" + WORD_EDGE.after), agent.displayName.toLowerCase()), plainWords(said));
}
