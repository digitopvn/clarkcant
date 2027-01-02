import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

import type { TaskRecord } from "@clarkcant/contracts";
import { decideScheduledEdit, getCapability, readExecutionPolicy } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK, inspectionGit } from "@clarkcant/project-work";
import { getPersistentIntent, getSignalDelivery, oneRow } from "@clarkcant/storage";

import { findProjectAtPath, verifyProject } from "./project-finder.ts";
import { ownsReadmeProject } from "./readme-images-tool.ts";
import { scheduledProjectScope } from "./scheduled-project-scope.ts";
import type { TaskDispatcherDeps, WorkerModelLaunch } from "./task-dispatch.ts";

export type ScheduledWait = "scope" | "project" | "model" | "loading" | "busy" | "policy";

/** Checks safe to repeat without a provider request or a write to the project. */
export function scheduledProjectWait(
  deps: TaskDispatcherDeps, task: TaskRecord, phase: "pending" | "started", launch?: WorkerModelLaunch,
  admission?: "policy" | "granted",
): ScheduledWait | undefined {
  const { conductor, scheduledProjects: projects, workerModel } = deps;
  const { db, nodeId } = conductor;
  try {
    const owner = deps.ownerPrincipalId?.();
    const path = owner && scheduledProjectScope(conductor, task, owner, phase);
    // A folder that went away fails the scope check too; naming it is what the owner can act on.
    if (!path && repositoryGone(task)) return "project";
    if (!owner || !path || !projects || !deps.worktreesDir || !deps.allowedDataClasses) return "scope";
    const policy = readExecutionPolicy(conductor, owner);
    const operationDigest = `sha256:task-effect:${task.taskId}:${CONTROLLED_CODE_TASK.ref}`;
    const decision = decideScheduledEdit(policy, operationDigest);
    if (decision.kind === "deny" || (admission === "policy" && decision.kind === "ask")) return "policy";
    const project = findProjectAtPath(projects, path);
    if (!project || project.path !== path || !ownsReadmeProject(projects, path) ||
        !lstatSync(join(path, ".git"), { throwIfNoEntry: false })?.isDirectory() ||
        realpathSync.native(path) !== path) return "project";
    const location = verifyProject(projects, project.projectId);
    if (!location.ok) return location.code === "LEASED" ? "busy" : "project";
    if (!workerModel?.configuredForAttempt?.(launch)) return "model";
    const ref = CONTROLLED_CODE_TASK.ref;
    const runner = getCapability(conductor, ref, nodeId);
    if (!runner || runner.ref !== ref || runner.executionNodeId !== nodeId || runner.providedBy ||
        runner.effectCategory !== "local-write" || !runner.readiness.installed || !runner.readiness.loaded ||
        !runner.readiness.lastProbeAt) return "loading";
    if (phase === "pending" && oneRow(db,
      "SELECT 1 FROM leases WHERE resource_node_id=? AND resource_kind='capability' AND resource_id=? AND released_at IS NULL AND expires_at>?",
      nodeId, ref, conductor.now())) return "busy";
    return;
  } catch {
    return "scope";
  }
}

function repositoryGone(task: TaskRecord): boolean {
  return task.resources?.some((resource) => resource.kind === "repository" &&
    !lstatSync(join(resource.path, ".git"), { throwIfNoEntry: false })?.isDirectory()) === true;
}

export function isScheduledProject(deps: TaskDispatcherDeps, task: TaskRecord): boolean {
  if (!deps.scheduledProjects || task.origin?.kind !== "persistent") return false;
  try {
    const intent = getPersistentIntent(deps.conductor.db, task.origin.intentId);
    if (intent?.localProjectRequest) return true;
    if (!task.resources?.some((resource) => resource.kind === "repository")) return false;
    const signal = getSignalDelivery(deps.conductor.db, task.origin.triggerSignalId)?.signal;
    return Boolean(intent?.schedule) || !signal || signal.source.kind === "timer";
  } catch {
    // An unreadable trigger cannot fall back to less restrictive dispatch.
    return true;
  }
}

/** Require an isolated checkout of the recorded repository root. Never reuse a previous attempt. */
export async function scheduledCheckout(path: string, signal: AbortSignal, authorized: () => boolean) {
  const git = (args: readonly string[], cwd: string) => {
    if (!authorized()) throw new Error("Scheduled project access changed.");
    return inspectionGit(args, cwd, signal);
  };
  const top = await git(["rev-parse", "--show-toplevel"], path);
  if (realpathSync.native(top) !== path) throw new Error("Expected a registered repository root.");
  const freshAt = await git(["rev-parse", "--verify", "HEAD"], path);
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(freshAt)) throw new Error("Unknown project revision.");
  return { freshAt, signal, git };
}
