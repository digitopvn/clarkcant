import type { ReferenceBlock, TurnOrigin } from "@clarkcant/contracts";

import { nodeWork, type WorkView } from "./work-supervisor.ts";

export function cancellableWork(conversationId: string) {
  return nodeWork().list({ conversationId }).filter((work) => work.kind !== "terminal");
}

// “Dừng lại” on its own stops the reply. Never interpret “lại” as a job title.
const STOP_REQUEST = /^(?:(?:please|hãy|vui lòng)\s+)?(?:stop|cancel|abort|terminate|dừng(?!\s+lại[.!?…。]*$)|hủy|huỷ|ngừng)\s+(.+)$/iu;

export function isWorkStopRequest(text: string): boolean {
  return STOP_REQUEST.test(text.trim().normalize());
}

/** “Claude” is Claude Code, and so is its whole name. */
function callsAgent(agent: string | undefined, said: string): boolean {
  const name = agent?.toLowerCase();
  const words = said.toLowerCase();
  return name !== undefined && (name === words || name.startsWith(`${words} `));
}

/** What a stop was asked for, without the words of courtesy after it. */
export const stopSubject = (text: string): string | undefined => STOP_REQUEST.exec(text.trim().normalize().replace(/[.!?]+$/u, "").trim())?.[1]
  ?.replace(/(?:,? (?:please|lại|giúp tôi|giúp mình|đi|nhé))+$/iu, "").trim();

/**
 * The job a spoken answer names: after the word “name”, a title, whose spelling and punctuation are kept although a
 * recognizer can punctuate the cue, or an agent that is at work, by itself or asked for again as in “stop Codex”.
 */
export function spokenWorkName(text: string): string | undefined {
  const words = text.trim().normalize();
  const title = /^(?:name|tên)(?:[:,]\s*|\s+)(\S.*)$/iu.exec(words)?.[1];
  if (title !== undefined) return title;
  const said = (stopSubject(words) ?? words).replace(/[.!?]+$/u, "").replace(/^(?:the|con|cái|việc của|của)\s+/iu, "").replace(/(?:’s|'s)?\s+(?:one|run|job)$/iu, "");
  return nodeWork().list().some(({ agent }) => callsAgent(agent, said)) ? said : undefined;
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
  const subject = stopSubject(text);
  return subject === undefined ? [] : cancellableWork(conversationId).filter(({ agent }) => callsAgent(agent, subject));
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
  if (!request) return;
  const subject = request[1]!.replace(/,? (?:please|giúp tôi|giúp mình|đi|nhé)$/iu, "").trim();
  const jobs = cancellableWork(input.conversationId);
  const blocks = input.attached && input.userMessageId ? references?.(input.conversationId, input.userMessageId) : undefined;
  const ref = blocks?.length === 1 ? blocks[0]?.reference : undefined;
  const name = subject.replace(/^(?:the )?(?:job|task|command|process|one about|công việc|việc|tác vụ|lệnh)\s+/iu, "");
  const matches = jobs.filter((job) => {
    if (input.attached) {
      return ref?.kind === "background-work" && job.workId === ref.workId && job.title === ref.label &&
        subject === "@" + ref.label.normalize();
    }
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
