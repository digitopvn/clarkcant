import { createHash } from "node:crypto";
import { basename, isAbsolute, posix, resolve, win32 } from "node:path";

import { automationScheduleSchema, calendarScheduleSchema, deliveryOutcomeSchema, deliveryTargetSchema } from "@clarkcant/contracts";
import type {
  CapabilityRef,
  DeliveryOutcome,
  AutomationSchedule,
  DeliveryTarget,
  EffectCategory,
  Instant,
  IntentAction,
  MatchCondition,
  PersistentIntent,
  TaskResource,
  TurnOrigin,
} from "@clarkcant/contracts";
import { DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES } from "@clarkcant/contracts";
import {
  type AutomationChange,
  automationCapabilityFor,
  createAutomation,
  listAutomations,
  updateAutomation,
  zonedBound,
  writeRegisteredPreference,
} from "@clarkcant/core";
import type { ToolDefinition } from "@clarkcant/pi-adapter";
import {
  GITHUB_EVENTS,
  GITHUB_TOKEN_SECRET_NAME,
  GITHUB_WEBHOOK_CONSUMER,
  GITHUB_WEBHOOK_SECRET_NAME,
  WEBHOOK_SIGNATURE_HEADER,
  webhookConsumer,
  webhookSecretName,
  webhookSourceOfTopic,
} from "@clarkcant/signal-sources";
import {
  type Database,
  activeChannelBindings,
  getExternalConnection,
  getGrant,
  getPersistentIntent,
  getSecretMetadata,
  getSignalPollState,
  listPeers,
  listPersistentIntents,
  livePeerAllowance,
  recentIntentRuns,
  secretBackendFor,
} from "@clarkcant/storage";

import { TASK_GRANT_LIFETIME_MS, confirmedPeer, taskGrant, withdrawGrant, writeGrant } from "./delegation.ts";
import { polledGithubRepositories } from "./github-polling.ts";
import { ownerHostText } from "./host-text.ts";
import { machineNameAt } from "./machine-names.ts";
import { type PeerWorkDeps, type PeerWorkLeft, allowPeerWork, withdrawPeerWork } from "./peer-allowance.ts";
import { type PeerCapabilityAnswer, capabilityWarning, describePeerCapabilities } from "./peer-capabilities.ts";
import { containingRoot, ownedResources } from "./preflight.ts";
import { GITHUB_SELF_LOGINS_PREFERENCE, GITHUB_SIGNAL_PATH, githubSelfLogins } from "./routes/github-signals.ts";
import type { ProjectFinderDeps } from "./project-finder.ts";
import { boundProjectRequest, namedTimerFields, namedTimerProject, ownerProjectRequest, ownerWords } from "./scheduled-project-scope.ts";
import { packageSignalSources } from "./package-signal-sources.ts";
import { PACKAGE_SIGNAL_PATH_PREFIX } from "./routes/package-signals.ts";
import { WEBHOOK_SIGNAL_PATH_PREFIX } from "./routes/webhook-signals.ts";
import type { TaskDispatcher } from "./task-dispatch.ts";
import { refused } from "./tool-outcome.ts";

/**
 * "From now on, when X happens, do Y", as tools the main agent calls.
 *
 * The person says it once, in their own words; the agent turns it into data a matcher reads the same way every time —
 * a topic, conditions on the signal, what to do — and the node keeps it. Nothing here runs anything: the automation
 * service does that when a matching signal arrives, through the same dispatch and policy a task from the conversation
 * goes through.
 *
 * An automation carries only what the person gave it: the folders it may touch, and the effects it may have without
 * asking. Destructive and financial effects are never given to one; those are asked about each time they come up.
 */

export interface AutomationToolDeps {
  projects?: ProjectFinderDeps;
  origin?: () => TurnOrigin | undefined;
  userMessageId?: () => string | undefined;
  /** Read for each call because the model session outlives a request and can be steered. */
  commandsForbidden?: () => boolean;
  db: Database;
  nodeId: string;
  principalId: string;
  conversationId: string;
  now: () => Instant;
  newId: (prefix: string) => string;
  /**
   * Why a routine with no folder may not be given this installed capability; absent when it may. Without it, no such
   * routine is set up from here.
   */
  routineCapabilityProblem?: (ref: string) => string | undefined;
  /** Every folder this node owns. A folder an automation names must be inside one. */
  ownedRoots: () => readonly string[];
  /** Ask the service to look again now, so a new timer or an edit is picked up without waiting for the interval. */
  kick?: () => void;
  /** This node's owner: only they hand work to a paired node, or let one run work here. The principal when absent. */
  ownerPrincipalId?: string;
  /** Wake the outbox, so what was just written for a peer reaches it now rather than on the next round. */
  kickDelivery?: () => void;
  /** This node's data folder, which no other machine is let into. Absent, no machine is let in from here. */
  dataDir?: string;
  /** What this node runs for a paired machine, so taking back what it may do here also stops what waits to start. */
  taskDispatch?: () => TaskDispatcher | undefined;
  /** This node's key fingerprint, which a grant it sends is confirmed under. Absent, no work is handed to a peer. */
  fingerprint?: string;
  /** Ask a paired node what it can run for this one. Absent, nothing is asked and nothing is said about it. */
  peerCapabilities?: (peerNodeId: string) => Promise<PeerCapabilityAnswer>;
}

const GIVABLE_EFFECTS: readonly EffectCategory[] = ["read", "local-write", "external-write", "communication"];
const OPS = ["equals", "in", "contains", "exists"] as const;

const MATCH_SCHEMA = {
  type: "array",
  maxItems: 16,
  description:
    "Conditions on the signal, all of which must hold. path reads the signal with dots, e.g. payload.label, " +
    "subject.refs.repository, source.provider, payload.labels.0.",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["path", "op"],
    properties: {
      path: { type: "string" },
      op: { type: "string", enum: [...OPS] },
      value: { description: "What to compare with. A list for in; omitted for exists." },
    },
  },
};

function jitterWords(minutes: number | undefined): string {
  return minutes === undefined ? "" : ` (each time up to ${String(minutes)} min later)`;
}

function describeWhen(intent: PersistentIntent): string {
  const schedule = intent.schedule;
  if (schedule !== undefined) {
    if ("calendar" in schedule) {
      const { rrule, timezone, startAt, endAt, misfire } = schedule.calendar;
      return `${rrule} in ${timezone}${startAt ? ` from ${startAt}` : ""}${endAt ? ` until ${endAt}` : ""}${misfire === "skip" ? " (missed times are skipped)" : ""}${jitterWords(schedule.calendar.jitterMinutes)}`;
    }
    return "everyMinutes" in schedule
      ? `every ${String(schedule.everyMinutes)} min${jitterWords(schedule.jitterMinutes)}`
      : `at ${schedule.at}`;
  }
  const conditions = intent.match.map((condition) =>
    condition.op === "exists" ? `${condition.path} exists` : `${condition.path} ${condition.op} ${JSON.stringify(condition.value)}`,
  );
  return conditions.length === 0 ? intent.when.topic : `${intent.when.topic} where ${conditions.join(" and ")}`;
}

function describeDo(action: IntentAction, named = false): string {
  if (action.kind === "remind") return `remind: ${action.message}`;
  if (action.capabilities !== undefined) {
    return `task: ${action.goal} · no folder, uses ${action.capabilities.join(", ")} · may ${action.allowedCategories.join(", ") || "only what the execution policy allows unasked"}`;
  }
  const places = action.resources.map((resource) =>
    resource.kind === "repository" ? `${named ? basename(resource.path) : resource.path} (repository, in its own worktree)` : `${resource.path} (${resource.access})`,
  );
  const where = action.executor === undefined ? "" : ` · runs on ${action.executor}`;
  return `task: ${action.goal} · in ${places.join(", ")} · may ${action.allowedCategories.join(", ") || "only what the execution policy allows unasked"}${where}`;
}

function describe(intent: PersistentIntent, runs: readonly { state: string; createdAt: string; reason?: string | undefined }[]): string {
  const last = runs[0];
  const lately = last === undefined ? "not run yet" : `last ${last.state} at ${last.createdAt}`;
  const reason = intent.schedule && intent.do.kind === "task" && !intent.do.executor &&
    (last?.state === "pending" || (intent.localProjectRevision !== undefined && last?.state === "failed")) &&
    last.reason ? ` · ${last.reason}` : "";
  const next = intent.nextFireAt === undefined ? "" : ` · next ${intent.nextFireAt}`;
  const channels = (intent.envelope?.deliveryTargets ?? []).flatMap((target) =>
    target.kind === "channel" ? [`${target.target} on ${target.on.join("/")} as “${target.label ?? ""}”`] : [],
  );
  const limit = intent.do.kind === "task" ? intent.envelope?.budget?.maxWallClockMs : undefined;
  const tokens = intent.do.kind === "task" ? intent.envelope?.budget?.maxTokens : undefined;
  const limited =
    (limit === undefined ? "" : ` · each run stopped after ${String(limit / 60_000)} min`) +
    (tokens === undefined ? "" : ` · each run may use ${String(tokens)} tokens`);
  const sends = channels.length === 0 ? "" : ` · sends a status line to ${channels.join(", ")}`;
  const narrowed = (intent.envelope?.deliveryTargets ?? []).find((target) => target.kind === "inbox");
  const inbox = narrowed === undefined ? "" : ` · inbox only for ${narrowed.on.join("/")}, failures and questions`;
  return `- ${intent.intentId} · ${intent.state} · ${intent.summary}\n  when ${describeWhen(intent)} → ${describeDo(intent.do, Boolean(intent.namedProject))}${limited}${inbox}${sends} · ${lately}${reason}${next}`;
}

function readMatch(raw: unknown): { ok: true; match: MatchCondition[] } | { ok: false; text: string } {
  if (raw === undefined) return { ok: true, match: [] };
  if (!Array.isArray(raw)) return { ok: false, text: "match must be a list of conditions" };
  const match: MatchCondition[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) return { ok: false, text: "each condition is an object with path and op" };
    const { path, op, value } = entry as Record<string, unknown>;
    if (typeof path !== "string" || !OPS.includes(op as (typeof OPS)[number])) {
      return { ok: false, text: `each condition needs a path and one of ${OPS.join(", ")}` };
    }
    if (op === "exists") match.push({ path, op });
    else if (op === "in") {
      if (!Array.isArray(value)) return { ok: false, text: `the in condition on ${path} needs a list of values` };
      match.push({ path, op, value });
    } else match.push({ path, op: op as "equals" | "contains", value });
  }
  return { ok: true, match };
}

function readSchedule(raw: unknown, now: () => Instant): { ok: true; schedule?: AutomationSchedule; afterMinutes?: number } | { ok: false; text: string } {
  if (raw === undefined) return { ok: true };
  if (typeof raw !== "object" || raw === null) return { ok: false, text: "schedule needs afterMinutes, everyMinutes, at or rrule" };
  const { everyMinutes, at, afterMinutes, rrule, timezone, startAt, endAt, misfire, jitterMinutes } = raw as Record<string, unknown>;
  if ([everyMinutes, at, afterMinutes, rrule].filter((value) => value !== undefined).length !== 1) {
    return { ok: false, text: "Use exactly one schedule field: at, afterMinutes, everyMinutes or rrule." };
  }
  if (rrule !== undefined) {
    const bound = (value: unknown, edge: "start" | "end") => {
      if (typeof value !== "string" || typeof timezone !== "string") return value;
      const zoned = zonedBound(value, timezone, edge);
      // Never hand an unreadable bound to Date.parse: it still finds a date in the text, in the node's own zone.
      if (zoned.startsWith("unreadable:")) return "unreadable";
      const at = Date.parse(zoned);
      return Number.isNaN(at) ? "unreadable" : new Date(at).toISOString();
    };
    const calendar = calendarScheduleSchema.safeParse({
      rrule, timezone,
      ...(startAt === undefined ? {} : { startAt: bound(startAt, "start") }),
      ...(endAt === undefined ? {} : { endAt: bound(endAt, "end") }),
      ...(misfire === undefined ? {} : { misfire }),
      ...(jitterMinutes === undefined ? {} : { jitterMinutes }),
    });
    if (!calendar.success) {
      return { ok: false, text: `That calendar schedule is not valid: ${calendar.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}` };
    }
    return { ok: true, schedule: { calendar: calendar.data } };
  }
  if ([timezone, startAt, endAt, misfire].some((value) => value !== undefined)) {
    return { ok: false, text: "timezone, startAt, endAt and misfire go with rrule." };
  }
  if (jitterMinutes !== undefined && everyMinutes === undefined) {
    return { ok: false, text: "jitterMinutes goes with everyMinutes or rrule; a single time fires when it is set." };
  }
  if (afterMinutes !== undefined) {
    if (typeof afterMinutes !== "number" || !Number.isSafeInteger(afterMinutes) || afterMinutes < 1) {
      return { ok: false, text: "afterMinutes must be a positive whole number of minutes." };
    }
    const when = new Date(Date.parse(now()) + afterMinutes * 60_000);
    if (!Number.isFinite(when.getTime()) || when.getUTCFullYear() > 9999) return { ok: false, text: "Delay out of range." };
    return { ok: true, afterMinutes, schedule: { at: when.toISOString() as Instant } };
  }
  if (typeof everyMinutes === "number") {
    if (jitterMinutes === undefined) return { ok: true, schedule: { everyMinutes } };
    const jittered = automationScheduleSchema.safeParse({ everyMinutes, jitterMinutes });
    return jittered.success
      ? { ok: true, schedule: jittered.data }
      : { ok: false, text: "jitterMinutes is a whole number from 1 to 30, and less than everyMinutes." };
  }
  if (typeof at === "string" && !Number.isNaN(Date.parse(at))) {
    return { ok: true, schedule: { at: new Date(at).toISOString() as Instant } };
  }
  return { ok: false, text: "Use a delay in minutes, a recurring interval or a fixed ISO time." };
}

/**
 * The folders and repositories named, as task resources.
 *
 * On this node each has to be inside a folder it owns. On a paired node (`owned` absent) it is that node's path, which
 * only that node can check, so it is kept exactly as written: absolute in that node's own terms, whichever system it
 * runs.
 */
function readResources(
  params: Record<string, unknown>,
  owned: ReturnType<typeof ownedResources> | undefined,
): { ok: true; resources: TaskResource[] } | { ok: false; text: string } {
  const resources: TaskResource[] = [];
  const folders = Array.isArray(params.folders) ? params.folders : [];
  const repositories = Array.isArray(params.repositories) ? params.repositories : [];
  for (const folder of folders) {
    const { path, access } = (typeof folder === "object" && folder !== null ? folder : {}) as Record<string, unknown>;
    if (typeof path !== "string" || (access !== "read" && access !== "write")) {
      return { ok: false, text: "each folder is { path, access: read | write }" };
    }
    resources.push({ kind: "folder", path, access });
  }
  for (const repository of repositories) {
    if (typeof repository !== "string") return { ok: false, text: "each repository is a path" };
    resources.push({ kind: "repository", path: repository });
  }
  if (resources.length === 0) {
    return {
      ok: false,
      text:
        "a task that runs on its own must name the folders or repositories it may touch, or the installed capabilities " +
        "it may call (capabilities) when it touches no folder; ask the user which, and pass them",
    };
  }
  for (const resource of resources) {
    if (owned === undefined) {
      if (!posix.isAbsolute(resource.path) && !win32.isAbsolute(resource.path)) {
        return { ok: false, text: `${resource.path} is not an absolute path on that node` };
      }
      continue;
    }
    if (!isAbsolute(resource.path)) return { ok: false, text: `${resource.path} is not an absolute path` };
    if (containingRoot(owned, resource.path) === undefined) {
      return { ok: false, text: `${resource.path} is not inside a folder this node owns, so it cannot be given` };
    }
    resource.path = resolve(resource.path);
  }
  return { ok: true, resources };
}

function readEffects(params: Record<string, unknown>): { ok: true; allowedCategories: EffectCategory[] } | { ok: false; text: string } {
  const effects = Array.isArray(params.allowedEffects) ? params.allowedEffects : ["read"];
  const allowedCategories: EffectCategory[] = [];
  for (const effect of effects) {
    if (!GIVABLE_EFFECTS.includes(effect as EffectCategory)) {
      return {
        ok: false,
        text: `${String(effect)} cannot be given to an automation; it may be given ${GIVABLE_EFFECTS.join(", ")}, and anything else is asked about when it comes up`,
      };
    }
    if (!allowedCategories.includes(effect as EffectCategory)) allowedCategories.push(effect as EffectCategory);
  }
  return { ok: true, allowedCategories };
}

/** The capabilities a routine with no folder may call. Each is checked now and again on every call. */
function readCapabilities(
  params: Record<string, unknown>,
  problem: AutomationToolDeps["routineCapabilityProblem"],
): { ok: true; refs?: string[] } | { ok: false; text: string } {
  if (params.capabilities === undefined) return { ok: true };
  const named = params.capabilities;
  if (!Array.isArray(named) || named.length === 0 || named.length > 8 || !named.every((ref) => typeof ref === "string")) {
    return { ok: false, text: "capabilities is a list of up to 8 refs from invoke_capability list" };
  }
  if (["folders", "repositories", "executor", "project"].some((key) => params[key] !== undefined)) {
    return { ok: false, text: "a routine given capabilities takes no folders, repositories, project or executor" };
  }
  if (problem === undefined) return { ok: false, text: "a routine that uses capabilities cannot be set up from here" };
  const refs = [...new Set(named)];
  for (const ref of refs) {
    const why = problem(ref);
    if (why !== undefined) return { ok: false, text: why };
  }
  return { ok: true, refs };
}

function readAction(
  params: Record<string, unknown>,
  owned: ReturnType<typeof ownedResources>,
  capabilityProblem?: AutomationToolDeps["routineCapabilityProblem"],
): { ok: true; action: IntentAction } | { ok: false; text: string } {
  if (params.action === "remind") {
    const message = typeof params.message === "string" ? params.message.trim() : "";
    if (message === "") return { ok: false, text: "a reminder needs the message to say" };
    return { ok: true, action: { kind: "remind", message } };
  }
  if (params.action !== "task") return { ok: false, text: "action is task or remind" };
  const goal = typeof params.goal === "string" ? params.goal.trim() : "";
  if (goal === "") return { ok: false, text: "a task needs a goal: what to do when it matches" };
  const executor = typeof params.executor === "string" && params.executor.trim() !== "" ? params.executor.trim() : undefined;
  const capabilities = readCapabilities(params, capabilityProblem);
  if (!capabilities.ok) return capabilities;
  const resources = capabilities.refs === undefined
    ? readResources(params, executor === undefined ? owned : undefined)
    : { ok: true as const, resources: [] };
  if (!resources.ok) return resources;
  const effects = readEffects(params);
  if (!effects.ok) return effects;
  return {
    ok: true,
    action: {
      kind: "task",
      goal,
      resources: resources.resources,
      allowedCategories: effects.allowedCategories,
      ...(capabilities.refs === undefined ? {} : { capabilities: capabilities.refs as CapabilityRef[] }),
      ...(executor === undefined ? {} : { executor }),
    },
  };
}

/** A day: longer than any one run should take, and what a person means by "no limit" in minutes. */
const MAX_MINUTES_PER_RUN = 24 * 60;

/** A per-run time limit for a task: the node that runs it, this one or a paired one, stops the run when it is up. */
function readMaxMinutes(value: unknown, isTask: boolean): { ok: true; ms?: number } | { ok: false; text: string } {
  if (value === undefined) return { ok: true };
  if (!isTask) return { ok: false, text: "maxMinutesPerRun is for a task, not a reminder" };
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_MINUTES_PER_RUN) {
    return { ok: false, text: `maxMinutesPerRun is a whole number of minutes from 1 to ${String(MAX_MINUTES_PER_RUN)}` };
  }
  return { ok: true, ms: value * 60_000 };
}

/** Under this a model cannot finish reading its own brief; over it is more than any one run should spend. */
const MIN_TOKENS_PER_RUN = 1_000;
const MAX_TOKENS_PER_RUN = 10_000_000;

/** A per-run token limit for a task, held like the time limit: by this node, or by the grant on a paired one. */
function readMaxTokens(value: unknown, isTask: boolean): { ok: true; tokens?: number } | { ok: false; text: string } {
  if (value === undefined) return { ok: true };
  if (!isTask) return { ok: false, text: "maxTokensPerRun is for a task, not a reminder" };
  if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_TOKENS_PER_RUN || value > MAX_TOKENS_PER_RUN) {
    return { ok: false, text: `maxTokensPerRun is a whole number of tokens from ${String(MIN_TOKENS_PER_RUN)} to ${String(MAX_TOKENS_PER_RUN)}` };
  }
  return { ok: true, tokens: value };
}

/**
 * How many bytes of files one run on another node may bring back, which only a task another node runs carries. Absent
 * brings none back: the node that runs it offers what it wrote, and this node takes nothing it was not told to.
 */
function readMaxArtifactBytes(value: unknown, handedOver: boolean): { ok: true; bytes?: number } | { ok: false; text: string } {
  if (value === undefined) return { ok: true };
  if (!handedOver) return { ok: false, text: "maxArtifactBytes is for a task another node runs (executor)" };
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES) {
    return { ok: false, text: `maxArtifactBytes is a whole number of bytes from 0 to ${String(DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES)}` };
  }
  return { ok: true, bytes: value };
}

/** What became of the work a machine had handed over, after what it may do here changed. */
function describeWorkLeft({ stopped, going }: PeerWorkLeft): string {
  return (
    (stopped === 0 ? "" : ` ${String(stopped)} of its tasks had not started and were cancelled.`) +
    (going === 0 ? "" : ` ${String(going)} already under way goes on until it ends or is stopped.`)
  );
}

function describePlaces(resources: readonly TaskResource[]): string {
  return resources
    .map((resource) => (resource.kind === "repository" ? `${resource.path} (repository)` : `${resource.path} (${resource.access})`))
    .join(", ");
}

export function hasSecret(db: Database, principalId: string, name: string): boolean {
  const metadata = getSecretMetadata(db, principalId, name);
  return metadata !== undefined && secretBackendFor(db, principalId, metadata.backend)?.has(metadata.backendRef) === true;
}

/**
 * Who the GitHub token is for: the two commands a coding task pushes and opens pull requests with, and the poller that
 * reads a private repository's events on a node GitHub cannot reach.
 */
export const GITHUB_TOKEN_CONSUMERS = `command:gh,command:git,${GITHUB_WEBHOOK_CONSUMER}`;

/**
 * What a GitHub automation still needs before a delivery can reach it, said to the agent right after it is set up.
 *
 * Asked for only now, when something needs it: the webhook secret through `request_secret`, so its value never enters
 * the conversation; which account is Clark's own, so its own labels and comments do not start the work again; and the
 * repository the automation is about, so a label anywhere else does not start work in this checkout.
 */
function githubSetup(deps: AutomationToolDeps, intent: PersistentIntent): string {
  const lines = [
    `GitHub reaches this automation with a repository webhook to POST ${GITHUB_SIGNAL_PATH} on this node's public address, ` +
      `content type application/json, for the events it answers (${GITHUB_EVENTS.join(", ")}).`,
    `A node GitHub cannot reach needs no webhook: while no verified delivery has arrived for a day, it polls the github.com ` +
      `repository named by subject.refs.repository about every 5 minutes, for issues, pull requests and their comments. A ` +
      `public repository needs nothing more; a private one is read with the "${GITHUB_TOKEN_SECRET_NAME}" token, asked for ` +
      `only if GitHub refuses it.`,
  ];
  if (!hasSecret(deps.db, deps.principalId, GITHUB_WEBHOOK_SECRET_NAME)) {
    lines.push(
      `No webhook secret is set yet, and a delivery without one is refused. Call request_secret with name ` +
        `"${GITHUB_WEBHOOK_SECRET_NAME}", secretKind "webhook-secret", consumer "${GITHUB_WEBHOOK_CONSUMER}", and tell the ` +
        `user to put the same secret in the webhook's settings on GitHub.`,
    );
  }
  const selfLogins = githubSelfLogins(deps.db, deps.principalId, deps.now);
  lines.push(
    selfLogins.length === 0
      ? "No GitHub account is recorded as Clark's own. Ask the user which login Clark pushes and comments as, and pass it as githubSelfLogins, so what Clark does is not taken as new work."
      : `Signals caused by ${selfLogins.join(", ")} are Clark's own and do not start it${intent.allowSelfTriggered ? " — except this one, which was asked to" : ""}.`,
  );
  if (intent.do.kind === "task" && !hasSecret(deps.db, deps.principalId, GITHUB_TOKEN_SECRET_NAME)) {
    lines.push(
      `The task's worker pushes and opens pull requests with run_command, passing secretRef "${GITHUB_TOKEN_SECRET_NAME}" ` +
        `to git push and gh. No such token is set: call request_secret with name "${GITHUB_TOKEN_SECRET_NAME}", secretKind ` +
        `"token", consumer "${GITHUB_TOKEN_CONSUMERS}", so it reaches those two commands' environment and nothing else.`,
    );
  }
  const bound = intent.match.some((condition) => condition.path === "subject.refs.repository");
  if (!bound && intent.do.kind === "task") {
    lines.push("It is not bound to one repository: add match subject.refs.repository equals owner/name, or every repository's events will reach it and be refused against its checkout.");
  }
  return lines.join("\n");
}

/**
 * The repositories whose polling is failing, and what would fix it, for the agent that lists automations.
 *
 * A refusal is what a private repository looks like to a request without a token it may use, so the fix is named with
 * the exact `request_secret` call; the node tries again as soon as the token is stored.
 */
function githubPollingProblems(db: Database): string[] {
  return polledGithubRepositories(db).flatMap((target) => {
    const state = getSignalPollState(db, target.sourceKey);
    if (state === undefined || state.failures === 0) return [];
    return [
      `GitHub polling of ${target.repository} has failed ${String(state.failures)} time(s) since ${state.failingSince ?? state.updatedAt} ` +
        `(${state.lastError ?? "no reason recorded"}); next try ${state.nextPollAt}. If GitHub refused it (401, 403 or 404), ` +
        `the repository is private or the token cannot read it: call request_secret with name "${GITHUB_TOKEN_SECRET_NAME}", ` +
        `secretKind "token", consumer "${GITHUB_TOKEN_CONSUMERS}", and it is tried again at once.`,
    ];
  });
}

/**
 * What a signed webhook automation needs before a delivery can reach it: where the sender posts, how it signs and what
 * it sends, and — asked for only now — the shared secret, through `request_secret` so its value never enters the
 * conversation.
 */
function webhookSetup(deps: AutomationToolDeps, sourceId: string): string {
  const lines = [
    `The sender reaches this automation with POST ${WEBHOOK_SIGNAL_PATH_PREFIX}${sourceId} on this node's public address: ` +
      `a JSON body { "id": its own id for the event, "topic": what happened (dotted lower-case words), "payload": {…} } ` +
      `signed with the shared secret as ${WEBHOOK_SIGNATURE_HEADER}: sha256=<hex HMAC-SHA256 of the exact body>. ` +
      `A body with topic x.y becomes the signal webhook.${sourceId}.x.y.`,
  ];
  if (!hasSecret(deps.db, deps.principalId, webhookSecretName(sourceId))) {
    lines.push(
      `No shared secret is set for ${sourceId} yet, and a delivery to it is refused until there is one. Call request_secret ` +
        `with name "${webhookSecretName(sourceId)}", secretKind "webhook-secret", consumer "${webhookConsumer(sourceId)}", ` +
        `and tell the user to give the sender the same secret.`,
    );
  }
  return lines.join("\n");
}

/**
 * What a standing request on a package's signal source needs before a delivery can reach it, and, when the topic names
 * no installed source, which topics there are.
 */
function packageSignalSetup(deps: AutomationToolDeps, topic: string): string {
  const sources = deps.dataDir === undefined ? [] : packageSignalSources({ db: deps.db, nodeId: deps.nodeId, dataDir: deps.dataDir });
  const source = sources.find((candidate) => candidate.document.event.events.some((event) => `${candidate.topicPrefix}.${event}` === topic));
  if (source === undefined) {
    const topics = sources.flatMap((candidate) => candidate.document.event.events.map((event) => `${candidate.topicPrefix}.${event}`));
    return `No installed package yields ${topic}, so nothing will arrive for it. ` +
      (topics.length === 0 ? "No installed package declares a signal source." : `Installed topics: ${topics.join(", ")}.`);
  }
  const { poll, verify } = source.document;
  if (verify === undefined) {
    const asked =
      `This node asks ${new URL(poll?.url ?? "http://unknown.invalid").origin} for it about every ` +
      `${String(Math.round((poll?.intervalSeconds ?? 0) / 60))} minutes; events already listed the first time are not taken as new.`;
    if (poll?.auth === undefined || hasSecret(deps.db, deps.principalId, source.secretName)) return asked;
    return (
      `${asked} It needs a key, and nothing is asked until there is one: call request_secret with name ` +
      `"${source.secretName}", secretKind "token", consumer "${source.consumer}".`
    );
  }
  const { header, prefix, timestamp } = verify;
  const signed =
    timestamp === undefined
      ? "the exact body"
      : `"${timestamp.signedPrefix}<time>${timestamp.separator}" followed by the exact body, where <time> is the Unix time in ` +
        `seconds also sent as ${timestamp.header}`;
  const lines = [
    `The sender reaches this automation with POST ${PACKAGE_SIGNAL_PATH_PREFIX}${source.packageId}/${source.facetId} on this ` +
      `node's public address, signed with the shared secret as ${header}: ${prefix}<hex HMAC-SHA256 of ${signed}>.`,
  ];
  if (!hasSecret(deps.db, deps.principalId, source.secretName)) {
    lines.push(
      `No shared secret is set for it yet, and a delivery is refused until there is one. Call request_secret with name ` +
        `"${source.secretName}", secretKind "webhook-secret", consumer "${source.consumer}", and tell the user to give the ` +
        `sender the same secret.`,
    );
  }
  return lines.join("\n");
}

function rememberSelfLogins(deps: AutomationToolDeps, raw: unknown): { ok: true } | { ok: false; text: string } {
  if (raw === undefined) return { ok: true };
  if (!Array.isArray(raw) || !raw.every((entry) => typeof entry === "string")) {
    return { ok: false, text: "githubSelfLogins is a list of GitHub logins" };
  }
  const merged = [...githubSelfLogins(deps.db, deps.principalId, deps.now), ...(raw as string[])];
  const written = writeRegisteredPreference(
    { db: deps.db, now: deps.now },
    { principalId: deps.principalId, key: GITHUB_SELF_LOGINS_PREFERENCE, value: merged, source: "user" },
  );
  return written.ok ? { ok: true } : { ok: false, text: `githubSelfLogins not kept: ${written.message}` };
}

const FOLDERS_SCHEMA = {
  type: "array",
  maxItems: 8,
  items: {
    type: "object",
    additionalProperties: false,
    required: ["path", "access"],
    properties: { path: { type: "string" }, access: { type: "string", enum: ["read", "write"] } },
  },
};

const DELIVER_OUTCOMES = deliveryOutcomeSchema.options;

/** The owner's own words for the turn being answered; nothing for any other caller. */
function ownerAsking(deps: AutomationToolDeps): string | undefined {
  const messageId = deps.userMessageId?.();
  if (!messageId || !deps.origin || (deps.origin() ?? "person") !== "person" || deps.principalId !== deps.ownerPrincipalId) return;
  return ownerWords(deps, deps.conversationId, deps.principalId, messageId);
}

/** Whether the words hold this name whole, not as part of a longer one. */
function saysName(words: string, name: string): boolean {
  const escaped = name.normalize().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "u").test(words.normalize().toLowerCase());
}

/**
 * Whether the words ask to hear less. Narrowing hides news, so an owner's message about something else never does it.
 */
function asksForLess(words: string): boolean {
  const said = words
    .normalize("NFC")
    .toLowerCase()
    .replaceAll("\u2019", "'")
    // "don't forget to tell me" and "đừng quên báo tôi" ask to hear, so their negation narrows nothing.
    .replace(/\b(don't|do not|never) (forget|fail|stop|miss)\b/gu, " ")
    .replace(/(?<!\p{L})(đừng|không được|chớ)( có)? (quên|ngừng|ngưng|bỏ lỡ)(?!\p{L})/gu, " ");
  return [
    /\b(only|just)\b[^.!?\n]{0,40}\b(when|if|on)\b[^.!?\n]{0,40}\b(fail\w*|errors?|wrong|breaks?|problems?)/u,
    /\b(only|just|don't|do not|not|no|never|stop|without|less|fewer|quiet|mute)\b[^.!?\n]{0,40}\b(inbox|notif\w*|alerts?|ping\w*|bother\w*)/u,
    /\bkeep\b[^.!?\n]{0,40}\b(quiet|down|clean|clear|out of|minimum)\b/u,
    /\b(don't|do not|no need to|never|stop)\b[^.!?\n]{0,20}\b(tell|telling|message|messaging) me\b/u,
    /\b(quietly|silently)\b/u,
    /\bonly\b[^.!?\n]{0,30}\b(in (the|this) (conversation|chat))/u,
    /(?<!\p{L})chỉ(?!\p{L})[^.!?\n]{0,40}(?<!\p{L})(khi|nếu)(?!\p{L})[^.!?\n]{0,40}(lỗi|thất bại|hỏng|sự cố)/u,
    /(?<!\p{L})(chỉ|đừng|không cần|không phải|khỏi|tắt|bớt)(?!\p{L})[^.!?\n]{0,40}(hộp thư|thông báo|(?<!\p{L})báo(?! cáo))/u,
    /(?<!\p{L})(im lặng|âm thầm)(?!\p{L})/u,
  ].some((pattern) => pattern.test(said));
}

const NOT_ASKED_FOR_LESS =
  "the user's message does not ask to be told less. Ask them which results they want in the inbox, and do not choose for them.";

/** What `inbox` on an edit asks for, from the owner's own words: outcomes to keep, or everything again. */
function readInboxChange(
  deps: AutomationToolDeps,
  raw: unknown,
): { ok: true; inbox: DeliveryOutcome[] | "everything" } | { ok: false; text: string } {
  const words = ownerAsking(deps);
  if (words === undefined) return { ok: false, text: "Not changed: only the owner, asking in their own message, can choose what reaches the inbox." };
  if (Array.isArray(raw) && raw.length === 1 && raw[0] === "everything") return { ok: true, inbox: "everything" };
  const chosen = deliveryTargetSchema.safeParse({ kind: "inbox", on: raw });
  if (!chosen.success) return { ok: false, text: `Not changed: inbox lists ${DELIVER_OUTCOMES.join(", ")}, or is ["everything"].` };
  if (!asksForLess(words)) return { ok: false, text: `Not changed: ${NOT_ASKED_FOR_LESS}` };
  return { ok: true, inbox: [...new Set(chosen.data.on)] };
}

/**
 * Where a new automation is to tell how it went. `inbox` narrows which routine outcomes leave an inbox entry, on the
 * owner's own message asking for less. For a channel, only the owner asking in their own message names one, by its id, its space
 * or, when only one is bound there, its provider: a connected channel is not permission to send there, and a channel
 * the model picked by itself is not the owner's choice.
 */
function readDelivery(
  deps: AutomationToolDeps,
  raw: unknown,
): { ok: true; targets?: Extract<DeliveryTarget, { kind: "channel" }>[]; inbox?: DeliveryOutcome[] } | { ok: false; text: string } {
  if (raw === undefined || (Array.isArray(raw) && raw.length === 0)) return { ok: true };
  const words = ownerAsking(deps);
  if (words === undefined) {
    return { ok: false, text: "Not set up: only the owner, asking in their own message, can choose where results are told. Leave deliverTo out." };
  }
  const usable = activeChannelBindings(deps.db).filter((binding) => {
    const connection = getExternalConnection(deps.db, binding.connectionRef);
    return connection !== undefined && connection.state !== "revoked" && connection.principalId === deps.principalId;
  });
  const known =
    usable.length === 0
      ? "No channel is bound yet."
      : `Bound channels: ${usable.map((binding) => `${binding.bindingId} (${binding.provider} ${binding.spaceKind} ${binding.externalSpaceId})`).join(", ")}.`;
  if (!Array.isArray(raw) || raw.length > 8) return { ok: false, text: "deliverTo is a list of up to 8 { channel, on }" };
  const targets: Extract<DeliveryTarget, { kind: "channel" }>[] = [];
  let inbox: DeliveryOutcome[] | undefined;
  for (const entry of raw) {
    const { channel, on } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    if (channel === "conversation") {
      return { ok: false, text: "Not set up: this conversation always gets every result and cannot be narrowed. Leave that entry out." };
    }
    if (channel === "inbox") {
      const chosen = deliveryTargetSchema.safeParse({ kind: "inbox", on });
      if (!chosen.success) return { ok: false, text: `Not set up: on lists what to send, from ${DELIVER_OUTCOMES.join(", ")}.` };
      if (!asksForLess(words)) return { ok: false, text: `Not set up: ${NOT_ASKED_FOR_LESS}` };
      inbox = [...new Set([...(inbox ?? []), ...chosen.data.on])];
      continue;
    }
    const binding = usable.find((candidate) => candidate.bindingId === channel);
    if (binding === undefined) return { ok: false, text: `Not set up: ${String(channel)} is not a bound channel. ${known}` };
    const soleOfProvider = usable.filter((candidate) => candidate.provider === binding.provider).length === 1;
    const named = [binding.bindingId, binding.externalSpaceId, ...(soleOfProvider ? [binding.provider] : [])];
    if (!named.some((name) => saysName(words, name))) {
      return {
        ok: false,
        text: `Not set up: the user's message does not name that channel. Ask them which channel, by name or id, and do not choose one yourself. ${known}`,
      };
    }
    const parsed = deliveryTargetSchema.safeParse({ kind: "channel", connectionId: binding.connectionRef, target: binding.bindingId, on });
    if (!parsed.success || parsed.data.kind !== "channel") {
      return { ok: false, text: `Not set up: on lists what to send, from ${DELIVER_OUTCOMES.join(", ")}.` };
    }
    targets.push(parsed.data);
  }
  return { ok: true, targets, ...(inbox && { inbox }) };
}

function projectRequest(deps: AutomationToolDeps, schedule: AutomationSchedule | undefined, action: IntentAction) {
  // Calendar timers cannot be tied to a named project: the request check that admits one reads minute intervals only.
  if (!schedule || "calendar" in schedule || action.kind !== "task" || action.executor || !action.resources.some((r) => r.kind === "repository")) return;
  const messageId = deps.userMessageId?.();
  if (!messageId || !deps.origin || (deps.origin() ?? "person") !== "person" ||
      deps.principalId !== deps.ownerPrincipalId || !ownerProjectRequest(deps, deps.conversationId, deps.principalId, messageId)) return;
  return { version: 1 as const, messageId };
}

function handing(deps: AutomationToolDeps) {
  const serviceDeps = { db: deps.db, nodeId: deps.nodeId, now: deps.now, newId: deps.newId };
  const owner = deps.ownerPrincipalId ?? deps.principalId;
  const fingerprint = deps.fingerprint;
  const grantExpiry = (): Instant => new Date(Date.parse(deps.now()) + TASK_GRANT_LIFETIME_MS).toISOString() as Instant;

  const delegationDeps = () => ({
    db: deps.db,
    identity: { nodeId: deps.nodeId, ownerPrincipalId: owner, fingerprint: fingerprint ?? "" },
    now: deps.now,
    newId: deps.newId,
  });

  /**
   * Hand a task automation to a paired node: the grant this node's owner writes for it, sent to it now. The grant is
   * the automation's own, so pausing or removing it withdraws exactly that grant.
   */
  const handOver = (
    action: Extract<IntentAction, { kind: "task" }> & { executor: string },
    limits: { maxWallClockMs?: number | undefined; maxTokens?: number | undefined; maxArtifactBytes?: number | undefined },
  ): { ok: true; grantId: string; send: () => boolean } | { ok: false; text: string } => {
    if (deps.principalId !== owner) return { ok: false, text: "only this node's owner can hand work to another node" };
    if (fingerprint === undefined) return { ok: false, text: "this node cannot hand work to another node from here" };
    if (!confirmedPeer(deps.db, action.executor)) {
      return { ok: false, text: `${action.executor} is not a paired node; call list_peers to see the nodes this one is paired with` };
    }
    const built = taskGrant({
      grantId: deps.newId("grt"),
      ownerPrincipalId: owner,
      senderNodeId: deps.nodeId,
      receiverNodeId: action.executor,
      resources: action.resources,
      allowedCategories: action.allowedCategories,
      expiresAt: grantExpiry(),
      ...(limits.maxWallClockMs === undefined ? {} : { maxWallClockMs: limits.maxWallClockMs }),
      ...(limits.maxTokens === undefined ? {} : { maxTokens: limits.maxTokens }),
      ...(limits.maxArtifactBytes === undefined ? {} : { maxArtifactBytes: limits.maxArtifactBytes }),
    });
    if (!built.ok) return { ok: false, text: `that cannot be handed over: ${built.message}` };
    return {
      ok: true,
      grantId: built.grant.grantId,
      send: () => {
        const identity = { nodeId: deps.nodeId, ownerPrincipalId: owner, fingerprint };
        const written = writeGrant({ db: deps.db, identity, now: deps.now, newId: deps.newId }, built.grant);
        if (written.ok) deps.kickDelivery?.();
        return written.ok;
      },
    };
  };
  return { serviceDeps, owner, delegationDeps, handOver };
}

/**
 * Pause, resume, remove or edit one automation, with everything that goes with it: a handed task's grant withdrawn or
 * written again, a scheduled project's owner check, and the service told to look again. The one path for the agent's
 * tool and the person's own button.
 */
export function changeAutomation(
  deps: AutomationToolDeps,
  intentId: string,
  change: AutomationChange,
  /** `personPressed`: the owner's own button on the person-only route, never a model's call. */
  pressed: { personPressed?: boolean } = {},
): { ok: boolean; text: string } {
  const { serviceDeps, delegationDeps, handOver } = handing(deps);
  const listed = listAutomations({ db: deps.db }, deps.principalId).find((entry) => entry.intent.intentId === intentId);
  const current = listed?.intent;
  if (Object.keys(change).length === 0) return { ok: false, text: "Nothing to change: pass change, summary, match, goal, message or inbox." };

  if (current?.namedProject && change.state === "paused" && (change.do || change.match)) {
    return { ok: false, text: "Pause the project timer and edit its instructions separately." };
  }
  // Resume changes nothing about what runs, so the owner's press keeps the request the schedule was bound to.
  const resumedByPerson = pressed.personPressed === true && change.state === "active" && !change.do && !change.match &&
    current?.localProjectRequest !== undefined &&
    boundProjectRequest(deps, current.conversationId, deps.principalId, current.localProjectRequest.messageId);
  if (resumedByPerson) change.localProjectRequest = current?.localProjectRequest;
  if (!resumedByPerson && current?.localProjectRequest && change.state !== "removed" && change.state !== "paused") {
    const request = current.conversationId === deps.conversationId &&
      projectRequest(deps, current.schedule, change.do ?? current.do);
    if (!request) return { ok: false, text: "Change this scheduled project from its original conversation as the local owner." };
    if (change.do || change.match || change.state) change.localProjectRequest = request;
  }
  if (current?.localProjectRequest && change.state === "paused" && !change.do && !change.match) {
    change.localProjectRequest = current.localProjectRequest;
  }

  // A task another node runs goes under its own grant: paused or removed, that grant is withdrawn on both nodes;
  // resumed, a new one is written, with the same limits, since a withdrawn grant is never live again.
  const handedTask = current?.do.kind === "task" && current.do.executor !== undefined ? { ...current.do, executor: current.do.executor } : undefined;
  const resuming = handedTask !== undefined && change.state === "active" && current?.state === "paused";
  const limits = handedTask?.grantId === undefined ? undefined : getGrant(deps.db, handedTask.grantId)?.budget;
  const regranted = resuming
    ? handOver(handedTask, { maxWallClockMs: limits?.maxWallClockMs, maxTokens: limits?.maxTokens, maxArtifactBytes: limits?.maxArtifactBytes })
    : undefined;
  if (regranted !== undefined && !regranted.ok) return { ok: false, text: `Not resumed: ${regranted.text}` };
  if (regranted !== undefined) change.do = { ...(change.do ?? handedTask), grantId: regranted.grantId } as IntentAction;

  const updated = updateAutomation({ db: deps.db, nodeId: deps.nodeId, now: deps.now, newId: deps.newId }, {
    intentId,
    principalId: deps.principalId,
    change,
  });
  if (!updated.ok) return { ok: false, text: `Not changed: ${updated.message}` };
  if (regranted !== undefined && !regranted.send()) {
    updateAutomation(serviceDeps, { intentId, principalId: deps.principalId, change: { state: "paused" } });
    return { ok: false, text: `Not resumed: ${handedTask?.executor ?? ""} can no longer be handed work, so it stays paused.` };
  }
  if (handedTask?.grantId !== undefined && (updated.intent.state === "paused" || updated.intent.state === "removed")) {
    const reason = updated.intent.state === "removed" ? "the automation it was written for was removed" : "the automation it was written for was paused";
    if (withdrawGrant(delegationDeps(), handedTask.grantId, reason)) deps.kickDelivery?.();
  }
  deps.kick?.();
  if (updated.intent.state === "active" && current?.localProjectRequest && current.schedule && "at" in current.schedule &&
      !current.nextFireAt && updated.intent.localProjectRevision !== current.localProjectRevision) {
    return { ok: true, text: "Changed. This one-time timer already fired. Any waiting run will be cancelled. Set a new timer to run the edited task." };
  }
  return {
    ok: true,
    text:
      updated.intent.state === "removed"
        ? `Removed ${intentId}; it will not run again.`
        : `Changed.\n${describe(updated.intent, current?.localProjectRequest && listed ? listed.recentRuns : [])}`,
  };
}

export function createAutomationTools(deps: AutomationToolDeps): ToolDefinition[] {
  const { serviceDeps, owner, handOver } = handing(deps);

  return [
    {
      name: "create_automation",
      label: "Tạo việc tự động",
      description:
        "Schedule a one-time delay using schedule.afterMinutes, never everyMinutes. For a local Git edit, " +
        "pass the exact project name from the request as project, no folders or paths, action task, " +
        "allowedEffects [read, local-write] only when authorized. No shell or browser is available to this worker. " +
        "Set up something that happens on its own from now on: when a signal arrives (e.g. topic github.issue.labeled " +
        "where payload.label equals ai-handle) or on a schedule (every N minutes, once at a time, or calendar times with rrule and timezone). Use it only when " +
        "the user asks for something to keep happening later, never for work to do now. Anything else that can sign an " +
        "HTTP POST becomes a source the user names: topic webhook.<source>.<what happened>, e.g. webhook.deploys.build.failed. An installed package may declare sources too, as topics package.<package id>.<source>.<event>. " +
        "action task runs Clark work " +
        "in the folders/repositories named, or with only the installed capabilities named and no folder at all, with only the effects the user gave it (allowedEffects); action remind " +
        "says a message in this conversation and the inbox. A task can run on another of the user's paired nodes " +
        "(executor, from list_peers): its folders are then that node's paths, and it runs there only within what that " +
        "node's owner allows this one. Ask the user for anything missing instead of guessing.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["summary", "action"],
        properties: {
          summary: { type: "string", description: "What it does, in the user's words, one line." },
          topic: { type: "string", description: "Dotted lower-case signal topic to answer. Omit when using schedule." },
          match: MATCH_SCHEMA,
          schedule: {
            type: "object",
            additionalProperties: false,
            description:
              "One of { afterMinutes } for a delay, { at: ISO time }, { everyMinutes } for an interval, or { rrule, timezone } " +
              "for times of day, e.g. every weekday at 8: rrule FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=8;BYMINUTE=0. " +
              "Omit for a topic.",
            properties: {
              afterMinutes: { type: "integer", minimum: 1 }, everyMinutes: { type: "integer", minimum: 1 }, at: { type: "string" },
              rrule: { type: "string", description: "FREQ=DAILY|WEEKLY|MONTHLY with BYHOUR and BYMINUTE, and BYDAY, BYMONTHDAY, INTERVAL." },
              timezone: { type: "string", description: "IANA zone of the person, e.g. Asia/Ho_Chi_Minh. Ask if unknown." },
              startAt: { type: "string", description: "Without an offset, read in timezone." },
              endAt: { type: "string", description: "Inclusive. A date alone, such as 2027-01-31, includes that whole day in timezone." },
              misfire: { type: "string", enum: ["run-once", "skip"], description: "A time missed while off: fire once (default) or skip." },
              jitterMinutes: {
                type: "integer", minimum: 1, maximum: 30,
                description: "With rrule or everyMinutes, only when an exact time does not matter: each run starts up to this many minutes later.",
              },
            },
          },
          action: { type: "string", enum: ["task", "remind"] },
          goal: { type: "string", description: "For task: what to do each time it matches." },
          message: { type: "string", description: "For remind: what to say." },
          project: { type: "string", description: "One local Git project named by the user. Use instead of folders and repositories for scheduled edits." },
          folders: FOLDERS_SCHEMA,
          repositories: {
            type: "array",
            maxItems: 8,
            items: { type: "string" },
            description: "Repositories to change; each run works in its own worktree, never in the user's tree.",
          },
          capabilities: {
            type: "array",
            maxItems: 8,
            items: { type: "string" },
            description:
              "For a task that touches no folder: the installed capability refs (from invoke_capability list) each run may " +
              "call, and all it may call; accounts are reached through them. Give no folders, repositories or executor.",
          },
          executor: {
            type: "string",
            description: "For task: the node id of a paired node that runs it instead of this one. Omit to run it here.",
          },
          maxMinutesPerRun: {
            type: "integer",
            minimum: 1,
            maximum: MAX_MINUTES_PER_RUN,
            description: "For task: the longest one run may take, when the user gives a limit. The run is stopped when it is up.",
          },
          maxTokensPerRun: {
            type: "integer",
            minimum: MIN_TOKENS_PER_RUN,
            maximum: MAX_TOKENS_PER_RUN,
            description: "For task: the most model tokens one run may use, when the user gives such a limit. A run over it is stopped.",
          },
          maxArtifactBytes: {
            type: "integer",
            minimum: 0,
            maximum: DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES,
            description:
              "With executor: how many bytes of the files one run writes there may come back here, when the user wants " +
              "them back. Omit and nothing comes back; the files stay on that node.",
          },
          allowedEffects: {
            type: "array",
            items: { type: "string", enum: [...GIVABLE_EFFECTS] },
            description: "Only what the user said it may do. external-write covers pushing or posting outside this machine.",
          },
          deliverTo: {
            type: "array",
            maxItems: 8,
            description:
              "Only when the user asked where to be told. channel \"inbox\" narrows which successes and reminders leave an inbox " +
              "entry and notification (failures and questions always do; the conversation always gets the result). A bound " +
              "messaging channel gets a short status line, never the result itself.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["channel", "on"],
              properties: {
                channel: { type: "string", description: "\"inbox\", or the bound channel's id (chb_…). A wrong id answers with the bound ones." },
                on: { type: "array", minItems: 1, items: { type: "string", enum: [...DELIVER_OUTCOMES] }, description: "report: a reminder or a scheduled run that succeeded." },
              },
            },
          },
          allowSelfTriggered: {
            type: "boolean",
            description: "Whether a signal Clark's own work caused may start it again. Default false.",
          },
          githubSelfLogins: {
            type: "array",
            maxItems: 20,
            items: { type: "string" },
            description: "GitHub logins that are Clark itself on this node (the account it pushes and comments as). Kept for every GitHub automation.",
          },
        },
      },
      promptSnippet: "create_automation — keep doing something later, when a signal arrives or on a schedule",
      execute: async (params: Record<string, unknown>): Promise<{ text: string }> => {
        const summary = typeof params.summary === "string" ? params.summary.trim() : "";
        if (summary === "") return refused("SUMMARY_REQUIRED", "summary is required: one line saying what it does.", "Call again with `summary`.");
        const match = readMatch(params.match);
        if (!match.ok) return refused("INVALID_AUTOMATION", match.text, "Correct what the message names and call again.");
        const schedule = readSchedule(params.schedule, deps.now);
        if (!schedule.ok) return refused("INVALID_SCHEDULE", schedule.text, "Correct the schedule and call again.");
        const topic = typeof params.topic === "string" ? params.topic.trim() : undefined;
        if (schedule.schedule === undefined && (topic === undefined || topic === "")) {
          return refused("TRIGGER_REQUIRED", "say when it happens: a topic to answer, or a schedule.", "Call again with a topic or a schedule.");
        }
        let named;
        if (params.project !== undefined) {
          const messageId = deps.userMessageId?.();
          if (!deps.projects || !messageId || !deps.origin || (deps.origin() ?? "person") !== "person" ||
              deps.principalId !== deps.ownerPrincipalId || typeof params.project !== "string" || !schedule.schedule ||
              params.action !== "task" || !namedTimerFields(params) || "calendar" in schedule.schedule) {
            return refused("TIMER_SCOPE", "No task scheduled. Use a named project only for a local delay or interval timer, without a calendar, folders, repositories, a topic or an executor.", "Leave out the other fields, or leave out project.");
          }
          try {
            named = namedTimerProject(deps.projects, deps.conversationId, deps.principalId, messageId, params.project, "everyMinutes" in schedule.schedule);
          } catch {
            return refused("PROJECT_UNREADABLE", "No task scheduled. The indexed project could not be checked.", "Try once more, then tell the user.", true);
          }
          if (!named) return refused("PROJECT_AMBIGUOUS", "No task scheduled. Ask for one unambiguous, approved Git project by its exact name.", "Ask the user for the exact project name.");
        }
        const action = readAction(
          named ? { ...params, repositories: [named.path] } : params, ownedResources(deps.ownedRoots()), deps.routineCapabilityProblem);
        if (!action.ok) return refused("INVALID_TASK", named ? "No task scheduled. Check the project scope, goal and allowed effects." : action.text, "Correct what the message names and call again.");
        const task = action.action.kind === "task" ? action.action : undefined;
        const localProjectRequest = projectRequest(deps, schedule.schedule, action.action);
        let namedProject: PersistentIntent["namedProject"];
        if (named) {
          if (!localProjectRequest || !task || task.allowedCategories.length !== 2 ||
              !task.allowedCategories.includes("read") || !task.allowedCategories.includes("local-write")) {
            return refused("EDIT_NOT_AUTHORISED", "No task scheduled. The owner must authorize both reading and a local edit.", "Ask the owner to say both.");
          }
          // Hash the requested delay, not the new wall-clock time a retry would compute.
          const creationKey = createHash("sha256").update(JSON.stringify([
            deps.conversationId, localProjectRequest.messageId, named.projectId, schedule.afterMinutes ?? schedule.schedule,
            task.goal, match.match,
          ])).digest("hex");
          const existing = listPersistentIntents(deps.db, deps.principalId, { includeRemoved: true })
            .find((intent) => intent.namedProject?.creationKey === creationKey);
          if (existing) return { text: "This message already scheduled that edit. No new timer created.\n" + describe(existing, recentIntentRuns(deps.db, existing.intentId, 1)) };
          namedProject = { version: 1, projectId: named.projectId, repositoryId: named.repositoryId, creationKey };
        }
        if (deps.commandsForbidden?.() && task && (!localProjectRequest ||
            task.resources.length !== 1 || task.resources[0]?.kind !== "repository" ||
            task.allowedCategories.length !== 2 || !task.allowedCategories.includes("read") ||
            !task.allowedCategories.includes("local-write"))) {
          return refused("COMMANDS_NOT_ALLOWED", "No task scheduled. This request forbids commands. A local file edit needs a timer, one Git repository, and only read and local-write permissions.", "Use a timer on one Git repository with read and local-write only.");
        }
        const delivery = readDelivery(deps, params.deliverTo);
        if (!delivery.ok) return refused("INVALID_DELIVERY", delivery.text, "Correct what the message names and call again.");
        const minutes = readMaxMinutes(params.maxMinutesPerRun, task !== undefined);
        if (!minutes.ok) return refused("INVALID_LIMIT", minutes.text, "Correct what the message names and call again.");
        const tokens = readMaxTokens(params.maxTokensPerRun, task !== undefined);
        if (!tokens.ok) return refused("INVALID_LIMIT", tokens.text, "Correct what the message names and call again.");
        const fileBytes = readMaxArtifactBytes(params.maxArtifactBytes, task?.executor !== undefined);
        if (!fileBytes.ok) return refused("INVALID_LIMIT", fileBytes.text, "Correct what the message names and call again.");
        const handed =
          task?.executor === undefined
            ? undefined
            : handOver({ ...task, executor: task.executor }, { maxWallClockMs: minutes.ms, maxTokens: tokens.tokens, maxArtifactBytes: fileBytes.bytes });
        if (handed !== undefined && !handed.ok) return refused("INVALID_EXECUTOR", handed.text, "Call list_peers, or leave the machine out.");
        const remembered = rememberSelfLogins(deps, params.githubSelfLogins);
        if (!remembered.ok) return refused("INVALID_MEMORY", remembered.text, "Correct what the message names and call again.");
        const created = createAutomation(serviceDeps, {
          ...(localProjectRequest && { localProjectRequest }),
          ...(namedProject && { namedProject }),
          ...(delivery.targets && { channelDelivery: delivery.targets }),
          ...(minutes.ms !== undefined && task?.executor === undefined && { maxWallClockMs: minutes.ms }),
          ...(tokens.tokens !== undefined && task?.executor === undefined && { maxTokens: tokens.tokens }),
          ...(delivery.inbox && { inboxDelivery: delivery.inbox }),
          principalId: deps.principalId,
          conversationId: deps.conversationId,
          summary,
          ...(schedule.schedule === undefined ? { topic } : { schedule: schedule.schedule }),
          match: match.match,
          do: task === undefined || handed === undefined ? action.action : { ...task, grantId: handed.grantId },
          allowSelfTriggered: params.allowSelfTriggered === true,
        } as Parameters<typeof createAutomation>[1]);
        if (!created.ok) return refused("NOT_SET_UP", `Not set up: ${created.message}`, "Tell the user it was not set up and why.");
        if (handed !== undefined && !handed.send()) {
          // The peer was confirmed a moment ago; whatever changed since, an automation that cannot hand over is not kept.
          updateAutomation(serviceDeps, { intentId: created.intent.intentId, principalId: deps.principalId, change: { state: "removed" } });
          return refused("EXECUTOR_UNAVAILABLE", `Not set up: ${task?.executor ?? ""} can no longer be handed work.`, "Ask the user which machine, or keep it here.");
        }
        deps.kick?.();
        // Whether that node can run what the task needs for this one, as it says now; its own check at each hand-over
        // decides, so this warns rather than refuses.
        const ready =
          task?.executor === undefined || deps.peerCapabilities === undefined
            ? ""
            : `\n${capabilityWarning(task.executor, automationCapabilityFor(task), await deps.peerCapabilities(task.executor))}`;
        const there =
          task?.executor === undefined
            ? ""
            : `\nIt runs on ${task.executor}, which runs it only within what its owner allows this node; until they allow ` +
              `${describePlaces(task.resources)} there, each run is refused on that node and said here.${ready}\n` +
              (fileBytes.bytes === undefined || fileBytes.bytes === 0
                ? "Files a run writes there stay there; set maxArtifactBytes to bring them back here."
                : `Files a run writes there come back here, up to ${String(fileBytes.bytes)} bytes per run, once that ` +
                  "node's owner also lets its files come back here; until then they stay there, and each run says so.");
        const scope = localProjectRequest ? " Local repository timers need one indexed Git repository and exactly read and local-write permissions. They edit files in a new checkout and cannot run shell commands. The owner may need to approve reading and editing when each run is due." : "";
        const setUp = `Set up. It reports in this conversation.${there}${scope}\n${describe(created.intent, [])}`;
        if (created.intent.when.topic.startsWith("github.")) return { text: `${setUp}\n${githubSetup(deps, created.intent)}` };
        if (created.intent.when.topic.startsWith("package.")) return { text: `${setUp}\n${packageSignalSetup(deps, created.intent.when.topic)}` };
        const webhookSource = webhookSourceOfTopic(created.intent.when.topic);
        return { text: webhookSource === undefined ? setUp : `${setUp}\n${webhookSetup(deps, webhookSource)}` };
      },
    },
    {
      name: "list_automations",
      label: "Xem việc tự động",
      description:
        "List what the user has set up to happen on its own, with what each one answers, what it does and when it last " +
        "ran. Use it when they ask what is automated, or before changing one, to find its id.",
      parameters: { type: "object", additionalProperties: false, properties: {} },
      promptSnippet: "list_automations — what is set up to happen on its own, with ids",
      execute: async (): Promise<{ text: string }> => {
        const listed = listAutomations({ db: deps.db }, deps.principalId);
        if (listed.length === 0) return { text: "Nothing is set up to happen on its own." };
        return { text: [...listed.map((entry) => describe(entry.intent, entry.recentRuns)), ...githubPollingProblems(deps.db)].join("\n") };
      },
    },
    {
      name: "update_automation",
      label: "Đổi việc tự động",
      description:
        "Pause, resume, remove or edit one automation by the id list_automations showed. Removing stops it for good " +
        "and keeps a record of what it did; pausing keeps it until resumed. A run already waiting when it is paused " +
        "does not start.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["intentId"],
        properties: {
          intentId: { type: "string" },
          change: { type: "string", enum: ["pause", "resume", "remove"] },
          summary: { type: "string" },
          match: MATCH_SCHEMA,
          goal: { type: "string", description: "A new goal for a task automation." },
          message: { type: "string", description: "A new message for a reminder." },
          inbox: {
            type: "array",
            minItems: 1,
            items: { type: "string", enum: [...DELIVER_OUTCOMES, "everything"] },
            description:
              "Only when the user asked to change what reaches the inbox: the successes and reminders to keep, or " +
              "[\"everything\"] to lift the narrowing. Failures and questions always arrive.",
          },
        },
      },
      promptSnippet: "update_automation — pause, resume, remove or edit an automation by id",
      execute: async (params: Record<string, unknown>): Promise<{ text: string }> => {
        const intentId = typeof params.intentId === "string" ? params.intentId.trim() : "";
        if (intentId === "") return refused("INTENT_ID_REQUIRED", "intentId is required; call list_automations to see the ids.", "Call list_automations for the ids.");
        const change: AutomationChange = {};
        // Where an automation is told was the owner's choice, and what it sends to a channel leaves this machine, so only
        // the owner changes it. Anyone may pause or remove it.
        const held = getPersistentIntent(deps.db, intentId);
        const quieting = (params.change === "pause" || params.change === "remove") &&
          ["summary", "match", "goal", "message", "inbox"].every((key) => params[key] === undefined);
        if (held?.envelope?.deliveryTargets !== undefined && !quieting && ownerAsking(deps) === undefined) {
          return refused("OWNER_ONLY", "Not changed: its owner chose where it is told, so only the owner, asking in their own message, can change it. It can be paused or removed.", "Pause or remove it, or ask the owner to change it.");
        }
        if (params.change === "pause") change.state = "paused";
        else if (params.change === "resume") change.state = "active";
        else if (params.change === "remove") change.state = "removed";
        if (typeof params.summary === "string" && params.summary.trim() !== "") change.summary = params.summary.trim();
        if (params.match !== undefined) {
          const match = readMatch(params.match);
          if (!match.ok) return refused("INVALID_AUTOMATION", match.text, "Correct what the message names and call again.");
          change.match = match.match;
        }
        if (params.inbox !== undefined) {
          const inbox = readInboxChange(deps, params.inbox);
          if (!inbox.ok) return refused("INVALID_DELIVERY", inbox.text, "Correct what the message names and call again.");
          change.inboxDelivery = inbox.inbox;
        }
        const newGoal = typeof params.goal === "string" ? params.goal.trim() : "";
        const newMessage = typeof params.message === "string" ? params.message.trim() : "";
        const listed = listAutomations({ db: deps.db }, deps.principalId).find((entry) => entry.intent.intentId === intentId);
        const current = listed?.intent;
        if (newGoal !== "" || newMessage !== "") {
          if (current === undefined) return refused("AUTOMATION_NOT_FOUND", `There is no automation ${intentId}.`, "Call list_automations for the ids.");
          const action = current.do;
          if (action.kind === "task" && newGoal !== "") change.do = { ...action, goal: newGoal };
          else if (action.kind === "remind" && newMessage !== "") change.do = { ...action, message: newMessage };
          else return refused("WRONG_EDIT_FIELD", action.kind === "task" ? "a task automation is edited with goal" : "a reminder is edited with message", "Call again with that field.");
        }
        return { text: changeAutomation(deps, intentId, change).text };
      },
    },
    {
      name: "list_peers",
      label: "Xem các máy đã ghép đôi",
      description:
        "List the user's other nodes this one is paired with, by the name the user knows each by and its node id, what each may run here, and what each says it " +
        "can run for this node now. Use it before handing a task automation to one (create_automation executor) or " +
        "letting one run work here (allow_peer_tasks).",
      parameters: { type: "object", additionalProperties: false, properties: {} },
      promptSnippet: "list_peers — the paired nodes, what each may run here, and what each can run for this one",
      execute: async (): Promise<{ text: string }> => {
        const at = deps.now();
        const peers = listPeers(deps.db).filter((peer) => peer.trustedAt !== null && peer.revokedAt === null);
        if (peers.length === 0) return { text: "This node is not paired with any other node." };
        const say = ownerHostText({ db: deps.db, identity: { ownerPrincipalId: owner } });
        // Asked together, so one slow node costs the listing one wait rather than one each.
        const there = await Promise.all(
          peers.map(async (peer) =>
            deps.peerCapabilities === undefined ? "" : ` · ${describePeerCapabilities(await deps.peerCapabilities(peer.peerNodeId))}`,
          ),
        );
        return {
          text: peers
            .map((peer, index) => {
              const allowance = livePeerAllowance(deps.db, peer.peerNodeId, at);
              const here =
                allowance === undefined
                  ? "may not run work here"
                  : `may run work here in ${allowance.grant.resources
                      .map((resource) => `${resource.resourceId} (${resource.kind === "repository" ? "repository" : resource.access})`)
                      .join(", ")}, may ${(allowance.grant.allowedEffectCategories ?? []).join(", ") || "only read"}`;
              return `- “${machineNameAt(peer, say)}” · ${peer.peerNodeId} · fingerprint ${peer.fingerprint} · ${here}${there[index] ?? ""}`;
            })
            .join("\n"),
        };
      },
    },
    {
      name: "allow_peer_tasks",
      label: "Cho máy khác chạy việc ở đây",
      description:
        "Let one of the user's paired nodes run the tasks it hands over on this node: only in the folders and " +
        "repositories named here, and only with the effects given. Saying it again replaces what was allowed; stop " +
        "withdraws it. Work a node hands over reports in this conversation. Use it only when the user says so.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["peer"],
        properties: {
          peer: { type: "string", description: "The node id, from list_peers." },
          folders: FOLDERS_SCHEMA,
          repositories: { type: "array", maxItems: 8, items: { type: "string" } },
          allowedEffects: {
            type: "array",
            items: { type: "string", enum: [...GIVABLE_EFFECTS] },
            description: "Only what the user said that node's work may do here without asking.",
          },
          maxArtifactBytes: {
            type: "integer",
            minimum: 0,
            maximum: DELEGATED_ARTIFACTS_MAX_TOTAL_BYTES,
            description:
              "How many bytes of the files one of that node's runs writes here may go back to it, when the user says " +
              "they may. Omit and none go back; the files stay on this node.",
          },
          stop: { type: "boolean", description: "Withdraw what that node was allowed. Tasks it hands over are refused after." },
        },
      },
      promptSnippet: "allow_peer_tasks — let a paired node run its tasks here, in named folders only; stop withdraws it",
      execute: async (params: Record<string, unknown>): Promise<{ text: string }> => {
        if (deps.principalId !== owner) return refused("OWNER_ONLY", "Only this node's owner can let another node run work here.", "Ask the owner to do it.");
        const peer = typeof params.peer === "string" ? params.peer.trim() : "";
        if (!confirmedPeer(deps.db, peer)) return refused("UNKNOWN_PEER", `${peer || "That"} is not a paired node; call list_peers to see them.`, "Call list_peers.");
        const { dataDir } = deps;
        if (params.stop !== true && dataDir === undefined) return refused("DELEGATION_UNAVAILABLE", "This node cannot let another node run work here from this place.", "Tell the user this machine cannot grant it.");
        const work: PeerWorkDeps = {
          db: deps.db,
          identity: { nodeId: deps.nodeId, ownerPrincipalId: owner, fingerprint: deps.fingerprint ?? "" },
          now: deps.now,
          newId: deps.newId,
          dataDir: dataDir ?? "",
          taskDispatch: deps.taskDispatch?.(),
          kickDelivery: deps.kickDelivery,
        };
        if (params.stop === true) {
          const left = withdrawPeerWork(work, peer);
          return { text: left === undefined ? `${peer} was not allowed to run work here.` : `${peer} may no longer run work here.${describeWorkLeft(left)}` };
        }
        const resources = readResources(params, ownedResources(deps.ownedRoots()));
        if (!resources.ok) return refused("INVALID_RESOURCES", resources.text, "Ask the user which folders, and pass them.");
        if (resources.resources.length === 0) {
          return refused("RESOURCES_REQUIRED", "name the folders or repositories that node's work may use here; ask the user which", "Ask the user which folders, and pass them.");
        }
        const effects = readEffects(params);
        if (!effects.ok) return refused("INVALID_EFFECTS", effects.text, "Pass only effects that can be given.");
        const fileBytes = readMaxArtifactBytes(params.maxArtifactBytes, true);
        if (!fileBytes.ok) return refused("INVALID_LIMIT", fileBytes.text, "Correct what the message names and call again.");
        const allowed = allowPeerWork(work, {
          peerNodeId: peer,
          conversationId: deps.conversationId,
          resources: resources.resources,
          allowedCategories: effects.allowedCategories,
          ...(fileBytes.bytes === undefined ? {} : { maxArtifactBytes: fileBytes.bytes }),
        });
        if (!allowed.ok) {
          const say = ownerHostText({ db: deps.db, identity: { ownerPrincipalId: owner } });
          return refused("NOT_ALLOWED", allowed.holdsData === undefined ? `Not allowed: ${allowed.message}` : say.delegation.holdsClarkData(allowed.holdsData), "Tell the user it was not allowed and why.");
        }
        const files =
          fileBytes.bytes === undefined || fileBytes.bytes === 0
            ? " Files its runs write here stay here."
            : ` Files a run writes here go back to it when it asks, up to ${String(fileBytes.bytes)} bytes per run.`;
        return {
          text:
            `${peer} may now run the tasks it hands over here, in ${describePlaces(resources.resources)}, and may ` +
            `${effects.allowedCategories.join(", ") || "only read"} without asking. Anything outside that is refused, a ` +
            `risky effect outside it waits for the user, and that work reports in this conversation.${files}${allowed.stopped === 0 ? "" : describeWorkLeft(allowed)}`,
        };
      },
    },
  ];
}
