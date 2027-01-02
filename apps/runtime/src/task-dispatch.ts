import type { CapabilityInvokeDeps } from "./application/capability-invoke.ts";
import { createRoutineCapabilityBroker, routineCapabilityBriefs } from "./routine-capabilities.ts";
import type { ChildProcess } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type {
  AppIntentLocale,
  ApprovalId,
  CapabilityDescriptor,
  CapabilityRef,
  EffectCategory,
  Grant,
  Instant,
  MessageBlock,
  Principal,
  TaskId,
  TaskRecord,
  TaskResource,
  ExecutionPolicyConfig,
} from "@clarkcant/contracts";
import {
  DEFAULT_ALLOWED_DATA_CLASSES,
  type DataClass,
  MODEL_DATA_CLASS_UNAVAILABLE,
  dataClassOfText,
  envelopeWidening,
  isTerminal,
  runRecordSchema,
  runIdSchema,
} from "@clarkcant/contracts";
import {
  abandonRun,
  acquireLease,
  emergencyStopActive,
  applyTaskEvent,
  approvalAuthorizes,
  cancelTask,
  decideApprovalWithinTransaction,
  decideExecution,
  decideScheduledEdit,
  executionIntentOf,
  intentCovers,
  turnOriginOfIntent,
  getCapability,
  readExecutionPolicy,
  recordEffectExecution,
  releaseLease,
  renewLease,
  requestApproval,
  actionEnvelope,
  resolvedFolder,
  standingEnvelope,
  runDispatchedTask,
  type CancelTaskResult,
  type ConductorDeps,
  type CoordinationDeps,
  type TaskServiceDeps,
  type PolicyDecision,
} from "@clarkcant/core";
import {
  CONTROLLED_CODE_TASK,
  READ_FILE_QUESTION,
  RUN_PROJECT_COMMAND,
  captureManagedDiff,
  checkManagedDiff,
  ensureManagedWorktree,
  foreignOwner,
  inspectionGit,
  managedBranchFor,
  pinnedCheckoutLocation,
  removeEmptyTaskFolder,
  removeManagedWorktree,
  verifyFreshManagedWorktree,
  verifyEditCheckout,
  verifyProjectRevision,
  workerCapabilitiesFor,
  type ManagedDiffStatus,
  type ManagedWorktree,
} from "@clarkcant/project-work";
import { allRows, appendAuditEvent, recordNotification, getPeerAllowance, getPersistentIntent, getTask, livePeerAllowance, oneRow, parseJson, recordRun, transaction, type Database } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { fitHead } from "./card-text.ts";
import { GITHUB_TOKEN_SECRET_NAME } from "@clarkcant/signal-sources";

import { commandEnvironment } from "./child-env.ts";
import { coreImprovementCommandRefusal, evidenceOf, PR_BODY_FILE } from "./core-improvement.ts";
import {
  type PullRequestCheck, type RunGh, checkedSteps, checkPullRequest, claimsText, pullRequestNews, pullRequestText, runGh,
} from "./core-improvement-pull-request.ts";
import {
  type PublishPayload, type RunGit, heldText, publicationDescription, publishDigest, publishPayload, reviewImprovement, sendImprovement,
} from "./core-improvement-publish.ts";
import { madeReadmeDraft } from "./delegated-inputs.ts";
import { FOLDER_RECHECK_MS, type HeldFolder, movedFolder } from "./run-folders.ts";
import { hostText } from "./host-text.ts";
import type { BackgroundFallback } from "./model-turn.ts";
import type { CommandToolDeps } from "./node-tools.ts";
import { containingRoot, ownedResources } from "./preflight.ts";
import { isScheduledProject, scheduledCheckout, scheduledProjectWait, type ScheduledWait } from "./scheduled-project.ts";
import { isSymbolEditTask, validSymbolEdit } from "./symbol-edit-scope.ts";
import { README_DRAFT_FAILURES } from "./readme-draft-failure.ts";
import { currentReadmeSource, hasDraftGrant, mayWriteDraft, runReadmeImages, type ImageDraftHost } from "./readme-images-task.ts";
import { PUBLIC_HOMEPAGE } from "./browser-capabilities.ts";
import { runWebsiteCapture, validWebsiteTask } from "./website-capture-task.ts";
import { websiteCaptureGoal } from "./website-capture-tool.ts";
import { verifyProject, type ProjectFinderDeps } from "./project-finder.ts";
import { runReadmeUndo } from "./readme-undo.ts";
import { approvalStillMeant, recordApprovalGoal } from "./approval-intent.ts";
import { guardrailRefusal, type OperationGuard } from "./operation-guard.ts";
import { signalTree, stopTree } from "./process-tree.ts";
import { stopCommandsForTask } from "./run-command.ts";
import { enforceSendBoundary, isDataClassUnavailable, modelName } from "./send-boundary.ts";
import { type DispatchRefusal, type InputProblem, type TaskSettledReason, dispatchRefusalMessage } from "./task-settled-text.ts";
import {
  BROWSER_CAPABILITY,
  type TaskBrowserAdmission,
  type TaskBrowserBroker,
  type TaskBrowserHost,
  browserGoalUrls,
  browserTaskApprovalText,
  browserTaskOrigins,
  createTaskBrowserBroker,
  hasUserinfo,
  sameSites,
  parseTaskBrowserRequest,
  taskProfileDir,
} from "./task-browser.ts";
import { ISOLATION_WAIT_MS, isolationTaskDigest, readIsolationQuestion, taskMayRunUnisolated } from "./isolation-question.ts";
import { createWorkerCommandBroker, parseWorkerCommandRequest } from "./worker-command-broker.ts";
import { auditPackageInstructions } from "./application/package-instructions.ts";
import { type ConditionalInstructions, taskInstructions } from "./conditional-instructions.ts";
import { type ContextBundles, type ContextReader, reportContextBundle } from "./context-bundle.ts";
import { type AgentRequestDecision, type AgentRequests, createAgentRequests } from "./coding-agents/agent-requests.ts";
import { dispatchCodingAgent, grantCategory } from "./coding-agents/dispatch.ts";
import type { CodingAgentHost, RunningAgent } from "./coding-agents/run.ts";
import { touchesClarkData } from "./clark-data-folder.ts";
import { codingAgentOf, isCodingAgentTask } from "./coding-agents/task-scope.ts";
import { capabilityHeldUntil, exclusiveCapability } from "./task-turns.ts";
import { runWorkerProcess, type WorkerProcessResult } from "./worker-process.ts";
import { recordWorkerUsage } from "./worker-usage.ts";
import { bindWorkerEdit, type RunningEdit } from "./worker-edit.ts";
import type { WorkView } from "./work-supervisor.ts";

/**
 * The dispatch vertical slice.
 *
 * The conductor decides a task is ready to run and hands it here through `ConductorDeps.runTask`.
 * This is the thing that was missing: a worker actually loading the capability and doing the work,
 * rather than the task sitting in `dispatched` forever with nothing behind it.
 *
 * One run is: a lease on the capability so two runs of the same capability on this node cannot
 * stomp on each other, a worker process bounded by a deadline and an output ceiling, confinement of
 * the roots it may touch to what this node owns, and the resulting evidence settling the task
 * through the same state machine every other path uses — success only through verification.
 *
 * Concurrency is bounded. A node with `maxConcurrent` workers already running queues the rest rather
 * than fork-bombing itself the moment three tasks dispatch in the same second — and the queue is bounded
 * too, so a burst past it is refused in the conversation rather than held out of sight for ever. A task whose
 * capability another run has waits in the same queue, for `capabilityWaitMs` at most.
 */

/** A file a task's worker wrote: where, the SHA-256 (hex) of what it wrote, and its name in the folder it wrote it in. */
export interface TaskOutputFile {
  path: string;
  sha256: string;
  /** Relative to the root it was written under, with `/` between folders. */
  name: string;
}

/**
 * The files a worker reported writing that lie inside a folder the task was given to write, each named as it is in
 * that folder. One reported anywhere else is left out: the worker's report is not trusted to reach past the task's
 * folders, so nothing outside them is ever named, read or offered on from here.
 */
export function grantedOutputs(
  reported: readonly { path: string; sha256: string }[],
  roots: readonly string[],
): TaskOutputFile[] {
  return reported.flatMap((file) => {
    const name = outputName(file.path, roots);
    return name === undefined ? [] : [{ ...file, name }];
  });
}

/**
 * The name a written file has in the folder the task was given, so a person told about it recognises it without
 * learning where that folder is on this machine; nothing when no such folder holds it. Compared against each root as
 * given and as the filesystem resolves it, since the worker reports the resolved path.
 */
function outputName(path: string, roots: readonly string[]): string | undefined {
  for (const root of roots) {
    const candidates = [root];
    try {
      candidates.push(realpathSync.native(root));
    } catch {
      // A root that no longer resolves is compared as given.
    }
    for (const candidate of candidates) {
      const inside = relative(candidate, path);
      if (inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)) return inside.split(sep).join("/");
    }
  }
  return undefined;
}

/**
 * Whether the place a link led to is still one the peer was allowed. Told apart by what the file system says a folder
 * is; the allowed folder itself is not followed if it is a link, so replacing it with one gives nothing away. A folder
 * inside one the peer may write is left to that outer one, since the peer could have put a link on the way to it.
 */
function stillAllowed(real: TaskResource, allowance: Grant["resources"]): boolean {
  const wanted = real.kind === "repository" ? "write" : real.access;
  const identity = (path: string, stat: typeof statSync): string | undefined => {
    try {
      const { dev, ino } = stat(path, { bigint: true })!;
      return ino === 0n ? undefined : `${String(dev)}:${String(ino)}`;
    } catch {
      return undefined;
    }
  };
  const within: (string | undefined)[] = [];
  for (let at = real.path; ; at = dirname(at)) {
    within.push(identity(at, statSync));
    if (real.kind === "repository" || dirname(at) === at) break;
  }
  return allowance.some((allowed) => {
    if (allowed.kind !== real.kind || (wanted === "write" && allowed.access === "read")) return false;
    const replaceable = allowance.some((outer) => outer.access !== "read" && writtenBelow(outer.resourceId, allowed.resourceId));
    const id = replaceable ? undefined : identity(allowed.resourceId, lstatSync as typeof statSync);
    return id !== undefined && within.includes(id);
  });
}

/** Whether `path` is below `folder`, by how both are written. */
function writtenBelow(folder: string, path: string): boolean {
  const inside = relative(folder, path);
  return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
}

/**
 * Whether a link the peer could have made was followed on the way to its folder: the folder itself, or anything from the
 * outermost folder it was allowed that holds it. Links above that are how this machine lays out its disk (macOS's `/var`),
 * and are resolved on both sides before comparing.
 */
function followedWithin(named: string, real: string, allowance: Grant["resources"]): boolean {
  const path = resolve(named);
  const outermost = allowance
    .filter((entry) => writtenBelow(entry.resourceId, path))
    .reduce((top, entry) => (entry.resourceId.length < top.length ? entry.resourceId : top), path);
  const above = dirname(outermost);
  return real !== join(resolvedFolder(above), relative(above, path));
}

/** How long past its wall-clock budget a worker on a model may take before its process is ended as unfinished. */
const WORKER_PROCESS_GRACE_MS = 30_000;

/** The model a dispatched worker is started on, decided the moment it is about to start. */
export interface WorkerModelLaunch {
  model: { provider: string; id: string; thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" };
  /** How it was chosen: routed among the node's pool by the policy layer, or the model the node itself runs. */
  via: "routed" | "configured";
  /**
   * Why it is the node's own model when routing had a reason: no model in the pool may receive the task's data class,
   * or the route failed. Absent when the node routes nothing or the route simply chose this model.
   */
  fallback?: BackgroundFallback;
  /**
   * The provider's key, handed to the worker over its stdin and nowhere else. Absent when the node holds none of its
   * own, and the worker's model runtime reads its configuration directory instead.
   */
  credential?: string;
  /** Where the key came from, for the record. Never the key. */
  credentialSource: "environment" | "stored" | "model-config";
  /** The model runtime's configuration directory, when this node was given one. */
  agentDir?: string;
  /** The token ceiling for a task that set none of its own: the node's worker budget, not its per-turn one. */
  maxTokens?: number;
  /** The wall-clock ceiling for a task that set none of its own, from the same worker budget. */
  maxWallClockMs?: number;
  /**
   * Whether the model's catalogue states it can call tools. Absent when it states nothing, which is not "no": only a
   * stated `false` keeps a task that is done through a tool from starting.
   */
  toolCalls?: boolean;
}

/**
 * Where a dispatched worker's model comes from.
 *
 * `available` is asked when a turn decides whether to offer tools whose only point is a worker doing the work;
 * `launch` when a worker is about to start. A node with no model answers false and undefined, and a task it is given
 * is refused before its worker starts rather than run on a script that cannot do it.
 */
export interface WorkerModelSource {
  available(): boolean;
  /** Check local configuration only, without routing, prompting or claiming provider authentication. */
  configuredForAttempt?(launch?: WorkerModelLaunch): boolean;
  /**
   * `work.dataClass` is how sensitive the task's own request reads: routing prefers a model allowed to receive it, and
   * never refuses the work for it.
   */
  launch(work?: { dataClass?: DataClass }): Promise<WorkerModelLaunch | undefined>;
  /**
   * Whether the models a worker could be started on can call tools, as their catalogue states it: `false` only when
   * every one of them is stated not to, `true` only when every one is stated to, and `undefined` otherwise. Asked
   * before a task that is done through a tool is created, so a node that could only refuse it says so first.
   */
  toolCalls?(): Promise<boolean | undefined>;
}

export interface TaskDispatcherDeps {
  conductor: ConductorDeps;
  /** How the host asks GitHub whether a core-improvement pull request exists. Absent means the `gh` on this machine. */
  runGh?: RunGh;
  /** Runs `git` for the host's own publication of a coding agent's work on ClarkCant. */
  runGit?: RunGit;
  readmeImages?: ImageDraftHost;
  websiteProjects?: ProjectFinderDeps;
  /** Local project index for timers, explicit edits of a selected symbol, and work given to a coding agent. */
  scheduledProjects?: ProjectFinderDeps;
  /** The coding agents installed on this node. Absent means none is run here, and a task made for one is refused. */
  codingAgents?: CodingAgentHost;
  /**
   * The model a worker runs. Absent means the scripted adapter, which proves the wiring and settles every task as not
   * verified; a node wired for real (`bootstrap/runtime-bootstrap.ts`) always supplies it.
   */
  workerModel?: WorkerModelSource;
  /** The roots granted to the worker for this run, read fresh at dispatch time. */
  projectRoots: () => readonly string[];
  /**
   * Every folder this node owns — workspace roots, the node's own data directory, and the directory the
   * operator launched it from. `projectRoots` is checked against this set before a worker ever starts:
   * a root that is not owned is refused rather than handed to a child process, the same containment
   * rule the guarded command path applies. Kept separate from `projectRoots` so the two can disagree in
   * a test, which is the only way "refused" is distinguishable from "trivially true".
   */
  ownedRoots: () => readonly string[];
  /** This node's data folder, which work a peer handed over is never let into. */
  dataDir?: string;
  /**
   * The principal whose execution policy gates a dispatched task's effect.
   *
   * Optional, and its absence is deliberate rather than a default: a caller that does not supply it
   * gets the pre-existing behaviour (no gate here at all), which is what every test built before this
   * gate existed still exercises. A caller that wires this node for real (`bootstrap/runtime-bootstrap.ts`)
   * always supplies it, so the gate is live for every task this node actually dispatches to a user.
   */
  ownerPrincipalId?: () => string;
  /**
   * Shared retrieval for the task's worker: the remembered notes and earlier messages of the task's conversation that
   * match its goal, read by the worker on demand. Absent, or answering undefined, means the worker is given none — the
   * context planner is off, or this caller predates it. Read for `ownerPrincipalId`, and never without it.
   */
  contextBundles?: () => ContextBundles | undefined;
  /**
   * The data classes a model may be sent, from its profiles in the node's pool. The worker's retrieved context is
   * narrowed to the model it actually launched on. Absent means the default for an unlabelled profile.
   */
  allowedDataClasses?: (model: { provider: string; id: string }) => readonly DataClass[];
  /**
   * Project guidance for the folders a task is given (#433), stated once in its brief. Absent, or answering undefined,
   * means none: the switch is off, or this caller predates it.
   */
  conditionalInstructions?: () => ConditionalInstructions | undefined;
  /**
   * Reported once a run settles, so the conversation can say what happened without the caller asking.
   *
   * `outputs` are the files a worker that finished wrote, still where it wrote them: this is called before a task's
   * worktree is taken away, and anything that reads them has to do so before it returns.
   */
  onSettled: (input: {
    taskId: string;
    conversationId: string;
    outcome: "succeeded" | "failed" | "uncertain" | "cancelled";
    /** What the task records and a peer that handed it over is sent: the run's words, or the host's in English. */
    message: string;
    /** Present when `message` is the host's own words, so the owner can be told it in their language. */
    reason?: TaskSettledReason;
    /** Whether a worker was started for it; false for a task refused before one existed. Absent means it was. */
    ran?: boolean;
    outputs?: readonly TaskOutputFile[];
    /** The separate checkout of a verified local README edit, for its host reply only. */
    draftLocation?: Pick<ManagedWorktree, "path" | "branch">;
  }) => void;
  /**
   * Reported when the gate parks a dispatched run waiting for approval, instead of settling it.
   *
   * Deliberately not folded into `onSettled`: the task has not reached any of `onSettled`'s four
   * outcomes yet (it is parked in `waiting_approval`, honestly, not failed), and reusing the same
   * `worker:<taskId>` dedup key a caller typically keys its notice on would silently swallow the
   * real settlement notice this run eventually produces once the approval is decided.
   */
  onWaitingApproval?: (input: {
    taskId: string;
    conversationId: string;
    approvalId: string;
    message: string;
    /**
     * Only the effect waiting for a decision, without what the owner is told about deciding it. In Vietnamese whatever
     * the owner's language: it is what a peer that handed the task over is told, and that peer's owner's language is
     * not known here.
     */
    effect: string;
  }) => void;
  /**
   * Told when a task has to wait because another run has the capability it needs, and again when its turn came. Not told
   * of a wait for a free worker, which is short and says nothing the work list does not.
   */
  onTurn?: (input: { taskId: string; conversationId: string; capabilityRef: string; state: "waiting" | "started" }) => void;
  at?: () => Instant;
  /** Injected so a test can substitute a fake worker without spawning a real process. */
  runWorker?: (options: Parameters<typeof runWorkerProcess>[0]) => Promise<WorkerProcessResult>;
  maxConcurrent?: number;
  /** How many tasks may wait for a worker. Past this a task is failed with a reason rather than queued. */
  maxQueued?: number;
  /** How long a task waits for a capability another run has. Past this it is failed with a reason and may be retried. */
  capabilityWaitMs?: number;
  /** Told after a run has ended and tidied up, which is when a task that waits for its turn may start. */
  onRunEnded?: () => void;
  /** Where worker processes are written down, so a later boot can find one this process left behind. */
  journal?: {
    taskQueued(entry: { workId: string; conversationId: string; title: string }): void;
    taskStarted(entry: { workId: string; conversationId: string; title: string; pid?: number; procStartTime?: string }): void;
    taskEnded(workId: string, state: "done" | "failed" | "stopped"): void;
  };
  /** Ceiling passed to the worker process. Defaults to `runWorkerProcess`'s own default. */
  timeoutMs?: number;
  /** How long a lease on a capability is held before it is reclaimable. */
  leaseTtlMs?: number;
  /** The person's guardrails, asked before a worker starts for an effect they cover. */
  guard?: OperationGuard;
  /**
   * Where the node keeps the worktrees it makes for tasks that change a repository, under its own data directory.
   * Absent means this node makes none, and a task that names a repository is refused rather than run in place.
   */
  worktreesDir?: () => string;
  /**
   * The command path's dependencies, when a worker may ask the host to run commands. Absent means the worker is given
   * no way to run one. Read at dispatch, like everything else here, so the policy in force is the one that decides.
   */
  commandDeps?: () => CommandToolDeps | undefined;
  /**
   * The managed browser, for a task dispatched to the browser capability. Absent means this node gives no task a
   * browser, and such a task is refused before its worker starts. The worker never drives it: its `use_browser` requests
   * come back over its channel and are answered by a broker built here for the run, which writes each consequential
   * click into the task's effect ledger.
   */
  browser?: () => TaskBrowserHost | undefined;
  /** How a routine with no folder calls the capabilities it was given. Absent, such a task is refused. */
  capabilities?: () => CapabilityInvokeDeps;
  /**
   * Reported when a finished task's worktree could not be taken away, which is what happens when it holds changes
   * nobody committed: those exist nowhere else, so they are kept and the person is told where.
   */
  onWorktreeKept?: (input: { taskId: string; conversationId: string; path: string; branch: string }) => void;
  /** Told when a task's effect outside the node was handed off, and when its outcome was written down. */
  onTaskEffect?: (taskId: string) => void;
  /**
   * The files that came with a task another node handed over, put where its worker finds them. `writable` are the places
   * the task may change, the first of them where a file meant for the project goes; `checkouts` are those of them that
   * are the task's own worktrees. Answers nothing for a task that came with none.
   */
  taskInputs?: (input: { taskId: string; writable: readonly string[]; checkouts: readonly string[] }) => PlacedInputs | undefined;
}

/** Where a task's files were put: `read` to be added to what its worker reads, and `note` to say where they are. */
export type PlacedInputs =
  | { ok: true; read: readonly string[]; note: string; release: () => void }
  | { ok: false; detail: string; file?: string; why?: InputProblem };

/** What a run may touch, decided from the task before a worker exists. */
type RootPlan =
  | { ok: true; read: string[]; write: string[]; repositories: string[]; scoped: boolean;
      /** For a standing run: where each named repository was found to lead. */
      checkedRepositories?: ReadonlyMap<string, string>;
      /** The folders of a standing or delegated run, to be followed again while it goes on. */
      held?: HeldFolder[] }
  | { ok: false; refusal: DispatchRefusal };

/** How often, and for how long after the run, the pull request of work on ClarkCant is followed. */
const FOLLOW_EVERY_MS = 10 * 60_000;
const FOLLOWED_FOR_MS = 14 * 86_400_000;

export interface TaskDispatcher {
  /** Evaluate a local scheduled project before consuming its pending run. */
  /** Whether starting this task will wait for the person's approval, by the same policy question dispatch asks. */
  asksBeforeRunning?: (input: { taskId: string; capabilityRef: string; executionNodeId: string }) => boolean;
  scheduledProjectWait?: (task: TaskRecord, resume?: () => void) => ScheduledWait | "checking" | undefined;
  /**
   * Whether the built-in worker may be tried for a routine: a worker loaded the pack on this node and there is a model
   * to work it. Not a claim that it is authorized; each run is still held to its folders, effects, capabilities and the
   * execution policy.
   */
  builtInWorkerReady?: (capabilityRef: string) => boolean;
  /**
   * Queue one task for execution, honouring the concurrency cap. Never throws: failures settle the task
   * instead. Returns whether the task was actually queued - `false` when this node refused it outright
   * (closing, or already at its queue limit), which a caller must not report as accepted.
   */
  dispatch(input: {
    taskId: string;
    capabilityRef: string;
    executionNodeId: string;
    authorizedByApprovalId?: string;
  }): boolean;
  /**
   * Stops running tasks, including work performed by the host, and fails anything still queued with a reason.
   * Returns the number of running tasks reached, counting each task once.
   */
  stopAll(): number;
  /** How the host reaches GitHub for work on ClarkCant: the person's own `gh` sign-in or token. */
  githubAccess?(): { env: Record<string, string>; gh?: RunGh; git?: RunGit };
  /** Push the reviewed commit the owner approved on its card, and open the draft pull request. */
  publishApproved(payload: PublishPayload): Promise<MessageBlock[]>;
  /** The owner said no: written down, and the work stays where it is. */
  refusePublication(payload: PublishPayload): MessageBlock[];
  /**
   * Stop one task's worker, or take it out of the queue. Answers whether there was one to stop. A task admitted whose
   * worker has not started yet is marked, so the worker is stopped the moment it exists rather than left to run.
   */
  stop(taskId: string): boolean;
  /** Whether this dispatcher holds the task, queued or admitted: its stop is then this dispatcher's to confirm. */
  holds(taskId: string): boolean;
  /**
   * Whether a run of the task has yet to report: queued, or admitted and its settlement not written yet. Narrower than
   * `holds`, which stays true while the dispatcher tidies up after the report (taking worktrees away): a person's answer
   * to one of the task's effects is left to the run's report only while that report is still to come.
   */
  reportPending(taskId: string): boolean;
  /**
   * Whether a task for this capability could start now. One that could not would wait in the queue, which a restart
   * loses; a task that has already waited for a person is held back where its wait is written down instead.
   */
  ready?(capabilityRef: string): boolean;
  /** Running and queued tasks, as the node's work list shows them. */
  work(): WorkView[];
  /** Live Pi sessions editing a single host-selected file. No history or task restart. */
  runningEdits?(conversationId: string): readonly RunningEdit[];
  /** Coding agents working for this conversation now, each reachable only through its own run. */
  runningAgents?(conversationId: string): readonly RunningAgent[];
  /**
   * The last line an agent at work on this task wrote, for a screen to quote beside its name. It is that agent's text:
   * kept out of `work()`, so that nothing a model reads or a voice says takes it for the node's own.
   */
  agentWords?(taskId: string): { agent: string; words: string } | undefined;
  /** The owner's answer to something a running agent asked. Undefined when the approval is not such a question. */
  decideAgentRequest?(input: Parameters<AgentRequests["decide"]>[0]): AgentRequestDecision | undefined;
  runningCount(): number;
  queuedCount(): number;
  /** Whether a task handed to this node now would start at once rather than wait behind another. */
  hasFreeWorker(): boolean;
  /** Whether a task handed to this node now would be kept, to start or to wait its turn, rather than refused. */
  takesOneMore(): boolean;
  /**
   * Whether a task this dispatcher runs is worked by a model. False on a node with none, and for the scripted adapter:
   * a tool whose whole point is a dispatched worker doing real work is offered only when this is true.
   */
  workersRunAModel(): boolean;
  /**
   * Whether the models this dispatcher's workers could run on can call tools (see `WorkerModelSource.toolCalls`).
   * `undefined` when nothing states it, including when the answer could not be read: unknown never refuses anything.
   */
  workersCallTools(): Promise<boolean | undefined>;
  /** Ask GitHub about recent work on ClarkCant and record what is new. Runs on a timer; callable for tests. */
  followPullRequests(): Promise<void>;
  /** Refuse every dispatch from now on. Called once, when the node starts to close. */
  close(): void;
  /** SIGKILL every worker's group now, without the grace: for a node that exits before the grace runs out. */
  killAllNow(): void;
  /**
   * Wait, at most `timeoutMs`, until every run this dispatcher admitted has finished tidying up (browser closed, lease
   * released, worktrees taken away) and every refusal it started has been written. Answers whether it got there in time.
   * Stops nothing itself: the node stops the runs first, then waits for this before it closes the database.
   */
  drain(timeoutMs: number): Promise<boolean>;
}

export interface QueuedRun {
  taskId: string;
  capabilityRef: string;
  executionNodeId: string;
  /**
   * The approval a caller already decided for this exact digest, carried with the one re-dispatch it
   * unblocks. Set only by `decideTaskApprovalForNode` on a grant. It lets the gate below accept that one
   * decision without re-checking its deadline - the person decided this moments ago, and the queue is what
   * stands between the decision and the run it authorized, not a second waiting period - while still going
   * through every other check the gate applies, deny included.
   */
  authorizedByApprovalId?: string;
}

const taskEffectDigest = (taskId: string, capabilityRef: string): string => `sha256:task-effect:${taskId}:${capabilityRef}`;

/** What the policy says about starting a task's worker. `intent` is whose the task carries out, from why it was created. */
function dispatchPolicy(
  policy: ExecutionPolicyConfig, category: EffectCategory, operationDigest: string, scheduled: boolean,
  intent: ReturnType<typeof executionIntentOf>,
): PolicyDecision {
  return scheduled
    ? decideScheduledEdit(policy, operationDigest)
    : decideExecution({ policy, action: { kind: "effect", category, operationDigest }, intent });
}

/** A missing route or an unreadable capability must never turn this edit into an unscoped worker run. */
function readyForSymbolEdit(deps: TaskDispatcherDeps, task: TaskRecord, launch?: WorkerModelLaunch): boolean {
  try {
    const { conductor, scheduledProjects: projects, workerModel } = deps;
    const owner = deps.ownerPrincipalId?.();
    const edit = task.origin?.kind === "interactive" ? task.origin.symbolEdit : undefined;
    if (!owner || !projects || projects.nodeId !== conductor.nodeId || projects.db !== conductor.db ||
        !deps.worktreesDir || !deps.allowedDataClasses || launch?.toolCalls === false ||
        task.state !== "running" || task.activeRunId !== undefined || !edit ||
        !validSymbolEdit(conductor, projects, owner, task) || !verifyProject(projects, edit.pinnedBranch.projectId).ok) return false;
    const ref = CONTROLLED_CODE_TASK.ref;
    const runner = getCapability(conductor, ref, conductor.nodeId);
    return runner?.ref === ref && runner.executionNodeId === conductor.nodeId && runner.providedBy === undefined &&
      runner.effectCategory === "local-write" && runner.readiness.installed === true && runner.readiness.loaded === true &&
      Boolean(runner.readiness.lastProbeAt) && workerModel?.configuredForAttempt?.(launch) === true;
  } catch {
    return false;
  }
}

/** A command a worker asked for that this machine cannot isolate. */
interface UnisolatedCommand {
  command: string;
  cwd: string;
  category: EffectCategory;
}

const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_MAX_QUEUED = 10;
const DEFAULT_LEASE_TTL_MS = 15 * 60_000;
/** Longer than any one worker's budget, so a task gives up its turn only behind several others or a run that hangs. */
const DEFAULT_CAPABILITY_WAIT_MS = 60 * 60_000;
const DEFAULT_APPROVAL_TTL_MS = 10 * 60_000;
/** A publication waits longer: the run that made it is over, and nothing is held up meanwhile. */
const PUBLISH_APPROVAL_TTL_MS = 24 * 60 * 60_000;

/** Told to a worker that starts again after the person answered, which knows nothing of the run that asked. */
const AFTER_ISOLATION_ANSWER =
  "An earlier run of this task stopped to ask the owner whether its commands may run, and they said yes. What it had already changed is still in the folder: look at that first and go on from there.";

/**
 * What a task needs approval for, in words a person reads rather than an internal reference, in `locale`.
 *
 * Never a capability ref, an approval id or a digest - those stay in the approval's own structured fields
 * (`taskId`, `operationDigest`) for the inbox and `read_inbox` to carry, not in the sentence a person or the
 * expiry sweep shows about it. A capability's own summary is its author's words and is used as written.
 */
function describeCapabilityEffect(descriptor: CapabilityDescriptor, locale: AppIntentLocale): string {
  const summary = descriptor.summary.trim();
  if (summary.length > 0) return summary;
  return hostText(locale).approvals.categoryEffect(descriptor.effectCategory);
}

/**
 * Whether a grant already covers this exact operation, so the gate may execute instead of asking again.
 *
 * Checked only when the policy itself said `ask` - this never overrides a `deny` (the caller checks that
 * first) and never widens what a grant was for (`operationDigest` is matched exactly, same as
 * `approvalAuthorizes` always required). Two sources, in order: the approval this specific queued job was
 * authorized with, accepted once without re-checking its own deadline; failing that, any other granted
 * approval for the same digest that is still within its deadline.
 */
function authorizingGrant(
  db: Database,
  coordination: CoordinationDeps,
  job: Pick<QueuedRun, "taskId" | "authorizedByApprovalId">,
  operationDigest: string,
): boolean {
  const task = getTask(db, job.taskId);
  if (task === undefined) return false;
  if (job.authorizedByApprovalId !== undefined) {
    if (!approvalStillMeant(db, job.authorizedByApprovalId, task)) return false;
    const carried = oneRow<{ decision: string; operation_digest: string }>(
      db,
      `SELECT decision, operation_digest FROM approvals WHERE approval_id = ? AND task_id = ?`,
      job.authorizedByApprovalId,
      job.taskId,
    );
    if (carried?.decision === "granted" && carried.operation_digest === operationDigest) return true;
    // Parked by its own run, which this gate had let through: what the person granted then still stands, however long
    // they took to answer whether its commands may run without isolation.
    if (carried?.decision === "granted" && readIsolationQuestion(carried.operation_digest) !== undefined) {
      return oneRow(
        db,
        `SELECT 1 FROM approvals WHERE task_id = ? AND operation_digest = ? AND decision = 'granted' LIMIT 1`,
        job.taskId,
        operationDigest,
      ) !== undefined;
    }
  }

  const priorGrant = oneRow<{ approval_id: string }>(
    db,
    `SELECT approval_id FROM approvals WHERE task_id = ? AND operation_digest = ? AND decision = 'granted'
       ORDER BY decided_at DESC LIMIT 1`,
    job.taskId,
    operationDigest,
  );
  if (priorGrant === undefined || !approvalStillMeant(db, priorGrant.approval_id, task)) return false;
  return approvalAuthorizes(coordination, priorGrant.approval_id as ApprovalId, operationDigest).authorized;
}

/**
 * `runDispatchedTask` only knows five evidence kinds. A worker tool can prove things this narrower
 * set does not name — a screenshot, a log excerpt — and those are still real evidence, so they are
 * folded into the closest of the five rather than dropped; `absent` narrows to the same bucket the
 * task-service uses for "nothing was demonstrated".
 */
function narrowEvidenceKind(
  kind: string,
): "exit-status" | "file-diff" | "api-receipt" | "read-after-write" | "test-output" {
  switch (kind) {
    case "file-diff":
    case "api-receipt":
    case "read-after-write":
    case "test-output":
      return kind;
    default:
      return "exit-status";
  }
}

/**
 * The one piece of a run's evidence that settles its task.
 *
 * `runDispatchedTask` carries a single piece, and which one is not a detail: a worker that edited a file, ran the tests
 * and saw them fail has a verified edit first and the failure after it, and reporting the first would call that run
 * done. So anything short of verified wins — a failed command, a refusal, a run stopped by its budget — and the first
 * of those is what the person is told. A run with nothing but verified steps is reported by its last one, which is
 * where it ended up: the pull request it opened rather than the file it read on the way. Every piece is still on the
 * run record for anyone reading it back.
 */
export function settlingEvidence<T extends { verdict: string }>(evidence: readonly T[]): T | undefined {
  return evidence.find((piece) => piece.verdict !== "verified") ?? evidence.at(-1);
}

/** Host-only lookup. The revision is the one admitted to the worker, before settlement advanced the task. */
export async function readTaskDiff(
  deps: Pick<TaskDispatcherDeps, "conductor" | "ownedRoots" | "worktreesDir">,
  input: { taskId: string; runId: string; taskRevision: number; repoPath: string },
): Promise<ManagedDiffStatus> {
  const { db, nodeId, now } = deps.conductor;
  const task = getTask(db, input.taskId);
  if (!deps.worktreesDir || task?.executionNodeId !== nodeId
    || !task.resources?.some((resource) => resource.kind === "repository" && resource.path === input.repoPath)
    || containingRoot(ownedResources(deps.ownedRoots()), input.repoPath) === undefined) {
    return { status: "unavailable" };
  }
  const row = oneRow<{ document: string }>(
    db, "SELECT document FROM runs WHERE task_id = ? AND run_id = ? AND task_revision = ?",
    input.taskId, input.runId, input.taskRevision,
  );
  if (!row) return { status: "unavailable" };
  const record = runRecordSchema.safeParse(parseJson(row.document, "runs.document"));
  if (!record.success || record.data.executionNodeId !== nodeId) return { status: "unavailable" };
  const { taskId, runId, taskRevision, repoPath } = input;
  const selectedFile = task.origin?.kind === "interactive" ? task.origin.symbolEdit?.path : undefined;
  const checkoutTaskId = codingAgentOf(task)?.continues?.checkoutTaskId;
  return checkManagedDiff(record.data, {
    taskId, runId, taskRevision, repoPath, worktreesDir: deps.worktreesDir(),
    ...(selectedFile === undefined ? {} : { selectedFile }),
    ...(checkoutTaskId === undefined ? {} : { checkoutTaskId }),
  }, now);
}

/**
 * Build the dispatcher for one node.
 *
 * A closure rather than a class, matching every other seam in this app: the state it owns — the
 * queue and the live children — has no reason to be reachable from outside the functions below.
 */
/**
 * Ask a task to stop, and stop the worker this node runs for it.
 *
 * The one stop for a person on this node and for the peer that handed the task over. A task this dispatcher holds is
 * not confirmed stopped here: its worker is ended, and the run's own settle confirms the stop or says what it finished.
 */
export function stopTask(coordination: TaskServiceDeps, dispatcher: TaskDispatcher | undefined, taskId: string): CancelTaskResult {
  const held = dispatcher?.holds(taskId) === true;
  const outcome = cancelTask(coordination, taskId, { executingHere: held });
  if (outcome.ok && outcome.changed && held) dispatcher?.stop(taskId);
  return outcome;
}

export function createTaskDispatcher(deps: TaskDispatcherDeps): TaskDispatcher {
  const at = deps.at ?? ((): Instant => new Date().toISOString() as Instant);
  const maxConcurrent = deps.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const maxQueued = deps.maxQueued ?? DEFAULT_MAX_QUEUED;
  const leaseTtlMs = deps.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const heartbeats = new Map<string, ReturnType<typeof setInterval>>();
  const runWorker = deps.runWorker ?? runWorkerProcess;

  const capabilityWaitMs = deps.capabilityWaitMs ?? DEFAULT_CAPABILITY_WAIT_MS;

  interface Waiting extends QueuedRun {
    queuedAt: string;
    /** The capability it has to itself once it runs (`exclusiveCapability`). */
    exclusive: string | undefined;
    /** Set once it was found waiting for that capability: when it gives up, and whether anybody was told. */
    turn?: { giveUp: NodeJS.Timeout; told: boolean };
    /** Whether it is written down as waiting, so a boot after a crash knows that nothing of it ran. */
    noted?: true;
  }
  const queue: Waiting[] = [];
  /** Looks at the queue again when a hold nobody here will release runs out. */
  let wake: NodeJS.Timeout | undefined;
  const liveChildren = new Map<string, { taskId: string; child: ChildProcess; edit?: RunningEdit; agent?: RunningAgent }>();
  const coordination = (): CoordinationDeps =>
    ({ db: deps.conductor.db, nodeId: deps.conductor.nodeId, now: at, newId: deps.conductor.newId });
  const agentRequests = createAgentRequests({
    coordination,
    ownerPrincipalId: () => deps.ownerPrincipalId?.(),
    locale: () => preferredAppIntentLocale(deps.conductor, deps.ownerPrincipalId?.() ?? ""),
    onWaiting: (input) => deps.onWaitingApproval?.({ ...input, effect: input.message }),
  });
  /** The browser each running browser task was given, so a stop refuses its next action as it ends its worker. */
  const browsers = new Map<string, TaskBrowserBroker>();
  /** Everything a stop ends besides the worker: the commands it asked for, and its browser. */
  const stopEffectsOf = (taskId: string): void => {
    stopCommandsForTask(taskId);
    browsers.get(taskId)?.stop();
  };
  /**
   * What the model a worker launched on may be sent: its profiles' ceiling, else the default for an unlabelled profile.
   * A pool that cannot be read narrows to `public`, the same answer a conversation's turn gives, and says so (`read:
   * false`), so a refusal names the unread ceiling rather than one the model has.
   */
  const ceilingFor = (launch: WorkerModelLaunch | undefined): { allowed: readonly DataClass[]; read: boolean } => {
    if (launch === undefined || deps.allowedDataClasses === undefined) return { allowed: DEFAULT_ALLOWED_DATA_CLASSES, read: true };
    try {
      return { allowed: deps.allowedDataClasses(launch.model), read: true };
    } catch {
      return { allowed: ["public"], read: false };
    }
  };
  const allowedFor = (launch: WorkerModelLaunch | undefined): readonly DataClass[] => ceilingFor(launch).allowed;
  /**
   * The retrieved context a task's worker may read, or undefined when there is none to give it.
   *
   * Only work a person asked for in the conversation gets it — the same line `planRoots` draws for folders. A task a
   * peer delegated, an automation started or a signal raised carries a goal someone else wrote, and the owner's notes and
   * conversation are not part of what that grant covers.
   */
  const taskContext = async (
    task: NonNullable<ReturnType<typeof getTask>>,
    launch: WorkerModelLaunch | undefined,
  ): Promise<ContextReader | undefined> => {
    if (task.origin !== undefined && task.origin.kind !== "interactive") return undefined;
    const { conversationId, goal } = task;
    try {
      const bundles = deps.contextBundles?.();
      const principalId = deps.ownerPrincipalId?.();
      if (bundles === undefined || principalId === undefined) return undefined;
      const bundle = await bundles.bundleFor({ principalId, conversationId, query: goal });
      reportContextBundle({ conversationId, purpose: "task", bundle, stats: bundles.stats() });
      const reader = bundles.reader(bundle, principalId, allowedFor(launch));
      return reader.items > 0 ? reader : undefined;
    } catch {
      return undefined;
    }
  };
  /*
   * The project guidance that applies to a task, from the folders its plan grants: the repositories it works on in a
   * worktree count as written, since the worktree is that repository's own tree. Checked against the model the worker
   * launched on, like its retrieved context. A failure is a task without guidance, never a task that fails.
   */
  const instructionsFor = (
    plan: { read: readonly string[]; write: readonly string[]; repositories: readonly string[]; scoped: boolean },
    capability: string,
    launch: WorkerModelLaunch | undefined,
    taskId: string,
  ): string => {
    try {
      const instructions = deps.conditionalInstructions?.();
      if (instructions === undefined) return "";
      const write = [...(plan.scoped ? plan.write : plan.read), ...plan.repositories];
      const principalId = deps.ownerPrincipalId?.();
      return taskInstructions(instructions, {
        read: [...plan.read, ...plan.repositories],
        write,
        capability,
        allowed: allowedFor(launch),
        // A package's snippets in a task's brief are audited by package id and version, as in a conversation.
        ...(principalId === undefined
          ? {}
          : {
              onPackages: (outcomes) => {
                auditPackageInstructions(
                  { db: deps.conductor.db, nodeId: deps.conductor.nodeId, principalId, newId: deps.conductor.newId, now: at },
                  outcomes,
                  `task ${taskId}`,
                );
              },
            }),
      });
    } catch {
      return "";
    }
  };
  let closing = false;
  /** Admitted runs, including host drafts that never spawn a worker. */
  const active = new Map<string, { startedAt: string; capabilityRef: string; exclusive: string | undefined; capture: AbortController; hostRun: boolean }>();
  /** Tasks a person stopped, so the report says "stopped" rather than a worker failure nobody caused. */
  const stopping = new Set<string>();
  /** Admitted tasks whose run has reported: the settlement is written, though the run may still be tidying up. */
  const reported = new Set<string>();
  let running = 0;
  /**
   * Everything this dispatcher still has writing to storage: admitted runs until their tidying up is done, and the
   * refusals it reports on its own. What `drain` waits for before the node closes the database under them.
   */
  const inFlight = new Set<Promise<void>>();
  const track = (work: Promise<void>): Promise<void> => {
    const tracked = work.finally(() => inFlight.delete(tracked));
    inFlight.add(tracked);
    return tracked;
  };

  // Route with the same data ceiling as dispatch. Keep credentials only for the synchronous
  // recheck and handoff, never in a saved run or a queue waiting for another worker.
  const routing = new Set<string>();
  let selected: { taskId: string; launch?: WorkerModelLaunch; wait?: ScheduledWait } | undefined;
  const localWait = (task: TaskRecord, resume?: () => void): ScheduledWait | "checking" | undefined => {
    const route = selected?.taskId === task.taskId ? selected : undefined;
    const wait = scheduledProjectWait(deps, task, "pending", route?.launch);
    // Whether the model configuration holds the key is known only by asking for a route, so one is asked for first.
    const askRoute = wait === "model" && !route && resume !== undefined && deps.workerModel?.available() === true;
    if (wait && !askRoute) return wait === "model" && route && !route.launch ? route.wait : wait;
    if (closing || running >= maxConcurrent) return "busy";
    if (route) return route.wait;
    if (resume && !routing.has(task.taskId)) {
      routing.add(task.taskId);
      const check = async () => {
        let launch: WorkerModelLaunch | undefined;
        let wait: ScheduledWait = "model";
        try {
          launch = await deps.workerModel?.launch({ dataClass: dataClassOfText(task.goal) });
        } catch (cause) {
          if (isDataClassUnavailable(cause)) wait = "policy";
        }
        if (closing || !deps.conductor.db.isOpen) return;
        selected = { taskId: task.taskId, ...(launch ? { launch } : { wait }) };
        try {
          resume();
        } finally {
          selected = undefined;
        }
      };
      void track(check().catch(() => {
        // Leave an unacknowledged run pending. Never log credentials or the task's private instructions.
        process.stderr.write("automation: could not recheck the scheduled project route\n");
      }).finally(() => routing.delete(task.taskId)));
    }
    return "checking";
  };

  const journal = (write: (journal: NonNullable<TaskDispatcherDeps["journal"]>) => void): void => {
    if (deps.journal === undefined) return;
    try {
      write(deps.journal);
    } catch {
      // A journal that cannot write does not stop the task; it only means a later boot cannot report it.
    }
  };

  /**
   * Fail a task whose run produced nothing to accept, through the same state machine a finished run goes through.
   * `ran` says whether a worker was started for it: most refusals come before one exists, and those say so.
   */
  const refuse = async (job: QueuedRun, reason: DispatchRefusal, ran = false): Promise<void> => {
    const refusal = dispatchRefusalMessage(reason);
    let outcome: Parameters<typeof settle>[1];
    try {
      ({ outcome } = await runDispatchedTask(deps.conductor, {
        taskId: job.taskId,
        collectEvidence: async () => ({ kind: "exit-status", summary: refusal, verified: false }),
      }));
    } catch (cause) {
      // The settlement could not be written: the task is still ended, or it would read as running with no worker.
      process.stderr.write(`tasks: could not record how ${job.taskId} ended (${cause instanceof Error ? cause.message : String(cause)})\n`);
      let state: ReturnType<typeof abandonRun>;
      try {
        state = abandonRun(deps.conductor, job.taskId);
      } catch {
        // Storage cannot be written at all: the next boot ends the task, and this run is reported as uncertain.
      }
      outcome = state === "succeeded" || state === "failed" || state === "cancelled" ? state : "uncertain";
    }
    try {
      settle(job, outcome, refusal, ran, undefined, reason);
    } catch (cause) {
      // Callers do not wait on a refusal, so a report that cannot be made must not go unhandled.
      process.stderr.write(`tasks: could not report how ${job.taskId} ended (${cause instanceof Error ? cause.message : String(cause)})\n`);
    }
  };

  const heldHere = (job: Waiting): boolean => [...active.values()].some((run) => run.exclusive === job.exclusive);
  /** Whether the capability a queued run needs is in use, so it has to wait even with a worker free. */
  const waitsItsTurn = (job: Waiting): boolean =>
    job.exclusive !== undefined && (heldHere(job) || capabilityHeldUntil(deps.conductor.db, job, at()) !== undefined);

  /** Take a run out of the queue, to start it or to end its wait. */
  const leaveQueue = (job: Waiting): void => {
    const index = queue.indexOf(job);
    if (index >= 0) queue.splice(index, 1);
    if (job.turn !== undefined) clearTimeout(job.turn.giveUp);
    if (job.noted) journal((j) => { j.taskEnded(job.taskId, "stopped"); });
  };

  const tellTurn = (job: Waiting, state: "waiting" | "started"): void => {
    const conversationId = getTask(deps.conductor.db, job.taskId)?.conversationId;
    if (conversationId === undefined) return;
    try {
      deps.onTurn?.({ taskId: job.taskId, conversationId, capabilityRef: job.capabilityRef, state });
    } catch (cause) {
      // The wait is in the work list either way; a line that could not be written does not cost the task its turn.
      process.stderr.write(`tasks: could not say that a task waits its turn (${cause instanceof Error ? cause.message : String(cause)})\n`);
    }
  };

  /** Bound every wait for a capability, say it once, and look again when a hold left by an earlier process runs out. */
  const watchTurns = (): void => {
    clearTimeout(wake);
    wake = undefined;
    let looksAgainAt = Number.POSITIVE_INFINITY;
    for (const job of queue) {
      if (!waitsItsTurn(job)) continue;
      if (!heldHere(job)) looksAgainAt = Math.min(looksAgainAt, Date.parse(capabilityHeldUntil(deps.conductor.db, job, at()) ?? at()));
      if (job.turn !== undefined) continue;
      const giveUp = setTimeout(() => {
        if (!queue.includes(job) || !deps.conductor.db.isOpen) return;
        leaveQueue(job);
        void track(refuse(job, { code: "capability-busy", capabilityRef: job.capabilityRef, waitedMs: capabilityWaitMs }));
      }, capabilityWaitMs);
      giveUp.unref?.();
      const turn = { giveUp, told: false };
      job.turn = turn;
      // Said after whoever handed the task over is done with it, and only when it still waits then.
      setImmediate(() => {
        if (closing || !queue.includes(job) || !deps.conductor.db.isOpen) return;
        turn.told = true;
        tellTurn(job, "waiting");
      });
    }
    if (looksAgainAt === Number.POSITIVE_INFINITY) return;
    wake = setTimeout(() => { if (deps.conductor.db.isOpen) pump(); }, Math.max(0, looksAgainAt - Date.parse(at())) + 1);
    wake.unref?.();
  };

  const pump = (): void => {
    // A run that outlasted the node's shutdown ends with storage closed: nothing is started for it then.
    if (!deps.conductor.db.isOpen) return;
    while (running < maxConcurrent) {
      // The first that can go: one waiting for a capability does not hold back what needs another.
      const next = queue.find((job) => !waitsItsTurn(job));
      if (next === undefined) break;
      leaveQueue(next);
      if (next.turn?.told === true) tellTurn(next, "started");
      running += 1;
      // The next queued run is tracked before this one stops being: `drain` never sees a gap between them.
      void track(
        // A throw nothing inside the run caught still ends the task.
        runOne(next).catch(async (cause: unknown) => {
          if (!deps.conductor.db.isOpen) return;
          await refuse(next, { code: "worker-failed", detail: cause instanceof Error ? cause.message : String(cause) });
        }).finally(() => {
          running -= 1;
          pump();
          if (!closing) deps.onRunEnded?.();
        }),
      );
    }
    watchTurns();
  };

  async function runOne(job: Waiting): Promise<void> {
    const task = getTask(deps.conductor.db, job.taskId);
    if (task === undefined || isTerminal(task.state)) return;
    // Asked to stop while it waited for a slot: it never gets a worker, and the stop is confirmed by the refusal.
    if (task.state === "cancel_requested") {
      await refuse(job, { code: "stopped-before-start" });
      return;
    }
    // Every run passes here, whoever asked for it: a timer, a signal, a peer, an approval or a sentence.
    if (emergencyStopActive(coordination()).active) {
      await refuse(job, { code: "emergency-stopped" });
      return;
    }
    reported.delete(job.taskId);
    const capture = new AbortController();
    const hostRun = task.origin?.kind === "interactive" && Boolean(task.origin.readmeImages || task.origin.readmeUndo || task.origin.websiteCapture);
    active.set(job.taskId, { startedAt: at(), capabilityRef: job.capabilityRef, exclusive: job.exclusive, capture, hostRun });
    try {
      // Never the ordinary worker, even when what makes it an agent's task is damaged: that is refused there.
      await (isCodingAgentTask(task) ? runCodingAgent : runAdmitted)(job, task, capture.signal);
    } finally {
      // Whatever path the run ended by, nothing goes on renewing its lease.
      clearInterval(heartbeats.get(job.taskId));
      heartbeats.delete(job.taskId);
      active.delete(job.taskId);
      reported.delete(job.taskId);
      stopping.delete(job.taskId);
    }
  }

  function runCodingAgent(job: QueuedRun, task: TaskRecord, stopped: AbortSignal): Promise<void> {
    return dispatchCodingAgent({
      deps, requests: agentRequests, refuse, journal,
      grantFor: (queued, digest) => {
        if (!authorizingGrant(deps.conductor.db, coordination(), queued, digest)) return undefined;
        const category = grantCategory(deps.conductor.db, queued.taskId, digest);
        return category && { category };
      },
      settle: (queued, outcome, message, ran, reason, blocks) => { settle(queued, outcome, message, ran, undefined, reason, undefined, blocks); },
      publish: publishAgentImprovement,
      hold: (runId, entry) => void liveChildren.set(runId, entry),
      release: (runId) => void liveChildren.delete(runId),
      stopping: (taskId) => stopping.has(taskId),
      takeAway: takeAwayWorktrees,
    }, job, task, stopped);
  }

  async function runAdmitted(job: QueuedRun, task: NonNullable<ReturnType<typeof getTask>>, stopped: AbortSignal): Promise<void> {
    const runId = deps.conductor.newId("run");
    // A selected-file worker has no shell, creates a fresh task-owned checkout and can
    // write only there. Fence that checkout independently. Shared writers still take
    // the exclusive capability lease. A damaged selection is refused below.
    const edit = task.origin?.kind === "interactive" ? task.origin.symbolEdit : undefined;
    const isolated = edit && job.capabilityRef === CONTROLLED_CODE_TASK.ref &&
      job.executionNodeId === deps.conductor.nodeId && readyForSymbolEdit(deps, task);
    const lease = acquireLease(
      { db: deps.conductor.db, nodeId: deps.conductor.nodeId, now: at, newId: deps.conductor.newId },
      {
        resourceNodeId: job.executionNodeId,
        resourceId: isolated ? `worktree:${job.taskId}` : job.capabilityRef,
        resourceKind: isolated ? "worktree" : "capability",
        ...(isolated && { holderRunId: runIdSchema.parse(runId) }),
        holderTaskId: job.taskId as TaskId,
        ttlMs: leaseTtlMs,
      },
    );

    if (!lease.ok) {
      // A busy capability still moves the task through the ordinary state machine rather than being
      // reported out of band: `collectEvidence` returning a not-verified summary is exactly the "the
      // run produced nothing" case that machine already knows how to fail, and the refusal reason is
      // reported to the conversation with the words this dispatcher actually used, not the generic
      // gate message.
      await refuse(job, {
        code: "capability-busy",
        capabilityRef: job.capabilityRef,
        ...(lease.code === "LEASE_HELD" ? { heldUntil: lease.expiresAt } : { detail: lease.message }),
      });
      return;
    }
    const leaseId = lease.lease.leaseId;
    /*
     * A run whose tidying up outlasts the node's shutdown can find storage already closed. Its lease then stays held until
     * its time-to-live runs out, when the lease sweeper or the next run that asks for the capability reclaims it; what
     * follows the release — taking the run's worktrees away — still runs.
     */
    const lockedResource = {
      deps: { db: deps.conductor.db, nodeId: deps.conductor.nodeId, now: at, newId: deps.conductor.newId },
      resourceNodeId: job.executionNodeId,
      resourceId: isolated ? `worktree:${job.taskId}` : job.capabilityRef,
      heldEpoch: lease.lease.epoch,
    };
    // A run longer than the lease's time-to-live keeps it by saying it is alive. A renewal refused means another run
    // holds the resource now, so this worker is ended rather than left writing beside it.
    const heartbeat = setInterval(() => {
      if (!deps.conductor.db.isOpen || renewLease(lockedResource.deps, leaseId, leaseTtlMs)) return;
      clearInterval(heartbeat);
      const live = liveChildren.get(runId);
      if (live !== undefined) void stopTree(live.child);
      stopEffectsOf(job.taskId);
    }, Math.max(1, Math.floor(leaseTtlMs / 3)));
    heartbeat.unref?.();
    heartbeats.set(job.taskId, heartbeat);
    const freeLease = (): void => {
      clearInterval(heartbeat);
      if (!deps.conductor.db.isOpen) return;
      releaseLease({ db: deps.conductor.db, nodeId: deps.conductor.nodeId, now: at, newId: deps.conductor.newId }, leaseId);
    };

    // A damaged binding (including a missing or null origin) cannot fall through to the ordinary
    // interactive path, whose worker can have all project roots, conversation context and commands.
    const symbolTask = isSymbolEditTask(task);
    const editLocale = () => {
      try {
        const owner = deps.ownerPrincipalId?.();
        return owner && preferredAppIntentLocale(deps.conductor, owner);
      } catch {
        // An unreadable owner or preference must not prevent reporting the refusal.
        return undefined;
      }
    };
    const editRefusal = (): DispatchRefusal => {
      if (stopped.aborted) return { code: "stopped-before-start" };
      return { code: "worker-failed", check: "edit", detail: editLocale() === "vi"
        ? "Chưa xác nhận được bản sửa. Hãy kiểm tra tệp đã chọn, phiên bản dự án, mô hình và quyền truy cập."
        : "No edit was confirmed. Check the selected file, project revision, model and permissions." };
    };
    if (symbolTask && !isolated) {
      freeLease();
      await refuse(job, editRefusal());
      return;
    }

    /*
     * A browser task is let onto exactly the sites the tool that created it checked against the person's own words and
     * stored on the task (`origin.sites`), and nothing is read back out of the goal's text to widen them. It must have
     * been started by a person in the conversation, and its goal must still read as those same sites and carry no
     * disguised address: a task that fails any of this was not made by that tool, or was changed since, and is refused
     * before the policy is asked about it or a worker exists.
     */
    const browsing = job.capabilityRef === BROWSER_CAPABILITY;
    let browserSites: readonly string[] = [];
    if (browsing) {
      const origin = task.origin;
      const sites = origin?.kind === "interactive" ? (origin.sites ?? []) : [];
      const refusal: DispatchRefusal | undefined =
        origin?.kind !== "interactive"
          ? { code: "browser-not-asked" }
          : sites.length === 0
            ? { code: "browser-no-sites" }
            : browserGoalUrls(task.goal).some(hasUserinfo) || !sameSites(browserTaskOrigins(task.goal), sites)
              ? { code: "browser-sites-mismatch" }
              : undefined;
      if (refusal !== undefined) {
        freeLease();
        await refuse(job, refusal);
        return;
      }
      browserSites = sites;
    }

    const plan = planRoots(task, job.capabilityRef);
    if (!plan.ok) {
      freeLease();
      await refuse(job, plan.refusal);
      return;
    }

    const scheduled = isScheduledProject(deps, task);
    const changedSchedule = { code: "worker-failed", check: "schedule", detail: "Check the timer, model, project access and execution policy." } as const;
    let scheduledWait = scheduled ? scheduledProjectWait(deps, task, "started") : undefined;
    if (scheduledWait === "model") {
      // A key kept only in the model configuration is found by asking for the route, which a restart forgets.
      const launch = await deps.workerModel?.launch({ dataClass: dataClassOfText(task.goal) }).catch(() => undefined);
      if (launch) scheduledWait = scheduledProjectWait(deps, task, "started", launch);
    }
    if (scheduled && (job.capabilityRef !== CONTROLLED_CODE_TASK.ref || job.executionNodeId !== deps.conductor.nodeId ||
        scheduledWait)) {
      freeLease();
      await refuse(job, changedSchedule);
      return;
    }

    // A standing run is briefed with no more than its envelope gives. A routine with no folder was held to it above.
    const standing = task.origin?.kind === "persistent" && task.origin.capabilityRefs === undefined
      ? getPersistentIntent(deps.conductor.db, task.origin.intentId)?.envelope
      : undefined;
    const givenRefs = standing === undefined ? undefined : new Set<string>(standingEnvelope(standing).capabilities ?? []);
    const offered = (refs: readonly string[]): string[] => refs.filter((ref) => givenRefs?.has(ref) ?? true);
    if (givenRefs !== undefined && !givenRefs.has(job.capabilityRef)) {
      freeLease();
      await refuse(job, { code: "capability-not-given", ref: job.capabilityRef });
      return;
    }

    const pin = edit && plan.repositories[0] ? {
      root: plan.repositories[0], pinnedBranch: edit.pinnedBranch, expectedHead: edit.head, signal: stopped,
    } : undefined;
    const reportPinnedCheckout = () => {
      if (!pin || !deps.worktreesDir) return;
      const location = pinnedCheckoutLocation({
        repoPath: pin.root, taskId: job.taskId, worktreesDir: deps.worktreesDir(),
        pinnedBranch: pin.pinnedBranch, freshAt: pin.expectedHead,
      });
      if (location) deps.onWorktreeKept?.({ taskId: job.taskId, conversationId: task.conversationId, ...location });
    };
    if (edit) {
      try {
        if (!pin) throw new Error("Missing selected repository.");
        await verifyProjectRevision(pin);
        if (stopped.aborted || !readyForSymbolEdit(deps, task)) throw new Error("Project access changed.");
      } catch {
        freeLease();
        await refuse(job, editRefusal());
        return;
      }
    }

    const gallery = task.origin?.kind === "interactive" ? task.origin.readmeImages : undefined;
    const undo = task.origin?.kind === "interactive" ? task.origin.readmeUndo : undefined;
    const hostDraft = gallery || undo;
    const website = task.origin?.kind === "interactive" ? task.origin.websiteCapture : undefined;
    const websiteOwner = website && deps.ownerPrincipalId?.();
    const invalidCapture = { code: "worker-failed", check: "capture", detail: "Check the public project website and capture permissions." } as const;
    if ((website || job.capabilityRef === PUBLIC_HOMEPAGE.ref) &&
      (!website || hostDraft || !websiteOwner || !deps.websiteProjects || job.executionNodeId !== deps.conductor.nodeId ||
      job.capabilityRef !== PUBLIC_HOMEPAGE.ref || !validWebsiteTask(deps.conductor, task, websiteOwner, website) ||
      getCapability(deps.conductor, job.capabilityRef, job.executionNodeId)?.effectCategory !== "media-capture")) {
      freeLease();
      await refuse(job, invalidCapture);
      return;
    }
    const routineRefs = capabilityOnlyRefs(task, job.capabilityRef);
    const galleryHost = deps.readmeImages;
    const invalidDraft = { code: "worker-failed", check: "draft", detail: README_DRAFT_FAILURES.source } as const;
    const draftRefusal = (): DispatchRefusal => stopped.aborted ? { code: "stopped-before-start" } : invalidDraft;
    if (hostDraft && ((gallery && undo) || task.origin?.kind !== "interactive" || task.origin.turnOrigin !== "person" ||
      task.origin.principalId !== deps.ownerPrincipalId?.() || !galleryHost || job.executionNodeId !== deps.conductor.nodeId ||
      job.capabilityRef !== CONTROLLED_CODE_TASK.ref || plan.repositories.length !== 1 || task.resources?.length !== 1)) {
      freeLease();
      await refuse(job, invalidDraft);
      return;
    }

    /*
     * The model the worker runs, decided before the policy is asked about the task: a node with nothing to do the work
     * refuses it now, rather than asking a person to approve work that could never be done.
     */
    let launch: WorkerModelLaunch | undefined;
    if (!hostDraft && !website && deps.workerModel !== undefined) {
      let reason: string | undefined;
      try {
        launch = scheduled && selected?.taskId === job.taskId
          ? selected.launch
          : await deps.workerModel.launch({ dataClass: dataClassOfText(task.goal) });
      } catch (cause) {
        // No model the worker could start on may receive the task: refused with what to change, and nothing is sent.
        if (isDataClassUnavailable(cause)) {
          freeLease();
          recordModelRefusal(job, cause.model, cause.dataClass);
          await refuse(job, {
            code: "data-class",
            dataClass: cause.dataClass,
            model: cause.model,
            checked: "every-candidate",
            unread: cause.unread === true,
          });
          return;
        }
        reason = cause instanceof Error ? cause.message : String(cause);
      }
      if (launch === undefined) {
        freeLease();
        await refuse(job, reason === undefined ? { code: "no-model" } : { code: "model-not-chosen", detail: reason });
        return;
      }
      /*
       * A browser task is done only through `use_browser`, so a model its catalogue states cannot call tools could only
       * answer in words. Refused here, before the policy is asked or a worker exists. Unknown is let through: the worker
       * then reports plainly if the model answered without using the browser.
       */
      if ((browsing || routineRefs !== undefined) && launch.toolCalls === false) {
        freeLease();
        await refuse(job, { code: "model-no-tools", model: `${launch.model.provider}/${launch.model.id}` });
        return;
      }
    }
    if (edit && (stopped.aborted || !launch || !readyForSymbolEdit(deps, task, launch))) {
      freeLease();
      await refuse(job, editRefusal());
      return;
    }
    const intent = executionIntentOf(task.origin);
    const routine = task.origin?.kind === "persistent" && !scheduled;
    /*
     * A routine let run only because the built-in worker can, with no provider having answered for the capability.
     * Nothing it may do unattended is asked about: where the policy or an unconfined command would ask, it is refused.
     */
    const builtInRoutine = routine &&
      getCapability(deps.conductor, job.capabilityRef as CapabilityRef, job.executionNodeId)?.readiness.authorized !== true;
    // Who asked for this task — a turn's origin, an automation, a peer — for the activity record of what it ran.
    const askedBy = turnOriginOfIntent(task.origin);
    /** How the gate below let a browser task on; undefined when it never decided, which a browser task is refused for. */
    let admission: TaskBrowserAdmission | undefined;

    /*
     * The execution-policy gate.
     *
     * A worker process has no database connection, so it cannot ask the same question the node's own
     * effects (a run_command, an install) already ask before they run — this is that question, asked
     * here, before a worker exists at all. A capability with no known `effectCategory` (not registered,
     * or `deps.ownerPrincipalId` not wired by this caller) is let through unchanged: this gate is additive
     * on top of the lease and root checks above, not a replacement admission system, and a descriptor
     * this node cannot read is not evidence of risk it can act on.
     */
    if (deps.ownerPrincipalId !== undefined) {
      const descriptor = getCapability(deps.conductor, job.capabilityRef as CapabilityRef, job.executionNodeId);
      if (descriptor !== undefined && descriptor.effectCategory !== "read") {
        const principalId = deps.ownerPrincipalId();
        const policy = readExecutionPolicy({ db: deps.conductor.db, now: at }, principalId);
        const operationDigest = taskEffectDigest(job.taskId, job.capabilityRef);
        const coordination = { db: deps.conductor.db, nodeId: deps.conductor.nodeId, now: at, newId: deps.conductor.newId };

        /*
         * The policy decides first, every time. A stored grant is only ever a reason to skip *asking again*
         * for the same operation - it must never be a reason to skip a node-wide prohibition or a deny rule,
         * which is what asking `decideExecution` after looking for a grant used to do: a grant recorded
         * before the user tightened their policy would still wave a later run through it. Calling it here,
         * unconditionally, is what makes `deny` win over any grant this task ever collected.
         */
        const policyDecision = dispatchPolicy(policy, descriptor.effectCategory, operationDigest, scheduled, intent);

        if (policyDecision.kind === "deny") {
          freeLease();
          await refuse(job, { code: "policy-denied", refusal: policyDecision.refusal, reason: policyDecision.reason });
          return;
        }

        /*
         * A routine's run writes only with an effect it was given. The policy alone would not hold it to that: an
         * autonomous node lets a write that stays on this machine through whoever asked. A timer over a local
         * repository has its own, stricter check of the same thing.
         */
        if (routine && !intentCovers(intent, descriptor.effectCategory)) {
          freeLease();
          await refuse(job, { code: "effect-not-given", category: descriptor.effectCategory });
          return;
        }

        /*
         * A re-dispatch of this same task after its approval was granted must not ask again — the person
         * already decided this exact operation, and asking a second time would be the node ignoring its own
         * record. Only consulted when the policy itself would otherwise ask: a grant authorizes skipping the
         * question, never skipping the `deny` above.
         *
         * Two sources of authorization, checked in order:
         *  1. the approval `decideTaskApprovalForNode` carried with this specific queued job, accepted once
         *     without re-checking its own deadline - the person decided this moments ago, and queue lag must
         *     not turn their grant back into a question;
         *  2. any other granted approval for this exact digest, still within its own deadline - the ordinary
         *     "a repeat run of a pinned widget" case.
         */
        const decision: PolicyDecision =
          policyDecision.kind === "ask" && authorizingGrant(deps.conductor.db, coordination, job, operationDigest)
            ? { kind: "execute", reason: "an approval already granted this exact operation", audit: true }
            : policyDecision;

        // Judged before a card is raised or a worker exists; what the person approved for this task is theirs.
        if (!authorizingGrant(deps.conductor.db, coordination, job, operationDigest)) {
          const refusedByGuard = await guardrailRefusal(deps.guard, policy, {
            effectCategory: descriptor.effectCategory,
            intent: task.goal,
            operation: `Start a worker task with the capability ${job.capabilityRef}`,
            state: { capability: job.capabilityRef },
          });
          if (stopped.aborted || getTask(deps.conductor.db, job.taskId)?.state === "cancel_requested") {
            freeLease();
            await refuse(job, { code: "stopped-before-start" });
            return;
          }
          if (emergencyStopActive(coordination).active) {
            freeLease();
            await refuse(job, { code: "emergency-stopped" });
            return;
          }
          if (refusedByGuard !== undefined) {
            freeLease();
            await refuse(job, { code: "guardrail-refused", reason: refusedByGuard });
            return;
          }
        }

        if (decision.kind === "ask" && builtInRoutine) {
          freeLease();
          await refuse(job, { code: "unattended-ask", category: descriptor.effectCategory });
          return;
        }

        if (decision.kind === "ask") {
          freeLease();
          // A browser task is approved for its sites and its request, so the person is shown both. The approval, the
          // parked reason and the line in the conversation are for this node's owner, in their interface language; the
          // effect a peer that handed this task over is told stays as it was, because its owner's language is not known.
          const effectIn = (locale: AppIntentLocale): string =>
            scheduled ? (locale === "vi"
              ? `Đọc kho Git ${plan.repositories[0]} và sửa tệp trong một bản làm việc riêng cho lượt hẹn này.\n${task.goal}`
              : `Read the Git repository ${plan.repositories[0]} and edit files in a separate checkout for this occurrence.\n${task.goal}`) :
            website ? websiteCaptureGoal(website.name, website.origin, locale, website.guidePath, website.retake, website.alternateGuidePath) :
            hostDraft || edit ? task.goal : browsing ? browserTaskApprovalText(browserSites, task.goal, locale) : describeCapabilityEffect(descriptor, locale);
          const locale = preferredAppIntentLocale({ db: deps.conductor.db, now: at }, principalId);
          const effectDescription = effectIn(locale);
          const approvalText = hostText(locale).approvals.needsApproval(effectDescription);
          // The task's short status is bounded. The host inbox carries the full repository and goal.
          const parkedReason = scheduled
            ? locale === "vi" ? "Mở hộp thư để duyệt việc đọc và sửa kho Git cho lượt hẹn này."
              : "Open the inbox to review reading and editing the Git repository for this occurrence."
            : edit ? locale === "vi" ? "Mở hộp thư để duyệt bản sửa riêng cho tệp đã chọn."
              : "Open the inbox to review the proposed edit to the selected file in a separate checkout."
            : website && approvalText.length > 500
              ? locale === "vi" ? "Mở hộp thư để kiểm tra địa chỉ và duyệt yêu cầu chụp trang web."
                : "Open the inbox to check the addresses and approve the website capture."
            : approvalText;
          // Park first, and only request the approval - and tell the conversation - if the park itself
          // lands. A task that is no longer `running` when this gate reaches it (stopped, or parked by some
          // other path in the meantime) must not gain an approval nobody can ever decide for real: an
          // approval whose task is not `waiting_approval` is refused by `decideTaskApprovalForNode` before
          // it writes anything, which would leave this one permanently pending for nothing.
          const parked = applyTaskEvent(deps.conductor, job.taskId, "run.needs_approval", { parkedReason });
          if (!parked.ok) {
            // Stopped before it could park: this dispatcher holds it, so the stop is confirmed here, not left waiting.
            if (getTask(deps.conductor.db, job.taskId)?.state === "cancel_requested") {
              await refuse(job, { code: "stopped-before-start" });
            }
            return;
          }
          const approval = requestApproval(coordination, {
            taskId: job.taskId,
            operationDigest,
            operationDescription: effectDescription,
            effectCategory: descriptor.effectCategory,
            ttlMs: DEFAULT_APPROVAL_TTL_MS,
          });
          recordApprovalGoal(deps.conductor.db, approval.approvalId, task);
          deps.onWaitingApproval?.({
            taskId: job.taskId,
            conversationId: task.conversationId,
            approvalId: approval.approvalId,
            message: parkedReason,
            effect: effectIn("vi"),
          });
          return;
        }
        admission = policyDecision.kind === "execute" ? "policy" : "granted";
        recordEffectExecution(coordination, {
          principalId,
          mode: policy.mode,
          decision,
          category: descriptor.effectCategory,
          operationDigest,
          description: `dispatch ${job.capabilityRef} for task ${job.taskId}`,
          ...(askedBy === undefined ? {} : { origin: askedBy }),
        });
      }
    }

    /*
     * A repository is worked on in a worktree the node makes of it, never in place.
     *
     * Made after the gate, so a task the policy refuses or parks leaves nothing behind, and reused when it already
     * exists, so a task dispatched again after an approval continues from what it did.
     */
    const writeOwner = (hostDraft || scheduled || edit) && deps.ownerPrincipalId?.();
    const grant = writeOwner && admission ? {
      task, principalId: writeOwner, leaseId, epoch: lease.lease.epoch,
      deps: { db: deps.conductor.db, nodeId: deps.conductor.nodeId, now: at, newId: deps.conductor.newId },
      signal: stopped, granted: admission === "granted",
    } : undefined;
    const stillAuthorized = () => {
      if (!scheduled && !edit) return true;
      if (!launch || !grant) return false;
      const digest = `sha256:task-effect:${job.taskId}:${job.capabilityRef}`;
      try {
        if (edit) {
          if (!readyForSymbolEdit(deps, task, launch) ||
              (grant.granted && !authorizingGrant(deps.conductor.db, grant.deps, job, digest))) return false;
        } else if (scheduledProjectWait(deps, task, "started", launch, admission)) return false;
        return hasDraftGrant(grant, digest);
      } catch {
        return false;
      }
    };
    if (!stillAuthorized()) {
      freeLease();
      await refuse(job, edit ? editRefusal() : changedSchedule);
      return;
    }
    const draftAdmission = grant && gallery ? { ...grant, request: gallery } : undefined;
    const draftGit = async (args: readonly string[], cwd: string) => {
      const allowed = edit ? stillAuthorized() : draftAdmission &&
        mayWriteDraft(draftAdmission, `sha256:task-effect:${job.taskId}:${job.capabilityRef}`);
      if (!allowed) throw new Error("The checkout is no longer authorized.");
      return inspectionGit(args, cwd, stopped);
    };
    /** Why Git failed on this folder, when that is because it belongs to another user of this machine. */
    const notOurs = (path = ""): DispatchRefusal | undefined => {
      const foreign = path === "" || stopped.aborted ? undefined : foreignOwner(path);
      return foreign && { code: "project-owner", ...foreign };
    };
    if (gallery) {
      try {
        if (!galleryHost || !draftAdmission) throw new Error("No local write admission.");
        await currentReadmeSource(galleryHost, task, gallery, stopped);
        stopped.throwIfAborted();
      } catch {
        freeLease();
        await refuse(job, notOurs(plan.repositories[0]) ?? draftRefusal());
        return;
      }
    }
    const checkout = scheduled && plan.repositories[0]
      ? await scheduledCheckout(plan.repositories[0], stopped, stillAuthorized).catch(() => undefined)
      : undefined;
    if (scheduled && !checkout) {
      freeLease();
      await refuse(job, notOurs(plan.repositories[0]) ?? changedSchedule);
      return;
    }
    // Followed and checked again here, after every wait for a person: what is used next is what was just looked at.
    const checked = planRoots(task, job.capabilityRef);
    if (!checked.ok) {
      freeLease();
      await refuse(job, checked.refusal);
      return;
    }
    const read = [...checked.read];
    const write = [...checked.write];
    const worktrees: ManagedWorktree[] = [];
    for (const repository of undo ? [] : plan.repositories) {
      const made =
        deps.worktreesDir === undefined
          ? ({ ok: false, refusal: { code: "no-worktree-place" } } as const)
          : await ensureManagedWorktree({ repoPath: repository, checkedPath: checked.checkedRepositories?.get(repository),
              worktreesDir: deps.worktreesDir(), taskId: job.taskId,
              ...(edit ? { git: draftGit, freshAt: edit.head, pinnedBranch: edit.pinnedBranch, signal: stopped }
                : gallery ? { git: draftGit, freshAt: gallery.head, signal: stopped } : checkout) });
      if (!made.ok) {
        freeLease();
        // The repositories before this one already have their worktree. None was worked in, so a clean one goes now
        // rather than at the next boot; the branch stays, with anything an earlier run of the task committed.
        await takeAwayWorktrees(job.taskId, task.conversationId, worktrees);
        const foreign = notOurs(repository);
        if (foreign) {
          await refuse(job, foreign);
        } else if (edit) {
          await refuse(job, editRefusal());
        } else if (gallery && "unverifiedLinks" in made && made.unverifiedLinks) {
          await refuse(job, { code: "draft-links-unverified" });
        } else if (!gallery && madeReadmeDraft(deps.conductor.db, task)) {
          if ("message" in made) process.stderr.write(`dispatch: no checkout for the README draft of ${job.taskId} (${made.message})\n`);
          await refuse(job, { code: "readme-draft-not-made" });
        } else {
          await refuse(job, gallery ? draftRefusal() : "refusal" in made ? made.refusal : { code: "worktree-failed", detail: made.message });
        }
        // The checkout failed verification after creation. Report its location without trying to remove it.
        if ("retained" in made && made.retained) {
          if (pin) reportPinnedCheckout();
          else deps.onWorktreeKept?.({ taskId: job.taskId, conversationId: task.conversationId, ...made.retained });
        }
        return;
      }
      worktrees.push(made.worktree);
      read.push(made.worktree.path);
      write.push(made.worktree.path);
    }
    const inputs = deps.taskInputs?.({ taskId: job.taskId, writable: write, checkouts: worktrees.map((tree) => tree.path) });
    if (inputs !== undefined && !inputs.ok) {
      freeLease();
      await takeAwayWorktrees(job.taskId, task.conversationId, worktrees);
      const { ok: _, ...problem } = inputs;
      await refuse(job, { code: "inputs-not-placed", ...problem });
      return;
    }
    if (inputs !== undefined) read.push(...inputs.read);
    const goal = inputs === undefined || inputs.note === "" ? task.goal : `${task.goal}\n\n${inputs.note}`;

    /*
     * A browser task gets a browser and nothing that runs commands: its checked sites are the whole of what it may act
     * on, and the broker built here for this run is where each of its clicks is decided and written down.
     */
    let openedBrowser: TaskBrowserBroker | undefined;
    if (browsing) {
      const host = deps.browser?.();
      const principalId = deps.ownerPrincipalId?.();
      // Without an owner there is no policy to decide a click by; without a registered capability the gate never ran.
      if (host === undefined || principalId === undefined || admission === undefined) {
        freeLease();
        await refuse(job, host === undefined || principalId === undefined ? { code: "no-browser" } : { code: "browser-policy-unknown" });
        return;
      }
      openedBrowser = createTaskBrowserBroker({
        ledger: { services: host.services, taskId: job.taskId, runId },
        conversationId: task.conversationId,
        intent,
        policy: () => readExecutionPolicy({ db: deps.conductor.db, now: at }, principalId),
        principalId,
        allowedOrigins: browserSites,
        admission,
        lease: lockedResource,
        ...(deps.guard === undefined ? {} : { guard: deps.guard }),
        profileDir: taskProfileDir(host.profilesDir, job.taskId),
        ...(host.answerTimeoutMs === undefined ? {} : { answerTimeoutMs: host.answerTimeoutMs }),
        ...(host.lookup === undefined ? {} : { lookup: host.lookup }),
        ...(host.openDriver === undefined ? {} : { openDriver: host.openDriver }),
      });
      browsers.set(job.taskId, openedBrowser);
    }
    const browser = openedBrowser;

    /** The command this run stopped at because the person has to allow it on a machine that cannot isolate it. */
    const isolation: { stoppedAt?: UnisolatedCommand } = {};
    const waitsForPermission = (): boolean => isolation.stoppedAt !== undefined && !stopping.has(job.taskId) && !wallClockExceeded;
    const improvement = task.origin?.kind === "interactive" ? task.origin.coreImprovement : undefined;
    const commandDeps = scheduled || edit || browsing || hostDraft || website || write.length === 0 ||
      offered([RUN_PROJECT_COMMAND.ref]).length === 0 ? undefined : deps.commandDeps?.();
    const broker =
      commandDeps === undefined
        ? undefined
        : createWorkerCommandBroker({
            command: commandDeps,
            stopRequested: () => stopped.aborted || wallClockExceeded || isolation.stoppedAt !== undefined || foldersMoved(),
            lease: lockedResource,
            taskId: job.taskId,
            conversationId: task.conversationId,
            roots: write,
            readable: read,
            intent,
            ...(improvement === undefined ? {} : {
              restrict: (command: string, secretRef: string | undefined, cwd: string) => coreImprovementCommandRefusal(command, secretRef, {
                branch: managedBranchFor(job.taskId), hypothesisId: improvement.hypothesisId, cwd,
              }),
            }),
            // The task's effect ledger: a command that reaches outside the node is written against this run.
            ledger: {
              deps: { db: deps.conductor.db, nodeId: deps.conductor.nodeId, now: at, newId: deps.conductor.newId },
              runId,
              ...(deps.onTaskEffect === undefined ? {} : { onEffect: () => deps.onTaskEffect?.(job.taskId) }),
            },
            // Without this hook a command this computer cannot confine is refused rather than asked about.
            ...(builtInRoutine ? {} : {
              unisolated: {
                allowed: () => taskMayRunUnisolated(deps.conductor.db, job.taskId),
                // The worker ends here: it could do nothing but wait, holding its capability and a slot for as long as the
                // person is away. Commands already running are left to end, which the settling below waits for.
                waitForPermission: (asked) => {
                  if (isolation.stoppedAt !== undefined) return;
                  isolation.stoppedAt = asked;
                  const live = liveChildren.get(runId);
                  if (live !== undefined) void stopTree(live.child);
                },
              },
            }),
          });

    /*
     * The wall-clock budget.
     *
     * `task.budget.maxWallClockMs` is a ceiling on this run, not on the queue wait before it, so the
     * timer is armed here rather than at admission. It does the same thing a person's `stop(taskId)`
     * does — `stopTree` on the live child — because that is the only way this dispatcher ever ends a
     * worker; the two are told apart at settle time by `wallClockExceeded` instead of `stopping`, so
     * the report says "the budget ran out" and never "you stopped this" for a thing nobody asked for.
     * Unref'd so an armed timer never keeps this process alive past the run it bounds, and cleared on
     * every settle path below so a run that finishes first does not leave a dangling timer that later
     * kills a since-reused `runId`.
     */
    // Followed again while the run goes on: a folder that now leads elsewhere ends it, and nothing it did is accepted.
    const held: HeldFolder[] = plan.held === undefined
      ? []
      : [...plan.held, ...worktrees.map((tree) => ({ path: tree.path, real: resolvedFolder(tree.path) }))];
    let moved: string | undefined;
    const foldersMoved = (): boolean => {
      if (moved !== undefined) return true;
      moved = movedFolder(held);
      if (moved === undefined) return false;
      const live = liveChildren.get(runId);
      if (live !== undefined) void stopTree(live.child);
      stopEffectsOf(job.taskId);
      return true;
    };
    const movedRefusal = (): DispatchRefusal => ({ code: "folder-moved", path: moved ?? "" });
    const folderTimer = held.length === 0 ? undefined : setInterval(foldersMoved, FOLDER_RECHECK_MS);
    folderTimer?.unref();

    // A task on a model that set no ceiling of its own gets the node's worker budget: a model nobody is watching is
    // never unbounded.
    const maxWallClockMs = task.budget?.maxWallClockMs ?? launch?.maxWallClockMs;
    let wallClockExceeded = false;
    const capabilityHost = routineRefs === undefined ? undefined : deps.capabilities?.();
    const routineBriefs = capabilityHost === undefined || routineRefs === undefined
      ? undefined
      : routineCapabilityBriefs(capabilityHost, routineRefs);
    const useCapability = capabilityHost === undefined || routineRefs === undefined
      ? undefined
      : createRoutineCapabilityBroker({
          capabilities: capabilityHost,
          ledger: { db: deps.conductor.db, nodeId: deps.conductor.nodeId, now: at, newId: deps.conductor.newId },
          taskId: job.taskId,
          runId,
          conversationId: task.conversationId,
          allowed: routineRefs,
          intent,
          stopRequested: () => stopped.aborted || wallClockExceeded || stopping.has(job.taskId),
        });
    const wallClockTimer =
      maxWallClockMs === undefined
        ? undefined
        : setTimeout(() => {
            wallClockExceeded = true;
            const live = liveChildren.get(runId);
            if (live !== undefined) void stopTree(live.child);
            stopEffectsOf(job.taskId);
          }, maxWallClockMs);
    wallClockTimer?.unref();
    // Only ever called once the timer above fired, which it does only with a budget set.
    const wallClockRefusal = (): DispatchRefusal => ({ code: "wall-clock", maxMs: maxWallClockMs ?? 0 });

    // The worker stops itself at the token budget as it goes, rather than only being told afterwards that it ran over:
    // the task's own ceiling, else the node's worker budget.
    const maxTokens = task.budget?.maxTokens ?? launch?.maxTokens;
    /*
     * The process ceiling for a worker on a model sits past its wall-clock budget, so a run that takes too long is
     * stopped and reported as the budget running out rather than as a worker that "did not finish" for no stated reason.
     */
    const timeoutMs =
      deps.timeoutMs ??
      (launch !== undefined && maxWallClockMs !== undefined ? maxWallClockMs + WORKER_PROCESS_GRACE_MS : undefined);

    /*
     * What the conversation already holds about this goal, retrieved once and shared with any other run started from the
     * same request at the same point in the conversation. The worker is told only how many items there are and reads
     * them on demand; each read goes back through the principal-scoped readers with the digest checked. A retrieval that
     * fails leaves the worker without it rather than failing the task. Inside the run's `try`, so whatever happens here
     * the lease, the browser, the worktrees and the timer are still released below.
     */
    try {
      if (hostDraft || website) {
        const tree = worktrees[0];
        const budget = Math.min(maxWallClockMs ?? 60_000, 60_000);
        const signal = AbortSignal.any([stopped, AbortSignal.timeout(budget)]);
        const capture = website && deps.websiteProjects && admission && websiteOwner ? {
          deps: deps.conductor, projects: deps.websiteProjects, task, request: website, principalId: websiteOwner,
          runId, signal, leaseId, epoch: lease.lease.epoch, granted: admission === "granted",
          // Leave time to recheck the pinned Git source and the public origin even if an optional guide stalls.
          guideSignal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, budget - 15_000))]),
        } : undefined;
        const draft = gallery && galleryHost && tree && draftAdmission ? {
          ...draftAdmission, host: galleryHost, tree, runId, signal,
        } : undefined;
        const reversal = undo && galleryHost && grant ? { ...grant, host: galleryHost, runId, signal } : undefined;
        const run = capture
          ? () => runWebsiteCapture(capture)
          : reversal ? () => runReadmeUndo(reversal)
          : draft && (() => runReadmeImages(draft));
        if (!run) {
          await refuse(job, website ? invalidCapture : invalidDraft);
          return;
        }
        journal((j) => j.taskStarted({ workId: job.taskId, conversationId: task.conversationId, title: task.goal }));
        const result = await run().catch(() => capture
          ? { kind: "screenshot" as const, verified: false, summary: invalidCapture.detail }
          : { kind: "file-diff" as const, verified: false, summary: invalidDraft.detail });
        const interrupted = stopped.aborted && !result.verified ? { code: "stopped-during-run" } as const : undefined;
        const outcome = await runDispatchedTask(deps.conductor, {
          taskId: job.taskId,
          collectEvidence: async () => interrupted ? { ...result, summary: dispatchRefusalMessage(interrupted) } : result,
        });
        journal((j) => j.taskEnded(job.taskId, outcome.outcome === "succeeded" ? "done" : outcome.outcome === "cancelled" ? "stopped" : "failed"));
        const location = draft && result.verified && outcome.outcome === "succeeded"
          ? { path: draft.tree.path, branch: draft.tree.branch } : undefined;
        settle(job, outcome.outcome, outcome.message, true, undefined, outcome.reason ?? interrupted, location);
        return;
      }
      if (edit) {
        const tree = worktrees[0];
        try {
          if (!pin || !tree || tree.baseSha !== edit.head || !stillAuthorized()) throw new Error("Invalid checkout.");
          await verifyProjectRevision(pin);
          await verifyFreshManagedWorktree(tree, stopped);
        } catch {
          await refuse(job, editRefusal());
          return;
        }
      }
      const context = edit ? undefined : await taskContext(task, launch);
      const guidance = browsing || edit ? "" : instructionsFor(plan, job.capabilityRef, launch, job.taskId);
      const instructions = broker !== undefined && taskMayRunUnisolated(deps.conductor.db, job.taskId)
        ? [AFTER_ISOLATION_ANSWER, guidance].filter((part) => part !== "").join("\n\n")
        : guidance;
      /*
       * The send boundary, on everything the worker is handed to send: the goal and the project guidance. Its retrieved
       * context is read on demand through a reader already narrowed to this model, and what its tools return is checked
       * by the worker before the model reads it. A worker its model may not be sent is never started.
       */
      if (launch !== undefined) {
        const { allowed, read } = ceilingFor(launch);
        const check = enforceSendBoundary({ path: "task", model: launch.model, allowed, texts: [goal, instructions] });
        if (!check.ok) {
          recordModelRefusal(job, modelName(launch.model), check.dataClass);
          // Only the model the worker launched on is checked here, so only it is named.
          await refuse(job, { code: "data-class", dataClass: check.dataClass, model: modelName(launch.model), checked: "model", unread: !read });
          return;
        }
      }
      if (!stillAuthorized() || (edit && wallClockExceeded)) {
        await refuse(job, edit ? wallClockExceeded ? wallClockRefusal() : editRefusal() : changedSchedule);
        return;
      }
      if (routineRefs !== undefined && routineBriefs?.ok !== true) {
        await refuse(job, { code: "worker-failed", detail: routineBriefs?.detail ?? "this node cannot call capabilities from a routine" });
        return;
      }
      if (foldersMoved()) {
        await refuse(job, movedRefusal());
        return;
      }
      const startedAt = at();
      const result = await runWorker({
        nodeId: job.executionNodeId,
        brief: {
          runId,
          taskId: job.taskId,
          taskRevision: task.revision,
          leaseEpoch: lease.lease.epoch,
          goal,
          // A browser task reads and writes no project: its worker is given the browser and nothing on this disk.
          projectRoots: browsing ? [] : read,
          ...(plan.scoped ? { writableRoots: browsing ? [] : write } : {}),
          ...(edit ? { writableFile: edit.path } : {}),
          // Neither an explicit file edit nor a timer grants a command channel.
          allowedCapabilityRefs: routineRefs ?? offered(scheduled || edit
            ? [CONTROLLED_CODE_TASK.ref, READ_FILE_QUESTION.ref] : workerCapabilitiesFor(job.capabilityRef)),
          ...(routineBriefs?.ok === true ? { hostCapabilities: routineBriefs.capabilities } : {}),
          ...(launch === undefined ? {} : { model: launch.model, allowedDataClasses: [...allowedFor(launch)] }),
          ...(maxTokens === undefined ? {} : { maxTokens }),
          ...(context === undefined ? {} : { contextItems: context.items }),
          ...(instructions === "" ? {} : { instructions }),
        },
        ...(launch === undefined
          ? {}
          : {
              adapter: "real" as const,
              ...(launch.credential === undefined ? {} : { credential: launch.credential }),
              ...(launch.agentDir === undefined ? {} : { agentDir: launch.agentDir }),
            }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(broker === undefined
          ? {}
          : {
              onCommand: async (raw: unknown) => {
                const request = parseWorkerCommandRequest(raw);
                if (request === undefined) {
                  return { kind: "refused", text: "refused: the request was not a command this host can read" };
                }
                return broker(request);
              },
            }),
        ...(browser === undefined
          ? {}
          : {
              onBrowser: async (raw: unknown) => {
                const request = parseTaskBrowserRequest(raw);
                if (request === undefined) {
                  return { kind: "refused", text: "refused: the request was not a browser action this host can read" };
                }
                return browser(request);
              },
            }),
        ...(useCapability === undefined ? {} : { onCapability: useCapability }),
        ...(context === undefined ? {} : { onContext: async (raw: unknown) => context.answer(raw) }),
        onChild: (child) => {
          const handle = edit && pin && launch && child.connected ? bindWorkerEdit(
            deps.conductor, child, {
              version: 1, runId, taskId: job.taskId, taskRevision: task.revision, leaseEpoch: lease.lease.epoch,
            }, task.conversationId, edit.path, async () => {
              const signal = AbortSignal.any([stopped, AbortSignal.timeout(5_000)]);
              await verifyProjectRevision({ ...pin, signal });
              await verifyEditCheckout(worktrees[0]!, edit.path, signal);
            },
            (text) => !closing && !wallClockExceeded && !stopping.has(job.taskId) &&
              liveChildren.get(runId)?.child === child && stillAuthorized() &&
              !!oneRow(deps.conductor.db, `SELECT 1 FROM leases l JOIN leases_epochs e
                ON e.resource_node_id = l.resource_node_id AND e.resource_id = l.resource_id AND e.current_epoch = l.epoch
                WHERE l.lease_id = ? AND l.holder_run_id = ? AND l.holder_task_id = ? AND l.epoch = ?
                AND l.released_at IS NULL AND l.expires_at > ?`, leaseId, runId, job.taskId, lease.lease.epoch, at()) &&
              enforceSendBoundary({ path: "steer", model: launch.model, allowed: allowedFor(launch), texts: [text] }).ok,
          ) : undefined;
          liveChildren.set(runId, { taskId: job.taskId, child, ...(handle && { edit: handle }) });
          // Written once the worker exists, so the trail never says a worker started that never did.
          if (launch !== undefined) recordModelRun(job, runId, launch);
          // A stop, or a wall-clock budget, that ran out while the run was being prepared ends the worker as soon as it
          // exists.
          if (stopping.has(job.taskId) || wallClockExceeded || moved !== undefined) {
            void stopTree(child);
            stopEffectsOf(job.taskId);
          }
          journal((j) =>
            j.taskStarted({
              workId: job.taskId,
              conversationId: task.conversationId,
              title: task.goal,
              ...(child.pid === undefined ? {} : { pid: child.pid }),
            }),
          );
        },
      });
      // Settled only once every command it asked the host for has ended and been written into the ledger: a task
      // reported before then is reported without knowing whether one of its effects landed. A browser action the same.
      await broker?.idle();
      await browser?.idle();
      await useCapability?.idle();
      // Once the worker and all its effects have ended, a slow host observation cannot exhaust its budget.
      if (wallClockTimer !== undefined) clearTimeout(wallClockTimer);
      // Looked at once more now that nothing of the run is going, before anything it did is accepted.
      foldersMoved();
      liveChildren.delete(runId);
      if (waitsForPermission()) {
        journal((j) => j.taskEnded(job.taskId, "stopped"));
        return;
      }

      const report = result.record;
      const matchesRun = report.runId === runId && report.taskId === job.taskId && report.taskRevision === task.revision
        && report.leaseEpoch === lease.lease.epoch && report.executionNodeId === job.executionNodeId;
      // The worker has already spent these tokens, including on a turn refused for exceeding the budget.
      if (matchesRun && launch && result.adapter === "real" && result.model === modelName(launch.model) &&
          task.executionNodeId === job.executionNodeId) {
        recordWorkerUsage(deps.conductor, task.conversationId, report, result.usage);
      }

      let verifiedCheckout = false;
      // Pin what the host actually saw, separately from the worker's claims and the single observation
      // the conductor settles on. A diff cannot turn a failing test or an absent report into success.
      if (job.capabilityRef === CONTROLLED_CODE_TASK.ref && worktrees.length > 0 && !wallClockExceeded && moved === undefined && !stopping.has(job.taskId)) {
        const output = result.outputs?.length === 1 ? result.outputs[0] : undefined;
        const expectedEdit = edit && output ? { relativePath: edit.path, output } : undefined;
        const matches = matchesRun && (!edit || expectedEdit !== undefined);
        const signal = AbortSignal.any([stopped, AbortSignal.timeout(15_000)]);
        const observations = [];
        if (matches && (!edit || stillAuthorized())) {
          for (const tree of worktrees) {
            if (signal.aborted) break;
            observations.push(await captureManagedDiff(expectedEdit ? { ...tree, expectedEdit } : tree, at, signal));
          }
        }
        const current = getTask(deps.conductor.db, job.taskId);
        if (current !== undefined) {
          const currentRun = matches && !signal.aborted && !stopping.has(job.taskId) && current.revision === task.revision
            && current.state === "running" && current.executionNodeId === job.executionNodeId;
          verifiedCheckout = currentRun && observations.length === 1 && observations[0]?.verdict === "verified";
          recordRun(deps.conductor.db, {
            runId, taskId: job.taskId, taskRevision: task.revision, executionNodeId: job.executionNodeId,
            leaseEpoch: lease.lease.epoch, startedAt, endedAt: at(),
            evidence: currentRun ? observations
              : [{ kind: "file-diff", verdict: "not-verified", observedAt: at(), summary: "The host could not verify the diff for this run." }],
          });
        }
      }

      if (wallClockExceeded) {
        journal((j) => j.taskEnded(job.taskId, "failed"));
        await refuse(job, wallClockRefusal(), true);
        return;
      }

      if (moved !== undefined) {
        journal((j) => j.taskEnded(job.taskId, "failed"));
        await refuse(job, movedRefusal(), true);
        return;
      }

      if (stopping.has(job.taskId)) {
        journal((j) => j.taskEnded(job.taskId, "stopped"));
        await refuse(job, { code: "stopped-during-run" }, true);
        return;
      }

      // Token enforcement after the fact: a worker stops itself once a turn takes it over the budget, but that turn's
      // tokens are already spent, so this is an honest refusal to accept work that ran over — reported as what it is
      // rather than folded into a generic failure.
      const tokensUsed = result.usage?.tokens;
      if (maxTokens !== undefined && tokensUsed !== undefined && tokensUsed > maxTokens) {
        journal((j) => j.taskEnded(job.taskId, "failed"));
        await refuse(job, { code: "token-budget", maxTokens, used: tokensUsed }, true);
        return;
      }

      const outcome = await runDispatchedTask(deps.conductor, {
        taskId: job.taskId,
        collectEvidence: async () => {
          if (scheduled && !verifiedCheckout) {
            return { kind: "exit-status", summary: "The host could not verify the scheduled task's checkout.", verified: false };
          }
          const settling = settlingEvidence(result.record.evidence);
          if (edit) {
            const verified = verifiedCheckout && settling?.verdict === "verified" &&
              result.record.evidence.some((piece) => piece.kind === "read-after-write") && stillAuthorized();
            const vi = editLocale() === "vi";
            const summary = verified
              ? vi ? `Đã xác minh thay đổi trong ${edit.path} ở bản sao riêng. Hãy xem lại trước khi áp dụng.`
                : `Verified an uncommitted change to ${edit.path} in the isolated checkout. Review it before applying it.`
              : vi ? "Chưa xác minh được rằng chỉ tệp đã chọn thay đổi. Hãy kiểm tra bản sao riêng trước khi thử lại."
                : "Clark could not verify an edit to the selected file alone. Check the separate checkout before retrying.";
            return { kind: "file-diff", verified, summary };
          }
          if (settling === undefined) return undefined;
          return { kind: narrowEvidenceKind(settling.kind), summary: settling.summary, verified: settling.verdict === "verified" };
        },
      });

      journal((j) => j.taskEnded(job.taskId, outcome.outcome === "succeeded" ? "done" : "failed"));
      const outputs = edit && !verifiedCheckout ? [] : grantedOutputs(result.outputs ?? [], write);
      const checked = improvement === undefined ? undefined : await checkedPullRequest(managedBranchFor(job.taskId), improvement);
      settle(job, outcome.outcome, outcome.message, true, outputs, outcome.reason, undefined, checked);
    } catch (cause) {
      // A worker ended by a signal — a person's stop, the wall-clock budget, a crash — rejects rather than returning,
      // so this is the path most stops actually take. It settles the task through the state machine like every
      // other refusal: a message alone would leave the task `running` until the next boot called it uncertain. A stop
      // ends the worker and its commands together, and the worker usually goes first; the report waits for the commands.
      await broker?.idle();
      await browser?.idle();
      await useCapability?.idle();
      if (waitsForPermission()) {
        journal((j) => j.taskEnded(job.taskId, "stopped"));
        return;
      }
      const stopped = stopping.has(job.taskId);
      journal((j) => j.taskEnded(job.taskId, wallClockExceeded || moved !== undefined ? "failed" : stopped ? "stopped" : "failed"));
      const refusal: DispatchRefusal = wallClockExceeded
        ? wallClockRefusal()
        : moved !== undefined
          ? movedRefusal()
          : stopped
          ? { code: "stopped-during-run" }
          : { code: "worker-failed", detail: cause instanceof Error ? cause.message : String(cause) };
      try {
        await refuse(job, refusal, true);
      } catch {
        settle(job, "failed", dispatchRefusalMessage(refusal), true, undefined, refusal);
      }
    } finally {
      if (folderTimer !== undefined) clearInterval(folderTimer);
      if (wallClockTimer !== undefined) clearTimeout(wallClockTimer);
      // The run's browser goes with the run, profile and all; nothing is left open for a worker that no longer exists.
      await browser?.close();
      browsers.delete(job.taskId);
      liveChildren.delete(runId);
      if (inputs?.ok === true) inputs.release();
      freeLease();
      if (pin) reportPinnedCheckout();
      else await takeAwayWorktrees(job.taskId, task.conversationId, worktrees);
      // Asked last, once this run holds nothing: the answer starts the task again, and may come at once.
      if (isolation.stoppedAt !== undefined && !reported.has(job.taskId)) await parkForIsolation(job, task, isolation.stoppedAt);
    }
  }

  /**
   * Park a task whose worker reached a command this machine cannot isolate, on an approval the person answers in the
   * inbox whenever they next look. The task starts again after a yes, in the folder it was working in.
   */
  async function parkForIsolation(job: QueuedRun, task: TaskRecord, asked: UnisolatedCommand): Promise<void> {
    if (!deps.conductor.db.isOpen) return;
    const principalId = deps.ownerPrincipalId?.();
    const locale = principalId === undefined ? undefined : preferredAppIntentLocale({ db: deps.conductor.db, now: at }, principalId);
    const words = hostText(locale).approvals;
    const parked = applyTaskEvent(deps.conductor, job.taskId, "run.needs_approval", { parkedReason: words.isolationTaskParked });
    if (!parked.ok) {
      // Stopped, or left uncertain by an effect, before it could wait: settled as what it is.
      await refuse(job, stopping.has(job.taskId) || getTask(deps.conductor.db, job.taskId)?.state === "cancel_requested"
        ? { code: "stopped-during-run" }
        : { code: "worker-failed", detail: parked.message }, true);
      return;
    }
    const isolation = deps.commandDeps?.()?.scopes?.isolation();
    const approval = requestApproval(coordination(), {
      taskId: job.taskId,
      operationDigest: isolationTaskDigest(job.taskId, job.capabilityRef),
      operationDescription: fitHead(
        words.isolationTask({
          command: asked.command,
          cwd: asked.cwd,
          goal: task.goal,
          why: words.isolationGap[isolation === undefined || isolation.available ? "platform" : isolation.gap],
        }),
        2000,
      ),
      effectCategory: asked.category,
      ttlMs: ISOLATION_WAIT_MS,
    });
    recordApprovalGoal(deps.conductor.db, approval.approvalId, task);
    deps.onWaitingApproval?.({
      taskId: job.taskId,
      conversationId: task.conversationId,
      approvalId: approval.approvalId,
      message: words.isolationTaskParked,
      effect: hostText("vi").approvals.isolationTaskParked,
    });
  }

  /**
   * That a task's worker was not started because its model may not be sent the task, written to the node's audit trail:
   * the model and the class, never the text that carries it.
   */
  function recordModelRefusal(job: QueuedRun, model: string, dataClass: DataClass): void {
    const principalId = deps.ownerPrincipalId?.();
    if (principalId === undefined) return;
    try {
      appendAuditEvent(deps.conductor.db, {
        auditId: deps.conductor.newId("audit"),
        principalId,
        nodeId: deps.conductor.nodeId,
        kind: "model",
        summary: `task ${job.taskId}: not sent to ${model} (${MODEL_DATA_CLASS_UNAVAILABLE}: ${dataClass} data above its ceiling); no worker was started`,
        outcome: "refused",
        ref: job.taskId,
        at: at(),
      });
    } catch {
      // A trail that cannot be written does not change the refusal; the task's own record still says why.
    }
  }

  /**
   * Which model a task's worker was started on, written to the node's audit trail before it starts: the model, how it
   * was chosen — with the reason when routing fell back to the node's own model for one — and where its key came from. A row, not the task's record, because the record is the worker's own account
   * of what it did, and this is the host's account of what it handed the worker. Never the key.
   */
  function recordModelRun(job: QueuedRun, runId: string, launch: WorkerModelLaunch): void {
    const principalId = deps.ownerPrincipalId?.();
    if (principalId === undefined) return;
    const chosen =
      launch.via === "routed"
        ? "routed by policy among the node's models"
        : launch.fallback?.reason === "data-class"
          ? `the model this node runs, because no model in the pool may receive ${launch.fallback.dataClass} data`
          : launch.fallback?.reason === "route-failed"
            ? "the model this node runs, because routing failed"
            : "the model this node runs";
    const key =
      launch.credentialSource === "environment"
        ? "the node's environment"
        : launch.credentialSource === "stored"
          ? "a stored credential"
          : "the model runtime's own configuration";
    try {
      appendAuditEvent(deps.conductor.db, {
        auditId: deps.conductor.newId("audit"),
        principalId,
        nodeId: deps.conductor.nodeId,
        kind: "model",
        summary: `task ${job.taskId}: worker started on ${launch.model.provider}/${launch.model.id} (${chosen}; key from ${key})`,
        outcome: "done",
        ref: runId,
        at: at(),
      });
    } catch {
      // A trail that cannot be written does not stop the task; the worker's own output still names its model.
    }
  }

  /** What the task committed stays on its branch; a worktree with uncommitted changes is kept and said so. */
  async function takeAwayWorktrees(taskId: string, conversationId: string, worktrees: readonly ManagedWorktree[]): Promise<void> {
    // The worktrees still have to go when the database closed under the run.
    const origin = deps.conductor.db.isOpen ? getTask(deps.conductor.db, taskId)?.origin : undefined;
    for (const worktree of worktrees) {
      // The pull request's description is the host's own arrangement, not work left uncommitted.
      if (origin?.kind === "interactive" && origin.coreImprovement !== undefined) {
        await rm(join(worktree.path, PR_BODY_FILE), { force: true }).catch(() => undefined);
      }
      const removed = await removeManagedWorktree({ repoPath: worktree.repoPath, path: worktree.path });
      if (!removed.removed) deps.onWorktreeKept?.({ taskId, conversationId, path: worktree.path, branch: worktree.branch });
    }
    if (worktrees.length > 0 && deps.worktreesDir !== undefined) {
      await removeEmptyTaskFolder({ worktreesDir: deps.worktreesDir(), taskId });
    }
  }

  /**
   * What a run may touch.
   *
   * A task that names its folders and repositories gets exactly those, each still inside what this node owns. A task a
   * person asked for in the conversation and that named none gets the node's roots, as it always has. Anything else
   * that named none is refused before a worker exists: work nobody is watching does not get every folder the node knows.
   */
  /**
   * The capabilities a run is briefed with when it is nothing but calls to them: a routine's own, or the one package
   * capability a task a person asked for was parked on. Undefined for a run a folder worker does.
   */
  function capabilityOnlyRefs(
    task: NonNullable<ReturnType<typeof getTask>>,
    capabilityRef: string,
  ): string[] | undefined {
    if (task.origin?.kind === "persistent") return task.origin.capabilityRefs;
    if (task.origin !== undefined && task.origin.kind !== "interactive") return undefined;
    if ((task.resources?.length ?? 0) > 0) return undefined;
    const descriptor = getCapability(deps.conductor, capabilityRef as CapabilityRef, deps.conductor.nodeId);
    return descriptor?.providedBy === undefined ? undefined : [capabilityRef];
  }

  function planRoots(task: NonNullable<ReturnType<typeof getTask>>, capabilityRef: string): RootPlan {
    const resources = task.resources ?? [];
    let plan: Extract<RootPlan, { ok: true }>;
    if (resources.length === 0 && task.origin?.kind !== "persistent" && capabilityOnlyRefs(task, capabilityRef) !== undefined) {
      // A task carried on with one package capability reaches that call and no folder.
      plan = { ok: true, read: [], write: [], repositories: [], scoped: true };
    } else if (resources.length === 0 && task.origin?.kind === "persistent" && task.origin.capabilityRefs !== undefined) {
      // No folder at all: the run reaches only its capabilities, and only those the request was given.
      const envelope = getPersistentIntent(deps.conductor.db, task.origin.intentId)?.envelope;
      const given = new Set<string>(envelope?.capabilities ?? []);
      const beyond = task.origin.capabilityRefs?.find((ref) => !given.has(ref));
      if (beyond !== undefined) return { ok: false, refusal: { code: "worker-failed", detail: `the routine was not given ${beyond}` } };
      plan = { ok: true, read: [], write: [], repositories: [], scoped: true };
    } else if (resources.length === 0) {
      if (task.origin !== undefined && task.origin.kind !== "interactive") {
        return {
          ok: false,
          refusal: { code: "unscoped-background" },
        };
      }
      const roots = [...deps.projectRoots()];
      plan = { ok: true, read: roots, write: [...roots], repositories: [], scoped: false };
    } else {
      plan = { ok: true, read: [], write: [], repositories: [], scoped: true };
      for (const resource of resources) {
        if (resource.kind === "repository") {
          plan.repositories.push(resource.path);
        } else {
          plan.read.push(resource.path);
          if (resource.access === "write") plan.write.push(resource.path);
        }
      }
    }
    // A standing run is followed to where its paths lead now and held to what the request was given. Its worker gets
    // those real folders, so a link pointed elsewhere afterwards changes nothing it may touch. A repository keeps the
    // name the task records, which its worktree and diff go by, while git is run in the folder checked here.
    const origin = task.origin;
    const envelope = origin?.kind === "persistent" ? getPersistentIntent(deps.conductor.db, origin.intentId)?.envelope : undefined;
    // Work a peer handed over is followed the same way: a link must not lead its worker out of the folders this node
    // owns or the peer was allowed, or into this node's data folder.
    const delegated = origin?.kind === "delegated";
    let widened: string | undefined;
    if (origin?.kind === "delegated" || (origin?.kind === "persistent" && envelope !== undefined)) {
      const reach = actionEnvelope(deps.conductor.nodeId, undefined, resources, origin.allowedCategories);
      const real = reach.resources ?? [];
      const dataDir = deps.dataDir;
      // What was allowed still says where the peer could have planted a link after it runs out; only a live one lets
      // a followed link through.
      const recorded = origin.kind === "delegated" ? getPeerAllowance(deps.conductor.db, origin.peerNodeId)?.grant.resources ?? [] : [];
      const allowance = origin.kind === "delegated"
        ? livePeerAllowance(deps.conductor.db, origin.peerNodeId, deps.conductor.now())?.grant.resources ?? []
        : [];
      widened = resources.find((resource, index) =>
        delegated
          ? (dataDir !== undefined && touchesClarkData(real[index]!.path, dataDir)) ||
            (followedWithin(resource.path, real[index]!.path, recorded) && !stillAllowed(real[index]!, allowance))
          // Only the folder and effects are compared here: what else the envelope bounds (capabilities, the node, the
          // budget) is held where the worker is briefed and started, and would read as widening against a bare folder.
          : envelope !== undefined && envelopeWidening(
              { version: reach.version, allowedEffects: reach.allowedEffects, resources: real.slice(index, index + 1) },
              { version: envelope.version, allowedEffects: envelope.allowedEffects, resources: envelope.resources ?? [] },
            ).length > 0,
      )?.path;
      const folders = real.filter((resource) => resource.kind === "folder");
      plan.read = folders.map((resource) => resource.path);
      plan.write = folders.filter((resource) => resource.access === "write").map((resource) => resource.path);
      plan.checkedRepositories = new Map(resources.flatMap((resource, index) =>
        resource.kind === "repository" ? [[resource.path, real[index]!.path] as const] : []));
      // Both the name and the place it led to: either one pointing elsewhere later ends the run.
      plan.held = resources.flatMap((resource, index) => {
        const followed = real[index]!.path;
        return [{ path: resource.path, real: followed }, { path: followed, real: followed }];
      });
    }
    // An owned folder reached through a link owns where it leads too.
    const roots = deps.ownedRoots();
    const owned = ownedResources([...roots, ...roots.map((root) => (root === undefined ? root : resolvedFolder(root)))]);
    const outsideOwnership = widened ?? [...plan.read, ...plan.repositories]
      .find((root) => containingRoot(owned, plan.checkedRepositories?.get(root) ?? root) === undefined);
    if (outsideOwnership !== undefined) {
      return {
        ok: false,
        refusal: { code: "root-not-owned", path: outsideOwnership },
      };
    }
    return plan;
  }

  function settle(
    job: QueuedRun,
    outcome: "succeeded" | "failed" | "uncertain" | "cancelled",
    message: string,
    ran: boolean,
    outputs?: readonly TaskOutputFile[],
    reason?: TaskSettledReason,
    draftLocation?: Pick<ManagedWorktree, "path" | "branch">,
    blocks?: MessageBlock[],
  ): void {
    // Every path reports here straight after `runDispatchedTask` wrote the run's settlement, so from now on nothing this
    // run does can settle the task: an answer to one of its effects has to settle it itself.
    reported.add(job.taskId);
    const task = getTask(deps.conductor.db, job.taskId);
    if (task === undefined) return;
    deps.onSettled({
      taskId: job.taskId,
      conversationId: task.conversationId,
      outcome,
      message,
      ...(reason === undefined ? {} : { reason }),
      ran,
      ...(outputs === undefined || outputs.length === 0 ? {} : { outputs }),
      ...(draftLocation === undefined ? {} : { draftLocation }),
      ...(blocks === undefined ? {} : { blocks }),
    });
  }

  /** The environment `gh` and `git` get for work on ClarkCant: the person's token when they gave `gh` one. */
  function githubEnvironment(): Record<string, string> {
    // Through the broker that records the use; else `gh`'s own sign-in.
    const token = deps.commandDeps?.()?.broker?.environmentFor({ name: GITHUB_TOKEN_SECRET_NAME, consumer: "command:gh" }, "GH_TOKEN");
    return commandEnvironment(token?.ok === true ? token.env : {});
  }

  function ownersLocale(): "vi" | "en" {
    const principalId = deps.ownerPrincipalId?.();
    return principalId === undefined || preferredAppIntentLocale({ db: deps.conductor.db, now: at }, principalId) !== "en" ? "vi" : "en";
  }

  /** Tasks whose publication is under way in this process, so that the follower does not call them interrupted. */
  const publishing = new Set<string>();
  const publishLine = (content: string): MessageBlock => ({ type: "text", format: "plain", content, streaming: false });
  const publicationStopped = (): boolean => emergencyStopActive(coordination()).active;

  /** Every way a publication ends is written down: one with nothing written was interrupted. */
  function recordPublication(principalId: string, taskId: string, what: string, outcome: "done" | "refused"): void {
    appendAuditEvent(deps.conductor.db, {
      auditId: deps.conductor.newId("audit"), principalId, nodeId: deps.conductor.nodeId, kind: "command",
      summary: `task ${taskId}: publication ${what}`, outcome, ref: taskId, at: at(),
    });
  }

  function publicationOf(task: TaskRecord, path: string, head: string) {
    const improvement = task.origin?.kind === "interactive" ? task.origin.coreImprovement : undefined;
    if (improvement === undefined) return undefined;
    return {
      path, head, since: Date.parse(task.createdAt), branch: managedBranchFor(improvement.followUpOf ?? task.taskId), repository: improvement.repository,
      ...(improvement.followUpOf === undefined ? {} : { followUp: true }),
      hypothesisId: improvement.hypothesisId, env: githubEnvironment(), stopped: publicationStopped,
      ...(deps.runGit === undefined ? {} : { git: deps.runGit }),
    };
  }

  const publicationAllowed = (task: TaskRecord, principalId: string) => decideExecution({
    policy: readExecutionPolicy(coordination(), principalId),
    action: { kind: "effect", category: "external-write", operationDigest: `sha256:task-effect:${task.taskId}:publish` },
    intent: executionIntentOf(task.origin),
  });

  function heldPublication(principalId: string, taskId: string, reason: Parameters<typeof heldText>[0]): MessageBlock[] {
    recordPublication(principalId, taskId, `held (${reason})`, "refused");
    return [publishLine(heldText(reason, managedBranchFor(taskId), ownersLocale()))];
  }

  async function send(principalId: string, task: TaskRecord, path: string, head: string, commit: string, agent: string, said: string): Promise<MessageBlock[]> {
    const input = publicationOf(task, path, head);
    if (input === undefined) return [];
    // Never bring back the branch of a pull request that was merged or closed meanwhile.
    if (input.followUp) {
      const check = await checkPullRequest({
        repository: input.repository, branch: input.branch, hypothesisId: input.hypothesisId, env: input.env,
        ...(deps.runGh === undefined ? {} : { run: deps.runGh }),
      });
      if (check.kind !== "found" || check.state !== "OPEN") return heldPublication(principalId, task.taskId, "pull-request-closed");
    }
    const done = await sendImprovement({ ...input, evidence: evidenceOf(task.goal), agent, said, gh: deps.runGh ?? runGh }, commit);
    if (done.kind === "held") return heldPublication(principalId, task.taskId, done.reason);
    recordPublication(principalId, task.taskId, input.followUp ? `pushed to ${input.branch}` : `pushed ${input.branch} and opened a draft pull request`, "done");
    return checkedPullRequest(input.branch, { hypothesisId: input.hypothesisId, repository: input.repository });
  }

  /**
   * Publish what a coding agent did on ClarkCant. The person's command asked for the draft pull request; the policy and
   * the emergency stop are asked again here, at the moment something is to leave the node. Where the policy asks, the
   * person gets a card bound to the reviewed commit, and only their yes on it pushes.
   */
  async function publishAgentImprovement(task: TaskRecord, tree: ManagedWorktree, head: string, agent: string, said: string): Promise<MessageBlock[]> {
    const principalId = deps.ownerPrincipalId?.();
    const input = publicationOf(task, tree.path, head);
    if (input === undefined || principalId === undefined) return [];
    publishing.add(task.taskId);
    try {
      const decision = publicationAllowed(task, principalId);
      if (decision.kind === "deny" || publicationStopped()) return heldPublication(principalId, task.taskId, "policy");
      const review = await reviewImprovement(input);
      if (review.kind === "held") return heldPublication(principalId, task.taskId, review.reason);
      // Work steered by what others wrote on a pull request always waits for the owner to see the commit.
      if (decision.kind === "execute" && !input.followUp) return await send(principalId, task, tree.path, head, review.commit, agent, said);
      const payload = publishPayload({
        taskId: task.taskId, head, commit: review.commit, path: tree.path, branch: input.branch, repository: input.repository, agent, said,
      });
      const vi = ownersLocale() === "vi";
      const description = fitHead(publicationDescription(ownersLocale(), {
        commit: review.commit, branch: input.branch, repository: input.repository, files: review.files, followUp: input.followUp === true,
      }), 2_000);
      const approval = requestApproval(coordination(), {
        operationDigest: publishDigest(payload), operationDescription: description, effectCategory: "external-write", ttlMs: PUBLISH_APPROVAL_TTL_MS,
      });
      recordPublication(principalId, task.taskId, "waits for the owner", "refused");
      return [
        publishLine(input.followUp
          ? vi
            ? "Chưa đẩy gì: công việc này làm theo chữ người khác viết trên pull request, nên bạn duyệt commit trước. Duyệt thẻ dưới đây để đẩy."
            : "Nothing was pushed yet: this work answered text others wrote on the pull request, so you approve the commit first. Approve the card below to push it."
          : vi
            ? "Chưa đẩy gì: chế độ thực thi hiện tại cần bạn duyệt trước. Duyệt thẻ dưới đây để đẩy và mở pull request nháp."
            : "Nothing was pushed yet: the current execution mode needs your approval first. Approve the card below to push and open the draft pull request."),
        {
          type: "approval-card", owner: "host", approvalId: approval.approvalId, operationDescription: description,
          operationDigest: approval.operationDigest, payload, effectCategory: "external-write", expiresAt: approval.expiresAt,
          decider: "user", decision: "pending",
        },
      ];
    } finally {
      publishing.delete(task.taskId);
    }
  }

  /** The owner said yes on the card. Everything is checked again, and only the commit they were shown is pushed. */
  async function publishApproved(payload: PublishPayload): Promise<MessageBlock[]> {
    const principalId = deps.ownerPrincipalId?.();
    const task = getTask(deps.conductor.db, payload.taskId);
    if (principalId === undefined || task === undefined) return [];
    const input = publicationOf(task, payload.path, payload.head);
    if (input === undefined) return [];
    publishing.add(task.taskId);
    try {
      if (publicationAllowed(task, principalId).kind === "deny" || publicationStopped()) return heldPublication(principalId, task.taskId, "policy");
      // Open again until it ends: a restart from here on is reported.
      recordPublication(principalId, task.taskId, "approved", "done");
      const review = await reviewImprovement({ ...input, approved: payload.commit });
      if (review.kind === "held") return heldPublication(principalId, task.taskId, review.reason);
      return await send(principalId, task, payload.path, payload.head, review.commit, payload.agent, payload.said);
    } finally {
      publishing.delete(task.taskId);
    }
  }

  function refusePublication(payload: PublishPayload): MessageBlock[] {
    const principalId = deps.ownerPrincipalId?.();
    return principalId === undefined ? [] : heldPublication(principalId, payload.taskId, "refused");
  }

  /** A node that stopped between a run finishing and its publication says so, once. Nothing is retried on its own. */
  function reportInterruptedPublications(principalId: string, since: string): void {
    const left = allRows<{ task_id: string }>(
      deps.conductor.db,
      `SELECT task_id FROM tasks WHERE state = 'succeeded' AND updated_at >= ?
          AND json_extract(origin, '$.coreImprovement') IS NOT NULL AND json_extract(origin, '$.codingAgent') IS NOT NULL
          AND COALESCE((SELECT summary FROM audit_log WHERE ref = tasks.task_id AND summary LIKE 'task %: publication %'
                         ORDER BY rowid DESC LIMIT 1), 'publication approved') LIKE '%publication approved'`,
      since,
    );
    for (const { task_id: taskId } of left) {
      if (publishing.has(taskId)) continue;
      const vi = ownersLocale() === "vi";
      recordNotification(deps.conductor.db, {
        notificationId: deps.conductor.newId("notice"), principalId, sourceKind: "system", category: "alert", severity: "warning",
        title: vi ? "Chưa mở pull request cải tiến ClarkCant" : "The ClarkCant improvement pull request was not opened",
        body: heldText("interrupted", managedBranchFor(taskId), ownersLocale()),
        dedupKey: `core-pr:${taskId}:unpublished`, at: at(),
      });
      recordPublication(principalId, taskId, "interrupted", "refused");
    }
  }

  /**
   * Follow the pull requests of recent work on ClarkCant: tell the owner in the inbox when checks finish, someone
   * reviews, or it is merged or closed. Each piece of news is recorded once, also across restarts. Nothing is answered,
   * changed or merged.
   */
  async function followPullRequests(): Promise<void> {
    const principalId = deps.ownerPrincipalId?.();
    if (principalId === undefined || !deps.conductor.db.isOpen) return;
    const since = new Date(Date.now() - FOLLOWED_FOR_MS).toISOString();
    reportInterruptedPublications(principalId, since);
    const recent = allRows<{ task_id: string; repository: string; hypothesis_id: string }>(
      deps.conductor.db,
      `SELECT task_id, json_extract(origin, '$.coreImprovement.repository') AS repository,
              json_extract(origin, '$.coreImprovement.hypothesisId') AS hypothesis_id
         FROM tasks WHERE repository IS NOT NULL AND state = 'succeeded' AND json_extract(origin, '$.coreImprovement.followUpOf') IS NULL
          AND (updated_at >= ? OR task_id IN (SELECT json_extract(origin, '$.coreImprovement.followUpOf') FROM tasks WHERE updated_at >= ?))`,
      since, since,
    );
    for (const row of recent) {
      const check = await checkPullRequest({
        repository: row.repository, branch: managedBranchFor(row.task_id), hypothesisId: row.hypothesis_id,
        env: githubEnvironment(), ...(deps.runGh === undefined ? {} : { run: deps.runGh }),
      });
      const news = pullRequestNews(check, ownersLocale());
      if (news === undefined || closing || !deps.conductor.db.isOpen) continue;
      const dedupKey = `core-pr:${row.task_id}:${news.signature}`;
      // Once the checks have ended, what the description says was verified can be set against them. Asked once per news.
      const claims = check.kind === "found" && check.checks.pending === 0 && check.state === "OPEN" &&
          oneRow(deps.conductor.db, "SELECT 1 AS found FROM notifications WHERE dedup_key = ?", dedupKey) === undefined
        ? await verified(check, row.repository, ownersLocale())
        : "";
      if (closing || !deps.conductor.db.isOpen) continue;
      // What the owner can do about a failed check or a request for changes, which is theirs alone to ask for.
      const next = news.failed
        ? ownersLocale() === "vi" ? ` Để gửi lại cho một công cụ viết mã, gõ /improvements fix ${row.task_id}` : ` To send this back to a coding agent, type /improvements fix ${row.task_id}`
        : "";
      recordNotification(deps.conductor.db, {
        notificationId: deps.conductor.newId("notice"), principalId, sourceKind: "system",
        category: news.failed ? "alert" : "result", severity: news.failed ? "warning" : "info",
        title: news.title, body: `${news.body}${claims === "" ? "" : ` ${claims}`}${next}`, dedupKey, at: at(),
      });
    }
  }
  const follower = setInterval(() => void followPullRequests().catch(() => undefined), FOLLOW_EVERY_MS);
  follower.unref();
  // Once soon after start, so that what a restart interrupted is not ten minutes of silence.
  const firstFollow = setTimeout(() => void followPullRequests().catch(() => undefined), 5_000);
  firstFollow.unref();

  /** The host's line setting a description's verification claims against the checks and their steps. */
  async function verified(check: Extract<PullRequestCheck, { kind: "found" }>, repository: string, locale: "vi" | "en"): Promise<string> {
    if (check.claims.length === 0) return "";
    const steps = await checkedSteps({
      repository, env: githubEnvironment(), jobIds: check.ran.flatMap(({ jobId }) => (jobId === undefined ? [] : [jobId])),
      ...(deps.runGh === undefined ? {} : { run: deps.runGh }),
    });
    return claimsText(check.claims, [...check.ran, ...steps], locale);
  }

  /** What GitHub says about the pull request a core-improvement run was to open, as a line under its report. */
  async function checkedPullRequest(branch: string, improvement: { hypothesisId: string; repository: string }): Promise<MessageBlock[]> {
    const check = await checkPullRequest({
      repository: improvement.repository,
      branch,
      hypothesisId: improvement.hypothesisId,
      env: githubEnvironment(),
      ...(deps.runGh === undefined ? {} : { run: deps.runGh }),
    });
    const principalId = deps.ownerPrincipalId?.();
    const locale = principalId === undefined ? "vi" : preferredAppIntentLocale({ db: deps.conductor.db, now: at }, principalId) ?? "vi";
    const claims = check.kind === "found" && check.checks.pending === 0 && check.checks.passed + check.checks.failed > 0
      ? await verified(check, improvement.repository, locale)
      : "";
    const content = [pullRequestText(check, branch, locale), ...(claims === "" ? [] : [claims])].join(" ");
    return [{ type: "text", format: "plain", content, streaming: false }];
  }

  return {
    publishApproved,
    refusePublication,
    githubAccess: () => ({
      env: githubEnvironment(),
      ...(deps.runGh === undefined ? {} : { gh: deps.runGh }),
      ...(deps.runGit === undefined ? {} : { git: deps.runGit }),
    }),
    ...(deps.scheduledProjects ? {
      scheduledProjectWait: localWait,
    } : {}),
    asksBeforeRunning({ taskId, capabilityRef, executionNodeId }) {
      try {
        const { db, nodeId, newId } = deps.conductor;
        const task = getTask(db, taskId);
        const principalId = deps.ownerPrincipalId?.();
        const descriptor = getCapability(deps.conductor, capabilityRef as CapabilityRef, executionNodeId);
        if (!task || !principalId || !descriptor || descriptor.effectCategory === "read") return false;
        const scheduled = isScheduledProject(deps, task);
        // A routine on the built-in worker is refused where it would be asked, so it never waits.
        if (!scheduled && task.origin?.kind === "persistent" && descriptor.readiness.authorized !== true) return false;
        const digest = taskEffectDigest(taskId, capabilityRef);
        const decision = dispatchPolicy(
          readExecutionPolicy({ db, now: at }, principalId), descriptor.effectCategory, digest, scheduled,
          executionIntentOf(task.origin),
        );
        return decision.kind === "ask" &&
          !authorizingGrant(db, { db, nodeId, now: at, newId }, { taskId }, digest);
      } catch {
        // Unknown is not "will ask": the dispatcher reports what actually happens.
        return false;
      }
    },
    builtInWorkerReady(capabilityRef) {
      if (!deps.conductor.db.isOpen || deps.workerModel?.available() !== true) return false;
      if (capabilityRef !== READ_FILE_QUESTION.ref && capabilityRef !== CONTROLLED_CODE_TASK.ref) return false;
      const runner = getCapability(deps.conductor, capabilityRef as CapabilityRef, deps.conductor.nodeId);
      return runner?.providedBy === undefined && runner?.readiness.installed === true && runner.readiness.loaded &&
        Boolean(runner.readiness.lastProbeAt);
    },
    dispatch(input) {
      // A delayed peer callback can arrive after shutdown closed storage. Boot recovery owns the persisted task.
      if (!deps.conductor.db.isOpen) return false;
      const job: QueuedRun = {
        taskId: input.taskId,
        capabilityRef: input.capabilityRef,
        executionNodeId: input.executionNodeId,
        ...(input.authorizedByApprovalId === undefined ? {} : { authorizedByApprovalId: input.authorizedByApprovalId }),
      };
      if (closing) {
        void track(refuse(job, { code: "shutting-down" }));
        return false;
      }
      const waiting: Waiting = { ...job, queuedAt: at(), exclusive: exclusiveCapability(getTask(deps.conductor.db, job.taskId), job) };
      if (queue.length >= maxQueued && (running >= maxConcurrent || waitsItsTurn(waiting))) {
        void track(refuse(job, { code: "queue-full", running, waiting: queue.length }));
        return false;
      }
      queue.push(waiting);
      pump();
      const task = queue.includes(waiting) ? getTask(deps.conductor.db, job.taskId) : undefined;
      if (task !== undefined) {
        waiting.noted = true;
        journal((j) => { j.taskQueued({ workId: job.taskId, conversationId: task.conversationId, title: task.goal }); });
      }
      return true;
    },
    stopAll() {
      const stopped = new Set<string>();
      for (const [taskId, entry] of active) {
        if (reported.has(taskId)) continue;
        stopped.add(taskId);
        stopping.add(taskId);
        // The host can confirm a stop before submission. Once submitted the effect ledger decides what is known.
        if (entry.hostRun && !entry.capture.signal.aborted) cancelTask(deps.conductor, taskId, { executingHere: true });
        entry.capture.abort();
      }
      for (const { taskId, child, agent } of liveChildren.values()) {
        stopped.add(taskId);
        stopping.add(taskId);
        void (agent === undefined ? stopTree(child) : agent.stop());
        stopEffectsOf(taskId);
      }
      // A queued task is failed with a reason rather than dropped: dropped, it would stay `dispatched` with nothing
      // behind it, which is the state this module exists to end.
      for (const job of [...queue]) {
        leaveQueue(job);
        void track(refuse(job, { code: "stopped-before-start" }));
      }
      return stopped.size;
    },
    stop(taskId) {
      const queued = queue.find((job) => job.taskId === taskId);
      if (queued !== undefined) {
        leaveQueue(queued);
        void track(refuse(queued, { code: "stopped-before-start" }));
        return true;
      }
      if (!active.has(taskId)) return false;
      stopping.add(taskId);
      active.get(taskId)?.capture.abort();
      for (const entry of liveChildren.values()) {
        if (entry.taskId !== taskId) continue;
        void (entry.agent === undefined ? stopTree(entry.child) : entry.agent.stop());
      }
      // The commands its worker asked the host to run are the task's too, and a stop that left them running would
      // leave the effect the person meant to end still happening. Its browser takes no further action either.
      stopEffectsOf(taskId);
      return true;
    },
    holds(taskId) {
      return active.has(taskId) || queue.some((job) => job.taskId === taskId);
    },
    reportPending(taskId) {
      return (active.has(taskId) && !reported.has(taskId)) || queue.some((job) => job.taskId === taskId);
    },
    ready(capabilityRef) {
      return !closing && deps.conductor.db.isOpen && queue.length < maxQueued &&
        ![...active.values(), ...queue].some((job) => job.capabilityRef === capabilityRef);
    },
    runningEdits(conversationId) {
      return [...liveChildren.values()].flatMap(({ edit }) =>
        !closing && edit?.conversationId === conversationId && !stopping.has(edit.taskId) && edit.ready() ? [edit] : []);
    },
    runningAgents(conversationId) {
      return [...liveChildren.values()].flatMap(({ agent }) =>
        !closing && agent?.conversationId === conversationId && !stopping.has(agent.taskId) ? [agent] : []);
    },
    agentWords(taskId) {
      const agent = stopping.has(taskId) ? undefined : [...liveChildren.values()].find((child) => child.agent?.taskId === taskId)?.agent;
      const words = agent?.lastWords();
      return agent === undefined || words === undefined ? undefined : { agent: agent.name, words };
    },
    decideAgentRequest: (input) => agentRequests.decide(input),
    work() {
      const view = (taskId: string, state: "running" | "queued", startedAt: string, position?: number): WorkView => {
        const task = getTask(deps.conductor.db, taskId);
        const runtimeId = task && codingAgentOf(task)?.runtimeId;
        const agent = runtimeId && deps.codingAgents?.agents.find(({ adapter }) => adapter.runtimeId === runtimeId)?.adapter.displayName;
        return {
          workId: taskId,
          kind: "task",
          title: (task?.goal ?? taskId).slice(0, 200),
          state,
          ...(agent ? { agent } : {}),
          ...(task === undefined ? {} : { conversationId: task.conversationId }),
          startedAt,
          ...(position === undefined ? {} : { position }),
        };
      };
      return [
        ...[...active.entries()].map(([taskId, entry]) => view(taskId, "running", entry.startedAt)),
        ...queue.map((job, index) => view(job.taskId, "queued", job.queuedAt, index + 1)),
      ];
    },
    runningCount: () => running,
    queuedCount: () => queue.length,
    // With a worker free, whatever is queued waits for a capability of its own and is in nobody else's way.
    hasFreeWorker: () => !closing && running < maxConcurrent,
    takesOneMore: () => !closing && queue.length < maxQueued,
    workersRunAModel: () => deps.workerModel?.available() === true,
    workersCallTools: async () => {
      if (deps.workerModel?.available() !== true || deps.workerModel.toolCalls === undefined) return undefined;
      return await deps.workerModel.toolCalls().catch(() => undefined);
    },
    followPullRequests,
    close() {
      closing = true;
      clearInterval(follower);
      clearTimeout(firstFollow);
      clearTimeout(wake);
    },
    killAllNow() {
      for (const { child } of liveChildren.values()) {
        if (child.pid !== undefined) signalTree(child.pid, "SIGKILL", child);
      }
    },
    async drain(timeoutMs) {
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
        timer.unref?.();
      });
      try {
        // A run that ends can start the next queued one, so the set is read again until it stays empty.
        while (inFlight.size > 0) {
          const drained = await Promise.race([Promise.allSettled([...inFlight]).then(() => true as const), timedOut]);
          if (!drained) return false;
        }
        return true;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
  };
}

/**
 * Decide an approval a dispatched task raised through the gate above.
 *
 * Unlike `decideApprovalForNode` (the command-approval route), there is no card whose payload has to be found
 * first: the operation is named entirely by the approval row itself, and `decideApproval` re-checks the digest
 * the caller says it saw against the one stored, the same binding a card gives a command. What this adds is the
 * task match — an approval belongs to exactly one task, checked before the decision is written rather than
 * after, so a caller cannot decide a different task's approval by guessing its id — and, on a grant, turning the
 * decision into the re-dispatch it exists to unblock: the capability the digest names is read back out of it and
 * queued again on the task's execution node, this time authorized by the gate above.
 *
 * The task is loaded and checked *before* `decideApproval` is called, not after: a missing task or one that has
 * already left `waiting_approval` (cancelled, already resumed, timed out some other way) refuses the request
 * before anything is written, rather than committing a decision for a task that can no longer act on it.
 *
 * `redispatched` is `false` rather than a failure when a grant cannot be turned into a run — the task no longer
 * has an execution node, this node was not wired with a dispatcher at all (a fixture node, per
 * `TaskDispatcherDeps.ownerPrincipalId`'s own doc comment), or the dispatcher itself refused the job (closing,
 * or already at its queue limit) — because the decision itself still succeeded and must not be reported as
 * failed, and a caller must not claim work is running that was in fact refused.
 */
export function decideTaskApprovalForNode(
  deps: {
    coordination: CoordinationDeps;
    /** Absent on a node that never wired a dispatcher (a fixture node); a grant is then recorded but not run. */
    dispatch?: (input: {
      taskId: string;
      capabilityRef: string;
      executionNodeId: string;
      authorizedByApprovalId: string;
    }) => boolean;
    /** Whether a task for this capability could start now (`TaskDispatcher.ready`). Absent never holds one back. */
    ready?: (capabilityRef: string) => boolean;
  },
  input: {
    taskId: string;
    approvalId: string;
    decision: "granted" | "denied";
    decidingPrincipal: Principal;
    /** Digest the approver actually saw, so an approved operation cannot be swapped for a different one. */
    seenOperationDigest: string;
  },
):
  /** `waitsItsTurn`: allowed, and started by `releaseIsolationWaiters` once the work ahead of it has ended. */
  | { ok: true; conversationId: string; redispatched: boolean; waitsItsTurn?: true }
  | { ok: false; code: string; message: string; conversationId?: string } {
  const row = oneRow<{ task_id: string | null }>(
    deps.coordination.db,
    "SELECT task_id FROM approvals WHERE approval_id = ?",
    input.approvalId,
  );
  if (row === undefined) {
    return { ok: false, code: "APPROVAL_FORGED", message: "approval does not exist" };
  }
  if (row.task_id !== input.taskId) {
    return { ok: false, code: "APPROVAL_FORGED", message: "that approval does not belong to this task" };
  }

  const task = getTask(deps.coordination.db, input.taskId);
  if (task === undefined) {
    return { ok: false, code: "TASK_NOT_FOUND", message: "the task this approval belonged to no longer exists" };
  }
  if (task.state !== "waiting_approval") {
    return {
      ok: false,
      code: "TASK_NOT_WAITING",
      message: `task ${input.taskId} is ${task.state}, not waiting for an approval; the decision was not recorded`,
    };
  }

  /*
   * The decision and the task's move out of `waiting_approval` commit together: a node that goes down between them must
   * not leave a spent approval on a task that nothing will ever resume. The dispatch itself follows the commit; a node
   * that goes down before the run starts finds the allowed task at its next boot (`work-recovery.ts`).
   */
  // The work behind the question changed while it waited: the yes would be for something else, so the task stops.
  if (input.decision === "granted" && !approvalStillMeant(deps.coordination.db, input.approvalId, task)) {
    applyTaskEvent(deps.coordination, input.taskId, "run.approval_expired");
    return {
      ok: false,
      code: "INTENT_CHANGED",
      message: "what this work was for changed since it asked, so nothing was approved and the task stopped",
      conversationId: task.conversationId,
    };
  }

  let resumable: string | undefined;
  let waitsItsTurn = false;
  const decided = transaction(deps.coordination.db, () => {
    const result = decideApprovalWithinTransaction(deps.coordination, {
      approvalId: input.approvalId as ApprovalId,
      decision: input.decision,
      decidingPrincipal: input.decidingPrincipal,
      seenOperationDigest: input.seenOperationDigest,
    });
    if (!result.ok) {
      // The approval expired between the person opening it and deciding it. Nobody decided anything, but the task must
      // not be left waiting on a deadline that has already passed - it is settled the same way a denial is.
      if (result.code === "APPROVAL_EXPIRED") applyTaskEvent(deps.coordination, input.taskId, "run.approval_expired");
      return result;
    }
    if (input.decision === "denied") {
      // Terminal, not parked: there is no path left to resume this task on, and leaving it `waiting_approval`
      // after the one thing it was waiting for was refused would strand it there for good.
      applyTaskEvent(deps.coordination, input.taskId, "run.approval_denied");
      return result;
    }
    const capabilityRef = capabilityAllowedBy(input.taskId, result.approval.operationDigest);
    if (capabilityRef === undefined || deps.dispatch === undefined || task.executionNodeId === undefined) return result;
    if (readIsolationQuestion(result.approval.operationDigest) !== undefined && deps.ready?.(capabilityRef) === false) {
      waitsItsTurn = true;
      return result;
    }
    if (markAllowed(deps.coordination, input.taskId)) resumable = capabilityRef;
    return result;
  });
  if (!decided.ok) {
    return {
      ok: false,
      code: decided.code,
      message: decided.message,
      ...(decided.code === "APPROVAL_EXPIRED" ? { conversationId: task.conversationId } : {}),
    };
  }

  if (waitsItsTurn) return { ok: true, conversationId: task.conversationId, redispatched: false, waitsItsTurn: true };
  if (resumable === undefined || deps.dispatch === undefined || task.executionNodeId === undefined) {
    return { ok: true, conversationId: task.conversationId, redispatched: false };
  }
  const accepted = deps.dispatch({
    taskId: input.taskId,
    capabilityRef: resumable,
    executionNodeId: task.executionNodeId,
    authorizedByApprovalId: input.approvalId,
  });
  return { ok: true, conversationId: task.conversationId, redispatched: accepted };
}

/**
 * The capability a granted task approval lets run. The gate wrote the digest as
 * `sha256:task-effect:<taskId>:<capabilityRef>`, so it is read back out of it rather than stored a second time; what
 * follows a `#` says how far a coding agent was to reach. An isolation question names what it covers instead.
 */
export function capabilityAllowedBy(taskId: string, operationDigest: string): string | undefined {
  const prefix = `sha256:task-effect:${taskId}:`;
  return operationDigest.startsWith(prefix)
    ? operationDigest.slice(prefix.length).split("#")[0]
    : readIsolationQuestion(operationDigest)?.covers;
}

/**
 * Move a task the person allowed from `waiting_approval` back to `running`, ready to be queued. The gate parked it
 * without touching its run, so it goes back through `dispatched`. Either step can legally fail - the task moved on
 * while the approval sat pending - which is "granted but not re-run", never a failed decision.
 */
function markAllowed(coordination: CoordinationDeps, taskId: string): boolean {
  return (
    applyTaskEvent(coordination, taskId, "run.approval_granted").ok &&
    applyTaskEvent(coordination, taskId, "dispatch.acknowledged").ok
  );
}

/** Send a task the person allowed back to its executor. False when it has moved on, or the dispatcher refused it. */
export function resumeParkedTask(
  deps: { coordination: CoordinationDeps; dispatch: TaskDispatcher["dispatch"] },
  job: { taskId: string; capabilityRef: string; executionNodeId: string; authorizedByApprovalId: string },
): boolean {
  if (!transaction(deps.coordination.db, () => markAllowed(deps.coordination, job.taskId))) return false;
  return deps.dispatch(job);
}
