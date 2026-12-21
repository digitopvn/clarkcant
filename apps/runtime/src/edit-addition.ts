import type { UserMessageInput } from "@clarkcant/core";
import { latestMessages } from "@clarkcant/storage";

import { ownerProjectRequest } from "./scheduled-project-scope.ts";
import type { NodeServices } from "./services.ts";
import { SYMBOL_EDIT_TASK_PREFIX } from "./symbol-edit-scope.ts";
import { voiceAddition, type VoiceAddition } from "./voice-steering.ts";
import { cancellableWork, workRevision } from "./work-stop-target.ts";
import type { EditReceipt } from "./worker-edit.ts";

type Host = Pick<NodeServices, "runtime" | "conductor" | "taskDispatch" | "turnControl">;
type Addition = VoiceAddition & { file?: string };
type Result = EditReceipt | "ambiguous";

/** Parse the original words only. A corrected spelling or a substring cannot select a file. */
export function editAddition(text: string): Addition | undefined {
  const simple = voiceAddition(text);
  if (simple) return simple;
  const named = /^(.{1,128}?)\s+(?:to|for|cho)\s+(.+)$/iu.exec(text.trim().replace(/[.!。]+$/u, ""));
  const addition = named && voiceAddition(named[1]!);
  if (named && addition) return { ...addition, file: named[2]! };
  return;
}

/** Capture identities before speech recognition or the composer's asynchronous reference checks. */
export function captureEdits(services: Host, conversationId: string) {
  const dispatcher = services.taskDispatch;
  const edits = dispatcher?.runningEdits?.(conversationId);
  if (!edits?.length || services.turnControl?.running().includes(conversationId)) return;
  const jobs = cancellableWork(conversationId);
  if (jobs.length !== edits.length || !edits.every((edit) => jobs.some((job) =>
    job.workId === edit.taskId && job.kind === "task" && job.state === "running"))) return;
  const revision = workRevision(conversationId);
  return async (addition: Addition, current: () => boolean): Promise<Result> => {
    // A leading ./ selects a root-relative path exactly, even if a nested file shares the basename.
    const matches = edits.filter(({ file }) => addition.file === undefined ||
      addition.file === "./" + file || addition.file === file || addition.file === file.split("/").at(-1));
    const [target] = matches;
    if (!target || matches.length !== 1) return "ambiguous";
    return target.add(addition.kind, () => {
      const live = services.taskDispatch?.runningEdits?.(conversationId);
      return !!live && live.length === edits.length && edits.every((edit) => live.includes(edit)) &&
        services.taskDispatch === dispatcher && !services.turnControl?.running().includes(conversationId) &&
        workRevision(conversationId) === revision && current();
    });
  };
}

export function editAdditionReply(result: Result, en: boolean): string {
  switch (result) {
    case "queued": return en
      ? "Pi queued that request for the selected file only. Check the patch for the result."
      : "Pi đã nhận yêu cầu bổ sung chỉ cho tệp đã chọn. Hãy xem bản vá để kiểm tra kết quả.";
    case "ambiguous": return en
      ? "Name one exact file in the running edits. I sent nothing."
      : "Hãy nêu đúng tên một tệp đang sửa. Mình chưa gửi yêu cầu.";
    case "unknown": return en
      ? "I couldn't verify delivery. Check the task before trying again."
      : "Mình chưa xác minh được việc gửi. Hãy kiểm tra tác vụ trước khi thử lại.";
    case "skipped": return en
      ? "I skipped that addition. Check the running edit and any earlier requests."
      : "Mình đã bỏ qua yêu cầu bổ sung. Hãy kiểm tra việc đang sửa và các yêu cầu trước đó.";
  }
}

export function editAdditionTurn(
  services: Host, principalId: string, conversationId: string, text: string,
): UserMessageInput["resolveAccepted"] {
  const addition = editAddition(text);
  if (!addition || !services.taskDispatch?.work().some((job) =>
    job.conversationId === conversationId && job.workId.startsWith(SYMBOL_EDIT_TASK_PREFIX))) return;
  const send = captureEdits(services, conversationId);
  const { db, identity } = services.runtime;
  const prior = latestMessages(db, conversationId, 1)[0]?.messageId;
  return async (message) => {
    const en = services.conductor.locale?.(identity.ownerPrincipalId) === "en";
    const first = message.blocks[0];
    const current = () => {
      const [previous, last] = latestMessages(db, conversationId, 2);
      return previous?.messageId === prior && last?.messageId === message.messageId &&
        ownerProjectRequest(services.conductor, conversationId, identity.ownerPrincipalId, message.messageId);
    };
    if (!send || principalId !== identity.ownerPrincipalId || message.conversationId !== conversationId || message.origin !== "person" ||
        message.authorNodeId !== identity.nodeId || message.surface !== "composer" || message.blocks.length !== 1 ||
        first?.type !== "text" || first.content !== text) return { text: editAdditionReply("skipped", en) };
    const result = await send(addition, current).catch(() => "unknown" as const);
    return { text: editAdditionReply(result, en) };
  };
}
