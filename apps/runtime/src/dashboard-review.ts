import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { taskSummaryCardSchema } from "@clarkcant/contracts";
import type { Database } from "@clarkcant/storage";
import { z } from "zod";

import { tryRecordNodeNotice } from "./notices.ts";
import { verifyProject } from "./project-finder.ts";
import { lookupPublicWebsite, stillCurrentWebsite } from "./project-website.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";
import { dashboardSource } from "./website-capture-task.ts";

const settings = z.strictObject({
  projectDirectory: z.string().refine(isAbsolute),
  repository: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/[\w-][\w.-]{0,99}$/i),
  signInUrl: z.string(), documentUrl: z.string(), accountSelector: z.string(), signedOutSelector: z.string(),
});

type Config = z.infer<typeof settings>;
type Source = NonNullable<ReturnType<typeof dashboardSource>>;
type Release = {
  pointer: NonNullable<Source["card"]["websitePreview"]>;
  bytes: Uint8Array;
};
type Review = {
  config: Config;
  claimed: WeakSet<Source>;
  released: WeakMap<Source, Release>;
  active?: AbortController;
};
const reviews = new WeakMap<Database, Review>();

/** Only an explicit startup file outside the target checkout can name the local sign-in surface. */
export async function readDashboardConfig(path: string): Promise<Config | undefined> {
  try {
    if (!isAbsolute(path)) return;
    const file = realpathSync.native(path);
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 16_384) return;
    const config = settings.parse(JSON.parse(readFileSync(file, "utf8")));
    const projectDirectory = realpathSync.native(config.projectDirectory);
    const rel = relative(projectDirectory, file);
    if (!statSync(projectDirectory).isDirectory() || (!isAbsolute(rel) && !rel.startsWith(".." + sep))) return;
    const { approvedDashboardScope } = await import("@clarkcant/browser-playwright");
    const scope = approvedDashboardScope(config);
    if (!scope || scope.login.search) return;
    return { ...config, projectDirectory };
  } catch {
    return;
  }
}

export async function configureDashboardReview(db: Database, path: string) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  const config = await readDashboardConfig(path);
  if (!config || reviews.has(db)) return;
  reviews.set(db, { config, claimed: new WeakSet(), released: new WeakMap() });
  const { drainDashboardReview, stopDashboardReviewNow } = await import("@clarkcant/browser-playwright");
  return { drainDashboardReview, stopDashboardReviewNow };
}

export function stopDashboardReview(db: Database, shutdown: boolean) {
  const state = reviews.get(db);
  if (shutdown) reviews.delete(db);
  if (!state?.active || state.active.signal.aborted) return 0;
  state.active.abort();
  return 1;
}

function sourceFor(services: NodeServices, config: Config, taskId: string, conversationId: string) {
  const { conductor, projects, runtime } = services;
  const source = dashboardSource(conductor, projects, runtime.identity.ownerPrincipalId, taskId, conversationId);
  if (!source || source.request.repository !== config.repository) return;
  const check = verifyProject(projects, source.request.projectId);
  return check.ok && realpathSync.native(check.project.path) === config.projectDirectory ? source : undefined;
}

/** A release inherits the public review's eviction and expiry, never its capture authority. */
export function dashboardPreviewBytes(services: NodeServices, taskId: string, binding: unknown) {
  try {
    const state = reviews.get(services.runtime.db);
    if (!state || !binding || typeof binding !== "object" || !("conversationId" in binding) ||
        typeof binding.conversationId !== "string") return;
    const source = sourceFor(services, state.config, taskId, binding.conversationId);
    const release = source && state.released.get(source);
    return release && isDeepStrictEqual(release.pointer, binding) ? release.bytes : undefined;
  } catch {
    return;
  }
}

export function reportDashboardReview(
  services: NodeServices, taskId: string, conversationId: string, language: "en" | "vi",
  card?: z.infer<typeof taskSummaryCardSchema>,
) {
  const at = services.conductor.now();
  const vi = language === "vi";
  const text = vi ? "Chưa chia sẻ ảnh dashboard. Hãy kiểm tra dự án và quyền trên máy này trước khi yêu cầu lại."
    : "No dashboard image was shared. Check the project and local access before asking again.";
  appendHostReply(services, { conversationId, at, ...(card ? { blocks: [card] } : { text }) });
  // The public capture's notice may have been read minutes ago. Wake the original conversation again.
  tryRecordNodeNotice(services, {
    sourceKind: "worker", category: "result", severity: "info", conversationId, at,
    title: vi ? "Đã kết thúc duyệt ảnh dashboard" : "Dashboard review ended",
    dedupKey: "dashboard-review:" + taskId,
  });
}

export async function offerDashboardReview(
  services: NodeServices, taskId: string, conversationId: string, language: "en" | "vi",
) {
  const { conductor, projects, runtime } = services;
  const state = reviews.get(runtime.db);
  if (!state) return;
  const source = sourceFor(services, state.config, taskId, conversationId);
  if (!source || state.claimed.has(source)) return;
  state.claimed.add(source);
  const vi = language === "vi";
  const tell = (text: string) => appendHostReply(services, { conversationId, text, at: conductor.now() });
  if (state.active) {
    tell(vi ? "Máy đang duyệt một ảnh khác. Hãy yêu cầu lại sau khi duyệt xong."
      : "Another review is open on this computer. Ask again when it finishes.");
    return;
  }
  const control = new AbortController();
  state.active = control;
  const { signal } = control;
  const { projectId, repository, repositoryId, branch, head, readmeDigest, origin, name } = source.request;
  const same = () => !signal.aborted && sourceFor(services, state.config, taskId, conversationId) === source;
  const current = async () => same() && await stillCurrentWebsite({ projects, lookupPublicWebsite }, name, taskId, signal,
    { projectId, repository, repositoryId, branch, head, readmeDigest, origin }) && same();
  const started = performance.now();
  let shared = false;
  try {
    if (!same()) return;
    tell(vi ? "Để chụp dashboard, hãy xác nhận ở cửa sổ dòng lệnh trên máy này. Bạn có thể hủy hoặc che dữ liệu trước khi chia sẻ."
      : "To capture the dashboard, confirm in the terminal on this computer. You can cancel or mask details before sharing.");
    const { requestDashboardReview } = await import("@clarkcant/browser-playwright");
    if (!same()) return;
    const { signInUrl, documentUrl, accountSelector, signedOutSelector } = state.config;
    const image = await requestDashboardReview({
      nodeId: conductor.nodeId, projectName: name, taskId, conversationId, language,
      signInUrl, documentUrl, accountSelector, signedOutSelector,
    }, signal, current);
    if (!image || !same()) return;
    const { width, height, digest, bytes } = image;
    const card = taskSummaryCardSchema.parse({
      type: "task-summary-card", owner: "host", taskId, cardId: conductor.newId("card"),
      outcome: "succeeded", evidence: "verified", goal: "Dashboard · " + name,
      changes: [{ target: "dashboard", kind: "read" }], updatedAt: conductor.now(),
      summary: vi ? "Chủ máy đã chia sẻ bản đã che. Ảnh chỉ ở bộ nhớ tạm. Hãy kiểm tra trước khi đính kèm."
        : "The owner shared a masked preview in memory. Check it before attaching.",
      durationMs: Math.round(performance.now() - started),
      websitePreview: { version: 1, conversationId, width, height, digest, expiresAt: source.frames[0]!.pointer.expiresAt },
    });
    state.released.set(source, { pointer: card.websitePreview!, bytes });
    reportDashboardReview(services, taskId, conversationId, language, card);
    shared = true;
  } finally {
    delete state.active;
    if (!shared && reviews.get(runtime.db) === state) {
      state.released.delete(source);
      reportDashboardReview(services, taskId, conversationId, language);
    }
  }
}
