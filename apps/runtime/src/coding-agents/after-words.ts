import { typedEitherWay } from "./corrections.ts";
import { agentMentions } from "./discovery.ts";
import type { CodingAgentAdapter } from "./protocol.ts";

/**
 * “Khi Claude xong thì Codex rà lại”, “have Claude write the tests once Codex is done”: a person who says this wants the
 * second agent to wait. The call says so with the id of the work to wait for. This reads the same out of the person's
 * own words, so that a call that leaves it out does not start both at once.
 */

const WHEN = typedEitherWay("(?:(?:ngay )?(?:sau )?khi(?: nào)?|chờ(?: cho)?|đợi(?: cho)?|lúc(?: nào)?|bao giờ|as soon as|once|when|whenever|after|until|till)");
const DONE = `(?:${typedEitherWay("(?:xong|hoàn thành|hoàn tất|kết thúc)(?: (?:xuôi|hết|việc))?")}|(?:done|finish(?:ed|es)?|complete[sd]?|ready)(?! (?:is|was|button|page|screen|state)(?![\\p{L}\\p{N}])))`;
/** “Claude xong chưa” asks how it stands. */
const NOT_ASKED = typedEitherWay("(?! (?:chưa|không|ko|hả|à)(?![\\p{L}\\p{N}]))");
const EDGE = "(?<![\\p{L}\\p{N}])";
const CLAUSES = [
  new RegExp(`${EDGE}${WHEN}(?<who>(?: [^,;:.!?…]{0,80}?)?) ${DONE}(?![\\p{L}\\p{N}])${NOT_ASKED}`, "gu"),
  // “Claude xong thì …”, and “…, xong thì …” of the one just named.
  new RegExp(`(?<=^|[,;:.!?…] ?)(?<who>[^,;:.!?…]{0,80}?)(?:^|(?<=[,;:.!?… ]))${typedEitherWay("(?:xong|hoàn thành|hoàn tất)(?: rồi| việc)?")} ${typedEitherWay("thì")}(?![\\p{L}\\p{N}])`, "gu"),
];
/** Nobody is named in it, and it is still about the agent just named: “khi nó xong”, “once it is done”, “sửa xong thì”. */
const JUST_NAMED = new RegExp(`^ ?(?:${typedEitherWay("(?:nó|việc đó|việc này|vụ đó|cái đó|bạn ấy|đã|làm|sửa|viết|chạy|rà|review|mọi thứ|xong|hết)")}|it|that|this|he|she|they|they['’]?re|it['’]s|that['’]s|is|are|has|gets|all)?(?: (?:${typedEitherWay("(?:đã|làm|sửa|viết|chạy|rà|review)")}|is|are|has|gets|all))* ?$`, "u");
const SENTENCE_END = /[.!?…;]/gu;

export interface AfterWords<T> {
  /** Whose work comes first. Left out when the words only say “it”. */
  first?: T;
  /** The same message gives the first one its work, so that work may not be there yet. */
  givesFirst: boolean;
}

/** What these words have `agent` wait for, when they do. */
export function waitsInWords<T extends { adapter: CodingAgentAdapter }>(agents: readonly T[], words: string, agent: T): AfterWords<T> | undefined {
  const { said, mentions } = agentMentions(agents, words);
  for (const clause of CLAUSES.flatMap((one) => [...said.matchAll(one)])) {
    const who = clause.groups?.["who"] ?? "";
    const from = clause.index;
    const to = from + clause[0].length;
    const ends = [...said.matchAll(SENTENCE_END)].map(({ index }) => index);
    const sentence = { from: ends.findLast((at) => at < from) ?? 0, to: ends.find((at) => at >= to) ?? said.length };
    const inside = mentions.filter((one) => one.from >= from && one.to <= to);
    const before = mentions.filter((one) => one.to <= from);
    const after = mentions.find((one) => one.from >= to && one.to <= sentence.to);
    if (new Set(inside.map(({ name }) => name)).size > 1 || (inside.length === 0 && !JUST_NAMED.test(who))) continue;
    const first = inside[0]?.name ?? before.at(-1)?.name;
    // The one that waits is said after the clause, or before it: “nhờ Codex rà lại khi Claude xong”.
    const waits = after?.name ?? (inside.length === 0 ? undefined : before.findLast((one) => one.from >= sentence.from && one.name !== first)?.name);
    if (waits !== agent) continue;
    const givesFirst = before.some(({ name }) => name === first);
    // One agent's two pieces of work in one message cannot be told apart here.
    if (first === agent && givesFirst) continue;
    return { ...(first === undefined ? {} : { first }), givesFirst };
  }
  return undefined;
}
