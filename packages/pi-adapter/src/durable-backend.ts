/**
 * Pi Durable as an experimental execution backend for read-only background work (#402).
 *
 * Reached only through `@clarkcant/pi-adapter/durable`; nothing in the product starts it yet. It adds no scheduler,
 * checkpoint or retry of its own: Pi Durable runs the work, and this file records who owns a run, confines what it may
 * touch to the host's read tools, and bounds it.
 *
 * One run has one directory: `owner.json` (written before anything executes), `session.sqlite` (Pi Durable's), and
 * `owner.lock` (Pi Durable has no cross-process locking, so the directory is held by one process at a time).
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, writeSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type {
  AgentExecutionBackend,
  ExecutionRequest,
  ExecutionResult,
  ExecutionSnapshot,
  ExecutionSubmission,
  ExecutionUsage,
} from "@clarkcant/contracts";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  type CompactionSettings,
  type Conversation,
  type ConversationRetryPolicy,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  type InboxDoc,
  LiveDoc,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

import { durableRunName } from "./durable-run-files.ts";

/**
 * A tool the run may read with. The caller must only pass tools that change nothing: `run` is arbitrary code, the
 * backend cannot check it, and a call cut off by a crash is run again.
 */
export interface DurableReadTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: object;
  /**
   * Names this implementation. Work that started on one version is refused the tool if another has replaced it, rather
   * than continuing on behaviour it never saw.
   */
  version: string;
  /** Must be read only and safe to repeat. */
  run(args: unknown, context: { runId: string; signal: AbortSignal | undefined }): Promise<string>;
}

export interface DurableBackendOptions {
  directory: string;
  models: Models;
  model: { provider: string; modelId: string };
  tools?: readonly DurableReadTool[];
  /**
   * The host's current policy, asked before every tool call (`tool` set) and before unfinished work is resumed.
   * A checkpoint is not a grant: what was allowed when the work started may not be now.
   */
  authorize(request: { runId: string; tool?: string }): boolean | Promise<boolean>;
  limits?: {
    /** Wall clock from admission, restarts included. */
    deadlineMs?: number;
    maxTurns?: number;
    retry?: Partial<ConversationRetryPolicy>;
  };
  compaction?: CompactionSettings;
  /** Told about a stored run that could not be resumed, by its directory name. Logged when not given. */
  onResumeError?(entry: string, cause: unknown): void;
}

interface OwnerRecord {
  runId: string;
  backend: "pi-durable";
  goal: string;
  instructions?: string;
  model: { provider: string; modelId: string };
  tools: Record<string, string>;
  deadlineAt: number;
  maxTokens?: number;
  /** Set once and never cleared. */
  ended?: "stopped" | "deadline" | "token-budget";
}

interface OpenRun {
  harness: Harness;
  root: Conversation;
  record: OwnerRecord;
  timer: NodeJS.Timeout;
  release: () => void;
}

const DEFAULT_DEADLINE_MS = 10 * 60_000;
const DEFAULT_MAX_TURNS = 20;
const GOAL_REQUEST_ID = "goal";
const context = BACKGROUND_CONTEXT;

export function createDurableBackend(options: DurableBackendOptions): AgentExecutionBackend {
  const runs = new Map<string, Promise<OpenRun>>();
  const pathOf = (runId: string): string => join(options.directory, durableRunName(runId));
  let closed = false;

  const readRecord = (dir: string): OwnerRecord | undefined => {
    const file = join(dir, "owner.json");
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as OwnerRecord) : undefined;
  };
  const writeRecord = (dir: string, record: OwnerRecord): void => {
    const temporary = join(dir, "owner.json.tmp");
    const handle = openSync(temporary, "w", 0o600);
    try {
      writeSync(handle, JSON.stringify(record));
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(temporary, join(dir, "owner.json"));
  };

  /** Held until released or until this process dies, so a crash never leaves a run locked. */
  const lock = (dir: string): (() => void) => {
    const db = new DatabaseSync(join(dir, "owner.lock"));
    try {
      db.exec("BEGIN EXCLUSIVE");
    } catch (cause) {
      db.close();
      throw new Error("Another process holds this durable run.", { cause });
    }
    return () => db.close();
  };

  const toolsFor = (record: OwnerRecord) =>
    Object.entries(record.tools).map(([name, version]) => {
      const tool = options.tools?.find((candidate) => candidate.name === name);
      const refused = (text: string) => ({ output: [{ type: "text" as const, text }], isError: true });
      return defineTool({
        name,
        description: tool?.description ?? "This tool is no longer available.",
        parameters: tool?.parameters ?? { type: "object" },
        replay: "safe",
        execute: async (args, _api, call) => {
          if (tool === undefined || tool.version !== version) {
            return refused("This tool changed since the work started, so it was not run.");
          }
          if (!(await options.authorize({ runId: record.runId, tool: name }))) {
            return refused("The node no longer allows this tool for this work.");
          }
          if (record.maxTokens !== undefined && (await spent(record.runId)) >= record.maxTokens) {
            // Not awaited: ending waits for this call to finish.
            void end(record.runId, "token-budget").catch(() => undefined);
            return refused("This work has used its token budget.");
          }
          const text = await tool.run(args, { runId: record.runId, signal: call.abortSignal });
          return { output: [{ type: "text" as const, text }] };
        },
      });
    });

  /** `held` is a lock the caller already took on the run's directory; it is released here if opening fails. */
  const openRun = async (runId: string, held?: () => void): Promise<OpenRun> => {
    const dir = pathOf(runId);
    if (!existsSync(join(dir, "owner.json"))) throw new Error(`No durable run ${runId}.`);
    const release = held ?? lock(dir);
    try {
      // Read under the lock, so no other process can be rewriting it.
      const record = readRecord(dir);
      if (record === undefined) throw new Error(`No durable run ${runId}.`);
      const registry = createRegistry();
      registry.install(defineExtension({ name: "clark-read", tools: toolsFor(record) }));
      const harness = await Harness.open(
        await openNodeSqliteStorage(join(dir, "session.sqlite")),
        {
          models: options.models,
          registry,
          settings: {
            ...(options.limits?.retry === undefined ? {} : { retry: options.limits.retry }),
            ...(options.compaction === undefined ? {} : { compaction: options.compaction }),
          },
        },
        context,
      );
      const root = await harness.root(context, {
        agent: {
          model: record.model,
          maxTurns: options.limits?.maxTurns ?? DEFAULT_MAX_TURNS,
          ...(record.instructions === undefined ? {} : { instructions: record.instructions }),
        },
      });
      const timer = setTimeout(() => void end(runId, "deadline").catch(() => undefined), Math.max(0, record.deadlineAt - Date.now()));
      timer.unref();
      return { harness, root, record, timer, release };
    } catch (cause) {
      release();
      throw cause;
    }
  };

  const keep = (runId: string, run: Promise<OpenRun>): Promise<OpenRun> => {
    runs.set(runId, run);
    run.catch(() => runs.delete(runId));
    return run;
  };
  const open = (runId: string): Promise<OpenRun> => {
    if (closed) return Promise.reject(new Error("The durable backend is closed."));
    return runs.get(runId) ?? keep(runId, openRun(runId));
  };

  /** What became of one submission, without starting anything. */
  const submissionOf = (run: OpenRun, requestId: string) =>
    run.root.commit((tx) => tx.submissionByRequest(run.root.id, requestId), context);
  const answered = async (run: OpenRun): Promise<boolean> =>
    (await run.harness.snapshot(LiveDoc, run.root.id, context))?.run === undefined &&
    (await submissionOf(run, GOAL_REQUEST_ID))?.status === "done";

  const usageOf = async (run: OpenRun): Promise<ExecutionUsage> => {
    const totals = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
    for (const used of Object.values((await run.harness.usage(context)).models)) {
      totals.inputTokens += used.input + used.cacheRead + used.cacheWrite;
      totals.outputTokens += used.output;
      totals.costUsd += used.cost.total;
    }
    return totals;
  };
  const spent = async (runId: string): Promise<number> => {
    const { inputTokens, outputTokens } = await usageOf(await open(runId));
    return inputTokens + outputTokens;
  };

  /** Record the ending before acting on it: a crash between the two must not let the work go on. */
  const end = async (runId: string, reason: NonNullable<OwnerRecord["ended"]>): Promise<void> => {
    const run = await open(runId);
    // A finished run has nothing to cut off, and its answer stays its answer.
    if (reason === "deadline" && (await answered(run))) return;
    if (run.record.ended === undefined) {
      run.record.ended = reason;
      writeRecord(pathOf(runId), run.record);
    }
    clearTimeout(run.timer);
    await run.root.abort(context);
  };

  /** Finish a recorded ending a crash may have interrupted, or start the goal (a no-op when already submitted). */
  const proceed = async (run: OpenRun): Promise<void> => {
    if (await answered(run)) return;
    if (run.record.ended === undefined && Date.now() >= run.record.deadlineAt) await end(run.record.runId, "deadline");
    if (run.record.ended !== undefined) {
      await run.root.abort(context);
      return;
    }
    await run.root.submit({ type: "input", content: run.record.goal, requestId: GOAL_REQUEST_ID }, context);
    run.harness.resume();
  };

  const owns = (runId: string): boolean => existsSync(join(pathOf(runId), "owner.json"));

  const release = async (runId: string): Promise<void> => {
    const pending = runs.get(runId);
    if (pending === undefined) return;
    runs.delete(runId);
    const run = await pending;
    clearTimeout(run.timer);
    await run.harness.close(context);
    run.release();
  };

  return {
    id: "pi-durable",
    owns,
    release,
    expired: (runId) => {
      const record = readRecord(pathOf(runId));
      return record !== undefined && Date.now() >= record.deadlineAt;
    },

    reference: async (runId) => String((await open(runId)).root.id),

    async admit(request: ExecutionRequest) {
      // Admitting again resumes unfinished work, so it needs the host's permission like any resume.
      if (!(await options.authorize({ runId: request.runId }))) {
        throw new Error(`The node no longer allows run ${request.runId}.`);
      }
      if (closed) throw new Error("The durable backend is closed.");
      const dir = pathOf(request.runId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // From here to `keep` nothing awaits: the lock is taken before the record is touched, and only once.
      const held = runs.has(request.runId) ? undefined : lock(dir);
      try {
        const existing = readRecord(dir);
        if (existing === undefined) {
          writeRecord(dir, {
            runId: request.runId,
            backend: "pi-durable",
            goal: request.goal,
            ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
            model: options.model,
            tools: Object.fromEntries((options.tools ?? []).map((tool) => [tool.name, tool.version])),
            deadlineAt: Date.now() + (options.limits?.deadlineMs ?? DEFAULT_DEADLINE_MS),
            ...(request.maxTokens === undefined ? {} : { maxTokens: request.maxTokens }),
          });
        } else if (existing.goal !== request.goal || existing.instructions !== request.instructions) {
          throw new Error(`Run ${request.runId} was already admitted with another request.`);
        }
      } catch (cause) {
        held?.();
        throw cause;
      }
      await proceed(await (held === undefined ? open(request.runId) : keep(request.runId, openRun(request.runId, held))));
    },

    async submit(runId: string, submission: ExecutionSubmission) {
      const run = await open(runId);
      if (!(await options.authorize({ runId }))) throw new Error(`The node no longer allows run ${runId}.`);
      if (run.record.ended !== undefined) throw new Error(`Run ${runId} has ended.`);
      await run.root.submit(
        {
          type: "input",
          content: submission.text,
          requestId: `more:${submission.requestId}`,
          whenBusy: submission.mode === "steer" ? "steer" : "followUp",
        },
        context,
      );
    },

    stop: (runId) => end(runId, "stopped"),

    async result(runId: string, requestId?: string): Promise<ExecutionResult> {
      const run = await open(runId);
      const ended = (): ExecutionResult | undefined =>
        run.record.ended === "stopped" ? { status: "stopped" }
        : run.record.ended === undefined ? undefined
        : { status: "failed", reason: run.record.ended };
      const id = requestId === undefined ? GOAL_REQUEST_ID : `more:${requestId}`;
      // Waiting runs whatever is unfinished, so it needs the same permission as resuming it.
      const settledAlready = (await submissionOf(run, id))?.status === "done";
      if (!settledAlready) {
        if (run.record.ended === undefined && !(await options.authorize({ runId }))) {
          return { status: "failed", reason: "not-allowed" };
        }
        await proceed(run);
        const over = ended();
        if (over !== undefined) return over;
      }
      const submission = await submissionOf(run, id);
      if (submission === undefined) throw new Error(`Run ${runId} has no submission ${requestId ?? "for its goal"}.`);
      const handle = await run.harness.submission(submission.id, context);
      if (handle === undefined) throw new Error(`Run ${runId} lost a submission.`);
      const settled = await handle.wait(context);
      if (settled.status !== "done" || settled.type !== "input") {
        const after = ended();
        if (after !== undefined) return after;
        return { status: "failed", reason: "reason" in settled ? String(settled.reason) : settled.status };
      }
      const answer = await run.root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
      const message = answer?.model?.[0];
      // Settling is not the outcome: an answer cut off part way, or one that cost more than it was allowed, is not one.
      if (message?.role === "assistant" && message.stopReason === "length") return { status: "failed", reason: "cut-off" };
      if (run.record.maxTokens !== undefined && (await spent(runId)) > run.record.maxTokens) {
        return { status: "failed", reason: "token-budget" };
      }
      const text = message?.role === "assistant"
        ? message.content.map((part) => (part.type === "text" ? part.text : "")).join("")
        : "";
      return { status: "done", text };
    },

    async watch(runId: string, listener: (snapshot: ExecutionSnapshot) => void) {
      const run = await open(runId);
      const watch = await run.root.watch(context);
      const emit = (view: typeof watch.value): void => {
        const live = view.docs["pi.live"] as typeof LiveDoc extends { definition: { initial(): infer T } } ? T : never;
        const inbox = view.docs["pi.inbox"] as typeof InboxDoc extends { definition: { initial(): infer T } } ? T : never;
        const committed = view.entries.flatMap((entry) => entry.model ?? []).findLast((message) => message.role === "assistant");
        const message = live?.generation?.message ?? committed;
        listener({
          busy: live?.run !== undefined,
          text: message?.role === "assistant"
            ? message.content.map((part) => (part.type === "text" ? part.text : "")).join("")
            : "",
          queued: inbox?.items.length ?? 0,
        });
      };
      emit(watch.value);
      watch.start(async (call) => {
        if (call.kind === "value") emit(call.value);
      });
      return async () => {
        await watch.stop();
      };
    },

    async resumeOwnedWork() {
      if (!existsSync(options.directory)) return [];
      const resumed: string[] = [];
      for (const entry of readdirSync(options.directory)) {
        // One run that cannot be read or opened must not strand the rest; the next start tries it again.
        try {
          const record = readRecord(join(options.directory, entry));
          if (record === undefined || !(await options.authorize({ runId: record.runId }))) continue;
          const run = await open(record.runId);
          await proceed(run);
          const live = await run.harness.snapshot(LiveDoc, run.root.id, context);
          if (live?.run !== undefined) resumed.push(record.runId);
        } catch (cause) {
          if (options.onResumeError !== undefined) options.onResumeError(entry, cause);
          // The name only: a parse error's message can quote the stored request.
          else console.warn(`Durable run ${entry} was not resumed: ${cause instanceof Error ? cause.name : "unknown error"}.`);
        }
      }
      return resumed;
    },

    usage: async (runId) => usageOf(await open(runId)),

    async close() {
      closed = true;
      const all = await Promise.allSettled(runs.values());
      runs.clear();
      for (const result of all) {
        if (result.status !== "fulfilled") continue;
        clearTimeout(result.value.timer);
        await result.value.harness.close(context);
        result.value.release();
      }
    },
  };
}
