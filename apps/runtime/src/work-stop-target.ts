import type { ReferenceBlock, TurnOrigin } from "@clarkcant/contracts";

import { nodeWork } from "./work-supervisor.ts";

export function cancellableWork(conversationId: string) {
  return nodeWork().list({ conversationId }).filter((work) => work.kind !== "terminal");
}

// “Dừng lại” on its own stops the reply. Never interpret “lại” as a job title.
const STOP_REQUEST = /^(?:(?:please|hãy|vui lòng)\s+)?(?:stop|cancel|abort|terminate|dừng(?!\s+lại[.!?…。]*$)|hủy|huỷ|ngừng)\s+(.+)$/iu;

export function isWorkStopRequest(text: string): boolean {
  return STOP_REQUEST.test(text.trim().normalize());
}

/** A recognizer can punctuate the cue. Preserve the spelling and punctuation of the title itself. */
export function spokenWorkName(text: string): string | undefined {
  return /^(?:name|tên)(?:[:,]\s*|\s+)(\S.*)$/iu.exec(text.trim().normalize())?.[1];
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
    const agent = job.agent?.toLowerCase();
    const said = name.toLowerCase();
    return job.workId === name || title === subject || title === name || agent === said || agent?.startsWith(said + " ") === true;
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
