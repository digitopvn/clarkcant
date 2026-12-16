import { isDeepStrictEqual } from "node:util";

import {
  conversationIdSchema, instantSchema, taskSummaryCardSchema, type CapabilityDescriptor, type IntentOrigin, type TaskRecord,
} from "@clarkcant/contracts";
import { decideExecution, executionIntentOf, readExecutionPolicy, type TaskServiceDeps } from "@clarkcant/core";
import { managedRepositoryId } from "@clarkcant/project-work";
import { getTask, recordRun, type Database } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { verifyProject, type ProjectFinderDeps } from "./project-finder.ts";
import { captureProjectGuide, captureProjectHomepage, lookupPublicWebsite, stillCurrentWebsite, type Website, type WebsiteCaptureHost } from "./project-website.ts";
import { ownsReadmeProject } from "./readme-images-tool.ts";
import { WEBSITE_CAPTURE_CAPABILITY, websiteCaptureGoal, websiteCaptureRequested } from "./website-capture-tool.ts";

export const PUBLIC_HOMEPAGE: Omit<CapabilityDescriptor, "executionNodeId" | "readiness"> = {
  ref: WEBSITE_CAPTURE_CAPABILITY,
  summary: "Capture a public project homepage and optional guide in isolated browsers for local review",
  resourceKinds: ["browser-profile"],
  effectCategory: "media-capture",
  supportsCancellation: true,
  requiresConnection: false,
  uiAffordances: ["shows-evidence"],
};

type CaptureRequest = NonNullable<Extract<IntentOrigin, { kind: "interactive" }>["websiteCapture"]>;
type Card = ReturnType<typeof taskSummaryCardSchema.parse>;
type Frame = { pointer: NonNullable<Card["websitePreview"]>; bytes: Uint8Array };
type Preview = { card: Card; request: CaptureRequest; frames: Frame[]; granted: boolean };

// Keep bounded, volatile pixels separate from both the attachment store and durable evidence.
const previews = new WeakMap<Database, Map<string, Preview>>();
const previewLifetime = 10 * 60_000;

function retain(db: Database, preview: Preview) {
  const items = previews.get(db) ?? new Map<string, Preview>();
  previews.set(db, items);
  const id = preview.card.taskId;
  let count = preview.frames.length;
  for (const item of items.values()) count += item.frames.length;
  for (const [key, item] of items) {
    if (count <= 4) break;
    items.delete(key);
    count -= item.frames.length;
  }
  items.set(id, preview);
  setTimeout(() => items.delete(id), previewLifetime).unref();
}

export function websiteTaskCard(db: Database, taskId: string, conversationId: string) {
  const item = previews.get(db)?.get(taskId);
  return item?.frames[0]?.pointer.conversationId === conversationId ? item.card : undefined;
}

export function validWebsiteTask(deps: TaskServiceDeps, task: TaskRecord, principalId: string, request: CaptureRequest) {
  const origin = task.origin;
  return origin?.kind === "interactive" && !origin.sites && !origin.readmeImages &&
    !task.resources?.length && task.homeNodeId === deps.nodeId && task.executionNodeId === deps.nodeId &&
    origin.turnOrigin === "person" && origin.principalId === principalId && isDeepStrictEqual(origin.websiteCapture, request) &&
    (["vi", "en"] as const).some((locale) => task.goal === websiteCaptureGoal(request.name, request.origin, locale, request.guidePath)) &&
    websiteCaptureRequested(deps, task.conversationId, principalId, request.messageId, request.name, !!request.guidePath) === task.taskId;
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
    const frame = preview?.frames.find(({ pointer }) => isDeepStrictEqual(pointer, binding));
    if (!preview || !frame || Date.parse(frame.pointer.expiresAt) <= Date.parse(deps.now())) return;
    const task = getTask(deps.db, taskId);
    if (task?.state !== "succeeded" || task.conversationId !== frame.pointer.conversationId ||
      !validWebsiteTask(deps, task, principalId, preview.request) || !permitted(deps, task, principalId, preview.granted) ||
      !projectOwned(projects, taskId, preview.request)) return;
    return frame.bytes;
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
  const active = () => {
    const live = getTask(deps.db, taskId);
    return !signal.aborted && live?.state === "running" &&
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
  const host = (target: Website): WebsiteCaptureHost => ({
    projects, allowed: (site) => isDeepStrictEqual(site, target) && active(),
    lookupPublicWebsite: (repo, stop) => repo === repository && active()
      ? lookupPublicWebsite(repo, stop) : Promise.resolve(undefined),
  });
  if (!active()) return failed;
  const result = await captureProjectHomepage(host(expected), request.name, signal, taskId);
  const limit = 8 * 1024 * 1024;
  if (!result.ok || !isDeepStrictEqual(result.site, expected) || !active() || result.frame.bytes.length > limit) return failed;
  const shots = [{ ref: origin, frame: result.frame }];
  if (request.guidePath) {
    const guide = { ...expected, guidePath: request.guidePath };
    const second = await captureProjectGuide(host(guide), request.name, signal, taskId, guide.guidePath);
    if (!active()) return failed;
    // A missing layout can leave a useful homepage. A changed target or lost grant invalidates the whole review.
    if (!second.ok) {
      if (second.reason !== "layout" && second.reason !== "unavailable") return failed;
    } else {
      if (!isDeepStrictEqual(second.site, guide)) return failed;
      if (result.frame.bytes.length + second.frame.bytes.length <= limit) {
        const { inspectCaptures } = await import("@clarkcant/browser-playwright");
        const [first, next] = await inspectCaptures([result.frame, second.frame], signal);
        if (!active()) return failed;
        if (first?.ok && next?.ok) shots.push({ ref: origin + guide.guidePath, frame: second.frame });
      }
    }
    // Navigation can fail before the guide's own final check. Even a partial result must still
    // describe the approved checkout and public origin after all browser and pixel work.
    if (!await stillCurrentWebsite(host(guide), request.name, taskId, signal, guide) || !active()) return failed;
  }
  const endedAt = deps.now();
  const expiresAt = instantSchema.parse(new Date(Date.parse(endedAt) + previewLifetime).toISOString());
  const frames = shots.map(({ frame: { width, height, digest, bytes } }): Frame => ({
    pointer: { version: 1, conversationId: conversationIdSchema.parse(conversationId), digest, width, height, expiresAt }, bytes,
  }));
  const [home, section] = frames;
  const { width, height } = result.frame;
  const summary = section
    ? vi ? "Đã chụp trang chủ và trang hướng dẫn công khai. Cả hai ảnh chỉ có trong bộ nhớ tạm."
      : "Captured the public homepage and guide in memory."
    : request.guidePath
    ? vi ? "Chỉ có ảnh trang chủ trong bộ nhớ tạm. Chưa xác minh được ảnh hướng dẫn riêng."
      : "Only the homepage is available in memory. Could not verify a separate guide image."
    : vi
    ? `Đã chụp trang chủ công khai (${width} × ${height} px). Ảnh chỉ có trong bộ nhớ tạm.`
    : `Captured the public homepage (${width} × ${height} px) in memory.`;
  const card = taskSummaryCardSchema.parse({
    type: "task-summary-card", owner: "host", taskId, cardId: runId, outcome: "succeeded", evidence: "verified",
    goal: section ? `Website · ${request.name}` : vi ? `Trang chủ · ${request.name}` : `Homepage · ${request.name}`,
    changes: shots.map(({ ref }) => ({ target: ref, kind: "read" })), updatedAt: endedAt, summary,
    durationMs: Date.parse(endedAt) - Date.parse(startedAt),
    ...(section ? { websiteShots: [
      { slot: "overview", preview: home!.pointer }, { slot: "section", preview: section.pointer },
    ] } : { websitePreview: home!.pointer }),
  });
  recordRun(deps.db, {
    runId, taskId, taskRevision: task.revision, executionNodeId: deps.nodeId,
    leaseEpoch: input.epoch, startedAt, endedAt,
    evidence: shots.map(({ ref, frame }) => ({
      kind: "screenshot", ref, digest: frame.digest, verdict: "verified", summary, observedAt: endedAt,
    })),
  });
  retain(deps.db, { card, request, frames, granted });
  return { kind: "screenshot" as const, verified: true, summary };
}
