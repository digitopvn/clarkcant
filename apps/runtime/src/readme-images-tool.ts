import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import {
  conversationIdSchema, nodeIdSchema, principalIdSchema, taskIdSchema, type AttachmentRef, type IntentOrigin, type MessageRecord, type TaskState, type TurnOrigin,
} from "@clarkcant/contracts";
import {
  advanceResolving, applyTaskEvent, createTask, decideExecution, readExecutionPolicy, type TaskServiceDeps,
} from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import {
  CONTROLLED_CODE_TASK, foreignOwner, inspectionGit, inspectReadmeSource, managedBranchFor, managedRepositoryId,
  readmeImagesPresent,
} from "@clarkcant/project-work";
import { allRows, getConversation, getTask, listProjects, messageById } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { resolveAttachmentRefs } from "./attachments.ts";
import { personTextOf } from "./browser-task-tool.ts";
import { isWithinRoot } from "./path-roots.ts";
import { verifyProject, type ProjectFinderDeps } from "./project-finder.ts";
import { projectOwnerAnswer } from "./project-owner-text.ts";
import type { TaskDispatcher } from "./task-dispatch.ts";

export type ImageRequest = NonNullable<Extract<IntentOrigin, { kind: "interactive" }>["readmeImages"]>;

export interface ReadmeImagesToolDeps {
  tasks: TaskServiceDeps;
  projects: ProjectFinderDeps;
  conversationId: string;
  principalId: string;
  userMessageId: () => string | undefined;
  signal: () => AbortSignal | undefined;
  origin: () => TurnOrigin | undefined;
  dispatcher: () => TaskDispatcher | undefined;
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function readmeTaskId(nodeId: string, principalId: string, conversationId: string, messageId: string) {
  return taskIdSchema.parse("task_" + hash([nodeId, principalId, conversationId, messageId, "readme-images:1"]));
}

/** An intermediate directory can be a junction outside a lexically approved workspace. */
export function ownsReadmeProject(projects: ProjectFinderDeps, path: string): boolean {
  const physical = realpathSync.native(path);
  return projects.roots().some((root) => {
    try {
      return isWithinRoot(root, path) && isWithinRoot(realpathSync.native(root), physical);
    } catch {
      return false;
    }
  });
}

/** Said at the end without changing what is asked. A project may be called such a word, so both readings are kept. */
const PLEASE = "(?:,? (?:nhé|nha|nhen|nhe|đi|với|luôn|please|thanks|(?:giúp|giùm|gium|hộ)(?: (?:mình|tôi|em|minh))?))";
const UNMARKED: Record<string, string> = {
  them: "thêm", chen: "chèn", dua: "đưa", gan: "gắn", nhet: "nhét", dan: "dán", vao: "vào", vo: "vô", len: "lên", may: "mấy", cac: "các",
  nhung: "những", anh: "ảnh", hinh: "hình", tam: "tấm", buc: "bức", cai: "cái", nay: "này", vua: "vừa", chup: "chụp", roi: "rồi", ca: "cả",
};

/** A person who writes without the marks says the same. The project's name is never read that way. */
function withMarks(request: string): string {
  const place = /[^\p{ASCII}]/u.test(request) ? null : / (?:vao|vo|len) /u.exec(request);
  if (!place) return request;
  const until = place.index + place[0].length;
  return request.slice(0, until).replace(/[a-z]+/gu, (word) => UNMARKED[word] ?? word) +
    request.slice(until).replace(/\breadme cua /u, "readme của ").replace(/\b(readme (?:của )?)du an /u, "$1dự án ");
}

/** Recognize a placement before routing. Check the exact count when binding the stored selection. */
export function readmePlacement(text: string, count?: number) {
  let request = withMarks(text.normalize().toLowerCase().trim().replace(/\s+/gu, " ").replace(/\bread\s?me(?:\.md)?\b/gu, "readme"));
  const polite = /^((?:(?:hey |hi )?clark,? )?)(?:can|could|would|will) you (?:please )?/u;
  if (polite.test(request)) request = request.replace(polite, "$1").replace(/\?$/, "");
  request = request.replace(/[.!]$/, "").replace(/^((?:(?:hey |hi )?clark,? )?)i (?:want|need) (?=these|those|the |both|all )/u, "$1put ");
  const action = /^(?:(?:(?:hey|hi) )?clark(?: ơi)?,? )?(?:(?:please|hãy|(?:giúp|giùm|nhờ)(?: (?:mình|tôi|em))?|làm ơn) )?(add|append|include|insert|put|embed|place|use|drop|thêm|chèn|đưa|gắn|bổ sung|nhét|dán|bỏ|cho) /u.exec(request);
  if (!action) return;
  // “Bỏ … trong README” and “drop … in the README” may just as well mean to take them out.
  const where = action[1] === "bỏ" || action[1] === "drop" ? "into|vào|vô" : "to|in|into|on|vào|vô|trong|lên";
  const [, selection, destination] = new RegExp(`^(.+?) (?:${where}) (.+)$`, "u").exec(request.slice(action[0].length)) ?? [];
  if (!selection || !destination || !/\breadme\b/u.test(destination)) return;
  const units = ["one một", "two hai", "three ba", "four bốn", "five năm", "six sáu", "seven bảy", "eight tám"];
  const counts = count === undefined ? units.flatMap((unit, i) => [String(i + 1), ...unit.split(" ")])
    : [String(count), ...(units[count - 1]?.split(" ") ?? [])];
  const words = selection.replace(/^(?:those|the|these) same /u, "these ").replace(/ (?:vừa|mới) (?:rồi|chọn|gửi|chụp|chụp xong)$/u, " này")
    .replace(/^(?:both|cả)(?: of)?(?= (?!2 |hai ))/u, "2").replace(/^cả /u, "").split(" ");
  if (!words.some((word) => /^(these|this|all|images?|photos?|pictures?|screenshots?|files?|pngs?|ảnh|hình|tấm|bức|tệp)$/u.test(word))) return;
  if (!words.every((word) => counts.includes(word) ||
    /^(these|the|this|my|all|selected|attached|images?|photos?|pictures?|screenshots?|files?|pngs?|mấy|các|những|ảnh|hình|tấm|bức|cái|chụp|màn|tệp|này|đã|chọn|đính|kèm)$/u.test(word))) return;
  if (words.includes("this") && count !== undefined && count !== 1) return;
  return destination;
}

/** Words such as "The" and "Project" can be part of a real name. Keep both readings until lookup. */
function projectsInPlacement(text: string, count: number) {
  const destination = readmePlacement(text, count);
  if (!destination) return new Set<string>();
  const before = new RegExp(`^(.+) readme${PLEASE}*$`, "u").exec(destination);
  const after = /^(?:(?:the|file|tệp) )?readme (?:for |of |của |cho |dự án |project )?(.+)$/u.exec(destination);
  const raw = before?.[1] ?? after?.[1];
  if (!raw) return new Set<string>();
  const names = new Set([raw]);
  const optional = (pattern: RegExp) => {
    for (const name of [...names]) names.add(name.replace(pattern, ""));
  };
  if (before) {
    optional(/^(?:the|file|tệp) /u);
    optional(/['’]s$/u);
  } else {
    optional(/^(?:the|dự án|project) /u);
    for (let more = 0; more < 3; more++) optional(new RegExp(PLEASE + "$", "u"));
  }
  optional(/ project$/u);
  for (const name of names) {
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,99}$/u.test(name) || /\breadme\b/u.test(name) ||
      /^(?:the|file|tệp|project|dự án)$/u.test(name) || new RegExp(`^${PLEASE}+$`, "u").test(" " + name)) names.delete(name);
  }
  return names;
}

/** Both a correction and a draft require the entire destination to match one indexed project. */
export function readmeDestination(tasks: Pick<TaskServiceDeps, "db" | "nodeId">, text: string, count: number) {
  const names = projectsInPlacement(text, count);
  if (!names.size) return;
  const matches = listProjects(tasks.db, tasks.nodeId, -1).filter((project) =>
    [project.name, ...project.aliases].some((word) => names.has(word.normalize().toLowerCase())));
  return matches.length === 1 ? matches[0]?.projectId : undefined;
}

/** Re-read the exact ordered selection, even when a newer turn has already arrived. */
export function readmeRequest(tasks: TaskServiceDeps, conversationId: string, messageId: string, principalId: string) {
  const record = messageById(tasks.db, conversationId, messageId);
  if (!record || record.messageId !== messageId || record.conversationId !== conversationId || record.hostWritten ||
    record.delivery !== "accepted" || (record.authorPrincipalId !== undefined && record.authorPrincipalId !== principalId) ||
    (record.origin !== undefined && record.origin !== "person")) return;
  const text = personTextOf([record], tasks.nodeId).normalize();
  if (!/\bread\s?me\b/iu.test(text)) return;
  const refs = record.blocks.flatMap((block) => block.type === "attachment" ? [block.attachment] : []);
  if (!refs.length || refs.length > 8 || refs.some((ref) => ref.kind !== "image" || ref.mime !== "image/png") ||
      refs.reduce((sum, ref) => sum + ref.sizeBytes, 0) > 8 * 1024 * 1024) return;
  const taskId = readmeTaskId(tasks.nodeId, principalId, conversationId, messageId);
  const selection = hash([text, refs.map((ref) => [ref.attachmentId, ref.sha256, ref.filename])]);
  return { taskId, text, selection, count: refs.length, record, refs };
}

/** The accepted message and its blobs can outlive the owner's attachment grants. */
export function currentReadmeSelection(
  tasks: TaskServiceDeps, conversationId: string, principalId: string, refs: readonly AttachmentRef[],
) {
  if (getConversation(tasks.db, conversationId)?.homeNodeId !== tasks.nodeId) return false;
  const live = resolveAttachmentRefs({ db: tasks.db, conversationId, principalId, ids: refs.map((ref) => ref.attachmentId) });
  return live.ok && isDeepStrictEqual(live.refs, refs);
}

/** The selected images a draft adds. The ones its README already showed are neither written nor removed. */
export function readmeImagesToAdd(request: ImageRequest, refs: readonly AttachmentRef[]): AttachmentRef[] {
  return refs.filter(({ sha256 }) => !request.present?.some((digest) => digest === sha256));
}

/** A draft that ends by itself or on the person's answer. One asked to stop, or whose end is not known, is neither. */
const BEING_MADE: ReadonlySet<TaskState> = new Set([
  "queued", "resolving", "waiting_capability", "waiting_approval", "dispatched", "running", "verifying",
]);

/**
 * A draft of exactly these images on this very revision: one still being made or waiting for the person, or a finished
 * one still in its own checkout. Asking again after a lost answer finds it instead of making a second one. One the
 * person has undone or stopped, or whose checkout is gone, does not count.
 */
async function earlierDraft(
  tasks: TaskServiceDeps, conversationId: string, principalId: string, path: string,
  wanted: Pick<ImageRequest, "projectId" | "head" | "branch">, refs: readonly AttachmentRef[], signal: AbortSignal,
) {
  const drafts = allRows<{ task_id: string }>(tasks.db,
    "SELECT task_id FROM tasks WHERE conversation_id = ? AND origin IS NOT NULL ORDER BY created_at DESC", conversationId)
    .flatMap(({ task_id: id }) => getTask(tasks.db, id) ?? []);
  const undone = new Set(drafts.flatMap(({ origin }) =>
    origin?.kind === "interactive" && origin.readmeUndo ? [origin.readmeUndo.taskId as string] : []));
  const same = drafts.find(({ taskId, state, origin }) => {
    const request = origin?.kind === "interactive" ? origin.readmeImages : undefined;
    if ((state !== "succeeded" && !BEING_MADE.has(state)) || undone.has(taskId) || !request) return false;
    const { projectId, repositoryId, head, branch } = request;
    // The repository's identity is bound to each task, so it is worked out again for that one.
    const earlier = isDeepStrictEqual({ projectId, head, branch }, wanted) && managedRepositoryId(taskId, path) === repositoryId &&
      readmeRequest(tasks, conversationId, request.messageId, principalId);
    return earlier && earlier.taskId === taskId &&
      isDeepStrictEqual(earlier.refs.map((ref) => ref.sha256), refs.map((ref) => ref.sha256));
  });
  if (!same) return;
  if (same.state !== "succeeded") return { taskId: same.taskId, ready: false };
  const checkouts = await inspectionGit(["worktree", "list", "--porcelain"], path, signal);
  const checkout = checkouts.split(/\r?\n\r?\n/).find((entry) =>
    entry.split(/\r?\n/).includes("branch refs/heads/" + managedBranchFor(same.taskId)));
  return checkout && !/^prunable/m.test(checkout) ? { taskId: same.taskId, ready: true } : undefined;
}

/** The host and tool can only bind the same stored request to the same named local checkout. */
export async function startReadmeDraft(deps: ReadmeImagesToolDeps, source: { project: string } | { accepted: MessageRecord }) {
  const { tasks, projects, conversationId, principalId } = deps;
  const messageId = deps.userMessageId();
  const dispatcher = deps.dispatcher();
  const signal = deps.signal();
  const missing = { kind: "missing" } as const;
  const denied = { kind: "denied" } as const;
  if (!dispatcher || !signal || !messageId || signal.aborted || deps.origin() !== "person") return missing;
  let read: string | undefined;
  try {
    const request = readmeRequest(tasks, conversationId, messageId, principalId);
    if (!request || request.record.origin !== "person" || request.record.blocks.length !== request.count + 1 ||
      ("accepted" in source && !isDeepStrictEqual(request.record, source.accepted))) return missing;
    const { taskId, selection, count, text, refs } = request;
    const existing = { kind: "existing", taskId } as const;
    if (!mayReadDraft(tasks, principalId, taskId)) return denied;
    const projectId = readmeDestination(tasks, text, count);
    if (!projectId) return readmePlacement(text, count) ? { kind: "unresolved" } as const : missing;
    const names = projectsInPlacement(text, count);
    const target = () => {
      if (signal.aborted || deps.origin() !== "person" || deps.userMessageId() !== messageId ||
        !currentReadmeSelection(tasks, conversationId, principalId, refs)) return;
      const checked = verifyProject(projects, projectId);
      if (!checked.ok || !ownsReadmeProject(projects, checked.project.path)) return;
      const name = [checked.project.name, ...checked.project.aliases].find((candidate) =>
        (!("project" in source) || candidate.normalize().toLowerCase() === source.project.toLowerCase()) &&
        names.has(candidate.normalize().toLowerCase()));
      return name ? { name, path: checked.project.path } : undefined;
    };
    const bound = target();
    if (!bound) return missing;
    if (getTask(tasks.db, taskId)) return existing;
    const { name, path } = bound;
    read = path;
    const { repositoryId, head, branch, text: readme } = await inspectReadmeSource(path, taskId, signal);
    const shown = await readmeImagesPresent(path, head, readme, refs, signal);
    const drafted = shown.size < count &&
      await earlierDraft(tasks, conversationId, principalId, path, { projectId, head, branch }, refs, signal);
    if (getTask(tasks.db, taskId)) return existing;
    if (!mayReadDraft(tasks, principalId, taskId)) return denied;
    if (!isDeepStrictEqual(messageById(tasks.db, conversationId, messageId), request.record) ||
      readmeDestination(tasks, text, count) !== projectId || !isDeepStrictEqual(target(), bound)) return missing;
    if (shown.size === count) return { kind: "present", name, count } as const;
    if (drafted) return { kind: "drafted", ...drafted, name, count } as const;
    const present = refs.flatMap(({ sha256 }) => shown.has(sha256) ? [sha256] : []);
    const added = count - present.length;
    const readmeImages: ImageRequest = {
      version: 1, messageId, projectId, repositoryId, head, branch, selection, count, ...(present.length ? { present, beside: [...shown.values()][0]! } : {}),
    };
    createTask(tasks, {
      taskId, conversationId: conversationIdSchema.parse(conversationId),
      goal: preferredAppIntentLocale(tasks, principalId) === "en"
        ? `Draft README.md for ${name} with ${added} selected PNGs in an isolated checkout (${head.slice(0, 12)}).`
        : `Tạo bản nháp README.md cho ${name} với ${added} ảnh PNG đã chọn trong bản sao riêng (${head.slice(0, 12)}).`,
      principal: { principalId: principalIdSchema.parse(principalId), nodeId: nodeIdSchema.parse(tasks.nodeId), kind: "user" },
      resources: [{ kind: "repository", path }],
      origin: { kind: "interactive", principalId, turnOrigin: "person", readmeImages },
    });
    if (!applyTaskEvent(tasks, taskId, "resolve.start").ok ||
      !advanceResolving(tasks, taskId, { kind: "ready", executionNodeId: tasks.nodeId }).ok ||
      !applyTaskEvent(tasks, taskId, "dispatch.acknowledged").ok) throw new Error("Task refused");
    const queued = dispatcher.dispatch({ taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: tasks.nodeId });
    return queued ? { kind: "queued", taskId, name, count: added, present: present.length } as const : { kind: "failed" } as const;
  } catch {
    const foreign = read === undefined || signal.aborted ? undefined : foreignOwner(read);
    return foreign === undefined ? { kind: "failed" } as const : { kind: "foreign", foreign } as const;
  }
}

export function mayReadDraft(tasks: TaskServiceDeps, principalId: string, taskId: string) {
  return decideExecution({
    policy: readExecutionPolicy(tasks, principalId),
    action: { kind: "effect", category: "read", operationDigest: `sha256:task-effect:${taskId}:${CONTROLLED_CODE_TASK.ref}` },
    intent: { kind: "interactive", origin: "person" },
  }).kind === "execute";
}

export function createReadmeImagesTool(deps: ReadmeImagesToolDeps): ToolDefinition {
  return {
    name: "draft_readme_images",
    label: "Tạo bản nháp README với ảnh đã chọn",
    description: "When the person asks to add this message’s selected PNGs to a named project's README, " +
      "prepare the edit in an isolated local Git worktree. Pass just the project name as the person said it. " +
      "The node chooses image paths and preserves order. Never use commands to locate or copy uploaded files. " +
      "This starts a background task. Acknowledge it immediately without polling. The host posts the result here. " +
      "It never commits, pushes, or edits the original checkout.",
    promptSnippet: "draft_readme_images — draft a local README edit using this message's attached PNGs in order",
    parameters: {
      type: "object", additionalProperties: false, required: ["project"],
      properties: { project: { type: "string", minLength: 1, maxLength: 100 } },
    },
    async execute(params) {
      const name = Object.keys(params).length === 1 && typeof params.project === "string" ? params.project.trim().normalize() : "";
      const result = await startReadmeDraft(deps, { project: name });
      if (result.kind === "queued") return { text: `Queued local README draft ${result.taskId} for ${name}. Tell the person it has started and end this turn now. ` +
        "Do not poll or claim completion. The host will post the outcome in this conversation." };
      if (result.kind === "existing") return { text: `This message already has draft task ${result.taskId}. No second task was started.` };
      if (result.kind === "present") return { text: `The README of ${name} already shows these images. Nothing was added and no draft started.` };
      if (result.kind === "drafted") return { text: result.ready
        ? `Draft ${result.taskId} already holds exactly these images. No second draft was started.`
        : `Draft ${result.taskId} with exactly these images is still being made or waits for the person. No second draft was started, and it is not finished.` };
      if (result.kind === "foreign") return projectOwnerAnswer(result.foreign, preferredAppIntentLocale(deps.tasks, deps.principalId));
      if (result.kind === "failed") return { text: "No edit confirmed. Check the task report and the project's tracked, unchanged README.md." };
      if (result.kind === "denied") return { text: "No draft started. Current permissions do not allow reading the local project." };
      return { text: "No draft started. Check permissions and ask the person to clarify the missing project or selection. " +
        "Do not infer another project, search for files, or use a shell. The request must name one project and its README and attach one to eight PNGs." };
    },
  };
}
