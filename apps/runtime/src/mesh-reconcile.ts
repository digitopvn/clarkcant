import {
  type Instant,
  type NodeId,
  type PeerTaskReport,
  type PlacementFile,
  type TaskPlacement,
  type TaskRecord,
  conversationIdSchema,
  isTerminal,
  nodeIdSchema,
  taskIdSchema,
} from "@clarkcant/contracts";
import { applyTaskEvent } from "@clarkcant/core";
import {
  type HomeTaskRoute,
  awaitingTaskEffects,
  delegateDelivery,
  getGrant,
  getTask,
  getTaskRoute,
  listActiveTasks,
  listHomeTaskRoutes,
  listOpenHandOvers,
  listTaskArtifacts,
  markTaskSilence,
  peerDeliveryState,
  recordTaskLastKnown,
} from "@clarkcant/storage";

import { settleReconciledHere } from "./delegation.ts";
import { settleLostResults } from "./delegation-handlers.ts";
import { ownerHostText } from "./host-text.ts";
import { peerName, quotedWork } from "./machine-names.ts";
import { type PeerAnswer, askPeerTask } from "./mesh-peer-client.ts";
import { type MeshClient, type MeshServices, ownerMeshTexts } from "./mesh-tasks.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import { appendHostReply } from "./routes/conversations.ts";
import { taskDispatchReports } from "./task-reporting.ts";

/**
 * Where a task is, and finding out what became of one on a machine that stopped answering.
 *
 * What is shown is what was recorded: the last thing the other machine said, and how long ago. When it goes silent the
 * person is told once, with what is known, and may wait, have it asked again, or stop the task. Asking is by the id the
 * task was handed over under and changes nothing there. Nothing in this module can start a task, send one again or put
 * one on another node: a task whose outcome is unknown stays unknown until the machine that ran it answers.
 */

/** How often a machine holding a task is asked about it when it has said nothing meanwhile. */
const ASK_EVERY_MS = 60_000;

/** How long it has to have been silent before the person is told, so a restart or a closed lid says nothing. */
const SILENT_AFTER_MS = 2 * 60_000;

export interface ReconcileTiming {
  askEveryMs?: number;
  silentAfterMs?: number;
}

/* ------------------------------------------------------------------ *
 * What is recorded
 * ------------------------------------------------------------------ */

function labelFor(services: Pick<MeshServices, "runtime">, nodeId: string): string {
  const { db, identity } = services.runtime;
  return nodeId === identity.nodeId ? identity.label : peerName(db, nodeId, ownerHostText(services.runtime));
}

/** The last thing the other machine said about a task, in words, with how old it is. */
function lastWord(services: Pick<MeshServices, "runtime">, route: { nodeId: string; lastKnown?: HomeTaskRoute["lastKnown"]; lastKnownAt?: Instant }, at: Instant): string {
  const { say } = ownerMeshTexts(services);
  const label = labelFor(services, route.nodeId);
  if (route.lastKnown === undefined || route.lastKnownAt === undefined) return say.nothingSaidYet(label);
  const { state, effects } = route.lastKnown;
  return say.lastSaid(label, say.state(state), effects === undefined ? "" : say.effects(effects), say.age(ageOf(route.lastKnownAt, at)));
}

const ageOf = (since: Instant, at: Instant): number => Math.max(0, Date.parse(at) - Date.parse(since));

/** The files that went with a task and the ones it brought back, from this node's side of it. */
function filesOf(services: Pick<MeshServices, "runtime">, task: TaskRecord, otherNodeId: string | undefined): PlacementFile[] {
  const { db, identity } = services.runtime;
  const home = task.homeNodeId === identity.nodeId && task.origin?.kind !== "delegated";
  return (["offered", "received"] as const).flatMap((direction) =>
    listTaskArtifacts(db, task.taskId, direction).map((file): PlacementFile => ({
      artifactId: file.artifactId ?? file.peerArtifactId,
      name: file.name.slice(0, 200),
      digest: file.digest,
      sizeBytes: file.sizeBytes,
      // The home offers what goes with the task and receives what comes back; the node that runs it, the other way round.
      direction: (direction === "offered") === home ? "sent" : "returned",
      state: file.state,
      // Whoever offered it holds the original; the other side has a copy.
      originNodeId: nodeIdSchema.parse(direction === "offered" ? identity.nodeId : (otherNodeId ?? file.peerNodeId)),
    })),
  ).slice(0, 32);
}

/** Where a task is and what is known of it, as this node recorded it. Asks nobody. */
export function placementOf(services: Pick<MeshServices, "runtime">, now: () => Instant, taskId: string): TaskPlacement | undefined {
  const { db, identity } = services.runtime;
  const task = getTask(db, taskId);
  if (task === undefined) return undefined;
  const { say } = ownerMeshTexts(services);
  const at = now();
  const route = getTaskRoute(db, taskId);
  const node = (nodeId: string): TaskPlacement["runsOn"] => ({ nodeId: nodeIdSchema.parse(nodeId), label: labelFor(services, nodeId).slice(0, 128), here: nodeId === identity.nodeId });
  const base = {
    taskId: taskIdSchema.parse(task.taskId),
    state: task.state,
    ...(route?.role === "home" ? { decision: route.document.decision, ...(route.document.sceneItemId === undefined ? {} : { sceneItemId: route.document.sceneItemId as never }) } : {}),
    ...(route?.grantId === undefined ? {} : { grant: { grantId: route.grantId, state: grantState(services, route.grantId, at) } }),
  };

  if (task.origin?.kind === "delegated") {
    const from = task.origin.peerNodeId;
    const sender = node(from);
    return {
      ...base,
      runsOn: node(identity.nodeId),
      handedOverBy: sender,
      sentence: say.runsForThem(sender.label, say.state(task.state)),
      ...(route?.role === "executor"
        ? {
            returnTo: { nodeId: sender.nodeId, conversationId: route.document.routing.returnTo as never },
            ...(route.document.routing.sceneItemId === undefined ? {} : { sceneItemId: route.document.routing.sceneItemId }),
          }
        : {}),
      files: filesOf(services, task, from),
      options: [],
    };
  }

  const executor = route?.role === "home" ? route.nodeId : task.executionNodeId;
  if (executor === undefined || executor === identity.nodeId) {
    return { ...base, runsOn: node(identity.nodeId), sentence: say.runsHere(say.state(task.state)), files: filesOf(services, task, undefined), options: [] };
  }
  const there = node(executor);
  const pendingEffects = awaitingTaskEffects(route?.lastKnown);
  const ended = isTerminal(task.state) && !pendingEffects;
  const files = filesOf(services, task, executor);
  if (task.activeRunId === undefined && !ended) {
    const waits = task.state === "waiting_approval";
    return { ...base, runsOn: there, sentence: waits ? say.waitsForTerms(there.label) : say.runsThere(there.label, say.state(task.state)), files, options: waits ? ["stop"] : [] };
  }
  const answering = route?.silentSince === undefined && peerDeliveryState(db, executor).failingSince === null;
  const unsettled = task.state === "uncertain" || task.state === "reconciling" || (isTerminal(task.state) && pendingEffects);
  const open = !ended && (!answering || unsettled);
  const silent = route?.silentSince !== undefined && !ended;
  return {
    ...base,
    runsOn: there,
    sentence: [say.runsThere(there.label, say.state(task.state)), ...(ended ? [] : [lastWord(services, { nodeId: executor, ...route }, at)]), ...(silent ? [say.silentChoices] : [])].join(" ").slice(0, 800),
    returnTo: { nodeId: nodeIdSchema.parse(identity.nodeId), conversationId: conversationIdSchema.parse(task.conversationId) },
    files,
    ...(route?.lastKnown === undefined || route.lastKnownAt === undefined
      ? {}
      : {
          lastKnown: {
            state: route.lastKnown.state,
            at: route.lastKnownAt,
            ageMs: ageOf(route.lastKnownAt, at),
            ...(route.lastKnown.effects === undefined ? {} : { effects: route.lastKnown.effects }),
          },
        }),
    ...(ended ? {} : { answering }),
    options: !open ? [] : [...(answering ? [] : (["wait"] as const)), "reconcile", ...(task.state === "cancel_requested" || unsettled ? [] : (["stop"] as const))],
  };
}

function grantState(services: Pick<MeshServices, "runtime">, grantId: string, at: Instant): "live" | "revoked" | "expired" {
  const grant = getGrant(services.runtime.db, grantId);
  if (grant === undefined || grant.revokedAt !== undefined) return "revoked";
  return Date.parse(at) >= Date.parse(grant.expiresAt) ? "expired" : "live";
}

/** The tasks "which machine is doing this?" can mean in a conversation: the ones still open, then the latest placed. */
export function placementsIn(services: Pick<MeshServices, "runtime">, now: () => Instant, conversationId: string): TaskPlacement[] {
  const { db } = services.runtime;
  const open = listActiveTasks(db, conversationId).map((task) => task.taskId as string);
  const placed = listHomeTaskRoutes(db)
    .map((route) => route.taskId)
    .filter((taskId) => !open.includes(taskId) && getTask(db, taskId)?.conversationId === conversationId);
  return [...open, ...placed.slice(0, Math.max(0, 3 - open.length))]
    .slice(0, 10)
    .flatMap((taskId) => {
      const placement = placementOf(services, now, taskId);
      return placement === undefined ? [] : [placement];
    });
}

/* ------------------------------------------------------------------ *
 * Asking
 * ------------------------------------------------------------------ */

export interface Reconciled {
  text: string;
  /** Whether the other machine answered. */
  answered: boolean;
  /** Set when the answer settled the task here, which is also said in its conversation. */
  settled?: "succeeded" | "failed" | "cancelled";
  /** Whether this changed what is known about the machine being silent. */
  silenceChanged: boolean;
}

/** A hand-over stays open for inspection until both the task and its external effects have settled. */
function openRemote(services: Pick<MeshServices, "runtime">, taskId: string): { route: HomeTaskRoute; task: TaskRecord } | undefined {
  const { db, identity } = services.runtime;
  const route = getTaskRoute(db, taskId);
  const task = getTask(db, taskId);
  if (route?.role !== "home" || route.nodeId === identity.nodeId || task === undefined || task.activeRunId === undefined) return undefined;
  if (isTerminal(task.state) && !awaitingTaskEffects(route.lastKnown)) return undefined;
  return { route, task };
}

/**
 * Ask the machine a task was handed to what became of it, by the id it was handed over under, and settle the task here
 * when the answer is definite and nothing else will say so.
 */
export async function reconcileTask(services: MeshServices, now: () => Instant, taskId: string, client: MeshClient = {}): Promise<Reconciled> {
  const { db, identity } = services.runtime;
  const open = openRemote(services, taskId);
  if (open === undefined) {
    const { say } = ownerMeshTexts(services);
    const placement = placementOf(services, now, taskId);
    const text = placement === undefined ? say.noSuchTask : isTerminal(placement.state) ? say.alreadyEnded : placement.sentence;
    return { text, answered: false, silenceChanged: false };
  }
  return takeAnswer(services, now, open, await askPeerTask({ db, identity, ...client }, open.route.nodeId, taskId));
}

/** What an answer about a task, or the lack of one, changes here. */
function takeAnswer(services: MeshServices, now: () => Instant, open: { route: HomeTaskRoute; task: TaskRecord }, answer: PeerAnswer<PeerTaskReport>): Reconciled {
  const { db } = services.runtime;
  const { say } = ownerMeshTexts(services);
  const { taskId } = open.route;
  const label = labelFor(services, open.route.nodeId);
  const at = now();
  const current = getTaskRoute(db, taskId);
  const afterObservation = open.route.lastKnown?.observation ?? 0;
  const overtaken = (current?.lastKnown?.observation ?? 0) !== afterObservation;
  if (overtaken && !answer.ok) {
    return { text: lastWord(services, current ?? open.route, at), answered: false, silenceChanged: false };
  }
  if (!answer.ok) {
    const silenceChanged = markTaskSilence(db, { taskId, silent: true, at });
    // The other machine turns this one away, or this one ended the pairing: nothing more will be heard of the task. One
    // still on its way out is left to the outbox, which knows whether it ever left.
    if (answer.code === "NODE_UNKNOWN" && delegateDelivery(db, open.route.nodeId, taskId) !== "pending") settleLostResults(services, now)({ peerNodeId: open.route.nodeId, taskId, unpaired: true });
    const last = lastWord(services, open.route, at);
    const text = answer.code === "NODE_UNKNOWN" ? `${say.rejected("NODE_UNKNOWN", label, false)} ${last}` : say.noAnswer(label, last);
    return { text: `${text} ${say.silentChoices}`, answered: false, silenceChanged };
  }
  const silenceChanged = markTaskSilence(db, { taskId, silent: false, at });
  const report = answer.answer;
  // A terminal worker's effect counts are conclusive only in a report about the terminal state itself.
  if (report.known && report.state !== undefined && (!isTerminal(open.task.state) || isTerminal(report.state))) {
    recordTaskLastKnown(db, {
      taskId,
      known: { state: report.state, ...(report.ran === undefined ? {} : { ran: report.ran }), ...(report.effects === undefined ? {} : { effects: report.effects }) },
      saidAt: report.answeredAt,
      asked: true,
      afterObservation,
      at,
    });
  }
  // Read again: the machine's own answer may have arrived and settled it while this question was on its way.
  const still = openRemote(services, taskId);
  if (still === undefined) return { text: say.alreadyEnded, answered: true, silenceChanged };
  if (overtaken || isTerminal(still.task.state)) return { text: lastWord(services, still.route, at), answered: true, silenceChanged };
  return { ...learnFrom(services, now, still, report, label), answered: true, silenceChanged };
}

function learnFrom(
  services: MeshServices,
  now: () => Instant,
  { route, task }: { route: HomeTaskRoute; task: TaskRecord },
  report: PeerTaskReport,
  label: string,
): Pick<Reconciled, "text" | "settled"> {
  const { db, identity } = services.runtime;
  const { say } = ownerMeshTexts(services);
  const { taskId, conversationId } = task;
  const deps = { db, nodeId: identity.nodeId as NodeId, now, newId: services.conductor.newId };
  const last = lastWord(services, route, now());
  const settle = (outcome: "succeeded" | "failed" | "cancelled", text: string): Pick<Reconciled, "text" | "settled"> => {
    if (!settleReconciledHere(deps, taskId, outcome, text)) return { text };
    taskDispatchReports(services).onSettled({ taskId, conversationId, outcome, message: text });
    return { text, settled: outcome };
  };
  const unknownHere = task.state === "uncertain" || task.state === "reconciling";

  if (!report.known) {
    if (awaitingTaskEffects(route.lastKnown)) return { text: say.stillUnknownThere(label) };
    const delivery = delegateDelivery(db, route.nodeId, taskId);
    if (delivery === "pending") return { text: say.stillWaitsToSend(label) };
    // Given up on before it was ever taken, and that machine has never heard of it: there is no run to wait for.
    if (delivery === "given-up" && unknownHere) return settle("failed", say.neverArrived(label));
    // It took the task and has no record of it. Whether it ran cannot be told from here, and is not guessed.
    const text = say.noRecordThere(label);
    if (!unknownHere && applyTaskEvent(deps, taskId, "effect.unknown").ok) {
      taskDispatchReports(services).onSettled({ taskId, conversationId, outcome: "uncertain", message: text });
    }
    return { text };
  }
  switch (report.state) {
    case "succeeded":
    case "failed":
    case "cancelled":
      if (awaitingTaskEffects(route.lastKnown)) return { text: say.stillUnknownThere(label) };
      // While the task is open here that machine's own report settles it, with the files it names. Only once this node
      // had stopped expecting one does the answer to this question stand in for it.
      if (!unknownHere) return { text: say.reportComing(label, last) };
      return settle(report.state, say.reconciled(label, report.state, report.message ?? ""));
    case "uncertain":
    case "reconciling":
      return { text: say.stillUnknownThere(label) };
    default:
      return { text: say.stillGoing(label, last) };
  }
}

/* ------------------------------------------------------------------ *
 * Watching
 * ------------------------------------------------------------------ */

export interface MeshWatch {
  /** Look at every task another machine holds, asking about those nobody has said anything of lately. */
  pass: () => Promise<void>;
}

/**
 * Watches the tasks other machines hold for this one, and says once when such a machine goes silent and once when it
 * is back. What was said is kept with the task, so a restart in between neither repeats it nor loses it.
 */
export function watchMeshTasks(services: MeshServices, now: () => Instant, timing: ReconcileTiming = {}, client: MeshClient = {}): MeshWatch {
  const askEveryMs = timing.askEveryMs ?? ASK_EVERY_MS;
  const silentAfterMs = timing.silentAfterMs ?? SILENT_AFTER_MS;
  const askedAt = new Map<string, number>();
  const failingSince = new Map<string, number>();
  let running = false;

  const tell = (route: HomeTaskRoute, conversationId: string, text: string, title: string, about: string): void => {
    const at = now();
    appendHostReply(services, { conversationId, text, at });
    tryRecordNodeNotice(services, {
      sourceKind: "automation",
      category: "alert",
      severity: "warning",
      title,
      body: text,
      conversationId,
      subject: { kind: "task", taskId: route.taskId, conversationId },
      dedupKey: `mesh-silent:${route.taskId}:${about}`,
      at,
    });
  };

  const look = async (listed: HomeTaskRoute): Promise<void> => {
    const { db } = services.runtime;
    const { taskId } = listed;
    const open = openRemote(services, taskId);
    if (open === undefined) {
      askedAt.delete(taskId);
      failingSince.delete(taskId);
      return;
    }
    const nowMs = Date.parse(now());
    const heardMs = Math.max(askedAt.get(taskId) ?? 0, Date.parse(open.route.lastKnownAt ?? open.route.updatedAt));
    if (nowMs - heardMs < askEveryMs) return;
    askedAt.set(taskId, nowMs);
    const { say } = ownerMeshTexts(services);
    const label = labelFor(services, open.route.nodeId);
    const wasSilent = open.route.silentSince !== undefined;

    const answer = await askPeerTask({ db, identity: services.runtime.identity, ...client }, open.route.nodeId, taskId);
    // This node closed while the other one was answering: the next start asks again.
    if (!db.isOpen) return;
    if (!answer.ok) {
      // The peer may have reported progress or settled the task while this check was in flight.
      const current = openRemote(services, taskId);
      if (!current || current.route.lastKnown?.observation !== open.route.lastKnown?.observation) {
        failingSince.delete(taskId);
        if (!current) askedAt.delete(taskId);
        return;
      }
      // Said with the task's outcome, once, and not as a machine that may come back on its own.
      if (answer.code === "NODE_UNKNOWN") {
        takeAnswer(services, now, open, answer);
        return;
      }
      const since = failingSince.get(taskId) ?? nowMs;
      failingSince.set(taskId, since);
      if (wasSilent || Date.parse(now()) - since < silentAfterMs) return;
      const at = now();
      if (!markTaskSilence(db, { taskId, silent: true, at })) return;
      const last = lastWord(services, open.route, at);
      tell(open.route, open.task.conversationId, `${say.wentSilent({ label, work: quotedWork(open.task.goal), last })} ${say.silentChoices}`, say.silentTitle(label), at);
      return;
    }
    failingSince.delete(taskId);
    const outcome = takeAnswer(services, now, open, answer);
    if (!wasSilent || !outcome.silenceChanged || outcome.settled !== undefined) return;
    const route = getTaskRoute(db, taskId);
    if (route !== undefined) appendHostReply(services, { conversationId: open.task.conversationId, text: say.answersAgain(label, quotedWork(open.task.goal), lastWord(services, route, now())), at: now() });
  };

  return {
    pass: async () => {
      // A slow machine is asked once at a time; the next pass comes round again.
      if (running) return;
      running = true;
      try {
        for (const route of listOpenHandOvers(services.runtime.db, services.runtime.identity.nodeId, { includeUnsettledEffects: true })) await look(route);
      } finally {
        running = false;
      }
    },
  };
}
