import { isDeepStrictEqual } from "node:util";

import type { AttachmentRef } from "@clarkcant/contracts";
import { getTask, latestMessages } from "@clarkcant/storage";

import { personTextOf } from "./browser-task-tool.ts";
import { readmeTaskId } from "./readme-images-tool.ts";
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
  const request = text.normalize().trim().toLowerCase().replace(/\s+/gu, " ").replace(/[.!]$/u, "")
    .replace(/\bread\s?me(?:\.md)?\b/gu, "readme");
  const en = /^(?:please )?(?:add|put|insert) (?:those|the|these) same (?:images|screenshots|pictures|photos) (?:to|in|into) (?:the )?(?:readme (?:for|of) (.+)|(.+?)(?:['’]s)? readme)(?: please)?$/u.exec(request);
  const vi = /^(?:hãy )?(?:thêm|đưa|chèn) (?:các |mấy |những )?(?:ảnh|hình)(?: chụp)? vừa (?:rồi|chọn|gửi) vào (?:tệp |file )?readme (?:của|cho) (.+?)(?: nhé| nha)?$/u.exec(request);
  const name = en?.[1] ?? en?.[2] ?? vi?.[1];
  return !!name && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,99}$/u.test(name) &&
    !/(?:^| )(?:not|never|instead|unless|if|only|or|and|không|đừng|nếu|hoặc|hay|và|nhưng|readme)(?: |$)/u.test(name);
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
