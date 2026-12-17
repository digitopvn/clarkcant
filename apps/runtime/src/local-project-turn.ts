import type { AppIntentLocale, MessageRecord } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";
import { listPersistentIntents, listProjects } from "@clarkcant/storage";

import { relativePaths, type ProjectFinderDeps } from "./project-finder.ts";
import { exactProjectName } from "./project-name.ts";
import { namedTimerProject } from "./scheduled-project-scope.ts";
import { imageToolScope, localProjectRequest } from "./tool-disclosure.ts";

/** Require a name in the project slot. A file, a delay or a common word elsewhere cannot name a checkout. */
function namedTarget(projects: ProjectFinderDeps, request: string) {
  const text = request.normalize().toLowerCase();
  const names = new Set<string>();
  for (const project of listProjects(projects.db, projects.nodeId, -1)) {
    for (const value of [project.name, ...project.aliases]) {
      const name = value.normalize().toLowerCase();
      if (!name || name.length > 128 || !text.includes(name)) continue;
      for (const match of text.matchAll(exactProjectName(name))) {
        const before = text.slice(0, match.index).replace(/["“‘'`]/gu, "");
        const after = text.slice(match.index + name.length).replace(/["”’'`]/gu, "");
        const follows = /(?:^|\s)(?:project|repository|repo|kho git|dự án|du an)\s+(?:(?:called|named|tên|ten)\s+)?$/u.test(before) &&
          /^(?:$|\s*$|[.,;:!?\n]|\s+(?:and|on|in|at|for|to|with|trên|tren|và|va|để|de|rồi|roi|sau|lúc|luc)(?:\s|$))/u.test(after);
        if (follows || /^\s+(?:project|repo|repository)(?=\s|[.,;:!?]|$)/u.test(after)) names.add(value);
      }
    }
  }
  return names.size === 1 ? [...names][0] : undefined;
}

/** An exact local lookup never needs to inspect other directories or start general work. */
export function resolveLocalProject(
  projects: ProjectFinderDeps, owner: string, input: UserMessageInput, message: MessageRecord, locale: AppIntentLocale,
) {
  if (input.origin !== "person" || input.channelAuthority?.standing === "participant" ||
      (input.surface !== "composer" && input.surface !== "voice")) return;
  const kind = localProjectRequest(input.text);
  if (!kind) return;
  const images = imageToolScope(input.text, input.channel ?? "chat", input.attachmentRefs ?? []);
  if (images === "website") return;
  // Count explicit time expressions, not words such as "again" in a file name or a task description.
  const delays = input.text.match(/\b(?:in|after|and) (?:\d+|[a-z]+(?: [a-z]+)?) (?:minutes?|hours?)\b|(?:sau [\p{L}\d]+ (?:phút|giờ)|(?:phút|giờ) nữa)/giu);
  const slots = Math.max(1, delays?.length ?? 0);
  const unclear = { text: locale === "vi"
    ? "Mình chưa xác định được một dự án Git được phép. Hãy nói lại yêu cầu kèm tên chính xác của một dự án."
    : "I couldn't identify one approved Git project. Please repeat the request with its exact project name." };
  if (input.principal.principalId !== owner || input.principal.nodeId !== projects.nodeId) return unclear;
  try {
    const name = namedTarget(projects, input.text);
    if (!name) return unclear;
    const resolve = () => namedTimerProject(projects, message.conversationId, owner, message.messageId, name);
    const bound = resolve();
    if (!bound) return { text: locale === "vi"
      ? "Mình chưa xác minh được một kho Git duy nhất. Hãy kiểm tra thư mục được phép và tên dự án trước khi thử lại."
      : "I couldn't verify a single Git checkout. Check the approved folder and project name before trying again." };
    const location = relativePaths(projects, bound.path);
    if (kind === "lookup") return { text: locale === "vi"
      ? `Đã tìm thấy dự án Git “${name}” tại “${location}” trong thư mục được phép. Mình chỉ xác minh vị trí, chưa đọc mã hay thay đổi tệp.`
      : `Found the Git project “${name}” at “${location}” inside the approved folder. I only checked its location. I haven't read code or changed files.` };
    return {
      text: locale === "vi" ? "Chưa có mô hình để đặt lịch. Mình chưa tạo lịch." : "No model is available to set up the timer. Nothing was scheduled.",
      timer: {
        name,
        current: () => {
          try {
            // A provider retry can paraphrase the goal or vary the delay. It cannot turn one request
            // into two edits. Explicitly distinct delays still use the automation service's creation keys.
            const created = listPersistentIntents(projects.db, owner, { includeRemoved: true }).filter((intent) =>
              intent.conversationId === message.conversationId && intent.localProjectRequest?.messageId === message.messageId);
            if (created.length >= slots) return false;
            const live = resolve();
            return live?.projectId === bound.projectId && live.repositoryId === bound.repositoryId && live.path === bound.path;
          } catch {
            return false;
          }
        },
      },
    };
  } catch {
    return unclear;
  }
}
