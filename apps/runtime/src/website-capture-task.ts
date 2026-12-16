import { isDeepStrictEqual } from "node:util";

import {
  taskSummaryCardSchema, type CapabilityDescriptor, type IntentOrigin, type TaskRecord,
} from "@clarkcant/contracts";
import { decideExecution, executionIntentOf, readExecutionPolicy, type TaskServiceDeps } from "@clarkcant/core";
import { managedRepositoryId } from "@clarkcant/project-work";
import { getTask, recordRun, type Database } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { verifyProject, type ProjectFinderDeps } from "./project-finder.ts";
import { captureProjectHomepage, lookupPublicWebsite, type Website } from "./project-website.ts";
import { ownsReadmeProject } from "./readme-images-tool.ts";
import { WEBSITE_CAPTURE_CAPABILITY, websiteCaptureGoal, websiteCaptureRequested } from "./website-capture-tool.ts";

export const PUBLIC_HOMEPAGE: Omit<CapabilityDescriptor, "executionNodeId" | "readiness"> = {
  ref: WEBSITE_CAPTURE_CAPABILITY,
  summary: "Capture one public project homepage in an isolated browser for local review",
  resourceKinds: ["browser-profile"],
  effectCategory: "media-capture",
  supportsCancellation: true,
  requiresConnection: false,
  uiAffordances: ["shows-evidence"],
};

type CaptureRequest = NonNullable<Extract<IntentOrigin, { kind: "interactive" }>["websiteCapture"]>;
type Card = ReturnType<typeof taskSummaryCardSchema.parse>;
type Preview = { card: Card; request: CaptureRequest; bytes: Uint8Array; granted: boolean };

// Keep bounded, volatile pixels separate from both the attachment store and durable evidence.
const previews = new WeakMap<Database, Map<string, Preview>>();
const previewLifetime = 10 * 60_000;

function retain(db: Database, preview: Preview) {
  const items = previews.get(db) ?? new Map<string, Preview>();
  previews.set(db, items);
  const id = preview.card.taskId;
  if (items.size >= 4) items.delete(items.keys().next().value!);
  items.set(id, preview);
  setTimeout(() => items.delete(id), previewLifetime).unref();
}

export function websiteTaskCard(db: Database, taskId: string, conversationId: string) {
  const card = previews.get(db)?.get(taskId)?.card;
  return card?.websitePreview?.conversationId === conversationId ? card : undefined;
}

export function validWebsiteTask(deps: TaskServiceDeps, task: TaskRecord, principalId: string, request: CaptureRequest) {
  const origin = task.origin;
  return origin?.kind === "interactive" && !origin.sites && !origin.readmeImages &&
    !task.resources?.length && task.homeNodeId === deps.nodeId && task.executionNodeId === deps.nodeId &&
    origin.turnOrigin === "person" && origin.principalId === principalId && isDeepStrictEqual(origin.websiteCapture, request) &&
    (["vi", "en"] as const).some((locale) => task.goal === websiteCaptureGoal(request.name, request.origin, locale)) &&
    websiteCaptureRequested(deps, task.conversationId, principalId, request.messageId, request.name) === task.taskId;
}

function permitted(deps: TaskServiceDeps, task: TaskRecord, principalId: string, granted: boolean) {
  const policy = readExecutionPolicy(deps, principalId);
  const intent = executionIntentOf(task.origin);
  const operationDigest = `sha256:task-effect:${task.taskId}:${WEBSITE_CAPTURE_CAPABILITY}`;
  const decision = (category: "read" | "media-capture") =>
    decideExecution({ policy, intent, action: { kind: "effect", category, operationDigest } }).kind;
  if (decision("read") !== "execute") return false;
  const capture = decision("media-capture");
  return capture === "execute" || (capture === "ask" && granted);
}

function projectOwned(projects: ProjectFinderDeps, taskId: string, request: CaptureRequest) {
  const checked = verifyProject(projects, request.projectId);
  return checked.ok && ownsReadmeProject(projects, checked.project.path) &&
    managedRepositoryId(taskId, checked.project.path) === request.repositoryId;
}

export function websitePreviewBytes(
  deps: TaskServiceDeps, projects: ProjectFinderDeps, principalId: string, taskId: string, binding: unknown,
): Uint8Array | undefined {
  try {
    const preview = previews.get(deps.db)?.get(taskId);
    const pointer = preview?.card.websitePreview;
    if (!preview || !pointer || !isDeepStrictEqual(pointer, binding) || Date.parse(pointer.expiresAt) <= Date.parse(deps.now())) return;
    const task = getTask(deps.db, taskId);
    if (task?.state !== "succeeded" || task.conversationId !== pointer.conversationId ||
      !validWebsiteTask(deps, task, principalId, preview.request) || !permitted(deps, task, principalId, preview.granted) ||
      !projectOwned(projects, taskId, preview.request)) return;
    return preview.bytes;
  } catch {
    return;
  }
}

export async function runWebsiteCapture(input: {
  deps: TaskServiceDeps; projects: ProjectFinderDeps; principalId: string; task: TaskRecord; request: CaptureRequest;
  runId: string; leaseId: string; epoch: number; signal: AbortSignal; granted: boolean;
}) {
  const { deps, projects, principalId, task, request, runId, signal, granted } = input;
  const { taskId, conversationId } = task;
  const { projectId, repository, repositoryId, branch, head, readmeDigest, origin } = request;
  const expected: Website = { projectId, repository, repositoryId, branch, head, readmeDigest, origin };
  const allowed = (site: Readonly<Website>) => {
    const live = getTask(deps.db, taskId);
    return !signal.aborted && isDeepStrictEqual(site, expected) && live?.state === "running" &&
      live.revision === task.revision && validWebsiteTask(deps, live, principalId, request) &&
      permitted(deps, live, principalId, granted) && projectOwned(projects, taskId, request) &&
      Boolean(deps.db.prepare(
        "SELECT 1 FROM leases WHERE lease_id=? AND holder_task_id=? AND epoch=? AND released_at IS NULL AND expires_at>?",
      ).get(input.leaseId, taskId, input.epoch, deps.now()));
  };
  const startedAt = deps.now();
  const vi = preferredAppIntentLocale(deps, principalId) === "vi";
  const failed = {
    kind: "screenshot" as const, verified: false,
    summary: vi ? "Chưa xác minh được ảnh. Hãy kiểm tra quyền và trang chủ của dự án."
      : "Could not verify a screenshot. Check access and the project homepage.",
  };
  if (!allowed(expected)) return failed;
  const result = await captureProjectHomepage({
    projects, allowed,
    lookupPublicWebsite: (repo, stop) => repo === expected.repository && allowed(expected)
      ? lookupPublicWebsite(repo, stop) : Promise.resolve(undefined),
  }, request.name, signal, taskId);
  if (!result.ok || !allowed(result.site) || result.frame.bytes.length > 8 * 1024 * 1024) return failed;
  const { width, height, digest, bytes } = result.frame;
  const endedAt = deps.now();
  const summary = vi
    ? `Đã chụp trang chủ công khai (${width} × ${height} px). Ảnh chỉ có trong bộ nhớ tạm.`
    : `Captured the public homepage (${width} × ${height} px) in memory.`;
  const card = taskSummaryCardSchema.parse({
    type: "task-summary-card", owner: "host", taskId, cardId: runId, outcome: "succeeded", evidence: "verified",
    goal: vi ? `Trang chủ · ${request.name}` : `Homepage · ${request.name}`,
    changes: [{ target: origin, kind: "read" }], updatedAt: endedAt, summary,
    durationMs: Date.parse(endedAt) - Date.parse(startedAt),
    websitePreview: {
      version: 1, conversationId, digest, width, height, expiresAt: new Date(Date.parse(endedAt) + previewLifetime).toISOString(),
    },
  });
  recordRun(deps.db, {
    runId, taskId, taskRevision: task.revision, executionNodeId: deps.nodeId,
    leaseEpoch: input.epoch, startedAt, endedAt,
    evidence: [{ kind: "screenshot", ref: origin, digest, verdict: "verified", summary, observedAt: endedAt }],
  });
  retain(deps.db, { card, request, bytes, granted });
  return { kind: "screenshot" as const, verified: true, summary };
}
