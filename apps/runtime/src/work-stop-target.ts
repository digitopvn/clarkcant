import type { ReferenceBlock, TurnOrigin } from "@clarkcant/contracts";

import { eitherWay } from "./coding-agents/corrections.ts";
import { CODING_AGENTS } from "./coding-agents/discovery.ts";
import { withOwnNames } from "./coding-agents/heard-names.ts";
import { nodeWork, type WorkView } from "./work-supervisor.ts";

export function cancellableWork(conversationId: string) {
  return nodeWork().list({ conversationId }).filter((work) => work.kind !== "terminal");
}

// “Dừng lại” on its own stops the reply. Never interpret “lại” as a job title.
const STOP_REQUEST = /^(?:(?:please|hãy|vui lòng)\s+)?(?:stop|cancel|abort|terminate|dừng(?!\s+lại[.!?…。]*$)|hủy|huỷ|ngừng)\s+(.+)$/iu;

export function isWorkStopRequest(text: string): boolean {
  return STOP_REQUEST.test(text.trim().normalize());
}

/** The other ways a person says an agent's name: “agy” is Antigravity. */
const spokenFor = (agent: string): readonly string[] => CODING_AGENTS.find(({ displayName }) => displayName === agent)?.spokenNames ?? [];

/** “Claude” is Claude Code, and so is its whole name. */
function callsAgent(agent: string | undefined, said: string): boolean {
  const name = agent?.toLowerCase();
  const words = withOwnNames(CODING_AGENTS, said);
  return name !== undefined && (name === words || name.startsWith(`${words} `) || spokenFor(agent ?? "").includes(words));
}

/** Every name of an agent as one pattern, the longest first. */
function namedBy(agent: string): string {
  const name = agent.toLowerCase();
  return [...new Set([name, name.split(" ")[0] ?? name, ...spokenFor(agent)])].sort((one, other) => other.length - one.length).join("|");
}

const STOPS = eitherWay(["stop", "cancel", "abort", "terminate", "kill", "halt", "dừng", "ngừng", "ngưng", "hủy", "huỷ", "tắt"]);
/** What a person says around a stop without adding anything to it. Any other word can change what is meant. */
const AROUND_A_STOP = eitherWay([
  "the", "that", "this", "s", "one", "run", "job", "task", "session", "work", "agent", "now", "please", "right", "away", "for", "me", "just", "hey", "ok", "okay",
  "can", "could", "would", "will", "you", "tell", "ask", "to", "it", "clark", "ơi", "ê", "này", "kia", "đó", "ấy", "con", "cái", "thằng", "em", "anh", "bạn", "việc",
  "lượt", "chạy", "đang", "phiên", "của", "lại", "luôn", "ngay", "đi", "nhé", "nhá", "nha", "nào", "thôi", "giúp", "giùm", "hộ", "với", "cho", "tôi", "tui", "mình",
  "hãy", "làm", "ơn", "vui", "lòng", "bảo", "kêu", "nói", "được", "ạ",
]);

/** Words that tell an agent something. Without a stop among them, they are about its work and not an answer. */
const TELLS = eitherWay(["tell", "ask", "to", "can", "could", "would", "will", "cho", "hãy", "bảo", "kêu", "nói"]);
/** Said right after its name, this lets an agent go on: “dừng lại cho Codex chạy” stops the other one. */
const GOES_ON = "\\s+(?:(?:to|can|could|will|would)\\s+(?:run|work)|(?:(?:hãy|hay|được|duoc)\\s+)?(?:chạy|chay|làm(?!\\s+ơn)|lam(?!\\s+on)))(?![\\p{L}\\p{N}])";

/**
 * The one agent at work that a person's words are about, when they are a stop, in whatever order (“bảo Codex dừng lại”,
 * “dung codex lai”, “tell Codex to stop”), or only its name, which is how someone answers when asked which one.
 */
function agentMeant(jobs: readonly WorkView[], text: string, needsStop = false): string | undefined {
  // “Dừng Codex được không?” asks for it; every other “không” says not to.
  const said = withOwnNames(CODING_AGENTS, text).trim().replace(/ (?:được|duoc|đc|dc) (?:không|khong|ko|hông|hong)\s*[?.!]*$/u, "");
  const whole = (agent: string): string => `(?<![\\p{L}\\p{N}])(?:${namedBy(agent)})(?![\\p{L}\\p{N}])`;
  const agents = [...new Set(jobs.flatMap(({ agent }) => agent ?? []))].filter((agent) => new RegExp(whole(agent), "u").test(said));
  const [agent, another] = agents;
  if (agent === undefined || another !== undefined) return undefined;
  if (new RegExp(`(?:${namedBy(agent)})${GOES_ON}`, "u").test(said)) return undefined;
  const its = new Set(agent.toLowerCase().split(" "));
  const rest = (said.replace(new RegExp(whole(agent), "gu"), " ").match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((word) => !its.has(word));
  // Without its marks “dung” is as often “dùng” or “đừng”, and only “lai” tells.
  const stops = rest.filter((word) => STOPS.has(word) && (word !== "dung" || rest.includes("lai")));
  if (rest.some((word) => !stops.includes(word) && !AROUND_A_STOP.has(word))) return undefined;
  return stops.length === 1 || (stops.length === 0 && !needsStop && !rest.some((word) => TELLS.has(word))) ? agent : undefined;
}

/** What a stop was asked for, without the words of courtesy after it. */
export const stopSubject = (text: string): string | undefined => STOP_REQUEST.exec(text.trim().normalize().replace(/[.!?]+$/u, "").trim())?.[1]
  ?.replace(/(?:,? (?:please|lại|giúp tôi|giúp mình|giúp tui|đi|nhé))+$/iu, "").trim();

/**
 * The job a spoken answer names: after the word “name”, a title, whose spelling and punctuation are kept although a
 * recognizer can punctuate the cue, or an agent that is at work, by itself or asked for again as in “stop Codex”.
 */
export function spokenWorkName(text: string): string | undefined {
  const words = text.trim().normalize();
  const title = /^(?:name|tên)(?:[:,]\s*|\s+)(\S.*)$/iu.exec(words)?.[1];
  if (title !== undefined) return title;
  const said = (stopSubject(words) ?? words).replace(/[.!?]+$/u, "").replace(/^(?:the|con|cái|việc của|của)\s+/iu, "").replace(/(?:’s|'s)?\s+(?:one|run|job)$/iu, "");
  return nodeWork().list().some(({ agent }) => callsAgent(agent, said)) ? said : agentMeant(nodeWork().list(), words);
}

/** The one job in this conversation that such an answer means, or none when it could be more than one. */
export function workNamed(conversationId: string, spoken: string): WorkView | undefined {
  const plain = spoken.replace(/[.!?]$/u, "");
  const jobs = cancellableWork(conversationId);
  const titled = jobs.filter(({ title }) => [spoken, plain].includes(title.normalize()));
  const found = titled.length > 0 ? titled : jobs.filter(({ agent }) => callsAgent(agent, plain));
  return found.length === 1 ? found[0] : undefined;
}

/** The runs a stop names by their agent: “stop Claude”, when Claude Code has more than one here. */
export function agentRunsToStop(conversationId: string, text: string): WorkView[] {
  const jobs = cancellableWork(conversationId);
  const subject = stopSubject(text);
  const named = subject === undefined ? [] : jobs.filter(({ agent }) => callsAgent(agent, subject));
  if (named.length > 0) return named;
  const meant = agentMeant(jobs, text, true);
  return jobs.filter(({ agent }) => agent !== undefined && agent === meant);
}

/** Capture only the live identities at speech onset, before recognition and the answer queue. */
export function workRevision(conversationId: string | undefined): string {
  return JSON.stringify(conversationId ? cancellableWork(conversationId).map(
    ({ kind, workId, startedAt }) => [kind, workId, startedAt],
  ) : []);
}

/**
 * A tool call can identify a job, but cannot choose it. Bind an explicit name or a single
 * project-independent work reference before the turn waits, then check the same live run
 * immediately before dispatch. A retry, second call or steer cannot reuse this selection.
 */
export function workStopTarget(
  input: { conversationId: string; text: string; origin?: TurnOrigin; attached?: true; userMessageId?: string },
  references?: (conversationId: string, messageId: string) => readonly ReferenceBlock[],
) {
  if (input.origin !== "person") return;
  const words = input.text.trim().normalize().replace(/[.!?]+$/u, "").trim();
  const request = STOP_REQUEST.exec(words);
  const jobs = cancellableWork(input.conversationId);
  const meant = input.attached ? undefined : agentMeant(jobs, input.text);
  if (!request && meant === undefined) return;
  const subject = (request?.[1] ?? "").replace(/,? (?:please|giúp tôi|giúp mình|giúp tui|đi|nhé)$/iu, "").trim();
  const blocks = input.attached && input.userMessageId ? references?.(input.conversationId, input.userMessageId) : undefined;
  const ref = blocks?.length === 1 ? blocks[0]?.reference : undefined;
  const name = subject.replace(/^(?:the )?(?:job|task|command|process|one about|công việc|việc|tác vụ|lệnh)\s+/iu, "");
  const matches = jobs.filter((job) => {
    if (input.attached) {
      return ref?.kind === "background-work" && job.workId === ref.workId && job.title === ref.label &&
        subject === "@" + ref.label.normalize();
    }
    if (meant !== undefined) return job.agent === meant;
    if (name.startsWith("@") || /^(?:this|that|it|job|task|one|việc|đó|nó|này)$/iu.test(name)) return false;
    const title = job.title.normalize();
    // “Stop Codex” names the run that agent has. Two runs of one agent match twice, and the person is asked which.
    return job.workId === name || title === subject || title === name || callsAgent(job.agent, name.replace(/\s+lại$/iu, ""));
  });
  const job = matches[0];
  if (matches.length !== 1 || !job) return;
  let available = true;
  return {
    revoke() { available = false; },
    take(id: unknown) {
      if (!available || id !== job.workId) return false;
      available = false;
      const current = cancellableWork(input.conversationId).filter((item) => item.workId === id);
      return current.length === 1 && current[0]?.kind === job.kind &&
        current[0].startedAt === job.startedAt && current[0].title === job.title;
    },
  };
}
