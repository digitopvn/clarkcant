import { websiteRetakeIntent, websiteReviewIntent, websiteReviewSchema } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";
import { managedRepositoryId } from "@clarkcant/project-work";
import { getTask } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { prepareDashboardRetry } from "./dashboard-review.ts";
import { verifyProject } from "./project-finder.ts";
import type { NodeServices } from "./services.ts";
import { websiteReviewSource } from "./website-capture-task.ts";
import { acceptedWebsiteReviewIntent, mayResolve, queueWebsiteCapture, websiteRetakeRequested } from "./website-capture-tool.ts";

/** Take screenshot corrections out of model routing, including unbound requests and failed references. */
export function websiteRetakeTurn(
  services: Pick<NodeServices, "conductor" | "runtime" | "projects" | "taskDispatch" | "search">,
  principalId: string, text: string, binding: unknown,
): Pick<UserMessageInput, "resolveAccepted"> {
  const parsed = websiteReviewSchema.safeParse(binding);
  const shown = parsed.success ? parsed.data.shots : undefined;
  const asked = websiteReviewIntent(text, shown?.length);
  if (!asked && binding === undefined) return {};
  const { conductor, projects, taskDispatch } = services;
  return { resolveAccepted(message) {
    const en = preferredAppIntentLocale(conductor, principalId) === "en";
    const clarify = { text: en
      ? "I have not retaken anything. Open the website pictures in this conversation, then say which one to retake, for example “retake picture 2”."
      : "Tôi chưa chụp lại ảnh nào. Bạn hãy mở bộ ảnh chụp trang web trong cuộc trò chuyện này rồi nói số của ảnh, ví dụ “chụp lại ảnh 2”." };
    if (asked && (asked === "clarify" ? !websiteRetakeIntent(text) : "dashboardRetry" in asked)) {
      const unavailable = { text: en
        ? "I have not retried the dashboard picture. When the review on this computer has ended, open the public pictures it belongs to. You can retry once before they expire."
        : "Tôi chưa thử lại ảnh dashboard. Khi duyệt xong trên máy này, hãy mở lại bộ ảnh công khai đi cùng. Bạn có thể thử lại một lần trước khi ảnh hết hạn." };
      if (asked === "clarify" || !parsed.success || principalId !== services.runtime.identity.ownerPrincipalId) return unavailable;
      try {
        const accepted = acceptedWebsiteReviewIntent(conductor, message.conversationId, principalId, message.messageId, parsed.data.conversationId);
        if (accepted && accepted !== "clarify" && "dashboardRetry" in accepted && accepted.withoutSidebar === asked.withoutSidebar) {
          return prepareDashboardRetry(services, parsed.data, en ? "en" : "vi", accepted.withoutSidebar) ?? unavailable;
        }
      } catch {
        // Missing local state or revoked access must not dispatch a new public capture.
      }
      return unavailable;
    }
    if (asked === "clarify") return { text: en
      ? "I have not retaken anything. Keep the pictures open and say “retake picture” with its number. You can add “without the sidebar”. To say it again, turn the mic on again first."
      : "Tôi chưa chụp lại ảnh nào. Hãy để bộ ảnh mở rồi nói “chụp lại ảnh” kèm số của ảnh. Bạn có thể thêm “bỏ thanh bên”. Nếu muốn nói lại, hãy bật lại mic trước." };
    if (!asked || "dashboardRetry" in asked || !parsed.success || !taskDispatch ||
      principalId !== services.runtime.identity.ownerPrincipalId) return clarify;
    const { messageId, conversationId } = message;
    const review = parsed.data;
    const chosen = review.shots[asked.index];
    if (!chosen) return { text: en
      ? `There is no picture ${asked.index + 1}: this set has ${review.shots.length === 1 ? "one picture" : `${review.shots.length} pictures`}. I have not retaken anything.`
      : `Không có ảnh số ${asked.index + 1}: bộ này có ${review.shots.length} ảnh. Tôi chưa chụp lại ảnh nào.` };
    if (chosen.slot === "dashboard") return { text: en
      ? `Picture ${asked.index + 1} is the dashboard, which only you can take. Choose another picture for it in the preview.`
      : `Ảnh ${asked.index + 1} là dashboard, chỉ bạn mới chụp được. Hãy chọn ảnh khác cho nó trong bản xem trước.` };
    const retake = { review, ...asked };
    try {
      const taskId = websiteRetakeRequested(conductor, conversationId, principalId, messageId, retake);
      if (!taskId) return clarify;
      if (getTask(conductor.db, taskId)) return { text: en
        ? "I already retook a picture of this set. Open the newer pictures to retake another one."
        : "Tôi đã chụp lại một ảnh của bộ này rồi. Hãy mở bộ ảnh mới hơn để chụp lại ảnh khác." };
      if (!mayResolve(conductor, principalId, taskId)) return { text: en
        ? "Your current permissions do not allow this, so I have not retaken anything."
        : "Quyền hiện tại không cho phép, nên tôi chưa chụp lại ảnh nào." };
      const source = websiteReviewSource(conductor, projects, principalId, review);
      if (!source) return clarify;
      const checked = verifyProject(projects, source.request.projectId);
      if (!checked.ok) return clarify;
      const repositoryId = managedRepositoryId(taskId, checked.project.path);
      const current = { ...source.request };
      delete current.alternateGuidePath;
      delete current.guidePath;
      if (source.capturedGuidePath) current.guidePath = source.capturedGuidePath;
      const queued = queueWebsiteCapture(conductor, taskDispatch, principalId, conversationId, taskId, {
        ...current, messageId, repositoryId, retake,
      });
      if (queued) return { taskId, text: en
        ? `I am retaking picture ${asked.index + 1}.${review.shots.length > 1 ? " The others stay as they are." : ""}`
        : `Tôi đang chụp lại ảnh ${asked.index + 1}.${review.shots.length > 1 ? " Các ảnh khác giữ nguyên." : ""}` };
    } catch {
      // A task may have been recorded before dispatch failed. Never retry from this turn.
    }
    return { text: en ? "I could not confirm the retake. Look for its result in this conversation before asking again."
      : "Tôi chưa xác nhận được lần chụp lại này. Hãy xem kết quả trong cuộc trò chuyện trước khi yêu cầu lại." };
  } };
}
