import { checkSendBoundary } from "@clarkcant/contracts";
import type { PiAdapter } from "@clarkcant/pi-adapter";
import { z } from "zod";

import type { WorkerBriefEnvelope } from "./index.ts";

// The host can request these two additions only. No path, prompt, tool or grant crosses this channel.
const binding = z.strictObject({
  version: z.literal(1),
  taskId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
  taskRevision: z.int().nonnegative(),
  leaseEpoch: z.int().positive(),
});
const addition = binding.extend({ kind: z.enum(["unit-tests", "edge-cases"]) });
export const editCommandSchema = addition.extend({ type: z.literal("edit-addition") });
export const editSignalSchema = z.discriminatedUnion("type", [
  binding.extend({ type: z.literal("edit-ready") }),
  addition.extend({ type: z.literal("edit-receipt"), status: z.enum(["queued", "skipped", "unknown"]) }),
]);
export type EditBinding = z.infer<typeof binding>;
export type EditKind = z.infer<typeof addition>["kind"];

export function sameEdit(a: EditBinding, b: EditBinding) {
  return a.taskId === b.taskId && a.runId === b.runId && a.taskRevision === b.taskRevision && a.leaseEpoch === b.leaseEpoch;
}

export function editInstruction(kind: EditKind) {
  const goal = kind === "unit-tests"
    ? "Also add unit tests if they fit in the selected file. Do not put tests into production code that does not support inline tests."
    : "Also handle edge cases for this change.";
  return goal + " The original scope still applies. Edit only the same file. Do not run commands or claim tests ran.";
}

/** Bind one real Pi prompt to this process's private IPC pipe. Closing it never starts a replacement. */
export async function driveSelectedEdit(
  brief: Pick<WorkerBriefEnvelope, "taskId" | "runId" | "taskRevision" | "leaseEpoch" | "allowedDataClasses">,
  adapter: PiAdapter, sessionId: string, prompt: string, stopped: () => boolean,
) {
  const { taskId, runId, taskRevision, leaseEpoch, allowedDataClasses } = brief;
  const target = { version: 1, taskId, runId, taskRevision, leaseEpoch } as const;
  const send = (signal: z.infer<typeof editSignalSchema>) => {
    if (process.connected) process.send?.(signal, () => undefined);
  };
  const submitted = new Map<EditKind, Promise<void>>();
  let failed = false;
  const unsubscribe = adapter.subscribe(sessionId, (event) => { if (event.type === "error") failed = true; });
  const receive = (raw: unknown) => {
    const parsed = editCommandSchema.safeParse(raw);
    if (!parsed.success || !sameEdit(parsed.data, target)) return;
    const { kind } = parsed.data;
    const receipt = (status: "queued" | "skipped" | "unknown") => send({ ...target, type: "edit-receipt", kind, status });
    const text = editInstruction(kind);
    if (submitted.has(kind) || stopped() || failed || !allowedDataClasses ||
        !checkSendBoundary({ allowed: allowedDataClasses, texts: [text] }).ok) return receipt("skipped");
    submitted.set(kind, adapter.steer(sessionId, text).then(() => receipt("queued"), () => receipt("unknown")));
  };
  try {
    const running = adapter.prompt(sessionId, prompt);
    process.on("message", receive);
    send({ ...target, type: "edit-ready" });
    try {
      await running;
    } finally {
      process.off("message", receive);
      await Promise.all(submitted.values());
    }
    // Pi can finish between its last queue read and the IPC receipt. Drain that queue
    // in the same session under the original run's time, token and tool limits.
    while (submitted.size && !failed && !stopped() && adapter.hasQueuedMessages(sessionId)) {
      await adapter.continueQueued(sessionId);
    }
  } finally {
    unsubscribe();
  }
}
