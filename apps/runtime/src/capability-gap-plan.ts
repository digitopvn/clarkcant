import { createHash } from "node:crypto";

import {
  REACH_EXPANSION_ALTERNATIVES_MAX,
  REACH_EXPANSION_LIST_MAX,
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
  type CapabilityRef,
  type DirectoryEntry,
  type Instant,
  type ReachExpansionPlan,
  type RiskLane,
} from "@clarkcant/contracts";
import { parseManifest, readPackageFile } from "@clarkcant/core";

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
 * The capabilities a listing's package asks to use, read from its files where this node holds them (a local source).
 * Empty for a package that is not fetched yet, which is then asked about each capability after it is installed.
 */
export function listedCapabilities(entry: DirectoryEntry): CapabilityRef[] {
  if (entry.source.kind !== "local") return [];
  const file = readPackageFile({ entry: { source: entry.source }, relativePath: "clarkcant.json" });
  if (!file.ok) return [];
  try {
    const parsed = parseManifest(JSON.parse(file.bytes.toString("utf8")), {});
    const refs = parsed.ok ? parsed.manifest.requestedCapabilities : [];
    // Never cut short: a list too long to show whole is not consented to.
    return refs.length > REACH_EXPANSION_LIST_MAX ? [] : [...refs];
  } catch {
    return [];
  }
}

/**
 * The option a listing offers, or undefined when it cannot be put as one a person could read and decide: a source that
 * names no exact bytes, or a reach too long for one question.
 */
export function acquisitionOptionFor(
  entry: DirectoryEntry,
  nodeId: string,
  capabilities: readonly CapabilityRef[] = [],
): AcquisitionPlan | undefined {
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
    // Named only where the package's files can be read before it is installed; the yes covers exactly these.
    provides: [...capabilities],
    actions: [
      { kind: "install", summary: `Install ${name}` },
      ...(capabilities.length === 0 ? [] : [{ kind: "enable", summary: `Let it use ${capabilities.join(", ")}`.slice(0, 300) }]),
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

/**
 * The one question a gap raises: the option recommended, with the other real choices beside it.
 *
 * A yes may be kept for the task or as a standing preference, except for code that runs unconfined on this machine,
 * which is asked about every time.
 */
export function gapReachPlan(input: {
  planId: string;
  goal: string;
  option: AcquisitionPlan;
  alternatives?: readonly AcquisitionPlan[];
  taskId?: string;
  at: Instant;
}): ReachExpansionPlan {
  // Offered when any choice may be remembered; `consentScopesFor` then keeps an unconfined one to this once.
  const asksEveryTime = [input.option, ...(input.alternatives ?? [])].every((one) => one.trustLane === "trusted-native");
  return reachExpansionPlanSchema.parse({
    version: REACH_EXPANSION_VERSION,
    planId: reachExpansionPlanIdSchema.parse(input.planId),
    goal: input.goal.slice(0, GOAL_MAX),
    ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
    recommended: input.option,
    alternatives: (input.alternatives ?? []).slice(0, REACH_EXPANSION_ALTERNATIVES_MAX),
    consentOptions: asksEveryTime ? ["once"] : ["once", ...(input.taskId === undefined ? [] : ["task"]), "standing"],
    createdAt: input.at,
  });
}
