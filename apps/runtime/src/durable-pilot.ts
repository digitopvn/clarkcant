import { join } from "node:path";

import { type AgentExecutionBackend, type ExecutionResult, nowInstant } from "@clarkcant/contracts";
import { decideExecution, emergencyStopActive, readExecutionPolicy, type CoordinationDeps } from "@clarkcant/core";
import { composePersonalInstructions } from "@clarkcant/pi-adapter";
import { createFauxDurableBackend, type FauxDurableOptions } from "@clarkcant/pi-adapter/durable-faux";
import { admittedDurableInstructions } from "@clarkcant/pi-adapter/durable-files";
import { type AuditKind, type AuditOutcome, appendAuditEvent, setWorkRunBackendRef } from "@clarkcant/storage";

import { WorkAbort } from "./work-supervisor.ts";

/** What a pilot run is told ahead of the person's own instructions. */
const PILOT_INSTRUCTIONS = "You do one piece of background work and answer it. You may only read.";

/**
 * The Pi Durable pilot (#402): read-only background work run by the Durable backend instead of a Pi worker session.
 *
 * Off unless `CC_DURABLE_PILOT=faux`, and the only model it has is a scripted one. It owns no queue, limit, report or
 * stop of its own: a run is admitted by the work supervisor like any background run, so its deadline, Stop, Stop-all
 * and shutdown reach it as an abort, and its answer is reported by the same path.
 */
export interface DurablePilot {
  /** Whether the Durable backend recorded itself as the owner of this work. */
  owns(workId: string): boolean;
  /** Whether unfinished work could go on now: no stop is holding, the policy allows it and its time is not up. */
  resumable(workId: string): boolean;
  /** Run, or continue, one piece of work and answer with what it said. */
  run(input: { workId: string; text: string; signal: AbortSignal; maxTokens?: number }): Promise<string>;
  /** Record a stop for work that will not be run again: one taken out of the queue after it had started earlier. */
  stop(workId: string): Promise<void>;
  close(): Promise<void>;
}

export { DURABLE_PILOT_VARIABLE, durablePilotEnabled } from "./durable-pilot-flag.ts";

export function createDurablePilot(
  deps: {
    coordination: CoordinationDeps;
    principalId: string;
    dataDir: string;
    /** The person's own instructions when they are on, read as each run is admitted. */
    personalInstructions?: () => string | undefined;
  } & Pick<FauxDurableOptions, "tools" | "callTool" | "tokensPerSecond" | "cutOff" | "onInstructions">,
): DurablePilot {
  const { db, nodeId, newId } = deps.coordination;
  const audit = (kind: AuditKind, outcome: AuditOutcome, ref: string, summary: string): void => {
    appendAuditEvent(db, { auditId: newId("audit"), principalId: deps.principalId, nodeId, kind, outcome, ref, summary, at: nowInstant() });
  };

  // The node's own stop latch and execution policy, read at every question: a checkpoint is not a grant.
  const allowed = (workId: string): boolean =>
    !emergencyStopActive(deps.coordination).active &&
    decideExecution({
      policy: readExecutionPolicy(deps.coordination, deps.principalId),
      action: { kind: "effect", category: "read", operationDigest: `durable-pilot:${workId}` },
      intent: { kind: "proposed" },
    }).kind === "execute";

  const directory = join(deps.dataDir, "durable-runs");
  const backend: AgentExecutionBackend = createFauxDurableBackend({
    directory,
    ...(deps.tools === undefined ? {} : { tools: deps.tools }),
    ...(deps.callTool === undefined ? {} : { callTool: deps.callTool }),
    ...(deps.tokensPerSecond === undefined ? {} : { tokensPerSecond: deps.tokensPerSecond }),
    ...(deps.cutOff === undefined ? {} : { cutOff: deps.cutOff }),
    ...(deps.onInstructions === undefined ? {} : { onInstructions: deps.onInstructions }),
    authorize: ({ runId, tool }) => {
      const answer = allowed(runId);
      if (tool !== undefined) audit("policy", answer ? "done" : "refused", runId, `durable pilot read tool ${tool}`);
      else if (!answer) audit("policy", "refused", runId, "durable pilot work not allowed to run");
      return answer;
    },
  });

  // A stop of work the backend never admitted has nothing to record.
  const stop = async (workId: string): Promise<void> => {
    if (backend.owns(workId)) await backend.stop(workId);
  };
  const release = (workId: string): Promise<void> => backend.release(workId).catch(() => undefined);
  // A run already admitted goes on with what it was admitted with; the scripted model sends nothing off this machine.
  const instructionsFor = (workId: string): string | undefined => {
    if (backend.owns(workId)) return admittedDurableInstructions(directory, workId);
    const text = deps.personalInstructions?.();
    return text === undefined ? undefined : composePersonalInstructions({ base: PILOT_INSTRUCTIONS, text });
  };

  return {
    owns: (workId) => backend.owns(workId),
    resumable: (workId) => allowed(workId) && !backend.expired(workId),
    async stop(workId) {
      await stop(workId);
      await release(workId);
    },

    async run({ workId, text, signal, maxTokens }) {
      signal.throwIfAborted();
      // A shutdown leaves the work unfinished for the next boot; every other abort is recorded so nothing continues it.
      const ends = (): boolean => !(signal.reason instanceof WorkAbort && signal.reason.cause_ === "shutdown");
      let stopping: Promise<void> | undefined;
      let onAbort = (): void => {};
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          stopping = ends() ? stop(workId).catch(() => undefined) : Promise.resolve();
          void stopping.then(() => reject(signal.reason));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });
      const work = async (): Promise<ExecutionResult> => {
        const instructions = instructionsFor(workId);
        await backend.admit({
          runId: workId,
          goal: text,
          ...(instructions === undefined ? {} : { instructions }),
          ...(maxTokens === undefined ? {} : { maxTokens }),
        });
        // The abort may have arrived before the backend had a record to stop.
        if (signal.aborted) {
          if (ends()) await stop(workId);
          signal.throwIfAborted();
        }
        setWorkRunBackendRef(db, workId, await backend.reference(workId));
        return backend.result(workId);
      };
      const running = work();
      try {
        const result = await Promise.race([running, aborted]);
        signal.throwIfAborted();
        const usage = await backend.usage(workId);
        const tokens = `${String(usage.inputTokens)} in, ${String(usage.outputTokens)} out`;
        // The backend saying it finished is not the outcome: a whole answer, within budget, has to be there too.
        const answer = result.status === "done" ? result.text.trim() : "";
        audit(
          "model",
          answer !== "" ? "done" : result.status === "stopped" ? "stopped" : "failed",
          workId,
          `background work on pi-durable, scripted pilot model (${tokens})`,
        );
        if (answer === "") {
          throw new Error(`durable run ${workId} ended without an answer: ${result.status === "failed" ? result.reason : result.status}`);
        }
        return answer;
      } catch (cause) {
        if (signal.aborted) {
          await stopping;
          audit("model", "stopped", workId, "background work on pi-durable ended before its answer");
        }
        throw cause;
      } finally {
        signal.removeEventListener("abort", onAbort);
        // Its storage is let go once nothing uses it. A shutdown leaves that to `close`, and does not wait here.
        if (!signal.aborted || ends()) {
          await running.catch(() => undefined);
          await release(workId);
        }
      }
    },

    close: () => backend.close(),
  };
}
