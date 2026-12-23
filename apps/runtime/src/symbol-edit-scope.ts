import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { taskIdSchema, taskRecordSchema, type TaskRecord } from "@clarkcant/contracts";
import type { TaskServiceDeps } from "@clarkcant/core";
import { getTask, latestMessages, messagesSince, oneRow } from "@clarkcant/storage";

import { AGENT_SYMBOL_QUESTION, SYMBOL_QUESTION } from "./interactions.ts";
import type { ProjectFinderDeps } from "./project-finder.ts";
import { mayReadDraft } from "./readme-images-tool.ts";
import { ownerProjectRequest } from "./scheduled-project-scope.ts";
import { requestedBranch, selectedIdentifier, symbolOptions } from "./spoken-symbol-turn.ts";
import { selectedProject } from "./voice-project.ts";

export const SYMBOL_EDIT_TASK_PREFIX = "task_symbol_";

// A lost or invalid binding must never opt a selected edit into general dispatch or cleanup.
export function isSymbolEditTask(task: Pick<TaskRecord, "taskId" | "origin">) {
  return task.taskId.startsWith(SYMBOL_EDIT_TASK_PREFIX) || (task.origin != null && Object.hasOwn(task.origin, "symbolEdit"));
}

export function symbolEditInstruction(text: string) {
  const words = text.trim();
  const prefix = /^(?:please\s+)?(?:ask|have)\s+pi\s+(?:to\s+)?(?:edit|change|fix)\s+the\s+selected\s+file\b|^(?:hãy\s+)?(?:giao|nhờ)\s+pi\s+sửa\s+(?:tệp|file)\s+(?:vừa|đã)\s+chọn(?=\s|[,.!?]|$)/iu.exec(words);
  if (!prefix) return;
  const detail = words.slice(prefix[0].length).trim().replace(/^[,:]\s*/u, "");
  // A partial sentence still belongs to this handler. Never send it to general tools.
  if (!detail || detail.length > 1200 || !/[\p{L}\d]/u.test(detail) || /\p{Cc}/u.test(detail) ||
      /^(?:on|trên)\s+[\w./-]+[\s.!?]*$/iu.test(detail) ||
      /(?:^|\s)(?:in (?:the )?(?:project|repository)|trong dự án|branch|nhánh)(?=$|[\s,.!?])/iu.test(detail) ||
      /(?:^|\s)(?:à không|i mean|never mind|actually|cancel|stop|no|do not|don['’]t|đừng|hủy|thôi|không sửa)(?=$|[\s,.!?])/iu.test(detail)) return {};
  return { detail, vi: /^(?:hãy|giao|nhờ)\s/iu.test(words) };
}

/** Recognize uncertain continuations for refusal only. A later answer cannot substitute a newer selection. */
export function symbolEditAttempt(deps: Pick<TaskServiceDeps, "db">, conversationId: string, text: string) {
  const explicit = symbolEditInstruction(text);
  const words = text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/giu, "d").toLowerCase();
  if (!explicit) {
    const selectedFile = /(?:^|\s)(?:(?:selected|chosen) file|(?:file|tep) (?:vua|da) chon)(?=$|[ ,.!?])/u.test(words);
    const editPronoun = /(?:^|\s)(?:edit|fix|change|modify|sua|doi) (?:it|that|this|no|cai nay|ten nay)(?=$|[ ,.!?])/u.test(words);
    const delegation = /(?:^|\s)(?:giao|dao|nho|ask|have)\s+(?:pi|pie|bi)(?=$|[ ,.!?])/u.exec(words);
    const detail = delegation && words.slice(delegation.index + delegation[0].length).trim();
    const piEdit = detail != null && /^(?:(?:to|hay)\s+)?(?:edit|fix|change|modify|update|rename|replace|write|sua|doi|thay|viet|cap nhat)\b|^(?:to\s*)?[.!?]*$/u.test(detail);
    if (!selectedFile && !editPronoun && !piEdit) return;
  }
  const last = latestMessages(deps.db, conversationId, 1)[0];
  const receipt = last?.blocks[1];
  const id = receipt?.type === "tool-activity" && receipt.name === "ask_user_question" &&
    receipt.args.decision === "answered" && receipt.args.questionId;
  // A spelling chosen for an installed agent was used up by that agent's run. It is no selection for this one.
  if (typeof id !== "string" || !id.startsWith(SYMBOL_QUESTION) || id.startsWith(AGENT_SYMBOL_QUESTION)) return explicit ? {} : undefined;
  return { selectionId: id.slice(SYMBOL_QUESTION.length) };
}

/** Rebuild the target from the four adjacent messages, never from the human-readable receipt. */
export function symbolEditRequest(
  deps: TaskServiceDeps, projects: ProjectFinderDeps, owner: string, conversationId: string, messageId: string,
) {
  const { db, nodeId } = deps;
  const row = oneRow<{ sequence: number }>(db,
    "SELECT sequence FROM messages WHERE conversation_id=? AND message_id=?", conversationId, messageId);
  if (!row || !ownerProjectRequest(deps, conversationId, owner, messageId)) return;
  const messages = messagesSince(db, conversationId, row.sequence - 4, 4);
  const [source, question, receipt, request] = messages;
  if (!source || !question || !receipt || !request || request.messageId !== messageId ||
      !ownerProjectRequest(deps, conversationId, owner, source.messageId) ||
      !messages.every((m) => m.authorNodeId === nodeId && m.delivery === "accepted" && m.conversationId === conversationId) ||
      question.role !== "assistant" || receipt.role !== "assistant" || source.surface !== "voice" ||
      source.blocks.length !== 2 || question.blocks.length !== 1 || receipt.blocks.length !== 2 || request.blocks.length !== 1) return;
  const [words, project] = source.blocks;
  const card = question.blocks[0];
  const answer = receipt.blocks[1];
  const text = request.blocks[0];
  const selectionId = source.messageId;
  const questionId = SYMBOL_QUESTION + selectionId;
  if (text?.type !== "text" || words?.type !== "text" || project?.type !== "reference" ||
      project.reference.kind !== "project" || !project.note || card?.type !== "question-card" || card.owner !== "host" ||
      card.questionId !== questionId || card.questionType !== "single-choice" || answer?.type !== "tool-activity" ||
      answer.name !== "ask_user_question" || answer.status !== "done" || answer.args.questionId !== questionId ||
      answer.args.decision !== "answered" || !Array.isArray(answer.args.optionIds) || answer.args.optionIds.length !== 1) return;
  const instruction = symbolEditInstruction(text.content);
  const requested = requestedBranch(words.content, project.reference);
  const folded = requested && selectedIdentifier(requested.request);
  const optionId = answer.args.optionIds[0];
  const selected = card.options.findIndex((option) => option.id === optionId);
  if (!instruction?.detail || !requested || !folded || selected < 0 || typeof optionId !== "string") return;
  const taskId = taskIdSchema.parse(SYMBOL_EDIT_TASK_PREFIX +
    createHash("sha256").update(JSON.stringify([nodeId, owner, conversationId, selectionId])).digest("hex"));
  if (!mayReadDraft(deps, owner, taskId)) return;
  const target = selectedProject({ projects }, project.reference);
  if (!target) return;
  const { branch } = requested;
  const head = project.note;
  const matches = card.options.map((option) => ({ symbol: option.label.slice(3), path: option.description ?? "" }));
  const observed = { repositoryId: target.repositoryId, branch, head, matches };
  const expected = symbolOptions(conversationId, selectionId, words.content, target.projectId, observed, project.reference);
  if (!isDeepStrictEqual(card.options, expected)) return;
  const { symbol, path } = matches[selected]!;
  if (symbol.toLowerCase() !== folded || !path) return;
  const location = JSON.stringify({ project: target.name, branch, commit: head.slice(0, 12), symbol, path });
  const goal = instruction.vi
    ? `Chỉ sửa tệp đã chọn trong bản sao Git riêng. Đích là ${location}. Không chạy lệnh hay commit. Yêu cầu của người dùng là ${instruction.detail}`
    : `Edit only the selected file in this separate Git checkout. Target ${location}. Do not run commands or commit. User request is ${instruction.detail}`;
  if (goal.length > 2000) return;
  return { taskId, goal, target, folded, observed, detail: instruction.detail, selection: { messageId, selectionId, optionId, symbol, path, head } };
}

/** Approval and restart can delay dispatch. Recheck the exact stored request without trusting a client path. */
export function validSymbolEdit(deps: TaskServiceDeps, projects: ProjectFinderDeps, owner: string, task: TaskRecord): boolean {
  try {
    const origin = task.origin;
    if (origin?.kind !== "interactive" || !origin.symbolEdit || origin.turnOrigin !== "person" ||
        origin.principalId !== owner || origin.readmeImages || origin.readmeUndo || origin.sites || origin.websiteCapture ||
        task.homeNodeId !== deps.nodeId || task.executionNodeId !== deps.nodeId ||
        !isDeepStrictEqual(taskRecordSchema.parse(getTask(deps.db, task.taskId)), task)) return false;
    const { pinnedBranch, version, ...selection } = origin.symbolEdit;
    const request = symbolEditRequest(deps, projects, owner, task.conversationId, selection.messageId);
    return !!request && version === 1 && request.taskId === task.taskId && request.goal === task.goal &&
      request.target.projectId === pinnedBranch.projectId && request.target.repositoryId === pinnedBranch.repositoryId &&
      request.observed.branch === pinnedBranch.branch && isDeepStrictEqual(selection, request.selection) &&
      isDeepStrictEqual(task.resources, [{ kind: "repository", path: request.target.path }]);
  } catch {
    return false;
  }
}
