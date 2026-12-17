import type { AppIntentLocale, MessageRecord } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";
import { latestMessages, listPersistentIntents, listProjects } from "@clarkcant/storage";

import { relativePaths, verifiedProjectAnswer, verifyProjectLocation, type ProjectFinderDeps } from "./project-finder.ts";
import { namedTimerProject } from "./scheduled-project-scope.ts";
import { imageToolScope, localProjectRequest } from "./tool-disclosure.ts";

const PROJECT_RETRY = "msg_project_retry";

/** A short correction to a host lookup stays local. A new request is still a new turn. */
export function projectCorrection(projects: ProjectFinderDeps, conversationId: string, text: string, acceptedId?: string) {
  const words = text.trim().normalize().replace(/[.!?。]+$/u, "").trim();
  if (!words || words.length > 512) return;
  const recent = latestMessages(projects.db, conversationId, acceptedId ? 2 : 1);
  if (acceptedId && recent[1]?.messageId !== acceptedId) return;
  const previous = recent[0];
  if (previous?.role !== "assistant" || previous.authorNodeId !== projects.nodeId || previous.delivery !== "accepted" ||
      !previous.messageId.startsWith(PROJECT_RETRY + "_")) return;
  const target = words.replace(/^(?:i meant?|no,? use|ý (?:tôi|mình) là|à không|không phải)[,\s]+/iu, "").trim();
  if (/^(?:try again|retry|thử lại|tìm lại|làm lại)$/iu.test(target)) return "";
  if (/^(?:[\p{L}\p{N}_@.~-]+|["“][^"”]+["”]|'[^']+'|(?:[^\s\\/]+)?[\\/].*)$/u.test(target)) return target;
  return namedProjects(projects, target).length ? target : undefined;
}

function namedProjects(projects: ProjectFinderDeps, name: string) {
  const key = name.normalize().toLowerCase();
  return listProjects(projects.db, projects.nodeId, -1).filter((project) =>
    [project.name, ...project.aliases].some((candidate) => candidate.normalize().toLowerCase() === key));
}

function localCorrectionLocation(projects: ProjectFinderDeps, words: string) {
  const name = words.replace(/^["“']|["”']$/gu, "");
  if (!name) return;
  if (/[\\/]/u.test(name)) return verifiedProjectAnswer(projects, { location: name });
  const matches = namedProjects(projects, name);
  const [project] = matches;
  if (!project || matches.length !== 1 || !verifyProjectLocation(projects, project.projectId).ok) return;
  return relativePaths(projects, project.path);
}

/** An exact local lookup never needs to inspect other directories or start general work. */
export function resolveLocalProject(
  projects: ProjectFinderDeps, owner: string, input: UserMessageInput, message: MessageRecord, locale: AppIntentLocale,
) {
  if (input.origin !== "person" || input.channelAuthority?.standing === "participant" ||
      (input.surface !== "composer" && input.surface !== "voice")) return;
  const kind = localProjectRequest(input.text);
  if (!kind) {
    if (input.attachmentRefs?.length || input.referenceBlocks?.length || input.principal.principalId !== owner ||
        input.principal.nodeId !== projects.nodeId) return;
    const words = projectCorrection(projects, message.conversationId, input.text, message.messageId);
    if (words === undefined) return;
    const location = localCorrectionLocation(projects, words);
    if (location) return { text: locale === "vi"
      ? `Đã xác minh “${location}” trong thư mục được phép. Chưa chạy tác vụ.`
      : `Verified “${location}” in the approved folder. No work started.` };
    return { messageId: projects.newId(PROJECT_RETRY), text: locale === "vi"
      ? "Mình chưa xác minh được thư mục. Hãy nói tên dự án hoặc đường dẫn trong thư mục được phép. Chưa chạy tác vụ."
      : "I couldn't verify that folder. Give the project name or a path in an approved folder. No work started." };
  }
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
    const resolve = () => namedTimerProject(projects, message.conversationId, owner, message.messageId);
    const bound = resolve();
    if (!bound) return { messageId: projects.newId(PROJECT_RETRY), text: locale === "vi"
      ? "Mình chưa xác minh được một kho Git duy nhất. Hãy kiểm tra thư mục được phép và tên dự án trước khi thử lại."
      : "I couldn't verify a single Git checkout. Check the approved folder and project name before trying again." };
    const { name } = bound;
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
    return { ...unclear, messageId: projects.newId(PROJECT_RETRY) };
  }
}
