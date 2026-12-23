import type { ChildProcess } from "node:child_process";

import { editInstruction, editSignalSchema, sameEdit, type EditBinding, type EditKind } from "@clarkcant/app-worker";
import type { TaskServiceDeps } from "@clarkcant/core";
import { appendEvent } from "@clarkcant/storage";

export type EditReceipt = "queued" | "skipped" | "unknown";

/** A handle refers to the exact child that announced readiness, never a lookup by file on resubmission. */
export interface RunningEdit {
  taskId: string;
  runId: string;
  conversationId: string;
  file: string;
  ready(): boolean;
  add(kind: EditKind, current: () => boolean): Promise<EditReceipt>;
}

export function bindWorkerEdit(
  deps: TaskServiceDeps, child: ChildProcess, binding: EditBinding, conversationId: string, file: string,
  checkRevision: () => Promise<void>, allowed: (instruction: string) => boolean,
): RunningEdit {
  const { taskId, runId } = binding;
  const submitted = new Set<EditKind>();
  const pending = new Map<EditKind, (status: EditReceipt) => void>();
  let listening = false;
  const ready = () => listening && child.connected && child.exitCode === null && child.signalCode === null;
  const receive = (raw: unknown) => {
    const signal = editSignalSchema.safeParse(raw);
    if (!signal.success || !sameEdit(binding, signal.data)) return;
    if (signal.data.type === "edit-ready") listening = true;
    else pending.get(signal.data.kind)?.(signal.data.status);
  };
  child.on("message", receive);
  child.once("disconnect", () => {
    listening = false;
    child.off("message", receive);
    for (const finish of pending.values()) finish("unknown");
  });
  return {
    taskId, runId, conversationId, file, ready,
    async add(kind, current) {
      const valid = () => ready() && !submitted.has(kind) && current() && allowed(editInstruction(kind));
      if (!valid()) return "skipped";
      const record = (status: EditReceipt | "requested") => appendEvent(deps.db, {
        eventId: deps.newId("evt"), stream: "task", kind: "worker.addition", nodeId: deps.nodeId,
        conversationId, taskId, runId, occurredAt: deps.now(), document: { ...binding, kind, status },
      });
      try {
        await checkRevision();
        if (!valid()) return "skipped";
        record("requested");
      } catch {
        return "skipped";
      }
      // Reserve before send. A lost response cannot authorize a retry, even in another language.
      submitted.add(kind);
      return new Promise<EditReceipt>((resolve) => {
        const finish = (status: EditReceipt) => {
          if (!pending.delete(kind)) return;
          clearTimeout(timer);
          try { record(status); } catch { status = "unknown"; }
          resolve(status);
        };
        const timer = setTimeout(() => finish("unknown"), 5_000);
        pending.set(kind, finish);
        try {
          child.send({ ...binding, type: "edit-addition", kind }, (error) => { if (error) finish("unknown"); });
        } catch {
          finish("unknown");
        }
      });
    },
  };
}
