import { websiteRetakeIntent, websiteReviewSchema } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";
import { managedRepositoryId } from "@clarkcant/project-work";
import { getTask } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { verifyProject } from "./project-finder.ts";
import type { NodeServices } from "./services.ts";
import { websiteReviewSource } from "./website-capture-task.ts";
import { mayResolve, queueWebsiteCapture, websiteRetakeRequested } from "./website-capture-tool.ts";

/** Take numbered corrections out of model routing, including unbound requests and failed references. */
export function websiteRetakeTurn(
  services: Pick<NodeServices, "conductor" | "runtime" | "projects" | "taskDispatch">,
  principalId: string, text: string, binding: unknown,
): Pick<UserMessageInput, "resolveAccepted"> {
  const asked = websiteRetakeIntent(text);
  if (!asked && binding === undefined) return {};
  const { conductor, projects, taskDispatch } = services;
  return { resolveAccepted(message) {
    const en = preferredAppIntentLocale(conductor, principalId) === "en";
    const clarify = { text: en
      ? "No retake started. Open one current pair of website screenshots and say which image to retake, 1 or 2."
      : "Chưa chụp lại. Hãy mở một cặp ảnh website còn hạn và nói rõ muốn chụp lại ảnh số 1 hay số 2." };
    const parsed = websiteReviewSchema.safeParse(binding);
    if (!asked || asked === "clarify" || !parsed.success || !taskDispatch ||
      principalId !== services.runtime.identity.ownerPrincipalId) return clarify;
    const { messageId, conversationId } = message;
    const review = parsed.data;
    const retake = { review, ...asked };
    try {
      const taskId = websiteRetakeRequested(conductor, conversationId, principalId, messageId, retake);
      if (!taskId) return clarify;
      if (getTask(conductor.db, taskId)) return { text: en
        ? "This pair already has a retake task. Check its result before trying again."
        : "Cặp ảnh này đã có tác vụ chụp lại. Hãy xem kết quả của tác vụ đó trước khi thử tiếp." };
      if (!mayResolve(conductor, principalId, taskId)) return { text: en
        ? "Current permissions do not allow this retake. No capture started."
        : "Quyền hiện tại không cho phép chụp lại. Chưa bắt đầu chụp." };
      const source = websiteReviewSource(conductor, projects, principalId, review);
      if (!source) return clarify;
      const checked = verifyProject(projects, source.request.projectId);
      if (!checked.ok) return clarify;
      const repositoryId = managedRepositoryId(taskId, checked.project.path);
      const queued = queueWebsiteCapture(conductor, taskDispatch, principalId, conversationId, taskId, {
        ...source.request, messageId, repositoryId, retake,
      });
      if (queued) return { taskId, text: en
        ? `Queued a retake of screenshot ${asked.index + 1}. The other image stays unchanged.`
        : `Đã xếp hàng chụp lại ảnh số ${asked.index + 1}. Ảnh còn lại vẫn giữ nguyên.` };
    } catch {
      // A task may have been recorded before dispatch failed. Never retry from this turn.
    }
    return { text: en ? "Could not confirm the retake. Check the task report here."
      : "Chưa xác nhận được tác vụ chụp lại. Hãy xem báo cáo trong cuộc trò chuyện." };
  } };
}
