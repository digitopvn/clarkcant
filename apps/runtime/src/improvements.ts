import { IMPROVEMENT_VERSION, improvementDismissalsSchema, type ImprovementDismissals, type ImprovementsResponse, type Instant } from "@clarkcant/contracts";
import { proposeImprovements, readRegisteredPreference, writeRegisteredPreference } from "@clarkcant/core";
import { improvementEvidence } from "@clarkcant/storage";

import { improvementFinding, improvementProposal } from "./improvement-text.ts";
import type { NodeServices } from "./services.ts";

/** How far back the observer looks. A dismissal holds for the same time. */
export const IMPROVEMENT_WINDOW_DAYS = 30;

const DISMISSALS = "improvements.dismissed";

const windowStart = (at: Instant): Instant => new Date(Date.parse(at) - IMPROVEMENT_WINDOW_DAYS * 86_400_000).toISOString() as Instant;

/** The dismissals still in force at `at`. One that cannot be read hides nothing. */
function dismissals(services: Pick<NodeServices, "runtime">, at: Instant): ImprovementDismissals {
  const stored = readRegisteredPreference(
    { db: services.runtime.db, now: () => at },
    { principalId: services.runtime.identity.ownerPrincipalId, key: DISMISSALS },
  )?.value;
  const since = windowStart(at);
  return Object.fromEntries(Object.entries(improvementDismissalsSchema.safeParse(stored).data ?? {}).filter(([, when]) => when > since));
}

/**
 * The host's improvement observer, asked. It reads this node's records and answers; asking changes nothing and asks no
 * model. A finding the person dismissed is left out and counted.
 */
export function readImprovements(
  services: Pick<NodeServices, "runtime">,
  input: { at: Instant; locale: "vi" | "en" },
): ImprovementsResponse {
  const evidence = improvementEvidence(services.runtime.db, {
    nodeId: services.runtime.identity.nodeId,
    principalId: services.runtime.identity.ownerPrincipalId,
    since: windowStart(input.at),
    at: input.at,
  });
  const hidden = dismissals(services, input.at);
  const found = proposeImprovements(evidence, IMPROVEMENT_WINDOW_DAYS);
  const shown = found.filter((hypothesis) => hidden[hypothesis.hypothesisId] === undefined);
  return {
    version: IMPROVEMENT_VERSION,
    checkedAt: input.at,
    windowDays: IMPROVEMENT_WINDOW_DAYS,
    dismissed: found.length - shown.length,
    hypotheses: shown.map((hypothesis) => ({
      ...hypothesis,
      finding: improvementFinding(hypothesis, input.locale),
      proposedChange: improvementProposal(hypothesis, input.locale),
    })),
  };
}

function keep(services: Pick<NodeServices, "runtime">, value: ImprovementDismissals, at: Instant): boolean {
  return writeRegisteredPreference(
    { db: services.runtime.db, now: () => at },
    { principalId: services.runtime.identity.ownerPrincipalId, key: DISMISSALS, value, source: "user" },
  ).ok;
}

/** Stop showing one finding the list holds now. The caller has checked that the owner asked. */
export function dismissImprovement(
  services: Pick<NodeServices, "runtime">,
  input: { hypothesisId: string; at: Instant; locale: "vi" | "en" },
): { ok: true; finding: string } | { ok: false } {
  const listed = readImprovements(services, input).hypotheses.find(({ hypothesisId }) => hypothesisId === input.hypothesisId);
  if (listed === undefined) return { ok: false };
  const kept = keep(services, { ...dismissals(services, input.at), [listed.hypothesisId]: input.at }, input.at);
  return kept ? { ok: true, finding: listed.finding } : { ok: false };
}

/** Show every dismissed finding again, and answer how many that is. */
export function restoreImprovements(services: Pick<NodeServices, "runtime">, at: Instant): number {
  const count = Object.keys(dismissals(services, at)).length;
  return keep(services, {}, at) ? count : 0;
}
