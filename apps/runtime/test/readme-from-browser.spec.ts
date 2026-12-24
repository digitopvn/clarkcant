import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import {
  COMPOSER_SURFACE_HEADER, DEFAULT_EXECUTION_POLICY_CONFIG, desktopContextRefSchema, digestSchema, MACHINE_SURFACES,
  taskSummaryCardSchema, type MessageBlock,
} from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, writeRegisteredPreference } from "@clarkcant/core";
import { managedWorktreePath } from "@clarkcant/project-work";
import { allRows, getTask } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { configureDashboardReview, stopDashboardReview } from "../src/dashboard-review.ts";
import { indexDirectoryPath, type ProjectFinderDeps } from "../src/project-finder.ts";
import type { WebsiteCaptureHost } from "../src/project-website.ts";
import { createTaskDispatcher, type TaskDispatcher } from "../src/task-dispatch.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import { acceptedShots, recordShotsAccepted } from "../src/shot-measurements.ts";
import { chunk, png } from "./fixtures/selected-images.ts";
import { type Browser, type BrowserNode, asOwner, send, signedIn, startBrowserNode } from "./web-browser.ts";

/**
 * README screenshots asked for in a browser that is signed in to a node on another machine, over real HTTP.
 *
 * Only the public page is stood in for: the product refuses a private address, and a test may not depend on a real
 * site. Which site belongs to the project, both permissions, the review, the draft, the preview at two widths and Undo
 * are the real ones.
 */
const site = vi.hoisted(() => ({ homepages: new Map<string, string>(), looked: [] as string[], opened: [] as string[] }));
vi.mock("../src/project-website.ts", async (load) => {
  const real = await load<typeof import("../src/project-website.ts")>();
  const capture = async (host: WebsiteCaptureHost, name: string, signal: AbortSignal, taskId: string, guidePath?: string) => {
    const found = await real.resolveProjectHomepage(host, name, taskId, signal, guidePath !== undefined);
    if (!found) return { ok: false, reason: "metadata" } as const;
    const { guidePath: _, ...home } = found;
    const target = guidePath === undefined ? home : { ...home, guidePath };
    if (!host.allowed(target, "observe") || !host.allowed(target, "capture")) return { ok: false, reason: "permission" } as const;
    site.opened.push(target.origin + (guidePath ?? "/"));
    const bytes = png((target.origin.length * 7) % 200 + (guidePath ? 41 : 13), 0, 64);
    const digest = digestSchema.parse("sha256:" + createHash("sha256").update(bytes).digest("hex"));
    return { ok: true, site: target, inspected: undefined,
      frame: { bytes, digest, width: 64, height: 64, contentType: "image/png", provenance: undefined } } as never;
  };
  return { ...real,
    lookupPublicWebsite: async (repository: string) => { site.looked.push(repository); return site.homepages.get(repository); },
    captureProjectHomepage: (host: WebsiteCaptureHost, name: string, signal: AbortSignal, taskId: string) => capture(host, name, signal, taskId),
    captureProjectGuide: capture,
  };
});

/** The operator at the terminal, whose answer each test gives by itself. */
const terminal = vi.hoisted(() => ({ answer: undefined as ((image: unknown) => void) | undefined }));
vi.mock("@clarkcant/browser-playwright", async (load) => ({
  ...await load<typeof import("@clarkcant/browser-playwright")>(),
  requestDashboardReview: () => new Promise((resolve) => { terminal.answer = resolve; }),
}));

const { it, settled } = trackedTests(120_000);
let dir: string;
let node: BrowserNode;
let dispatcher: TaskDispatcher;
let browser: Browser;
const composer = { headers: { [COMPOSER_SURFACE_HEADER]: "composer" } };

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-from-browser-")));
  site.homepages.clear();
  site.looked.length = 0;
  site.opened.length = 0;
  node = await startBrowserNode();
  const { services } = node;
  const { conductor, runtime } = services;
  const projects: ProjectFinderDeps = { ...conductor, roots: () => [join(dir, "projects")], home: () => dir, ignore: () => [] };
  services.projects = projects;
  const stored = writeRegisteredPreference(conductor, {
    principalId: runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
    value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [
      { effectCategory: "local-write", decision: "execute" }, { effectCategory: "media-capture", decision: "execute" },
    ] },
  });
  if (!stored.ok) throw new Error(stored.message);
  const worktreesDir = join(runtime.dataDir, "worktrees");
  dispatcher = createTaskDispatcher({
    conductor, ownedRoots: projects.roots, worktreesDir: () => worktreesDir, ...taskDispatchReports(services),
    projectRoots: projects.roots, ownerPrincipalId: () => runtime.identity.ownerPrincipalId,
    websiteProjects: projects, readmeImages: { dataDir: runtime.dataDir, projects },
  });
  services.taskDispatch = dispatcher;
  browser = await signedIn(node, "Kitchen tablet");
});

afterEach(async () => {
  await settled();
  try {
    dispatcher.close();
    dispatcher.stopAll();
    expect(await dispatcher.drain(30_000)).toBe(true);
  } finally {
    await node.stop();
    await removeTestDirectory(dir);
  }
}, 60_000);

function project(name: string, repository: string, origin: string) {
  const path = join(dir, "projects", name);
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: path, windowsHide: true, encoding: "utf8",
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();
  const readme = `# ${name}\n\n[Start here](${origin}/guides/first-steps)\n\n## Usage\n\nRun it.\n`;
  git("init", "--initial-branch=main");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  writeFileSync(join(path, "README.md"), readme);
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "initial");
  site.homepages.set(repository, origin);
  const indexed = indexDirectoryPath(node.services.projects, path);
  if (!indexed.ok) throw new Error(indexed.message);
  return { path, readme, git };
}

async function conversation() {
  const made = await browser.request("POST", "/conversations", {});
  expect(made.status).toBe(201);
  return String((made.json() as { conversationId?: unknown }).conversationId);
}
const say = (id: string, text: string, attachmentIds: string[] = [], options = composer) =>
  browser.request("POST", `/conversations/${id}/messages`, { text, ...(attachmentIds.length ? { attachmentIds } : {}) }, options);
const settle = async () => expect(await dispatcher.drain(90_000)).toBe(true);
/** Captures, drafts and undos only. A sentence nothing here can answer still becomes an ordinary task that waits. */
const tasks = () => allRows<{ task_id: string }>(node.services.runtime.db, "SELECT task_id FROM tasks ORDER BY created_at, rowid")
  .map((row) => row.task_id).filter((id) => {
    const origin = getTask(node.services.runtime.db, id)?.origin;
    return origin?.kind === "interactive" && (origin.websiteCapture ?? origin.readmeImages ?? origin.readmeUndo) !== undefined;
  });
/** The host's own card in what the browser reads of this conversation, not in the node's memory. */
async function cardOf(id: string, taskId: string) {
  const { messages } = (await browser.request("GET", `/conversations/${id}/timeline?window=latest`)).json() as { messages: { blocks: MessageBlock[] }[] };
  const block = messages.flatMap(({ blocks }) => blocks).find((item) => item.type === "task-summary-card" && item.taskId === taskId);
  return taskSummaryCardSchema.parse(block);
}

describe("README screenshots from a signed-in browser", () => {
  it("takes, reviews, drafts, previews and undoes them for two unrelated products", async () => {
    for (const [name, repository, origin] of [
      ["Multix", "example/multix", "https://multix.example.com"], ["Tidebook", "harbour/tidebook", "https://tidebook.example.org"],
    ] as const) {
      const { path, readme, git } = project(name, repository, origin);
      const id = await conversation();
      const asked = await say(id, `Take screenshots of the ${name} website for the README.`);
      expect(asked.status, asked.text).toBeLessThan(300);
      await settle();
      const captureTask = tasks().at(-1)!;
      const shots = (await cardOf(id, captureTask)).websiteShots!;
      expect(shots.map(({ slot }) => slot)).toEqual(["overview", "section"]);
      expect(site.opened.slice(-2)).toEqual([origin + "/", origin + "/guides/first-steps"]);

      // The browser fetches the pictures it was shown, and hands back the ones the person keeps as ordinary files.
      const attachmentIds: string[] = [];
      for (const [index, { preview }] of shots.entries()) {
        const picture = await browser.request("POST", `/tasks/${captureTask}/website-preview`, preview);
        expect(picture.status).toBe(200);
        expect(picture.headers).toMatchObject({ "content-type": "image/png", "cache-control": "no-store" });
        const bytes = png((origin.length * 7) % 200 + (index ? 41 : 13), 0, 64);
        const uploaded = await browser.request("POST", "/attachments", {
          conversationId: id, filename: `${name.toLowerCase()}-${index + 1}.png`, mime: "image/png", contentBase64: bytes.toString("base64"),
        });
        expect(uploaded.status, uploaded.text).toBe(201);
        const { attachmentRef } = uploaded.json() as { attachmentRef: { attachmentId: string; sha256: string } };
        expect(attachmentRef.sha256).toBe(preview.digest);
        attachmentIds.push(attachmentRef.attachmentId);
      }
      expect((await say(id, `Add these images to the ${name} README.`, attachmentIds)).status).toBeLessThan(300);
      await settle();
      const draftTask = tasks().at(-1)!;
      expect(draftTask).not.toBe(captureTask);
      const { readmeReview: binding, summary } = await cardOf(id, draftTask);
      expect(summary).toMatch(/390.+1280/);
      const review = await browser.request("POST", `/tasks/${draftTask}/readme-review`, binding);
      expect(review.json()).toMatchObject({ status: "current", undoAvailable: true });
      const preview = await browser.request("POST", `/tasks/${draftTask}/readme-preview`, binding);
      expect(preview.json()).toMatchObject({ status: "current", images: attachmentIds.map((attachmentId) => ({ attachmentId })) });

      const checkout = managedWorktreePath(join(node.services.runtime.dataDir, "worktrees"), draftTask, path);
      expect(readFileSync(join(checkout, "README.md"), "utf8").match(/^## Screenshots$/gm)).toHaveLength(1);
      expect((await browser.request("POST", `/tasks/${draftTask}/readme-undo`, binding)).json()).toMatchObject({ status: "undoing" });
      await settle();
      expect(readFileSync(join(checkout, "README.md"), "utf8")).toBe(readme);
      expect(readFileSync(join(path, "README.md"), "utf8")).toBe(readme);
      expect(git("status", "--porcelain")).toBe("");
    }
  });

  it("treats the signed-in browser as the person and a program with the same access as a program", async () => {
    project("Multix", "example/multix", "https://multix.example.com");
    const id = await conversation();
    const text = "Take screenshots of the Multix website for the README.";
    // The same session, the same words, and a mark a program's request carries. Nothing is looked up or opened.
    for (const surface of [...MACHINE_SURFACES, "anything-else"]) {
      const answer = await say(id, text, [], { headers: { [COMPOSER_SURFACE_HEADER]: surface } });
      expect(answer.status, surface).toBeLessThan(500);
      expect(tasks(), surface).toEqual([]);
    }
    expect((await asOwner(node, "POST", `/conversations/${id}/messages`, { text })).status).toBeLessThan(500);
    expect(tasks()).toEqual([]);
    expect(site.looked).toEqual([]);

    expect((await say(id, text)).status).toBeLessThan(300);
    await settle();
    const [taskId] = tasks();
    expect(getTask(node.services.runtime.db, taskId!)?.state).toBe("succeeded");
    const pointer = (await cardOf(id, taskId!)).websiteShots![0]!.preview;
    for (const surface of MACHINE_SURFACES) {
      for (const action of ["website-preview", "readme-review", "readme-preview", "readme-undo"]) {
        const refused = await browser.request("POST", `/tasks/${taskId!}/${action}`, pointer, { headers: { [COMPOSER_SURFACE_HEADER]: surface } });
        expect([surface, action, refused.status, refused.json()["code"]]).toEqual([surface, action, 403, "PERSON_ONLY"]);
      }
    }
    // Signed out, the same browser sees neither the picture nor the conversation.
    expect((await browser.request("POST", `/tasks/${taskId!}/website-preview`, pointer)).status).toBe(200);
    const anonymous = await send(node.port, "POST", `/tasks/${taskId!}/website-preview`, { body: pointer, headers: { origin: `http://127.0.0.1:${String(node.port)}` } });
    expect(anonymous.status).toBe(401);
  });

  it("never looks up a path or an address the browser typed", async () => {
    const { path } = project("Multix", "example/multix", "https://multix.example.com");
    const id = await conversation();
    for (const text of [
      `Take screenshots of the ${path} website for the README.`,
      "Take screenshots of the ../Multix website for the README.",
      "Take screenshots of the https://multix.example.com website for the README.",
      "Take screenshots of the file:///etc website for the README.",
    ]) {
      expect((await say(id, text)).status, text).toBeLessThan(500);
      expect(tasks(), text).toEqual([]);
    }
    expect(site.looked).toEqual([]);
    expect(site.opened).toEqual([]);
    const named = await browser.request("POST", "/attachments", { conversationId: id, filename: "shot.png", mime: "image/png", path: join(path, "README.md") });
    expect(named.status).toBe(400);
  });
});

/** One flat colour, which is what a screen that shows nothing comes to. */
function blank() {
  const header = Buffer.from("00000040000000400800000000", "hex");
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.alloc(64 * 65))), chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A rectangle of the person's screen, as their desktop app describes it after they drew the frame for this shot. */
function captured(shotId: string | undefined, bytes = png(231, 0, 64), change: Record<string, unknown> = {}, remainingMs = 5 * 60_000) {
  const digest = digestSchema.parse("sha256:" + createHash("sha256").update(bytes).digest("hex"));
  const display = { displayId: "1", bounds: { x: 0, y: 0, width: 1280, height: 800 }, scaleFactor: 1, rotation: 0 as const };
  const ref = desktopContextRefSchema.parse({
    version: 1, clientId: "desktop-1", handle: "dc_" + digest.slice(7, 39), kind: "region", label: "64 × 64",
    source: { via: "region-capture", displayId: "1", app: "Browser" }, mimeType: "image/png", sizeBytes: bytes.length,
    revision: "region:" + digest, observedAt: node.services.conductor.now(), ttlMs: 10 * 60_000, sensitivity: "confidential",
    allowedOperations: ["preview", "attach", "save"], ...(shotId === undefined ? {} : { shotId }),
    region: { rect: { x: 5, y: 6, width: 64, height: 64 }, unit: "px", origin: "top-left", scale: 1, width: 64, height: 64, digest, display, displaysRead: 1 },
    ...change,
  });
  return { ref, remainingMs, contentBase64: bytes.toString("base64") };
}

async function waitingShot(name = "Multix") {
  const id = await conversation();
  expect((await say(id, `Take screenshots of the ${name} website and the ${name} dashboard for the README.`)).status).toBeLessThan(300);
  await settle();
  const taskId = tasks().at(-1)!;
  const card = await cardOf(id, taskId);
  return { id, taskId, card, shot: card.protectedShot! };
}
const cards = async (id: string) => ((await browser.request("GET", `/conversations/${id}/timeline?window=latest`)).json() as { messages: { blocks: MessageBlock[] }[] })
  .messages.flatMap(({ blocks }) => blocks).filter((block) => block.type === "task-summary-card");

describe("what each screenshot took", () => {
  it("is recorded once for each accepted picture, and left unknown for one that was not taken here", async () => {
    const { path } = project("Multix", "example/multix", "https://multix.example.com");
    const id = await conversation();
    await say(id, "Take screenshots of the Multix website for the README.");
    await settle();
    const captureTask = tasks().at(-1)!;
    const [overview] = (await cardOf(id, captureTask)).websiteShots!;
    // Taking pictures accepts none of them.
    expect(acceptedShots(node.services.runtime.db, captureTask)).toEqual([]);
    const pictures = [png(("https://multix.example.com".length * 7) % 200 + 13, 0, 64), png(3, 0, 64)];
    const attachmentIds: string[] = [];
    for (const [index, bytes] of pictures.entries()) {
      const uploaded = await browser.request("POST", "/attachments", { conversationId: id, filename: `shot-${index}.png`, mime: "image/png", contentBase64: bytes.toString("base64") });
      attachmentIds.push((uploaded.json() as { attachmentRef: { attachmentId: string } }).attachmentRef.attachmentId);
    }
    await say(id, "Add these images to the Multix README.", attachmentIds);
    await settle();
    const draftTask = tasks().at(-1)!;
    const other = "sha256:" + createHash("sha256").update(pictures[1]!).digest("hex");
    const expected = [
      { about: `README screenshot ${overview!.preview.digest}`, timings: [{ name: "capture", ms: expect.any(Number) }], costs: [{ name: "capture", usd: 0, estimated: true }] },
      { about: `README screenshot ${other}`, timings: [], costs: [] },
    ];
    const recorded = acceptedShots(node.services.runtime.db, draftTask);
    expect(recorded).toEqual(expected);
    expect(recorded[0]!.timings[0]!.ms).toBeGreaterThanOrEqual(0);
    // A digest, a time and a cost. Never where the page or the project is, and never the picture.
    const rows = allRows<{ document: string }>(node.services.runtime.db, "SELECT document FROM events WHERE kind LIKE 'screenshot.%'");
    expect(rows).toHaveLength(4);
    for (const { document } of rows) for (const secret of [path, "example.com", "base64"]) expect(document).not.toContain(secret);
  });
});

describe("a dashboard that needs the person's own sign-in", () => {
  beforeEach(() => {
    vi.stubEnv("DISPLAY", "");
    vi.stubEnv("WAYLAND_DISPLAY", "");
    project("Multix", "example/multix", "https://multix.example.com");
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("waits with its reason and the two ways on, and is never counted as captured", async () => {
    const { id, card, shot } = await waitingShot();
    expect(card.websiteShots).toHaveLength(2);
    expect(shot).toMatchObject({
      target: "dashboard", reason: "own-sign-in", headless: process.platform === "linux", ways: ["desktop-capture", "operator-handback"],
    });
    expect(card.summary).toContain("bấm “Thêm ảnh dashboard” trong bản xem trước");
    expect(card.summary).toContain("Bỏ qua bước này thì các ảnh kia vẫn dùng được");
    // No terminal beside this node was set up to review it, so none is offered, and its flags are nobody's business here.
    expect(card.summary).not.toMatch(/dòng lệnh|--/u);
    expect(card.changes.map(({ target }) => target)).toEqual(["https://multix.example.com", "https://multix.example.com/guides/first-steps"]);
    // The public half went on. Nothing private was opened, and only the one card stands in the conversation.
    expect(site.opened).toEqual(["https://multix.example.com/", "https://multix.example.com/guides/first-steps"]);
    expect(await cards(id)).toHaveLength(1);

    // Asking for the website alone leaves nothing waiting.
    const plain = await conversation();
    await say(plain, "Take screenshots of the Multix website for the README.");
    await settle();
    expect((await cardOf(plain, tasks().at(-1)!)).protectedShot).toBeUndefined();
  });

  it("keeps the asked order, and a retake keeps the other pictures and the dashboard's place", async () => {
    const id = await conversation();
    await say(id, "Chụp trang hướng dẫn, dashboard và trang chủ của Multix rồi đưa vào README");
    await settle();
    const first = await cardOf(id, tasks().at(-1)!);
    expect(first.websiteShots!.map(({ slot }) => slot)).toEqual(["section", "overview"]);
    expect(first.protectedShot).toMatchObject({ target: "dashboard", position: 1 });
    expect(first.selectionOf).toBeUndefined();

    const [guide, home] = first.websiteShots!;
    const review = (card: typeof first, shots: unknown[]) => ({
      version: 1, taskId: card.taskId, cardId: card.cardId, conversationId: id, revision: "shown", shots,
    });
    const picture = ({ slot, preview }: NonNullable<typeof guide>) => ({ slot, digest: preview.digest });
    const shown = [picture(guide!), { slot: "dashboard" }, picture(home!)];
    const ask = (text: string, websiteReview: unknown) =>
      browser.request("POST", `/conversations/${id}/messages`, { text, websiteReview }, composer);
    // The person's own picture is not one Clark can take again, and a number that is not there is said to be missing.
    expect((await ask("chụp lại ảnh 2", review(first, shown))).text).toContain("Ảnh 2 là dashboard, chỉ bạn mới chụp được");
    expect((await ask("chụp lại ảnh số 4", review(first, shown))).text).toContain("Không có ảnh số 4: bộ này có 3 ảnh");
    expect(tasks()).toHaveLength(1);

    expect((await ask("chụp lại ảnh cuối", review(first, shown))).text).toContain("Tôi đang chụp lại ảnh 3. Các ảnh khác giữ nguyên.");
    await settle();
    const second = await cardOf(id, tasks().at(-1)!);
    expect(second.taskId).not.toBe(first.taskId);
    expect(second.websiteShots!.map(({ slot }) => slot)).toEqual(["section", "overview"]);
    expect(second.websiteShots![0]!.preview.digest).toBe(guide!.preview.digest);
    expect(second).toMatchObject({ selectionOf: first.taskId, readmeProject: "Multix", protectedShot: { shotId: first.protectedShot!.shotId, position: 1 } });

    // One picture is a selection too, and a retake of a retake still belongs to the first request.
    const alone = [picture(second.websiteShots![1]!)];
    expect((await ask("chụp lại ảnh 1", review(second, alone))).text).toContain("Tôi đang chụp lại ảnh 1.");
    await settle();
    const third = await cardOf(id, tasks().at(-1)!);
    expect(third.websiteShots).toBeUndefined();
    expect(third.websitePreview).toBeDefined();
    expect(third).toMatchObject({ selectionOf: first.taskId, changes: [{ target: "https://multix.example.com" }] });
    expect(third.summary).toContain("Tôi đã chụp lại ảnh 1, nhưng ảnh mới giống hệt ảnh trước.");
  });

  it("takes the guide again when it is the only picture left, and still calls it the guide", async () => {
    const id = await conversation();
    await say(id, "Chụp trang chủ, trang giá và dashboard của Multix rồi đưa vào README");
    await settle();
    const first = await cardOf(id, tasks().at(-1)!);
    expect(first.websiteShots!.map(({ slot }) => slot)).toEqual(["overview", "section"]);
    expect(first).toMatchObject({ sectionPage: "pricing", protectedShot: { position: 2 } });
    const pricing = first.websiteShots![1]!;
    const websiteReview = { version: 1, taskId: first.taskId, cardId: first.cardId, conversationId: id, revision: "shown",
      shots: [{ slot: "section", digest: pricing.preview.digest }] };
    const answer = await browser.request("POST", `/conversations/${id}/messages`, { text: "chụp lại ảnh 1", websiteReview }, composer);
    expect(answer.text).toContain("Tôi đang chụp lại ảnh 1.");
    await settle();
    const second = await cardOf(id, tasks().at(-1)!);
    expect(second.websitePreview).toBeUndefined();
    expect(second.websiteShots!.map(({ slot }) => slot)).toEqual(["section"]);
    expect(second).toMatchObject({ goal: "Website · Multix", sectionPage: "pricing", protectedShot: { position: 1 } });
  });

  it("takes a picture of the person's screen only for the shot it was captured for", async () => {
    const first = await waitingShot();
    const second = await waitingShot();
    const send = (taskId: string, conversationId: string, shotId: string, picture: ReturnType<typeof captured>, surface = "composer") =>
      browser.request("POST", `/tasks/${taskId}/desktop-shot`, { version: 1, conversationId, shotId, ...picture }, { headers: { [COMPOSER_SURFACE_HEADER]: surface } });
    const { id, taskId, shot } = first;
    const good = captured(shot.shotId);
    const other = captured(shot.shotId, png(77, 0, 64));
    for (const [why, picture, status, code] of [
      ["taken for nothing in particular", captured(undefined), 409, "SHOT_MISMATCH"],
      ["taken for another shot", captured(second.shot.shotId), 409, "SHOT_MISMATCH"],
      ["not allowed to leave the desktop", captured(shot.shotId, undefined, { allowedOperations: ["preview"] }), 403, "CAPTURE_NOT_ALLOWED"],
      ["expired", captured(shot.shotId, undefined, { handle: "dc_" + "0".repeat(32) }, 0), 410, "CAPTURE_EXPIRED"],
      ["other bytes than it says", { ...good, contentBase64: other.contentBase64 }, 409, "CAPTURE_CHANGED"],
      ["an empty screen", captured(shot.shotId, blank()), 422, "CAPTURE_REFUSED"],
      ["the homepage again", captured(shot.shotId, png(("https://multix.example.com".length * 7) % 200 + 13, 0, 64)), 422, "CAPTURE_REFUSED"],
    ] as const) {
      const answer = await send(taskId, id, shot.shotId, picture);
      expect([why, answer.status, answer.json()["code"]]).toEqual([why, status, code]);
    }
    // The other task's shot does not open with this one's name, and a program cannot say what the person captured.
    expect((await send(second.taskId, second.id, shot.shotId, good)).status).toBe(410);
    for (const surface of MACHINE_SURFACES) expect((await send(taskId, id, shot.shotId, good, surface)).json()["code"]).toBe("PERSON_ONLY");
    expect(await cards(id)).toHaveLength(1);

    const accepted = await send(taskId, id, shot.shotId, good);
    expect(accepted.status, accepted.text).toBe(200);
    const card = taskSummaryCardSchema.parse(accepted.json()["card"]);
    expect(card).toMatchObject({ goal: "Dashboard · Multix", changes: [{ target: "dashboard", kind: "read" }], websitePreview: { digest: good.ref.region!.digest } });
    expect(card.websitePreview!.expiresAt).toBe(first.card.websiteShots![0]!.preview.expiresAt);
    const picture = await browser.request("POST", `/tasks/${taskId}/website-preview`, card.websitePreview);
    expect([picture.status, picture.headers["content-type"], picture.headers["content-length"]]).toEqual([200, "image/png", String(good.ref.sizeBytes)]);
    // An answer that got lost is asked for again: the same card, no second picture and no second message.
    expect((await send(taskId, id, shot.shotId, good)).json()["card"]).toEqual(accepted.json()["card"]);
    expect((await send(taskId, id, shot.shotId, other)).json()["code"]).toBe("SHOT_TAKEN");
    expect(await cards(id)).toHaveLength(2);
    // The desktop's clock is not this node's, so how long the capture took is not made up from the two.
    recordShotsAccepted(node.services.conductor, { conversationId: id, taskId }, [good.ref.region!.digest]);
    expect(acceptedShots(node.services.runtime.db, taskId)).toEqual([
      { about: `README screenshot ${good.ref.region!.digest}`, timings: [], costs: [{ name: "capture", usd: 0, estimated: true }] },
    ]);
    // Nothing was stored or attached by itself.
    expect(allRows(node.services.runtime.db, "SELECT attachment_id FROM attachments")).toEqual([]);
  });

  it("counts the age of a picture on its own clock, however far the desktop's is from it", async () => {
    const { id, taskId, shot } = await waitingShot();
    const { conductor } = node.services;
    const send = (picture: ReturnType<typeof captured>) =>
      browser.request("POST", `/tasks/${taskId}/desktop-shot`, { version: 1, conversationId: id, shotId: shot.shotId, ...picture }, composer);
    const clock = (minutes: number): string => new Date(Date.parse(conductor.now()) + minutes * 60_000).toISOString();
    // A desktop that is ahead says this was only just taken, and that nothing of its time is left.
    expect((await send(captured(shot.shotId, undefined, { handle: "dc_" + "0".repeat(32), observedAt: clock(20) }, 0))).json()["code"]).toBe("CAPTURE_EXPIRED");

    // Sent again later, the same picture has the time it had when it first came, not that time over again.
    const blankOne = captured(shot.shotId, blank(), {}, 60_000);
    expect((await send(blankOne)).json()["code"]).toBe("CAPTURE_REFUSED");
    const now = conductor.now;
    vi.spyOn(conductor, "now").mockImplementation(() => new Date(Date.parse(now()) + 61_000).toISOString() as never);
    expect((await send(blankOne)).json()["code"]).toBe("CAPTURE_EXPIRED");

    // One that is behind says a fresh picture is long past.
    const fresh = await send(captured(shot.shotId, undefined, { observedAt: clock(-20) }, 9 * 60_000));
    expect(fresh.status, fresh.text).toBe(200);
    // A minute old where it was taken, and not the twenty between the clocks.
    expect(taskSummaryCardSchema.parse(fresh.json()["card"]).durationMs).toBeLessThan(2 * 60_000);
  });

  it("refuses the picture once the person takes the capture permission back", async () => {
    const { id, taskId, shot } = await waitingShot();
    const { conductor, runtime } = node.services;
    writeRegisteredPreference(conductor, {
      principalId: runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "media-capture", decision: "deny" }] },
    });
    const answer = await browser.request("POST", `/tasks/${taskId}/desktop-shot`, { version: 1, conversationId: id, shotId: shot.shotId, ...captured(shot.shotId) }, composer);
    expect([answer.status, answer.json()["code"]]).toEqual([410, "SHOT_NOT_WAITING"]);
    expect(await cards(id)).toHaveLength(1);
  });

  /** The words Clark itself put in a conversation, without its cards. */
  const said = async (id: string) => ((await browser.request("GET", `/conversations/${id}/timeline?window=latest`)).json() as { messages: { blocks: MessageBlock[] }[] })
    .messages.flatMap(({ blocks }) => blocks).flatMap((block) => (block.type === "text" ? [block.content] : []));
  const desktopShot = (taskId: string, id: string, shotId: string) =>
    browser.request("POST", `/tasks/${taskId}/desktop-shot`, { version: 1, conversationId: id, shotId, ...captured(shotId) }, composer);
  const masked = png(99, 0, 64);
  const shared = { bytes: masked, digest: "sha256:" + createHash("sha256").update(masked).digest("hex"), width: 64, height: 64, maskCount: 1 };

  for (const first of ["desktop", "terminal"] as const) it(`keeps the first picture when both ways deliver one, and tells the second: ${first} first`, async () => {
    const tty = [process.stdin, process.stdout].map((stream) => [stream, Object.getOwnPropertyDescriptor(stream, "isTTY")] as const);
    for (const [stream] of tty) Object.defineProperty(stream, "isTTY", { value: true, configurable: true });
    const { db } = node.services.runtime;
    terminal.answer = undefined;
    try {
      const file = join(dir, "review.json");
      writeFileSync(file, JSON.stringify({
        projectDirectory: join(dir, "projects", "Multix"), repository: "example/multix",
        signInUrl: "http://127.0.0.1:8123/login", documentUrl: "http://127.0.0.1:8123/reports", accountSelector: "header strong", signedOutSelector: "form",
      }));
      expect(await configureDashboardReview(db, file)).toBeDefined();
      const { id, taskId, shot } = await waitingShot();
      await vi.waitFor(() => { expect(terminal.answer).toBeDefined(); });
      if (first === "desktop") {
        const accepted = await desktopShot(taskId, id, shot.shotId);
        expect(accepted.status, accepted.text).toBe(200);
        terminal.answer!(shared);
        await vi.waitFor(async () => { expect((await said(id)).join("\n")).toContain("lần chụp này đã có ảnh bạn chụp từ màn hình"); });
      } else {
        terminal.answer!(shared);
        await vi.waitFor(async () => { expect(await cards(id)).toHaveLength(2); });
        const refused = await desktopShot(taskId, id, shot.shotId);
        expect([refused.status, refused.json()["code"]]).toEqual([409, "SHOT_TAKEN"]);
      }
      // The public pictures and the one that came first.
      const kept = await cards(id);
      expect(kept).toHaveLength(2);
      const card = kept.map((block) => taskSummaryCardSchema.parse(block)).find(({ goal }) => goal === "Dashboard · Multix");
      expect(card?.websitePreview?.digest).toBe(first === "desktop" ? captured(shot.shotId).ref.region!.digest : shared.digest);
    } finally {
      stopDashboardReview(db, true);
      for (const [stream, was] of tty) {
        if (was) Object.defineProperty(stream, "isTTY", was);
        else delete (stream as { isTTY?: boolean }).isTTY;
      }
    }
  });
});
