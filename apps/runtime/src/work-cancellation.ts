import { createHmac, randomBytes } from "node:crypto";

import { redactSecrets, type MessageBlock, type TurnOrigin } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";

import {
  answerQuestion, buildQuestionCard, cancelQuestion, pendingForConversation, WORK_QUESTION, type InteractionDeps,
} from "./interactions.ts";
import { redactLocalPaths } from "./model-turn.ts";
import type { NodeServices } from "./services.ts";
import { fitHead } from "./card-text.ts";
import { agentRunsToStop, cancellableWork, spokenWorkName, workNamed } from "./work-stop-target.ts";
import { nodeWork, type CancelOutcome, type WorkView } from "./work-supervisor.ts";

const plainWords = (text: string): string => text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/đ/gu, "d")
  .replace(/[,!?。.]+/gu, " ").replace(/\s+/gu, " ").trim();

/** “The second one”: a place in an order. */
const countsInOrder = (text: string): boolean =>
  /\b(?:first|second|third|fourth|last|other|thu (?:nhat|hai|ba|tu)|dau tien|cuoi cung|con lai)\b/u.test(plainWords(text));

// A model can supply a plausible work id. Only the person can resolve an unnamed cancellation.
export function asksWhichWork(text: string): boolean {
  const words = plainWords(text);
  // “The second one” counts in an order the person has not been shown yet, so it is asked about too.
  return /^(?:(?:can|could|would|will) you )?(?:please )?(?:cancel|stop|abort|kill|terminate) (?:(?:this|that|the|my|a|one|current|running|background|active|coding|first|second|third|fourth|last|other) )*(?:job|task|process|command|agent|run|worker|one|it|that|this)(?: for me)?(?: please)?$/u.test(words)
    || /^(?:(?:clark|ban|hay|lam on|vui long) )*(?:huy|dung|ngung|tat)(?: lai)?(?: giup (?:minh|toi|tui))? (?:cai |con )?(?:(?:cong )?viec|tac vu|tien trinh|lenh|job|task|agent|tac tu|no|cai do|(?<=(?:cai|con) )(?:thu (?:nhat|hai|ba|tu)|dau tien|cuoi cung|con lai))(?: nen)?(?: thu (?:nhat|hai|ba|tu)| dau tien| cuoi cung| con lai)?(?: dang chay)?(?: do| nay| kia| ay)?(?: lai)?(?: giup (?:minh|toi|tui))?(?: di| nhe| nhe di)?$/u.test(words);
}

type Host = Pick<NodeServices, "runtime" | "conductor">;

// Bind each option to the exact run in this process. A replay after restart must ask again.
const key = randomBytes(32);
function optionId(questionId: string, work: WorkView): string {
  return createHmac("sha256", key)
    .update(JSON.stringify([questionId, work.conversationId, work.kind, work.workId, work.startedAt, work.title]))
    .digest("base64url");
}

const clock = (en: boolean): Intl.DateTimeFormat => new Intl.DateTimeFormat(en ? "en-GB" : "vi-VN", { timeStyle: "medium", hourCycle: "h23" });

// Job titles can contain private text and command arguments. The reader only needs the
// number, work kind or agent, order and time. The owner can also dismiss the question.
function workPrompt(jobs: WorkView[], en: boolean): string {
  const names = en
    ? { background: "background job", command: "command", task: "task", job: "package job", terminal: "terminal" }
    : { background: "việc nền", command: "lệnh", task: "tác vụ", job: "việc của gói", terminal: "terminal" };
  const time = clock(en);
  const choices = jobs.map((job, index) => {
    const waiting = job.state === "queued" ? en ? "queued " : "đang chờ, " : "";
    return String(index + 1) + ", " + waiting + (job.agent ?? names[job.kind]) + ", " + time.format(new Date(job.startedAt));
  });
  return (en ? "Which job should I cancel? Newest first. " : "Bạn muốn hủy việc nào? Theo thứ tự từ mới đến cũ. ")
    + choices.join(". ") + (en ? ". Say a number, name followed by the exact title, or skip." : ". Hãy nói số, nói “tên” kèm tên đầy đủ, hoặc bỏ qua.");
}

export function workCancellationTurn(services: Host, conversationId: string, text: string): Pick<UserMessageInput, "resolveAccepted"> {
  // “Stop Claude” names one run, or, when Claude Code has two here, only those two.
  const agents = agentRunsToStop(conversationId, text).length > 1;
  if (!agents && !asksWhichWork(text)) return {};
  // With nothing at work, a place in an order is one in another list Clark has shown, such as the timers.
  if (!agents && countsInOrder(text) && cancellableWork(conversationId).length === 0) return {};
  return { resolveAccepted(message) {
    const jobs = agents ? agentRunsToStop(message.conversationId, text) : cancellableWork(message.conversationId);
    return askWhichWork(services, jobs, WORK_QUESTION + message.messageId) ?? { text: english(services)
      ? "There are no active jobs to cancel in this conversation."
      : "Cuộc trò chuyện này không có việc nào đang chạy hoặc chờ." };
  } };
}

/**
 * A stop that names nothing, when no reply is being written but this conversation's work goes on. It may have meant
 * that work, so nothing is stopped and the person is asked. Undefined when there is nothing it could have meant.
 */
export function bareStopQuestion(services: Host, conversationId: string): { messageId: string; say: string; blocks: MessageBlock[] } | undefined {
  const messageId = services.conductor.newId("msg");
  const asked = askWhichWork(services, cancellableWork(conversationId), WORK_QUESTION + messageId);
  // Too many to list is still work that goes on, and never “nothing to stop”.
  return asked && {
    messageId, say: asked.text,
    blocks: [{ type: "text", format: "plain", content: asked.text, streaming: false }, ...(asked.question === undefined ? [] : [asked.question])],
  };
}

/** The same question, when a model asked for a stop and the person's words name no one job. Undefined while one of them is being asked. */
export function whichWorkQuestion(services: Host, deps: InteractionDeps): { text: string; question?: Record<string, unknown> } | undefined {
  if (pendingForConversation(deps).some(({ questionId }) => questionId.startsWith(WORK_QUESTION))) return undefined;
  return askWhichWork(services, cancellableWork(deps.conversationId), WORK_QUESTION + services.conductor.newId("msg"));
}

const english = (services: Host): boolean => services.conductor.locale?.(services.runtime.identity.ownerPrincipalId) === "en";

function askWhichWork(services: Host, jobs: WorkView[], questionId: string): Awaited<ReturnType<NonNullable<UserMessageInput["resolveAccepted"]>>> | undefined {
  if (!jobs.length) return undefined;
  const en = english(services);
  const unclear = { text: en
    ? "Please name the exact job. No stop was requested."
    : "Hãy nêu tên chính xác của việc cần hủy. Chưa gửi yêu cầu dừng." };
  if (jobs.length > 8) return unclear;
  const prompt = workPrompt(jobs, en);
  // Two agents are often given the same words, so an agent's name comes first.
  const named = jobs.map((job) => redactSecrets(redactLocalPaths((job.agent ? `${job.agent} · ` : "") + job.title)).replace(/\s+/gu, " ").trim());
  const short = named.map((title) => fitHead(title, 197));
  if (short.some((title) => !title)) return unclear;
  // Two that read the same are told apart by when they began, as the question says it.
  const titles = short.map((title, index) => {
    const began = ` · ${clock(en).format(new Date(jobs[index]!.startedAt))}`;
    return short.filter((other) => other === title).length === 1 ? title : fitHead(named[index]!, 197 - began.length) + began;
  });
  const options = jobs.map((job, index) => ({
    id: optionId(questionId, job), label: String(index + 1) + ". " + titles[index]!,
  }));
  const built = buildQuestionCard(services.conductor, {
    kind: "single-choice", question: prompt, options, voicePrompt: prompt,
  });
  return built.ok ? { text: prompt, question: { ...built.card, questionId } } : unclear;
}

/** Only a complete, unique title or an agent's name can identify a job on the original card without a screen. */
export function spokenWorkOption(conversationId: string, questionId: string, text: string): string[] {
  const spoken = spokenWorkName(text);
  const job = spoken === undefined ? undefined : workNamed(conversationId, spoken);
  return job === undefined ? [] : [optionId(questionId, job)];
}

/** A selection is consumed before signalling the process, so competing answers cannot both take effect. */
export function answerWorkQuestion(
  services: Host, deps: InteractionDeps, input: {
    questionId: string; principal: { principalId: string; nodeId: string }; origin?: TurnOrigin;
    optionIds?: unknown; text?: unknown; confirmed?: unknown; viaVoice?: boolean;
  },
) {
  const en = deps.language?.() === "en";
  const { questionId, principal, optionIds } = input;
  const { ownerPrincipalId, nodeId } = services.runtime.identity;
  const invalid = { ok: false as const, code: "INVALID_ANSWER", message: en
    ? "Select one job yourself." : "Hãy tự chọn đúng một việc." };
  if (input.origin !== "person" || principal.principalId !== ownerPrincipalId || principal.nodeId !== nodeId ||
      !Array.isArray(optionIds) || input.text !== undefined || input.confirmed !== undefined) return invalid;
  // A spoken title can resolve to no option after the last original run ends.
  if (optionIds.length !== 1 && !(input.viaVoice && optionIds.length === 0)) return invalid;
  const question = pendingForConversation(deps).find((q) => q.questionId === questionId);
  if (!question) return { ok: false as const, code: "QUESTION_CLOSED", message: en
    ? "This question is closed." : "Câu hỏi này đã đóng." };
  const live = cancellableWork(deps.conversationId).map((job) => ({ id: optionId(questionId, job), job }));
  if (!live.some(({ id }) => question.options.some((option) => option.id === id))) {
    const message = en
      ? "None of the jobs on that list are still available. No stop was requested."
      : "Không còn việc nào trong danh sách đó để hủy. Chưa gửi yêu cầu dừng.";
    cancelQuestion(deps, questionId, message);
    return { ok: false as const, code: "QUESTION_CLOSED", message };
  }
  const choice = question.options.find((option) => option.id === optionIds[0]);
  if (!choice) return invalid;
  const matches = live.filter(({ id }) => id === choice.id).map(({ job }) => job);
  const selected = matches[0];
  if (matches.length !== 1 || !selected) {
    const message = en
      ? "That job is no longer available. No stop was requested. Ask again to refresh the list."
      : "Việc đã chọn không còn khả dụng. Chưa gửi yêu cầu dừng. Hãy hỏi lại để cập nhật danh sách.";
    cancelQuestion(deps, questionId, message);
    return { ok: false as const, code: "QUESTION_CLOSED", message };
  }
  const answer = answerQuestion(deps, questionId, { optionIds, viaVoice: input.viaVoice === true });
  if (!answer.ok) return answer;
  const outcome = nodeWork().cancel(selected.workId);
  const note = statusText(outcome, en, selected.agent);
  deps.append({ at: deps.now(), blocks: [{ type: "text", format: "plain", content: note, streaming: false }] });
  return { ok: true as const, note };
}

/** Two agents can be at work side by side, so the one that was chosen is named. */
function statusText(outcome: CancelOutcome, en: boolean, agent?: string): string {
  switch (outcome) {
    case "requested": return en ? `Stop requested${agent ? ` for ${agent}` : ""}. Waiting for the job to end.` : `Đã yêu cầu dừng${agent ? ` ${agent}` : ""}. Đang chờ việc kết thúc.`;
    case "stopped": return en ? `${agent ?? "The selected job"} stopped.` : `${agent ?? "Việc đã chọn"} đã dừng.`;
    case "dequeued": return en ? "Removed the job before it started." : "Đã bỏ việc khỏi hàng chờ trước khi chạy.";
    case "already-ended": return en ? "That job already ended." : "Việc này đã kết thúc từ trước.";
    default: return en ? "I couldn't verify the stop. Check the job status." : "Chưa xác minh được việc dừng. Hãy kiểm tra trạng thái.";
  }
}
