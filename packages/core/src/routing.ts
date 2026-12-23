import {
  type CapabilityDescriptor,
  type DataClass,
  type Instant,
  type RouteCost,
  type RouteReasonCode,
  type RouteRejectionCode,
  ROUTE_EVIDENCE_MAX_AGE_MS,
  routeCostRank,
} from "@clarkcant/contracts";

/**
 * Task-to-node routing.
 *
 * Placement is not "send it wherever there is capacity". A node is a candidate only when its owner lets this one run
 * work there; then what the task needs decides, in this order: the capability, where the data is, and whether the node
 * can take it now. Only among nodes that pass all of these does the person's preference, and then the cost, choose. A
 * node that fails a rule is out, never merely behind, so no amount of spare capacity or low cost puts a task on a node
 * that lacks the data, and "sửa ứng dụng trên máy này" is never forwarded to a server because the network is fast.
 */

/** Why a node may not be asked to run anything, when it may not. */
export type RouteAuthorityProblem = "NODE_UNKNOWN" | "NOT_ALLOWED" | "GRANT_REVOKED" | "GRANT_EXPIRED";

/** One node, as facts about this task on it. Facts it did not give are the closed ones. */
export interface RouteCandidate {
  nodeId: string;
  /** The node the task was asked for on. */
  here: boolean;
  /** Absent when its owner allows this node to run work there. */
  authority?: RouteAuthorityProblem;
  /** Whether it speaks a protocol a routed task can be handed over in. */
  compatible: boolean;
  /** The capabilities it has, and whether each can be used now. */
  capabilities: readonly { ref: string; ready: boolean }[];
  /** Capabilities whose credentials are on this node. They are never copied, so they cannot run anywhere else. */
  connectionBoundRefs?: readonly string[];
  /** Which of the task's resources this node holds and may use, by their ids in the request. */
  resourceIds: readonly string[];
  allowedDataClasses: readonly DataClass[];
  /** Whether it answered. A node that did not is out whatever it said before. */
  reachable: boolean;
  /** When it last said any of this. Absent for this node, which is read directly. */
  answeredAt?: Instant;
  /** It is running as much as it can. */
  atCapacity: boolean;
  cost: RouteCost;
}

export interface RouteRequest {
  requiredCapabilityRefs: readonly string[];
  /** Required capabilities whose credentials must not be copied to another node. */
  connectionBoundCapabilityRefs?: readonly string[];
  /** The resources the task has to be able to use. */
  requiredResourceIds: readonly string[];
  /** The most sensitive class anything the task would send carries. */
  dataClass: DataClass;
  /** Files of this node's would be sent with the task if it ran elsewhere. */
  sendsFiles: boolean;
  /** The person asked that their data stay on this node. */
  keepHere: boolean;
  /** The node the person named. */
  namedNodeId?: string;
  at: Instant;
}

export interface RouteRefused {
  nodeId: string;
  code: RouteRejectionCode;
}

export type RouteOutcome =
  | { ok: true; nodeId: string; reason: RouteReasonCode; rejected: RouteRefused[] }
  /** `code` is why the named node, or the node that came closest, cannot run it. */
  | { ok: false; code: RouteRejectionCode; nodeId?: string; rejected: RouteRefused[] };

/** How far a node gets before it is out, furthest last: what a person has to change is the last thing in the way. */
const GATES: readonly (readonly RouteRejectionCode[])[] = [
  ["NODE_UNKNOWN", "NOT_ALLOWED", "GRANT_REVOKED", "GRANT_EXPIRED", "PROTOCOL_INCOMPATIBLE"],
  ["CAPABILITY_MISSING"],
  ["DATA_ELSEWHERE", "DATA_SPLIT", "DATA_KEPT_HERE", "DATA_CLASS"],
  ["UNREACHABLE", "SUMMARY_STALE", "CAPABILITY_NOT_READY", "AT_CAPACITY"],
];

function gateOf(code: RouteRejectionCode): number {
  return GATES.findIndex((codes) => codes.includes(code));
}

/** The first rule a node fails, or `undefined` when it could run the task now. */
function problemWith(request: RouteRequest, candidate: RouteCandidate, all: readonly RouteCandidate[]): RouteRejectionCode | undefined {
  if (candidate.authority !== undefined) return candidate.authority;
  if (!candidate.compatible) return "PROTOCOL_INCOMPATIBLE";
  // A node that did not answer said nothing about what it has: calling that a missing capability would be a guess.
  if (!candidate.reachable) return "UNREACHABLE";

  const has = new Map(candidate.capabilities.map((capability) => [capability.ref, capability.ready]));
  if (request.requiredCapabilityRefs.some((ref) => !has.has(ref))) return "CAPABILITY_MISSING";
  const bound = candidate.connectionBoundRefs ?? [];
  if ((request.connectionBoundCapabilityRefs ?? []).some((ref) => !bound.includes(ref))) return "CAPABILITY_MISSING";

  const missing = request.requiredResourceIds.filter((id) => !candidate.resourceIds.includes(id));
  if (missing.length > 0) {
    // Held in parts by several nodes, and whole by none: a different thing to put right than data that is one place else.
    const held = (node: RouteCandidate): number => request.requiredResourceIds.filter((id) => node.resourceIds.includes(id)).length;
    const wholeSomewhere = all.some((node) => held(node) === request.requiredResourceIds.length);
    return !wholeSomewhere && held(candidate) > 0 ? "DATA_SPLIT" : "DATA_ELSEWHERE";
  }
  if (!candidate.here) {
    // Files of this node's going with the task are data leaving it, which is what the person ruled out.
    if (request.keepHere && request.sendsFiles) return "DATA_KEPT_HERE";
    if (!candidate.allowedDataClasses.includes(request.dataClass)) return "DATA_CLASS";
    const answered = candidate.answeredAt === undefined ? Number.NaN : Date.parse(candidate.answeredAt);
    if (!(Date.parse(request.at) - answered <= ROUTE_EVIDENCE_MAX_AGE_MS)) return "SUMMARY_STALE";
  }
  if (request.requiredCapabilityRefs.some((ref) => has.get(ref) !== true)) return "CAPABILITY_NOT_READY";
  if (candidate.atCapacity) return "AT_CAPACITY";
  return undefined;
}

/**
 * Choose the node that runs a task.
 *
 * Eligibility first, preference after: scoring every node and taking the highest is how a task ends up on one that
 * cannot do it. A node the person named is the only one considered: when it cannot run the task the answer says why,
 * and the task is never quietly put somewhere else. With no name, a task that this node can run stays here; cost only
 * chooses among other nodes when this one cannot.
 *
 * Every node passed over comes back with one reason.
 */
export function routeTask(request: RouteRequest, candidates: readonly RouteCandidate[]): RouteOutcome {
  const judged = candidates.map((candidate) => ({ candidate, problem: problemWith(request, candidate, candidates) }));
  const named = request.namedNodeId;

  if (named !== undefined) {
    const target = judged.find((entry) => entry.candidate.nodeId === named);
    const others = judged
      .filter((entry) => entry.candidate.nodeId !== named)
      .map((entry): RouteRefused => ({ nodeId: entry.candidate.nodeId, code: entry.problem ?? "OTHER_NAMED" }));
    if (target === undefined) return { ok: false, code: "NODE_UNKNOWN", nodeId: named, rejected: others };
    if (target.problem !== undefined) {
      return { ok: false, code: target.problem, nodeId: named, rejected: [{ nodeId: named, code: target.problem }, ...others] };
    }
    return { ok: true, nodeId: named, reason: "NAMED", rejected: others };
  }

  const eligible = judged.filter((entry) => entry.problem === undefined).map((entry) => entry.candidate);
  const refused = judged.flatMap((entry): RouteRefused[] =>
    entry.problem === undefined ? [] : [{ nodeId: entry.candidate.nodeId, code: entry.problem }],
  );
  if (eligible.length === 0) {
    // The node that came closest is the one worth telling the person about; this node, when none came closer.
    const here = new Set(candidates.filter((candidate) => candidate.here).map((candidate) => candidate.nodeId));
    const closest = [...refused].sort(
      (a, b) => gateOf(b.code) - gateOf(a.code) || Number(here.has(b.nodeId)) - Number(here.has(a.nodeId)) || a.nodeId.localeCompare(b.nodeId),
    )[0];
    return closest === undefined
      ? { ok: false, code: "NODE_UNKNOWN", rejected: [] }
      : { ok: false, code: closest.code, nodeId: closest.nodeId, rejected: refused };
  }

  // A task this node can run stays here: nothing sent it anywhere else, and moving it would move the person's words for
  // no reason they gave. Otherwise cost decides, then the id, so the same facts always choose the same node.
  const chosen =
    eligible.find((candidate) => candidate.here) ??
    [...eligible].sort((a, b) => routeCostRank(a.cost) - routeCostRank(b.cost) || a.nodeId.localeCompare(b.nodeId))[0]!;
  const rest = eligible.filter((candidate) => candidate.nodeId !== chosen.nodeId);
  return {
    ok: true,
    nodeId: chosen.nodeId,
    reason: chosen.here ? "STAYS_HERE" : rest.length > 0 ? "LOWEST_COST" : onlyReason(refused),
    rejected: [...refused, ...rest.map((candidate): RouteRefused => ({ nodeId: candidate.nodeId, code: "NOT_PREFERRED" }))],
  };
}

/** What the only node that could run it has and the others do not, by the furthest rule any of them failed. */
function onlyReason(refused: readonly RouteRefused[]): RouteReasonCode {
  const furthest = Math.max(0, ...refused.map((entry) => gateOf(entry.code)));
  return furthest === 1 ? "ONLY_CAPABILITY" : furthest === 2 ? "ONLY_DATA" : "ONLY_AVAILABLE";
}

/**
 * Whether a capability must stay where its credentials are.
 *
 * Connections are owned by one node and their tokens are not replicated, so any
 * capability backed by a connection is implicitly bound to that node.
 */
export function connectionBoundRefs(descriptors: readonly CapabilityDescriptor[]): string[] {
  return descriptors.filter((descriptor) => descriptor.requiresConnection).map((d) => d.ref);
}

/**
 * Ambiguity check before a write.
 *
 * If a request could mean two different projects, the blueprint requires exactly
 * one clarifying question rather than a guess followed by an apology
 * (acceptance test T19).
 */
export function disambiguate(
  candidates: readonly { id: string; label: string }[],
  /** A decider's answer, when one already chose. Honoured only if it names a candidate. */
  chosen?: string,
): { resolved: true; id: string } | { resolved: false; question: string; options: string[] } {
  if (chosen !== undefined) {
    const match = candidates.find((candidate) => candidate.id === chosen);
    if (match !== undefined) return { resolved: true, id: match.id };
  }
  if (candidates.length === 1) return { resolved: true, id: candidates[0]!.id };
  if (candidates.length === 0) {
    return {
      resolved: false,
      question: "Which project should this apply to? None is registered yet.",
      options: [],
    };
  }
  return {
    resolved: false,
    question: `Which one did you mean? ${candidates.length} projects match.`,
    options: candidates.slice(0, 5).map((candidate) => candidate.label),
  };
}
