import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect } from "vitest";

import type { Instant } from "@clarkcant/contracts";
import { applyTaskEvent, createTask } from "@clarkcant/core";
import { ensureManagedWorktree, managedBranchFor, managedWorktreePath } from "@clarkcant/project-work";
import { allRows, appendMessage, createConversation, listNotifications, messagesSince, nextMessageSequence } from "@clarkcant/storage";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { indexDirectoryPath } from "../src/project-finder.ts";
import { createReadmeImagesTool, readmeTaskId } from "../src/readme-images-tool.ts";
import { draftLocationMessageId } from "../src/readme-review.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createTaskDispatcher } from "../src/task-dispatch.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import { sweepTaskWorktrees } from "../src/worktree-sweep.ts";
import { png, storeSelectionFile } from "./fixtures/selected-images.ts";

/**
 * What a node that stopped mid-task left in its worktree folder, tidied on the next boot.
 *
 * Against real git: whether a worktree is clean, and whether removing it leaves the branch, is git's answer.
 */

const AT = "2026-09-29T09:00:00.000Z" as Instant;
const CONVERSATION_ID = "conv_sweep";

/**
 * Each test spawns git dozens of times: repositories, worktrees, and a sweep that asks git about each of them. A spawn
 * takes about 40 ms alone, but 150 to 350 ms (p99 near 2 s) while the full suite runs on a loaded Windows machine, and a
 * test that takes 3 s alone took up to 21 s there. The budget is that worst case with room to spare.
 */
const { it, settled } = trackedTests(60_000);

let dir: string;
let services: NodeServices;
let repo: string;

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function taskIn(state: "open" | "cancelled"): string {
  const task = createTask(services.conductor, {
    conversationId: CONVERSATION_ID as never,
    goal: "change the repository",
    principal: { principalId: services.runtime.identity.ownerPrincipalId, kind: "user", nodeId: services.runtime.identity.nodeId as never },
  });
  if (state === "cancelled") {
    applyTaskEvent(services.conductor, task.taskId, "cancel.requested");
    applyTaskEvent(services.conductor, task.taskId, "cancel.confirmed");
  }
  return task.taskId;
}

async function worktreeFor(taskId: string, repoPath = repo): Promise<{ path: string; branch: string }> {
  const made = await ensureManagedWorktree({ repoPath, worktreesDir: join(dir, "worktrees"), taskId });
  if (!made.ok) throw new Error(made.message);
  return made.worktree;
}

function makeRepo(path: string): string {
  execFileSync("git", ["init", "--initial-branch=main", path], { stdio: "ignore" });
  git(path, ["config", "user.email", "test@example.invalid"]);
  git(path, ["config", "user.name", "Test"]);
  git(path, ["config", "core.autocrlf", "false"]);
  writeFileSync(join(path, "readme.txt"), "original\n", "utf8");
  git(path, ["add", "."]);
  git(path, ["commit", "-m", "initial"]);
  return path;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-sweep-"));
  services = bootNodeServices({ dataDir: dir, label: "sweep node" });
  createConversation(services.runtime.db, { conversationId: CONVERSATION_ID, homeNodeId: services.runtime.identity.nodeId, at: AT });
  repo = makeRepo(join(dir, "repo"));
});

afterEach(async () => {
  await settled();
  services.runtime.close();
  await removeTestDirectory(dir);
});

describe("the worktrees a stopped node left behind", () => {
  it("keeps the verified README and its location together after restart, without silencing another checkout", async () => {
    const { conductor, runtime: { db, identity: { nodeId, ownerPrincipalId: principalId } } } = services;
    const conversationId = CONVERSATION_ID;
    const messageId = "msg_image";
    const worktreesDir = join(dir, "worktrees");
    const projects = { ...conductor, roots: () => [dir], home: () => dir, ignore: () => [] };
    const original = "# Example\n\nA short guide.\n";
    writeFileSync(join(repo, "README.md"), original);
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-m", "add guide"]);
    expect(indexDirectoryPath(projects, repo).ok).toBe(true);
    const attachment = storeSelectionFile({ db, dataDir: dir, principalId, conversationId }, "overview", png(120));
    appendMessage(db, {
      messageId, conversationId, authorNodeId: nodeId, authorPrincipalId: principalId,
      role: "user", origin: "person", surface: "composer", delivery: "accepted", createdAt: conductor.now(),
      blocks: [
        { type: "text", format: "plain", content: "Add this image to the README for repo.", streaming: false },
        { type: "attachment", attachment },
      ],
    }, nextMessageSequence(db, conversationId));
    const dispatcher = createTaskDispatcher({
      conductor, ...taskDispatchReports(services), ownerPrincipalId: () => principalId,
      ownedRoots: projects.roots, projectRoots: projects.roots, worktreesDir: () => worktreesDir,
      readmeImages: { dataDir: dir, projects },
    });
    try {
      const tool = createReadmeImagesTool({
        tasks: conductor, projects, conversationId, principalId, userMessageId: () => messageId,
        origin: () => "person", signal: () => new AbortController().signal, dispatcher: () => dispatcher,
      });
      const reply = await tool.execute({ project: "repo" });
      expect(await dispatcher.drain(45_000), reply.text).toBe(true);
    } finally {
      dispatcher.close();
    }
    const taskId = readmeTaskId(nodeId, principalId, conversationId, messageId);
    const path = managedWorktreePath(worktreesDir, taskId, repo);
    const branch = managedBranchFor(taskId);
    services.runtime.close();
    services = bootNodeServices({ dataDir: dir, label: "sweep node" });
    const replies = () => messagesSince(services.runtime.db, conversationId, 0).filter((message) => message.role === "assistant");
    expect(replies()).toMatchObject([{
      messageId: draftLocationMessageId(taskId), blocks: [
        { type: "task-summary-card", owner: "host", taskId, outcome: "succeeded", evidence: "verified", readmeReview: { conversationId } },
        { type: "text", format: "plain", content: path, streaming: false },
        { type: "text", format: "plain", content: branch, streaming: false },
      ],
    }]);
    expect((await sweepTaskWorktrees(services, { worktreesDir })).kept).toEqual([{ taskId, path, branch }]);
    expect(replies()).toHaveLength(1);
    expect(readFileSync(join(repo, "README.md"), "utf8")).toBe(original);
    expect(git(repo, ["status", "--porcelain"])).toBe("");
    const other = await worktreeFor(taskId, makeRepo(join(dir, "other")));
    writeFileSync(join(other.path, "readme.txt"), "keep this work\n");
    await sweepTaskWorktrees(services, { worktreesDir });
    await sweepTaskWorktrees(services, { worktreesDir });
    expect(replies()).toHaveLength(2);
    expect(replies()[1]!.blocks).toMatchObject([{ type: "text", content: expect.stringContaining(other.path) }]);
  });

  it("removes a finished task's clean worktree and keeps its branch with what it committed", async () => {
    const taskId = taskIn("cancelled");
    const worktree = await worktreeFor(taskId);
    writeFileSync(join(worktree.path, "readme.txt"), "committed by the task\n", "utf8");
    git(worktree.path, ["commit", "-am", "task change"]);

    const sweep = await sweepTaskWorktrees(services, { worktreesDir: join(dir, "worktrees"), now: () => AT });

    expect(sweep).toEqual({ removed: [worktree.path], kept: [] });
    expect(existsSync(worktree.path)).toBe(false);
    expect(git(repo, ["show", `${worktree.branch}:readme.txt`])).toBe("committed by the task");
    expect(listNotifications(services.runtime.db, services.runtime.identity.ownerPrincipalId)).toEqual([]);
  });

  it("keeps a finished task's worktree holding uncommitted changes, and says where it is once", async () => {
    const taskId = taskIn("cancelled");
    const worktree = await worktreeFor(taskId);
    writeFileSync(join(worktree.path, "readme.txt"), "not committed\n", "utf8");

    const first = await sweepTaskWorktrees(services, { worktreesDir: join(dir, "worktrees"), now: () => AT });
    await sweepTaskWorktrees(services, { worktreesDir: join(dir, "worktrees"), now: () => AT });

    expect(first).toEqual({ removed: [], kept: [{ taskId, path: worktree.path, branch: worktree.branch }] });
    expect(readFileSync(join(worktree.path, "readme.txt"), "utf8")).toBe("not committed\n");
    const notices = listNotifications(services.runtime.db, services.runtime.identity.ownerPrincipalId);
    // Two boots, one pointer.
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ conversationId: CONVERSATION_ID, severity: "warning" });
    // Where it is, said in the task's conversation — once.
    const said = allRows<{ document: string }>(services.runtime.db, "SELECT document FROM messages WHERE conversation_id = ?", CONVERSATION_ID)
      .map((row) => row.document)
      .filter((document) => document.includes("để lại thay đổi chưa commit"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(JSON.stringify(worktree.path).slice(1, -1));
  });

  it("leaves the worktree of a task that is still open, and of one this node has never heard of", async () => {
    const open = await worktreeFor(taskIn("open"));
    const unknown = await worktreeFor("task_from_another_database");

    const sweep = await sweepTaskWorktrees(services, { worktreesDir: join(dir, "worktrees"), now: () => AT });

    expect(sweep).toEqual({ removed: [], kept: [] });
    expect(existsSync(open.path)).toBe(true);
    expect(existsSync(unknown.path)).toBe(true);
  });

  it("tidies each repository's worktree of a finished task, and says once where the kept ones are", async () => {
    const other = makeRepo(join(dir, "other"));
    const third = makeRepo(join(dir, "third"));
    const taskId = taskIn("cancelled");
    const clean = await worktreeFor(taskId);
    const dirtyA = await worktreeFor(taskId, other);
    const dirtyB = await worktreeFor(taskId, third);
    writeFileSync(join(dirtyA.path, "readme.txt"), "not committed\n", "utf8");
    writeFileSync(join(dirtyB.path, "readme.txt"), "not committed either\n", "utf8");

    const sweep = await sweepTaskWorktrees(services, { worktreesDir: join(dir, "worktrees"), now: () => AT });
    await sweepTaskWorktrees(services, { worktreesDir: join(dir, "worktrees"), now: () => AT });

    expect(sweep.removed).toEqual([clean.path]);
    expect(sweep.kept.map((kept) => kept.path).sort()).toEqual([dirtyA.path, dirtyB.path].sort());
    expect(existsSync(clean.path)).toBe(false);
    // The task's folder stays while it still holds what was kept.
    expect(existsSync(dirtyA.path) && existsSync(dirtyB.path)).toBe(true);
    expect(listNotifications(services.runtime.db, services.runtime.identity.ownerPrincipalId)).toHaveLength(1);
    const said = allRows<{ document: string }>(services.runtime.db, "SELECT document FROM messages WHERE conversation_id = ?", CONVERSATION_ID)
      .map((row) => row.document)
      .filter((document) => document.includes("để lại thay đổi chưa commit"));
    expect(said).toHaveLength(1);
    for (const path of [dirtyA.path, dirtyB.path]) expect(said[0]).toContain(JSON.stringify(path).slice(1, -1));
  });

  it("takes a finished task's folder away once every worktree in it is gone", async () => {
    const other = makeRepo(join(dir, "other"));
    const taskId = taskIn("cancelled");
    await worktreeFor(taskId);
    await worktreeFor(taskId, other);

    const sweep = await sweepTaskWorktrees(services, { worktreesDir: join(dir, "worktrees"), now: () => AT });

    expect(sweep.removed).toHaveLength(2);
    expect(existsSync(join(dir, "worktrees", taskId))).toBe(false);
    expect(listNotifications(services.runtime.db, services.runtime.identity.ownerPrincipalId)).toEqual([]);
  });

  it("does nothing on a node that has never made a worktree", async () => {
    expect(await sweepTaskWorktrees(services, { worktreesDir: join(dir, "worktrees") })).toEqual({ removed: [], kept: [] });
  });
});
