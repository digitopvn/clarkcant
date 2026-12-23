import { isDeepStrictEqual } from "node:util";

import { taskRecordSchema, type TaskRecord } from "@clarkcant/contracts";
import type { TaskServiceDeps } from "@clarkcant/core";
import { managedRepositoryId } from "@clarkcant/project-work";
import { getTask } from "@clarkcant/storage";

import type { ProjectFinderDeps } from "../project-finder.ts";
import { ownerProjectRequest, verifiedLocalCheckout } from "../scheduled-project-scope.ts";

/** Which tasks belong to an installed coding agent, and whether one is still the task the person asked for. */

export const CODING_AGENT_TASK_PREFIX = "task_agent_";

/** The work as it was asked for: the agent, the pinned commit, and what it goes on from or reads. */
export type CodingAgentWork = NonNullable<Extract<NonNullable<TaskRecord["origin"]>, { kind: "interactive" }>["codingAgent"]>;

export function codingAgentOf(task: Pick<TaskRecord, "origin">): CodingAgentWork | undefined {
  return task.origin?.kind === "interactive" ? task.origin.codingAgent : undefined;
}

/**
 * Whether the task was made for a coding agent, even when what says so is damaged. Such a task is refused; it never
 * falls through to the ordinary worker, which would be given every project folder and a way to run commands.
 */
export function isCodingAgentTask(task: Pick<TaskRecord, "taskId" | "origin">): boolean {
  return task.taskId.startsWith(CODING_AGENT_TASK_PREFIX) || (task.origin != null && Object.hasOwn(task.origin, "codingAgent"));
}

/** Read back before anything is started or shown: a queue, an approval or a restart can come between. */
export function validCodingAgentTask(deps: TaskServiceDeps, projects: ProjectFinderDeps, owner: string, task: TaskRecord): boolean {
  try {
    const { origin } = task;
    const work = codingAgentOf(task);
    if (origin?.kind !== "interactive" || work === undefined || origin.turnOrigin !== "person" || origin.principalId !== owner ||
        origin.symbolEdit || origin.readmeImages || origin.readmeUndo || origin.sites || origin.websiteCapture ||
        task.homeNodeId !== deps.nodeId || task.executionNodeId !== deps.nodeId ||
        !isDeepStrictEqual(taskRecordSchema.parse(getTask(deps.db, task.taskId)), task) ||
        !ownerProjectRequest(deps, task.conversationId, owner, work.messageId)) return false;
    const project = verifiedLocalCheckout(projects, work.pinnedBranch.projectId);
    return project !== undefined &&
      managedRepositoryId(project.projectId, project.path) === work.pinnedBranch.repositoryId &&
      isDeepStrictEqual(task.resources, [{ kind: "repository", path: project.path }]);
  } catch {
    return false;
  }
}
