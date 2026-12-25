import { isDeepStrictEqual } from "node:util";

import type { BrowserCaptureArtifact, PublicPageState } from "@clarkcant/browser-playwright";
import {
  conversationIdSchema, instantSchema, taskSummaryCardSchema, type TaskRecord, type WebsiteReview,
} from "@clarkcant/contracts";
import { decideExecution, executionIntentOf, readExecutionPolicy, type TaskServiceDeps } from "@clarkcant/core";
import { managedRepositoryId } from "@clarkcant/project-work";
import { getTask, recordRun, type Database } from "@clarkcant/storage";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { protectedShotFor, protectedShotText } from "./capture-sources.ts";
import { verifyProject, type ProjectFinderDeps } from "./project-finder.ts";
import { captureProjectGuide, captureProjectHomepage, isPricingPath, lookupPublicWebsite, stillCurrentWebsite, type CaptureRefusal, type Website, type WebsiteCaptureHost } from "./project-website.ts";
import { ownsReadmeProject } from "./readme-images-tool.ts";
import { recordShotTaken } from "./shot-measurements.ts";
import { WEBSITE_CAPTURE_CAPABILITY } from "./browser-capabilities.ts";
import type { CaptureSlot } from "./website-capture-words.ts";
import { captureRequest, type CaptureRequest, websiteCaptureGoal, websiteRetakeRequested } from "./website-capture-tool.ts";

type Card = ReturnType<typeof taskSummaryCardSchema.parse>;
type Frame = { pointer: NonNullable<Card["websitePreview"]>; artifact: BrowserCaptureArtifact };
type Preview = { card: Card; request: CaptureRequest; frames: Frame[]; granted: boolean; capturedGuidePath?: string };

// Keep bounded, volatile pixels separate from both the attachment store and durable evidence.
const previews = new WeakMap<Database, Map<string, Preview>>();
const previewLifetime = 10 * 60_000;
// One request with its retakes, and room for another. A dashboard picture lives as long as the request it was asked in.
const MAX_FRAMES = 8;

function retain(db: Database, preview: Preview) {
  const items = previews.get(db) ?? new Map<string, Preview>();
  previews.set(db, items);
  const id = preview.card.taskId;
  let count = preview.frames.length;
  for (const item of items.values()) count += item.frames.length;
  for (const [key, item] of items) {
    if (count <= MAX_FRAMES) break;
    items.delete(key);
    count -= item.frames.length;
  }
  items.set(id, preview);
  setTimeout(() => items.delete(id), Math.min(previewLifetime,
    Math.max(0, Date.parse(preview.frames[0]!.pointer.expiresAt) - Date.parse(preview.card.updatedAt)))).unref();
}

export function websiteTaskCard(db: Database, taskId: string, conversationId: string) {
  const item = previews.get(db)?.get(taskId);
  return item?.frames[0]?.pointer.conversationId === conversationId ? item.card : undefined;
}

function checkedWebsiteRequest(deps: TaskServiceDeps, task: TaskRecord, principalId: string, request: CaptureRequest) {
  const origin = task.origin;
  const matches = origin?.kind === "interactive" && !origin.sites && !origin.readmeImages && !origin.readmeUndo &&
    !task.resources?.length && task.homeNodeId === deps.nodeId && task.executionNodeId === deps.nodeId &&
    origin.turnOrigin === "person" && origin.principalId === principalId && isDeepStrictEqual(origin.websiteCapture, request) &&
    (["vi", "en"] as const).some((locale) => task.goal === websiteCaptureGoal(request.name, request.origin, locale, request.guidePath, request.retake, request.alternateGuidePath));
  if (!matches || (request.alternateGuidePath && (!request.guidePath || request.retake ||
    request.guidePath === request.alternateGuidePath))) return;
  const { messageId, name, retake, guidePath } = request;
  if (retake) {
    return (guidePath || retake.review.shots.every(({ slot }) => slot !== "section")) && websiteRetakeRequested(deps, task.conversationId, principalId, messageId, retake) === task.taskId
      ? retake : undefined;
  }
  const asked = captureRequest(deps, task.conversationId, principalId, messageId, name, request.projectId);
  return asked?.taskId === task.taskId && (!guidePath || (asked.multiple && isPricingPath(guidePath) === asked.pricing)) ? asked : undefined;
}

export function validWebsiteTask(deps: TaskServiceDeps, task: TaskRecord, principalId: string, request: CaptureRequest) {
  return !!checkedWebsiteRequest(deps, task, principalId, request);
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
    return frame.artifact.bytes;
  } catch {
    return;
  }
}

/** The public grant is never a dashboard grant. Bind any separate local handoff to the
 * original direct request and the still-readable host preview, never to a retake. */
export function dashboardSource(
  deps: TaskServiceDeps, projects: ProjectFinderDeps, principalId: string, taskId: string, conversationId: string,
) {
  const source = previews.get(deps.db)?.get(taskId);
  const first = source?.frames[0]?.pointer;
  if (!source || !first || source.request.retake || first.conversationId !== conversationId ||
    !websitePreviewBytes(deps, projects, principalId, taskId, first)) return;
  const asked = captureRequest(deps, conversationId, principalId, source.request.messageId, source.request.name, source.request.projectId);
  const task = getTask(deps.db, taskId);
  if (!asked?.dashboard || asked.taskId !== taskId || !task) return;
  const policy = readExecutionPolicy(deps, principalId);
  const intent = executionIntentOf(task.origin);
  const operationDigest = `sha256:task-effect:${taskId}:browser.dashboard-review@1`;
  const decision = (category: "read" | "media-capture") =>
    decideExecution({ policy, intent, action: { kind: "effect", category, operationDigest } }).kind;
  // The local operator must explicitly approve even an otherwise autonomous capture.
  return decision("read") === "execute" && ["ask", "execute"].includes(decision("media-capture")) ? source : undefined;
}

/** Only the host supplies pixels and site metadata. The client may choose and order the pictures it was given. */
export function websiteReviewSource(
  deps: TaskServiceDeps, projects: ProjectFinderDeps, principalId: string, review: WebsiteReview,
) {
  const source = previews.get(deps.db)?.get(review.taskId);
  if (source?.card.cardId !== review.cardId) return;
  const { websiteShots, websitePreview } = source.card;
  const kept = websiteShots ?? (websitePreview ? [{ slot: "overview" as const, preview: websitePreview }] : []);
  for (const shot of review.shots) {
    // The person's own picture is not the host's to vouch for, and never one it takes again.
    if (shot.slot === "dashboard") continue;
    const pointer = kept.find(({ slot }) => slot === shot.slot)?.preview;
    if (!pointer || pointer.conversationId !== review.conversationId || pointer.digest !== shot.digest ||
      (shot.slot === "section" && !source.capturedGuidePath) ||
      !websitePreviewBytes(deps, projects, principalId, review.taskId, pointer)) return;
  }
  return source;
}

/** Why there is no picture and what the person can do now. Never what the page itself said. */
export function websiteCaptureRefused(vi: boolean, reason: CaptureRefusal, page: string, retake: boolean): string | undefined {
  const own = vi ? "Bạn có thể tự chụp trang đó trong trình duyệt của mình rồi đính kèm ảnh vào tin nhắn."
    : "You can take that picture in your own browser and attach it to a message.";
  const said: Partial<Record<CaptureRefusal, string>> = vi ? {
    error: `${page} trả về một trang báo lỗi chứ không phải nội dung của trang, nên tôi không giữ ảnh. Hãy mở trang để kiểm tra rồi yêu cầu lại.`,
    challenge: `${page} yêu cầu chứng minh người truy cập là người thật, nên tôi dừng ở đó. ${own}`,
    maintenance: `${page} đang báo bảo trì, nên tôi không giữ ảnh. Hãy yêu cầu lại khi trang hoạt động trở lại.`,
    scripts: `${page} vẫn trống dù tôi đã mở lại và cho chạy mã của trang, nên chưa có gì để chụp. ${own}`,
    restless: `${page} vẫn đang tải hoặc còn thiếu nội dung khi hết giờ chờ, nên tôi không lấy ảnh dở dang. ${own}`,
    unstyled: `${page} lấy kiểu trình bày từ một địa chỉ khác mà tôi không tải, nên ảnh sẽ không giống trang thật. ${own}`,
    layout: `Tôi đã mở được ${page} nhưng phần đầu trang bị che, đang chuyển động hoặc thiếu nội dung, nên không có ảnh nào trọn vẹn. ${own}`,
    unavailable: `Tôi không mở được ${page}: trang không trả lời, chuyển sang địa chỉ khác hoặc không mở công khai. Hãy kiểm tra địa chỉ trang chủ của dự án rồi yêu cầu lại.`,
  } : {
    error: `${page} answered with an error page instead of its content, so I kept no picture. Open the page to check it, then ask again.`,
    challenge: `${page} asks visitors to prove that they are human, so I stopped there. ${own}`,
    maintenance: `${page} says that it is down for maintenance, so I kept no picture. Ask again when it is back.`,
    scripts: `${page} stayed empty even after I opened it again and let its own code run, so there was nothing to capture. ${own}`,
    restless: `${page} was still loading or missing content when the time was up, so I took no half-finished picture. ${own}`,
    unstyled: `${page} takes its styles from another address, which I do not load, so a picture would not look like the page. ${own}`,
    layout: `${page} opened, but the top of it is covered, moving or incomplete, so no picture of it would be whole. ${own}`,
    unavailable: `I could not open ${page}: it did not answer, sends visitors to another address or is not public. Check the project's homepage address, then ask again.`,
  };
  const text = said[reason];
  return text && (retake ? (vi ? "Chưa thay ảnh nào. " : "No image was replaced. ") : "") + text;
}

/** One picture that was taken, and what it may lack because the page had to run its own code first. */
export interface TakenPage { page: "home" | "guide" | "pricing"; scripted?: PublicPageState }

const PAGE_NAMES = {
  vi: { home: "trang chủ", guide: "trang hướng dẫn", pricing: "trang giá" },
  en: { home: "the homepage", guide: "the guide", pricing: "the pricing page" },
};

function scriptedNote(vi: boolean, taken: readonly TakenPage[]): string {
  const pages = taken.filter(({ scripted }) => scripted);
  if (!pages.length) return "";
  const names = pages.map(({ page }) => PAGE_NAMES[vi ? "vi" : "en"][page]).join(vi ? " và " : " and ");
  const start = names[0]!.toUpperCase() + names.slice(1);
  const several = pages.length > 1;
  let said = vi
    ? ` ${start} chỉ hiện nội dung khi chạy mã của trang, nên tôi đã mở lại trong một trình duyệt riêng, không dùng đăng nhập nào của bạn.`
    : ` ${start} ${several ? "show" : "shows"} nothing until ${several ? "their" : "its"} own code runs, so I opened ${several ? "them" : "it"} again in a separate browser without any of your sign-ins.`;
  if (pages.some(({ scripted }) => scripted?.partial)) said += vi
    ? " Phần lấy từ địa chỉ khác hoặc cập nhật trực tiếp có thể còn thiếu."
    : " Parts that come from other addresses or update live may be missing.";
  if (pages.some(({ scripted }) => scripted?.moving)) said += vi
    ? " Trang luôn chuyển động nên ảnh chỉ là một thời điểm."
    : " The page never stops moving, so the picture shows one moment of it.";
  return said;
}

/** What was taken, what is missing, and the one step that comes next. The preview itself says how long it lasts. */
export function websiteCaptureSummary(
  vi: boolean,
  asked: { index: number; unchanged: boolean; others: boolean } | { multiple: boolean; readme: boolean; pricing?: boolean },
  taken: readonly TakenPage[],
  /** Whether a second page was looked for, found by its address and still gave no picture. */
  second: "unverified" | "none" = "none",
): string {
  if ("index" in asked) {
    const number = asked.index + 1;
    const said = vi
      ? asked.unchanged ? `Tôi đã chụp lại ảnh ${number}, nhưng ảnh mới giống hệt ảnh trước.` : `Tôi đã chụp lại ảnh ${number}.${asked.others ? " Các ảnh khác giữ nguyên." : ""}`
      : asked.unchanged ? `I retook picture ${number}, but it is identical to the one before.` : `I retook picture ${number}.${asked.others ? " The other pictures are unchanged." : ""}`;
    return said + scriptedNote(vi, taken);
  }
  const names = taken.map(({ page }) => PAGE_NAMES[vi ? "vi" : "en"][page]).join(vi ? " và " : " and ");
  let summary = vi ? `Tôi đã chụp ${names}.` : `I took ${names}.`;
  if (taken.length < 2 && asked.multiple) {
    if (asked.pricing) summary += vi ? " Chưa có ảnh trang giá." : " There is no picture of the pricing page.";
    else if (second === "unverified") summary += vi ? " Chưa có ảnh trang hướng dẫn." : " There is no picture of the guide.";
    else summary += vi ? " README không có liên kết nào đến một trang hướng dẫn công khai." : " The README links to no public guide.";
  }
  summary += scriptedNote(vi, taken);
  return summary + (asked.readme
    ? vi ? " README chưa thay đổi. Hãy xem ảnh rồi bấm “Đưa vào README”." : " The README is unchanged. Look at the pictures, then use the README button."
    : vi ? " Ảnh chưa được lưu. Hãy xem rồi đính kèm nếu cần." : " Nothing is saved yet. Look, then attach what you need.");
}

export async function runWebsiteCapture(input: {
  deps: TaskServiceDeps; projects: ProjectFinderDeps; principalId: string; task: TaskRecord; request: CaptureRequest;
  runId: string; leaseId: string; epoch: number; signal: AbortSignal; guideSignal: AbortSignal; granted: boolean;
}) {
  const { deps, projects, principalId, task, request, runId, signal, granted } = input;
  const { taskId, conversationId } = task;
  const { projectId, repository, repositoryId, branch, head, readmeDigest, origin } = request;
  const expected: Website = { projectId, repository, repositoryId, branch, head, readmeDigest, origin };
  const { retake, guidePath } = request;
  const source = retake && websiteReviewSource(deps, projects, principalId, retake.review);
  const currentSource = () => {
    if (!retake) return true;
    if (!source || source !== websiteReviewSource(deps, projects, principalId, retake.review)) return false;
    const original = source.request;
    return original.name === request.name && original.projectId === projectId && original.repository === repository &&
      original.branch === branch && original.head === head && original.readmeDigest === readmeDigest &&
      original.origin === origin && (!guidePath || source.capturedGuidePath === guidePath);
  };
  const activeRequest = () => {
    const live = getTask(deps.db, taskId);
    if (signal.aborted || live?.state !== "running" || live.revision !== task.revision) return;
    const asked = checkedWebsiteRequest(deps, live, principalId, request);
    if (!asked || !permitted(deps, live, principalId, granted) || !projectOwned(projects, taskId, request) || !currentSource()) return;
    const lease = deps.db.prepare(
      "SELECT 1 FROM leases WHERE lease_id=? AND holder_task_id=? AND epoch=? AND released_at IS NULL AND expires_at>?",
    ).get(input.leaseId, taskId, input.epoch, deps.now());
    return lease ? asked : undefined;
  };
  const active = () => !!activeRequest();
  const startedAt = deps.now();
  const vi = preferredAppIntentLocale(deps, principalId) === "vi";
  const failed = {
    kind: "screenshot" as const, verified: false,
    summary: retake
      ? vi ? "Chưa thay ảnh nào. Hãy kiểm tra quyền và yêu cầu chụp mới nếu bản xem trước đã hết hạn hoặc dự án đã thay đổi."
        : "No image was replaced. Check access and ask for new pictures if the preview expired or the project changed."
      : vi ? "Chưa xác minh được ảnh. Hãy kiểm tra quyền và trang chủ của dự án."
      : "Could not verify a screenshot. Check access and the project homepage.",
  };
  const host = (target: Website): WebsiteCaptureHost => ({
    withoutSidebar: retake?.withoutSidebar ?? false,
    chartOnly: retake?.chartOnly ?? false,
    projects, allowed: (site) => isDeepStrictEqual(site, target) && active(),
    lookupPublicWebsite: (repo, stop) => repo === repository && active()
      ? lookupPublicWebsite(repo, stop) : Promise.resolve(undefined),
  });
  const asked = activeRequest();
  if (!asked) return failed;
  const selected = retake ? retake.review.shots[retake.index]?.slot : "overview";
  if (selected !== "overview" && selected !== "section") return failed;
  const target = selected === "section" ? { ...expected, guidePath: guidePath! } : expected;
  const began = performance.now();
  const result = selected === "section"
    ? await captureProjectGuide(host(target), request.name, signal, taskId, guidePath!)
    : await captureProjectHomepage(host(target), request.name, signal, taskId);
  const ms = performance.now() - began;
  const limit = 8 * 1024 * 1024;
  if (!result.ok && result.reason === "layout" && retake?.chartOnly && active()) {
    return { ...failed, summary: vi
      ? "Chưa thay ảnh nào. Không xác định được một biểu đồ duy nhất hiện đầy đủ trên trang. Hãy xem lại các ảnh ban đầu."
      : "No image was replaced. I could not verify a single fully visible chart on that page. Check the original pictures." };
  }
  if (!result.ok && result.reason === "layout" && retake?.withoutSidebar && active()) {
    return { ...failed, summary: vi
      ? "Chưa thay ảnh nào. Không xác minh được vùng chụp không có thanh bên. Hãy xem lại các ảnh ban đầu."
      : "No image was replaced. I could not verify a crop without the sidebar. Check the original pictures." };
  }
  if (!result.ok && active()) {
    const said = websiteCaptureRefused(vi, result.reason, origin + (target.guidePath ?? ""), !!retake);
    if (said) return { ...failed, summary: said };
  }
  if (!result.ok || !isDeepStrictEqual(result.site, target) || !active() || result.frame.bytes.length > limit) return failed;
  const pageOf = (slot: "overview" | "section", path?: string): TakenPage["page"] =>
    slot === "overview" ? "home" : path && isPricingPath(path) ? "pricing" : "guide";
  const fresh = { ref: origin + (target.guidePath ?? ""), frame: result.frame, slot: selected };
  const taken: TakenPage[] = [{ page: pageOf(selected, guidePath), ...(result.scripted && { scripted: result.scripted }) }];
  const measured = [{ digest: result.frame.digest, ms }];
  let shots: { ref: string; frame: BrowserCaptureArtifact; slot: "overview" | "section" }[] = [fresh];
  let capturedGuidePath = source?.capturedGuidePath;
  let guideRefused: string | undefined;
  // Where the dashboard picture goes among the others: where it is now, or where the person named it.
  const order: readonly CaptureSlot[] = retake ? retake.review.shots.map(({ slot }) => slot) : "order" in asked ? asked.order : [];
  if (retake && source) {
    const other = retake.review.shots.find((shot) => shot.slot !== "dashboard" && shot.slot !== selected);
    if (other && other.slot !== "dashboard") {
      const sibling = source.frames.find(({ pointer }) => pointer.digest === other.digest);
      if (!sibling || sibling.artifact.bytes.length + result.frame.bytes.length > limit) return failed;
      const { inspectCaptures } = await import("@clarkcant/browser-playwright");
      const [one, two] = await inspectCaptures([result.frame, sibling.artifact], signal);
      if (!one?.ok || !two?.ok || one.sourceDigest !== result.frame.digest || two.sourceDigest !== other.digest || !active()) return failed;
      shots.push({ ref: origin + (other.slot === "section" ? guidePath : ""), frame: sibling.artifact, slot: other.slot });
    }
    const kept = shots.some(({ slot }) => slot === "section") && guidePath ? { ...expected, guidePath } : expected;
    if (!await stillCurrentWebsite(host(kept), request.name, taskId, signal, kept) || !active()) return failed;
  } else if (request.guidePath) {
    const { guideSignal } = input;
    for (const path of [request.guidePath, request.alternateGuidePath]) {
      if (!path || guideSignal.aborted) break;
      if (!active()) return failed;
      const guide = { ...expected, guidePath: path };
      const secondBegan = performance.now();
      const second = await captureProjectGuide(host(guide), request.name, guideSignal, taskId, path);
      const secondMs = performance.now() - secondBegan;
      if (!active()) return failed;
      // Only the two documents named before approval may be tried. A changed project or lost grant
      // invalidates the review, even when we already have pixels for the homepage.
      if (!second.ok) {
        if (second.reason === "stopped" && guideSignal.aborted) break;
        if (["project", "metadata", "permission", "stopped"].includes(second.reason)) return failed;
        guideRefused ??= websiteCaptureRefused(vi, second.reason, origin + path, false);
        continue;
      }
      if (!isDeepStrictEqual(second.site, guide)) return failed;
      if (result.frame.bytes.length + second.frame.bytes.length > limit) continue;
      const { inspectCaptures } = await import("@clarkcant/browser-playwright");
      const [first, next] = await inspectCaptures([result.frame, second.frame], guideSignal);
      if (!active()) return failed;
      if (first?.ok && next?.ok && first.sourceDigest === result.frame.digest && next.sourceDigest === second.frame.digest) {
        shots.push({ ref: origin + path, frame: second.frame, slot: "section" });
        taken.push({ page: pageOf("section", path), ...(second.scripted && { scripted: second.scripted }) });
        measured.push({ digest: second.frame.digest, ms: secondMs });
        capturedGuidePath = path;
        break;
      }
    }
    const guide = { ...expected, guidePath: capturedGuidePath ?? request.guidePath };
    // Navigation can fail before the guide's own final check. Even a partial result must still
    // describe the approved checkout and public origin after all browser and pixel work.
    if (!await stillCurrentWebsite(host(guide), request.name, taskId, signal, guide) || !active()) return failed;
  }
  shots = shots.toSorted((one, two) => order.indexOf(one.slot) - order.indexOf(two.slot));
  const endedAt = deps.now();
  const expiresAt = source?.frames[0]?.pointer.expiresAt ?? instantSchema.parse(new Date(Date.parse(endedAt) + previewLifetime).toISOString());
  if (Date.parse(endedAt) >= Date.parse(expiresAt)) return failed;
  const frames = shots.map(({ frame }): Frame => ({
    pointer: { version: 1, conversationId: conversationIdSchema.parse(conversationId), digest: frame.digest,
      width: frame.width, height: frame.height, expiresAt }, artifact: frame,
  }));
  const [first, second] = frames;
  const before = retake?.review.shots[retake.index];
  const outcome = "index" in asked
    ? { index: asked.index, others: asked.review.shots.length > 1,
      unchanged: before !== undefined && before.slot !== "dashboard" && before.digest === result.frame.digest }
    : asked;
  let summary = websiteCaptureSummary(vi, outcome, taken, guidePath ? "unverified" : "none");
  if (!second && guideRefused) summary += " " + guideRefused;
  if (capturedGuidePath && capturedGuidePath !== guidePath) summary += vi
    ? " Trang hướng dẫn đầu tiên không chụp được nên tôi dùng trang thứ hai."
    : " The first guide could not be captured, so this is the second one.";
  const observed = retake ? [fresh] : shots;
  // The private half is never opened here and never counted as done. It waits for the person, who adds it in the same
  // preview. After a retake it is still the first request's, so nothing the person already did is asked for again.
  const waiting = "index" in asked ? source?.card.protectedShot
    : asked.dashboard ? protectedShotFor({ conversationId, expiresAt }) : undefined;
  const place = order.filter((slot) => slot === "dashboard" || shots.some((shot) => shot.slot === slot)).indexOf("dashboard");
  const position = place < 0 ? Math.min(waiting?.position ?? shots.length, shots.length) : place;
  const protectedShot = waiting && { ...waiting, position };
  if (protectedShot && !("index" in asked)) summary += " " + protectedShotText(deps.db, vi ? "vi" : "en");
  // The person may have left the homepage out before asking for another picture of the second page.
  const homeAlone = shots.length === 1 && shots[0]!.slot === "overview";
  const card = taskSummaryCardSchema.parse({
    type: "task-summary-card", owner: "host", taskId, cardId: runId, outcome: "succeeded", evidence: "verified",
    goal: !homeAlone ? `Website · ${request.name}` : vi ? `Trang chủ · ${request.name}` : `Homepage · ${request.name}`,
    changes: observed.map(({ ref }) => ({ target: ref, kind: "read" })), updatedAt: endedAt, summary,
    durationMs: Date.parse(endedAt) - Date.parse(startedAt),
    ...(homeAlone ? { websitePreview: first!.pointer }
      : { websiteShots: shots.map(({ slot }, index) => ({ slot, preview: frames[index]!.pointer })) }),
    ...(protectedShot && { protectedShot }),
    ...(source && { selectionOf: source.card.selectionOf ?? source.card.taskId }),
    ...(!homeAlone && capturedGuidePath && isPricingPath(capturedGuidePath) && { sectionPage: "pricing" as const }),
    ...(("index" in asked ? source?.card.readmeProject !== undefined : asked.readme) && { readmeProject: request.name }),
  });
  recordRun(deps.db, {
    runId, taskId, taskRevision: task.revision, executionNodeId: deps.nodeId,
    leaseEpoch: input.epoch, startedAt, endedAt,
    evidence: observed.map(({ ref, frame }) => ({
      kind: "screenshot", ref, digest: frame.digest, verdict: "verified", summary, observedAt: endedAt,
    })),
  });
  for (const shot of measured) recordShotTaken(deps, { conversationId, taskId, runId }, shot);
  retain(deps.db, { card, request, frames, granted, ...(capturedGuidePath && { capturedGuidePath }) });
  return { kind: "screenshot" as const, verified: true, summary };
}
