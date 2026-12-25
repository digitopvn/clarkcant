import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_EXECUTION_POLICY_CONFIG, type AttachmentRef } from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, writeRegisteredPreference } from "@clarkcant/core";
import { managedWorktreePath } from "@clarkcant/project-work";
import { allRows, appendMessage, createConversation, getTask, nextMessageSequence } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { indexDirectoryPath, type ProjectFinderDeps } from "../src/project-finder.ts";
import { readmeImagesTurn } from "../src/readme-images-turn.ts";
import { previewReadmeDraft, readmeTaskCard, undoReadmeDraft } from "../src/readme-review.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createTaskDispatcher, type TaskDispatcher } from "../src/task-dispatch.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import { png, storeSelectionFile } from "./fixtures/selected-images.ts";

/**
 * Asking for the same README pictures again: after a stop, after an answer that never arrived, or after the first draft
 * was already merged. What the person accepted is found by its attachment and its digest, never copied or taken anew.
 */
const { it, settled } = trackedTests(90_000);
const conversationId = "conv_rerun";
const original = "# Harbor\n\nTide tables.\n\n## Usage\n\nRead the table.\n";
let dir: string;
let repo: string;
let projectId: string;
let services: NodeServices;
let dispatcher: TaskDispatcher;
let messages = 0;

function git(...args: string[]) {
  return execFileSync("git", args, {
    cwd: repo, windowsHide: true, encoding: "utf8",
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();
}
const commit = (message: string) => {
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", message);
};

function startDispatcher() {
  const { conductor, runtime } = services;
  const worktreesDir = join(runtime.dataDir, "worktrees");
  dispatcher = createTaskDispatcher({
    conductor, ownedRoots: services.projects.roots, worktreesDir: () => worktreesDir, ...taskDispatchReports(services),
    projectRoots: services.projects.roots, ownerPrincipalId: () => runtime.identity.ownerPrincipalId,
    readmeImages: { dataDir: runtime.dataDir, projects: services.projects },
  });
  services.taskDispatch = dispatcher;
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-rerun-")));
  messages = 0;
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "Rerun test" });
  const { conductor, runtime } = services;
  const roots = [join(dir, "projects")];
  const projects: ProjectFinderDeps = { ...conductor, roots: () => roots, home: () => dir, ignore: () => [] };
  services.projects = projects;
  repo = join(dir, "projects", "Harbor");
  mkdirSync(repo, { recursive: true });
  git("init", "--initial-branch=main");
  writeFileSync(join(repo, "README.md"), original);
  commit("initial");
  const indexed = indexDirectoryPath(projects, repo);
  if (!indexed.ok) throw new Error(indexed.message);
  ({ projectId } = indexed);
  const stored = writeRegisteredPreference(conductor, {
    principalId: runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
    value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "execute" }] },
  });
  if (!stored.ok) throw new Error(stored.message);
  createConversation(runtime.db, { conversationId, homeNodeId: runtime.identity.nodeId, at: conductor.now() });
  startDispatcher();
});

afterEach(async () => {
  await settled();
  try {
    dispatcher.close();
    dispatcher.stopAll();
    expect(await dispatcher.drain(30_000)).toBe(true);
  } finally {
    services.runtime.close();
    await removeTestDirectory(dir);
  }
}, 45_000);

function shot(name: string, shade: number, filename?: string) {
  const { db, dataDir, identity } = services.runtime;
  const bytes = png(shade);
  return { bytes, ref: storeSelectionFile({ db, dataDir, principalId: identity.ownerPrincipalId, conversationId }, name, bytes, "png", filename) };
}

/** The whole direct turn, as the composer sends it: one accepted message with these pictures. */
async function ask(refs: readonly AttachmentRef[], text = "Add these images to the Harbor README.") {
  const { db, identity: { nodeId, ownerPrincipalId } } = services.runtime;
  const messageId = `msg_rerun_${String(++messages)}`;
  appendMessage(db, {
    conversationId, messageId, authorNodeId: nodeId, authorPrincipalId: ownerPrincipalId, role: "user",
    surface: "composer", origin: "person", delivery: "accepted", createdAt: services.conductor.now(),
    blocks: [{ type: "text", content: text, format: "plain", streaming: false }, ...refs.map((attachment) => ({ type: "attachment" as const, attachment }))],
  } as never, nextMessageSequence(db, conversationId));
  const record = allRows<{ document: string }>(db, "SELECT document FROM messages WHERE message_id = ?", messageId)[0]!;
  const turn = readmeImagesTurn(services, ownerPrincipalId, text, refs);
  return await turn.resolveAccepted!(JSON.parse(record.document) as never) as { text: string; taskId?: string };
}
const settle = async () => expect(await dispatcher.drain(60_000)).toBe(true);
const draftOf = (taskId: string) => {
  const root = managedWorktreePath(join(services.runtime.dataDir, "worktrees"), taskId, repo);
  return { root, readme: readFileSync(join(root, "README.md"), "utf8") };
};
const headings = (readme: string) => readme.match(/^## (?:Demo|Screenshots)$/gm) ?? [];
const originOf = (taskId: string) => (getTask(services.runtime.db, taskId)!.origin as { readmeImages: { count: number; readmes: unknown[] } }).readmeImages;
const pictures = (readme: string) => [...readme.matchAll(/!\[([^\]]+)\]\(([^)]+)\)/g)].map(([, alt, path]) => ({ alt: alt!, path: path! }));
const checkouts = () => git("worktree", "list", "--porcelain").match(/^worktree /gm)!.length;
const readmeTasks = () => allRows<{ task_id: string }>(services.runtime.db, "SELECT task_id FROM tasks").length;

describe("asking for the same README images again", () => {
  it("continues after a stop with the images already accepted, and leaves the README edits made meanwhile", async () => {
    const shots = [shot("home", 40), shot("guide", 90)];
    const refs = shots.map(({ ref }) => ref);
    const first = await ask(refs);
    // The node stops before the draft is written. Nothing of it may be left behind or counted.
    dispatcher.stopAll();
    await settle();
    expect(getTask(services.runtime.db, first.taskId!)?.state).not.toBe("succeeded");
    dispatcher.close();
    startDispatcher();
    writeFileSync(join(repo, "README.md"), original.replace("Tide tables.", "Tide tables for three ports."));
    commit("an unrelated edit");

    const second = await ask(refs);
    expect(second.taskId).toBeDefined();
    expect(second.taskId).not.toBe(first.taskId);
    await settle();
    expect(getTask(services.runtime.db, second.taskId!)?.state).toBe("succeeded");
    const { root, readme } = draftOf(second.taskId!);
    expect(headings(readme)).toHaveLength(1);
    expect(readme).toContain("Tide tables for three ports.");
    expect(readme).toContain("## Usage\n\nRead the table.");
    expect(pictures(readme).map(({ path }) => readFileSync(join(root, path)))).toEqual(shots.map(({ bytes }) => bytes));
    // The very same stored files: nothing was uploaded or captured a second time.
    expect(allRows(services.runtime.db, "SELECT attachment_id FROM attachments")).toHaveLength(2);
  });

  it("adds only the missing image to the one section, and Undo takes back only that one", async () => {
    const [home, guide, detail] = [shot("home", 40), shot("guide", 90), shot("detail", 140)];
    const first = await ask([home.ref, guide.ref]);
    await settle();
    // The person merges the draft, renames the section and rewords a description.
    const draft = draftOf(first.taskId!);
    for (const { path } of pictures(draft.readme)) {
      mkdirSync(join(repo, path, ".."), { recursive: true });
      writeFileSync(join(repo, path), readFileSync(join(draft.root, path)));
    }
    const merged = draft.readme.replace("## Screenshots", "## Demo").replace("![Home]", "![The tide table at noon]");
    writeFileSync(join(repo, "README.md"), merged);
    commit("add the screenshots");

    const second = await ask([home.ref, guide.ref, detail.ref]);
    expect(second.text).toContain("2 ảnh đã chọn có sẵn trong README");
    await settle();
    const task = getTask(services.runtime.db, second.taskId!)!;
    expect(task.state).toBe("succeeded");
    expect(originOf(task.taskId)).toMatchObject({ count: 3, readmes: [{ file: "README.md", present: [home.ref.sha256, guide.ref.sha256] }] });
    const { root, readme } = draftOf(task.taskId);
    expect(headings(readme)).toEqual(["## Demo"]);
    expect(readme.replace(/!\[Detail\]\([^)]+\)\n\n/, "")).toBe(merged);
    // After the ones that are there, as the person has already put those in an order.
    expect(pictures(readme).map(({ alt }) => alt)).toEqual(["The tide table at noon", "Guide", "Detail"]);

    const card = readmeTaskCard(services, task.taskId, conversationId)!;
    expect(card.summary).toContain("Đã thêm 1 ảnh");
    expect(card.summary).toContain("2 ảnh đã chọn có sẵn");
    const preview = await previewReadmeDraft(services, task.taskId, card.readmeReview!);
    expect(preview).toMatchObject({ status: "current", images: [{ alt: "Detail", attachmentId: detail.ref.attachmentId, sha256: detail.ref.sha256 }] });
    expect(await undoReadmeDraft(services, task.taskId, card.readmeReview!)).toMatchObject({ status: "undoing" });
    await settle();
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe(merged);
    for (const { path } of pictures(merged)) expect(readFileSync(join(root, path)).length).toBeGreaterThan(0);
  });

  it("puts a newer picture of a page where the earlier one was, and Undo brings that one back", async () => {
    const old = shot("first-look", 40, "website-homepage.png");
    const first = await ask([old.ref]);
    await settle();
    const draft = draftOf(first.taskId!);
    const [earlier] = pictures(draft.readme);
    mkdirSync(join(repo, earlier!.path, ".."), { recursive: true });
    writeFileSync(join(repo, earlier!.path), old.bytes);
    writeFileSync(join(repo, "README.md"), draft.readme);
    commit("add the screenshot");

    const fresh = shot("second-look", 90, "website-homepage.png");
    const second = await ask([fresh.ref]);
    await settle();
    expect(getTask(services.runtime.db, second.taskId!)?.state).toBe("succeeded");
    const { root, readme } = draftOf(second.taskId!);
    const [newer, ...others] = pictures(readme);
    expect(others).toEqual([]);
    expect(newer!.path).not.toBe(earlier!.path);
    expect(readme).toBe(draft.readme.replace(earlier!.path, newer!.path));
    expect(readFileSync(join(root, newer!.path))).toEqual(fresh.bytes);
    expect(readFileSync(join(root, earlier!.path))).toEqual(old.bytes);

    const card = readmeTaskCard(services, second.taskId!, conversationId)!;
    const preview = await previewReadmeDraft(services, second.taskId!, card.readmeReview!);
    expect(preview).toMatchObject({ status: "current", images: [{ path: newer!.path, sha256: fresh.ref.sha256 }] });
    expect(await undoReadmeDraft(services, second.taskId!, card.readmeReview!)).toMatchObject({ status: "undoing" });
    await settle();
    expect(readFileSync(join(root, "README.md"), "utf8")).toBe(draft.readme);
  });

  it("starts nothing when the README already shows every image", async () => {
    const home = shot("home", 40);
    const path = `docs/harbor-${home.ref.sha256.slice(7, 19)}.png`;
    mkdirSync(join(repo, "docs"));
    writeFileSync(join(repo, path), home.bytes);
    writeFileSync(join(repo, "README.md"), `${original}\n## Demo\n\n![Harbor](${path})\n`);
    commit("a picture added by hand");
    const answer = await ask([home.ref]);
    expect(answer).toEqual({ text: "README của Harbor đã có ảnh này. Không cần thêm gì." });
    expect(readmeTasks()).toBe(0);
    expect(checkouts()).toBe(1);
  });

  it("knows an image by its content when its file was renamed or added by hand", async () => {
    const [home, guide] = [shot("home", 40), shot("guide", 90)];
    mkdirSync(join(repo, "docs/demo"), { recursive: true });
    writeFileSync(join(repo, "docs/demo/overview.png"), home.bytes);
    writeFileSync(join(repo, "README.md"), `${original}\n## Demo\n\n![Harbor](docs/demo/overview.png)\n`);
    commit("a picture under a name of its own");
    expect(await ask([home.ref])).toEqual({ text: "README của Harbor đã có ảnh này. Không cần thêm gì." });

    const answer = await ask([home.ref, guide.ref]);
    await settle();
    expect(getTask(services.runtime.db, answer.taskId!)?.state).toBe("succeeded");
    expect(originOf(answer.taskId!).readmes).toMatchObject([{ present: [home.ref.sha256] }]);
    const { root, readme } = draftOf(answer.taskId!);
    expect(pictures(readme).map(({ path }) => readFileSync(join(root, path)))).toEqual([home.bytes, guide.bytes]);
  });

  it("adds the missing image beside the others also when the person gave their section a name of its own", async () => {
    const [home, guide] = [shot("home", 40), shot("guide", 90)];
    const first = await ask([home.ref]);
    await settle();
    const draft = draftOf(first.taskId!);
    const { path } = pictures(draft.readme)[0]!;
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), home.bytes);
    const merged = draft.readme.replace("## Screenshots", "## Xem thử Harbor");
    writeFileSync(join(repo, "README.md"), merged);
    commit("a name of its own");

    const second = await ask([home.ref, guide.ref]);
    await settle();
    expect(getTask(services.runtime.db, second.taskId!)?.state).toBe("succeeded");
    const { readme } = draftOf(second.taskId!);
    expect(readme.match(/^## .*$/gm)).toEqual(merged.match(/^## .*$/gm));
    expect(readme.replace(/!\[Guide\]\([^)]+\)\n\n/, "")).toBe(merged);
    const card = readmeTaskCard(services, second.taskId!, conversationId)!;
    expect(await previewReadmeDraft(services, second.taskId!, card.readmeReview!)).toMatchObject({ status: "current", images: [{ alt: "Guide" }] });
    expect(await undoReadmeDraft(services, second.taskId!, card.readmeReview!)).toMatchObject({ status: "undoing" });
    await settle();
    expect(draftOf(second.taskId!).readme).toBe(merged);
  });

  it("points at a draft still being made instead of starting it a second time", async () => {
    const refs = [shot("home", 40).ref, shot("guide", 90).ref];
    const first = await ask(refs);
    const again = await ask(refs);
    expect(first.taskId).toBeDefined();
    expect(again.taskId).toBeUndefined();
    await settle();
    expect(readmeTasks()).toBe(1);
    expect(checkouts()).toBe(2);
  });

  it("does not take a file for the image because its name says so", async () => {
    const home = shot("home", 40);
    const id = home.ref.sha256.slice(7, 19);
    writeFileSync(join(repo, `harbor-${id}.png`), png(200));
    writeFileSync(join(repo, "README.md"), `${original}\n## Demo\n\n![Harbor](harbor-${id}.png)\n`);
    commit("another picture under that name");
    const answer = await ask([home.ref]);
    await settle();
    const { root, readme } = draftOf(answer.taskId!);
    expect(headings(readme)).toHaveLength(1);
    expect(pictures(readme).map(({ path }) => readFileSync(join(root, path)))).toEqual([png(200), home.bytes]);
  });

  it("finds the finished draft instead of making a second one, until it is undone", async () => {
    const refs = [shot("home", 40).ref, shot("guide", 90).ref];
    const first = await ask(refs);
    await settle();
    const again = await ask(refs);
    expect(again.taskId).toBeUndefined();
    expect(again.text).toContain("Đã có bản nháp README của Harbor");
    expect(checkouts()).toBe(2);
    // Another order is another request.
    const reversed = await ask(refs.toReversed());
    expect(reversed.taskId).toBeDefined();
    await settle();

    const card = readmeTaskCard(services, first.taskId!, conversationId)!;
    expect(await undoReadmeDraft(services, first.taskId!, card.readmeReview!)).toMatchObject({ status: "undoing" });
    await settle();
    const third = await ask(refs);
    expect(third.taskId).toBeDefined();
    await settle();
    expect(headings(draftOf(third.taskId!).readme)).toHaveLength(1);
    expect(readFileSync(join(repo, "README.md"), "utf8")).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
    expect(projectId).not.toBe("");
  });
});
