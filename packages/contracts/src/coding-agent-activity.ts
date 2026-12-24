import { z } from "zod";

import { codingAgentPostureSchema } from "./coding-agents.ts";
import { conversationIdSchema, instantSchema, messageIdSchema, runIdSchema, runtimeIdSchema, taskIdSchema } from "./primitives.ts";

/**
 * What a coding agent's run did, as the node heard it and read it back.
 *
 * Messages, tool calls and the plan are the agent's own reports, in its own structured events. Changed files and their
 * line counts are read by the node from the run's working copy. All text was redacted before it was stored, and every
 * field here is bounded. An agent that reports none of something leaves it absent; nothing is made up for it.
 */

export const CODING_AGENT_ACTIVITY_LIMITS = {
  /** Entries kept for one run. Older ones are dropped and counted. */
  entries: 400,
  message: 4_000,
  toolName: 120,
  title: 300,
  target: 1_000,
  files: 50,
  path: 4_096,
  /** The last characters of a command's output, or of why a call failed. */
  output: 2_000,
  planSteps: 50,
  planStep: 300,
  /** Changed files listed. Totals count all of them. */
  changedFiles: 500,
  goal: 2_000,
  excerpt: 500,
  /** Entries in one read of a run. */
  page: 500,
  /** Runs in one listing. */
  runs: 50,
} as const;

const LIMITS = CODING_AGENT_ACTIVITY_LIMITS;
const bounded = (max: number) => z.string().min(1).max(max);
const count = z.number().int().nonnegative();

export const codingAgentRunStateSchema = z.enum(["starting", "running", "stop-requested", "succeeded", "failed", "stopped", "unknown"]);
export type CodingAgentRunState = z.infer<typeof codingAgentRunStateSchema>;

/** What a tool call is for. `other` is one this version does not sort; `name` still says what the agent called it. */
export const codingAgentToolKindSchema = z.enum(["command", "read", "edit", "write", "search", "web", "mcp", "subagent", "other"]);
export type CodingAgentToolKind = z.infer<typeof codingAgentToolKindSchema>;

/** `declined`: it was refused before it ran. `unknown`: the run ended and nobody said how the call ended. */
export const codingAgentToolStatusSchema = z.enum(["running", "ok", "failed", "declined", "unknown"]);
export type CodingAgentToolStatus = z.infer<typeof codingAgentToolStatusSchema>;

const entryShape = {
  /** Stable within the run. An entry that changed is read again under the same id. */
  id: bounded(200),
  /** Order of first appearance within the run: what to sort by. */
  position: z.number().int().positive(),
  /** Order of the last change within the run: what the `after` cursor is over. */
  seq: z.number().int().positive(),
  /** When the node first heard of it, and when it last changed. */
  at: instantSchema,
  updatedAt: instantSchema,
};

export const codingAgentMessageEntrySchema = z.strictObject({
  ...entryShape,
  kind: z.literal("message"),
  /** The agent's own words to the reader. Quote them as the agent's. */
  text: bounded(LIMITS.message),
  truncated: z.literal(true).optional(),
  /** It asked the person this, and was told that nobody can answer while it works. */
  question: z.literal(true).optional(),
});

export const codingAgentToolEntrySchema = z.strictObject({
  ...entryShape,
  kind: z.literal("tool"),
  tool: codingAgentToolKindSchema,
  /** The agent's own name for the tool, such as `Bash`, `commandExecution` or `server/tool`. */
  name: bounded(LIMITS.toolName),
  status: codingAgentToolStatusSchema,
  /** The agent's own description of the call, when it gave one. */
  title: bounded(LIMITS.title).optional(),
  /** The command line, the pattern, the address or the query. */
  target: bounded(LIMITS.target).optional(),
  /** Files the call names, relative to the run's copy when inside it. */
  files: z.array(bounded(LIMITS.path)).max(LIMITS.files).optional(),
  /** The tail of a command's output, or of why a call failed. Absent when the agent reported none. */
  output: bounded(LIMITS.output).optional(),
  outputTruncated: z.literal(true).optional(),
  exitCode: z.number().int().optional(),
  durationMs: count.optional(),
  endedAt: instantSchema.optional(),
});

export const codingAgentActivityEntrySchema = z.discriminatedUnion("kind", [codingAgentMessageEntrySchema, codingAgentToolEntrySchema]);
export type CodingAgentMessageEntry = z.infer<typeof codingAgentMessageEntrySchema>;
export type CodingAgentToolEntry = z.infer<typeof codingAgentToolEntrySchema>;
export type CodingAgentActivityEntry = z.infer<typeof codingAgentActivityEntrySchema>;

export const codingAgentPlanStepStatusSchema = z.enum(["pending", "in-progress", "completed"]);
export type CodingAgentPlanStepStatus = z.infer<typeof codingAgentPlanStepStatusSchema>;

/** The agent's own list of steps, as it last reported it. `startedAt` and `completedAt` are when the node heard that. */
export const codingAgentPlanSchema = z.strictObject({
  steps: z.array(z.strictObject({
    text: bounded(LIMITS.planStep),
    status: codingAgentPlanStepStatusSchema,
    startedAt: instantSchema.optional(),
    completedAt: instantSchema.optional(),
  })).max(LIMITS.planSteps),
  updatedAt: instantSchema,
  truncated: z.literal(true).optional(),
});
export type CodingAgentPlan = z.infer<typeof codingAgentPlanSchema>;

/** One changed file, as the node read it from the copy. Line counts are absent for a file that is not text, or too large. */
export const codingAgentChangedFileSchema = z.strictObject({
  path: bounded(LIMITS.path),
  change: z.enum(["added", "modified", "deleted"]),
  added: count.optional(),
  removed: count.optional(),
  binary: z.literal(true).optional(),
});
export type CodingAgentChangedFile = z.infer<typeof codingAgentChangedFileSchema>;

/**
 * What the run's copy holds against the commit it was made from. A run that goes on in an earlier copy includes what
 * that copy already held. `added` and `removed` are sums over the files that have counts.
 */
export const codingAgentChangeTotalsSchema = z.strictObject({
  fileCount: count,
  added: count,
  removed: count,
  observedAt: instantSchema,
  /** Read after the agent's process had ended. */
  final: z.boolean(),
});
export const codingAgentRunChangesSchema = codingAgentChangeTotalsSchema.extend({
  files: z.array(codingAgentChangedFileSchema).max(LIMITS.changedFiles),
  /** More files changed than are listed. */
  truncated: z.boolean(),
});
export type CodingAgentChangeTotals = z.infer<typeof codingAgentChangeTotalsSchema>;
export type CodingAgentRunChanges = z.infer<typeof codingAgentRunChangesSchema>;

export const codingAgentRunSummarySchema = z.strictObject({
  runId: runIdSchema,
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  agent: z.strictObject({ runtimeId: runtimeIdSchema, name: bounded(120), version: bounded(120).optional() }),
  /** `review` reads another run's changes and may change nothing. */
  mode: z.enum(["write", "review"]),
  posture: codingAgentPostureSchema,
  state: codingAgentRunStateSchema,
  startedAt: instantSchema,
  endedAt: instantSchema.optional(),
  /** What was asked: the task's own goal. */
  goal: bounded(LIMITS.goal).optional(),
  /** The person's message that asked for it, when it is still there. `spoken` when they said it. */
  asked: z.strictObject({ messageId: messageIdSchema, at: instantSchema, spoken: z.boolean() }).optional(),
  project: bounded(255).optional(),
  /** The project's branch the copy was made from. */
  fromBranch: bounded(255).optional(),
  /** The run's own working copy, while it is on this machine. `copyId` is what the copy routes take. */
  copy: z.strictObject({ copyId: taskIdSchema, branch: bounded(255), path: bounded(LIMITS.path) }).optional(),
  /** The latest change of anything about this run's activity. */
  seq: count,
  /** The agent's latest message, cut short. */
  lastMessage: z.strictObject({ text: bounded(LIMITS.excerpt), at: instantSchema }).optional(),
  /** The latest tool call still running. Absent once the run ended. */
  current: z.strictObject({
    id: bounded(200),
    tool: codingAgentToolKindSchema,
    name: bounded(LIMITS.toolName),
    title: bounded(LIMITS.title).optional(),
    target: bounded(LIMITS.target).optional(),
    files: z.array(bounded(LIMITS.path)).max(LIMITS.files).optional(),
    startedAt: instantSchema,
  }).optional(),
  /** Steps done and in all, and the one in progress, when the agent keeps a list. */
  plan: z.strictObject({ done: count, total: count, current: bounded(LIMITS.planStep).optional() }).optional(),
  /** Absent for a review, and until the copy was first read. */
  changes: codingAgentChangeTotalsSchema.optional(),
});
export type CodingAgentRunSummary = z.infer<typeof codingAgentRunSummarySchema>;

/** `GET /coding-agents/runs?conversationId=&limit=`: runs still open first, then the latest that ended. */
export const codingAgentRunsResponseSchema = z.strictObject({
  runs: z.array(codingAgentRunSummarySchema).max(LIMITS.runs),
});
export type CodingAgentRunsResponse = z.infer<typeof codingAgentRunsResponseSchema>;

/**
 * `GET /coding-agents/runs/:runId?after=&limit=`: one run, with the entries changed after `after` in the order they
 * changed. Pass `cursor` back as `after`; `more` says another read has more now. An entry that changed again comes back
 * under the same `id`. `plan` and `changes` are whole each time.
 */
export const codingAgentRunDetailSchema = z.strictObject({
  run: codingAgentRunSummarySchema,
  events: z.array(codingAgentActivityEntrySchema).max(LIMITS.page),
  cursor: count,
  more: z.boolean(),
  /** Older entries this run no longer keeps. */
  dropped: count,
  plan: codingAgentPlanSchema.optional(),
  changes: codingAgentRunChangesSchema.optional(),
});
export type CodingAgentRunDetail = z.infer<typeof codingAgentRunDetailSchema>;
