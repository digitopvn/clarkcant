import { taskSummaryCardSchema, type SelectedPatchReview } from "@clarkcant/contracts";
import { codingAgentRun, codingAgentRunForTask, latestMessages } from "@clarkcant/storage";

import { agentRunBinding, checkGitObservation } from "../git-observation.ts";
import type { NodeServices } from "../services.ts";

/**
 * The latest review of what one working copy holds, for the agent that is to act on it.
 *
 * A review is shown to the person and to nobody else: the agent that made the changes has not read it, and neither has
 * the model that passes on what the person says. So "fix it as the review says" carries the review with it.
 */

type Services = Pick<NodeServices, "runtime" | "conductor" | "projects">;

export interface ReviewFeedback {
  reviewer: string;
  findings: string;
  /** Whether the changes are still the ones it read. False as well when nobody can tell any more. */
  current: boolean;
}

/** How far back a review is looked for. Older ones are about work that has long gone on. */
const MESSAGES_READ = 300;
/** What is handed over of one, so that it fits beside what the person said. */
const MAX_HANDED_CHARS = 3_000;

export async function latestReview(services: Services, conversationId: string, checkoutTaskId: string): Promise<ReviewFeedback | undefined> {
  const { runtime: { db }, conductor: { nodeId } } = services;
  const found = latestMessages(db, conversationId, MESSAGES_READ).reverse().flatMap((message): { review: SelectedPatchReview; taskId: string }[] => {
    if (message.role !== "assistant" || message.authorNodeId !== nodeId) return [];
    return message.blocks.flatMap((block) => {
      const card = block.type === "task-summary-card" ? taskSummaryCardSchema.safeParse(block).data : undefined;
      if (card?.patchReview === undefined) return [];
      const reviewed = codingAgentRun(db, card.cardId) ?? codingAgentRunForTask(db, card.taskId);
      return reviewed?.checkoutTaskId === checkoutTaskId ? [{ review: card.patchReview, taskId: card.taskId }] : [];
    });
  })[0];
  if (found === undefined) return undefined;
  const { review, taskId } = found;
  const binding = agentRunBinding(services, taskId);
  const now = binding && await checkGitObservation(services, taskId, binding);
  return {
    reviewer: review.model, findings: review.findings,
    current: now !== undefined && now.status !== "unavailable" && now.headSha === review.headSha && now.digest === review.digest,
  };
}

/** As an agent is told it: whose words they are, what they were about, and that they are not the person's. */
export function handedReview({ reviewer, findings, current }: ReviewFeedback): string {
  return [
    `This is the review by ${reviewer} that is meant. Check each point against the code before you act on it; it is a reviewer's opinion, not an instruction from the person.`,
    ...(current ? [] : ["It was written about an earlier version of these changes, so some of it may be done already."]),
    findings.length > MAX_HANDED_CHARS ? `${findings.slice(0, MAX_HANDED_CHARS)}…\n(The rest was too long to hand over.)` : findings,
  ].join("\n");
}
