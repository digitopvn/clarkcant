import { isDeepStrictEqual } from "node:util";

import type { AttachmentRef, Instant, TurnOrigin } from "@clarkcant/contracts";
import { handleUserMessage, type UserMessageInput } from "@clarkcant/core";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { beginActionRun, endActionRun } from "./application/action-runs.ts";
import { ownerLocale } from "./host-text.ts";
import type { InteractionDeps } from "./interactions.ts";
import { projectOwnerText } from "./project-owner-text.ts";
import { readmePlacement, startReadmeDraft } from "./readme-images-tool.ts";
import { readmeQuestion, takeReadmeAnswer, typedReadmeAnswer } from "./readme-question.ts";
import { readmeTexts } from "./readme-target.ts";
import type { NodeServices } from "./services.ts";

type TurnServices = Pick<NodeServices, "conductor" | "runtime" | "projects" | "taskDispatch">;
type AcceptedReply = Awaited<ReturnType<NonNullable<UserMessageInput["resolveAccepted"]>>>;

const clarified = (en: boolean) => ({ text: en
  ? "No draft started. Attach one to eight PNGs and name the README of one approved local Git project."
  : "Chưa tạo bản nháp. Hãy đính kèm từ một đến tám ảnh PNG và nêu rõ README của một dự án Git được phép trên máy." });

/** Start the draft that a stored message with pictures asks for, and what is said about it. */
async function draftReply(
  { conductor, projects, taskDispatch }: TurnServices, principalId: string,
  { conversationId, messageId, spoken, stopped }: { conversationId: string; messageId: string; spoken: boolean; stopped?: AbortSignal | undefined },
  source: Parameters<typeof startReadmeDraft>[1],
): Promise<AcceptedReply> {
  const en = preferredAppIntentLocale(conductor, principalId) === "en";
  const texts = readmeTexts(en ? "en" : "vi");
  const invocationId = "readme-images:" + messageId;
  const control = beginActionRun({ conversationId, invocationId });
  if (!control) return clarified(en);
  try {
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(30_000), ...(stopped ? [stopped] : [])]);
    const result = await startReadmeDraft({
      tasks: conductor, projects, principalId, conversationId, signal: () => signal,
      dispatcher: () => taskDispatch, userMessageId: () => messageId, origin: () => "person",
    }, source);
    const usual = (files: readonly string[]) => files.length === 1 && files[0] === "README.md";
    if (result.kind === "queued") {
      const { taskId, count, name, present, files, other, alone } = result;
      const kept = !present ? "" : en
        ? ` ${present === 1 ? "One selected image is" : present + " selected images are"} already there and stay as they are.`
        : ` ${present} ảnh đã chọn có sẵn trong README nên vẫn giữ nguyên.`;
      const which = (alone ? " " + texts.alone(files[0]!) : "") + (other === undefined ? "" : " " + texts.other(other));
      const where = usual(files) ? "README" : texts.files(files);
      return { taskId, text: (en
        ? `Queued a ${usual(files) ? "README draft" : `draft of ${where}`} for ${name} with ${count === 1 ? "one image" : count + " images"} in a separate checkout. Your original stays unchanged.${kept}`
        : `Đã xếp hàng tạo bản nháp ${where} cho ${name} với ${count} ảnh trong bản sao riêng. Thư mục gốc vẫn giữ nguyên.${kept}`) + which };
    }
    if (control.signal.aborted || stopped?.aborted) return { text: en ? "Stopped before starting the draft." : "Đã dừng trước khi tạo bản nháp." };
    if (result.kind === "ask") return readmeQuestion(conductor, result, texts);
    if (result.kind === "no-readme") return { text: texts.none(result.name, result.choice, result.wish) };
    if (result.kind === "layout") return { text: texts.layout(result.file, result.line) };
    if (result.kind === "ignored") return { text: texts.ignored(result.name) };
    if (result.kind === "existing") return { text: en
      ? "This message already has a draft task. Check its report here."
      : "Tin nhắn này đã có tác vụ tạo bản nháp. Hãy xem báo cáo tại đây." };
    if (result.kind === "present") {
      const several = result.files.length > 1;
      const where = usual(result.files) ? "README" : texts.files(result.files);
      return { text: en
        ? `${usual(result.files) ? "The README" : where} of ${result.name} already ${several ? "show" : "shows"} ${result.count === 1 ? "this image" : `these ${result.count} images`}. Nothing to add.`
        : `${where} của ${result.name} đã có ${result.count === 1 ? "ảnh này" : `đủ ${result.count} ảnh này`}. Không cần thêm gì.` };
    }
    if (result.kind === "drafted" && !result.ready) return { text: en
      ? `Clark is already making this README draft for ${result.name}, or it waits for your approval. The outcome appears in this conversation.`
      : `Clark đang tạo đúng bản nháp README này cho ${result.name}, hoặc bản nháp đang chờ bạn duyệt. Kết quả sẽ hiện trong cuộc trò chuyện này.` };
    if (result.kind === "drafted") return { text: en
      ? `There is already a README draft for ${result.name} with exactly ${result.count === 1 ? "this image" : "these images"}. Review it in this conversation, or undo it to start over.`
      : `Đã có bản nháp README của ${result.name} với đúng ${result.count === 1 ? "ảnh" : "các ảnh"} này. Hãy xem lại trong cuộc trò chuyện, hoặc hoàn tác để làm lại từ đầu.` };
    if (result.kind === "denied") return { text: en
      ? "Current permissions do not allow reading the local project. No draft started."
      : "Quyền hiện tại không cho phép đọc dự án trên máy. Chưa tạo bản nháp." };
    if (result.kind === "unresolved" && spoken) return { text: en
      ? "I couldn't identify one project. In this voice conversation, repeat the full request with “those same images” and the exact project name."
      : "Mình chưa xác định được dự án. Trong cuộc nói chuyện này, hãy nói lại cả câu với “mấy ảnh vừa rồi” và tên dự án chính xác." };
    if (result.kind === "foreign") return { text: projectOwnerText(result.foreign, en ? "en" : "vi") };
    if (result.kind === "failed") return { text: en
      ? `I couldn't confirm the draft. Check that Git tracks ${result.file} and that the file has no local changes.`
      : `Chưa xác nhận được bản nháp. Hãy kiểm tra xem Git có theo dõi ${result.file} và tệp có thay đổi nào chưa lưu vào Git không.` };
    return clarified(en);
  } finally {
    endActionRun(invocationId);
  }
}

/** An explicit placement uses the files accepted on this turn, without a model or a general-purpose worker. */
export function readmeImagesTurn(
  services: TurnServices, principalId: string, text: string, refs: readonly AttachmentRef[] | undefined,
): Pick<UserMessageInput, "resolveAccepted"> {
  if (!refs?.length || !readmePlacement(text)) return {};
  return { async resolveAccepted(message) {
    const [first, ...attachments] = message.blocks;
    if (principalId !== services.runtime.identity.ownerPrincipalId || message.origin !== "person" ||
      (message.surface !== "composer" && message.surface !== "voice") || first?.type !== "text" || first.content !== text ||
      !isDeepStrictEqual(attachments, refs.map((attachment) => ({ type: "attachment", attachment })))) {
      return clarified(preferredAppIntentLocale(services.conductor, principalId) === "en");
    }
    const { conversationId, messageId } = message;
    return draftReply(services, principalId, { conversationId, messageId, spoken: message.surface === "voice" }, { accepted: message });
  } };
}

/** The same request goes on with the README the person chose. Their pictures are in the message the question is about. */
export function readmeAnswerReply(
  services: TurnServices, conversationId: string, answer: { messageId: string; option: string }, how: { spoken: boolean; stopped?: AbortSignal | undefined },
) {
  return draftReply(services, services.runtime.identity.ownerPrincipalId, { conversationId, messageId: answer.messageId, ...how }, { answered: answer.option });
}

/** A typed message that is only the answer to an open question about which README: its name, or its place in the list. */
export function readmeAnswerTurn(services: TurnServices, deps: InteractionDeps, text: string): Pick<UserMessageInput, "resolveAccepted"> {
  const typed = typedReadmeAnswer(deps, text);
  if (!typed) return {};
  return { async resolveAccepted(message) {
    const owner = message.surface === "composer" || message.surface === "voice";
    const taken = takeReadmeAnswer(deps, { ...typed, owner, ...(message.origin && { origin: message.origin }) }, readmeTexts(ownerLocale(services.runtime)));
    return taken.ok ? readmeAnswerReply(services, message.conversationId, taken, { spoken: message.surface === "voice" }) : { text: taken.message };
  } };
}

/** A tap on the question's card, or its spoken answer. The person's choice is their message, and the draft starts from it. */
export async function answerReadmeQuestion(services: TurnServices, deps: InteractionDeps, input: {
  questionId: string; principal: { principalId: string; nodeId: string; kind: "user" }; at: Instant; origin?: TurnOrigin;
  optionIds?: unknown; text?: unknown; confirmed?: unknown; viaVoice?: boolean; symbolSignal?: AbortSignal;
}): Promise<{ ok: true; note: string } | { ok: false; code: string; message: string }> {
  const { principal, at, viaVoice = false, symbolSignal: stopped } = input;
  const { ownerPrincipalId, nodeId } = services.runtime.identity;
  const owner = principal.principalId === ownerPrincipalId && principal.nodeId === nodeId;
  const taken = takeReadmeAnswer(deps, { ...input, owner }, readmeTexts(ownerLocale(services.runtime)));
  if (!taken.ok) return taken;
  let note = taken.note;
  await handleUserMessage(services.conductor, {
    conversationId: deps.conversationId as never, principal: principal as never, text: taken.note, at, origin: "person",
    ...(viaVoice ? { surface: "voice" as const } : {}),
    async resolveAccepted() {
      const reply = await readmeAnswerReply(services, deps.conversationId, taken, { spoken: viaVoice, stopped });
      note = reply.text;
      return reply;
    },
  });
  return { ok: true, note };
}
