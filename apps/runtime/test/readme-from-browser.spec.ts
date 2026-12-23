import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMPOSER_SURFACE_HEADER, DEFAULT_EXECUTION_POLICY_CONFIG, digestSchema, MACHINE_SURFACES, taskSummaryCardSchema,
  type MessageBlock,
} from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, writeRegisteredPreference } from "@clarkcant/core";
import { managedWorktreePath } from "@clarkcant/project-work";
import { allRows, getTask } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { indexDirectoryPath, type ProjectFinderDeps } from "../src/project-finder.ts";
import type { WebsiteCaptureHost } from "../src/project-website.ts";
import { createTaskDispatcher, type TaskDispatcher } from "../src/task-dispatch.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import { png } from "./fixtures/selected-images.ts";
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
