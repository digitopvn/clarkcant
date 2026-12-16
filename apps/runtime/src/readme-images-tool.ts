import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";

import {
  conversationIdSchema, nodeIdSchema, principalIdSchema, taskIdSchema, type IntentOrigin, type TurnOrigin,
} from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask, type TaskServiceDeps } from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import { CONTROLLED_CODE_TASK, inspectReadmeSource } from "@clarkcant/project-work";
import { getTask, listProjects, messageById } from "@clarkcant/storage";

import { personTextOf } from "./browser-task-tool.ts";
import { isWithinRoot } from "./path-roots.ts";
import { resolveProject, type ProjectFinderDeps } from "./project-finder.ts";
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

function namedIn(text: string, name: string): boolean {
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,99}$/u.test(name)) return false;
  if (!text.includes(name.toLowerCase())) return false;
  const words = text.replace(/\bread\s?me(?:\.md)?\b/giu, " ");
  return new RegExp(`(?<![\\p{L}\\p{N}_.-])${name.replaceAll(".", "\\.")}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, "iu").test(words);
}

// Only a direct instruction to put the selected images in this project's README can start
// unattended work. Leave quotations, conditions and requests for confirmation to the conversation.
function directEdit(text: string, project: string, count: number): boolean {
  if (!namedIn(text.toLowerCase(), project) || text.includes("@")) return false;
  const request = text.toLowerCase().trim().replace(/\s+/gu, " ").replace(/[.!]$/, "")
    .replace(/\bread\s?me(?:\.md)?\b/gu, "readme")
    .replace(project.toLowerCase(), "@");
  const action = /^(?:(?:hey )?clark,? )?(?:(?:please|hãy|giúp mình|giúp tôi|làm ơn) )?(?:add|append|include|insert|put|embed|place|thêm|chèn|đưa|gắn|bổ sung) /u.exec(request);
  if (!action) return false;
  const parts = request.slice(action[0].length).split(/ (?:to|in|into|on|vào|vô|trong|lên) /u);
  if (parts.length !== 2) return false;
  const [selection, destination] = parts;
  if (!selection || !destination) return false;
  const units = ["one một", "two hai", "three ba", "four bốn", "five năm", "six sáu", "seven bảy", "eight tám"];
  const counts = [String(count), ...(units[count - 1]?.split(" ") ?? [])];
  const words = selection.replace(/^(?:those|the|these) same /u, "these ").replace(/ vừa (?:rồi|chọn|gửi)$/u, " này").split(" ");
  if (!words.every((word) => counts.includes(word) ||
    /^(these|the|this|my|all|selected|attached|images?|photos?|pictures?|screenshots?|files?|pngs?|mấy|các|những|ảnh|hình|chụp|màn|tệp|này|đã|chọn|đính|kèm)$/u.test(word))) return false;
  if (words.includes("this") && count !== 1) return false;
  return /^(?:the |file |tệp )?(?:readme (?:for |of |của |cho )?(?:the |dự án |project )?@(?: project)?|@(?:['’]s| project)? readme)(?: nhé| nha| please)?$/u.test(destination);
}

/** Both a correction and a draft require the entire destination to match one indexed project. */
export function readmeDestination(tasks: Pick<TaskServiceDeps, "db" | "nodeId">, text: string, count: number) {
  const lower = text.normalize().toLowerCase();
  const named = listProjects(tasks.db, tasks.nodeId, -1).filter((project) =>
    [project.name, ...project.aliases].some((word) => namedIn(lower, word.normalize())));
  const [project] = named;
  if (!project || named.length !== 1) return;
  return [project.name, ...project.aliases].some((word) => directEdit(lower, word.normalize(), count))
    ? project.projectId : undefined;
}

/** Re-read the exact ordered selection, even when a newer turn has already arrived. */
export function readmeRequest(tasks: TaskServiceDeps, conversationId: string, messageId: string, principalId: string) {
  const record = messageById(tasks.db, conversationId, messageId);
  if (!record || record.hostWritten || record.delivery !== "accepted" ||
    (record.authorPrincipalId && record.authorPrincipalId !== principalId) || (record.origin && record.origin !== "person")) return;
  const text = personTextOf([record], tasks.nodeId).normalize();
  if (!/\bread\s?me\b/iu.test(text)) return;
  const refs = record.blocks.flatMap((block) => block.type === "attachment" ? [block.attachment] : []);
  if (!refs.length || refs.length > 8 || refs.some((ref) => ref.mime !== "image/png") ||
      refs.reduce((sum, ref) => sum + ref.sizeBytes, 0) > 8 * 1024 * 1024) return;
  const taskId = readmeTaskId(tasks.nodeId, principalId, conversationId, messageId);
  const selection = hash([text, refs.map((ref) => [ref.attachmentId, ref.sha256, ref.filename])]);
  return { taskId, text, selection, count: refs.length };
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
      const { tasks, conversationId, principalId } = deps;
      const messageId = deps.userMessageId();
      const dispatcher = deps.dispatcher();
      const signal = deps.signal();
      const name = typeof params.project === "string" ? params.project.trim().normalize() : "";
      const missing = { text: "No draft started. Ask the person to clarify the missing project or selection. " +
        "Do not infer another project, search for files, or use a shell. The request must name one project and its README and attach one to eight PNGs." };
      if (!dispatcher || !signal || signal.aborted || !messageId || (deps.origin() ?? "person") !== "person") return missing;
      try {
        const request = readmeRequest(tasks, conversationId, messageId, principalId);
        if (!request || !directEdit(request.text, name, request.count)) return missing;
        const { taskId, selection, count } = request;
        const existing = () => getTask(tasks.db, taskId);
        const prior = () => ({ text: `This message already has draft task ${taskId} (${existing()?.state}). No second task was started.` });
        if (existing()) return prior();
        const found = await resolveProject(deps.projects, { intent: name });
        if (found.status !== "resolved" || readmeDestination(tasks, request.text, count) !== found.project.projectId ||
          ![found.project.name, ...found.project.aliases].some((candidate) => candidate.normalize().toLowerCase() === name.toLowerCase())) {
          return { text: "No draft started. Ask which approved repository to use. The project name was missing or ambiguous." };
        }
        const { projectId, path } = found.project;
        if (!ownsReadmeProject(deps.projects, path)) return missing;
        const { repositoryId, head, branch } = await inspectReadmeSource(path, taskId, signal);
        if (existing()) return prior();
        if (signal.aborted || messageId !== deps.userMessageId() || (deps.origin() ?? "person") !== "person" ||
          readmeRequest(tasks, conversationId, messageId, principalId)?.selection !== selection) return missing;
        const readmeImages: ImageRequest = { version: 1, messageId, projectId, repositoryId, head, branch, selection, count };
        createTask(tasks, {
          taskId, conversationId: conversationIdSchema.parse(conversationId),
          goal: `Draft README.md for ${name} with ${count} selected PNGs in an isolated checkout (${head.slice(0, 12)}).`,
          principal: { principalId: principalIdSchema.parse(principalId), nodeId: nodeIdSchema.parse(tasks.nodeId), kind: "user" },
          resources: [{ kind: "repository", path }],
          origin: { kind: "interactive", principalId, turnOrigin: "person", readmeImages },
        });
        if (!applyTaskEvent(tasks, taskId, "resolve.start").ok ||
          !advanceResolving(tasks, taskId, { kind: "ready", executionNodeId: tasks.nodeId }).ok ||
          !applyTaskEvent(tasks, taskId, "dispatch.acknowledged").ok) throw new Error("Task refused");
        const queued = dispatcher.dispatch({ taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: tasks.nodeId });
        return { text: queued ? `Queued local README draft ${taskId} for ${name}. Tell the person it has started and end this turn now. ` +
          "Do not poll or claim completion. The host will post the outcome in this conversation."
          : `The dispatcher refused draft ${taskId}. Check the task report.` };
      } catch {
        return { text: "No edit confirmed. Check the selected project and its tracked, unchanged README.md before trying again." };
      }
    },
  };
}
