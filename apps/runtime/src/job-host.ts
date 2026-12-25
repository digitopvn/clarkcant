import {
  type AppIntentLocale,
  JOB_LIMITS,
  type JobOwner,
  type JobRecord,
  type JobStatus,
  type Instant,
  nowInstant,
  type CapabilityRef,
} from "@clarkcant/contracts";
import {
  failInterruptedJobs,
  getJob,
  getOwnedJob,
  insertJob,
  listOpenJobs,
  listOwnedJobs,
  transitionJob,
  updateJobProgress,
  type Database,
} from "@clarkcant/storage";

import { getCapability } from "@clarkcant/core";
import type { WorkSupervisor } from "./work-supervisor.ts";
import type { McpToolResult } from "@clarkcant/mcp-adapters";
import type { ArtifactBrokerDeps } from "./artifact-broker.ts";
import { storeJobResultArtifacts } from "./job-result-artifacts.ts";
import { noticeText } from "./notice-text.ts";
import { ServiceCallError } from "./service-host.ts";

export interface JobRunOutcome {
  status: Extract<JobStatus, "completed" | "failed" | "cancelled">;
  output?: string;
  error?: string;
  sent?: boolean;
}

/** One package's own job limit, from its granted resource profile, inside the node's. */
export interface PackageJobScope {
  packageId: string;
  maxActive: number;
  /** The largest file a result may keep as an artifact; never above `ARTIFACT_LIMITS.maxBytes`. */
  artifactMaxBytes?: number;
}

export interface PackageJobHost {
  /** Whether a job can start now: the node is under its limit, and, with a scope, so is that package. */
  canAdmit(scope?: PackageJobScope): boolean;
  start(input: {
    job: Omit<JobRecord, "status" | "resultRefs" | "createdAt" | "startedAt" | "endedAt" | "progress" | "error" | "output">;
    scope?: PackageJobScope;
    run: (signal: AbortSignal, onProgress: (progress: { current: number; total?: number; message?: string }) => void) => Promise<McpToolResult>;
    onSettled?: (outcome: JobRunOutcome) => void;
  }): JobRecord;
  get(jobId: string, owner: JobOwner): JobRecord | undefined;
  /** The newest jobs one owner started, newest first. */
  list(owner: JobOwner, limit: number): JobRecord[];
  cancel(jobId: string, owner: JobOwner): boolean;
  subscribe(jobId: string, owner: JobOwner, listener: (job: JobRecord) => void): () => void;
  stopAll(): number;
  recover(): number;
}

const MAX_ACTIVE_JOBS = 4;

/** The most characters of a service's own words a failed job keeps. */
const VERDICT_CHARS = 400;

/**
 * What a service said when its tool answered with an error, without the transport's prefix, as one bounded line.
 *
 * The words are the package's, shown to the person beside host text, so they are cleaned the way other untrusted text a
 * host surface shows is: a control character becomes a space, and a format character (a bidi override, a zero-width
 * joiner or space) is removed, so the service cannot reorder or hide what is read next to it. Curly quotes become
 * straight ones, so the quotes the host puts around the words always mark where they start and end.
 */
export function serviceVerdict(message: string): string {
  const said = message
    .replace(/^mcp tool \S+ reported an error: /, "")
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\p{Cf}+/gu, "")
    .replace(/[“”]/gu, '"')
    .replace(/\s+/gu, " ")
    .trim();
  // Cut by code point, so a cut never leaves half of a surrogate pair.
  return [...said].slice(0, VERDICT_CHARS).join("").trim();
}

/** The failed job's error when its service answered with its own verdict: the words quoted, the host's sentence around them. */
function serviceFailure(message: string): string {
  const said = serviceVerdict(message);
  return said === ""
    ? "The package service reported an error without saying what failed. Its effect may have happened; review before retrying."
    : `The package service reported an error: “${said}”. Its effect may have happened; review before retrying.`;
}
const NAMED_RESULTS = 3;
/** The least time between two progress writes of one job; widgets read it once a second. */
const PROGRESS_INTERVAL_MS = 250;

/**
 * The note a finished job leaves in its conversation: which capability, what it produced by name, and what to do next.
 * Words never claim more than the job record holds; a stopped or failed job that was sent may still have had its effect.
 * Worded in `language`, the owner's; Vietnamese when none is named.
 */
export function jobEndNotice(
  job: Pick<JobRecord, "capabilityRef" | "status" | "resultRefs">,
  outcome: Pick<JobRunOutcome, "status" | "sent">,
  language: AppIntentLocale = "vi",
  name?: string,
): string {
  const say = noticeText(language).packageJobEnded;
  const ref = name === undefined ? say.unnamed : `“${name}”`;
  if (outcome.status === "completed") {
    if (job.resultRefs.length === 0) return say.completed(ref);
    const names = job.resultRefs.slice(0, NAMED_RESULTS).map((result) => `“${result.name}”`).join(", ");
    return say.produced(ref, names, Math.max(0, job.resultRefs.length - NAMED_RESULTS), job.resultRefs.length);
  }
  if (outcome.sent === false) return say.notSent(ref);
  if (outcome.status === "cancelled") return say.stopped(ref);
  return say.failed(ref);
}

/** What the package calls this work, which is how a person knows it; nothing when this node no longer has it. */
export function capabilityName(db: Database, nodeId: string, ref: CapabilityRef): string | undefined {
  const summary = getCapability({ db, nodeId }, ref, nodeId)?.summary.trim().replace(/[.。]+$/u, "");
  return summary === "" ? undefined : summary;
}

function quotedCapabilityName(db: Database, nodeId: string, ref: CapabilityRef, language: AppIntentLocale): string {
  const name = capabilityName(db, nodeId, ref);
  return name === undefined ? noticeText(language).packageJobEnded.unnamed : `“${name}”`;
}

export function createPackageJobHost(input: {
  db: Database;
  nodeId: string;
  nodeBootId: string;
  newId: (prefix: string) => string;
  supervisor: WorkSupervisor;
  /**
   * How a job ended, said in its conversation. `job` is the ended record, so a caller can point an inbox notice at it;
   * `language` is the one `text` was worded in, so a notice's title can be worded in the same one.
   */
  report?: (conversationId: string, text: string, job: Pick<JobRecord, "jobId" | "status">, language: AppIntentLocale) => void;
  /** The owner's interface language, read each time a job's ending is worded. Absent is Vietnamese, as for all host text. */
  language?: () => AppIntentLocale;
  now?: () => Instant;
  maxActiveJobs?: number;
  artifactBroker?: ArtifactBrokerDeps;
}): PackageJobHost {
  const now = input.now ?? nowInstant;
  const active = new Map<string, AbortController>();
  /** The package of each active job, so a package's own limit counts only its jobs. */
  const activePackage = new Map<string, string>();
  const listeners = new Map<string, Set<(job: JobRecord) => void>>();
  const capacity = input.maxActiveJobs ?? MAX_ACTIVE_JOBS;

  const publish = (job: JobRecord): void => {
    for (const listener of listeners.get(job.jobId) ?? []) {
      try {
        listener(job);
      } catch {
        // A stale frame listener cannot prevent other observers or the durable terminal transition from being seen.
      }
    }
  };
  const finish = (jobId: string, outcome: JobRunOutcome, resultRefs: JobRecord["resultRefs"] = []): JobRecord | undefined => {
    const at = now();
    const changed = transitionJob(input.db, {
      jobId,
      status: outcome.status,
      at,
      resultRefs: outcome.status === "completed" ? resultRefs : [],
      ...(outcome.status === "completed" && outcome.output !== undefined ? { output: outcome.output.slice(0, JOB_LIMITS.outputChars) } : {}),
      ...(outcome.error === undefined ? {} : { error: outcome.error.slice(0, 800) }),
    });
    const job = getJob(input.db, jobId);
    if (!changed || job === undefined) return undefined;
    publish(job);
    if (job.conversationId !== undefined) {
      try {
        const language = input.language?.() ?? "vi";
        input.report?.(job.conversationId, jobEndNotice(job, outcome, language, capabilityName(input.db, input.nodeId, job.capabilityRef)), job, language);
      } catch {
        // Reporting is best effort; the persisted job and effect ledger remain authoritative.
      }
    }
    return job;
  };

  const packageActive = (packageId: string): number => {
    let count = 0;
    for (const owner of activePackage.values()) if (owner === packageId) count += 1;
    return count;
  };

  input.supervisor.addSource({
    kind: "job",
    list: () => listOpenJobs(input.db, input.nodeId).map((job) => ({
      workId: job.jobId,
      kind: "job",
      title: capabilityName(input.db, input.nodeId, job.capabilityRef) ?? job.capabilityRef,
      state: job.status === "queued" ? "queued" : "running",
      ...(job.conversationId === undefined ? {} : { conversationId: job.conversationId }),
      startedAt: job.startedAt ?? job.createdAt,
    })),
    cancel: (jobId) => {
      const controller = active.get(jobId);
      if (controller === undefined) return false;
      controller.abort(new Error("stopped by the person"));
      return true;
    },
  });

  return {
    canAdmit: (scope) => active.size < capacity && (scope === undefined || packageActive(scope.packageId) < scope.maxActive),
    start({ job: draft, scope, run, onSettled }) {
      if (active.size >= capacity) throw new Error("the node is at its active package job limit; this job was not sent");
      if (scope !== undefined && packageActive(scope.packageId) >= scope.maxActive) {
        throw new Error("the package is at its active job limit; this job was not sent");
      }
      const at = now();
      const job = {
        ...draft,
        status: "queued" as const,
        resultRefs: [],
        createdAt: at as JobRecord["createdAt"],
      };
      insertJob(input.db, { ...job, nodeBootId: input.nodeBootId });
      transitionJob(input.db, { jobId: job.jobId, status: "running", at });
      const running = getJob(input.db, job.jobId);
      if (running === undefined) throw new Error("the node saved no record for the accepted job");
      const controller = new AbortController();
      let dispatched = false;
      let lastProgressAt = 0;
      active.set(job.jobId, controller);
      if (scope !== undefined) activePackage.set(job.jobId, scope.packageId);
      publish(running);
      const reportSettled = (outcome: JobRunOutcome, refs: JobRecord["resultRefs"] = []): void => {
        if (finish(job.jobId, outcome, refs) === undefined) return;
        try {
          onSettled?.(outcome);
        } catch {
          // A caller's ledger callback cannot change the service answer or rewrite a terminal job.
        }
      };
      void Promise.resolve().then(() => {
        if (controller.signal.aborted) throw controller.signal.reason;
        dispatched = true;
        return run(controller.signal, (progress) => {
          // A service may report as often as it likes; the node keeps at most a few a second, and always the last step.
          const reportedAt = Date.now();
          const last = progress.total !== undefined && progress.current >= progress.total;
          if (!last && reportedAt - lastProgressAt < PROGRESS_INTERVAL_MS) return;
          lastProgressAt = reportedAt;
          if (!updateJobProgress(input.db, { jobId: job.jobId, progress, at: now() })) return;
          const current = getJob(input.db, job.jobId);
          if (current !== undefined) publish(current);
        });
      }).then((result) => {
        const files = result.files ?? [];
        let captured: { refs: JobRecord["resultRefs"]; omitted: boolean } = { refs: [], omitted: files.length > 0 };
        try {
          if (input.artifactBroker !== undefined) {
            captured = storeJobResultArtifacts(input.artifactBroker, running, files, scope?.artifactMaxBytes);
          }
        } catch {
          // The service answered; a host file-storage error does not make its effect uncertain.
          captured.omitted = files.length > 0;
        }
        const output = [result.content, captured.omitted
          ? "Some service files could not be retained as artifacts; the remaining results are still available."
          : ""].filter(Boolean).join("\n").slice(0, JOB_LIMITS.outputChars);
        reportSettled({ status: "completed", output }, captured.refs);
      }, (cause: unknown) => {
        const cancelled = controller.signal.aborted;
        const sent = cause instanceof ServiceCallError ? cause.sent : dispatched;
        const outcome: JobRunOutcome = {
          status: cancelled ? "cancelled" : "failed",
          sent,
          error: !sent
            ? "The service request was not sent. Nothing ran; this job can be tried again."
            : cancelled
            ? "The service was told to cancel, but it may already have completed its effect; review before retrying."
            : cause instanceof ServiceCallError && cause.code === "SERVICE_TOOL_FAILED"
            // The service's own verdict, so the widget can say what failed; bounded like the rest of the record.
            ? serviceFailure(cause.message)
            : "The package service did not complete the job. Its effect may have happened; review before retrying.",
        };
        reportSettled(outcome);
      }).catch(() => {
        // Recording the ending itself failed (a full or locked database). The job stays open in storage, so the next
        // boot's recovery marks it interrupted with a may-have-run explanation; nothing is retried here.
      }).finally(() => {
        active.delete(job.jobId);
        activePackage.delete(job.jobId);
      });
      return running;
    },
    get: (jobId, owner) => getOwnedJob(input.db, jobId, owner),
    list: (owner, limit) => listOwnedJobs(input.db, owner, limit),
    cancel(jobId, owner) {
      if (getOwnedJob(input.db, jobId, owner) === undefined) return false;
      const controller = active.get(jobId);
      if (controller === undefined) return false;
      controller.abort(new Error("stopped by the originating widget"));
      return true;
    },
    subscribe(jobId, owner, listener) {
      if (getOwnedJob(input.db, jobId, owner) === undefined) return () => undefined;
      const subscribers = listeners.get(jobId) ?? new Set();
      subscribers.add(listener);
      listeners.set(jobId, subscribers);
      const current = getOwnedJob(input.db, jobId, owner);
      if (current !== undefined) listener(current);
      return () => {
        subscribers.delete(listener);
        if (subscribers.size === 0) listeners.delete(jobId);
      };
    },
    stopAll() {
      let stopped = 0;
      for (const controller of active.values()) {
        controller.abort(new Error("stopped by emergency stop"));
        stopped += 1;
      }
      return stopped;
    },
    recover() {
      const interrupted = listOpenJobs(input.db, input.nodeId, input.nodeBootId);
      const count = failInterruptedJobs(input.db, { nodeId: input.nodeId, currentBootId: input.nodeBootId, at: now() });
      for (const job of interrupted) {
        if (job.conversationId === undefined) continue;
        try {
          const language = input.language?.() ?? "vi";
          input.report?.(
            job.conversationId,
            noticeText(language).packageJobEnded.interrupted(quotedCapabilityName(input.db, input.nodeId, job.capabilityRef, language)),
            { jobId: job.jobId, status: "failed" },
            language,
          );
        } catch {
          // The job is already marked failed; one note that cannot be written must not stop the rest of recovery.
        }
      }
      return count;
    },
  };
}
