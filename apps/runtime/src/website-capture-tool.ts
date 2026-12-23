import { createHash } from "node:crypto";

import {
  type CapabilityRef, conversationIdSchema, type IntentOrigin, nodeIdSchema, principalIdSchema, taskIdSchema, websiteReviewIntent,
} from "@clarkcant/contracts";
import {
  advanceResolving, applyTaskEvent, createTask, decideExecution, readExecutionPolicy, type TaskServiceDeps,
} from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import { getTask, listProjects, messageById } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { personTextOf } from "./browser-task-tool.ts";
import { lookupPublicWebsite, resolveProjectHomepage } from "./project-website.ts";
import type { ReadmeImagesToolDeps } from "./readme-images-tool.ts";
import type { TaskDispatcher } from "./task-dispatch.ts";

export const WEBSITE_CAPTURE_CAPABILITY = "browser.public-homepage@1" as CapabilityRef;
export type CaptureRequest = NonNullable<Extract<IntentOrigin, { kind: "interactive" }>["websiteCapture"]>;

/** Neither an attached document nor a remote participant can request a local review action. */
export function acceptedWebsiteReviewIntent(
  deps: TaskServiceDeps, conversationId: string, principalId: string, messageId: string, reviewConversationId: string,
) {
  const record = messageById(deps.db, conversationId, messageId);
  if (!record || record.hostWritten || record.delivery !== "accepted" || record.origin !== "person" ||
    (record.authorPrincipalId !== undefined && record.authorPrincipalId !== principalId) ||
    reviewConversationId !== conversationId || record.blocks.some((block) => block.type !== "text")) return;
  return websiteReviewIntent(personTextOf([record], deps.nodeId));
}

/** A review may produce only one replacement, even when reopened or submitted on a second surface. */
export function websiteRetakeRequested(
  deps: TaskServiceDeps, conversationId: string, principalId: string, messageId: string, retake: NonNullable<CaptureRequest["retake"]>,
) {
  const { review } = retake;
  const asked = acceptedWebsiteReviewIntent(deps, conversationId, principalId, messageId, review.conversationId);
  if (!asked || asked === "clarify" || "dashboardRetry" in asked || asked.index !== retake.index ||
    asked.withoutSidebar !== retake.withoutSidebar || asked.chartOnly !== retake.chartOnly) return;
  const key = [deps.nodeId, principalId, conversationId, review.taskId, review.cardId, WEBSITE_CAPTURE_CAPABILITY];
  return taskIdSchema.parse("task_" + createHash("sha256").update(JSON.stringify(key)).digest("hex"));
}

/** Only an imperative with one complete public target qualifies. A dashboard or README clause
 * may describe the rest of the person's request, but cannot expand what this task can do. */
function directCapture(text: string, name: string) {
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]{0,99}$/u.test(name) || !text.includes(name)) return false;
  if (/(?:^| )(?:or|and|hay|hoặc|và|not|không|đừng)(?: |$)/u.test(name)) return false;
  const request = text.replaceAll(new RegExp("(?<![\\p{L}\\p{M}\\p{N}_-])" + name + "(?![\\p{L}\\p{M}\\p{N}_-])", "gu"), "@")
    .replace(/^(?:(?:hey )?clark,? )?(?:(?:please|hãy|giúp mình|giúp tôi|làm ơn) )?/u, "")
    .replace(/(?: please| nhé| nha| giúp mình| giúp tôi)?[.!]?$/u, "");
  const action = /^(?:(?:take|capture) (?:(?:a|one|a few|some|several) )?screen ?shots? of |screenshot |capture |chụp (?:(?:một vài|một số|mấy|vài|một) )?(?:(?:ảnh|hình)(?: màn hình)? |màn hình |screen ?shots? )?(?:của )?)/u.exec(request);
  if (!action) return false;
  const requested = request.slice(action[0].length);
  // Speech recognition can insert a pause before a complete dashboard or README clause.
  // Keep punctuation inside project names and between separate commands significant.
  const target = requested
    .replace(/,? (?:(?:for|to (?:add|put)(?: them| it)? (?:in|into|to)|and add (?:them|it) to) (?:the )?|(?:để )?(?:(?:đưa|thêm|chèn) )?vào )read ?me(?:\.md)?$/u, "");
  // In Vietnamese a single trailing “của <project>” can qualify both views.
  const sharedDashboard = /^(?:web ?site|trang web|trang chủ),? và (?:dashboard|bảng điều khiển) của (?:dự án )?@$/u.test(target);
  const subject = target.replace(/,? (?:and|và) (?:the )?(?:@(?:['’]s)? )?dashboard$/u, "");
  const valid = sharedDashboard ||
    /^(?:the )?(?:@(?:['’]s)? (?:public )?(?:web ?site|site|home ?page)|(?:public )?(?:web ?site|site|home ?page|trang chủ|trang web)(?: công khai)? (?:(?:of|for|của) )?(?:(?:project|dự án) )?@)$/u.test(subject);
  const multiple = /(?:screen ?shots|a few|some|several|một vài|một số|mấy|vài) /u.test(action[0]) &&
    !/(?:home ?page|trang chủ)/u.test(subject);
  return valid && { multiple, dashboard: sharedDashboard || subject !== target, readme: target !== requested };
}

/** Resolve the person's own wording against the local index. Do not choose between projects. */
export function captureTarget(deps: Pick<TaskServiceDeps, "db" | "nodeId">, input: string) {
  const text = input.normalize().toLowerCase().trim().replace(/ +/gu, " ");
  if (text.length > 512 || text.includes("@")) return;
  let selected: { projectId: string; name: string; names: string[] } | undefined;
  for (const project of listProjects(deps.db, deps.nodeId, -1)) {
    const names = [project.name, ...project.aliases];
    const name = names.find((word) => directCapture(text, word.normalize().toLowerCase()));
    if (!name) continue;
    if (selected) return;
    selected = { projectId: project.projectId, name, names };
  }
  return selected;
}

/** Re-read this exact accepted message, including on replay after an approval. Neither the model
 * nor a prior turn may supply a missing name, resolve an ambiguous one, or pick a URL. */
export function captureRequest(
  deps: Pick<TaskServiceDeps, "db" | "nodeId">, conversationId: string, principalId: string, messageId: string, name: string,
  expectedProjectId?: string,
) {
  const record = messageById(deps.db, conversationId, messageId);
  if (!record || record.hostWritten || record.delivery !== "accepted" || record.origin !== "person" ||
    (record.authorPrincipalId !== undefined && record.authorPrincipalId !== principalId)) return;
  const text = personTextOf([record], deps.nodeId).normalize().toLowerCase().trim().replace(/ +/gu, " ");
  const exact = name.normalize().toLowerCase();
  if (text.length > 512 || text.includes("@")) return;
  const steps = directCapture(text, exact);
  if (!steps) return;
  const selected = captureTarget(deps, text);
  if (!selected || !selected.names.some((word) => word.normalize().toLowerCase() === exact) ||
      (expectedProjectId !== undefined && selected.projectId !== expectedProjectId)) return;
  const key = [deps.nodeId, principalId, conversationId, messageId, WEBSITE_CAPTURE_CAPABILITY];
  const taskId = taskIdSchema.parse("task_" + createHash("sha256").update(JSON.stringify(key)).digest("hex"));
  return { taskId, ...steps };
}

export function websiteCaptureRequested(
  deps: Pick<TaskServiceDeps, "db" | "nodeId">, conversationId: string, principalId: string, messageId: string, name: string,
  requireMultiple = false,
): string | undefined {
  const request = captureRequest(deps, conversationId, principalId, messageId, name);
  return requireMultiple && !request?.multiple ? undefined : request?.taskId;
}

export function websiteCaptureGoal(name: string, origin: string, locale: "vi" | "en", guidePath?: string, retake?: CaptureRequest["retake"], alternateGuidePath?: string): string {
  if (retake) {
    const page = origin + (retake.review.shots[retake.index].slot === "section" ? guidePath : "/");
    const number = retake.index + 1;
    return locale === "en"
      ? `Retake screenshot ${number} of ${name} at ${page}${retake.chartOnly ? ", only the chart" : ""}${retake.withoutSidebar ? " without the sidebar" : ""}. Keep the other image unchanged. Preview only. No saving, sending or README edit.`
      : `Chụp lại ảnh số ${number} của ${name} tại ${page}${retake.chartOnly ? ", chỉ lấy biểu đồ" : ""}${retake.withoutSidebar ? ", bỏ thanh bên" : ""}. Giữ nguyên ảnh còn lại. Chỉ xem trước. Không lưu, gửi ảnh hay sửa README.`;
  }
  if (guidePath && alternateGuidePath) return locale === "en"
    ? `Capture the public homepage of ${name} at ${origin} and the guide at ${origin}${guidePath}. If unavailable, try ${origin}${alternateGuidePath} once. Preview only. No dashboard, saving, sending or README edit.`
    : `Chụp trang chủ công khai của ${name} tại ${origin} và hướng dẫn tại ${origin}${guidePath}. Nếu không chụp được, thử một lần tại ${origin}${alternateGuidePath}. Chỉ xem trước. Không mở dashboard, lưu, gửi ảnh hay sửa README.`;
  if (guidePath) return locale === "en"
    ? "Capture the public homepage of " + name + " at " + origin + " and the guide at " + origin + guidePath +
      " for local review. Do not open the dashboard, save or send images, or edit the README."
    : "Chụp trang chủ công khai của " + name + " tại " + origin + " và hướng dẫn tại " + origin + guidePath +
      " để xem trước trên máy này. Không mở dashboard, lưu hay gửi ảnh hoặc sửa README.";
  return locale === "en"
    ? "Capture only the public homepage of " + name + " at " + origin + " for local review. Do not open the dashboard, save or send the image, or edit the README."
    : "Chỉ chụp trang chủ công khai của " + name + " tại " + origin + " để xem trước trên máy này. Không mở dashboard, lưu hay gửi ảnh hoặc sửa README.";
}

/** No network lookup until observation is allowed. The dispatcher handles a capture approval
 * only after the host has resolved the exact site and source revision it would cover. */
export function mayResolve(tasks: TaskServiceDeps, principalId: string, taskId: string): boolean {
  const policy = readExecutionPolicy(tasks, principalId);
  const decision = (category: "read" | "media-capture") => decideExecution({
    policy, action: { kind: "effect", category, operationDigest: "sha256:task-effect:" + taskId + ":" + WEBSITE_CAPTURE_CAPABILITY },
    intent: { kind: "interactive", origin: "person" },
  }).kind;
  return decision("read") === "execute" && decision("media-capture") !== "deny";
}

export function queueWebsiteCapture(
  tasks: TaskServiceDeps, dispatcher: TaskDispatcher, principalId: string, conversationId: string,
  taskId: ReturnType<typeof taskIdSchema.parse>, request: CaptureRequest,
) {
  const { name, origin, guidePath, retake } = request;
  createTask(tasks, {
    taskId, conversationId: conversationIdSchema.parse(conversationId),
    goal: websiteCaptureGoal(name, origin, preferredAppIntentLocale(tasks, principalId), guidePath, retake, request.alternateGuidePath),
    principal: { principalId: principalIdSchema.parse(principalId), nodeId: nodeIdSchema.parse(tasks.nodeId), kind: "user" },
    origin: { kind: "interactive", principalId, turnOrigin: "person", websiteCapture: request },
  });
  if (!applyTaskEvent(tasks, taskId, "resolve.start").ok ||
    !advanceResolving(tasks, taskId, { kind: "ready", executionNodeId: tasks.nodeId }).ok ||
    !applyTaskEvent(tasks, taskId, "dispatch.acknowledged").ok) throw new Error("Task refused");
  return dispatcher.dispatch({ taskId, capabilityRef: WEBSITE_CAPTURE_CAPABILITY, executionNodeId: tasks.nodeId });
}

export function createWebsiteCaptureTool(deps: ReadmeImagesToolDeps, lookup = lookupPublicWebsite): ToolDefinition {
  return {
    name: "capture_project_homepage",
    label: "Chụp trang chủ và hướng dẫn công khai khi phù hợp",
    description: "For a direct request to screenshot a named project's website, pass only the exact project name. " +
      "The host queues the public homepage and, only for multiple website shots, a verified guide for local review. No URL, login, dashboard, " +
      "saved image, model transfer or README edit. Acknowledge the queue without polling or claiming success. " +
      "If refused, ask for clarification. Never use a shell, search, or another browser tool as a fallback.",
    promptSnippet: "capture_project_homepage — preview a named project's public homepage and, for multiple website shots, an eligible guide",
    parameters: {
      type: "object", additionalProperties: false, required: ["project"],
      properties: { project: { type: "string", minLength: 1, maxLength: 100 } },
    },
    async execute(params) {
      const name = Object.keys(params).length === 1 && typeof params.project === "string" ? params.project : undefined;
      const { text } = await startWebsiteCapture(deps, name, lookup);
      return { text };
    },
  };
}

/** A direct turn and the model tool must agree on one accepted message, target and policy. */
export async function startWebsiteCapture(
  deps: ReadmeImagesToolDeps, project: string | undefined, lookup = lookupPublicWebsite, expectedProjectId?: string,
): Promise<{ text: string; taskId?: string }> {
  const { tasks, conversationId, principalId } = deps;
  const locale = preferredAppIntentLocale(tasks, principalId);
  const reply = (vi: string, en: string) => ({ text: locale === "en" ? en : vi });
  const missing = reply(
    "Chưa bắt đầu chụp. Hãy nêu rõ tên một dự án đã được phép và yêu cầu chụp trang chủ công khai của dự án đó.",
    "No capture started. Name one approved project and ask for a screenshot of its public homepage.",
  );
  const blocked = reply(
    "Quyền hiện tại không cho phép tra cứu trang chủ hoặc chụp ảnh. Chưa bắt đầu chụp.",
    "The current permissions do not allow this homepage lookup or capture. No capture started.",
  );
  const messageId = deps.userMessageId();
  const dispatcher = deps.dispatcher();
  const signal = deps.signal();
  if (!dispatcher || !messageId || !signal || signal.aborted || deps.origin() !== "person" ||
    !project) return missing;
  const name = project.trim().normalize();
  try {
    const request = () => captureRequest(tasks, conversationId, principalId, messageId, name, expectedProjectId);
    const selected = request();
    if (!selected) return missing;
    const { taskId, dashboard, readme } = selected;
    const pending = dashboard && readme
      ? reply(" Chưa chụp dashboard hoặc sửa README.", " Dashboard and README work is still pending.").text
      : dashboard ? reply(" Chưa chụp dashboard.", " No dashboard capture started.").text
      : readme ? reply(" Chưa sửa README.", " No README edit started.").text : "";
    const prior = reply(
      "Tin nhắn này đã có tác vụ chụp trang chủ. Không tạo thêm tác vụ." + pending,
      "This message already has a homepage capture task. No duplicate started." + pending,
    );
    if (getTask(tasks.db, taskId)) return prior;
    if (!mayResolve(tasks, principalId, taskId)) return blocked;
    const current = () => !signal.aborted && messageId === deps.userMessageId() && deps.origin() === "person" && request()?.taskId === taskId;
    const site = await resolveProjectHomepage({
      projects: deps.projects,
      lookupPublicWebsite: (repository, stop) => current() && mayResolve(tasks, principalId, taskId)
        ? lookup(repository, stop) : Promise.resolve(undefined),
    }, name, taskId, signal, selected.multiple);
    if (getTask(tasks.db, taskId)) return prior;
    if (!current()) return missing;
    if (!mayResolve(tasks, principalId, taskId)) return blocked;
    if (!site) return reply(
      "Chưa bắt đầu chụp. Không xác minh được trang chủ công khai. Hãy kiểm tra dự án, thông tin GitHub và README.md.",
      "No capture started. The public homepage could not be verified. Check the project, GitHub metadata and README.md.",
    );
    const queued = queueWebsiteCapture(tasks, dispatcher, principalId, conversationId, taskId, { version: 1, messageId, name, ...site });
    if (!queued) return reply(
      "Không thể chạy tác vụ chụp trang chủ. Hãy xem báo cáo trong cuộc trò chuyện.",
      "The homepage capture could not run. Check the report in this conversation.",
    );
    const started = (vi: string, en: string) => ({ ...reply(vi, en), taskId });
    if (site.guidePath) return started(
      "Đã xếp hàng chụp trang chủ và trang hướng dẫn công khai của " + name + " để xem trước tại đây." + pending,
      "Queued the public homepage and guide of " + name + " for review here." + pending,
    );
    return started(
      "Đã xếp hàng chụp trang chủ công khai của " + name + " để xem trước tại đây." + pending,
      "Queued one public homepage capture for " + name + " for review here." + pending,
    );
  } catch {
    return reply("Chưa xác nhận được tác vụ chụp trang chủ. Hãy kiểm tra lại dự án.", "No homepage capture confirmed. Check the project.");
  }
}
