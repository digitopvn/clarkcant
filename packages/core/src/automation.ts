import {
  type AutomationSchedule,
  type CalendarSchedule,
  type ExecutionEnvelope,
  type CapabilityRef,
  type Instant,
  type IntentAction,
  type IntentRun,
  type MatchCondition,
  type PersistentIntent,
  type Principal,
  type Signal,
  type TaskRecord,
  SIGNAL_PAYLOAD_MAX_BYTES,
  automationScheduleSchema,
  envelopeWidening,
  type DeliveryOutcome,
  type DeliveryTarget,
  executionEnvelopeSchema,
  intentActionSchema,
  parseCalendarRule,
  matchConditionSchema,
  persistentIntentSchema,
  signalInputSchema,
  signalSchema,
  signalTopicSchema,
  isUsable,
} from "@clarkcant/contracts";
import {
  activeIntentsForTopic,
  deferSignalDelivery,
  dueSignalDeliveries,
  dueTimerIntents,
  getIntentRunByTask,
  getPersistentIntent,
  getSignalDelivery,
  getTask,
  listPersistentIntents,
  pendingIntentRuns,
  putPersistentIntent,
  recentIntentRuns,
  recordIntentRun,
  recordRun,
  recordSignalDelivery,
  setIntentRunState,
  settleSignalDelivery,
  transaction,
} from "@clarkcant/storage";

import { UNRESOLVED, actionEnvelope, intentEnvelope, standingEnvelope } from "./automation-envelope.ts";
import { jitterBoundMs, jitterOffsetMs, nextCalendarFire } from "./calendar-schedule.ts";
import { listCapabilitySummaries, getCapability } from "./capability-registry.ts";
import { advanceResolving, applyTaskEvent, cancelTask, createTask, type TaskServiceDeps } from "./task-service.ts";

/**
 * Persistent intents: "from now on, when X happens, do Y".
 *
 * Three steps, each written down before the next one starts, so a node that stops anywhere picks up where it was:
 *
 * 1. A signal is recorded once, whatever its source delivered twice.
 * 2. A recorded signal is matched against the active intents on its topic, and every match becomes a run that already
 *    names the task it will create. Recording the runs and settling the signal happen together.
 * 3. A run is started: a reminder is said, or a task is created with the automation's own folders and effects and
 *    handed to the same dispatch path a task from the conversation takes.
 *
 * Matching is deterministic data, read the same way every time. No model reads a signal to decide whether it counts.
 */

export const TIMER_TOPIC = "timer.fired";
/** How many standing requests one person keeps before being asked to remove one. */
export const MAX_AUTOMATIONS = 100;
/** How many times a signal that could not be matched is tried again before it is set aside and the person told. */
export const SIGNAL_MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 30_000;
const RETRY_CAP_MS = 30 * 60_000;

/* ------------------------------------------------------------------ *
 * Matching
 * ------------------------------------------------------------------ */

/**
 * The value at a dotted path of a signal: `payload.label`, `subject.refs.repository`, `payload.labels.0`.
 *
 * Only a signal's own fields are readable, and only through plain keys — a path never reaches a prototype.
 */
export function readSignalPath(signal: Signal, path: string): unknown {
  let current: unknown = signal;
  for (const key of path.split(".")) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(key)) return undefined;
      current = current[Number(key)];
      continue;
    }
    if (typeof current !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

export function conditionHolds(condition: MatchCondition, signal: Signal): boolean {
  const value = readSignalPath(signal, condition.path);
  switch (condition.op) {
    case "exists":
      return value !== undefined && value !== null;
    case "equals":
      return sameValue(value, condition.value);
    case "in":
      return condition.value.some((candidate) => sameValue(value, candidate));
    case "contains":
      if (typeof value === "string") return typeof condition.value === "string" && value.includes(condition.value);
      if (Array.isArray(value)) return value.some((element) => sameValue(element, condition.value));
      return false;
  }
}

/**
 * Whether an intent answers a signal.
 *
 * A timer intent answers only its own timer; anything else answers a signal on its topic whose every condition holds.
 * A signal Clark's own work caused starts nothing unless the intent was set up to react to its own effects, which is
 * what keeps "when an issue is labelled, label it" from feeding itself.
 */
export function matchIntent(intent: PersistentIntent, signal: Signal): boolean {
  if (intent.state !== "active") return false;
  if (intent.when.topic !== signal.topic) return false;
  if (signal.provenance.selfGenerated === true && !intent.allowSelfTriggered) return false;
  if (intent.schedule !== undefined) {
    if (signal.source.kind !== "timer" || signal.subject?.id !== intent.intentId) return false;
    // A slot delivered before an edit can still be waiting to be matched after a restart.
    if (signal.provenance.localProjectRevision !== intent.localProjectRevision) return false;
  } else if (signal.source.kind === "timer") {
    // A timer belongs to the intent that set it; another intent on the same topic never answers it.
    return false;
  }
  return intent.match.every((condition) => conditionHolds(condition, signal));
}

/* ------------------------------------------------------------------ *
 * Recording a signal
 * ------------------------------------------------------------------ */

export type IngestResult =
  | { ok: true; created: boolean; signalId: string }
  | { ok: false; code: "SIGNAL_INVALID" | "SIGNAL_TOO_LARGE"; message: string };

/**
 * Record a signal once. Nothing is decided here: the signal is written down, and matching happens after.
 *
 * Returning before the signal is matched is what lets a source be answered at once and the work happen durably
 * afterwards, with a node that stops in between finding the signal still waiting.
 */
export function ingestSignal(deps: TaskServiceDeps, raw: unknown): IngestResult {
  const parsed = signalInputSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, code: "SIGNAL_INVALID", message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") };
  }
  const size = Buffer.byteLength(JSON.stringify(parsed.data.payload), "utf8");
  if (size > SIGNAL_PAYLOAD_MAX_BYTES) {
    return {
      ok: false,
      code: "SIGNAL_TOO_LARGE",
      message: `the payload is ${String(size)} bytes, over the ${String(SIGNAL_PAYLOAD_MAX_BYTES)} a signal may carry; send a reference instead`,
    };
  }
  const signal = signalSchema.parse({ ...parsed.data, signalId: deps.newId("sig"), receivedAt: deps.now() });
  const recorded = recordSignalDelivery(deps.db, signal);
  return { ok: true, created: recorded.created, signalId: recorded.signalId };
}

/* ------------------------------------------------------------------ *
 * Matching recorded signals into runs
 * ------------------------------------------------------------------ */

export interface MatchedSignals {
  /** Signals whose runs were recorded. */
  processed: number;
  /** Signals tried again later. */
  deferred: number;
  /** Signals set aside after their last attempt, with why, for the person to be told. */
  dead: { signalId: string; topic: string; error: string }[];
  /** Runs recorded now, and not before. */
  runs: IntentRun[];
}

function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

/**
 * Match every signal whose turn has come.
 *
 * A signal's runs and its settlement are one transaction: either every intent it answers has a run naming its task,
 * or the signal is still pending and will be matched again, finding the same runs by (intent, signal).
 */
export function matchDueSignals(
  deps: TaskServiceDeps,
  options: { limit?: number; match?: (intent: PersistentIntent, signal: Signal) => boolean } = {},
): MatchedSignals {
  const now = deps.now();
  const matches = options.match ?? matchIntent;
  const result: MatchedSignals = { processed: 0, deferred: 0, dead: [], runs: [] };
  for (const delivery of dueSignalDeliveries(deps.db, now, options.limit)) {
    const signal = delivery.signal;
    try {
      const created = transaction(deps.db, () => {
        const runs: IntentRun[] = [];
        for (const intent of activeIntentsForTopic(deps.db, signal.topic)) {
          if (!matches(intent, signal)) continue;
          const recorded = recordIntentRun(deps.db, {
            runId: deps.newId("irun"),
            intentId: intent.intentId,
            signalId: signal.signalId,
            taskId: deps.newId("task"),
            state: "pending",
            createdAt: now,
            updatedAt: now,
          });
          if (recorded.created) runs.push(recorded.run);
        }
        settleSignalDelivery(deps.db, signal.signalId, "processed", now);
        return runs;
      });
      result.processed += 1;
      result.runs.push(...created);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      const attempts = delivery.attempts + 1;
      if (attempts >= SIGNAL_MAX_ATTEMPTS) {
        settleSignalDelivery(deps.db, signal.signalId, "dead", now, error);
        result.dead.push({ signalId: signal.signalId, topic: signal.topic, error });
      } else {
        const nextAttemptAt = new Date(Date.parse(now) + retryDelayMs(attempts)).toISOString() as Instant;
        deferSignalDelivery(deps.db, signal.signalId, { attempts, nextAttemptAt, error });
        result.deferred += 1;
      }
    }
  }
  return result;
}

/* ------------------------------------------------------------------ *
 * Timers
 * ------------------------------------------------------------------ */

/** The instruction revision at firing stays with the delivery even if matching has to wait. */
export function timerProvenance({ localProjectRevision }: PersistentIntent): Signal["provenance"] {
  return { via: "node timer", ...(localProjectRevision === undefined ? {} : { localProjectRevision }) };
}

/**
 * The slot after `scheduledAt` that is still ahead of `now`.
 *
 * A node that was off for a day fires a missed timer once, for the slot it missed, and then waits for the next real
 * one — never a burst of every slot it slept through.
 */
export function nextTimerSlot(schedule: AutomationSchedule, scheduledAt: Instant, now: Instant): Instant | undefined {
  if ("calendar" in schedule) {
    return nextCalendarFire(schedule.calendar, Date.parse(now) > Date.parse(scheduledAt) ? now : scheduledAt);
  }
  if (!("everyMinutes" in schedule)) return undefined;
  const step = schedule.everyMinutes * 60_000;
  const from = Date.parse(scheduledAt);
  const current = Date.parse(now);
  const skipped = Math.max(1, Math.floor((current - from) / step) + 1);
  return new Date(from + skipped * step).toISOString() as Instant;
}

/** How late a calendar time may still fire when its schedule skips missed times: a busy node, not a stopped one. */
export const MISFIRE_GRACE_MS = 5 * 60_000;

/** The newest slot from `due` up to `now` whose time to fire came no more than the grace ago, if there is one. */
function latestOnTime(intentId: string, schedule: { calendar: CalendarSchedule }, due: Instant, now: Instant): Instant | undefined {
  const from = Math.max(Date.parse(due), Date.parse(now) - MISFIRE_GRACE_MS - jitterBoundMs(schedule)) - 1;
  let latest: Instant | undefined;
  let slot = nextCalendarFire(schedule.calendar, new Date(from).toISOString() as Instant);
  while (slot !== undefined && Date.parse(slot) <= Date.parse(now)) {
    const late = Date.parse(now) - Date.parse(slot) - jitterOffsetMs(intentId, schedule, slot);
    if (late >= 0 && late <= MISFIRE_GRACE_MS) latest = slot;
    slot = nextCalendarFire(schedule.calendar, slot);
  }
  return latest;
}

/** A slot after `due` that has arrived and is still held back by its jitter, so it must not be stepped over. */
function heldByJitter(intentId: string, schedule: { calendar: CalendarSchedule }, due: Instant, now: Instant): Instant | undefined {
  if (jitterBoundMs(schedule) === 0) return undefined;
  const from = Math.max(Date.parse(due), Date.parse(now) - jitterBoundMs(schedule));
  let slot = nextCalendarFire(schedule.calendar, new Date(from).toISOString() as Instant);
  while (slot !== undefined && Date.parse(slot) <= Date.parse(now)) {
    if (Date.parse(slot) + jitterOffsetMs(intentId, schedule, slot) > Date.parse(now)) return slot;
    slot = nextCalendarFire(schedule.calendar, slot);
  }
  return undefined;
}

/**
 * Turn every timer that has come due into a signal.
 *
 * The signal is keyed by the slot it fires for, so a node that fires a timer and stops before moving it on fires the
 * same signal again, which is recorded once.
 */
export function fireDueTimers(deps: TaskServiceDeps): { fired: string[] } {
  const now = deps.now();
  const fired: string[] = [];
  for (const intent of dueTimerIntents(deps.db, now)) {
    const due = intent.nextFireAt;
    if (due === undefined || intent.schedule === undefined) continue;
    const schedule = intent.schedule;
    // `nextFireAt` stays the slot itself; jitter only holds back when it is acted on, so the cadence never drifts.
    if (Date.parse(due) + jitterOffsetMs(intent.intentId, schedule, due) > Date.parse(now)) continue;
    // A skipping calendar fires the latest time still on time, not the oldest one it slept through.
    const skipping = "calendar" in schedule && schedule.calendar.misfire === "skip";
    const scheduledAt = skipping ? latestOnTime(intent.intentId, schedule, due, now) : due;
    // Looked for after the slot being fired too: a later one that has arrived and is still held back is not missed.
    const held = skipping ? heldByJitter(intent.intentId, schedule, scheduledAt ?? due, now) : undefined;
    const next = held ?? nextTimerSlot(schedule, due, now);
    transaction(deps.db, () => {
      if (scheduledAt !== undefined) {
        recordSignalDelivery(deps.db, signalSchema.parse({
          source: { kind: "timer", sourceId: `timer:${intent.intentId}` },
          topic: TIMER_TOPIC,
          subject: { type: "automation", id: intent.intentId },
          payload: { scheduledAt },
          occurredAt: scheduledAt,
          dedupeKey: `timer:${intent.intentId}:${scheduledAt}`,
          provenance: timerProvenance(intent),
          signalId: deps.newId("sig"),
          receivedAt: now,
        }));
      }
      const { nextFireAt: _fired, ...rest } = intent;
      putPersistentIntent(deps.db, { ...rest, ...(next === undefined ? {} : { nextFireAt: next }) });
    });
    if (scheduledAt !== undefined) fired.push(intent.intentId);
  }
  return { fired };
}

/* ------------------------------------------------------------------ *
 * Starting a run
 * ------------------------------------------------------------------ */

export type PreparedRun =
  /** Closed with the rest of a routine's parked backlog; the caller was told how many through `onBacklogClosed`. */
  | { kind: "closed"; run: IntentRun }
  | { kind: "remind"; run: IntentRun; intent: PersistentIntent; message: string }
  | { kind: "dispatch"; run: IntentRun; intent: PersistentIntent; taskId: string; capabilityRef: CapabilityRef; executionNodeId: string }
  /**
   * Waiting for something to run it. The run stays pending and is looked at again on every tick, so the task goes on
   * by itself once the capability becomes usable; `newlyParked` is true only on the call that parked it, so the person
   * is told once.
   */
  | {
      kind: "parked";
      run: IntentRun;
      intent: PersistentIntent;
      taskId: string;
      capabilityRef: string;
      reason: string;
      newlyParked: boolean;
    }
  /** The run would reach past what the request was given. It is not started. */
  | { kind: "refused"; run: IntentRun; intent: PersistentIntent; widening: string[] }
  /** The task already moved past dispatch before a crash; there is nothing left to start. */
  | { kind: "already-started"; run: IntentRun; intent: PersistentIntent; taskId: string }
  | { kind: "skipped"; run: IntentRun; reason: string };

/** The capability a task needs: changing something needs the code-change worker; only reading needs the reader. */
export function automationCapabilityFor(action: Extract<IntentAction, { kind: "task" }>): CapabilityRef {
  const writes = action.resources.some((resource) => resource.kind === "repository" || resource.access === "write");
  return (writes ? "project.code.change@1" : "project.file.read@1") as CapabilityRef;
}

/** A usable node for the capability, this node first. */
/** A usable capability a task can be handed to, this node's own first. */
export function chooseCapability(deps: TaskServiceDeps, capabilityRef: CapabilityRef): { executionNodeId: string } | undefined {
  const usable = listCapabilitySummaries(deps, { usableOnly: true, taskRunnersOnly: true }).filter(
    (summary) => summary.ref === capabilityRef,
  );
  return usable.find((summary) => summary.executionNodeId === deps.nodeId) ?? usable[0];
}

/**
 * This node's own, usable package capability by that ref. No task-runner listing has it: it is one call with typed input,
 * so only a task parked on exactly that call is carried on with it, by a worker offered nothing else.
 */
export function packageCapabilityHere(
  deps: Pick<TaskServiceDeps, "db" | "nodeId">,
  capabilityRef: CapabilityRef,
): { executionNodeId: string } | undefined {
  const descriptor = getCapability(deps, capabilityRef, deps.nodeId);
  return descriptor?.providedBy !== undefined && isUsable(descriptor.readiness) ? { executionNodeId: deps.nodeId } : undefined;
}

/**
 * What can carry on a parked task a person on this node asked for, if anything can yet. One that names folders needs a
 * worker that reads them, which a package's capability is not.
 */
export function waiterRunner(
  deps: TaskServiceDeps,
  task: Pick<TaskRecord, "origin" | "resources">,
  capabilityRef: CapabilityRef,
): { executionNodeId: string } | undefined {
  const runner = chooseCapability(deps, capabilityRef);
  if (runner !== undefined || (task.resources?.length ?? 0) > 0) return runner;
  if (task.origin !== undefined && task.origin.kind !== "interactive") return undefined;
  return packageCapabilityHere(deps, capabilityRef);
}

/**
 * Whether this node can run a task on this capability itself, right now: one of its own, registered by no package, and
 * usable. The one check a hand-over from a paired node is decided by, and what this node tells a peer it can run.
 */
export function canRunHere(deps: Pick<TaskServiceDeps, "db" | "nodeId">, capabilityRef: CapabilityRef): boolean {
  return listCapabilitySummaries(deps, { usableOnly: true, taskRunnersOnly: true }).some(
    (summary) => summary.ref === capabilityRef && summary.executionNodeId === deps.nodeId,
  );
}

/**
 * Take a task just created on this node to dispatched and acknowledged, run by this node's own capability.
 *
 * For work a paired node handed over: it runs here or not at all. With `park`, a capability that is not usable here
 * yet — the project-work pack still loading after a start, most often — parks the task on it (`parked`), and it goes on
 * by itself once the capability becomes usable here; the caller tells the peer it waits. Without it, that is a refusal
 * the sender hears, for a sender that would not be told it waits: the task fails in resolution rather than being left
 * queued. It is never handed to another node.
 */
export function startTaskHere(
  deps: TaskServiceDeps,
  taskId: string,
  capabilityRef: CapabilityRef,
  options: { park?: boolean } = {},
): { ok: true; parked: boolean } | { ok: false; reason: string } {
  const usable = canRunHere(deps, capabilityRef);
  const started = applyTaskEvent(deps, taskId, "resolve.start");
  if (!started.ok) return { ok: false, reason: started.message };
  if (!usable) {
    if (options.park !== true) {
      applyTaskEvent(deps, taskId, "resolve.failed");
      return { ok: false, reason: `this node cannot run ${capabilityRef} right now` };
    }
    const parked = advanceResolving(deps, taskId, { kind: "needs-capability", capabilityRef });
    return parked.ok ? { ok: true, parked: true } : { ok: false, reason: parked.message };
  }
  const ready = advanceResolving(deps, taskId, { kind: "ready", executionNodeId: deps.nodeId });
  if (!ready.ok) return { ok: false, reason: ready.message };
  const acknowledged = applyTaskEvent(deps, taskId, "dispatch.acknowledged");
  return acknowledged.ok ? { ok: true, parked: false } : { ok: false, reason: acknowledged.message };
}

function taskOrigin(intent: PersistentIntent, run: IntentRun, action: Extract<IntentAction, { kind: "task" }>, sourceRef?: string): TaskRecord["origin"] {
  return {
    kind: "persistent",
    principalId: intent.principalId,
    intentId: intent.intentId,
    triggerSignalId: run.signalId,
    allowedCategories: action.allowedCategories,
    ...(action.capabilities === undefined ? {} : { capabilityRefs: action.capabilities }),
    ...(sourceRef === undefined ? {} : { sourceRef: sourceRef.slice(0, 300) }),
  };
}

/**
 * Take a run as far as it goes without a process: a reminder's words, or a task created and resolved to dispatch.
 *
 * Safe to call again for the same run. The task is created under the id the run recorded, so a second call finds it
 * and continues from its state instead of making another.
 *
 * A task with an executor is resolved to that peer rather than to a capability here; `onAcknowledged` is how the caller
 * hands it over, and it runs inside the write that marks the run started, so the hand-over is recorded exactly when the
 * run is and never without it.
 */
export function prepareIntentRun(
  deps: TaskServiceDeps,
  run: IntentRun,
  context: {
    sourceRef?: string;
    trigger?: string;
    onAcknowledged?: (task: TaskRecord) => void;
    /** The host can admit an attempt for this local timer only. This never changes registry readiness. */
    localTimerAttempt?: (task: TaskRecord) => boolean;
    /**
     * Whether this node's built-in worker can be tried for a routine: loaded here, with a model to work it. Like the
     * timer attempt it admits one run and never changes registry readiness.
     */
    builtInWorkerAttempt?: (capabilityRef: CapabilityRef) => boolean;
    /** Parked runs of this routine that were closed without being run, once for the whole batch. */
    onBacklogClosed?: (intent: PersistentIntent, count: number) => void;
  } = {},
): PreparedRun {
  const intent = getPersistentIntent(deps.db, run.intentId);
  if (intent === undefined) return { kind: "skipped", run, reason: "the automation no longer exists" };
  if (intent.localProjectRevision !== undefined &&
      getSignalDelivery(deps.db, run.signalId)?.signal.provenance.localProjectRevision !== intent.localProjectRevision) {
    // Only an unacknowledged run can be retired. An edit never stops or retries a worker that may have acted.
    const recorded = getIntentRunByTask(deps.db, run.taskId);
    if (recorded?.state === "started") return { kind: "already-started", run, intent, taskId: run.taskId };
    const task = getTask(deps.db, run.taskId);
    if (recorded?.runId === run.runId && recorded.state === "pending" && task?.origin?.kind === "persistent" &&
        task.origin.intentId === intent.intentId && task.origin.triggerSignalId === run.signalId &&
        task.activeRunId === undefined) {
      if (task.state === "cancel_requested") applyTaskEvent(deps, task.taskId, "cancel.confirmed");
      else if (["queued", "resolving", "waiting_capability", "dispatched"].includes(task.state)) cancelTask(deps, task.taskId);
    }
    const action = intent.state === "active" ? "changed" : intent.state;
    return { kind: "skipped", run, reason: `the automation was ${action} before this run started` };
  }
  if (intent.state !== "active") {
    return {
      kind: "skipped",
      run,
      reason: intent.state === "paused" ? "the automation was paused before this run started" : "the automation was removed before this run started",
    };
  }
  const action = intent.do;
  if (action.kind === "remind") return { kind: "remind", run, intent, message: action.message };

  let task = getTask(deps.db, run.taskId);
  // Checked on every attempt, against what the task already recorded when there is one: a retry runs that, not the
  // request as it reads now. A task past dispatch is left alone; refusing it here could not stop what it did.
  if (intent.envelope !== undefined && (task === undefined || ["queued", "resolving", "waiting_capability", "dispatched"].includes(task.state))) {
    const reach = actionEnvelope(
      deps.nodeId,
      action.executor,
      task?.resources ?? action.resources,
      task?.origin?.kind === "persistent" ? task.origin.allowedCategories : action.allowedCategories,
      task === undefined ? intent.envelope.budget : task.budget,
      task?.origin?.kind === "persistent" ? task.origin.capabilityRefs : action.capabilities,
    );
    const widening = envelopeWidening(reach, standingEnvelope(intent.envelope));
    if (widening.length > 0) {
      if (task !== undefined) cancelTask(deps, task.taskId);
      return { kind: "refused", run, intent, widening };
    }
  }
  if (task === undefined) {
    const principal: Principal = { principalId: intent.principalId, kind: "user", nodeId: deps.nodeId };
    task = createTask(deps, {
      taskId: run.taskId as TaskRecord["taskId"],
      conversationId: intent.conversationId as TaskRecord["conversationId"],
      // The worker is told what it is answering, not only what to do: "fix the labelled issue" needs the issue.
      goal: (context.trigger === undefined ? action.goal : `${action.goal}\n\n${context.trigger}`).slice(0, 4000),
      principal,
      origin: taskOrigin(intent, run, action, context.sourceRef),
      // Kept as the person named them; the dispatcher follows and checks them again when the work starts.
      ...(action.resources.length === 0 ? {} : { resources: action.resources }),
      // The dispatcher stops a worker that reaches its task's budget. A peer's run carries its limit in the grant.
      ...(intent.envelope?.budget === undefined || action.executor !== undefined
        ? {}
        : {
            budget: {
              ...(intent.envelope.budget.maxWallClockMs === undefined ? {} : { maxWallClockMs: intent.envelope.budget.maxWallClockMs }),
              ...(intent.envelope.budget.maxTokens === undefined ? {} : { maxTokens: intent.envelope.budget.maxTokens }),
              maxDelegationDepth: 0,
            },
          }),
    });
  }

  const capabilityRef = automationCapabilityFor(action);
  // The peer that runs it, or a usable capability here: a peer's capabilities are that peer's to resolve.
  const localAttempt = intent.schedule && action.executor === undefined ? context.localTimerAttempt : undefined;
  const choose = (candidate: TaskRecord): { executionNodeId: string } | undefined => {
    if (localAttempt) return localAttempt(candidate) ? { executionNodeId: deps.nodeId } : undefined;
    if (action.executor !== undefined) return { executionNodeId: action.executor };
    // The built-in worker is never marked usable by a boot probe, so a routine is admitted to it by the host.
    return chooseCapability(deps, capabilityRef) ??
      (context.builtInWorkerAttempt?.(capabilityRef) === true ? { executionNodeId: deps.nodeId } : undefined);
  };
  // Parked on a capability that has since become usable — a worker that finished loading after the node started, most
  // often — goes back to be resolved again, rather than waiting for something that already happened.
  if (task.state === "waiting_capability" && choose(task) !== undefined) {
    const closed = closeParkedBacklog(deps, intent.intentId);
    if (closed.size > 0) context.onBacklogClosed?.(intent, closed.size);
    if (closed.has(run.runId)) return { kind: "closed", run };
    const ready = applyTaskEvent(deps, task.taskId, "capability.ready");
    if (ready.ok) task = ready.task;
  }

  if (task.state === "queued") {
    const started = applyTaskEvent(deps, task.taskId, "resolve.start");
    if (started.ok) task = started.task;
  }

  if (task.state === "resolving") {
    const chosen = choose(task);
    if (chosen === undefined) {
      const parked = advanceResolving(deps, task.taskId, { kind: "needs-capability", capabilityRef });
      return {
        kind: "parked",
        run,
        intent,
        taskId: task.taskId,
        capabilityRef,
        reason: parked.ok ? `waiting for capability ${capabilityRef}` : parked.message,
        newlyParked: parked.ok,
      };
    }
    const ready = advanceResolving(deps, task.taskId, { kind: "ready", executionNodeId: chosen.executionNodeId });
    if (ready.ok) task = ready.task;
  }

  if (task.state === "dispatched" && task.executionNodeId !== undefined) {
    // A crash may have left a dispatched task without the acknowledgement that consumes this run.
    if (localAttempt && (task.executionNodeId !== deps.nodeId || !localAttempt(task))) {
      return { kind: "parked", run, intent, taskId: task.taskId, capabilityRef,
        reason: "waiting for the scheduled task's local runner", newlyParked: !run.reason };
    }
    // Acknowledged the way the conductor does, and the run marked started in the same write: from here the task is the
    // dispatcher's, and a node that stops before handing it over finds a running task the boot calls uncertain, never
    // a pending run that would start it a second time.
    const dispatched = task;
    // Work on a peer is held by the peer's run, which is what makes a stop here reach it rather than end only here.
    const holding = action.executor === undefined ? {} : { activeRunId: run.runId as TaskRecord["activeRunId"] };
    const acknowledged = applyTaskEvent(deps, task.taskId, "dispatch.acknowledged", holding, () => {
      const at = deps.now();
      setIntentRunState(deps.db, run.runId, "started", at);
      // The peer's run, recorded as one here: it is what the task's evidence and a stop name.
      if (action.executor !== undefined) {
        recordRun(deps.db, {
          runId: run.runId,
          taskId: dispatched.taskId,
          taskRevision: dispatched.revision,
          executionNodeId: action.executor,
          leaseEpoch: 0,
          startedAt: at,
          evidence: [],
        });
      }
      context.onAcknowledged?.(dispatched);
    });
    if (acknowledged.ok) {
      return {
        kind: "dispatch",
        run: { ...run, state: "started" },
        intent,
        taskId: task.taskId,
        capabilityRef,
        executionNodeId: task.executionNodeId,
      };
    }
  }
  if (task.state === "waiting_capability") {
    return {
      kind: "parked",
      run,
      intent,
      taskId: task.taskId,
      capabilityRef,
      reason: task.parkedReason ?? `waiting for capability ${capabilityRef}`,
      newlyParked: false,
    };
  }
  return { kind: "already-started", run, intent, taskId: task.taskId };
}

/** How long parked work may wait and still be run once something can run it. */
export const PARKED_WORK_MAX_AGE_MS = 24 * 60 * 60_000;

/** Whether a parked task has waited too long to be run without being asked for again. */
export function parkedTooLong(task: Pick<TaskRecord, "updatedAt">, now: Instant): boolean {
  return Date.parse(now) - Date.parse(task.updatedAt) > PARKED_WORK_MAX_AGE_MS;
}

/**
 * Close the parked runs of one routine that are not to be run now that it can run: all but the newest, and the newest
 * too when it parked more than a day ago. Their tasks are cancelled and the runs marked skipped, never failed.
 */
function closeParkedBacklog(deps: TaskServiceDeps, intentId: string): Set<string> {
  const parked = pendingIntentRuns(deps.db).flatMap((run) => {
    if (run.intentId !== intentId) return [];
    const task = getTask(deps.db, run.taskId);
    return task?.state === "waiting_capability" ? [{ run, task }] : [];
  });
  const newest = parked.at(-1);
  const kept = newest !== undefined && !parkedTooLong(newest.task, deps.now()) ? newest.run.runId : undefined;
  const closed = new Set<string>();
  for (const { run, task } of parked) {
    if (run.runId === kept) continue;
    cancelTask(deps, task.taskId);
    setIntentRunState(deps.db, run.runId, "skipped", deps.now(), "skipped: it had been waiting for something to run it");
    closed.add(run.runId);
  }
  return closed;
}

/** Runs recorded and not yet started, oldest first: what a node resumes after it stopped between the two. */
export function pendingRuns(deps: Pick<TaskServiceDeps, "db">): IntentRun[] {
  return pendingIntentRuns(deps.db);
}

export function settleIntentRun(
  deps: TaskServiceDeps,
  runId: string,
  state: "started" | "reminded" | "failed" | "skipped",
  reason?: string,
): void {
  setIntentRunState(deps.db, runId, state, deps.now(), reason);
}

/* ------------------------------------------------------------------ *
 * Setting one up, changing it, reading it back
 * ------------------------------------------------------------------ */

export interface AutomationInput {
  namedProject?: PersistentIntent["namedProject"];
  localProjectRequest?: PersistentIntent["localProjectRequest"];
  summary: string;
  /** The topic to answer. Absent for a timer, which answers its own. */
  topic?: string;
  match?: MatchCondition[];
  do: IntentAction;
  schedule?: AutomationSchedule;
  allowSelfTriggered?: boolean;
  /** The longest one run of a task this node runs may take. Set only here; an edit keeps it. */
  maxWallClockMs?: number;
  /** The most model tokens one run of a task this node runs may use. Set only here; an edit keeps it. */
  maxTokens?: number;
  /**
   * External channels told how each run ended. Set only here, never by an edit. The caller has already established that
   * the owner asked for it: naming a channel puts it, and the `communication` effect, in the envelope.
   */
  channelDelivery?: Extract<DeliveryTarget, { kind: "channel" }>[];
  /**
   * Which routine outcomes still leave an inbox entry, when the owner narrowed it. Absent, all of them do; failures and
   * anything waiting for the person always do. Set only here, never by an edit.
   */
  inboxDelivery?: DeliveryOutcome[];
}

export type AutomationResult = { ok: true; intent: PersistentIntent } | { ok: false; code: string; message: string };

/** A folder that cannot be followed, or whose real path is too long to keep, cannot be held to anything later. */
function envelopeProblem(envelope: ExecutionEnvelope): string | undefined {
  if (envelope.resources?.some((resource) => resource.path.startsWith(UNRESOLVED))) {
    return "a folder is a link that leads nowhere; name a folder that exists";
  }
  return executionEnvelopeSchema.safeParse(envelope).success ? undefined : "a folder's real path is too long to keep";
}

/** INTERVAL counts from the start, so a rule that skips periods keeps the date it was set up as that start. */
function anchored(schedule: AutomationSchedule, now: Instant): AutomationSchedule {
  if (!("calendar" in schedule) || schedule.calendar.startAt !== undefined) return schedule;
  const rule = parseCalendarRule(schedule.calendar.rrule);
  return typeof rule === "string" || rule.interval === 1 ? schedule : { calendar: { ...schedule.calendar, startAt: now } };
}

function firstFire(schedule: AutomationSchedule, now: Instant): { ok: true; at: Instant } | { ok: false; message: string } {
  if ("calendar" in schedule) {
    const at = nextCalendarFire(schedule.calendar, now);
    return at === undefined ? { ok: false, message: "that calendar schedule has no time left to fire" } : { ok: true, at };
  }
  if ("at" in schedule) {
    if (Date.parse(schedule.at) <= Date.parse(now)) return { ok: false, message: `${schedule.at} has already passed` };
    return { ok: true, at: schedule.at };
  }
  return { ok: true, at: new Date(Date.parse(now) + schedule.everyMinutes * 60_000).toISOString() as Instant };
}

/**
 * Write down a standing request.
 *
 * Everything is checked here, whoever asked — the conversation's tool, a route, a test — so an intent that cannot be
 * matched deterministically is never stored.
 */
export function createAutomation(
  deps: TaskServiceDeps,
  input: AutomationInput & { principalId: string; conversationId: string },
): AutomationResult {
  if (listPersistentIntents(deps.db, input.principalId).length >= MAX_AUTOMATIONS) {
    return {
      ok: false,
      code: "AUTOMATION_LIMIT",
      message: `there are already ${String(MAX_AUTOMATIONS)} automations; remove one you no longer need first`,
    };
  }
  const now = deps.now();
  let nextFireAt: Instant | undefined;
  let kept: AutomationSchedule | undefined;
  if (input.schedule !== undefined) {
    const schedule = automationScheduleSchema.safeParse(input.schedule);
    if (!schedule.success) return { ok: false, code: "AUTOMATION_INVALID", message: schedule.error.issues[0]?.message ?? "the schedule is not valid" };
    kept = anchored(schedule.data, now);
    const first = firstFire(kept, now);
    if (!first.ok) return { ok: false, code: "AUTOMATION_INVALID", message: first.message };
    nextFireAt = first.at;
  } else if (input.topic === undefined) {
    return { ok: false, code: "AUTOMATION_INVALID", message: "an automation needs either a topic to answer or a schedule" };
  }
  const candidate = {
    intentId: deps.newId("intent"),
    principalId: input.principalId,
    conversationId: input.conversationId,
    summary: input.summary,
    when: { topic: input.schedule === undefined ? input.topic : TIMER_TOPIC },
    match: input.match ?? [],
    do: input.do,
    ...(input.localProjectRequest ? { localProjectRequest: input.localProjectRequest } : {}),
    ...(input.namedProject ? { namedProject: input.namedProject } : {}),
    ...(kept === undefined ? {} : { schedule: kept }),
    state: "active",
    allowSelfTriggered: input.allowSelfTriggered ?? false,
    revision: 0,
    ...(nextFireAt === undefined ? {} : { nextFireAt }),
    createdAt: now,
    updatedAt: now,
  };
  const parsed = persistentIntentSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      code: "AUTOMATION_INVALID",
      message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    };
  }
  // Derived after validation, so only a well-formed action is ever looked up on disk.
  const budget: NonNullable<ExecutionEnvelope["budget"]> = {
    ...(input.maxWallClockMs === undefined ? {} : { maxWallClockMs: input.maxWallClockMs }),
    ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
  };
  const limited = Object.keys(budget).length > 0;
  if (limited && (parsed.data.do.kind !== "task" || parsed.data.do.executor !== undefined)) {
    return { ok: false, code: "AUTOMATION_INVALID", message: "a limit per run is kept here only for a task this node runs" };
  }
  const reach = intentEnvelope(deps.nodeId, parsed.data.do, limited ? budget : undefined);
  const channels = input.channelDelivery ?? [];
  const targets: DeliveryTarget[] = [
    ...(input.inboxDelivery === undefined ? [] : [{ kind: "inbox" as const, on: input.inboxDelivery }]),
    // The words a channel is sent are the ones set here: an edit of the summary does not reach the channel.
    ...channels.map((target) => ({ ...target, label: parsed.data.summary.slice(0, 200) })),
  ];
  const envelope: ExecutionEnvelope = {
    ...reach,
    ...(channels.length === 0
      ? {}
      : {
          connections: [...new Set(channels.map((target) => target.connectionId))],
          allowedEffects: [...new Set<ExecutionEnvelope["allowedEffects"][number]>([...reach.allowedEffects, "communication"])],
        }),
    ...(targets.length === 0 ? {} : { deliveryTargets: targets }),
  };
  const unusable = envelopeProblem(envelope);
  if (unusable !== undefined) return { ok: false, code: "AUTOMATION_INVALID", message: unusable };
  const intent: PersistentIntent = { ...parsed.data, envelope };
  putPersistentIntent(deps.db, intent);
  return { ok: true, intent };
}

export interface AutomationChange {
  localProjectRequest?: PersistentIntent["localProjectRequest"];
  state?: "active" | "paused" | "removed";
  summary?: string;
  topic?: string;
  match?: MatchCondition[];
  do?: IntentAction;
  schedule?: AutomationSchedule;
  allowSelfTriggered?: boolean;
  /** What reaches the inbox from now on; `everything` lifts a narrowing. The caller has checked the owner asked. */
  inboxDelivery?: DeliveryOutcome[] | "everything";
}

/**
 * Change a standing request: pause it, resume it, edit it, or remove it.
 *
 * Removal keeps the record, marked removed, so what it did stays explainable. A run already recorded before a pause
 * is skipped when it comes to start, never started for an automation the person has since stopped.
 */
export function updateAutomation(
  deps: TaskServiceDeps,
  input: { intentId: string; principalId: string; change: AutomationChange },
): AutomationResult {
  const existing = getPersistentIntent(deps.db, input.intentId);
  if (existing === undefined || existing.principalId !== input.principalId || existing.state === "removed") {
    return { ok: false, code: "AUTOMATION_NOT_FOUND", message: `there is no automation ${input.intentId}` };
  }
  const now = deps.now();
  const change = input.change;
  if (change.match !== undefined) {
    for (const condition of change.match) {
      if (!matchConditionSchema.safeParse(condition).success) return { ok: false, code: "AUTOMATION_INVALID", message: "a condition is not valid" };
    }
  }
  if (change.do !== undefined && !intentActionSchema.safeParse(change.do).success) {
    return { ok: false, code: "AUTOMATION_INVALID", message: "what the automation does is not valid" };
  }
  if (change.topic !== undefined && !signalTopicSchema.safeParse(change.topic).success) {
    return { ok: false, code: "AUTOMATION_INVALID", message: "a topic is dotted lower-case words, such as github.issue.labeled" };
  }
  if (change.do !== undefined && existing.envelope !== undefined) {
    // `communication` added for the host's own channel messages is not the action's to take up.
    const recorded = standingEnvelope(existing.envelope);
    const bound =
      recorded.deliveryTargets === undefined
        ? recorded
        : { ...recorded, allowedEffects: existing.do.kind === "task" ? existing.do.allowedCategories : [] };
    const widening = envelopeWidening(intentEnvelope(deps.nodeId, change.do, existing.envelope.budget), bound);
    if (widening.length > 0) {
      return {
        ok: false,
        code: "AUTOMATION_WIDENING",
        message: `that would add ${widening.join(", ")}; remove this automation and set up a new one to give it more`,
      };
    }
  }
  const schedule = change.schedule === undefined ? existing.schedule : anchored(change.schedule, now);
  const state = change.state ?? existing.state;
  let nextFireAt = existing.nextFireAt;
  if (schedule !== undefined && state === "active") {
    const rescheduled = change.schedule !== undefined;
    const resumed = existing.state !== "active";
    const stale = nextFireAt !== undefined && Date.parse(nextFireAt) <= Date.parse(now);
    if (rescheduled || (resumed && (nextFireAt === undefined || stale))) {
      const first = firstFire(schedule, now);
      if (!first.ok) return { ok: false, code: "AUTOMATION_INVALID", message: first.message };
      nextFireAt = first.at;
    }
  }
  let envelope = existing.envelope;
  if (change.inboxDelivery !== undefined) {
    if (envelope === undefined) {
      return { ok: false, code: "AUTOMATION_INVALID", message: "it was set up before results could be narrowed; remove it and set it up again" };
    }
    const { deliveryTargets, ...bare } = envelope;
    const targets: DeliveryTarget[] = [
      ...(change.inboxDelivery === "everything" ? [] : [{ kind: "inbox" as const, on: change.inboxDelivery }]),
      ...(deliveryTargets ?? []).filter((target) => target.kind !== "inbox"),
    ];
    envelope = targets.length === 0 ? bare : { ...bare, deliveryTargets: targets };
  }
  // The summary and the inbox choice change nothing about what runs. Other edits revoke previously fired slots, even within the same clock tick.
  const { nextFireAt: _previous, schedule: _schedule, localProjectRequest: previousRequest, ...rest } = existing;
  const rename = Object.keys(change).every((key) => key === "summary" || key === "inboxDelivery");
  const request = rename ? previousRequest : change.localProjectRequest;
  const editedProject = schedule !== undefined && !rename && (previousRequest || request || existing.localProjectRevision !== undefined);
  const candidate: PersistentIntent = {
    ...rest,
    ...(request ? { localProjectRequest: request } : {}),
    ...(envelope === undefined ? {} : { envelope }),
    ...(editedProject ? { localProjectRevision: existing.revision + 1 } : {}),
    ...(change.summary === undefined ? {} : { summary: change.summary }),
    when: { topic: schedule !== undefined ? TIMER_TOPIC : (change.topic ?? existing.when.topic) },
    ...(change.match === undefined ? {} : { match: change.match }),
    ...(change.do === undefined ? {} : { do: change.do }),
    ...(schedule === undefined ? {} : { schedule }),
    ...(change.allowSelfTriggered === undefined ? {} : { allowSelfTriggered: change.allowSelfTriggered }),
    state,
    revision: existing.revision + 1,
    ...(nextFireAt === undefined || state === "removed" ? {} : { nextFireAt }),
    updatedAt: now,
  };
  const parsed = persistentIntentSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      code: "AUTOMATION_INVALID",
      message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    };
  }
  putPersistentIntent(deps.db, parsed.data);
  return { ok: true, intent: parsed.data };
}

export function listAutomations(
  deps: Pick<TaskServiceDeps, "db">,
  principalId: string,
  options: { recentRuns?: number } = {},
): { intent: PersistentIntent; recentRuns: IntentRun[] }[] {
  return listPersistentIntents(deps.db, principalId).map((intent) => ({
    intent,
    recentRuns: recentIntentRuns(deps.db, intent.intentId, options.recentRuns ?? 3),
  }));
}
