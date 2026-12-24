import { readNameCorrection, referenceToken, type AppIntentLocale, type ComposerReference, type MessageRecord } from "@clarkcant/contracts";
import { FOLDER_RETRY, type UserMessageInput } from "@clarkcant/core";
import { latestMessages, listPersistentIntents, listProjects } from "@clarkcant/storage";

import { isFolderOption, PROJECT_LOOKUP_QUESTION } from "./interactions.ts";
import { questionBlocks } from "./notice-actions.ts";
import {
  findProjectById, indexedFolderOption, indexedFolderOptionById, indexedProjectIdAtLocation, matchesProjectName,
  relativePaths, type ProjectFinderDeps,
} from "./project-finder.ts";
import { namedTimerProject, ownerProjectRequest, verifiedLocalCheckout } from "./scheduled-project-scope.ts";
import { imageToolScope, localProjectRequest } from "./tool-disclosure.ts";
import { correctionBesideCommandLimit } from "./turn-command-limit.ts";

export const PROJECT_RETRY = "msg_project_retry";
const RETRY_SCOPES = [PROJECT_RETRY, FOLDER_RETRY] as const;

/** A verified result still accepts an explicit correction, but no longer expects a bare answer. */
export function verifiedLookupId(projects: ProjectFinderDeps, scope: typeof RETRY_SCOPES[number], questionId?: string) {
  return projects.newId(scope + "_verified") + (questionId ? "_" + questionId : "");
}

/** Retain the host question ID, never the supplied path or a provider's option ID. */
export function folderRetryId(projects: ProjectFinderDeps, questionId?: string) {
  return projects.newId(FOLDER_RETRY) + (questionId ? "_" + questionId : "");
}

/** Identify the host's prompt even before a spoken answer is complete enough to classify. */
export function currentProjectPrompt(projects: ProjectFinderDeps, conversationId: string) {
  const [previous] = latestMessages(projects.db, conversationId, 1);
  return projectPrompt(projects, previous);
}

/** Whether this message is the host asking for a project again, or reporting the one it verified. */
export function projectPrompt(projects: ProjectFinderDeps, previous: MessageRecord | undefined) {
  if (previous?.role !== "assistant" || previous.authorNodeId !== projects.nodeId || previous.delivery !== "accepted") return;
  const scope = RETRY_SCOPES.find((prefix) => previous.messageId.startsWith(prefix + "_"));
  if (!scope) return;
  // A model reply (even a partial one) can be corrected, but doesn't make the next
  // greeting a folder name. Only an unanswered retry accepts a bare name.
  const explicitOnly = previous.messageId.startsWith(scope + "_verified_") ||
    previous.blocks.some((block) => block.type === "system-card" && block.modelNote !== undefined);
  return { scope, messageId: previous.messageId, explicitOnly };
}

/** The whole name in a direct search for one project, in the letters it was given in. */
export function soughtProjectName(text: string): string | undefined {
  return /^(?:(?:find|locate) (?:the )?(?:local )?(?:git )?(?:project|repository|repo)|tìm (?:dự án|kho git)) (.+?)(?: on this (?:machine|computer)| trên máy này)?[.!?]?$/iu
    .exec(text.trim().normalize().replace(/ +/gu, " "))?.[1];
}

/** Only a direct search for this whole name can be corrected. The stored sentence may already
 * be normalized, so it can bind a correction but never supply the spelling to save. */
export function missedProjectName(projects: ProjectFinderDeps, owner: string, conversationId: string, alias: string) {
  const [request, reply] = latestMessages(projects.db, conversationId, 2);
  const prompt = projectPrompt(projects, reply);
  if (prompt?.scope !== PROJECT_RETRY || prompt.explicitOnly || request?.blocks.length !== 1 ||
      !ownerProjectRequest(projects, conversationId, owner, request.messageId)) return;
  const [block] = request.blocks;
  if (block?.type !== "text" || block.content.length > 512) return;
  const name = soughtProjectName(block.content)?.toLowerCase();
  const confirmed = alias.trim().normalize().replace(/ +/gu, " ").toLowerCase();
  if (name !== confirmed && name !== `"${confirmed}"` && name !== `“${confirmed}”`) return;
  return { requestId: request.messageId, promptId: prompt.messageId };
}

/** Trim the rendered token only. The selected label still has to match the live name exactly. */
export function isProjectToken(text: string, reference: ComposerReference | undefined) {
  return reference?.kind === "project" && text.trim() === referenceToken(reference).trim();
}

/** A short correction to a host lookup stays local. A new request is still a new turn. */
export function projectCorrection(
  projects: ProjectFinderDeps, owner: string, conversationId: string,
  input: Pick<UserMessageInput, "text" | "principal" | "origin" | "surface" | "attachmentRefs" | "referenceBlocks" | "channelAuthority">,
  prompt = currentProjectPrompt(projects, conversationId),
) {
  if (input.origin !== "person" || input.channelAuthority?.standing === "participant" ||
      (input.surface !== "composer" && input.surface !== "voice") || input.attachmentRefs?.length ||
      input.principal.principalId !== owner || input.principal.nodeId !== projects.nodeId) return;
  const chip = input.referenceBlocks?.[0]?.reference;
  if (input.referenceBlocks?.length && (input.surface !== "composer" || input.referenceBlocks.length !== 1 ||
      !isProjectToken(input.text, chip))) return;
  const raw = input.text.trim().normalize();
  if (!raw || raw.length > 512) return;
  if (!prompt) return;
  const { scope, messageId } = prompt;
  const start = messageId.indexOf("_" + PROJECT_LOOKUP_QUESTION);
  const questionId = scope === FOLDER_RETRY && start >= 0 ? messageId.slice(start + 1) : undefined;
  const retry = { scope, questionId, messageId };
  if (chip?.kind === "project") return { ...retry, name: chip.label, projectId: chip.projectId };
  const trimmed = correctionBesideCommandLimit(raw);
  // A folder path may itself contain words such as "find/project".
  const folderPath = scope === FOLDER_RETRY && /[\\/]/u.test(trimmed);
  if (!folderPath && localProjectRequest(input.text)) return;
  const dot = scope === FOLDER_RETRY && (trimmed === "." || trimmed === "..");
  const words = dot ? trimmed : trimmed.replace(/[.!?。]+$/u, "").trim();
  if (!words) return;
  const name = correctionTarget(projects, words, prompt.explicitOnly);
  if (name === undefined) return;
  return { ...retry, name, projectId: undefined };
}

function correctionTarget(projects: ProjectFinderDeps, words: string, explicitOnly: boolean) {
  // "Không phải atlas" says which one it is not, and "không phải, atlas" which one it is.
  if (/^(?:à )?không phải (?=\S)/iu.test(words) && readNameCorrection(words) === undefined) return;
  return openedCorrection(projects, words, explicitOnly) ?? wordedCorrection(projects, words, explicitOnly);
}

/** Any other way of saying the right name. Only a project that is there: these openers begin many other sentences too. */
function wordedCorrection(projects: ProjectFinderDeps, words: string, explicitOnly: boolean): string | undefined {
  const read = readNameCorrection(words);
  if (read === undefined || (explicitOnly && !read.corrected)) return undefined;
  return namedProjects(projects, read.name).length > 0 ? read.name : undefined;
}

function openedCorrection(projects: ProjectFinderDeps, words: string, explicitOnly: boolean) {
  const target = words.replace(/^(?:i meant?|no,? use|ý (?:tôi|mình) là|à không|không phải)[,\s]+/iu, "").trim();
  if (/^(?:try again|retry|thử lại|tìm lại|làm lại)$/iu.test(target)) return "";
  if (explicitOnly && words === target) return;
  // Speech recognition may finalize before the closing quote. Never guess the rest of the path.
  if (/[\\/]/u.test(target) && /^(?:["“][^"”]*|'[^']*)$/u.test(target)) return "";
  if (/^(?:[\p{L}\p{N}_@.~-]+|["“][^"”]+["”]|'[^']+'|(?:[^\s\\/]+)?[\\/]\S*)$/u.test(target)) return target;
  // A correction prefix can also introduce an unrelated request. For unknown
  // multiword names require a project noun, a quoted name or a proper name.
  if (words !== target) {
    const explicit = /^(?:(?:the )?project|dự án) +(.+)$/iu.exec(target);
    if (explicit) return explicit[1];
    if (/^[\p{Lu}\p{N}][\p{L}\p{M}\p{N}_.-]*(?: +[\p{Lu}\p{N}][\p{L}\p{M}\p{N}_.-]*)+$/u.test(target)) return target;
  }
  return namedProjects(projects, target).length ? target : undefined;
}

function namedProjects(projects: ProjectFinderDeps, name: string) {
  return listProjects(projects.db, projects.nodeId, -1).filter((project) => matchesProjectName(project, name));
}

function localCorrection(projects: ProjectFinderDeps, correction: NonNullable<ReturnType<typeof projectCorrection>>) {
  const { scope, projectId } = correction;
  const lookup = scope === FOLDER_RETRY ? findProjectById : verifiedLocalCheckout;
  try {
    // A chosen project must still have its exact label. Never fall back to a namesake or alias.
    if (projectId !== undefined) {
      const project = lookup(projects, projectId);
      return project?.name === correction.name ? { projectId, location: relativePaths(projects, project.path) } : undefined;
    }
    const name = correction.name.replace(/^["“']|["”']$/gu, "");
    if (!name) return;
    const path = /[\\/]/u.test(name) || scope === FOLDER_RETRY && (name === "." || name === "..");
    const matches = path ? [] : namedProjects(projects, name);
    const id = path ? indexedProjectIdAtLocation(projects, name) : matches.length === 1 ? matches[0]?.projectId : undefined;
    const project = id && lookup(projects, id);
    return project && (path || matchesProjectName(project, name))
      ? { projectId: project.projectId, location: relativePaths(projects, project.path) } : undefined;
  } catch {
    // A checkout can disappear between the directory and metadata checks.
    return;
  }
}

// Changing the approved roots can rename a choice without changing the directory.
// A stale card can only verify an identity it actually offered, even under a new label.
function currentChoice(projects: ProjectFinderDeps, conversationId: string, questionId: string, location: string, projectId?: string) {
  const card = questionBlocks(projects.db, conversationId, questionId)
    .find((block) => block.type === "question-card" && block.questionId === questionId);
  if (card?.type !== "question-card") return false;
  const folders = card.options.filter(isFolderOption);
  if (!folders.length) return true;
  const current = projectId === undefined ? indexedFolderOption(projects, location) : indexedFolderOptionById(projects, projectId);
  if (!current || current.label !== location) return false;
  if (folders.some(({ id }) => id === current.id)) return true;
  // A new name is safe when every earlier option still resolves to its own directory.
  return folders.every(({ id, label }) => indexedFolderOption(projects, label)?.id === id);
}

export function resolveProjectCorrection(
  projects: ProjectFinderDeps, owner: string, input: UserMessageInput, locale: AppIntentLocale,
) {
  const correction = projectCorrection(projects, owner, input.conversationId, input);
  if (!correction) return;
  const { scope, name, questionId } = correction;
  const found = localCorrection(projects, correction);
  const location = found?.location;
  const receipt = /[\\/]/u.test(input.text)
    ? { userText: locale === "vi" ? "Mình đã chọn thư mục." : "I selected a folder." } : {};
  if (found && location && (!questionId || currentChoice(projects, input.conversationId, questionId, location, correction.projectId))) {
    const label = location === "." && correction.projectId !== undefined ? name : location;
    return { ...receipt, messageId: verifiedLookupId(projects, scope, questionId),
      // Only a project looked up by name was heard as a name. A chosen folder has none to learn.
      ...(scope === PROJECT_RETRY && { projectId: found.projectId }), text: locale === "vi"
      ? `Đã xác minh “${label}” trong thư mục được phép. Chưa chạy tác vụ.`
      : `Verified “${label}” in the approved folder. No work started.` };
  }
  const messageId = scope === FOLDER_RETRY ? folderRetryId(projects, questionId) : projects.newId(scope);
  return { ...receipt, messageId, text: locale === "vi"
    ? "Mình chưa xác minh được thư mục. Hãy nói tên dự án hoặc đường dẫn trong thư mục được phép. Chưa chạy tác vụ."
    : "I couldn't verify that folder. Give the project name or a path in an approved folder. No work started." };
}

/** An exact local lookup never needs to inspect other directories or start general work. */
export function resolveLocalProject(
  projects: ProjectFinderDeps, owner: string, input: UserMessageInput, message: MessageRecord, locale: AppIntentLocale,
) {
  const kind = localProjectRequest(input.text);
  if (!kind) return;
  // Only the person's composer and voice can bind a checkout or a timer. Other
  // requests still need a scoped model turn, never an installed task runner.
  if (input.origin !== "person" || input.channelAuthority?.standing === "participant" ||
      (input.surface !== "composer" && input.surface !== "voice")) {
    return { scopedModel: true as const, text: locale === "vi"
      ? "Chưa có mô hình để tìm dự án. Hãy gửi lại yêu cầu trong ứng dụng kèm tên chính xác của dự án trong thư mục được phép. Chưa chạy tác vụ."
      : "No model is available to find the project. Ask again in the app with the exact project name in an approved folder. No work started." };
  }
  // The person's website request has a dedicated host path. Other callers must
  // reach the model's website tool restrictions before any task runner.
  if (imageToolScope(input.text, input.channel ?? "chat", input.attachmentRefs ?? []) === "website") return;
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
    if (kind === "lookup") return { messageId: verifiedLookupId(projects, PROJECT_RETRY), text: locale === "vi"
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
