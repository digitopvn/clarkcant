import type { UserMessageInput } from "@clarkcant/core";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { beginActionRun, endActionRun } from "./application/action-runs.ts";
import type { NodeServices } from "./services.ts";
import { imageToolScope } from "./tool-disclosure.ts";
import { captureTarget, startWebsiteCapture } from "./website-capture-tool.ts";

/** The local person can ask for a public project preview without a chat model. */
export function websiteCaptureTurn(
  services: Pick<NodeServices, "conductor" | "runtime" | "projects" | "taskDispatch">,
  principalId: string, text: string, stop?: AbortSignal,
): Pick<UserMessageInput, "resolveAccepted"> {
  if (principalId !== services.runtime.identity.ownerPrincipalId || imageToolScope(text, "chat", []) !== "website") return {};
  const { conductor, projects } = services;
  const target = captureTarget(conductor, text);
  // Keep the existing, restricted model clarification for less specific requests.
  if (!target && conductor.respondWithModel) return {};
  return { async resolveAccepted(message) {
    const en = preferredAppIntentLocale(conductor, principalId) === "en";
    const clarify = { text: en
      ? "No capture started. Name one approved project and ask for a screenshot of its public website."
      : "Chưa bắt đầu chụp. Hãy nêu tên một dự án được phép và yêu cầu chụp trang web công khai của dự án đó." };
    const [block] = message.blocks;
    if (!target || message.origin !== "person" || message.authorNodeId !== conductor.nodeId ||
        (message.surface !== "composer" && message.surface !== "voice") || message.blocks.length !== 1 ||
        block?.type !== "text" || block.content !== text) return clarify;
    const { conversationId, messageId } = message;
    const invocationId = "website-capture:" + messageId;
    const control = beginActionRun({ conversationId, invocationId });
    if (!control) return clarify;
    try {
      const signal = AbortSignal.any([control.signal, AbortSignal.timeout(30_000), ...(stop ? [stop] : [])]);
      const result = await startWebsiteCapture({
        tasks: conductor, projects, principalId, conversationId, signal: () => signal,
        dispatcher: () => services.taskDispatch, userMessageId: () => messageId, origin: () => message.origin,
      }, target.name, undefined, target.projectId);
      if (!result.taskId && signal.aborted) return { text: en
        ? "The website lookup ended. Check this conversation for any existing task."
        : "Đã dừng tra cứu trang web. Hãy kiểm tra tác vụ đã có trong cuộc trò chuyện." };
      return result;
    } finally {
      endActionRun(invocationId);
    }
  } };
}
