import { nowInstant, type Instant, type Principal } from "@clarkcant/contracts";
import { applyTaskEvent, getPreference, readExecutionPolicy, settleDispatchedTask, readPersonalInstructions } from "@clarkcant/core";
import { getTask, imageEditOfTask, listSecretMetadata } from "@clarkcant/storage";

import { withholdFromChildren } from "../child-env.ts";
import { answerApprovalDecision, answerUncertain } from "../delegation-handlers.ts";
import { releaseFollowUps } from "../coding-agents/follow-up.ts";
import { interruptedAgentText, recoverCodingAgentRuns } from "../coding-agents/recovery.ts";
import { durablePilotEnabled } from "../durable-pilot-flag.ts";
import { ownerHostText, ownerLocale } from "../host-text.ts";
import { noticeText } from "../notice-text.ts";
import { tryRecordNodeNotice } from "../notices.ts";
import { machineBootId } from "../process-tree.ts";
import { recoverReadmeTasks } from "../readme-task-recovery.ts";
import { appendHostReply, startBackgroundWork } from "../routes/conversations.ts";
import { createPackageJobHost, type PackageJobHost } from "../job-host.ts";
import { listRunningCommands, setCommandJournal, stopCommand } from "../run-command.ts";
import type { NodeServices } from "../services.ts";
import { taskDispatchReports } from "../task-reporting.ts";
import { dispatchRefusalMessage } from "../task-settled-text.ts";
import { createWorkJournal, type NodeWorkJournal } from "../work-journal.ts";
import { capabilityAllowedBy, resumeParkedTask } from "../task-dispatch.ts";
import { recoverUnfinishedWork, type AllowedTask, type WorkRecoveryReport } from "../work-recovery.ts";
import {
  backgroundDeadlineFromEnv,
  configureNodeWork,
  createWorkSupervisor,
  normalizeBackgroundLimit,
  type WorkSource,
  type WorkSupervisor,
} from "../work-supervisor.ts";

/**
 * Give the node its work supervisor, its journal, and the rule for what a child inherits.
 *
 * Called once from `main.ts`, after the services exist and before anything can start work: a command run in the
 * first second has to be journaled like every later one, and a shell opened in the first second must already have the
 * node's keys withheld. The recovery pass is returned rather than run here, because it reports into conversations and
 * re-submits background work, which needs the turn control `wireRuntime` publishes after this.
 */
export interface NodeWork {
  supervisor: WorkSupervisor;
  journal: NodeWorkJournal;
  packageJobs: PackageJobHost;
  /** Register the task dispatcher once it exists. */
  addSource(source: WorkSource): void;
  /** Report and settle what an earlier process left open. Run once, after `wireRuntime`. */
  recover(): WorkRecoveryReport;
}

export function attachNodeWork(input: {
  services: NodeServices;
  env: NodeJS.ProcessEnv;
  /** Names `.env` put into this process, which no child inherits. */
  envLoaded: readonly string[];
}): NodeWork {
  const { services } = input;
  const { runtime } = services;
  const principalId = runtime.identity.ownerPrincipalId;
  const nodeId = runtime.identity.nodeId;
  const coordination = { db: runtime.db, now: (): Instant => nowInstant() };

  /*
   * What no child inherits, beyond the provider keys `child-env.ts` always withholds: what `.env` loaded, and any
   * secret the broker is told to serve from the environment. Read per child, so a secret stored after boot is
   * withheld from the next shell without a restart.
   */
  const envLoaded = [...input.envLoaded];
  withholdFromChildren(() => {
    const fromBroker = (() => {
      try {
        return listSecretMetadata(runtime.db, principalId)
          .filter((secret) => secret.backend === "environment")
          .map((secret) => secret.backendRef);
      } catch {
        return [];
      }
    })();
    return [...envLoaded, ...fromBroker];
  });

  const journal = createWorkJournal({ db: runtime.db, nodeId, machineBootId: machineBootId() });
  setCommandJournal(journal);

  const supervisor = configureNodeWork(
    createWorkSupervisor({
      journal,
      deadlineMs: backgroundDeadlineFromEnv(input.env),
      // Read at every admission, so a change in Settings applies to the next request.
      backgroundLimit: () =>
        normalizeBackgroundLimit(
          getPreference(
            coordination,
            { principalId, key: "execution.backgroundLimit", scope: "node" },
          )?.value,
        ),
    }),
  );
  const packageJobs = createPackageJobHost({
    db: runtime.db,
    nodeId,
    nodeBootId: journal.nodeBootId,
    newId: services.conductor.newId,
    supervisor,
    artifactBroker: {
      db: runtime.db,
      dataDir: runtime.dataDir,
      nodeId,
      newId: services.conductor.newId,
      now: () => new Date(),
    },
    language: () => ownerLocale(runtime),
    // The note is the result; the notice is the pointer to it, which is also how an open conversation learns to re-read.
    // The title is worded in the language the note was, so one notice never mixes two.
    report: (conversationId, text, job, language) => {
      const at = nowInstant();
      appendHostReply(services, { conversationId, text, at });
      tryRecordNodeNotice(services, {
        sourceKind: "package",
        category: "result",
        severity: job.status === "completed" ? "success" : job.status === "cancelled" ? "info" : "warning",
        title: noticeText(language).packageJob[job.status === "completed" || job.status === "cancelled" ? job.status : "other"],
        body: text,
        conversationId,
        subject: { kind: "conversation", conversationId },
        dedupKey: `job:${job.jobId}`,
        at,
      });
    },
  });
  services.packageJobs = packageJobs;

  supervisor.addSource({
    kind: "command",
    list: () =>
      listRunningCommands().map((entry) => ({
        workId: entry.workId,
        kind: "command",
        title: entry.command.slice(0, 200),
        state: "running",
        ...(entry.conversationId === undefined ? {} : { conversationId: entry.conversationId }),
        startedAt: entry.startedAt,
      })),
    cancel: (workId) => stopCommand(workId),
  });
  supervisor.addSource({
    kind: "terminal",
    list: () =>
      services.terminals
        .list()
        .filter((terminal) => terminal.status === "running")
        .map((terminal) => ({
          workId: terminal.terminalId,
          kind: "terminal",
          title: terminal.running?.command ?? terminal.title,
          state: "running",
          ...(terminal.running === null ? { idle: true } : {}),
          ...(terminal.conversationId === undefined ? {} : { conversationId: terminal.conversationId }),
          startedAt: terminal.startedAt,
        })),
    cancel: (workId) => services.terminals.get(workId) !== undefined && services.terminals.kill(workId),
  });

  return {
    supervisor,
    journal,
    packageJobs,
    addSource: (source) => void supervisor.addSource(source),
    recover: () => {
      packageJobs.recover();
      return recoverNodeTasks(services, journal.nodeBootId);
    },
  };
}

/** Give the node the Pi Durable pilot when it is switched on; off, its experimental packages are never loaded. */
export async function attachDurablePilot(services: NodeServices, env: NodeJS.ProcessEnv): Promise<void> {
  if (!durablePilotEnabled(env)) return;
  const { createDurablePilot } = await import("../durable-pilot.ts");
  const { runtime } = services;
  services.durablePilot = createDurablePilot({
    coordination: { db: runtime.db, nodeId: runtime.identity.nodeId, now: () => nowInstant(), newId: services.conductor.newId },
    principalId: runtime.identity.ownerPrincipalId,
    dataDir: runtime.dataDir,
    personalInstructions: () => readPersonalInstructions({ db: runtime.db, now: () => nowInstant() }, runtime.identity.ownerPrincipalId),
  });
  process.stderr.write("background work runs on the Pi Durable pilot with a SCRIPTED model: its answers are not real (CC_DURABLE_PILOT=faux)\n");
}

/** Recover once after the runtime is wired, independently of installing process-wide work sources. */
export function recoverNodeTasks(services: NodeServices, nodeBootId: string): WorkRecoveryReport {
  const { runtime } = services;
  const { ownerPrincipalId: principalId, nodeId } = runtime.identity;
  const owner: Principal = {
    principalId: principalId as Principal["principalId"],
    kind: "user",
    nodeId: nodeId as Principal["nodeId"],
  };
  recoverReadmeTasks(services);
  const { db } = runtime;
  // Before the rows that record their processes are closed.
  recoverCodingAgentRuns({ db, nodeId, now: () => nowInstant(), newId: services.conductor.newId, nodeBootId, machineBootId: machineBootId() });
  const report = recoverUnfinishedWork({
    db: runtime.db,
    nodeId,
    nodeBootId,
    machineBootId: machineBootId(),
    now: () => nowInstant(),
    newId: services.conductor.newId,
    policyMode: () => readExecutionPolicy(services.conductor, principalId).mode,
    report: (conversationId, text) => {
      appendHostReply(services, { conversationId, text, at: nowInstant() });
    },
    text: ownerHostText(runtime),
    interruptedText: (taskId, goal) => interruptedAgentText(db, ownerLocale(runtime), taskId, goal),
    rerun: (run) => {
      const started = startBackgroundWork(services, owner, () => nowInstant(), run.conversationId, run.requestText, {
        workId: run.workId,
        attempt: run.attempt + 1,
        backend: "pi-coding-agent",
        ...(run.maxTokens === undefined ? {} : { maxTokens: run.maxTokens }),
      });
      return !("refusal" in started);
    },
    ...(services.durablePilot === undefined ? {} : { durableOwns: (workId) => services.durablePilot?.owns(workId) === true }),
    resumeDurable: (run) => {
      // Said as lost rather than continuing when it could only be refused or time out.
      if (services.durablePilot?.resumable(run.workId) === false) return false;
      const started = startBackgroundWork(services, owner, () => nowInstant(), run.conversationId, run.requestText, {
        workId: run.workId,
        attempt: run.attempt,
        backend: "pi-durable",
        ...(run.maxTokens === undefined ? {} : { maxTokens: run.maxTokens }),
      });
      return !("refusal" in started);
    },
    notRun: (taskId) => {
      const reason = { code: "restarted-while-waiting" } as const;
      const message = dispatchRefusalMessage(reason);
      const { outcome } = settleDispatchedTask(services.conductor, taskId, { kind: "exit-status", summary: message, verified: false });
      const conversationId = getTask(db, taskId)?.conversationId;
      if (outcome === "uncertain" || conversationId === undefined) return false;
      taskDispatchReports(services).onSettled({ taskId, conversationId, outcome, message, reason, ran: false });
      return true;
    },
    ...(services.taskDispatch === undefined
      ? {}
      : { resumeAllowed: (task) => resumeAllowedTask(services, task) }),
    // A task a peer handed over is answered too, or that peer's own task would wait for an answer that never comes.
    onUncertain: answerUncertain(services, () => nowInstant()),
    // A photo edit is looked into right after this, and its place above the composer says how that went.
    shownElsewhere: (taskId) => imageEditOfTask(runtime.db, taskId) !== undefined,
  });
  // How everything ended is known now, so what waited for some of it can be started or asked about.
  releaseFollowUps(services);
  return report;
}

/** Queue a task the person allowed before the node went down, and say so where they asked for it. */
function resumeAllowedTask(services: NodeServices, allowed: AllowedTask): boolean {
  const { runtime, conductor, taskDispatch } = services;
  const task = getTask(runtime.db, allowed.taskId);
  const capabilityRef = capabilityAllowedBy(allowed.taskId, allowed.operationDigest);
  if (taskDispatch === undefined || task?.executionNodeId === undefined || capabilityRef === undefined) return false;
  const coordination = { db: runtime.db, nodeId: runtime.identity.nodeId, now: () => nowInstant(), newId: conductor.newId };
  const job = { taskId: task.taskId, capabilityRef, executionNodeId: task.executionNodeId, authorizedByApprovalId: allowed.approvalId };
  const dispatch = (next: typeof job): boolean => taskDispatch.dispatch(next);
  let accepted: boolean;
  if (allowed.state === "waiting_approval") {
    accepted = resumeParkedTask({ coordination, dispatch }, job);
  } else {
    if (allowed.state === "dispatched" && !applyTaskEvent(coordination, task.taskId, "dispatch.acknowledged").ok) return false;
    accepted = dispatch(job);
  }
  if (!accepted) return false;
  answerApprovalDecision(services, () => nowInstant())(task.taskId, "granted");
  appendHostReply(services, { conversationId: task.conversationId, text: ownerHostText(runtime).tasks.approvalRerunning, at: nowInstant() });
  return true;
}
