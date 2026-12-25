import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { taskSummaryCardSchema, type WebsiteReview } from "@clarkcant/contracts";
import type { Database } from "@clarkcant/storage";
import { z } from "zod";

import { markShotDelivered, setOperatorHandback, shotDeliveredBy } from "./capture-sources.ts";
import { tryRecordNodeNotice } from "./notices.ts";
import { verifyProject } from "./project-finder.ts";
import { lookupPublicWebsite, stillCurrentWebsite } from "./project-website.ts";
import { appendHostReply } from "./routes/conversations.ts";
import type { NodeServices } from "./services.ts";
import { recordShotTaken } from "./shot-measurements.ts";
import { dashboardSource, websiteReviewSource } from "./website-capture-task.ts";

const settings = z.strictObject({
  projectDirectory: z.string().refine(isAbsolute),
  repository: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/[\w-][\w.-]{0,99}$/i),
  signInUrl: z.string(), documentUrl: z.string(), accountSelector: z.string(), signedOutSelector: z.string(),
});

type ReviewServices = Pick<NodeServices, "runtime" | "conductor" | "projects" | "search">;
type Attempt = "initial" | "retry";
type ReviewState = Attempt | "retryable";
type Config = z.infer<typeof settings>;
type Source = NonNullable<ReturnType<typeof dashboardSource>>;
type Release = {
  pointer: NonNullable<Source["card"]["websitePreview"]>;
  bytes: Uint8Array;
};
type Review = {
  config: Config;
  attempts: WeakMap<Source, ReviewState>;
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
  reviews.set(db, { config, attempts: new WeakMap(), released: new WeakMap() });
  setOperatorHandback(db, true);
  const { drainDashboardReview, stopDashboardReviewNow } = await import("@clarkcant/browser-playwright");
  return { drainDashboardReview, stopDashboardReviewNow };
}

export function stopDashboardReview(db: Database, shutdown: boolean) {
  const state = reviews.get(db);
  if (shutdown) {
    reviews.delete(db);
    setOperatorHandback(db, false);
  }
  if (!state?.active || state.active.signal.aborted) return 0;
  state.active.abort();
  return 1;
}

function sourceFor(services: ReviewServices, config: Config, taskId: string, conversationId: string) {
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
  services: ReviewServices, taskId: string, conversationId: string, language: "en" | "vi",
  card?: z.infer<typeof taskSummaryCardSchema>, attempt: ReviewState | "taken" = "initial",
) {
  const at = services.conductor.now();
  const vi = language === "vi";
  let text = vi ? "Chưa chia sẻ ảnh dashboard. Hãy kiểm tra dự án và quyền trên máy này trước khi yêu cầu ảnh mới."
    : "No dashboard image was shared. Check the project and local access before requesting new screenshots.";
  if (attempt === "taken") text = takenText(vi);
  else if (attempt === "retry") {
    text = vi ? "Chưa chia sẻ ảnh dashboard. Bộ ảnh này đã hết lượt thử lại."
      : "No dashboard image was shared. These pictures have no more retries.";
  } else if (attempt === "retryable") {
    text = vi ? "Chưa chia sẻ ảnh dashboard. Nếu bộ ảnh công khai còn hạn, hãy mở bộ ảnh đó rồi nói “Thử lại ảnh dashboard”."
      : "No dashboard image was shared. If the public pictures are still available, open them and say “Retry the dashboard screenshot”.";
  }
  appendHostReply(services, { conversationId, at, ...(card ? { blocks: [card] } : { text }) });
  // The public capture's notice may have been read minutes ago. Wake the original conversation again.
  tryRecordNodeNotice(services, {
    sourceKind: "worker", category: "result", severity: "info", conversationId, at,
    title: vi ? "Đã kết thúc duyệt ảnh dashboard" : "Dashboard review ended",
    dedupKey: "dashboard-review:" + taskId + (attempt === "retry" || attempt === "taken" ? ":" + attempt : ""),
  });
}

function takenText(vi: boolean) {
  return vi ? "Không có ảnh nào được chia sẻ từ cửa sổ dòng lệnh, vì lần chụp này đã có ảnh bạn chụp từ màn hình. Muốn đổi ảnh, hãy yêu cầu chụp lại từ đầu."
    : "No picture was shared from the terminal, because this shot already has the one you captured from your screen. To replace it, ask for the screenshots again.";
}

function dashboardPrompt(vi: boolean) {
  return vi ? "Để chụp dashboard, hãy xác nhận ở cửa sổ dòng lệnh trên máy này. Bạn có thể hủy hoặc che dữ liệu trước khi chia sẻ."
    : "To capture the dashboard, confirm in the terminal on this computer. You can cancel or mask details before sharing.";
}

/** Only the original live pair gets one explicit retry. A new message ID cannot reset that budget. */
export function prepareDashboardRetry(
  services: ReviewServices, review: WebsiteReview, language: "en" | "vi", preferWithoutSidebar?: true,
) {
  const { conductor, projects, runtime } = services;
  const state = reviews.get(runtime.db);
  if (!state || state.active) return;
  const { taskId, conversationId } = review;
  const source = websiteReviewSource(conductor, projects, runtime.identity.ownerPrincipalId, review);
  if (!source || state.attempts.get(source) !== "retryable" ||
    sourceFor(services, state.config, taskId, conversationId) !== source) return;
  if (shotDeliveredBy(source)) return { text: takenText(language === "vi") };
  return {
    text: dashboardPrompt(language === "vi"),
    afterReply() {
      if (reviews.get(runtime.db) !== state || state.active || state.attempts.get(source) !== "retryable") return;
      void runDashboardReview(services, state, source, language, "retry", preferWithoutSidebar).catch(() => {
        process.stderr.write("The dashboard retry could not be reported.\n");
      });
    },
  };
}

export async function offerDashboardReview(
  services: NodeServices, taskId: string, conversationId: string, language: "en" | "vi",
) {
  const { conductor, runtime } = services;
  const state = reviews.get(runtime.db);
  if (!state) return;
  const source = sourceFor(services, state.config, taskId, conversationId);
  if (!source || state.attempts.has(source) || shotDeliveredBy(source)) return;
  if (state.active) {
    state.attempts.set(source, source.card.websiteShots ? "retryable" : "initial");
    appendHostReply(services, {
      conversationId, at: conductor.now(), text: !source.card.websiteShots
        ? (language === "vi" ? "Máy đang duyệt một ảnh khác. Hãy yêu cầu lại sau khi duyệt xong."
          : "Another review is open on this computer. Ask again when it finishes.")
        : language === "vi" ? "Máy đang duyệt ảnh khác. Khi xong, hãy mở bộ ảnh công khai và nói “Thử lại ảnh dashboard”."
        : "Another review is open. When it finishes, open the public pictures and say “Retry the dashboard screenshot”.",
    });
    return;
  }
  return runDashboardReview(services, state, source, language, "initial");
}

async function runDashboardReview(
  services: ReviewServices, state: Review, source: Source, language: "en" | "vi", attempt: Attempt,
  preferWithoutSidebar?: true,
) {
  const { conductor, projects, runtime } = services;
  const { taskId } = source.card;
  const { conversationId } = source.frames[0]!.pointer;
  const vi = language === "vi";
  state.attempts.set(source, attempt);
  const control = new AbortController();
  state.active = control;
  const { signal } = control;
  const { projectId, repository, repositoryId, branch, head, readmeDigest, origin, name } = source.request;
  // A picture that came from the person's screen in the meantime ends this review at its next step.
  const same = () => !signal.aborted && !shotDeliveredBy(source) && sourceFor(services, state.config, taskId, conversationId) === source;
  const current = async () => same() && await stillCurrentWebsite({ projects, lookupPublicWebsite }, name, taskId, signal,
    { projectId, repository, repositoryId, branch, head, readmeDigest, origin }) && same();
  const started = performance.now();
  let shared = false;
  try {
    if (!same()) return;
    if (attempt === "initial") appendHostReply(services, { conversationId, text: dashboardPrompt(vi), at: conductor.now() });
    const { requestDashboardReview } = await import("@clarkcant/browser-playwright");
    if (!same()) return;
    const { signInUrl, documentUrl, accountSelector, signedOutSelector } = state.config;
    const image = await requestDashboardReview({
      nodeId: conductor.nodeId, projectName: name, taskId, conversationId, language,
      signInUrl, documentUrl, accountSelector, signedOutSelector,
      ...(attempt === "retry" && preferWithoutSidebar ? { preferWithoutSidebar } : {}),
    }, signal, current);
    if (!image || !same()) return;
    const { width, height, digest, bytes } = image;
    const card = taskSummaryCardSchema.parse({
      type: "task-summary-card", owner: "host", taskId, cardId: conductor.newId("card"),
      outcome: "succeeded", evidence: "verified", goal: "Dashboard · " + name,
      changes: [{ target: "dashboard", kind: "read" }], updatedAt: conductor.now(),
      // It joins the pictures of the request, so the step that puts them all in the README stays with those.
      summary: vi ? "Chủ máy đã chia sẻ bản đã che. Ảnh đã vào bộ ảnh ở trên và chỉ ở bộ nhớ tạm. Hãy kiểm tra trước khi đính kèm."
        : "The owner shared a masked preview. It has joined the pictures above and is only in memory. Check it before attaching.",
      durationMs: Math.round(performance.now() - started),
      websitePreview: { version: 1, conversationId, width, height, digest, expiresAt: source.frames[0]!.pointer.expiresAt },
    });
    state.released.set(source, { pointer: card.websitePreview!, bytes });
    recordShotTaken(conductor, { conversationId, taskId }, { digest, ms: card.durationMs ?? 0 });
    reportDashboardReview(services, taskId, conversationId, language, card, attempt);
    markShotDelivered(source, "operator-handback");
    shared = true;
  } finally {
    delete state.active;
    if (!shared && reviews.get(runtime.db) === state) {
      state.released.delete(source);
      const result = attempt === "initial" && source.card.websiteShots ? "retryable" : attempt;
      state.attempts.set(source, result);
      reportDashboardReview(services, taskId, conversationId, language, undefined, shotDeliveredBy(source) ? "taken" : result);
    }
  }
}
