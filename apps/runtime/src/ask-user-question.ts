import type { ToolDefinition } from "@clarkcant/pi-adapter";

import { type InteractionDeps, SECRET_REQUEST_MESSAGE, asksForSecret, buildQuestionCard } from "./interactions.ts";
import { fitHead } from "./card-text.ts";
import { toolFailure } from "./tool-outcome.ts";

/**
 * Asking the user something, as the model may do it: one question, a yes/no, a choice, free text or a short form.
 *
 * It builds a card and returns. It does not wait, subscribe, poll or hold anything open — a turn that asked is *over*,
 * and the answer arrives as a new turn. An open provider call parked on a person's decision is what makes a question
 * cost a call per minute it goes unanswered. The card goes into the turn's own reply like every other card a tool
 * raises, so a click, a keystroke and a spoken reply all produce the same user message.
 *
 * A secret typed into either card would become a conversation message and travel to the provider, so asking for one is
 * refused here, deterministically, and the refusal names `request_secret`.
 */
export function createAskUserTool(deps: Pick<InteractionDeps, "now" | "newId">): ToolDefinition {
  return {
    name: "ask_user",
    label: "Hỏi người dùng một câu",
    description:
      "Ask the user one question (confirm, single-choice, multi-choice or text), or a short form via `fields`, then " +
      "end your turn: the answer arrives as a new turn, so never answer for them. Use it only when the work is " +
      "under-specified or a choice changes what happens next, not to ask permission. Prefer concrete options, which " +
      "a voice can match. Never ask for a secret; use request_secret.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        question: { type: "string", description: "One sentence, in the user's language." },
        kind: {
          type: "string",
          enum: ["text", "single-choice", "multi-choice", "confirm"],
          description: "Defaults to single-choice when `options` are given.",
        },
        options: {
          type: "array",
          description: "For the choice kinds. Two to five reads best; without `kind`, two to six.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["label"],
            properties: {
              id: { type: "string" },
              label: { type: "string", description: "What the user sees, says and sends back." },
              description: { type: "string", description: "One line of detail." },
            },
          },
        },
        allowOther: { type: "boolean", description: "Accept an answer outside the options." },
        voicePrompt: { type: "string", description: "Better spoken wording, only if needed." },
        title: { type: "string", description: "For a form: what it is for." },
        fields: {
          type: "array",
          maxItems: 12,
          description: "A form instead of a question. A select needs `options`.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["label"],
            properties: {
              label: { type: "string" },
              kind: { type: "string", enum: ["text", "textarea", "select"] },
              options: { type: "array", items: { type: "string" } },
              required: { type: "boolean" },
              placeholder: { type: "string" },
            },
          },
        },
      },
    },
    promptSnippet: "ask_user — ask one question or a short form, then end your turn; the answer comes in a new one",
    execute: async (params: Record<string, unknown>): Promise<{ text: string; isError?: boolean; hostCard?: Record<string, unknown> }> => {
      const question = typeof params.question === "string" ? params.question.trim() : "";
      const newId = deps.newId;

      /*
       * Fields make it a form; options make it a question. One tool rather than two, because the agent's
       * decision is "I need something from the user" and which shape fits is a detail of that.
       */
      const rawFields = Array.isArray(params.fields) ? params.fields : [];
      const fields: Record<string, unknown>[] = [];
      for (const [index, entry] of rawFields.entries()) {
        const record = (entry ?? {}) as Record<string, unknown>;
        const label = typeof record.label === "string" ? record.label.trim() : "";
        if (label === "") continue;
        const kind = record.kind === "textarea" || record.kind === "select" ? record.kind : ("text" as const);
        // A choice is what the form sends back, so one too long for the card is refused rather than shortened, and a
        // repeated one is offered once.
        const choices = Array.isArray(record.options)
          ? [
              ...new Set(
                record.options
                  .filter((option): option is string => typeof option === "string")
                  .map((option) => option.trim())
                  .filter((option) => option !== ""),
              ),
            ]
          : [];
        const overlong = choices.find((choice) => choice.length > FORM_TEXT_MAX);
        if (overlong !== undefined) {
          return invalid(`Lựa chọn “${fitHead(overlong, 60)}” của trường “${fitHead(label, 60)}” dài quá ${FORM_TEXT_MAX} ký tự. Rút ngắn rồi hỏi lại.`);
        }
        if (choices.length > FORM_CHOICES_MAX) {
          return invalid(`Trường “${fitHead(label, 60)}” có ${choices.length} lựa chọn; một trường select nhận tối đa ${FORM_CHOICES_MAX}.`);
        }
        // A select with nothing to choose from is a control the user cannot use, so it becomes text.
        const usable = kind === "select" && choices.length === 0 ? ("text" as const) : kind;
        const placeholder = typeof record.placeholder === "string" ? record.placeholder.trim() : "";
        fields.push({
          id: `field-${index + 1}`,
          // The label and the placeholder are only read, so a long one is shortened to what the card holds.
          label: fitHead(label, FORM_TEXT_MAX),
          kind: usable,
          ...(usable === "select" ? { options: choices } : {}),
          ...(record.required === true ? { required: true } : {}),
          ...(placeholder === "" ? {} : { placeholder: fitHead(placeholder, FORM_TEXT_MAX) }),
        });
      }

      if (fields.length > FORM_FIELDS_MAX) {
        return invalid(`Một biểu mẫu có tối đa ${FORM_FIELDS_MAX} trường; lần này có ${fields.length}. Gộp hoặc bớt trường rồi hỏi lại.`);
      }
      if (fields.length > 0) {
        const title = typeof params.title === "string" && params.title.trim() !== "" ? params.title.trim() : question;
        if (title === "") return invalid("Một biểu mẫu cần `title` hoặc `question` nói nó dùng để làm gì.");
        // A submitted form reaches the model as an ordinary message, so a form that asks for a secret is refused like a
        // question that does, on the words the person reads before typing into it.
        if (asksForSecret(title, ...fields.flatMap((field) => [String(field.label), String(field.placeholder ?? "")]))) {
          return secretRefusal();
        }
        const shown = fitHead(title, FORM_TITLE_MAX);
        return {
          text: `Đã chuẩn bị biểu mẫu “${shown}”. Hãy kết thúc lượt này để hệ thống kiểm tra và hiển thị nếu được phép.`,
          hostCard: { type: "form-card", owner: "host", formId: newId("form"), title: shown, fields },
        };
      }

      // A label is the answer, so a repeated one is offered once; its detail is only read, so a long one is shortened.
      const raw = Array.isArray(params.options) ? params.options : [];
      const options: { id: string; label: string; description?: string }[] = [];
      for (const entry of raw) {
        const record = (entry ?? {}) as Record<string, unknown>;
        const label = typeof record.label === "string" ? record.label.trim() : "";
        if (label === "" || options.some((option) => option.label === label)) continue;
        const given = typeof record.description === "string" ? record.description : record.detail;
        const detail = typeof given === "string" ? given.trim() : "";
        const id = typeof record.id === "string" ? record.id.trim() : "";
        options.push({
          id: id === "" || options.some((option) => option.id === id) ? `option-${options.length + 1}` : id,
          label,
          ...(detail === "" ? {} : { description: fitHead(detail, OPTION_DETAIL_MAX) }),
        });
      }

      const kind = typeof params.kind === "string" ? params.kind : undefined;
      if (question === "" || (kind === undefined && options.length < 2)) {
        // Refused in the same turn, so the model corrects itself rather than the user seeing an empty card.
        return invalid("Cần một câu hỏi kèm `kind`, ít nhất hai lựa chọn khác nhau, hoặc một biểu mẫu có ít nhất một trường.");
      }
      if (kind === undefined && options.length > QUESTION_OPTIONS_MAX) {
        return invalid(`Một câu hỏi có tối đa ${QUESTION_OPTIONS_MAX} lựa chọn; lần này có ${options.length}. Bớt lựa chọn rồi hỏi lại.`);
      }

      // The question and the labels are refused rather than shortened when too long: a shortened label could match a
      // different answer.
      const built = buildQuestionCard(deps, {
        question,
        kind: kind ?? "single-choice",
        ...(options.length === 0 ? {} : { options }),
        ...(params.allowOther === true ? { allowOther: true } : {}),
        ...(typeof params.voicePrompt === "string" ? { voicePrompt: params.voicePrompt } : {}),
      });
      if (!built.ok) return built.code === "SECRET_REQUEST" ? secretRefusal() : invalid(built.message);

      return {
        text:
          `Đã hỏi người dùng: “${question}”. Câu trả lời sẽ đến ở lượt kế tiếp — kết thúc lượt này và đừng ` +
          `tự trả lời thay họ.`,
        hostCard: built.card,
      };
    },
  };
}

const invalid = (message: string): { text: string; isError: true } =>
  toolFailure({ code: "INVALID_QUESTION", message, retryable: false, nextAction: "correct the arguments and ask again" });

const secretRefusal = (): { text: string; isError: true } =>
  toolFailure({ code: "SECRET_REQUEST", message: SECRET_REQUEST_MESSAGE, retryable: false, nextAction: "use request_secret" });

/** `formCardSchema`'s bounds: the title, a label, a placeholder or a choice, and how many fields and choices it holds. */
const FORM_TITLE_MAX = 300;
const FORM_TEXT_MAX = 200;
const FORM_FIELDS_MAX = 12;
const FORM_CHOICES_MAX = 20;
/** `questionCardBlockSchema`'s bound on an option's description, and the two to six answers the tool offers. */
const OPTION_DETAIL_MAX = 500;
const QUESTION_OPTIONS_MAX = 6;
