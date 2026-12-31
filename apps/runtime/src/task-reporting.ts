import { createHash } from "node:crypto";

import type { Instant, MessageBlock, MessageRecord, RouteRejectionCode } from "@clarkcant/contracts";

import { managedBranchFor } from "@clarkcant/project-work";
import { codingAgentRunForTask, getIntentRunByTask, getPersistentIntent, getTask, messageById } from "@clarkcant/storage";

import { releaseFollowUps } from "./coding-agents/follow-up.ts";
import { codingAgentOf } from "./coding-agents/task-scope.ts";
import { agentTexts } from "./coding-agents/texts.ts";
import { offerDashboardReview } from "./dashboard-review.ts";
import { inboxQuiet } from "./delivery-router.ts";
import { madeReadmeDraft } from "./delegated-inputs.ts";
import { reportDelegatedOutcome, reportDelegatedStatus } from "./delegation.ts";
import { unknownEffectsNotice } from "./effect-notices.ts";
import { gitObservationCard } from "./git-observation.ts";
import { hostText, ownerHostText, ownerLocale } from "./host-text.ts";
import { workOf } from "./machine-names.ts";
import { readmeDraftAnswer } from "./peer-answers.ts";
import { draftLocationMessageId, readmeFailedCard, readmeTaskCard, readmeUndoneText } from "./readme-review.ts";
import { tryRecordNodeNotice, workerSettledNotice } from "./notices.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";
import type { TaskDispatcherDeps } from "./task-dispatch.ts";
import { websiteTaskCard } from "./website-capture-task.ts";
import { taskSettledText } from "./task-settled-text.ts";

/**
 * A settled task, as either path reports it: a run here says what its worker wrote, and a task handed to a peer says
 * what came back with the peer's answer.
 */
type TaskSettledReport = Parameters<TaskDispatcherDeps["onSettled"]>[0] & { blocks?: readonly MessageBlock[] };

/** The work by its own words, and whose it was: two agents are often given the same ones. */
function workDone(services: Pick<NodeServices, "runtime" | "codingAgents">, taskId: string): string {
  const task = getTask(services.runtime.db, taskId);
  const runtimeId = task && codingAgentOf(task)?.runtimeId;
  const agent = services.codingAgents?.agents.find(({ adapter }) => adapter.runtimeId === runtimeId)?.adapter.displayName;
  return (agent === undefined ? "" : `${agent} · `) + workOf(services.runtime.db, taskId);
}

/** Why a task another machine handed over did not start here, as that machine can say it in its own owner's words. */
function notRunCode(reason: TaskSettledReport["reason"]): { code?: RouteRejectionCode } {
  if (reason?.code === "capability-busy" || reason?.code === "queue-full") return { code: "AT_CAPACITY" };
  return reason?.code === "no-model" || reason?.code === "shutting-down" || reason?.code === "restarted-while-waiting" ? { code: "CAPABILITY_NOT_READY" } : {};
}

/** The caller looks up the stable location ID. Older drafts had a separate, single-text reply there. */
export function hasDraftLocation(message: MessageRecord | undefined, location: { taskId: string; path: string; branch: string }) {
  if (message?.role !== "assistant") return false;
  const [card, path, branch] = message.blocks;
  if (message.blocks.length === 1 && card?.type === "text") return true;
  return message.blocks.length === 3 && card?.type === "task-summary-card" && card.owner === "host" &&
    card.taskId === location.taskId && card.outcome === "succeeded" && card.evidence === "verified" &&
    card.readmeReview?.conversationId === message.conversationId && card.readmeReview.runId === card.cardId &&
    path?.type === "text" && path.content === location.path && branch?.type === "text" && branch.content === location.branch;
}

/** Share a receipt across settlement and crash recovery so a restart does not repeat it. */
export function reportPinnedLocation(
  services: Pick<NodeServices, "runtime" | "conductor" | "search" | "codingAgents">,
  location: { taskId: string; conversationId: string; path: string; branch: string },
) {
  const { taskId, conversationId, path, branch } = location;
  const messageId = "msg_" + createHash("sha256").update("pinned-location:1:" + taskId).digest("hex");
  if (messageById(services.runtime.db, conversationId, messageId)) return;
  appendHostReply(services, {
    messageId, conversationId,
    text: ownerHostText(services.runtime).tasks.retainedCheckout(workDone(services, taskId), path, branch),
    at: services.conductor.now(),
  });
}

/**
 * How a dispatched task is reported, where the person asked for it.
 *
 * In the task's own conversation, in plain words, and in the inbox for a person who is not looking at it. Its own
 * module rather than inline in the bootstrap so a journey test hears exactly what a person would.
 */
export function taskDispatchReports(
  services: NodeServices,
): Pick<TaskDispatcherDeps, "onWorktreeKept" | "onWaitingApproval" | "onTurn"> & { onSettled: (input: TaskSettledReport) => void } {
  return {
    onWorktreeKept: ({ taskId, conversationId, path, branch }) => {
      const task = getTask(services.runtime.db, taskId);
      if (task?.origin?.kind === "interactive" && (task.origin.symbolEdit || task.origin.codingAgent)) {
        return reportPinnedLocation(services, { taskId, conversationId, path, branch });
      }
      const id = task?.origin?.kind === "interactive" && task.origin.readmeImages ? draftLocationMessageId(taskId) : undefined;
      const saved = id ? messageById(services.runtime.db, conversationId, id) : undefined;
      if (task?.state === "succeeded" && hasDraftLocation(saved, { taskId, path, branch })) return;
      appendHostReply(services, {
        ...(id && !saved ? { messageId: id } : {}),
        conversationId,
        text: ownerHostText(services.runtime).tasks.retainedCheckout(workDone(services, taskId), path, branch),
        at: new Date().toISOString() as Instant,
      });
    },
    onSettled: ({ taskId, conversationId, outcome, message, reason, ran, outputs, blocks, draftLocation }: TaskSettledReport) => {
      const at = new Date().toISOString() as Instant;
      // Read once, so the line in the conversation and the notice are in the same language, all the way through: the
      // host's own words are worded from their reason, never passed through under a title in another language.
      const language = ownerLocale(services.runtime);
      const made = outcome === "succeeded" && ran ? getTask(services.runtime.db, taskId) : undefined;
      // Said ahead of the worker's own words, which may call it done.
      const branch = made !== undefined && madeReadmeDraft(services.runtime.db, made) ? managedBranchFor(taskId) : undefined;
      const draft = branch === undefined ? "" : hostText(language).tasks.readmeDraftOnly(branch) + " ";
      // An agent that finished says itself how far it reached. One that was stopped or failed had the same reach.
      const run = outcome !== "succeeded" && ran ? codingAgentRunForTask(services.runtime.db, taskId) : undefined;
      const reached = run === undefined ? "" : agentTexts(language).reached(run.posture);
      const text = hostText(language).tasks.settled(outcome, workDone(services, taskId), draft + taskSettledText({ message, ...(reason === undefined ? {} : { reason }) }, language)) + reached;
      const review = outcome === "succeeded"
        ? readmeTaskCard(services, taskId, conversationId) ?? websiteTaskCard(services.runtime.db, taskId, conversationId)
        : readmeFailedCard(services, { taskId, conversationId, outcome, message, ...(reason === undefined ? {} : { reason }), at });
      const task = outcome === "succeeded" || outcome === "failed" ? getTask(services.runtime.db, taskId) : undefined;
      const origin = outcome === "succeeded" ? task?.origin : undefined;
      const git = task?.state === outcome && ran ? gitObservationCard(services, task, conversationId) : undefined;
      const restored = origin?.kind === "interactive" && origin.readmeUndo ? readmeUndoneText(services, origin.readmeUndo.taskId) : undefined;
      const report: MessageBlock = review ?? { type: "text", format: "plain", content: restored ?? text, streaming: false };
      // Store the verified result and both literal values together. A crash before cleanup must not leave
      // a result without its location. A failure or a recovery without the original checkout stays explicit.
      if (review?.readmeReview && draftLocation && !git && !blocks?.length) {
        appendHostReply(services, {
          conversationId, messageId: draftLocationMessageId(taskId), at,
          blocks: [
            review,
            { type: "text", format: "plain", streaming: false, content: draftLocation.path },
            { type: "text", format: "plain", streaming: false, content: draftLocation.branch },
          ],
        });
      } else {
        appendHostReply(services, { conversationId, blocks: [report, ...(git ? [git] : []), ...(blocks ?? [])], at });
      }
      if (review && origin?.kind === "interactive" && origin.websiteCapture && !origin.websiteCapture.retake) {
        void offerDashboardReview(services, taskId, conversationId, language).catch(() => {
          process.stderr.write("The dashboard review could not be reported.\n");
        });
      }
      // The pointer for a person who is not looking at that conversation. A task with an effect whose outcome is unknown
      // is reported as that effect, under the same key: it is the one thing the person has to do something about, and
      // the effect sweep would otherwise say it a second time.
      let effectNotice: ReturnType<typeof unknownEffectsNotice>;
      try {
        effectNotice = unknownEffectsNotice(services.runtime.db, taskId, at, { language });
      } catch (cause) {
        process.stderr.write(`inbox: could not read the effects of task ${taskId} (${cause instanceof Error ? cause.message : String(cause)})\n`);
      }
      const standing = outcome === "succeeded" ? getIntentRunByTask(services.runtime.db, taskId) : undefined;
      const quiet = standing !== undefined && inboxQuiet(getPersistentIntent(services.runtime.db, standing.intentId), "succeeded");
      if (effectNotice !== undefined || !quiet) tryRecordNodeNotice(services, effectNotice ?? workerSettledNotice({ taskId, conversationId, outcome, message: review?.summary ?? restored ?? draft + message, ...(reason === undefined || review ? {} : { reason }), at, language }));
      // A task a peer handed over is answered there too, which is how its own task settles.
      const { runtime, conductor } = services;
      // Its owner reads the answer, so it says this node's own reasons as this node's owner is told them, in English: the
      // language over there is not known here.
      // The files its worker wrote go back with the answer, read now, before the task's worktree is taken away.
      const files = outputs === undefined || outputs.length === 0 ? {} : { files: { dataDir: runtime.dataDir, outputs } };
      if (reportDelegatedOutcome({ db: runtime.db, identity: runtime.identity, now: () => at, newId: conductor.newId }, { taskId, outcome, message: (branch === undefined ? "" : readmeDraftAnswer(branch) + " ") + taskSettledText({ message, ...(reason === undefined ? {} : { reason }) }, "en"), ...(ran === undefined ? {} : { ran }), ...notRunCode(reason), ...files })) {
        services.peerDelivery?.kick();
      }
      // One that never ran holds nothing, so no run ends after this that would tell what waited for it.
      setImmediate(() => { releaseFollowUps(services); });
    },
    // A park is not a settlement: it is reported to the conversation so the wait is not silent, but never
    // through `tryRecordNodeNotice`/`workerSettledNotice` above - that dedup key (`worker:<taskId>`) belongs to
    // this run's eventual real outcome, and a notice recorded here would suppress it once the approval is
    // decided and the run actually settles. The inbox already surfaces the pending approval itself as a
    // waiting item, derived live, so no separate notice is needed for the park to be visible.
    onWaitingApproval: ({ taskId, conversationId, message, effect }) => {
      const at = new Date().toISOString() as Instant;
      appendHostReply(services, {
        conversationId,
        text: ownerHostText(services.runtime).tasks.waitingApproval(workOf(services.runtime.db, taskId), message),
        at,
      });
      // A task a peer handed over: its owner hears it waits here, and that only this node's owner decides.
      const { runtime, conductor } = services;
      if (reportDelegatedStatus({ db: runtime.db, identity: runtime.identity, now: () => at, newId: conductor.newId }, { taskId, state: "waiting_approval", message: effect })) {
        services.peerDelivery?.kick();
      }
    },
    // Said once in the task's conversation, and to the peer that handed it over, whose owner is waiting for it too.
    onTurn: ({ taskId, conversationId, capabilityRef, state }) => {
      const at = new Date().toISOString() as Instant;
      const { runtime, conductor } = services;
      const say = ownerHostText(runtime).tasks;
      const work = workOf(runtime.db, taskId);
      appendHostReply(services, { conversationId, text: state === "waiting" ? say.waitingTurn(work) : say.turnCame(work), at });
      const told = reportDelegatedStatus({ db: runtime.db, identity: runtime.identity, now: () => at, newId: conductor.newId }, {
        taskId, capabilityRef,
        ...(state === "waiting"
          ? { state: "waiting_capability", message: "another task on this node is using what this one needs; it waits here and runs after it" }
          : { state: "running", message: "the task's turn came and it is running" }),
      });
      if (told) services.peerDelivery?.kick();
    },
  };
}
