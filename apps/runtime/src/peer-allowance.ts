import { existsSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";

import type { EffectCategory, Grant, Instant, TaskRecord, TaskResource } from "@clarkcant/contracts";
import {
  type Database,
  createConversation,
  getConversation,
  getPeer,
  getPeerAllowance,
  listConversations,
  listOpenTasksFrom,
  listProjects,
  livePeerAllowance,
  putPeerAllowance,
  revokePeerAllowance,
} from "@clarkcant/storage";

import { touchesClarkData } from "./clark-data-folder.ts";
import { TASK_GRANT_LIFETIME_MS, type DelegationDeps, grantResource, queueResult, taskGrant } from "./delegation.ts";
import { inspectProjectDirectory } from "./project-finder.ts";
import { type TaskDispatcher, stopTask } from "./task-dispatch.ts";

/**
 * What this node's owner lets a paired machine run here: written, taken back, and given again.
 *
 * One path for the person's words (`allow_peer_tasks`) and their press (`/peers/{nodeId}/allowance`), so both write the
 * same permission and taking it back means the same thing after either: nothing that machine handed over and that has not
 * started here ever will, and what is under way goes on until it ends or somebody stops it.
 */
export interface PeerWorkDeps extends DelegationDeps {
  /** This node's data folder, which no other machine is let into. */
  dataDir: string;
  /** What this node runs and what waits in its queue. Absent where nothing runs, as in a node without a model. */
  taskDispatch?: TaskDispatcher | undefined;
  /** Something was queued for the machine: deliver it now rather than at the next pass. */
  kickDelivery?: (() => void) | undefined;
}

/** Work a machine handed over, after what it may do here changed. */
export interface PeerWorkLeft {
  /** Had not started, and now never will. */
  stopped: number;
  /** Goes on: it runs, or waits for this node's owner to decide something about it. */
  going: number;
}

/**
 * Let a machine run what it hands over here, in these places and with these effects, instead of what it was allowed.
 *
 * Written as a grant from that machine to this one, so it intersects with that machine's own grant field by field. Its
 * byte budget is how much of what a run writes here its owner lets go back; none unless they said so.
 */
export function allowPeerWork(
  deps: PeerWorkDeps,
  input: {
    peerNodeId: string;
    conversationId: string;
    resources: readonly TaskResource[];
    allowedCategories: readonly EffectCategory[];
    maxArtifactBytes?: number;
  },
): ({ ok: true } & PeerWorkLeft) | { ok: false; message: string; holdsData?: string } {
  const holdsData = input.resources.find(({ path }) => touchesClarkData(path, deps.dataDir))?.path;
  if (holdsData !== undefined) return { ok: false, message: `${holdsData} is, or holds, the folder of Clark's own data`, holdsData };
  const built = taskGrant({
    grantId: deps.newId("alw"),
    ownerPrincipalId: deps.identity.ownerPrincipalId,
    senderNodeId: input.peerNodeId,
    receiverNodeId: deps.identity.nodeId,
    resources: input.resources,
    allowedCategories: input.allowedCategories,
    expiresAt: new Date(Date.parse(deps.now()) + TASK_GRANT_LIFETIME_MS).toISOString() as Instant,
    ...(input.maxArtifactBytes === undefined ? {} : { maxArtifactBytes: input.maxArtifactBytes }),
  });
  if (!built.ok) return built;
  putPeerAllowance(deps.db, {
    peerNodeId: input.peerNodeId, ownerPrincipalId: deps.identity.ownerPrincipalId, conversationId: input.conversationId, grant: built.grant, at: deps.now(),
  });
  return { ok: true, ...stopUnstarted(deps, input.peerNodeId, (task) => covers(built.grant, deps.identity.nodeId, task)) };
}

/** Take back what a machine was allowed here. Nothing when it was allowed nothing. */
export function withdrawPeerWork(deps: PeerWorkDeps, peerNodeId: string): PeerWorkLeft | undefined {
  if (!revokePeerAllowance(deps.db, peerNodeId, deps.now())) return undefined;
  return stopUnstarted(deps, peerNodeId, () => false);
}

/**
 * Undo a withdrawal: the same places, effects and end as before it. Only within the pairing it was given in, since a
 * machine that is paired again starts with nothing.
 */
export function restorePeerWork(deps: PeerWorkDeps, peerNodeId: string): "restored" | "nothing" | "holds-data" {
  const { db } = deps;
  const former = getPeerAllowance(db, peerNodeId);
  const peer = getPeer(db, peerNodeId);
  if (former?.revokedAt === undefined || peer === undefined || Date.parse(former.revokedAt) < Date.parse(peer.pairedAt)) return "nothing";
  if (Date.parse(former.grant.expiresAt) <= Date.parse(deps.now())) return "nothing";
  if (former.grant.resources.some(({ resourceId }) => touchesClarkData(resourceId, deps.dataDir))) return "holds-data";
  putPeerAllowance(db, { peerNodeId, ownerPrincipalId: former.ownerPrincipalId, conversationId: former.conversationId, grant: former.grant, at: deps.now() });
  return "restored";
}

/** Whether a permission still reaches everything a task was handed over with. */
function covers(grant: Grant, nodeId: string, task: TaskRecord): boolean {
  const places = (task.resources ?? []).every((resource) => {
    const needed = grantResource(nodeId, resource);
    return grant.resources.some(({ resourceId, kind, access }) =>
      resourceId === needed.resourceId && kind === needed.kind && (access !== "read" || needed.access === "read"));
  });
  const effects = task.origin?.kind === "delegated" ? task.origin.allowedCategories : [];
  return places && effects.every((effect) => (grant.allowedEffectCategories ?? []).includes(effect));
}

/** Waiting for files, for something this node cannot run yet, or for the dispatcher to be told: no worker saw any of these. */
const UNSTARTED: ReadonlySet<TaskRecord["state"]> = new Set(["queued", "resolving", "waiting_capability", "dispatched"]);

function stopUnstarted(deps: PeerWorkDeps, peerNodeId: string, keep: (task: TaskRecord) => boolean): PeerWorkLeft {
  const { db, identity, now, newId, taskDispatch } = deps;
  const held = new Map((taskDispatch?.work() ?? []).map(({ workId, state }) => [workId, state]));
  let stopped = 0;
  let going = 0;
  for (const task of listOpenTasksFrom(db, peerNodeId)) {
    if (task.state === "cancel_requested") continue;
    const state = held.get(task.taskId);
    const unstarted = state === undefined ? UNSTARTED.has(task.state) : state === "queued";
    if (!unstarted || keep(task)) {
      going += 1;
      continue;
    }
    const outcome = stopTask({ db, nodeId: identity.nodeId, now, newId }, taskDispatch, task.taskId);
    if (!outcome.ok) {
      going += 1;
      continue;
    }
    stopped += 1;
    // One the dispatcher held answers that machine when it settles; nobody else would answer for the others.
    if (outcome.confirmed) {
      queueResult(deps, peerNodeId, task.taskId, { outcome: "cancelled", message: "this node's owner no longer allows that peer to run tasks here", ran: false, code: "GRANT_REVOKED" });
    }
  }
  if (stopped > 0) deps.kickDelivery?.();
  return { stopped, going };
}

/* ------------------------------------------------------------------ *
 * What a press chooses from
 * ------------------------------------------------------------------ */

/** Projects a person can choose from, the ones used last first. */
const PROJECTS_OFFERED = 500;

/** The projects this node knows and still works in, as places to choose. */
export function offeredPlaces(db: Database, nodeId: string, roots: readonly string[], dataDir: string): { name: string; path: string }[] {
  return listProjects(db, nodeId, PROJECTS_OFFERED)
    .filter(({ path }) => inspectProjectDirectory(roots, path).ok && !touchesClarkData(path, dataDir))
    .map(({ name, path }) => ({ name: name.trim() || basename(path), path }));
}

export type PlacesRead =
  | { ok: true; resources: TaskResource[]; allowedCategories: EffectCategory[] }
  | { ok: false; code: "FOLDER_NOT_OURS" | "FOLDER_MISSING" | "FOLDER_HOLDS_DATA"; path: string };

/**
 * The folders a person chose, as what a grant names them by.
 *
 * A project under Git whose files may change is given both ways a task can work in it: in the folder, and in a copy of
 * its own beside it. Which of the two is used is for the task to say, and no word a person should have to know.
 */
export function readPlaces(places: readonly { path: string; readOnly: boolean }[], roots: readonly string[], dataDir: string): PlacesRead {
  const resources = new Map<string, TaskResource[]>();
  for (const { path: given, readOnly } of places) {
    if (!isAbsolute(given)) return { ok: false, code: "FOLDER_NOT_OURS", path: given };
    const path = resolve(given);
    const found = inspectProjectDirectory(roots, path);
    if (!found.ok) return { ok: false, code: found.code === "OUTSIDE_APPROVED_ROOTS" ? "FOLDER_NOT_OURS" : "FOLDER_MISSING", path };
    if (touchesClarkData(path, dataDir)) return { ok: false, code: "FOLDER_HOLDS_DATA", path };
    resources.set(path, [
      { kind: "folder", path, access: readOnly ? "read" : "write" },
      ...(!readOnly && existsSync(join(path, ".git")) ? [{ kind: "repository" as const, path }] : []),
    ]);
  }
  return {
    ok: true,
    resources: [...resources.values()].flat(),
    allowedCategories: places.every(({ readOnly }) => readOnly) ? ["read"] : ["read", "local-write"],
  };
}

/**
 * What a press leaves as it was. The person chooses folders and whether their files may change, nothing else: so a folder
 * they did not change keeps the way it was given (a repository alone stays a copy of its own), and what only words can
 * give, how much may be sent back and effects beyond files, is not taken away by adding a folder.
 */
export function keepingWhatWasNotChanged(
  former: Grant | undefined,
  chosen: { resources: TaskResource[]; allowedCategories: EffectCategory[] },
): { resources: TaskResource[]; allowedCategories: EffectCategory[]; maxArtifactBytes?: number } {
  if (former === undefined) return chosen;
  const changes = (resources: readonly { kind: string; access?: string }[]): boolean =>
    resources.some(({ kind, access }) => kind === "repository" || access !== "read");
  const resources = [...new Set(chosen.resources.map(({ path }) => path))].flatMap((path) => {
    const now = chosen.resources.filter((resource) => resource.path === path);
    const before: TaskResource[] = former.resources.flatMap(({ resourceId, kind, access }): TaskResource[] => {
      if (resourceId !== path) return [];
      if (kind === "repository") return [{ kind, path }];
      return kind === "folder" ? [{ kind, path, access: access === "read" ? "read" : "write" }] : [];
    });
    return before.length > 0 && changes(before) === changes(now) ? before : now;
  });
  const beyondFiles = (former.allowedEffectCategories ?? []).filter((effect) => effect !== "read" && effect !== "local-write");
  const maxArtifactBytes = former.budget?.maxArtifactBytes;
  return {
    resources,
    allowedCategories: [...chosen.allowedCategories, ...beyondFiles],
    ...(maxArtifactBytes === undefined ? {} : { maxArtifactBytes }),
  };
}

/** The folders a machine may work in now, by path. */
export function allowedPaths(db: Database, peerNodeId: string, at: Instant): string[] {
  return (livePeerAllowance(db, peerNodeId, at)?.grant.resources ?? []).map(({ resourceId }) => resourceId);
}

/**
 * Where work allowed by a press is reported: where it already was, or else the conversation the person was last in, which
 * is the one their words would have been said in.
 */
export function conversationForPeerWork(deps: Pick<PeerWorkDeps, "db" | "identity" | "now" | "newId">, peerNodeId: string): string {
  const { db } = deps;
  const former = getPeerAllowance(db, peerNodeId)?.conversationId;
  if (former !== undefined && getConversation(db, former) !== undefined) return former;
  const [latest] = listConversations(db, 1);
  if (latest !== undefined) return latest;
  const conversationId = deps.newId("conv");
  createConversation(db, { conversationId, homeNodeId: deps.identity.nodeId, at: deps.now() });
  return conversationId;
}
