import { isDeepStrictEqual } from "node:util";

import { nodeIdSchema, principalIdSchema } from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask, type UserMessageInput } from "@clarkcant/core";
import { captureProjectRevision, CONTROLLED_CODE_TASK, discoverSymbolLocations, snapshotSymbolBranches } from "@clarkcant/project-work";
import { getTask, latestMessages } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { beginActionRun, endActionRun } from "./application/action-runs.ts";
import { verifyProject } from "./project-finder.ts";
import type { NodeServices } from "./services.ts";
import { symbolEditRequest } from "./symbol-edit-scope.ts";

/** Only the owner's new Pi instruction can consume a selection. The choice itself never starts work. */
export function symbolEditTurn(
  services: Pick<NodeServices, "conductor" | "runtime" | "projects" | "taskDispatch">,
  principalId: string, text: string, attempt?: { selectionId?: string }, cancelled?: AbortSignal,
): Pick<UserMessageInput, "resolveAccepted"> {
  if (!attempt) return {};
  return { async resolveAccepted(message) {
    const { conductor, runtime, projects, taskDispatch } = services;
    const { db, nodeId } = conductor;
    const { messageId, conversationId } = message;
    const en = preferredAppIntentLocale(conductor, principalId) === "en";
    const refused = { text: en
      ? "No edit started. Check access, choose a code name again in one local project, then tell Pi how to edit the selected file."
      : "Chưa bắt đầu sửa. Hãy kiểm tra quyền, chọn lại tên mã trong một dự án trên máy rồi nói rõ Pi cần sửa tệp vừa chọn thế nào." };
    const first = message.blocks[0];
    if (!taskDispatch || principalId !== runtime.identity.ownerPrincipalId || message.origin !== "person" ||
        first?.type !== "text" || first.content !== text || message.blocks.length !== 1) return refused;
    const invocationId = "symbol-edit:" + messageId;
    const control = cancelled ? undefined : beginActionRun({ invocationId, conversationId });
    const stop = cancelled ?? control?.signal;
    if (!stop) return refused;
    const signal = AbortSignal.any([stop, AbortSignal.timeout(30_000)]);
    const current = () => {
      if (signal.aborted || !isDeepStrictEqual(latestMessages(db, conversationId, 1)[0], message)) return;
      const request = symbolEditRequest(conductor, projects, principalId, conversationId, messageId);
      return request && verifyProject(projects, request.target.projectId).ok ? request : undefined;
    };
    try {
      const request = current();
      if (!request || request.selection.selectionId !== attempt.selectionId) return refused;
      const { taskId, goal, selection, target, observed, folded } = request;
      const existing = { text: en ? "This choice already has a task. Check its report here."
        : "Lựa chọn này đã có tác vụ. Hãy xem báo cáo trong cuộc trò chuyện." };
      if (getTask(db, taskId)) return existing;
      const { path: root, projectId } = target;
      const input = { root, projectId, branch: observed.branch, expectedHead: selection.head, signal };
      // A preposition can introduce an ordinary condition or a competing Git target.
      const alternatives = [...request.detail.matchAll(/(?:^|\s)(?:on|trên)\s+([\w./-]+)/giu)];
      if (alternatives.length) {
        const snapshot = await snapshotSymbolBranches(input);
        if (!snapshot || snapshot.repositoryId !== target.repositoryId ||
            alternatives.some((match) => snapshot.heads.has(match[1]!.replace(/\.$/u, ""))) ||
            !isDeepStrictEqual(request, current())) return refused;
      }
      const pinnedBranch = await captureProjectRevision(input);
      if (pinnedBranch.repositoryId !== target.repositoryId || !isDeepStrictEqual(request, current())) return refused;
      const live = await discoverSymbolLocations({ ...input, folded });
      if (!isDeepStrictEqual(live, observed) || !isDeepStrictEqual(request, current())) return refused;
      if (getTask(db, taskId)) return existing;
      createTask(conductor, {
        taskId, conversationId, goal,
        principal: { principalId: principalIdSchema.parse(principalId), nodeId: nodeIdSchema.parse(nodeId), kind: "user" },
        resources: [{ kind: "repository", path: root }],
        origin: { kind: "interactive", principalId, turnOrigin: "person", symbolEdit: { version: 1, ...selection, pinnedBranch } },
      });
      if (!applyTaskEvent(conductor, taskId, "resolve.start").ok ||
          !advanceResolving(conductor, taskId, { kind: "ready", executionNodeId: nodeId }).ok ||
          !applyTaskEvent(conductor, taskId, "dispatch.acknowledged").ok ||
          !taskDispatch.dispatch({ taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: nodeId })) return refused;
      if (message.surface === "voice") return { taskId, text: en
        ? "Queued Pi for the selected file. Check the conversation for the result."
        : "Đã xếp hàng cho Pi sửa tệp vừa chọn. Hãy xem kết quả trong cuộc trò chuyện." };
      const chosen = `${selection.symbol} · ${selection.path} · ${target.name} · ${observed.branch} (${selection.head.slice(0, 12)})`;
      return { taskId, text: en
        ? `Queued Pi for ${chosen}. Pi can read the project copy and edit only the selected file. Your original stays unchanged.`
        : `Đã xếp hàng cho Pi sửa ${chosen}. Pi có thể đọc bản sao dự án và chỉ sửa tệp vừa chọn. Thư mục gốc vẫn giữ nguyên.` };
    } catch {
      return refused;
    } finally {
      if (control) endActionRun(invocationId);
    }
  } };
}
