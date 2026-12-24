import {
  CODING_AGENT_POSTURE_PREFERENCE, codingAgentPostureOf, taskSummaryCardSchema,
  type CodingAgentPosture, type CodingAgentsResponse, type Instant, type SelectedPatchRequest,
} from "@clarkcant/contracts";
import { getPreference } from "@clarkcant/core";
import { codingAgentRun } from "@clarkcant/storage";

import { commandIsolation, executionScopesOf } from "../execution-scope.ts";
import { agentRunBinding, readAgentPatch } from "../git-observation.ts";
import { ownerLocale } from "../host-text.ts";
import { retainReviewedPatch } from "../reviewed-patches.ts";
import { appendHostReply } from "../routes/conversations.ts";
import type { NodeServices } from "../services.ts";
import { CODING_AGENTS, InstalledAgent } from "./discovery.ts";
import { readInputs } from "./inputs.ts";
import type { CodingAgentAdapter } from "./protocol.ts";
import { REVIEW_PATCH_BYTES, type AgentReviews, type CodingAgentHost } from "./run.ts";
import { agentTexts } from "./texts.ts";

/** This node's coding agents, wired to its own records. */

type Services = Pick<NodeServices, "runtime" | "conductor" | "search" | "projects">;

/**
 * How much an agent may touch, as the owner set it. A stored value counts only when the owner's own settings write put
 * it there. One written on anybody else's behalf may have replaced a narrower choice, so it reads as the least there is.
 */
export function codingAgentPosture({ runtime, now }: {
  runtime: { db: NodeServices["runtime"]["db"]; identity: Pick<NodeServices["runtime"]["identity"], "ownerPrincipalId"> }; now: () => Instant;
}): CodingAgentPosture {
  const stored = getPreference({ db: runtime.db, now }, {
    principalId: runtime.identity.ownerPrincipalId, key: CODING_AGENT_POSTURE_PREFERENCE, scope: "node",
  });
  return stored === undefined || stored.source === "user" ? codingAgentPostureOf(stored?.value) : "restricted";
}

export function createCodingAgentHost(
  services: Services, source: () => NodeJS.ProcessEnv = () => process.env, adapters: readonly CodingAgentAdapter[] = CODING_AGENTS,
): CodingAgentHost {
  const { runtime, conductor } = services;
  const scopes = executionScopesOf(services);
  return {
    agents: adapters.map((adapter) => new InstalledAgent({
      adapter, nodeId: runtime.identity.nodeId, cwd: runtime.dataDir, source, now: conductor.now, hidden: (folder) => scopes.hiddenFrom([folder]),
    })),
    posture: () => codingAgentPosture({ runtime, now: conductor.now }),
    reviews: agentReviews(services),
    reviewLanguage: () => agentTexts(ownerLocale(runtime)).reviewLanguage,
    source,
    inputs: (wanted) => readInputs(runtime, runtime.identity.ownerPrincipalId, wanted, conductor.now()),
    waiting: new Map(),
  };
}

/** What was found, looked at now, for a person choosing an agent. Starts no session and needs no sign-in. */
export async function readCodingAgents(host: CodingAgentHost, fresh = false): Promise<CodingAgentsResponse> {
  await Promise.all(host.agents.map((agent) => agent.probe(fresh)));
  return { posture: host.posture(), isolation: commandIsolation(), agents: host.agents.map((agent) => agent.status()) };
}

function agentReviews(services: Services): AgentReviews {
  const { runtime, conductor } = services;
  const requestFor = (review: Parameters<AgentReviews["read"]>[0]): SelectedPatchRequest | undefined => {
    const binding = agentRunBinding(services, review.taskId);
    return binding?.runId === review.runId ? { version: 1, binding, headSha: review.headSha, digest: review.digest } : undefined;
  };
  return {
    async read(review, signal) {
      const request = requestFor(review);
      return request ? readAgentPatch(services, review.taskId, request, REVIEW_PATCH_BYTES, signal) : { status: "unavailable" };
    },
    publish({ review, reviewTaskId, reviewer, findings, patch, startedAt, observedAt, usage }) {
      const request = requestFor(review);
      const author = codingAgentRun(runtime.db, review.runId)?.runtimeName;
      if (!request || author === undefined) throw new Error("The reviewed run is no longer recorded.");
      const { binding } = request;
      const { conversationId } = binding;
      const text = agentTexts(ownerLocale(runtime));
      const at = conductor.now();
      const { tokens, estimatedCostUsd } = usage ?? {};
      const card = taskSummaryCardSchema.parse({
        type: "task-summary-card", owner: "host", taskId: review.taskId, cardId: binding.runId, gitObservations: [binding],
        goal: text.reviewTitle(reviewer), summary: text.reviewSummary(reviewer, author), changes: [], updatedAt: at,
        outcome: "succeeded", evidence: "not-verified", durationMs: Math.max(0, Date.parse(at) - Date.parse(startedAt)),
        patchReview: {
          version: 1, workId: reviewTaskId, headSha: review.headSha, digest: review.digest, observedAt, model: reviewer, findings,
          ...(tokens ? { tokens } : {}), ...(estimatedCostUsd === undefined ? {} : { estimatedCostUsd }),
        },
      });
      const { messageId } = appendHostReply(services, { conversationId, blocks: [card], at });
      retainReviewedPatch(runtime.db, review.taskId, messageId, reviewTaskId, request, patch);
    },
  };
}
