import { z } from "zod";

import {
  digestSchema, effectCategorySchema, instantSchema, nodeIdSchema, resourceHandleIdSchema, runIdSchema, runtimeIdSchema, taskIdSchema,
} from "./primitives.ts";
import { codingAgentPostureSchema } from "./coding-agents.ts";
import { projectRelativePathSchema } from "./composer-references.ts";
import { resourceLabelSchema, resourceReferenceKindSchema } from "./resource-references.ts";
import { turnOriginSchema } from "./turn-origin.ts";
import { MAX_WEBSITE_SHOTS, websiteReviewSchema } from "./website-review.ts";

/** A README of a repository, in the root, in the folder of a package or for one language. Names no other system holds are left out. */
export const readmeFileSchema = z.string().max(220).regex(/^(?:\.github\/)?(?:@?[\w-][\w.-]*\/)*readme(?:[._-][\w-]+)*\.md$/i);

/** How many things a person can hand a coding agent with one request: as many as one message can carry. */
export const CODING_AGENT_INPUTS_MAX = 8;

/**
 * Task and run lifecycle.
 *
 * Two invariants drive the shape of this table:
 *
 * 1. A worker going idle, an LLM finishing a turn, or a socket closing is never
 *    success. The only path into `succeeded` is `verifying` with recorded
 *    evidence. There is deliberately no `idle -> succeeded` edge to be tempted by.
 * 2. An external effect that may already have landed is never retried. The
 *    `uncertain` state exists so a timeout becomes a question for reconciliation
 *    instead of a silent second write.
 */

export const taskStateSchema = z.enum([
  "queued",
  "resolving",
  "waiting_input",
  "waiting_capability",
  "waiting_approval",
  "dispatched",
  "running",
  "pause_requested",
  "paused",
  "cancel_requested",
  "verifying",
  "succeeded",
  "failed",
  "cancelled",
  "uncertain",
  "reconciling",
]);
export type TaskState = z.infer<typeof taskStateSchema>;

export const TERMINAL_TASK_STATES = ["succeeded", "failed", "cancelled"] as const satisfies readonly TaskState[];

export function isTerminal(state: TaskState): boolean {
  return state === "succeeded" || state === "failed" || state === "cancelled";
}

/**
 * States that hold no worker and therefore cost nothing while waiting. They must
 * still accept cancellation and must not spin: `waiting_capability` keeps a
 * continuation (envelope.ts), not a live agent loop.
 */
export const PARKED_TASK_STATES = [
  "waiting_input",
  "waiting_capability",
  "waiting_approval",
  "paused",
] as const satisfies readonly TaskState[];

export function isParked(state: TaskState): boolean {
  return (PARKED_TASK_STATES as readonly TaskState[]).includes(state);
}

/**
 * Every event the reducer understands. Adding a state without adding its entry
 * and exit events fails the totality test in `test/task-machine.spec.ts`.
 */
export const taskEventSchema = z.enum([
  "resolve.start",
  "resolve.need_input",
  "resolve.need_capability",
  "resolve.need_approval",
  "resolve.ready",
  "resolve.failed",
  "input.provided",
  "capability.ready",
  "approval.granted",
  "dispatch.acknowledged",
  "dispatch.timed_out",
  "run.needs_approval",
  "run.approval_granted",
  "run.approval_denied",
  "run.approval_expired",
  "run.verifying",
  "verify.passed",
  "verify.failed",
  "pause.requested",
  "pause.reached",
  "resume.requested",
  "cancel.requested",
  "cancel.confirmed",
  "effect.unknown",
  "reconcile.start",
  "reconcile.succeeded",
  "reconcile.failed",
  "reconcile.cancelled",
  "reconcile.parked",
]);
export type TaskEvent = z.infer<typeof taskEventSchema>;

/**
 * The transition table.
 *
 * `null` means the pair is not a legal transition and the reducer refuses it
 * rather than ignoring it — an ignored illegal event is indistinguishable from a
 * lost one at the UI layer.
 */
const TRANSITIONS: Record<TaskState, Partial<Record<TaskEvent, TaskState>>> = {
  queued: {
    "resolve.start": "resolving",
  },
  resolving: {
    "resolve.need_input": "waiting_input",
    "resolve.need_capability": "waiting_capability",
    "resolve.need_approval": "waiting_approval",
    "resolve.ready": "dispatched",
    // Resolution must not hang forever: a resolution failure is terminal and
    // leaves a run with explicit lineage rather than a task stuck forever.
    "resolve.failed": "failed",
  },
  waiting_input: {
    "input.provided": "resolving",
  },
  waiting_capability: {
    "capability.ready": "queued",
  },
  waiting_approval: {
    // Resolution parked before a worker ever ran; the resolver picks up again from `queued`.
    "approval.granted": "queued",
    // The execution-policy gate parked a run already dispatched; it resumes where it left off, on the same
    // execution node, rather than being resolved a second time.
    "run.approval_granted": "dispatched",
    // A person refused the operation the task was parked for, or nobody decided before its deadline passed.
    // Either way there is no path left to resume on: the task is terminal rather than parked forever.
    "run.approval_denied": "failed",
    "run.approval_expired": "failed",
  },
  dispatched: {
    "dispatch.acknowledged": "running",
    // The executor never confirmed acceptance. Whether it started is unknown.
    "dispatch.timed_out": "uncertain",
  },
  running: {
    "run.verifying": "verifying",
    "pause.requested": "pause_requested",
    "effect.unknown": "uncertain",
    // The execution-policy gate needs a decision before this run's effect may happen. No evidence exists yet, so
    // this is not a failure - the task is parked exactly like an approval requested during resolution.
    "run.needs_approval": "waiting_approval",
  },
  pause_requested: {
    "pause.reached": "paused",
    "effect.unknown": "uncertain",
  },
  paused: {
    "resume.requested": "queued",
  },
  cancel_requested: {
    "cancel.confirmed": "cancelled",
    "effect.unknown": "uncertain",
  },
  verifying: {
    "verify.passed": "succeeded",
    "verify.failed": "failed",
    "effect.unknown": "uncertain",
  },
  uncertain: {
    "reconcile.start": "reconciling",
  },
  reconciling: {
    "reconcile.succeeded": "succeeded",
    "reconcile.failed": "failed",
    "reconcile.cancelled": "cancelled",
    "reconcile.parked": "paused",
  },
  succeeded: {},
  failed: {},
  cancelled: {},
};

/**
 * Cancellation is not a per-state privilege. Any non-terminal task can be asked
 * to stop; the request routes through `cancel_requested` so that the executor
 * gets a chance to confirm what actually happened.
 */
export function cancellationTarget(state: TaskState): TaskState | undefined {
  if (isTerminal(state)) return undefined;
  if (state === "cancel_requested") return undefined;
  return "cancel_requested";
}

export type TransitionOutcome =
  | { ok: true; state: TaskState; changed: boolean }
  | { ok: false; code: "ILLEGAL_TRANSITION"; message: string };

/**
 * Apply one task event.
 *
 * Cancellation is handled before the explicit table so that a non-terminal state
 * added later cannot forget to accept it.
 */
export function reduceTask(state: TaskState, event: TaskEvent): TransitionOutcome {
  if (event === "cancel.requested") {
    const target = cancellationTarget(state);
    if (!target) {
      return {
        ok: false,
        code: "ILLEGAL_TRANSITION",
        message: `task in terminal state ${state} cannot be cancelled`,
      };
    }
    return { ok: true, state: target, changed: target !== state };
  }

  const next = TRANSITIONS[state][event];
  if (!next) {
    return {
      ok: false,
      code: "ILLEGAL_TRANSITION",
      message: `event ${event} is not valid in state ${state}`,
    };
  }
  return { ok: true, state: next, changed: next !== state };
}

export function legalEvents(state: TaskState): TaskEvent[] {
  const explicit = Object.keys(TRANSITIONS[state]) as TaskEvent[];
  if (cancellationTarget(state)) return [...explicit, "cancel.requested"];
  return explicit;
}

export function statesReachableFrom(state: TaskState): TaskState[] {
  const targets = new Set<TaskState>();
  for (const event of legalEvents(state)) {
    const outcome = reduceTask(state, event);
    if (outcome.ok) targets.add(outcome.state);
  }
  return [...targets];
}

/**
 * Whether every declared state can actually be reached from the entry state.
 *
 * A state nothing can reach is either a missing transition or a leftover from a
 * design that changed. Both are worth failing a build over, because an unreachable
 * state means some recovery path the UI expects does not exist.
 */
export function allStatesReachable(entry: TaskState = "queued"): boolean {
  const seen = new Set<TaskState>([entry]);
  const queue: TaskState[] = [entry];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of statesReachableFrom(current)) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return taskStateSchema.options.every((state) => seen.has(state));
}

/* ------------------------------------------------------------------ *
 * Records
 * ------------------------------------------------------------------ */

export const evidenceSchema = z.strictObject({
  kind: z.enum([
    "exit-status",
    "file-diff",
    "file-version",
    "api-receipt",
    "read-after-write",
    "browser-observation",
    "test-output",
    "screenshot",
    "log-excerpt",
    "absent",
  ]),
  /** Opaque reference to the evidence blob, not the blob itself. */
  ref: z.string().min(1).max(300).optional(),
  digest: z.string().min(1).max(120).optional(),
  summary: z.string().min(1).max(1000),
  /**
   * `not-verified` is a first-class outcome. A task whose evidence is missing
   * reports this instead of a polished success card.
   */
  verdict: z.enum(["verified", "not-verified", "contradicted"]),
  observedAt: instantSchema,
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const runRecordSchema = z.strictObject({
  runId: z.string().min(1).max(128),
  taskId: z.string().min(1).max(128),
  /** Revision of the task this run executed. A newer revision needs a new run. */
  taskRevision: z.int().nonnegative(),
  executionNodeId: z.string().min(1).max(128),
  /** Fencing token for the lease held while this run was executing. */
  leaseEpoch: z.int().nonnegative(),
  /** Lineage, so `terminal` never means "started from nowhere". */
  replacesRunId: z.string().min(1).max(128).optional(),
  startedAt: instantSchema,
  endedAt: instantSchema.optional(),
  evidence: z.array(evidenceSchema).max(64),
});
export type RunRecord = z.infer<typeof runRecordSchema>;

/** The work a person gave a coding agent: the agent, the pinned commit, and what it goes on from or reads. */
export const codingAgentWorkSchema = z.strictObject({
  version: z.literal(1),
  messageId: z.string().min(1).max(128),
  runtimeId: runtimeIdSchema,
  /**
   * The most this run may start with, as the setting stood when the person asked. The run takes the lower of this
   * and the setting at launch, so a later change can only take access away from work already asked for.
   */
  posture: codingAgentPostureSchema,
  head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  pinnedBranch: z.strictObject({
    projectId: z.string().min(1).max(128),
    repositoryId: z.string().regex(/^[a-f0-9]{64}$/),
    branch: z.string().min(1).max(255),
    sourceBranch: z.string().min(1).max(255),
    sourceHead: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  }),
  /**
   * An earlier run this one goes on from, in that run's own working copy. `resume` hands the agent its own session
   * back; `checkpoint` starts a new session on the files as they are.
   */
  continues: z.strictObject({
    checkoutTaskId: taskIdSchema,
    taskId: taskIdSchema,
    runId: runIdSchema,
    how: z.enum(["resume", "checkpoint"]),
  }).optional(),
  /** One exact revision of another run's changes to read. A review run changes nothing. */
  review: z.strictObject({
    taskId: taskIdSchema,
    runId: runIdSchema,
    headSha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    digest: digestSchema,
  }).optional(),
  /**
   * What the person attached or pointed at for this work, as references the node holding them issued. Each is
   * looked up again right before the agent starts. None says where anything is, and none is permission by itself.
   */
  inputs: z.array(z.strictObject({
    handle: resourceHandleIdSchema,
    nodeId: nodeIdSchema,
    revision: z.string().min(1).max(200),
    kind: resourceReferenceKindSchema,
    label: resourceLabelSchema,
  })).min(1).max(CODING_AGENT_INPUTS_MAX).optional(),
}).refine((agent) => !agent.continues || !agent.review, "a review is a run of its own")
  .refine((agent) => !agent.inputs || !agent.review, "a review reads one set of changes and nothing else");

const publicGuidePath = z.string().max(180).regex(/^\/(?:[a-z0-9][a-z0-9_-]*\/)*[a-z0-9][a-z0-9_-]*\/?$/i).optional();

/**
 * Why a task exists, carried from the moment it is created (#197).
 *
 * A boolean "the user asked for this" was enough while every task started from a turn. A task a
 * persistent automation starts is still the user's intent, but only for what they gave it; one a
 * peer delegates is the intent a grant allowed; one the node starts for itself is nobody's. The
 * policy reads this, not a flag each call site sets to `true`.
 */
export const intentOriginSchema = z.discriminatedUnion("kind", [
  /** A person asked in this conversation. */
  z.strictObject({
    kind: z.literal("interactive"),
    principalId: z.string().min(1).max(128),
    /**
     * The web sites the person named for this request, as origins (`https://shop.example`), checked against their own
     * words when the task was created. Only a browser task carries them, and they are the whole of what it may act on:
     * the dispatcher uses this list and never reads sites back out of the goal's text.
     */
    sites: z.array(z.string().min(1).max(300)).min(1).max(8).optional(),
    /** Public homepage and an optional guide on the same origin. No storage or model transfer is implied. */
    websiteCapture: z.strictObject({
      version: z.literal(1),
      messageId: z.string().min(1).max(128),
      name: z.string().min(1).max(100),
      projectId: z.string().min(1).max(128),
      repository: z.string().min(1).max(141),
      repositoryId: z.string().regex(/^[a-f0-9]{64}$/),
      readmeDigest: digestSchema,
      retake: z.strictObject({
        review: websiteReviewSchema,
        index: z.int().min(0).max(MAX_WEBSITE_SHOTS - 1),
        withoutSidebar: z.boolean(),
        chartOnly: z.literal(true).optional(),
      }).optional(),
      guidePath: publicGuidePath,
      /** Only a new multiple-image request can authorize this second documented candidate. */
      alternateGuidePath: publicGuidePath,
      branch: z.string().min(1).max(255),
      head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      origin: z.string().regex(/^https:\/\/[a-z0-9.-]+$/).max(300),
    }).optional(),
    /** A new operation that may reverse only the confirmed changes of one earlier draft. */
    readmeUndo: z.strictObject({
      version: z.literal(1),
      taskId: taskIdSchema,
      runId: z.string().min(1).max(128),
      taskRevision: z.int().nonnegative(),
      digest: digestSchema,
    }).optional(),
    /** A person's separate instruction to Pi, bound to a single answered code-name question. */
    symbolEdit: z.strictObject({
      version: z.literal(1),
      messageId: z.string().min(1).max(128),
      selectionId: z.string().min(1).max(128),
      optionId: z.string().regex(/^[\w-]{43}_[0-7]$/),
      symbol: z.string().regex(/^[a-z_][a-z0-9_]{2,79}$/i),
      path: z.string().min(1).max(240),
      head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      pinnedBranch: z.strictObject({
        projectId: z.string().min(1).max(128),
        repositoryId: z.string().regex(/^[a-f0-9]{64}$/),
        branch: z.string().min(1).max(255),
        sourceBranch: z.string().min(1).max(255),
        sourceHead: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      }),
    }).optional(),
    /**
     * Work handed to a coding agent installed on this node, by its opaque runtime id. Its name is looked up, never
     * stored as a type. The repository is pinned here, before anything is started.
     */
    codingAgent: codingAgentWorkSchema.optional(),
    /** A local README draft. Ordered attachment references remain on the person's message. */
    readmeImages: z.strictObject({
      version: z.literal(1),
      messageId: z.string().min(1).max(128),
      projectId: z.string().min(1).max(128),
      repositoryId: z.string().regex(/^[a-f0-9]{64}$/),
      branch: z.string().min(1).max(255),
      head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
      selection: z.string().regex(/^[a-f0-9]{64}$/),
      count: z.number().int().min(1).max(8),
      /** Selected images the README at `head` already shows. They stay as they are and the draft adds only the others. */
      present: z.array(digestSchema).min(1).max(7).optional(),
      /** The path of one of those in the README at `head`. The others join the section it stands in. */
      beside: z.string().min(1).max(1024).optional(),
      /**
       * The rules the pictures are placed by. A request without it was stored before `readmes` and `pictures` were. Its
       * review, its preview and its Undo keep working out the first rules, which put everything in README.md.
       */
      placement: z.literal(2).optional(),
      /** The READMEs to change, the one that names the files first. `present` and `beside` are about that README. */
      readmes: z.array(z.strictObject({
        file: readmeFileSchema,
        present: z.array(digestSchema).min(1).max(7).optional(),
        beside: z.string().min(1).max(1024).optional(),
      })).min(1).max(2).optional(),
      /** The file of each picture, chosen once. `kept` marks one the repository had already, which is shown and not written. */
      pictures: z.array(z.strictObject({
        digest: digestSchema, path: projectRelativePathSchema.max(220), kept: z.literal(true).optional(),
      })).min(1).max(8).optional(),
    }).refine(({ placement, readmes, pictures, present, beside }) => placement === undefined
      ? !readmes && !pictures : Boolean(readmes && pictures && !present && !beside), "a place belongs to the rules it was chosen by").optional(),
    /**
     * Who asked for the turn that started this task (`TurnOrigin`): the person, or a program on one of the node's
     * machine surfaces. Absent on tasks created before it was recorded, which are read as the person's.
     */
    turnOrigin: turnOriginSchema.optional(),
    /**
     * Work on ClarkCant itself that the person started from an improvement finding. Its commands may push its own branch
     * and open a draft pull request, and change nothing else outside the node.
     */
    coreImprovement: z.strictObject({
      hypothesisId: z.string().min(1).max(400),
      repository: z.string().min(3).max(140),
      /**
       * The task whose pull request this run was sent the review of, by the owner's own command. Its work is added to
       * that task's branch rather than to a new one.
       */
      followUpOf: taskIdSchema.optional(),
    }).optional(),
  }),
  /** An automation the person set up earlier matched something that happened. */
  z.strictObject({
    kind: z.literal("persistent"),
    principalId: z.string().min(1).max(128),
    intentId: z.string().min(1).max(128),
    triggerSignalId: z.string().min(1).max(128),
    /** The effects the person gave the automation. A risky effect outside them is asked about. */
    allowedCategories: z.array(effectCategorySchema).max(8),
    /** The only capabilities a routine with no folder may call, fixed when this task was made. */
    capabilityRefs: z.array(z.string().min(1).max(200)).min(1).max(8).optional(),
    /** Where the triggering fact came from, in words a person reads: "issue #420 in owner/repo". */
    sourceRef: z.string().min(1).max(300).optional(),
  }),
  /** A paired node handed this task over under a grant. */
  z.strictObject({
    kind: z.literal("delegated"),
    principalId: z.string().min(1).max(128),
    peerNodeId: z.string().min(1).max(128),
    delegationId: z.string().min(1).max(128),
    /**
     * The effects both sides allowed: what the sender's grant gave and what this node's owner allows that peer. A risky
     * effect outside it waits for this node's owner, in every mode.
     */
    allowedCategories: z.array(effectCategorySchema).max(8),
  }),
  /** The node's own work, which no person asked for. */
  z.strictObject({ kind: z.literal("system"), reason: z.string().min(1).max(300) }),
]);
export type IntentOrigin = z.infer<typeof intentOriginSchema>;

/**
 * What a task may touch, named by the task rather than taken from every root the node knows.
 *
 * A `folder` is handed to the worker as it is. A `repository` is never worked on in place: the node makes a worktree of
 * it under its own data directory and the worker gets only that, so an automated change cannot land in the tree a
 * person is editing.
 */
export const taskResourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("folder"), path: z.string().min(1).max(1000), access: z.enum(["read", "write"]) }),
  z.strictObject({ kind: z.literal("repository"), path: z.string().min(1).max(1000) }),
]);
export type TaskResource = z.infer<typeof taskResourceSchema>;
export const taskRecordSchema = z.strictObject({
  taskId: z.string().min(1).max(128),
  conversationId: z.string().min(1).max(128),
  /** Node holding timeline authority for this task. Exactly one at a time. */
  homeNodeId: z.string().min(1).max(128),
  /** Node that has been chosen to execute. Assigned during resolution. */
  executionNodeId: z.string().min(1).max(128).optional(),
  state: taskStateSchema,
  revision: z.int().nonnegative(),
  /** User-facing goal, kept verbatim so re-resolution cannot quietly reword it. */
  goal: z.string().min(1).max(4000),
  /** Why the task is parked, shown in the system card. */
  parkedReason: z.string().min(1).max(500).optional(),
  /** Capability the task is waiting for, if parked on a capability. */
  waitingCapabilityRef: z.string().min(1).max(160).optional(),
  /** Install plan whose completion unblocks this task. */
  waitingInstallPlanId: z.string().min(1).max(128).optional(),
  activeRunId: z.string().min(1).max(128).optional(),
  /** Budget the task may consume before it must stop and explain. */
  budget: z
    .strictObject({
      maxWallClockMs: z.int().nonnegative().optional(),
      maxTokens: z.int().nonnegative().optional(),
      maxDelegationDepth: z.int().nonnegative().max(8),
    })
    .optional(),
  /** Why the task exists. Absent on a task stored before this was recorded, which was always a person's request. */
  origin: intentOriginSchema.optional(),
  /** What the task may touch. Absent means the node's own roots, which only a person's request may use. */
  resources: z.array(taskResourceSchema).max(8).optional(),
  createdAt: instantSchema,
  updatedAt: instantSchema,
});
export type TaskRecord = z.infer<typeof taskRecordSchema>;

/**
 * High-level classification used by the UI and by the conductor.
 *
 * `uncertain` is intentionally its own class: it demands disclosure, not a
 * retry button, so it is never merged into `failed`.
 */
export const taskDispositionSchema = z.enum([
  "in-progress",
  "needs-user",
  "needs-capability",
  "verifying",
  "uncertain",
  "succeeded",
  "failed",
  "cancelled",
]);
export type TaskDisposition = z.infer<typeof taskDispositionSchema>;

export function dispositionOf(state: TaskState): TaskDisposition {
  switch (state) {
    case "queued":
    case "resolving":
    case "dispatched":
    case "running":
    case "pause_requested":
      return "in-progress";
    case "waiting_input":
    case "waiting_approval":
      return "needs-user";
    case "waiting_capability":
      return "needs-capability";
    case "paused":
      return "needs-user";
    case "cancel_requested":
      return "in-progress";
    case "verifying":
      return "verifying";
    case "uncertain":
    case "reconciling":
      return "uncertain";
    case "succeeded":
      return "succeeded";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

/**
 * A task that can be resumed without re-sending a lost command.
 *
 * `stale` records that the original intent changed while the task was parked;
 * the caller must re-validate before resuming rather than blindly continuing the
 * old instruction (acceptance test T27).
 */
export const taskContinuationSchema = z.strictObject({
  taskId: z.string().min(1).max(128),
  taskRevision: z.int().nonnegative(),
  originalRequest: z.string().min(1).max(4000),
  expectedNextStep: z.string().min(1).max(2000),
  requiredCapabilityRef: z.string().min(1).max(160).optional(),
  workspaceResourceIds: z.array(z.string().min(1).max(200)).max(32),
  completedEffectIds: z.array(z.string().min(1).max(128)).max(256),
  verificationCriteria: z.array(z.string().min(1).max(500)).max(32),
  stale: z.boolean(),
});
export type TaskContinuation = z.infer<typeof taskContinuationSchema>;
