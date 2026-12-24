import { isDeepStrictEqual } from "node:util";

import type { AttachmentRef } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { beginActionRun, endActionRun } from "./application/action-runs.ts";
import { projectOwnerText } from "./project-owner-text.ts";
import { readmePlacement, startReadmeDraft } from "./readme-images-tool.ts";
import type { NodeServices } from "./services.ts";

/** An explicit placement uses the files accepted on this turn, without a model or a general-purpose worker. */
export function readmeImagesTurn(
  services: Pick<NodeServices, "conductor" | "runtime" | "projects" | "taskDispatch">,
  principalId: string, text: string, refs: readonly AttachmentRef[] | undefined,
): Pick<UserMessageInput, "resolveAccepted"> {
  if (!refs?.length || !readmePlacement(text)) return {};
  return { async resolveAccepted(message) {
    const { conductor, projects, runtime } = services;
    const en = preferredAppIntentLocale(conductor, principalId) === "en";
    const clarify = { text: en
      ? "No draft started. Attach one to eight PNGs and name the README of one approved local Git project."
      : "Chưa tạo bản nháp. Hãy đính kèm từ một đến tám ảnh PNG và nêu rõ README của một dự án Git được phép trên máy." };
    const [first, ...attachments] = message.blocks;
    if (principalId !== runtime.identity.ownerPrincipalId || message.origin !== "person" ||
      (message.surface !== "composer" && message.surface !== "voice") || first?.type !== "text" || first.content !== text ||
      !isDeepStrictEqual(attachments, refs.map((attachment) => ({ type: "attachment", attachment })))) return clarify;
    const { conversationId, messageId } = message;
    const invocationId = "readme-images:" + messageId;
    const control = beginActionRun({ conversationId, invocationId });
    if (!control) return clarify;
    try {
      const signal = AbortSignal.any([control.signal, AbortSignal.timeout(30_000)]);
      const result = await startReadmeDraft({
        tasks: conductor, projects, principalId, conversationId, signal: () => signal,
        dispatcher: () => services.taskDispatch, userMessageId: () => messageId, origin: () => message.origin,
      }, { accepted: message });
      if (result.kind === "queued") {
        const { taskId, count, name, present } = result;
        const kept = !present ? "" : en
          ? ` ${present === 1 ? "One selected image is" : present + " selected images are"} already there and stay as they are.`
          : ` ${present} ảnh đã chọn có sẵn trong README nên vẫn giữ nguyên.`;
        return { taskId, text: en
          ? `Queued a README draft for ${name} with ${count === 1 ? "one image" : count + " images"} in a separate checkout. Your original stays unchanged.${kept}`
          : `Đã xếp hàng tạo bản nháp README cho ${name} với ${count} ảnh trong bản sao riêng. Thư mục gốc vẫn giữ nguyên.${kept}` };
      }
      if (control.signal.aborted) return { text: en ? "Stopped before starting the draft." : "Đã dừng trước khi tạo bản nháp." };
      if (result.kind === "existing") return { text: en
        ? "This message already has a draft task. Check its report here."
        : "Tin nhắn này đã có tác vụ tạo bản nháp. Hãy xem báo cáo tại đây." };
      if (result.kind === "present") return { text: en
        ? `The README of ${result.name} already shows ${result.count === 1 ? "this image" : `these ${result.count} images`}. Nothing to add.`
        : `README của ${result.name} đã có ${result.count === 1 ? "ảnh này" : `đủ ${result.count} ảnh này`}. Không cần thêm gì.` };
      if (result.kind === "drafted" && !result.ready) return { text: en
        ? `Clark is already making this README draft for ${result.name}, or it waits for your approval. The outcome appears in this conversation.`
        : `Clark đang tạo đúng bản nháp README này cho ${result.name}, hoặc bản nháp đang chờ bạn duyệt. Kết quả sẽ hiện trong cuộc trò chuyện này.` };
      if (result.kind === "drafted") return { text: en
        ? `There is already a README draft for ${result.name} with exactly ${result.count === 1 ? "this image" : "these images"}. Review it in this conversation, or undo it to start over.`
        : `Đã có bản nháp README của ${result.name} với đúng ${result.count === 1 ? "ảnh" : "các ảnh"} này. Hãy xem lại trong cuộc trò chuyện, hoặc hoàn tác để làm lại từ đầu.` };
      if (result.kind === "denied") return { text: en
        ? "Current permissions do not allow reading the local project. No draft started."
        : "Quyền hiện tại không cho phép đọc dự án trên máy. Chưa tạo bản nháp." };
      if (result.kind === "unresolved" && message.surface === "voice") return { text: en
        ? "I couldn't identify one project. In this voice conversation, repeat the full request with “those same images” and the exact project name."
        : "Mình chưa xác định được dự án. Trong cuộc nói chuyện này, hãy nói lại cả câu với “mấy ảnh vừa rồi” và tên dự án chính xác." };
      if (result.kind === "foreign") return { text: projectOwnerText(result.foreign, en ? "en" : "vi") };
      if (result.kind === "failed") return { text: en
        ? "I couldn't confirm the draft. Check that Git tracks README.md and that the file has no local changes."
        : "Chưa xác nhận được bản nháp. Hãy kiểm tra xem Git có theo dõi README.md và tệp có thay đổi nào chưa lưu vào Git không." };
      return clarify;
    } finally {
      endActionRun(invocationId);
    }
  } };
}
