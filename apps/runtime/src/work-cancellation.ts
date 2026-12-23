import { createHmac, randomBytes } from "node:crypto";

import { redactSecrets, type TurnOrigin } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";

import {
  answerQuestion, buildQuestionCard, cancelQuestion, pendingForConversation, WORK_QUESTION, type InteractionDeps,
} from "./interactions.ts";
import { redactLocalPaths } from "./model-turn.ts";
import type { NodeServices } from "./services.ts";
import { fitHead } from "./card-text.ts";
import { cancellableWork, spokenWorkName } from "./work-stop-target.ts";
import { nodeWork, type CancelOutcome, type WorkView } from "./work-supervisor.ts";

// A model can supply a plausible work id. Only the person can resolve an unnamed cancellation.
export function asksWhichWork(text: string): boolean {
  const words = text.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").replace(/đ/gu, "d")
    .replace(/[,!?。.]+/gu, " ").replace(/\s+/gu, " ").trim();
  return /^(?:(?:can|could|would|will) you )?(?:please )?(?:cancel|stop|abort|kill|terminate) (?:(?:this|that|the|my|a|one|current|running|background|active) )*(?:job|task|process|command|agent|run|worker|one|it|that|this)(?: for me)?(?: please)?$/u.test(words)
    || /^(?:(?:clark|ban|hay|lam on|vui long) )*(?:huy|dung|ngung|tat)(?: lai)?(?: giup (?:minh|toi))? (?:cai )?(?:(?:cong )?viec|tac vu|tien trinh|lenh|job|task|no|cai do)(?: nen)?(?: dang chay)?(?: do| nay| kia| ay)?(?: lai)?(?: giup (?:minh|toi))?(?: di| nhe| nhe di)?$/u.test(words);
}

type Host = Pick<NodeServices, "runtime" | "conductor">;

// Bind each option to the exact run in this process. A replay after restart must ask again.
const key = randomBytes(32);
function optionId(questionId: string, work: WorkView): string {
  return createHmac("sha256", key)
    .update(JSON.stringify([questionId, work.conversationId, work.kind, work.workId, work.startedAt, work.title]))
    .digest("base64url");
}

// Job titles can contain private text and command arguments. The reader only needs
// the number, work kind, order and time. The owner can also dismiss the question.
function workPrompt(jobs: WorkView[], en: boolean): string {
  const names = en
    ? { background: "background job", command: "command", task: "task", job: "package job", terminal: "terminal" }
    : { background: "việc nền", command: "lệnh", task: "tác vụ", job: "việc của gói", terminal: "terminal" };
  const time = new Intl.DateTimeFormat(en ? "en-GB" : "vi-VN", { timeStyle: "medium", hourCycle: "h23" });
  const choices = jobs.map((job, index) => {
    const waiting = job.state === "queued" ? en ? "queued " : "đang chờ, " : "";
    return String(index + 1) + ", " + waiting + names[job.kind] + ", " + time.format(new Date(job.startedAt));
  });
  return (en ? "Which job should I cancel? Newest first. " : "Bạn muốn hủy việc nào? Theo thứ tự từ mới đến cũ. ")
    + choices.join(". ") + (en ? ". Say a number, name followed by the exact title, or skip." : ". Hãy nói số, nói “tên” kèm tên đầy đủ, hoặc bỏ qua.");
}

export function workCancellationTurn(services: Host, text: string): Pick<UserMessageInput, "resolveAccepted"> {
  if (!asksWhichWork(text)) return {};
  return { resolveAccepted(message) {
    const en = services.conductor.locale?.(services.runtime.identity.ownerPrincipalId) === "en";
    const jobs = cancellableWork(message.conversationId);
    if (!jobs.length) return { text: en
      ? "There are no active jobs to cancel in this conversation."
      : "Cuộc trò chuyện này không có việc nào đang chạy hoặc chờ." };
    const unclear = { text: en
      ? "Please name the exact job. No stop was requested."
      : "Hãy nêu tên chính xác của việc cần hủy. Chưa gửi yêu cầu dừng." };
    if (jobs.length > 8) return unclear;
    const questionId = WORK_QUESTION + message.messageId;
    const prompt = workPrompt(jobs, en);
    const titles = jobs.map((job) => fitHead(redactSecrets(redactLocalPaths(job.title))
      .replace(/\s+/gu, " ").trim(), 197));
    if (titles.some((title) => !title) || new Set(titles).size !== titles.length) return unclear;
    const options = jobs.map((job, index) => ({
      id: optionId(questionId, job), label: String(index + 1) + ". " + titles[index]!,
    }));
    const built = buildQuestionCard(services.conductor, {
      kind: "single-choice", question: prompt, options, voicePrompt: prompt,
    });
    if (!built.ok) return unclear;
    return { text: prompt, question: { ...built.card, questionId } };
  } };
}

/** Only a complete, unique title on the original card can identify a job without a screen. */
export function spokenWorkOption(conversationId: string, questionId: string, text: string): string[] {
  const spoken = spokenWorkName(text);
  if (!spoken) return [];
  const matches = cancellableWork(conversationId).filter(({ title }) =>
    title.normalize() === spoken || title.normalize() === spoken.replace(/[.!?]$/u, ""));
  return matches.length === 1 ? [optionId(questionId, matches[0]!)] : [];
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
  const note = statusText(outcome, en);
  deps.append({ at: deps.now(), blocks: [{ type: "text", format: "plain", content: note, streaming: false }] });
  return { ok: true as const, note };
}

function statusText(outcome: CancelOutcome, en: boolean): string {
  switch (outcome) {
    case "requested": return en ? "Stop requested. Waiting for the job to end." : "Đã yêu cầu dừng. Đang chờ việc kết thúc.";
    case "stopped": return en ? "The selected job stopped." : "Việc đã chọn đã dừng.";
    case "dequeued": return en ? "Removed the job before it started." : "Đã bỏ việc khỏi hàng chờ trước khi chạy.";
    case "already-ended": return en ? "That job already ended." : "Việc này đã kết thúc từ trước.";
    default: return en ? "I couldn't verify the stop. Check the job status." : "Chưa xác minh được việc dừng. Hãy kiểm tra trạng thái.";
  }
}
