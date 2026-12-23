import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";

import {
  type Instant,
  type PeerAuthority,
  type PeerReadiness,
  type PeerReadinessRequest,
  type RouteCost,
  type RouteRejectionCode,
  type TaskResource,
  MESH_ROUTING_VERSION,
  NODELINK_VERSIONS,
  capabilityRefSchema,
  checkGrant,
  costExceeds,
} from "@clarkcant/contracts";
import { automationCapabilityFor, canRunHere, getCapability } from "@clarkcant/core";
import { type Database, getPeerAllowance, oneRow } from "@clarkcant/storage";

import { grantResource, localResources } from "./delegation.ts";
import { readModelPool } from "./model-registry.ts";
import type { NodeIdentity } from "./node.ts";
import type { NodeServices } from "./services.ts";

/**
 * Whether this node could run a task for a paired one right now.
 *
 * One answer, given twice: when the other node asks before it hands a task over, and again when the task arrives. The
 * second is the one that counts, so a node never runs a task on terms that changed while it was on its way. Everything
 * is read from what this node's owner allowed that peer, and a peer nothing is allowed learns only that.
 */

export interface MeshReadinessDeps {
  db: Database;
  identity: Pick<NodeIdentity, "nodeId" | "localToken">;
  now: () => Instant;
  /** Whether a worker is free now. Absent on a node that runs no tasks, which is never free. */
  hasFreeWorker?: () => boolean;
  /** Whether one more task may wait here for its turn. Absent on a node that runs no tasks, where none may. */
  takesOneMore?: () => boolean;
  /** What a task run here costs. */
  cost: () => RouteCost;
}

/** What `readinessFor` needs, from a running node. */
export function meshReadinessDepsOf(services: NodeServices, now: () => Instant): MeshReadinessDeps {
  return {
    db: services.runtime.db,
    identity: services.runtime.identity,
    now,
    ...(services.taskDispatch === undefined
      ? {}
      : { hasFreeWorker: () => services.taskDispatch?.hasFreeWorker() ?? false, takesOneMore: () => services.taskDispatch?.takesOneMore() ?? false }),
    cost: () => taskCostHere(services),
  };
}

/**
 * What a task run on this node costs its owner: `none` when every model a worker could be given runs on this machine,
 * `metered` when any of them is hosted, and `unknown` when nothing here says where a model runs.
 */
export function taskCostHere(services: Pick<NodeServices, "runtime" | "taskDispatch" | "currentModel">): RouteCost {
  if (services.taskDispatch?.workersRunAModel() !== true) return "unknown";
  const { db, identity } = services.runtime;
  const pool = readModelPool(db, identity.ownerPrincipalId).profiles.filter((profile) => profile.enabled);
  const configured = services.currentModel?.();
  const known = [
    ...pool.map((profile) => profile.trustClass),
    // The model this node falls back to, when the pool does not already say where it runs.
    ...(configured === undefined || pool.some((profile) => profile.provider === configured.provider && profile.modelId === configured.id)
      ? []
      : [undefined]),
  ];
  if (known.length === 0) return "unknown";
  if (known.some((trust) => trust !== undefined && trust !== "local")) return "metered";
  return known.every((trust) => trust === "local") ? "none" : "unknown";
}

/** Whether the capability is held by a run already: this node gives it to one task at a time. */
function capabilityHeld(deps: Pick<MeshReadinessDeps, "db" | "identity" | "now">, capabilityRef: string): boolean {
  return (
    oneRow<{ one: number }>(
      deps.db,
      `SELECT 1 AS one FROM leases
        WHERE resource_node_id = ? AND resource_id = ? AND resource_kind = 'capability' AND released_at IS NULL AND expires_at > ? LIMIT 1`,
      deps.identity.nodeId,
      capabilityRef,
      deps.now(),
    ) !== undefined
  );
}

/** Whether this node is running as much as it can of what the task needs. */
export function atCapacity(deps: MeshReadinessDeps, capabilityRef: string): boolean {
  return deps.hasFreeWorker?.() !== true || capabilityHeld(deps, capabilityRef);
}

/** The facts this node gives the asking peer about one task, inside what its owner allows that peer. */
export function readinessFor(deps: MeshReadinessDeps, peerNodeId: string, request: PeerReadinessRequest): PeerReadiness {
  const at = deps.now();
  const allowance = getPeerAllowance(deps.db, peerNodeId);
  const authority: PeerAuthority =
    allowance === undefined
      ? "not-allowed"
      : allowance.revokedAt !== undefined
        ? "revoked"
        : Date.parse(at) >= Date.parse(allowance.grant.expiresAt)
          ? "expired"
          : "allowed";
  const base = { v: MESH_ROUTING_VERSION, protocol: { ...NODELINK_VERSIONS }, answeredAt: at } as const;
  /*
   * What the owner allows and what is there. Left out is what may change without making the answer wrong: how busy the
   * node is, and whether a capability it has is loaded yet, which a task that arrives waits for. What it costs is
   * compared on its own, since only paying more needs asking about.
   */
  const revise = (facts: Pick<PeerReadiness, "authority" | "resources" | "dataClassAllowed"> & { has: boolean }): string =>
    // Keyed with this node's own secret, so the digest says nothing about what it was made from.
    createHmac("sha256", deps.identity.localToken)
      .update(JSON.stringify(["mesh-readiness", peerNodeId, allowance?.updatedAt ?? null, request.capabilityRef, request.resources, facts]))
      .digest("hex")
      .slice(0, 32);

  if (allowance === undefined || authority !== "allowed") {
    const resources = request.resources.map(() => false);
    return {
      ...base, authority, capability: "missing", resources, dataClassAllowed: false, cost: "unknown", atCapacity: false,
      revision: revise({ authority, resources, dataClassAllowed: false, has: false }),
    };
  }

  const { grant } = allowance;
  // What the work needs is this node's own reading of the folders, not the asking node's word for it.
  const needed = automationCapabilityFor({ kind: "task", goal: "-", resources: [...request.resources], allowedCategories: [] });
  const ref = capabilityRefSchema.parse(request.capabilityRef);
  const covered = ref === needed && grant.capabilityRefs.includes(ref);
  const registered = covered && getCapability({ db: deps.db, nodeId: deps.identity.nodeId }, ref, deps.identity.nodeId) !== undefined;
  // A folder that is not there and one not allowed answer the same, so asking maps nothing.
  const resources = request.resources.map((resource) => usableHere(deps, grant, resource, ref, at));
  const dataClassAllowed = grant.allowedDataClasses.includes(request.dataClass);
  return {
    ...base,
    authority,
    capability: !registered ? "missing" : canRunHere({ db: deps.db, nodeId: deps.identity.nodeId }, ref) ? "ready" : "not-ready",
    resources,
    dataClassAllowed,
    atCapacity: registered && atCapacity(deps, ref),
    cost: deps.cost(),
    revision: revise({ authority, resources, dataClassAllowed, has: registered }),
  };
}

function usableHere(
  deps: Pick<MeshReadinessDeps, "identity">,
  grant: Parameters<typeof localResources>[1],
  resource: TaskResource,
  capabilityRef: ReturnType<typeof capabilityRefSchema.parse>,
  at: Instant,
): boolean {
  const local = localResources([resource], grant);
  const [one] = local.ok ? local.resources : [];
  if (one === undefined) return false;
  const allowed = checkGrant(grant, { capabilityRef, at, resource: grantResource(deps.identity.nodeId, one), delegationDepth: 0 }).allowed;
  return allowed && existsSync(one.path);
}

/**
 * Why a task that arrived may not run on the terms it was handed over on, or nothing when it may.
 *
 * Asked again on arrival because the answer the home decided on may be hours old by then: this node may have been off,
 * and its owner may have changed what they allow or which model does the work. What it would cost comes first, because
 * that is the thing a person has to agree to again.
 */
export function arrivalRefusal(
  deps: MeshReadinessDeps,
  peerNodeId: string,
  request: PeerReadinessRequest,
  accepted: { revision: string; cost: RouteCost },
): Extract<RouteRejectionCode, "TERMS_CHANGED" | "SUMMARY_STALE" | "AT_CAPACITY"> | undefined {
  const now = readinessFor(deps, peerNodeId, request);
  if (costExceeds(now.cost, accepted.cost)) return "TERMS_CHANGED";
  if (now.revision !== accepted.revision) return "SUMMARY_STALE";
  // Busy is no reason to turn it down once it is here: it waits its turn like a task of this node's own.
  return deps.takesOneMore?.() === true ? undefined : "AT_CAPACITY";
}
