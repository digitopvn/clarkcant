import { IMPROVEMENT_VERSION, type ImprovementsResponse, type Instant } from "@clarkcant/contracts";
import { proposeImprovements } from "@clarkcant/core";
import { improvementEvidence } from "@clarkcant/storage";

import { improvementFinding, improvementProposal } from "./improvement-text.ts";
import type { NodeServices } from "./services.ts";

/** How far back the observer looks. */
export const IMPROVEMENT_WINDOW_DAYS = 30;

/**
 * The host's improvement observer, asked. It reads this node's records and answers; it keeps nothing, changes nothing
 * and asks no model.
 */
export function readImprovements(
  services: Pick<NodeServices, "runtime">,
  input: { at: Instant; locale: "vi" | "en" },
): ImprovementsResponse {
  const since = new Date(Date.parse(input.at) - IMPROVEMENT_WINDOW_DAYS * 86_400_000).toISOString() as Instant;
  const evidence = improvementEvidence(services.runtime.db, {
    nodeId: services.runtime.identity.nodeId,
    principalId: services.runtime.identity.ownerPrincipalId,
    since,
    at: input.at,
  });
  return {
    version: IMPROVEMENT_VERSION,
    checkedAt: input.at,
    windowDays: IMPROVEMENT_WINDOW_DAYS,
    hypotheses: proposeImprovements(evidence, IMPROVEMENT_WINDOW_DAYS).map((hypothesis) => ({
      ...hypothesis,
      finding: improvementFinding(hypothesis, input.locale),
      proposedChange: improvementProposal(hypothesis, input.locale),
    })),
  };
}
