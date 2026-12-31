import { createHash } from "node:crypto";

import {
  REACH_EXPANSION_VERSION,
  acquisitionPlanSchema,
  canonicalReach,
  capabilityCandidateIdSchema,
  declaredReachOf,
  nodeIdSchema,
  reachExpansionPlanIdSchema,
  reachExpansionPlanSchema,
  riskLaneFor,
  verifiablePackageSourceSchema,
  type AcquisitionPlan,
  type DirectoryEntry,
  type Instant,
  type ReachExpansionPlan,
  type RiskLane,
} from "@clarkcant/contracts";

/**
 * What installing one directory listing would reach, as a reach-expansion option, and which of several listings
 * reaches least. Pure: it reads the listing's claims, which the install path holds the artifact to.
 */

/** The longest goal stored with a plan (`reachExpansionPlanSchema`). */
const GOAL_MAX = 500;

/**
 * Everything the listing says the package may reach, scopes and purposes included, in one canonical string. A yes is
 * bound to it: the plan compares what is reached item by item, and this refuses any other change to what was shown.
 */
export function listingBinding(entry: DirectoryEntry): string {
  return JSON.stringify([canonicalReach(entry.declaredReach ?? declaredReachOf({ facets: [] })), entry.resources ?? null]);
}

/**
 * The option a listing offers, or undefined when it cannot be put as one a person could read and decide: a source that
 * names no exact bytes, or a reach too long for one question.
 */
export function acquisitionOptionFor(entry: DirectoryEntry, nodeId: string): AcquisitionPlan | undefined {
  const source = verifiablePackageSourceSchema.safeParse(entry.source);
  if (!source.success) return undefined;
  const reach = entry.declaredReach ?? declaredReachOf({ facets: [] });
  const connections = reach.connections ?? [];
  const origins = new Map<string, string>();
  for (const item of reach.origins) origins.set(item.origin, item.purpose);
  for (const item of connections) {
    for (const endpoint of item.endpoints) origins.set(endpoint, `The ${item.displayName} account connection.`);
  }
  const credentials = [
    ...reach.secrets.map((item) => ({ name: item.name, purpose: item.purpose })),
    ...reach.browserTokens.map((item) => ({ name: item.provider, purpose: item.purpose })),
    ...connections.map((item) => ({ name: item.provider, purpose: `Connect ${item.displayName}.` })),
  ];
  const name = `${entry.packageId}@${entry.version}`.slice(0, 280);
  const parsed = acquisitionPlanSchema.safeParse({
    // The digest is part of the identity, so republished bytes are another candidate.
    candidateId: capabilityCandidateIdSchema.parse(
      `cand_${createHash("sha256").update(`${entry.packageId}\n${entry.version}\n${entry.digest}`).digest("hex").slice(0, 32)}`,
    ),
    summary: `Install ${name}.`,
    acquisition: { kind: "package", source: source.data },
    location: { nodeId: nodeIdSchema.parse(nodeId) },
    provides: [],
    actions: [
      { kind: "install", summary: `Install ${name}` },
      ...(credentials.length === 0 ? [] : [{ kind: "connect", summary: "Give it the credential or account it asks for" }]),
    ],
    reach: {
      filesystem: [],
      networkOrigins: [...origins].map(([origin, purpose]) => ({ origin, purpose })),
      dataRecipients: [],
      credentials,
      grants: [],
    },
    trustLane: riskLaneFor([...entry.isolations.map((facet) => facet.isolation), entry.riskTier]),
  });
  return parsed.success ? parsed.data : undefined;
}

const LANES: readonly RiskLane[] = ["declarative", "isolated-ui", "service", "trusted-native"];

export interface GapOption {
  entry: DirectoryEntry;
  option: AcquisitionPlan;
  /** How many of the need's words the listing matched. */
  matched: number;
}

/**
 * Least reach first: no new credential, then the lane its code runs in, then how many origins it talks to, then the
 * better match. Replaceable: nothing else depends on the order.
 */
export function leastReachFirst(a: GapOption, b: GapOption): number {
  return (
    Number(a.option.reach.credentials.length > 0) - Number(b.option.reach.credentials.length > 0) ||
    LANES.indexOf(a.option.trustLane) - LANES.indexOf(b.option.trustLane) ||
    a.option.reach.networkOrigins.length - b.option.reach.networkOrigins.length ||
    b.matched - a.matched ||
    a.entry.packageId.localeCompare(b.entry.packageId)
  );
}

/** The one question a gap raises: the option recommended, asked for once. */
export function gapReachPlan(input: { planId: string; goal: string; option: AcquisitionPlan; at: Instant }): ReachExpansionPlan {
  return reachExpansionPlanSchema.parse({
    version: REACH_EXPANSION_VERSION,
    planId: reachExpansionPlanIdSchema.parse(input.planId),
    goal: input.goal.slice(0, GOAL_MAX),
    recommended: input.option,
    alternatives: [],
    consentOptions: ["once"],
    createdAt: input.at,
  });
}
