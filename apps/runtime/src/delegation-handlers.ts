import type { Instant, PeerEnvelope, RouteRejectionCode } from "@clarkcant/contracts";
import { applyTaskEvent } from "@clarkcant/core";
import { dismissNotificationsByKeyPrefix, getTask } from "@clarkcant/storage";

import { readOriginRemote } from "./automation-service.ts";
import { type ArtifactIntakeDeps, collectTaskArtifact, receiveArtifactOffer } from "./delegated-artifacts.ts";
import { type InputIntakeDeps, collectInputs, resumeInputs } from "./delegated-inputs.ts";
import {
  type DelegateReceiveDeps,
  type DelegationDeps,
  queueResult,
  receiveCancel,
  receiveDelegate,
  receiveResult,
  receiveStatus,
  reportDelegatedOutcome,
  reportDelegatedStatus,
  settleLostResult,
  settleUndelivered,
  startHandedOver,
} from "./delegation.ts";
import { PEER_ANSWERS } from "./peer-answers.ts";
import type { DeadLetter } from "./peer-transport.ts";
import { ownerHostText, ownerLocale } from "./host-text.ts";
import { arrivalRefusal, meshReadinessDepsOf } from "./mesh-readiness.ts";
import { peerName, workOf } from "./machine-names.ts";
import { meshTexts } from "./mesh-texts.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { DelegationHandlers } from "./routes/peers.ts";
import type { NodeServices } from "./services.ts";
import { taskDispatchReports } from "./task-reporting.ts";

/**
 * What a hand-over, its answer and a stop do on this node, built from the node's own services.
 *
 * Every answer queues an envelope back, so the outbox is woken after each one rather than on its next round.
 */

/** The dedup keys of the notices that say a task handed to a peer waits there: one per state and revision reported. */
function waitingNoticePrefix(taskId: string): string {
  return `delegation-status:${taskId}:`;
}

/**
 * Take the notice that a task waits on the other node's owner out of this node's inbox, once it no longer waits: they
 * allowed it, or an answer or a settlement ended it. The decision was theirs; this only stops saying it is pending.
 */
function clearWaitingNotice(services: Pick<NodeServices, "runtime">, taskId: string, at: Instant): void {
  try {
    dismissNotificationsByKeyPrefix(services.runtime.db, {
      principalId: services.runtime.identity.ownerPrincipalId,
      dedupKeyPrefix: waitingNoticePrefix(taskId),
      at,
    });
  } catch (cause) {
    process.stderr.write(`inbox: could not clear the waiting notice of ${taskId} (${cause instanceof Error ? cause.message : String(cause)})\n`);
  }
}

/**
 * Where the files a peer brings back for a task are fetched to, recorded and said: this node's data directory, and the
 * task's own conversation.
 */
export function artifactIntakeDeps(services: Pick<NodeServices, "runtime" | "conductor" | "search">, now: () => Instant): ArtifactIntakeDeps {
  const { runtime, conductor } = services;
  return {
    db: runtime.db,
    identity: runtime.identity,
    dataDir: runtime.dataDir,
    now,
    newId: conductor.newId,
    say: (conversationId, text, blocks = []) => {
      appendHostReply(services, {
        conversationId,
        blocks: [{ type: "text", format: "plain", content: text, streaming: false }, ...blocks],
        at: now(),
      });
    },
    words: () => ownerHostText(runtime),
  };
}

/** Hand an acknowledged task to this node's dispatcher. */
function startTaskIn(services: Pick<NodeServices, "runtime" | "conductor">): DelegateReceiveDeps["startTask"] {
  return (taskId, capabilityRef) => {
    services.conductor.runTask?.({ taskId, capabilityRef, executionNodeId: services.runtime.identity.nodeId });
  };
}

/** What fetching a task's files needs on this node, and what happens once they are here or are not coming. */
export function inputIntakeDeps(services: NodeServices, now: () => Instant): InputIntakeDeps {
  const { runtime, conductor } = services;
  const deps: DelegationDeps = { db: runtime.db, identity: runtime.identity, now, newId: conductor.newId };
  return {
    db: runtime.db,
    identity: runtime.identity,
    dataDir: runtime.dataDir,
    now,
    newId: conductor.newId,
    start: (taskId) => {
      startHandedOver({ ...deps, startTask: startTaskIn(services) }, taskId);
      services.peerDelivery?.kick();
    },
    fail: (taskId, failure) => {
      const task = getTask(runtime.db, taskId);
      if (task?.origin?.kind !== "delegated") return;
      const coordination = { db: runtime.db, nodeId: runtime.identity.nodeId, now, newId: conductor.newId };
      if (!applyTaskEvent(coordination, taskId, "resolve.start").ok || !applyTaskEvent(coordination, taskId, "resolve.failed").ok) return;
      queueResult(deps, task.origin.peerNodeId, taskId, { outcome: "failed", ran: false, message: failure.message, code: failure.code });
      const peer = peerName(runtime.db, task.origin.peerNodeId, ownerHostText(runtime));
      process.stderr.write(`mesh: the files sent with task ${taskId} were not taken in (${failure.code}: ${failure.message})\n`);
      appendHostReply(services, {
        conversationId: task.conversationId,
        text: meshTexts(ownerLocale(runtime)).inputsNotTaken(peer, workOf(runtime.db, taskId), failure.file),
        at: now(),
      });
      services.peerDelivery?.kick();
    },
  };
}

/** Go after the files tasks here still wait for. Answers how many tasks wait. */
export function resumeTaskInputs(services: NodeServices, now: () => Instant): number {
  return resumeInputs(inputIntakeDeps(services, now));
}

/** Why a peer refused a hand-over, as its own machine is called here. */
function refusalWords(services: Pick<NodeServices, "runtime">): (peerNodeId: string, code: RouteRejectionCode) => string {
  return (peerNodeId, code) => {
    const { runtime } = services;
    return meshTexts(ownerLocale(runtime)).rejected(code, peerName(runtime.db, peerNodeId, ownerHostText(runtime)), false);
  };
}

export function peerDelegationHandlers(services: NodeServices, now: () => Instant): DelegationHandlers {
  const { runtime, conductor } = services;
  const deps: DelegationDeps = { db: runtime.db, identity: runtime.identity, now, newId: conductor.newId };
  const kick = (): void => services.peerDelivery?.kick();

  const tell = (text: string, about: string, conversationId?: string): void => {
    const at = now();
    if (conversationId !== undefined) appendHostReply(services, { conversationId, text, at });
    tryRecordNodeNotice(services, {
      sourceKind: "automation",
      category: "message",
      severity: "info",
      title: ownerHostText(runtime).delegation.handOverNoticeTitle,
      body: text,
      ...(conversationId === undefined ? {} : { conversationId }),
      dedupKey: `delegation:${about}`,
      at,
    });
  };

  const answered = <T,>(outcome: T): T => {
    kick();
    return outcome;
  };

  return {
    delegate: (envelope: PeerEnvelope) =>
      answered(
        receiveDelegate(
          {
            ...deps,
            dataDir: runtime.dataDir,
            readRemote: readOriginRemote,
            startTask: startTaskIn(services),
            collectInputs: (taskId) => void collectInputs(inputIntakeDeps(services, now), taskId),
            arrivalRefusal: (peerNodeId, request, accepted) =>
              arrivalRefusal(meshReadinessDepsOf(services, now), peerNodeId, request, accepted),
            tell,
            say: ownerHostText(runtime),
          },
          envelope,
        ),
      ),
    result: (envelope: PeerEnvelope) => {
      const outcome = receiveResult(
        {
          db: runtime.db,
          nodeId: runtime.identity.nodeId,
          now,
          conductor,
          say: ownerHostText(runtime),
          refusal: refusalWords(services),
          onSettled: taskDispatchReports(services).onSettled,
        },
        envelope,
      );
      // Only an answer from the node the task was handed to ends its wait; anyone else's is refused above.
      if (outcome.accepted && envelope.taskId !== undefined) clearWaitingNotice(services, envelope.taskId, now());
      return answered(outcome);
    },
    cancel: (envelope: PeerEnvelope) =>
      answered(receiveCancel({ ...deps, ...(services.taskDispatch === undefined ? {} : { taskDispatch: services.taskDispatch }) }, envelope)),
    // Decided against this node's owner's grant for the task and recorded; nothing is sent back, so the outbox is not woken.
    offer: (envelope: PeerEnvelope) => receiveArtifactOffer({ db: runtime.db, identity: runtime.identity, now }, envelope),
    collect: (envelope: PeerEnvelope) => {
      const offered = envelope.payload["artifact"];
      const artifactId = offered !== null && typeof offered === "object" ? (offered as { artifactId?: unknown }).artifactId : undefined;
      if (envelope.taskId === undefined || typeof artifactId !== "string") return;
      void collectTaskArtifact(artifactIntakeDeps(services, now), envelope.taskId, artifactId);
    },
    // Nothing is sent back for this one, so the outbox is not woken.
    status: (envelope: PeerEnvelope) =>
      receiveStatus(
        {
          db: runtime.db,
          nodeId: runtime.identity.nodeId,
          now,
          say: ownerHostText(runtime),
          tell: ({ taskId, conversationId, text, about, waiting, title }) => {
            const at = now();
            appendHostReply(services, { conversationId, text, at });
            // Allowed there: it no longer waits, so the inbox stops saying it does.
            if (!waiting) {
              clearWaitingNotice(services, taskId, at);
              return;
            }
            // In the inbox too, for a person not looking at the conversation: the task is waiting on the other node.
            tryRecordNodeNotice(services, {
              sourceKind: "automation",
              category: "alert",
              severity: "info",
              title,
              body: text,
              conversationId,
              subject: { kind: "task", taskId, conversationId },
              dedupKey: `delegation-status:${about}`,
              at,
            });
          },
        },
        envelope,
      ),
  };
}

/**
 * Tell the peer that handed a task over that its outcome here is unknown, when this node lost track of it.
 *
 * Without it the peer's own task waits for an answer that never comes. Nothing for a task no peer handed over.
 */
export function answerUncertain(services: NodeServices, now: () => Instant): (taskId: string, message: string) => void {
  return (taskId, message) => {
    const { runtime, conductor } = services;
    const deps: DelegationDeps = { db: runtime.db, identity: runtime.identity, now, newId: conductor.newId };
    if (reportDelegatedOutcome(deps, { taskId, outcome: "uncertain", message })) services.peerDelivery?.kick();
  };
}

/**
 * Settle the task a hand-over or a stop was about, when this node gave up delivering it to the peer.
 *
 * Without it the task waits for an answer the peer never had the chance to give.
 */
export function settleUndeliveredTasks(services: NodeServices, now: () => Instant): (letter: DeadLetter) => void {
  return (letter) => {
    const { runtime, conductor } = services;
    const settled = settleUndelivered(
      { db: runtime.db, nodeId: runtime.identity.nodeId, now, conductor, say: ownerHostText(runtime), onSettled: taskDispatchReports(services).onSettled },
      letter,
    );
    if (settled && letter.taskId !== undefined) clearWaitingNotice(services, letter.taskId, now());
  };
}

/**
 * Settle the task a result was for, when the peer that ran it gave up delivering the result and skipped it, or is no
 * longer paired with this node and so will not send one.
 *
 * Without it the task waits for an answer that never comes.
 */
export function settleLostResults(services: NodeServices, now: () => Instant): (lost: { peerNodeId: string; taskId: string; unpaired?: true }) => boolean {
  return (lost) => {
    const { runtime, conductor } = services;
    const settled = settleLostResult(
      { db: runtime.db, nodeId: runtime.identity.nodeId, now, conductor, say: ownerHostText(runtime), onSettled: taskDispatchReports(services).onSettled },
      lost,
    );
    if (settled) clearWaitingNotice(services, lost.taskId, now());
    return settled;
  };
}
/**
 * Tell the peer that handed a task over what this node's owner decided about the approval it waited for.
 *
 * Allowed, it goes on and the peer hears so. Refused or left until it expired, it ended here before its worker did
 * anything, and the peer's own task settles on that answer instead of waiting for one that never comes. Nothing for a
 * task no peer handed over.
 */
export function answerApprovalDecision(
  services: Pick<NodeServices, "runtime" | "conductor" | "peerDelivery">,
  now: () => Instant,
): (taskId: string, decision: "granted" | "denied" | "expired") => void {
  return (taskId, decision) => {
    const { runtime, conductor } = services;
    const deps: DelegationDeps = { db: runtime.db, identity: runtime.identity, now, newId: conductor.newId };
    const told =
      decision === "granted"
        ? reportDelegatedStatus(deps, { taskId, state: "running", message: "the owner here allowed it" })
        : reportDelegatedOutcome(deps, {
            taskId,
            outcome: "failed",
            ran: false,
            message:
              decision === "denied" ? PEER_ANSWERS.declined : PEER_ANSWERS.undecided,
          });
    if (told) services.peerDelivery?.kick();
  };
}