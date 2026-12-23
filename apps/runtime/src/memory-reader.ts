import { spentTokens } from "@clarkcant/app-worker";
import { dataClassOfText, type DataClass, maxDataClass } from "@clarkcant/contracts";
import { DEFAULT_WORKER_BUDGET, RealPiAdapter } from "@clarkcant/pi-adapter";

import { enforceSendBoundary, modelName } from "./send-boundary.ts";
import type { NodeServices } from "./services.ts";
import type { WorkerModelSource } from "./task-dispatch.ts";

/** What one reading cost, known even when the reading itself came to nothing. */
export interface MemoryReadingCost {
  model: string;
  tokens: number;
  costUsd?: number;
}

/**
 * The one thing a background check asks a model: which of these sentences are worth keeping.
 *
 * A reader answers with text and nothing else. It has no tools, no folder, no conversation and no way to write a note:
 * what becomes of its answer is decided afterwards, by rules it does not see.
 */
export interface MemoryReader {
  available(): boolean;
  read(input: {
    prompt: string;
    /** The owner's sentences and notes, checked against what the chosen model may be sent. */
    texts: readonly string[];
    signal: AbortSignal;
    maxTokens: number;
    onCost: (cost: MemoryReadingCost) => void;
  }): Promise<string>;
}

/** An answer longer than this is not the short list that was asked for. */
const ANSWER_MAX_CHARS = 20_000;

/** The reader a real node has: the node's own background model, through the same seam a worker's model comes from. */
export function createMemoryReader(
  services: Pick<NodeServices, "runtime">,
  models: WorkerModelSource,
  allowed: (model: { provider: string; id: string }) => readonly DataClass[],
): MemoryReader {
  return {
    available: () => models.available(),
    async read({ prompt, texts, signal, maxTokens, onCost }) {
      const launch = await models.launch({ dataClass: maxDataClass(texts.map(dataClassOfText)) });
      signal.throwIfAborted();
      if (!launch) throw new Error("no model");
      const { maxWallClockMs = DEFAULT_WORKER_BUDGET.maxWallClockMs } = launch;
      const budget = Math.min(maxTokens, launch.maxTokens ?? DEFAULT_WORKER_BUDGET.maxTokens);
      const adapter = new RealPiAdapter({
        isolated: true, builtinTools: [], cwd: services.runtime.dataDir, model: launch.model,
        ...(launch.agentDir === undefined ? {} : { agentDir: launch.agentDir }),
        ...(launch.credential === undefined ? {} : { apiKey: launch.credential }),
      });
      const { sessionId } = await adapter.createWorkerSession({
        goal: "Choose which of the owner's sentences to remember.", textOnly: true, contextGuard: () => false,
        projectRoots: [], allowedCapabilityRefs: [], maxTokens: budget, maxWallClockMs,
      });
      const lifetime = AbortSignal.any([signal, AbortSignal.timeout(maxWallClockMs)]);
      const stop = (): void => { void adapter.abort(sessionId, "The check was stopped.").catch(() => undefined); };
      let answer = "";
      let failed = false;
      const unsubscribe = adapter.subscribe(sessionId, (event) => {
        if (event.type === "error") failed = true;
        if (event.type === "text-delta" && !failed) answer += event.delta;
        if (answer.length > ANSWER_MAX_CHARS && !failed) {
          failed = true;
          stop();
        }
      });
      lifetime.addEventListener("abort", stop, { once: true });
      const model = adapter.sessionModel(sessionId);
      try {
        if (!model || !enforceSendBoundary({ path: "background", model, allowed: allowed(model), texts: [...texts, prompt] }).ok) {
          throw new Error("no model may read this");
        }
        lifetime.throwIfAborted();
        await adapter.prompt(sessionId, prompt);
        lifetime.throwIfAborted();
        if (failed) throw new Error("the model did not finish");
        return answer;
      } finally {
        lifetime.removeEventListener("abort", stop);
        unsubscribe();
        const usage = adapter.usage(sessionId);
        const tokens = spentTokens(usage);
        try {
          if (model && tokens) onCost({ model: modelName(model), tokens, ...(usage.costUsd && usage.costUsd > 0 ? { costUsd: usage.costUsd } : {}) });
        } finally {
          await adapter.dispose(sessionId);
        }
      }
    },
  };
}
