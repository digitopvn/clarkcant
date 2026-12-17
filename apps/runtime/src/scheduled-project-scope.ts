import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  intentRunSchema, messageRecordSchema, persistentIntentSchema, signalSchema, taskRecordSchema,
  type PersistentIntent, type Signal, type TaskRecord,
} from "@clarkcant/contracts";
import { automationCapabilityFor, matchIntent, nextTimerSlot, timerProvenance, TIMER_TOPIC, type TaskServiceDeps } from "@clarkcant/core";
import { managedRepositoryId } from "@clarkcant/project-work";
import { getIntentRunByTask, getPersistentIntent, getProject, getSignalDelivery, getTask, listProjects, messageById, oneRow } from "@clarkcant/storage";

import { personTextOf } from "./browser-task-tool.ts";
import { verifyProjectLocation, type ProjectFinderDeps } from "./project-finder.ts";
import { exactProjectName, mentionsProject } from "./project-name.ts";
import { ownsReadmeProject } from "./readme-images-tool.ts";

type LocalNode = Pick<TaskServiceDeps, "db" | "nodeId">;

function ownerMessage({ db, nodeId }: LocalNode, conversationId: string, ownerPrincipalId: string, messageId: string) {
  try {
    const message = messageRecordSchema.safeParse(messageById(db, conversationId, messageId)).data;
    if (!message || message.messageId !== messageId || message.conversationId !== conversationId ||
      message.delivery !== "accepted" || message.hostWritten ||
      (message.authorPrincipalId !== undefined && message.authorPrincipalId !== ownerPrincipalId) ||
      (message.origin !== undefined && message.origin !== "person") || !personTextOf([message], nodeId).trim()) return;
    const home = oneRow<{ home_node_id: string }>(db,
      "SELECT home_node_id FROM conversations JOIN conversation_authority USING (conversation_id, home_node_id) WHERE conversation_id = ?",
      conversationId);
    return home?.home_node_id === nodeId ? message : undefined;
  } catch {
    // An unreadable conversation cannot establish who requested the task.
    return;
  }
}

/** New bindings require an explicit person turn. Only a previously bound message may predate the origin field. */
export function ownerProjectRequest(deps: LocalNode, conversationId: string, ownerPrincipalId: string, messageId: string): boolean {
  return ownerMessage(deps, conversationId, ownerPrincipalId, messageId)?.origin === "person";
}

const TIMER_FIELDS = new Set(["summary", "action", "goal", "project", "schedule", "allowedEffects", "match"]);

/** A local timer cannot set GitHub preferences or grant work to another machine. */
export function namedTimerFields(params: Record<string, unknown>): boolean {
  return Object.keys(params).every((key) => TIMER_FIELDS.has(key));
}

/** A relative path from the finder is for display. Only the local index resolves a named repository. */
export function namedTimerProject(
  projects: ProjectFinderDeps, conversationId: string, owner: string, messageId: string, name: string, recurring = false,
) {
  const message = ownerMessage(projects, conversationId, owner, messageId);
  if (message?.origin !== "person") return;
  const normalize = (text: string) => text.normalize().toLowerCase();
  const requested = normalize(name.trim());
  const text = normalize(personTextOf([message], projects.nodeId));
  // Check the request before the index. An absent second project cannot authorize a partial edit.
  const targets = text.match(/(?:^|\s)(?:project|repository|repo|kho git|dự án|du an)(?=\s|[.,;:!?]|$)/gu);
  if (targets && targets.length > 1) return;
  if (recurring && !/(?:\bevery (?:[\da-z]+ )?(?:minutes?|hours?)\b|(?:mỗi|cứ) (?:[\p{L}\d]+ )?(?:phút|giờ))/u.test(text)) return;
  if (!requested || requested.length > 128 || !text.includes(requested)) return;
  const mentions = [...text.matchAll(exactProjectName(requested))];
  if (!mentions.length) return;
  // Even an unindexed alternative makes a named edit ambiguous. Delimiters around
  // a complete name don't change that, and a file sharing its prefix isn't a mention.
  const ungroup = (s: string) => s.replace(/["'“”‘’`()[\]{}]/gu, "");
  for (const mention of mentions) {
    const prefix = ungroup(text.slice(0, mention.index));
    const suffix = ungroup(text.slice(mention.index + requested.length));
    if (/(?:^|\s)(?:or|either|hoặc|hoac|hay)\s+(?:(?:the|in|project|git|repository|repo|kho|dự án)\s+)*$/u.test(prefix) ||
        /^(?:\s+(?:project|repository|repo))?\s*,?\s+(?:or|hoặc|hoac|hay)(?=\s|$)/u.test(suffix)) return;
    if (/(?:^|\s)(?:not|never|dont|đừng|không|khong|ngoại trừ|except)\s+[^,.;!?\n]*$/u.test(prefix)) return;
  }
  const named = (value: string) => mentionsProject(text, value);
  const matches = listProjects(projects.db, projects.nodeId, -1).filter((project) =>
    [project.name, ...project.aliases].some(named));
  const [project] = matches;
  if (matches.length !== 1 || !project || ![project.name, ...project.aliases].some((value) => normalize(value) === requested)) return;
  const current = verifyProjectLocation(projects, project.projectId);
  if (!current.ok || !ownsReadmeProject(projects, project.path) ||
      !lstatSync(join(project.path, ".git"), { throwIfNoEntry: false })?.isDirectory()) return;
  return { projectId: project.projectId, path: project.path, repositoryId: managedRepositoryId(project.projectId, project.path) };
}

/** Only the node's timer consumes a slot and writes this particular delivery in the same transaction. */
function consumedSlot(intent: PersistentIntent, signal: Signal): boolean {
  const { schedule, nextFireAt, intentId } = intent;
  const { occurredAt, receivedAt } = signal;
  if (!schedule || !matchIntent(intent, signal) || signal.topic !== TIMER_TOPIC ||
    !isDeepStrictEqual(signal.source, { kind: "timer", sourceId: `timer:${intentId}` }) ||
    !isDeepStrictEqual(signal.subject, { type: "automation", id: intentId }) ||
    !isDeepStrictEqual(signal.provenance, timerProvenance(intent)) ||
    !isDeepStrictEqual(signal.payload, { scheduledAt: occurredAt }) ||
    signal.dedupeKey !== `timer:${intentId}:${occurredAt}`) return false;

  // matchIntent checks the instruction revision. A rename may have updated the label after this slot fired.
  if (Date.parse(intent.createdAt) >= Date.parse(occurredAt) ||
    Date.parse(occurredAt) > Date.parse(receivedAt)) return false;
  if ("at" in schedule) return schedule.at === occurredAt && nextFireAt === undefined;

  // More slots can fire while an older run waits. Their next slot stays on the same cadence.
  const next = nextTimerSlot(schedule, occurredAt, receivedAt);
  if (!next || !nextFireAt) return false;
  const elapsed = Date.parse(nextFireAt) - Date.parse(next);
  return elapsed >= 0 && elapsed % (schedule.everyMinutes * 60_000) === 0;
}

function localPhase(task: TaskRecord, nodeId: string, phase: "pending" | "started"): boolean {
  if (task.homeNodeId !== nodeId || task.activeRunId !== undefined || task.waitingInstallPlanId !== undefined) return false;
  if (phase === "started") return task.state === "running" && task.executionNodeId === nodeId;
  if (task.state === "dispatched") return task.executionNodeId === nodeId;
  return task.executionNodeId === undefined && (task.state === "resolving" || task.state === "waiting_capability");
}

/** Recover the one requested repository. Ownership, worker readiness and policy still have to be checked by the caller. */
export function scheduledProjectScope(
  deps: LocalNode,
  task: TaskRecord,
  ownerPrincipalId: string,
  phase: "pending" | "started",
): string | undefined {
  try {
    const { db, nodeId } = deps;
    const current = taskRecordSchema.safeParse(getTask(db, task.taskId)).data;
    if (!current || !isDeepStrictEqual(current, task) || !localPhase(current, nodeId, phase)) return;
    const origin = current.origin;
    if (origin?.kind !== "persistent" || origin.principalId !== ownerPrincipalId) return;
    const run = intentRunSchema.safeParse(getIntentRunByTask(db, current.taskId)).data;
    if (!run || run.state !== phase || run.intentId !== origin.intentId || run.signalId !== origin.triggerSignalId ||
      Date.parse(run.createdAt) > Date.parse(current.createdAt)) return;
    const intent = persistentIntentSchema.safeParse(getPersistentIntent(db, run.intentId)).data;
    if (!intent || intent.intentId !== run.intentId || intent.principalId !== ownerPrincipalId ||
      intent.conversationId !== current.conversationId || intent.do.kind !== "task") return;
    if (!intent.localProjectRequest ||
      !ownerMessage(deps, intent.conversationId, ownerPrincipalId, intent.localProjectRequest.messageId)) return;

    const action = intent.do;
    const [repository] = action.resources;
    if (action.executor !== undefined || action.grantId !== undefined || action.goal !== current.goal ||
      action.resources.length !== 1 || repository?.kind !== "repository" || !isDeepStrictEqual(action.resources, current.resources) ||
      action.allowedCategories.length !== 2 || !action.allowedCategories.includes("read") ||
      !action.allowedCategories.includes("local-write") || !isDeepStrictEqual(action.allowedCategories, origin.allowedCategories)) return;
    if ((current.state === "waiting_capability" || current.waitingCapabilityRef !== undefined) &&
      current.waitingCapabilityRef !== automationCapabilityFor(action)) return;

    if (intent.namedProject) {
      const { projectId, repositoryId } = intent.namedProject;
      const project = getProject(db, projectId);
      if (!project || project.nodeId !== nodeId || project.path !== repository.path ||
          !lstatSync(join(project.path, ".git"), { throwIfNoEntry: false })?.isDirectory() ||
          managedRepositoryId(projectId, project.path) !== repositoryId) return;
    }
    const delivery = getSignalDelivery(db, run.signalId);
    if (delivery?.state !== "processed" || delivery.settledAt !== run.createdAt) return;
    const signal = signalSchema.safeParse(delivery.signal).data;
    if (!signal || signal.signalId !== run.signalId || Date.parse(signal.receivedAt) > Date.parse(run.createdAt) ||
      !consumedSlot(intent, signal)) return;
    return repository.path;
  } catch {
    // A missing or unreadable record cannot establish authority.
    return;
  }
}
