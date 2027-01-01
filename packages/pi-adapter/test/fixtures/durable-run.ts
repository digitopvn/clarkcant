/**
 * One durable run with a scripted model, shared by the spec and by the process the spec kills.
 *
 * Run as a program it takes a directory and a crash point, works until it reaches that point, prints `AT` and stays
 * there until it is killed: a real crash, which closing the backend is not.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";

import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";

import { createDurableBackend, type DurableBackendOptions } from "../../src/durable-backend.ts";

export const RUN_ID = "run-1";
export const GOAL = "summarize the note";

export const note = fauxAssistantMessage([fauxToolCall("read_note", {})], { stopReason: "toolUse" });
export const answer = (text: string): FauxResponseStep => fauxAssistantMessage(text);

export interface Scripted {
  directory: string;
  steps: FauxResponseStep[];
  /** Called by the tool before it answers. */
  onRead?: () => Promise<void>;
  onAuthorize?: (tool: string | undefined) => boolean | Promise<boolean>;
  version?: string;
  tokensPerSecond?: number;
  contextWindow?: number;
  limits?: DurableBackendOptions["limits"];
  compaction?: DurableBackendOptions["compaction"];
  note?: string;
  onResumeError?: DurableBackendOptions["onResumeError"];
}

export function scriptedBackend(script: Scripted) {
  const faux = fauxProvider({
    ...(script.tokensPerSecond === undefined ? {} : { tokensPerSecond: script.tokensPerSecond, tokenSize: { min: 2, max: 2 } }),
    models: [{ id: "scripted", contextWindow: script.contextWindow ?? 128_000, maxTokens: 1_000 }],
  });
  faux.setResponses(script.steps);
  const models = createModels();
  models.setProvider(faux.provider);
  const backend = createDurableBackend({
    directory: script.directory,
    models,
    model: { provider: faux.getModel().provider, modelId: faux.getModel().id },
    tools: [
      {
        name: "read_note",
        description: "Read the note.",
        parameters: { type: "object", properties: {} },
        version: script.version ?? "1",
        run: async () => {
          appendFileSync(join(script.directory, "reads.log"), "read\n");
          await script.onRead?.();
          return script.note ?? "the note says: ship it";
        },
      },
    ],
    authorize: ({ tool }) => script.onAuthorize?.(tool) ?? true,
    limits: { retry: { enabled: true, maxRetries: 3, baseDelayMs: 10 }, ...script.limits },
    ...(script.onResumeError === undefined ? {} : { onResumeError: script.onResumeError }),
    ...(script.compaction === undefined ? {} : { compaction: script.compaction }),
  });
  return { backend, faux };
}

/** Compaction settings and sizes that make the request after the tool result compact first. */
export const COMPACTING = {
  contextWindow: 3_000,
  note: "a long note ".repeat(700),
  compaction: { reserveTokens: 1_200, keepRecentTokens: 200, backgroundTokens: 0 },
} as const;

export const CRASH_POINTS = [
  "before-model-request",
  "during-stream",
  "before-tool",
  "during-tool",
  "after-tool-result",
  "during-compaction",
  "queued-follow-up",
  "queued-steer",
  "after-stop",
] as const;
export type CrashPoint = (typeof CRASH_POINTS)[number];

async function crashAt(directory: string, point: CrashPoint): Promise<void> {
  setInterval(() => undefined, 1_000);
  const reached = (): Promise<never> => {
    process.stdout.write("AT\n");
    return new Promise<never>(() => undefined);
  };
  const hang: FauxResponseStep = () => reached();

  const queued = point === "queued-follow-up" || point === "queued-steer";
  const { backend } = scriptedBackend({
    directory,
    steps:
      point === "before-model-request" || queued ? [hang]
      : point === "during-stream" ? [answer("word ".repeat(400))]
      : point === "after-tool-result" ? [note, hang]
      : point === "during-compaction" ? [note, hang]
      : [note, answer("done")],
    ...(point === "during-stream" ? { tokensPerSecond: 40 } : {}),
    ...(point === "before-tool" ? { onAuthorize: (tool) => (tool === undefined ? true : reached()) } : {}),
    ...(point === "during-tool" ? { onRead: reached } : {}),
    ...(point === "during-compaction" ? COMPACTING : {}),
    ...(point === "after-stop" ? { onRead: () => new Promise<void>(() => undefined) } : {}),
  });
  await backend.admit({ runId: RUN_ID, goal: GOAL });
  if (queued) {
    await backend.submit(RUN_ID, { requestId: "f1", text: "and the date", mode: point === "queued-steer" ? "steer" : "follow-up" });
    await reached();
  }
  if (point === "during-stream") {
    await backend.watch(RUN_ID, (snapshot) => {
      // Past the first stored progress write, so there is a partial answer on disk to lose.
      if (snapshot.text.length > 0) setTimeout(() => void reached(), 1_500);
    });
  }
  if (point === "after-stop") {
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The stop is on disk before the abort finishes; die without waiting for the abort.
    void backend.stop(RUN_ID);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await reached();
  }
}

const [, , directory, point] = process.argv;
if (process.argv[1]?.endsWith("durable-run.ts") && directory !== undefined && point !== undefined) {
  await crashAt(directory, point as CrashPoint);
}
