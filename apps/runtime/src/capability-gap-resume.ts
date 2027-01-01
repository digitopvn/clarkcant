import { isUsable, nowInstant } from "@clarkcant/contracts";
import { activeGeneration, getCapability, packageProvidedCapabilities } from "@clarkcant/core";
import { getTask } from "@clarkcant/storage";

import { stopHolding } from "./application/emergency-stop.ts";
import { resumeTasksWaitingOnCapability } from "./capability-waiters.ts";
import type { GapAsk } from "./application/package-install.ts";
import type { InstallApprovalDecisionOutcome } from "./application/install-approval.ts";
import { continueConversationAfterInteraction, type ContinuationServices } from "./continue-after-interaction.ts";
import { ownerLocale } from "./host-text.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";

/**
 * Carrying a task on after the person answered the question a capability gap raised.
 *
 * What was installed is checked before the model is told it can go on, and a refusal or a failure is said as one, so
 * the task never resumes on a capability that is not there.
 */

export type GapResumeServices = ContinuationServices &
  Pick<NodeServices, "peerDelivery" | "search"> &
  Partial<Pick<NodeServices, "serviceHost">>;

/** Why an installed package cannot be used yet. */
type Unready =
  | { kind: "not-active" }
  | { kind: "consent"; refs: string }
  | { kind: "service"; state: string }
  | { kind: "unusable"; refs: string };

/** Why the installed package cannot be used yet, for the model, or undefined when it can. */
export async function notReady(
  services: Parameters<typeof unready>[0],
  answer: Parameters<typeof unready>[1],
): Promise<string | undefined> {
  const why = await unready(services, answer);
  switch (why?.kind) {
    case undefined: return undefined;
    case "not-active": return "the installed version is not the active one";
    case "consent": return `the user still has to approve ${why.refs}`;
    case "service": return `its service is ${why.state}`;
    case "unusable": return `${why.refs} is not ready to use`;
  }
}

/** The same reason as a sentence of the owner's own language: said to the person, so no English is set inside it. */
function waitingSentence(packageId: string, why: Unready | undefined, english: boolean): string {
  if (why?.kind === "service" && (why.state === "starting" || why.state === "restarting")) {
    return english
      ? `${packageId} is installed and its service is still starting. The task runs by itself once the service is ready.`
      : `Đã cài ${packageId}, dịch vụ của gói đang khởi động. Việc sẽ tự chạy khi dịch vụ sẵn sàng.`;
  }
  if (why?.kind === "consent") {
    return english
      ? `${packageId} is installed, but you still have to allow ${why.refs}, so the task is still waiting.`
      : `Đã cài ${packageId}, nhưng bạn còn phải cho phép ${why.refs}, nên việc vẫn đang chờ.`;
  }
  return english
    ? `${packageId} is installed, but what the task needs is not usable yet, so the task is still waiting. It runs by itself once that is usable.`
    : `Đã cài ${packageId}, nhưng thứ việc này cần chưa dùng được nên việc vẫn đang chờ. Khi dùng được, việc sẽ tự chạy.`;
}

async function unready(
  services: {
    runtime: { db: GapResumeServices["runtime"]["db"]; identity: { nodeId: string } };
    conductor: Pick<GapResumeServices["conductor"], "newId">;
    serviceHost?: Pick<NonNullable<GapResumeServices["serviceHost"]>, "reconcile" | "status"> | undefined;
  },
  answer: { packageId: string; version: string; pendingCapabilities: readonly { ref: string }[] },
): Promise<Unready | undefined> {
  const { db, identity } = services.runtime;
  const registry = { db, nodeId: identity.nodeId };
  const active = activeGeneration(
    { ...registry, now: nowInstant, newId: services.conductor.newId },
    answer.packageId,
    identity.nodeId,
  );
  if (active === undefined || active.version !== answer.version) return { kind: "not-active" };
  if (answer.pendingCapabilities.length > 0) {
    return { kind: "consent", refs: answer.pendingCapabilities.map((pending) => pending.ref).join(", ") };
  }
  await services.serviceHost?.reconcile();
  const stopped = (services.serviceHost?.status() ?? []).find(
    (service) => service.packageId === answer.packageId && service.state !== "running",
  );
  if (stopped !== undefined) return { kind: "service", state: stopped.state };
  const unusable = packageProvidedCapabilities(registry)
    .filter((entry) => entry.generation === active.generationId)
    .filter((entry) => {
      const descriptor = getCapability(registry, entry.ref, identity.nodeId);
      return descriptor === undefined || !isUsable(descriptor.readiness);
    });
  return unusable.length === 0 ? undefined : { kind: "unusable", refs: unusable.map((entry) => entry.ref).join(", ") };
}

/**
 * A parked background task goes on without a model turn: once the capability is usable the waiters run it and say so.
 * Anything else is said in its conversation as it is, and the task stays parked.
 */
async function resumeParkedTask(
  services: GapResumeServices,
  gap: GapAsk,
  packageId: string,
  answer: InstallApprovalDecisionOutcome,
): Promise<void> {
  let why: Unready | undefined;
  if (answer.ok && answer.decision === "granted") {
    await services.serviceHost?.reconcile();
    if (resumeTasksWaitingOnCapability(services, { asked: gap.plan.taskId }).some((task) => task.conversationId === gap.conversationId)) return;
    why = await unready(services, answer);
    // The service may have come up while it was being looked at, and taken the task with it.
    if (gap.plan.taskId !== undefined && getTask(services.runtime.db, gap.plan.taskId)?.state !== "waiting_capability") return;
  }
  const english = ownerLocale(services.runtime) === "en";
  const said =
    answer.ok && answer.decision === "denied"
      ? english
        ? `You said no to ${packageId}, so the task is still waiting and has not run.`
        : `Bạn không đồng ý cài ${packageId}, nên việc vẫn đang chờ và chưa chạy.`
      : answer.ok
        ? waitingSentence(packageId, why, english)
        : english
          ? `${packageId} was not installed (${answer.code}), so the task is still waiting.`
          : `Chưa cài được ${packageId} (${answer.code}), nên việc vẫn đang chờ.`;
  appendHostReply(services, { conversationId: gap.conversationId, text: said, at: nowInstant() });
}

export async function resumeAfterGapDecision(
  services: GapResumeServices,
  input: { approvalId: string; packageId: string; gap: GapAsk; answer: InstallApprovalDecisionOutcome },
): Promise<void> {
  const { runtime } = services;
  const { gap, answer, packageId } = input;
  if (gap.plan.taskId !== undefined) {
    await resumeParkedTask(services, gap, packageId, answer);
    return;
  }
  let text: string;
  let note: string;
  if (answer.ok && answer.decision === "denied") {
    text = `Người dùng không đồng ý cài ${packageId}.`;
    note =
      "Người dùng đã từ chối. Đừng xin lại gói này cho việc đang làm; làm phần làm được mà không cần nó và nói rõ phần nào chưa làm.";
  } else if (answer.ok && answer.decision === "granted") {
    const why = await notReady(services, answer);
    text = `Người dùng đã đồng ý cài ${packageId}.`;
    note =
      why === undefined
        ? "Gói đã cài và đã kiểm tra là dùng được. Làm tiếp việc người dùng đã yêu cầu; đừng bắt họ nói lại."
        : `Gói đã cài nhưng chưa dùng được: ${why}. Nói đúng như vậy, đừng nhận là đã xong việc.`;
  } else if (!answer.ok && answer.code === "APPROVAL_EXPIRED") {
    text = `Câu hỏi cài ${packageId} đã hết hạn mà chưa được trả lời.`;
    note =
      "Chưa cài gì. Đừng tự hỏi lại; làm phần làm được mà không cần gói này, nói rõ phần nào chưa làm và rằng người dùng có thể yêu cầu hỏi lại.";
  } else if (!answer.ok && answer.code === "REACH_CHANGED") {
    text = `Gói ${packageId} đã thay đổi so với lúc hỏi, nên chưa cài.`;
    note = "Chưa cài gì vì listing đã khác. Nếu vẫn cần, gọi request_capability để hỏi về bản hiện tại.";
  } else {
    text = `Cài ${packageId} không thành công.`;
    note = `Không cài được (${answer.ok ? "unknown" : answer.code}). Nói thật là chưa làm được và phần nào vẫn làm được.`;
  }
  // An emergency stop starts no turn, so the answer is written into the conversation rather than lost.
  if (stopHolding(runtime.db, runtime.identity.nodeId) !== undefined) {
    const said =
      ownerLocale(runtime) === "en"
        ? `Your answer about ${packageId} is recorded. An emergency stop is on, so the work does not go on by itself; ask again after you resume.`
        : `${text} Đang dừng khẩn cấp nên việc không tự chạy tiếp; hãy yêu cầu lại sau khi tiếp tục.`;
    appendHostReply(services, { conversationId: gap.conversationId, text: said, at: nowInstant() });
    return;
  }
  await continueConversationAfterInteraction(services, {
    conversationId: gap.conversationId,
    principal: { principalId: runtime.identity.ownerPrincipalId, kind: "user", nodeId: runtime.identity.nodeId },
    at: nowInstant(),
    offer: { approvalId: input.approvalId },
    ...(gap.origin === undefined ? {} : { origin: gap.origin }),
    text,
    note,
    data: `Mục tiêu Clark đã nêu khi hỏi: ${gap.goal}`,
  });
}
