/**
 * @clarkcant/app-worker
 *
 * Worker host: runs one app-managed Pi session per run and reports what happened.
 *
 * The worker never owns task authority. It returns a `RunRecord` full of evidence and stops;
 * `@clarkcant/core` decides what that evidence means for the task. The distinction is load
 * bearing — if the worker could mark its own task succeeded, "the session ended" would become
 * indistinguishable from "the work was done", which is exactly the failure mode the evidence
 * model exists to prevent.
 *
 * Three rules shape this loop:
 *
 *   1. **A capability the brief does not grant is never registered**, not merely hidden from the
 *      model. A tool that is registered is reachable, so hiding is not a boundary.
 *   2. **Evidence is built from what a tool actually returned**, digested, rather than from the
 *      fact that a tool ran. "A tool was called" proves nothing about the world.
 *   3. **Settling is not succeeding.** A session that ends without producing evidence reports
 *      `not-verified`, and a run stopped by its budget says so instead of quietly reporting the
 *      work it did manage to do.
 */

import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import {
  type DataClass,
  type Evidence,
  type Instant,
  checkSendBoundary,
  dataClassSchema,
  runRecordSchema,
  type RunRecord,
} from "@clarkcant/contracts";
import type {
  PiAdapter,
  ToolDefinition,
  ToolResultGuard,
  WorkerBrief,
  WorkerEvent,
  WorkerUsage,
} from "@clarkcant/pi-adapter";
import { z } from "zod";
import { writableFileSchema } from "./pinned-file.ts";
import { driveSelectedEdit } from "./edit-steering.ts";
export { editInstruction, editSignalSchema, sameEdit, type EditBinding, type EditKind } from "./edit-steering.ts";
import {
  CAPABILITY_PROJECT_CODE_CHANGE,
  CAPABILITY_PROJECT_READ,
  createPinnedFileTools,
  ProbeMiss,
  ToolRefusal,
  LIST_PROJECT_FILES_TOOL,
  READ_PROJECT_FILE_TOOL,
  WRITE_PROJECT_FILE_TOOL,
} from "./tools.ts";
import { createRunFailures, operationOf } from "./run-failures.ts";

/** Evidence is capped by the contract; one slot is reserved for a truncation note. */
const MAX_EVIDENCE = 64;
const EVIDENCE_LIMIT = MAX_EVIDENCE - 1;

/** How much of a tool's output is quoted into an evidence summary. */
const SUMMARY_OUTPUT_CHARS = 300;

/**
 * The brief as it crosses the process boundary.
 *
 * Validated rather than asserted: a brief arriving over the wire is untrusted input, and a
 * missing `taskRevision` or a negative budget should be rejected with a field-level message
 * rather than producing a run that silently misreports itself.
 */
export const workerBriefEnvelopeSchema = z.strictObject({
  runId: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128),
  taskRevision: z.int().nonnegative(),
  /** Fencing token for the lease held while this run executes. */
  leaseEpoch: z.int().nonnegative(),
  goal: z.string().min(1).max(4000),
  projectRoots: z.array(z.string().min(1).max(1000)).max(64),
  /**
   * The roots the worker may change, when that is fewer than it may read. Absent means every project root, which is
   * what a person's request in the conversation has always been given.
   */
  writableRoots: z.array(z.string().min(1).max(1000)).max(64).optional(),
  /** When present, only this existing file in the single checkout can be overwritten. */
  writableFile: writableFileSchema.optional(),
  allowedCapabilityRefs: z.array(z.string().min(1).max(200)).max(256),
  maxWallClockMs: z.int().positive().optional(),
  maxTokens: z.int().positive().optional(),
  /**
   * The model this run is worked by, as the host chose it. Absent means the worker's own environment decides, which for a
   * dispatched worker is nothing at all: its environment carries no model and no key. Never a credential — the key for it
   * travels separately, over stdin, so this file can sit in a temporary directory without holding a secret.
   */
  model: z
    .strictObject({
      provider: z.string().min(1).max(100),
      id: z.string().min(1).max(200),
      thinkingLevel: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
    })
    .optional(),
  /**
   * The data classes the brief's model may be sent, as the host read them from its profiles. The worker holds its own
   * sends to them: the goal and guidance before the first prompt, and every tool result before the model reads it.
   * Absent means a host that predates the boundary, and nothing is checked here.
   */
  allowedDataClasses: z.array(dataClassSchema).max(4).optional(),
  /** Set when this run retries an earlier one, so lineage is never lost. */
  replacesRunId: z.string().min(1).max(128).optional(),
  /**
   * How many items the host retrieved from the conversation for this task, read on demand over the host channel.
   * Absent or zero means nothing was retrieved and the worker offers no context tool. A count, never the text: the
   * brief sits in a temporary file, and what the worker reads is re-read by the host at the moment it asks.
   */
  contextItems: z.int().min(0).max(64).optional(),
  /**
   * Which kinds of request the host that started this process answers over its channel. Set by the host whenever it opens
   * one, so a worker given a channel only to read context does not offer `run_command` or `use_browser` tools the host
   * would refuse on every call. Absent means the channel, when there is one, carries every kind.
   */
  hostChannels: z.array(z.enum(["command", "browser", "context", "capability"])).max(4).optional(),
  /**
   * The installed capabilities a routine with no folder may call through the host. Each is offered only when
   * `allowedCapabilityRefs` also grants it, and the host checks every call again.
   */
  hostCapabilities: z
    .array(z.strictObject({
      ref: z.string().min(1).max(200),
      summary: z.string().max(500),
      inputSchema: z.record(z.string(), z.unknown()).optional(),
    }))
    .max(8)
    .optional(),
  /**
   * Project guidance the host found applies to this task (#433), stated after the goal: how to do the work in the
   * folders it was given. Guidance only — it grants nothing the rest of this brief does not.
   */
  instructions: z.string().min(1).max(8000).optional(),
}).refine((brief) => {
  if (brief.writableFile === undefined) return !brief.taskId.startsWith("task_symbol_");
  return brief.projectRoots.length === 1 && isAbsolute(brief.projectRoots[0]!) &&
    brief.writableRoots?.length === 1 && brief.writableRoots[0] === brief.projectRoots[0] &&
    brief.allowedCapabilityRefs.includes(CAPABILITY_PROJECT_CODE_CHANGE) &&
    brief.allowedCapabilityRefs.every((ref) => ref === CAPABILITY_PROJECT_READ || ref === CAPABILITY_PROJECT_CODE_CHANGE) &&
    !brief.hostChannels?.length && !brief.contextItems && brief.instructions === undefined;
}, { path: ["writableFile"], error: "a selected file requires one matching checkout and file tools only" });

// Derived from the schema rather than declared alongside it. Two declarations of the same shape
// drift, and the drift only shows up as a run that misreports a field it read wrong.
export type WorkerBriefEnvelope = z.infer<typeof workerBriefEnvelopeSchema>;

/**
 * A tool the worker may register.
 *
 * `capabilityRef` is what the brief grants; `proves` is what a successful call demonstrates.
 * Requiring `proves` is deliberate: a tool whose success demonstrates nothing cannot produce
 * evidence, so registering it would only produce activity that looks like progress.
 */
export interface WorkerTool extends Omit<ToolDefinition, "execute"> {
  capabilityRef: string;
  proves: Evidence["kind"];
  /** What the tool did, plus, for a tool that wrote a file, which file and the digest of what it wrote. */
  execute: (params: Record<string, unknown>) => Promise<Awaited<ReturnType<ToolDefinition["execute"]>> & { wrote?: WrittenFile }>;
}

/** A file a tool wrote during the run: its resolved path, and the SHA-256 (hex) of the bytes it wrote. */
export interface WrittenFile {
  path: string;
  sha256: string;
}

/** The most written files one run reports; the rest are left out rather than flooding the host. */
export const MAX_OUTPUTS = 64;

export interface WorkerDeps {
  adapter: PiAdapter;
  /** The node this worker is executing for. Recorded, never chosen here. */
  nodeId: string;
  /** Every tool the host could offer. The brief's capabilities reduce this set. */
  availableTools: readonly WorkerTool[];
  now?: () => Instant;
  /**
   * How a turn is started. Defaults to `adapter.prompt`.
   *
   * A seam rather than a direct call so a test can model a session that never settles, and so
   * a retry policy can be added later without touching the budget logic.
   */
  drive?: (sessionId: string, goal: string) => Promise<void>;
  /** The parent opened the private addition channel for this selected-file worker. */
  editChannel?: boolean;
  onEvent?: (event: WorkerEvent) => void;
  /**
   * Text that must never reach the run record, such as the provider key this worker was handed.
   *
   * Cut out of a message before it is shortened into a summary, not after: a provider error that quotes the key and is
   * cut in the middle of it would otherwise leave a prefix no exact-match redaction downstream can recognise.
   */
  secrets?: readonly string[];
  /**
   * Tools that read the task's own background from the host, such as `read_context`. Offered whatever the brief's
   * capabilities, because they read only what the host retrieved for this task, and never wrapped for evidence: a run
   * that only read its context demonstrated nothing.
   */
  contextTools?: readonly ToolDefinition[];
}

export type WorkerStopReason = "settled" | "wall-clock-budget" | "token-budget" | "failed";

const TOKEN_PARTS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;

/** Pi's session estimate is not a receipt. Context size is not part of what this run spent. */
export type WorkerRunUsage = Pick<WorkerUsage, "turns" | "tokens" | (typeof TOKEN_PARTS)[number]> & {
  estimatedCostUsd?: number;
};

export interface WorkerRunResult {
  record: RunRecord;
  sessionId: string;
  usage: WorkerRunUsage;
  stopReason: WorkerStopReason;
  /**
   * Capability refs the brief did not grant. Reported so a caller can see what the worker was
   * denied rather than inferring it from a failure.
   */
  withheldCapabilities: string[];
  /** Session a later run should resume from, when the adapter offers one. */
  sessionFile: string | undefined;
  /**
   * The files this run wrote, each once with the digest of its last write, in the order first written. A host that
   * hands them on checks the digest against the file first, so one changed since is not passed off as this run's.
   */
  outputs: WrittenFile[];
}

export const WORKER_STATUS = "implemented-run-loop";

function digestOf(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
}

/**
 * JSON with keys in a stable order.
 *
 * Two calls with the same arguments must digest identically, otherwise a digest would depend on
 * property insertion order and stop being a usable "did this change?" signal.
 */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** `text` with every occurrence of each non-empty secret replaced by a marker that says something was removed. */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let redacted = text;
  for (const secret of secrets) {
    if (secret !== "") redacted = redacted.split(secret).join("[redacted]");
  }
  return redacted;
}

/**
 * What a session has spent, in tokens: the adapter's total when it gives one, else the sum of the parts it does give.
 *
 * A real provider reports input, output and cache tokens separately and no total, so a budget read from the total alone
 * would never be reached by the one kind of session it exists for. Absent only when the adapter reports nothing at all,
 * so "spent nothing" and "this adapter does not say" stay two different answers.
 */
export function spentTokens(usage: WorkerUsage): number | undefined {
  if (usage.tokens !== undefined) return usage.tokens;
  const parts = TOKEN_PARTS.map((name) => usage[name]).filter(
    (part): part is number => part !== undefined,
  );
  return parts.length === 0 ? undefined : parts.reduce((sum, part) => sum + part, 0);
}

/**
 * Run one worker session and return its evidence.
 *
 * Resolves for a run that accomplished nothing, because "nothing was demonstrated" is a result
 * the caller must judge. It rejects only when the worker could not run at all.
 */
export async function runWorker(
  envelope: WorkerBriefEnvelope,
  deps: WorkerDeps,
): Promise<WorkerRunResult> {
  const now = deps.now ?? ((): Instant => new Date().toISOString() as Instant);
  const startedAt = now();

  // Rule 1: the brief reduces the tool set before anything is registered.
  // Direct callers must enforce the same scope as the process entry point, even if given an ordinary root-wide writer.
  if (envelope.writableFile !== undefined || envelope.taskId.startsWith("task_symbol_")) {
    envelope = workerBriefEnvelopeSchema.parse(envelope);
  }
  const offered = deps.availableTools.filter((tool) =>
    envelope.allowedCapabilityRefs.includes(tool.capabilityRef),
  );
  const permitted = envelope.writableFile === undefined ? offered :
    (await createPinnedFileTools(envelope.projectRoots[0]!, envelope.writableFile)).filter(
      ({ name, capabilityRef }) => offered.some((tool) => tool.name === name && tool.capabilityRef === capabilityRef),
    );
  const withheld = new Set<string>();
  for (const tool of deps.availableTools) {
    if (!envelope.allowedCapabilityRefs.includes(tool.capabilityRef)) withheld.add(tool.capabilityRef);
  }
  const withheldCapabilities = [...withheld];
  const permittedNames = new Set(permitted.map((tool) => tool.name));

  // Rule 2: evidence is captured where the tool result exists, so the digest is of real output.
  const observed: Evidence[] = [];
  const failures = createRunFailures();
  // Keyed by path, so a file written twice is reported once with what it holds now.
  const outputs = new Map<string, string>();

  const recordFailure = (
    toolName: string,
    ref: string,
    message: string,
    how: { operation?: string | undefined; secret?: string; permanent?: boolean; unstarted?: boolean } = {},
  ): void => {
    failures.record(toolName, {
      kind: "log-excerpt",
      ref,
      summary: `${toolName} failed: ${truncate(redactSecrets(message, deps.secrets), SUMMARY_OUTPUT_CHARS)}`,
      verdict: "contradicted",
      observedAt: now(),
    }, how);
  };
  /** Calls this run's own wrapper saw fail, so the adapter's `tool-end` for the same call is not a second failure. */
  const wrapperFailed = new Map<string, string | undefined>();
  /** What this run wrote, by resolved path: not finding it again is a finding about the work, not an empty look. */
  const written = new Set<string>();
  /**
   * The latest look that found nothing, until a later call verifies something. Left at the end of a run it is reported
   * as not verified: `grep newName` after an edit that did not land finds nothing too.
   */
  let unanswered: Evidence | undefined;

  // Filled in once the session exists. A tool is only ever called after the prompt, which is after that.
  let sessionId = "";

  /*
   * The send boundary, held here as well as by the host: the host checked the goal and guidance before it started this
   * process, and checks them again below before the first prompt; only this process sees what a tool returns, so a result
   * the model may not receive is replaced, before the model reads it, by a note that it was withheld. The replacing is
   * the adapter's, through the brief's `toolResultGuard`, so it covers every tool the session holds — these, the context
   * readers and the scoped filesystem tools the adapter binds to the roots — on one path, an image dropped with the text.
   * The evidence keeps its digest of the real output but quotes none of it.
   */
  const allowed = envelope.allowedDataClasses;
  const withheldClass = (text: string, parts: readonly string[] = []): DataClass | undefined => {
    if (allowed === undefined) return undefined;
    const check = checkSendBoundary({ allowed, texts: [text, ...parts] });
    return check.ok ? undefined : check.dataClass;
  };
  const toolResultGuard: ToolResultGuard = ({ text, parts }) => {
    const dataClass = withheldClass(text, parts);
    return dataClass === undefined
      ? { withheld: false }
      : {
          withheld: true,
          text:
            `[The result of this call carries ${dataClass} data, which this run's model may not receive, so it was withheld ` +
            "from you. The call itself ran. Report that the result was withheld for its data class and continue without it.]",
        };
  };

  /*
   * The permitted tools, wrapped so each call leaves evidence, and handed over when the session is created.
   *
   * At creation rather than added afterwards: a real session fixes its tool registry when it is created, and a tool
   * appended later never reaches the allowlist the system prompt is written from, so a model would be told it has no
   * tools and invent some. Rule 1 still holds, because only the permitted tools are in this list at all.
   */
  const customTools: ToolDefinition[] = permitted.map((tool) => ({
    name: tool.name,
    label: tool.label,
    description: tool.description,
    parameters: tool.parameters,
    ...(tool.promptSnippet === undefined ? {} : { promptSnippet: tool.promptSnippet }),
    execute: async (params: Record<string, unknown>, callId?: string) => {
      const ref = `worker:${sessionId}:${tool.name}`;
      const operation = operationOf(tool.name, params, stableJson);
      const secret = typeof params["secretRef"] === "string" ? params["secretRef"].trim() : "";
      try {
        const { wrote, ...result } = await tool.execute(params);
        if (wrote !== undefined && (outputs.has(wrote.path) || outputs.size < MAX_OUTPUTS)) {
          outputs.set(wrote.path, wrote.sha256);
        }
        if (wrote !== undefined) written.add(wrote.path);
        unanswered = undefined;
        const withheld = withheldClass(result.text);
        // What failed earlier on this same operation was put right by this call; say so on the success rather than
        // letting the earlier attempt settle the whole run.
        const corrected = failures.supersede(tool.name, operation, secret);
        const correctedNote = corrected === 0 ? "" : ` (succeeded after ${String(corrected)} earlier failed attempt${corrected === 1 ? "" : "s"})`;
        observed.push({
          kind: tool.proves,
          ref,
          digest: digestOf([tool.name, stableJson(params), result.text]),
          summary:
            (withheld === undefined
              ? `${tool.name} reported: ${truncate(redactSecrets(result.text, deps.secrets), SUMMARY_OUTPUT_CHARS)}`
              : `${tool.name} reported ${withheld} data, withheld from the model`) + correctedNote,
          verdict: "verified",
          observedAt: now(),
        });
        return result;
      } catch (cause) {
        // A look that found nothing is the model's to read; on its own it neither proves nor disproves the work.
        if (cause instanceof ProbeMiss && (cause.path === undefined || !written.has(cause.path))) {
          unanswered = {
            kind: "log-excerpt",
            ref,
            summary:
              `${tool.name} found nothing, and nothing was verified afterwards: ` +
              truncate(redactSecrets(describe(cause), deps.secrets), SUMMARY_OUTPUT_CHARS),
            verdict: "not-verified",
            observedAt: now(),
          };
          wrapperFailed.set(callId ?? tool.name, operation);
          throw cause;
        }
        const message = describe(cause);
        recordFailure(tool.name, ref, message, {
          operation,
          secret,
          // A refusal is a decision about the request, not a step that can be got right by trying again.
          permanent: cause instanceof ToolRefusal || /^refused\b/i.test(message),
        });
        wrapperFailed.set(callId ?? tool.name, operation);
        throw cause;
      }
    },
  }));
  // The host narrows what these read to the model's ceiling; the brief's guard holds them to the boundary as well.
  const contextTools = envelope.writableFile === undefined
    ? (deps.contextTools ?? []).filter((tool) => !permittedNames.has(tool.name)) : [];
  customTools.push(...contextTools);

  // A single "." describes the whole run only when every active tool uses the same project folder.
  const writesAtProjectRoot = envelope.writableRoots === undefined ||
    (envelope.writableRoots.length === 1 && envelope.writableRoots[0] === envelope.projectRoots[0]);
  const projectRelativePaths =
    envelope.projectRoots.length === 1 &&
    customTools.length > 0 &&
    customTools.every(
      ({ name }) => name === READ_PROJECT_FILE_TOOL || name === LIST_PROJECT_FILES_TOOL ||
        (name === WRITE_PROJECT_FILE_TOOL && writesAtProjectRoot),
    );

  // The goal and the guidance, checked before a session exists: a brief its model may not be sent is not run at all.
  const prompt = envelope.instructions === undefined ? envelope.goal : `${envelope.goal}\n\n${envelope.instructions}`;
  if (allowed !== undefined) {
    const check = checkSendBoundary({ allowed, texts: [envelope.goal, envelope.instructions] });
    if (!check.ok) {
      throw new Error(
        `${check.code}: the brief carries ${check.dataClass} data, which its model may not receive; nothing was sent to the model`,
      );
    }
  }

  const brief: WorkerBrief = {
    goal: envelope.goal,
    projectRoots: envelope.projectRoots,
    allowedCapabilityRefs: envelope.allowedCapabilityRefs,
    customTools,
    ...(projectRelativePaths ? { projectRelativePaths } : {}),
    ...(allowed === undefined ? {} : { toolResultGuard }),
    ...(envelope.maxWallClockMs === undefined ? {} : { maxWallClockMs: envelope.maxWallClockMs }),
    ...(envelope.maxTokens === undefined ? {} : { maxTokens: envelope.maxTokens }),
  };

  const handle = await deps.adapter.createWorkerSession(brief);
  sessionId = handle.sessionId;

  // Narrowed to exactly the permitted names and the context readers: anything the adapter added on its own is not this
  // run's to offer.
  await deps.adapter.setActiveTools(handle.sessionId, [...permittedNames, ...contextTools.map((tool) => tool.name)]);

  /*
   * The token budget, checked after every turn rather than once the session has settled.
   *
   * A real model spends as it goes, so a ceiling read only at the end is a bill, not a limit. Crossing it aborts the
   * session, which cancels the provider call in flight, and the run reports the budget as why it stopped.
   */
  let budgetStop: WorkerStopReason | undefined;
  const overTokenBudget = (): number | undefined => {
    if (envelope.maxTokens === undefined) return undefined;
    const spent = spentTokens(deps.adapter.usage(handle.sessionId));
    return spent !== undefined && spent > envelope.maxTokens ? spent : undefined;
  };

  // A tool the adapter says failed is a contradiction even if it never reached our wrapper.
  const unsubscribe = deps.adapter.subscribe(handle.sessionId, (event) => {
    deps.onEvent?.(event);
    if (event.type === "error") {
      // The abort this run asked for is the budget's doing, which the run reports as its own reason.
      if (budgetStop === undefined) recordFailure("session", `worker:${handle.sessionId}`, event.message);
    }
    if (event.type === "tool-end" && event.isError && permittedNames.has(event.toolName)) {
      // Already recorded with its reason by the wrapper. Otherwise the call was turned down before the tool ran.
      if (!wrapperFailed.delete(event.toolCallId) && !wrapperFailed.delete(event.toolName)) {
        recordFailure(event.toolName, `worker:${handle.sessionId}:${event.toolCallId}`, "tool reported an error", {
          unstarted: true,
        });
      }
    }
    if (event.type === "turn-end" && budgetStop === undefined) {
      const spent = overTokenBudget();
      if (spent !== undefined) {
        budgetStop = "token-budget";
        void deps.adapter
          .abort(handle.sessionId, `token budget of ${String(envelope.maxTokens)} exceeded at ${String(spent)}`)
          .catch(() => undefined);
      }
    }
  });

  // The goal first, then the project's guidance for it (`prompt`, above), so the request is what the run reads first.
  let stopReason: WorkerStopReason = "settled";
  const drive = deps.drive ?? ((id: string, goal: string) => deps.editChannel && envelope.writableFile
    ? driveSelectedEdit(envelope, deps.adapter, id, goal, () => budgetStop !== undefined || stopReason !== "settled")
    : deps.adapter.prompt(id, goal));
  try {
    const budgetMs = envelope.maxWallClockMs;
    if (budgetMs === undefined) {
      await drive(handle.sessionId, prompt);
    } else {
      // Rule 3, in the small: exceeding the budget stops the run rather than being noticed
      // afterwards, so a runaway worker cannot spend without a limit.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const outcome = await Promise.race([
          (async (): Promise<"settled"> => {
            await drive(handle.sessionId, prompt);
            return "settled";
          })(),
          new Promise<"wall-clock">((resolve) => {
            timer = setTimeout(() => resolve("wall-clock"), budgetMs);
          }),
        ]);
        if (outcome === "wall-clock") {
          stopReason = "wall-clock-budget";
          await deps.adapter.abort(
            handle.sessionId,
            `wall-clock budget of ${budgetMs} ms exceeded`,
          );
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
  } catch (cause) {
    stopReason = "failed";
    if (budgetStop === undefined) recordFailure("session", `worker:${handle.sessionId}`, describe(cause));
  }
  if (budgetStop !== undefined) stopReason = budgetStop;

  const adapterUsage = deps.adapter.usage(handle.sessionId);
  const tokens = spentTokens(adapterUsage);
  const usage: WorkerRunUsage = { turns: adapterUsage.turns };
  // Pi fills an unreported breakdown and an unpriced model with zeroes. Keep an explicit total from other adapters.
  if (tokens !== undefined && (tokens !== 0 || adapterUsage.tokens !== undefined)) {
    usage.tokens = tokens;
    for (const name of TOKEN_PARTS) {
      const part = adapterUsage[name];
      if (part !== undefined) usage[name] = part;
    }
  }
  const estimate = adapterUsage.costUsd;
  if (estimate !== undefined && Number.isFinite(estimate) && estimate > 0) usage.estimatedCostUsd = estimate;

  // The last turn's spend is only known once it ends, so a session that settled past its budget is still stopped by it.
  if (stopReason === "settled" && envelope.maxTokens !== undefined && tokens !== undefined && tokens > envelope.maxTokens) {
    stopReason = "token-budget";
    await deps.adapter.abort(handle.sessionId, `token budget of ${String(envelope.maxTokens)} exceeded at ${String(tokens)}`);
  }

  unsubscribe();
  await deps.adapter.dispose(handle.sessionId);

  const evidence: Evidence[] = [...observed, ...failures.all(), ...(unanswered === undefined ? [] : [unanswered])];

  if (evidence.length > EVIDENCE_LIMIT) {
    // Truncation is reported rather than silent: a caller that cannot see the dropped evidence
    // would be reading an incomplete account of the run.
    const dropped = evidence.length - EVIDENCE_LIMIT;
    evidence.length = EVIDENCE_LIMIT;
    evidence.push({
      kind: "log-excerpt",
      summary: `${dropped} further evidence entries were collected and dropped at the contract limit`,
      verdict: "not-verified",
      observedAt: now(),
    });
  }

  if (stopReason !== "settled") {
    const why =
      stopReason === "wall-clock-budget"
        ? "its wall-clock budget"
        : stopReason === "token-budget"
          ? "its token budget"
          : "a failure before the session settled";
    evidence.push({
      kind: "absent",
      summary: `the run was stopped by ${why}; the work is unfinished and this run does not report it as done`,
      verdict: "not-verified",
      observedAt: now(),
    });
  } else if (evidence.length === 0) {
    // A settled session produced no proof of anything. Reporting success here is precisely the
    // mistake the evidence model exists to catch. Every call of a permitted tool leaves evidence,
    // so a run that had tools and none here answered without calling one: said plainly, because the
    // work was only ever going to be done through those tools, and a model that cannot call tools
    // ends exactly like this.
    evidence.push({
      kind: "absent",
      summary:
        permitted.length > 0
          ? `the model answered without using any of its tools (${[...permittedNames].join(", ")}), so nothing was done; ` +
            "this is not a result, and the model may not be able to call tools"
          : "the session settled without producing any verifiable evidence; this is not a result",
      verdict: "not-verified",
      observedAt: now(),
    });
  }

  const record = runRecordSchema.parse({
    runId: envelope.runId,
    taskId: envelope.taskId,
    taskRevision: envelope.taskRevision,
    executionNodeId: deps.nodeId,
    leaseEpoch: envelope.leaseEpoch,
    ...(envelope.replacesRunId === undefined ? {} : { replacesRunId: envelope.replacesRunId }),
    startedAt,
    endedAt: now(),
    evidence,
  });

  return {
    record,
    sessionId: handle.sessionId,
    usage,
    stopReason,
    withheldCapabilities,
    // The real path, so a caller can resume the run instead of repeating it. Reporting `undefined`
    // here meant every run started from nothing, which is also why there was no transcript to
    // search.
    sessionFile: handle.sessionFile,
    outputs: [...outputs].map(([path, sha256]) => ({ path, sha256 })),
  };
}
