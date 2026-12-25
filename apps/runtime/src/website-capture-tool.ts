import { createHash } from "node:crypto";

import {
  conversationIdSchema, type IntentOrigin, nodeIdSchema, principalIdSchema, taskIdSchema, websiteReviewIntent,
} from "@clarkcant/contracts";
import {
  advanceResolving, applyTaskEvent, createTask, decideExecution, readExecutionPolicy, type TaskServiceDeps,
} from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import { getTask, listProjects, messageById } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { WEBSITE_CAPTURE_CAPABILITY } from "./browser-capabilities.ts";
import { personTextOf } from "./browser-task-tool.ts";
import { mentionsProject } from "./project-name.ts";
import { isPricingPath, lookupPublicWebsite, resolveProjectHomepage } from "./project-website.ts";
import type { ReadmeImagesToolDeps } from "./readme-images-tool.ts";
import type { TaskDispatcher } from "./task-dispatch.ts";
import { type CaptureWords, readCaptureWords } from "./website-capture-words.ts";

export type CaptureRequest = NonNullable<Extract<IntentOrigin, { kind: "interactive" }>["websiteCapture"]>;

/** Neither an attached document nor a remote participant can request a local review action. */
export function acceptedWebsiteReviewIntent(
  deps: TaskServiceDeps, conversationId: string, principalId: string, messageId: string, reviewConversationId: string,
  /** How many pictures the review shows, for “the last one”. */
  count?: number,
) {
  const record = messageById(deps.db, conversationId, messageId);
  if (!record || record.hostWritten || record.delivery !== "accepted" || record.origin !== "person" ||
    (record.authorPrincipalId !== undefined && record.authorPrincipalId !== principalId) ||
    reviewConversationId !== conversationId || record.blocks.some((block) => block.type !== "text")) return;
  return websiteReviewIntent(personTextOf([record], deps.nodeId), count);
}

/** A review may produce only one replacement, even when reopened or submitted on a second surface. */
export function websiteRetakeRequested(
  deps: TaskServiceDeps, conversationId: string, principalId: string, messageId: string, retake: NonNullable<CaptureRequest["retake"]>,
) {
  const { review } = retake;
  const asked = acceptedWebsiteReviewIntent(deps, conversationId, principalId, messageId, review.conversationId, review.shots.length);
  if (!asked || asked === "clarify" || "dashboardRetry" in asked || asked.index !== retake.index ||
    asked.withoutSidebar !== retake.withoutSidebar || asked.chartOnly !== retake.chartOnly) return;
  const key = [deps.nodeId, principalId, conversationId, review.taskId, review.cardId, WEBSITE_CAPTURE_CAPABILITY];
  return taskIdSchema.parse("task_" + createHash("sha256").update(JSON.stringify(key)).digest("hex"));
}

const saidWords = (input: string) => input.normalize().toLowerCase().trim().replace(/\s+/gu, " ");

function captureWords(text: string, name?: string): CaptureWords | undefined {
  return text.length > 512 || text.includes("@") ? undefined : readCaptureWords(text, name);
}

/**
 * Resolve the person's own wording against the local index. Do not choose between projects: a request that names none is
 * about a project only when this computer knows exactly one.
 */
export function captureTarget(deps: Pick<TaskServiceDeps, "db" | "nodeId">, input: string) {
  const text = saidWords(input);
  let selected: { projectId: string; name: string; names: string[]; words: CaptureWords } | undefined;
  const projects = listProjects(deps.db, deps.nodeId, -1);
  for (const project of projects) {
    const names = [project.name, ...project.aliases];
    for (const name of names) {
      const words = captureWords(text, name.normalize().toLowerCase());
      if (!words) continue;
      if (selected) return;
      selected = { projectId: project.projectId, name, names, words };
      break;
    }
  }
  const [only] = projects;
  if (selected || !only || projects.length > 1) return selected;
  const words = captureWords(text);
  return words && !words.named ? { projectId: only.projectId, name: only.name, names: [only.name, ...only.aliases], words } : undefined;
}

/** What to say when no capture starts: what is missing, and a sentence that works. */
export function captureClarification(deps: Pick<TaskServiceDeps, "db" | "nodeId">, input: string, en: boolean): string {
  const projects = listProjects(deps.db, deps.nodeId, -1);
  const known = projects.map((project) => project.name).filter((name) => /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]{0,40}$/u.test(name));
  const mentioned = known.filter((name) => mentionsProject(input, name));
  const [example = "Multix"] = mentioned.length > 0 ? mentioned : known;
  const sentence = en
    ? `“Take a screenshot of the ${example} homepage and pricing page for the README.”`
    : `“Chụp trang chủ và trang giá của ${example} để đưa vào README.”`;
  if (mentioned.length === 1) return en
    ? `No capture started. I can take the homepage, one guide and the pricing page of ${example}, and nothing else in the same message. For example: ${sentence}`
    : `Chưa bắt đầu chụp. Clark chụp được trang chủ, một trang hướng dẫn và trang giá của ${example}, và chỉ nhận việc đó trong một tin nhắn. Ví dụ: ${sentence}`;
  if (mentioned.length > 1) return en
    ? `No capture started. Name one project at a time. For example: ${sentence}`
    : `Chưa bắt đầu chụp. Mỗi lần hãy nêu một dự án. Ví dụ: ${sentence}`;
  const list = known.slice(0, 4).join(", ") + (known.length > 4 ? ", …" : "");
  return en
    ? "No capture started. Name one approved project and ask for a screenshot of its public website." +
      (list === "" ? "" : ` Projects on this computer: ${list}. For example: ${sentence}`)
    : "Chưa bắt đầu chụp. Hãy nêu tên một dự án được phép và yêu cầu chụp trang web công khai của dự án đó." +
      (list === "" ? "" : ` Các dự án trên máy này: ${list}. Ví dụ: ${sentence}`);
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
  const text = saidWords(personTextOf([record], deps.nodeId));
  const exact = name.normalize().toLowerCase();
  const selected = captureTarget(deps, text);
  if (!selected || !selected.names.some((word) => word.normalize().toLowerCase() === exact) ||
      (expectedProjectId !== undefined && selected.projectId !== expectedProjectId)) return;
  const words = selected.words.named ? captureWords(text, exact) : selected.words;
  if (!words) return;
  const { multiple, dashboard, readme, pricing, order } = words;
  const key = [deps.nodeId, principalId, conversationId, messageId, WEBSITE_CAPTURE_CAPABILITY];
  const taskId = taskIdSchema.parse("task_" + createHash("sha256").update(JSON.stringify(key)).digest("hex"));
  return { taskId, multiple, dashboard, readme, pricing, order };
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
    const page = origin + (retake.review.shots[retake.index]?.slot === "section" ? guidePath : "/");
    const number = retake.index + 1;
    return locale === "en"
      ? `Retake screenshot ${number} of ${name} at ${page}${retake.chartOnly ? ", only the chart" : ""}${retake.withoutSidebar ? " without the sidebar" : ""}. Keep the other images unchanged. Preview only. No saving, sending or README edit.`
      : `Chụp lại ảnh số ${number} của ${name} tại ${page}${retake.chartOnly ? ", chỉ lấy biểu đồ" : ""}${retake.withoutSidebar ? ", bỏ thanh bên" : ""}. Giữ nguyên các ảnh khác. Chỉ xem trước. Không lưu, gửi ảnh hay sửa README.`;
  }
  if (guidePath && alternateGuidePath) return locale === "en"
    ? `Capture the public homepage of ${name} at ${origin} and the guide at ${origin}${guidePath}. If unavailable, try ${origin}${alternateGuidePath} once. Preview only. No dashboard, saving, sending or README edit.`
    : `Chụp trang chủ công khai của ${name} tại ${origin} và hướng dẫn tại ${origin}${guidePath}. Nếu không chụp được, thử một lần tại ${origin}${alternateGuidePath}. Chỉ xem trước. Không mở dashboard, lưu, gửi ảnh hay sửa README.`;
  const page = guidePath && isPricingPath(guidePath) ? { en: "pricing page", vi: "trang giá" } : { en: "guide", vi: "hướng dẫn" };
  if (guidePath) return locale === "en"
    ? "Capture the public homepage of " + name + " at " + origin + " and the " + page.en + " at " + origin + guidePath +
      " for local review. Do not open the dashboard, save or send images, or edit the README."
    : "Chụp trang chủ công khai của " + name + " tại " + origin + " và " + page.vi + " tại " + origin + guidePath +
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
  const blocked = reply(
    "Quyền hiện tại không cho phép tra cứu trang chủ hoặc chụp ảnh. Chưa bắt đầu chụp.",
    "The current permissions do not allow this homepage lookup or capture. No capture started.",
  );
  const messageId = deps.userMessageId();
  const record = messageId === undefined ? undefined : messageById(tasks.db, conversationId, messageId);
  const missing = { text: captureClarification(tasks, record ? personTextOf([record], tasks.nodeId) : "", locale === "en") };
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
    }, name, taskId, signal, selected.pricing ? "pricing" : selected.multiple);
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
    if (site.guidePath && isPricingPath(site.guidePath)) return started(
      "Đã xếp hàng chụp trang chủ và trang giá công khai của " + name + " để xem trước tại đây." + pending,
      "Queued the public homepage and pricing page of " + name + " for review here." + pending,
    );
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
