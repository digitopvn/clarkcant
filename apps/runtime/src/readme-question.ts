import type { MessageBlock, TurnOrigin } from "@clarkcant/contracts";
import type { TaskServiceDeps } from "@clarkcant/core";

import { answerQuestion, buildQuestionCard, pendingForConversation, README_QUESTION, type InteractionDeps } from "./interactions.ts";
import type { ReadmeTexts } from "./readme-target.ts";
import { spokenSymbolAnswer } from "./spoken-symbol-turn.ts";

type QuestionCard = Extract<MessageBlock, { type: "question-card" }>;

/**
 * Which README gets the pictures, asked once with the names. The card's id holds the message with the pictures, so the
 * answer goes on with that very request and nothing has to be sent again.
 */
export function readmeQuestion(
  deps: Pick<TaskServiceDeps, "now" | "newId">, asked: { name: string; messageId: string; options: readonly string[] }, texts: ReadmeTexts,
): { text: string; question?: QuestionCard } {
  const text = texts.ask(asked.options);
  const built = asked.options.length > 8 ? undefined : buildQuestionCard(deps, {
    kind: "single-choice", question: text, voicePrompt: text, options: asked.options.map((name, index) => ({ id: `readme-${String(index + 1)}`, label: name })),
  });
  return built?.ok ? { text, question: { ...built.card, questionId: README_QUESTION + asked.messageId } } : { text: texts.tooMany(asked.name) };
}

const AROUND = new Set(["readme", "md", "file", "tệp", "cái", "bản", "gói", "package", "folder", "thư", "mục", "the", "one", "in", "of", "trong", "của", "ở",
  "chọn", "choose", "use", "dùng", "please", "nhé", "nha", "đi"]);
const wordsOf = (text: string) => text.normalize().toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word && !AROUND.has(word));

/** The one README an answer means: its name, a word only its name has, or its place in the list. Anything else is no answer. */
export function readmeAnswerOf(options: readonly { id: string; label: string }[], text: string): { optionIds: string[] } | undefined {
  const said = text.normalize().trim().toLowerCase().replace(/[.!?]$/u, "");
  const exact = options.find(({ label }) => label.toLowerCase() === said);
  if (exact) return { optionIds: [exact.id] };
  const placed = spokenSymbolAnswer(options, text);
  if (placed) return placed;
  const words = wordsOf(text);
  const fits = words.length ? options.filter(({ label }) => words.every((word) => wordsOf(label).includes(word))) : [];
  const whole = fits.filter(({ label }) => wordsOf(label).length === words.length);
  const [one, more] = whole.length ? whole : fits;
  return one && !more ? { optionIds: [one.id] } : undefined;
}

/** A typed message that answers the open question about a README, and nothing beside it. */
export function typedReadmeAnswer(deps: InteractionDeps, text: string): { questionId: string; optionIds: string[] } | undefined {
  if (text.length > 200) return;
  // Only the question asked last. After another one, "the second" is about that one.
  const question = pendingForConversation(deps).at(-1);
  if (!question?.questionId.startsWith(README_QUESTION)) return;
  const answer = readmeAnswerOf(question.options, text);
  return answer && { questionId: question.questionId, ...answer };
}

/** Take the answer once. A second press, another surface or a program finds the question closed or is refused. */
export function takeReadmeAnswer(deps: InteractionDeps, input: {
  questionId: string; optionIds?: unknown; text?: unknown; confirmed?: unknown; viaVoice?: boolean; origin?: TurnOrigin; owner: boolean;
}, texts: ReadmeTexts): { ok: true; messageId: string; option: string; note: string } | { ok: false; code: string; message: string } {
  const { questionId, optionIds } = input;
  if (!input.owner || input.origin !== "person" || !Array.isArray(optionIds) || optionIds.length !== 1 || input.text !== undefined || input.confirmed !== undefined) {
    return { ok: false, code: "INVALID_ANSWER", message: texts.invalid };
  }
  const question = pendingForConversation(deps).find((one) => one.questionId === questionId);
  if (!question) return { ok: false, code: "QUESTION_CLOSED", message: texts.closed };
  const option = question.options.find(({ id }) => id === optionIds[0]);
  if (!option) return { ok: false, code: "INVALID_ANSWER", message: texts.invalid };
  const answered = answerQuestion(deps, questionId, { optionIds, ...(input.viaVoice ? { viaVoice: true } : {}) });
  return answered.ok ? { ok: true, messageId: questionId.slice(README_QUESTION.length), option: option.label, note: answered.note } : answered;
}

