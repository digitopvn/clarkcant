import { isDeepStrictEqual } from "node:util";

import type { AttachmentRef } from "@clarkcant/contracts";
import { getTask, latestMessages } from "@clarkcant/storage";

import { personTextOf } from "./browser-task-tool.ts";
import { readmeDestination, readmeTaskId } from "./readme-images-tool.ts";
import type { NodeServices } from "./services.ts";

export type SpokenFiles = { refs: AttachmentRef[]; expiresAt: number };
export type PreviousImages = SpokenFiles & { messageId: string; text: string };

/** A dangling placement instruction has no destination to act on. A question card would
 * consume the next full instruction as a form answer, so leave the microphone on the conversation. */
export function imageClarification(text: string, refs: readonly AttachmentRef[] | undefined): string | undefined {
  if (!refs?.length && repeatsImages(text)) {
    return /\bvào\b/iu.test(text.normalize())
      ? "Hãy kiểm tra yêu cầu trước rồi chọn lại ảnh. Mình chưa tạo bản nháp mới."
      : "Check the earlier request and select the images again. I haven’t started a new draft.";
  }
  if (!refs?.length || !refs.every((ref) => ref.mime === "image/png")) return;
  const words = text.normalize().toLowerCase().replace(/[.,!?…]/gu, " ").trim().replace(/\s+/gu, " ");
  if (/^(?:hãy |làm ơn )?(?:thêm|đưa|chèn) (?:các |mấy |những )?(?:ảnh|hình)(?: chụp)? này (?:vào|lên|trong)(?: read ?me)?(?: của| cho)?$/u.test(words)) {
    return "Bạn muốn thêm " + refs.length + " ảnh vào đâu? Nếu là README, hãy nói lại cả câu với “mấy ảnh vừa rồi” và tên dự án.";
  }
  if (/^(?:please )?(?:add|put|insert) (?:these|those|the selected) (?:images|screenshots|pictures|photos) (?:to|in|into)(?: (?:the )?read ?me)?(?: for| of)?$/u.test(words)) {
    return "Where should I put the " + refs.length + " selected " + (refs.length === 1 ? "image" : "images") +
      "? For a README, repeat the request with “those same images” and the project name.";
  }
  return undefined;
}

/** A destination correction must refer explicitly to the same images. Never infer it from recency alone. */
export function repeatsImages(text: string): boolean {
  const request = text.normalize().trim().toLowerCase().replace(/\s+/gu, " ");
  return /\bread\s?mes?\b/u.test(request) &&
    (/^(?:please )?(?:add|put|insert) (?:those|the|these) same (?:images|screenshots|pictures|photos) (?:to|in|into) /u.test(request) ||
     /^(?:hãy )?(?:thêm|đưa|chèn) (?:các |mấy |những )?(?:ảnh|hình)(?: chụp)? vừa (?:rồi|chọn|gửi) vào /u.test(request));
}

export function correctionTarget(services: NodeServices, text: string, previous: PreviousImages) {
  return repeatsImages(text) ? readmeDestination(services.conductor, text, previous.refs.length) : undefined;
}

/** The socket supplies the original id. A newer user turn, including one on another client, invalidates the binding. */
export function mayRepeatImages(services: NodeServices, conversationId: string, original: PreviousImages): boolean {
  const { db, identity } = services.runtime;
  const message = latestMessages(db, conversationId, 20).findLast((row) => row.role === "user");
  if (!message || message.messageId !== original.messageId || message.surface !== "voice" ||
    message.delivery !== "accepted" || message.hostWritten || message.authorNodeId !== identity.nodeId ||
    (message.origin && message.origin !== "person") ||
    (message.authorPrincipalId && message.authorPrincipalId !== identity.ownerPrincipalId) ||
    personTextOf([message], identity.nodeId).normalize().trim() !== original.text.normalize().trim()) return false;
  const refs = message.blocks.flatMap((block) => block.type === "attachment" ? [block.attachment] : []);
  return refs.length > 0 && refs.every((ref) => ref.mime === "image/png") && isDeepStrictEqual(refs, original.refs) &&
    !getTask(db, readmeTaskId(identity.nodeId, identity.ownerPrincipalId, conversationId, original.messageId));
}
