import { execFileSync } from "node:child_process";
import { chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMPOSER_SURFACE_HEADER, conversationIdSchema, DEFAULT_EXECUTION_POLICY_CONFIG, isPersonOnlyRoute, readmeGalleryResponseSchema, readmeReviewResponseSchema,
  readmeUndoResponseSchema, taskRecordSchema,
} from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, getCapability, setPreference, writeRegisteredPreference } from "@clarkcant/core";
import { CONTROLLED_CODE_TASK, managedBranchFor, managedWorktreePath } from "@clarkcant/project-work";
import {
  allRows, appendMessage, createConversation, effectsForTask, getProject, getTask, listAuditEvents, messagesSince, nextMessageSequence, oneRow,
  README_RECOVERY_PREFIX, upsertProject,
} from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { performEmergencyStop } from "../src/application/emergency-stop.ts";
import { stopTurnOnNode } from "../src/application/stop-turn.ts";
import { answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { recoverNodeTasks } from "../src/bootstrap/work-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { blobsDir } from "../src/blobs.ts";
import { indexDirectoryPath, type ProjectFinderDeps } from "../src/project-finder.ts";
import { projectOwnerText } from "../src/project-owner-text.ts";
import { createReadmeImagesTool, ownsReadmeProject, readmeTaskId } from "../src/readme-images-tool.ts";
import { readmeImagesTurn } from "../src/readme-images-turn.ts";
import { README_DRAFT_FAILURES } from "../src/readme-draft-failure.ts";
import { undoReadmeDraft } from "../src/readme-review.ts";
import { createNodeServer } from "../src/server.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createTaskDispatcher, decideTaskApprovalForNode, readTaskDiff, type TaskDispatcher } from "../src/task-dispatch.ts";
import { sweepTaskWorktrees } from "../src/worktree-sweep.ts";
import { hostText, ownerHostText } from "../src/host-text.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import { png, storeSelectionFile } from "./fixtures/selected-images.ts";

/**
 * While set, a draft is made the way the first ones were: its request names no places for the pictures, and a heading
 * with a mark in front does not count as the README's gallery.
 */
const earlierRule = vi.hoisted(() => ({ heading: "" }));
vi.mock("../../../packs/project-work/src/readme-placement.ts", async (load) => {
  const real = await load<typeof import("../../../packs/project-work/src/readme-placement.ts")>();
  return { planReadmeImages: ((before, ...rest) => {
    const { heading } = earlierRule;
    if (!heading) return real.planReadmeImages(before, ...rest);
    const plan = real.planReadmeImages(before.replace(heading, "## Pictures"), ...rest);
    return { ...plan, after: plan.after.replace("## Pictures", heading) };
  }) satisfies typeof real.planReadmeImages };
});
vi.mock("@clarkcant/core", async (load) => {
  const real = await load<typeof import("@clarkcant/core")>();
  return { ...real, createTask: ((deps, input) => {
    const { origin } = input;
    if (!earlierRule.heading || origin?.kind !== "interactive" || !origin.readmeImages) return real.createTask(deps, input);
    const { placement: _rules, pictures: _places, readmes: _files, ...readmeImages } = origin.readmeImages;
    return real.createTask(deps, { ...input, origin: { ...origin, readmeImages } });
  }) satisfies typeof real.createTask };
});

const { it, settled } = trackedTests(90_000);
const conversationId = "conv_atlas";
const messageId = "msg_gallery";
const original = "# Atlas\n\nA project guide.\n\n## Usage\n\nOpen the map.\n";
let dir: string;
let services: NodeServices;
let dispatcher: TaskDispatcher;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-draft-")));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "README test" });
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

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd, windowsHide: true, encoding: "utf8",
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    },
  }).trim();
}

function repository(projects: ProjectFinderDeps, name: string, root = join(dir, "projects")) {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  git(path, "init", "--initial-branch=main");
  writeFileSync(join(path, "README.md"), original);
  git(path, "add", "README.md");
  git(path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "initial");
  const indexed = indexDirectoryPath(projects, path);
  if (!indexed.ok) throw new Error(indexed.message);
  return { path, projectId: indexed.projectId, head: git(path, "rev-parse", "HEAD") };
}

function localWrite(decision: "execute" | "ask" | "deny") {
  const stored = writeRegisteredPreference(services.conductor, {
    principalId: services.runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
    value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision }] },
  });
  if (!stored.ok) throw new Error(stored.message);
}

function setupHost(decision: "execute" | "ask" | "deny" = "execute", leaseTtlMs?: number, roots = [join(dir, "projects")]) {
  const { conductor, runtime } = services;
  const { db, dataDir, identity: { nodeId, ownerPrincipalId: principalId } } = runtime;
  const projects: ProjectFinderDeps = {
    ...conductor, roots: () => roots, home: () => dir, ignore: () => [],
  };
  const worktreesDir = join(dataDir, "worktrees");
  const deps = { conductor, ownedRoots: projects.roots, worktreesDir: () => worktreesDir };
  dispatcher = createTaskDispatcher({
    ...deps, ...taskDispatchReports(services), projectRoots: projects.roots, ownerPrincipalId: () => principalId,
    ...(leaseTtlMs === undefined ? {} : { leaseTtlMs }),
    readmeImages: { dataDir, projects },
  });
  expect(getCapability(conductor, CONTROLLED_CODE_TASK.ref, nodeId)?.effectCategory).toBe("local-write");
  localWrite(decision);
  const atlas = repository(projects, "Atlas");
  createConversation(db, { conversationId, homeNodeId: nodeId, at: conductor.now() });
  const files = ["map", "overview", "detail", "zoom"].map((name, index) => {
    const bytes = png(40 + index * 50);
    return { bytes, ref: storeSelectionFile({ db, dataDir, principalId, conversationId }, name, bytes) };
  });
  // The displayed order differs from upload order and filename order.
  files.unshift(files.pop()!);
  services.projects = projects;
  services.taskDispatch = dispatcher;
  const tasks = () => allRows<{ task_id: string }>(db, "SELECT task_id FROM tasks WHERE conversation_id = ?", conversationId);
  return { atlas, files, tasks, deps, db, principalId, nodeId, dataDir, projects, worktreesDir };
}

function setup(decision: "execute" | "ask" | "deny" = "execute", text = "Thêm mấy ảnh này vào README của Atlas.", leaseTtlMs?: number) {
  const host = setupHost(decision, leaseTtlMs);
  const { files, tasks, db, principalId, nodeId, projects } = host;
  const { conductor } = services;
  appendMessage(db, {
    conversationId, messageId, authorNodeId: nodeId, authorPrincipalId: principalId, role: "user",
    surface: "voice", origin: "person", delivery: "accepted", createdAt: conductor.now(),
    blocks: [
      { type: "text", content: text, format: "plain", streaming: false },
      ...files.map(({ ref }) => ({ type: "attachment" as const, attachment: ref })),
    ],
  }, nextMessageSequence(db, conversationId));
  const tool = createReadmeImagesTool({
    tasks: conductor, projects, conversationId, principalId, origin: () => "person", userMessageId: () => messageId,
    signal: () => new AbortController().signal, dispatcher: () => dispatcher,
  });
  const run = async () => {
    const reply = await tool.execute({ project: "Atlas" });
    expect(await dispatcher.drain(60_000)).toBe(true);
    const rows = tasks();
    expect(rows, reply.text).toHaveLength(1);
    return taskRecordSchema.parse(getTask(db, rows[0]!.task_id));
  };
  return { ...host, tool, run };
}

const requestDraft = (text: string, attachmentIds: string[], surface = "composer", stream = false) => handleRequest({ services }, {
  method: "POST", path: `/conversations/${conversationId}/messages${stream ? "/stream" : ""}`, query: {},
  headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: surface },
  body: JSON.stringify({ text, attachmentIds }),
});

for (const surface of ["composer", "stream", "voice"]) {
  it(`starts a local README draft directly from the accepted ${surface} selection without a model`, async () => {
    const { files, db, tasks, principalId, nodeId, atlas, worktreesDir } = setupHost();
    const refs = files.map(({ ref }) => ref);
    const ids = refs.map((ref) => ref.attachmentId);
    const text = surface === "voice" ? "Thêm mấy ảnh này vào README của Atlas." : "Add these screenshots to the Atlas README.";
    if (surface === "stream") setPreference(services.conductor, {
      principalId, key: "experience.language", scope: "global", value: "en", source: "user",
    });
    const receipts: string[][] = [];
    const chunks: string[] = [];
    if (surface === "voice") {
      const spoken = await answerSpokenSentence(services, {
        conversationId: conversationIdSchema.parse(conversationId), text, at: services.conductor.now(), attachmentRefs: refs,
        onAttachmentsUsed: (accepted) => receipts.push(accepted), onText: (reply) => chunks.push(reply),
      });
      expect(receipts).toEqual([ids]);
      expect(chunks).toEqual([spoken.reply]);
      expect(spoken.reply).toContain("bản nháp README cho Atlas với 4 ảnh");
    } else {
      const sent = await requestDraft(text, ids, "composer", surface === "stream");
      if (surface === "stream") await sent.stream?.run((chunk) => chunks.push(chunk));
      else expect(sent.body).toMatchObject({ resolution: "task-dispatched" });
    }
    const [accepted] = messagesSince(db, conversationId, 0);
    const taskId = readmeTaskId(nodeId, principalId, conversationId, accepted!.messageId);
    expect(tasks()).toEqual([{ task_id: taskId }]);
    if (surface === "stream") {
      expect(chunks.join("")).toContain(taskId);
      expect(chunks.join("")).toContain("README draft for Atlas with 4 images");
    }
    expect(await dispatcher.drain(60_000)).toBe(true);
    expect(getTask(db, taskId)).toMatchObject({
      state: "succeeded", origin: { readmeImages: { messageId: accepted!.messageId, projectId: atlas.projectId, count: 4 } },
    });
    expect(effectsForTask(db, taskId)).toMatchObject([{ state: "confirmed", submitAttempts: 1 }]);
    const tree = managedWorktreePath(worktreesDir, taskId, atlas.path);
    const links = Array.from(readFileSync(join(tree, "README.md"), "utf8").matchAll(/!\[[^\]]+\]\(([^)]+)\)/g), (match) => match[1]!);
    expect(links.map((path) => readFileSync(join(tree, path)))).toEqual(files.map(({ bytes }) => bytes));
    expect(git(atlas.path, "status", "--porcelain")).toBe("");
  });
}

/** Only root can give a folder to another user. */
describe.skipIf(process.geteuid?.() !== 0)("a project that belongs to another user of the machine", () => {
  it("is explained with the command that puts it right, to the person and to the model, and no draft starts", async () => {
    const text = "Thêm mấy ảnh này vào README của Atlas.";
    const { files, db, tasks, principalId, tool, atlas } = setup("execute", text);
    chownSync(atlas.path, 54_321, 54_321);
    const said = projectOwnerText({ path: atlas.path, owner: 54_321, user: 0 }, "vi");
    const [accepted] = messagesSince(db, conversationId, 0);
    expect(await readmeImagesTurn(services, principalId, text, files.map(({ ref }) => ref)).resolveAccepted!(accepted!)).toEqual({ text: said });
    const answer = await tool.execute({ project: "Atlas" });
    expect(answer.text).toContain("belongs to another user of this machine");
    expect(answer.hostBlocks).toMatchObject([{ content: said }]);
    expect(tasks()).toEqual([]);
  });
});

it("keeps the corrected selection on the same policy and deduplicates host and tool delivery", async () => {
  const text = "Thêm mấy ảnh vừa rồi vào README của Atlas.";
  const { files, db, tasks, principalId, tool, atlas } = setup("ask", text);
  const [accepted] = messagesSince(db, conversationId, 0);
  const { resolveAccepted } = readmeImagesTurn(services, principalId, text, files.map(({ ref }) => ref));
  const outcome = await resolveAccepted!(accepted!);
  expect(await dispatcher.drain(30_000)).toBe(true);
  expect(getTask(db, outcome.taskId!)?.state).toBe("waiting_approval");
  expect(await resolveAccepted!(accepted!)).not.toHaveProperty("taskId");
  expect((await tool.execute({ project: "Atlas" })).text).toContain("No second task");
  expect(tasks()).toEqual([{ task_id: outcome.taskId }]);
  expect(effectsForTask(db, outcome.taskId!)).toEqual([]);
  expect(git(atlas.path, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
});

for (const language of ["en", "vi"] as const) {
  it(`explains how to correct an unrecognized spoken destination in ${language}`, async () => {
    const { files, tasks, principalId } = setupHost();
    setPreference(services.conductor, {
      principalId, key: "experience.language", scope: "global", value: language, source: "user",
    });
    const spoken = await answerSpokenSentence(services, {
      conversationId: conversationIdSchema.parse(conversationId), at: services.conductor.now(),
      text: language === "en" ? "Add these images to the Atles README." : "Thêm mấy ảnh này vào README của Atles.",
      attachmentRefs: files.map(({ ref }) => ref),
    });
    expect(spoken.reply).toContain(language === "en" ? "those same images" : "mấy ảnh vừa rồi");
    expect(spoken.reply).not.toMatch(/Atlas/iu);
    expect(tasks()).toEqual([]);
  });
}

it("refuses machine surfaces, ambiguous targets, truncated conditions and stale project access", async () => {
  const { files, tasks, projects, atlas, db } = setupHost();
  const ids = files.map(({ ref }) => ref.attachmentId);
  const text = "Add these images to the Atlas README.";
  for (const origin of ["mcp", "relay", "cli-api"]) {
    expect((await requestDraft(text, ids, origin)).body).toMatchObject({ resolution: "clarification", taskId: null });
  }
  for (const unsafe of [
    "Add this image to the Atlas README.",
    "Add two images to the Atlas README.",
    "Add these images to the Atlas or Orion README.",
    "Add these images to the Atlas README only if I agree.",
    "Add these images to the README of Missing.",
  ]) expect((await requestDraft(unsafe, ids)).body).toMatchObject({ resolution: "clarification", taskId: null });
  // A condition past the message limit is never cut off: the whole message is refused and nothing starts.
  const tooLong = await requestDraft(text.padEnd(20_000) + "Wait for my approval.", ids);
  expect(tooLong.body).toMatchObject({ code: "MESSAGE_TOO_LONG" });
  expect(tooLong.body).not.toHaveProperty("taskId");
  const other = repository(projects, "Orion");
  const originalProject = getProject(db, other.projectId)!;
  upsertProject(db, { ...originalProject, aliases: ["Atlas"] });
  expect((await requestDraft(text, ids)).body).toMatchObject({ resolution: "clarification", taskId: null });
  upsertProject(db, originalProject);
  projects.roots = () => [other.path];
  expect((await requestDraft(text, ids)).body).toMatchObject({ resolution: "clarification", taskId: null });
  expect(tasks()).toEqual([]);
  expect(git(atlas.path, "status", "--porcelain")).toBe("");
});

it("matches only the project slot and never treats a polite ending as a destination", async () => {
  const { db, projects, tasks, files, atlas } = setupHost("ask");
  const other = repository(projects, "Images");
  upsertProject(db, { ...getProject(db, other.projectId)!, aliases: ["Please", "Nha", "Nhé", "The"] });
  const ids = files.map(({ ref }) => ref.attachmentId);
  for (const text of [
    "Add these images to the README please.", "Thêm mấy ảnh này vào README nha.",
    "Thêm mấy ảnh này vào README nhé.", "Add these images to the README.",
  ]) {
    expect.soft((await requestDraft(text, ids)).body).toMatchObject({ resolution: "clarification", taskId: null });
  }
  expect.soft(tasks()).toEqual([]);
  const sent = await requestDraft("Add these images to the Atlas README please.", ids);
  expect(sent.body).toMatchObject({ resolution: "task-dispatched" });
  expect(await dispatcher.drain(30_000)).toBe(true);
  expect(getTask(db, tasks()[0]!.task_id)?.resources).toEqual([{ kind: "repository", path: atlas.path }]);
});

it("clarifies overlapping project names before interpreting optional words in the destination", async () => {
  const { db, projects, tasks, files } = setupHost("ask");
  const other = repository(projects, "Atlas Project");
  upsertProject(db, { ...getProject(db, other.projectId)!, aliases: ["The Atlas", "Atlas Nha", "Project Atlas"] });
  const ids = files.map(({ ref }) => ref.attachmentId);
  for (const text of [
    "Add these images to the README for Atlas Project.",
    "Add these images to the Atlas Project README.",
    "Add these images to the README for The Atlas.",
    "Add these images to The Atlas README.",
    "Thêm mấy ảnh này vào README của Atlas Nha.",
    "Add these images to the README for Project Atlas.",
  ]) {
    expect.soft((await requestDraft(text, ids)).body).toMatchObject({ resolution: "clarification", taskId: null });
  }
  expect.soft(tasks()).toEqual([]);
  expect(await dispatcher.drain(30_000)).toBe(true);
});

for (const change of ["duplicate name", "reassigned alias"]) {
  it(`rejects a stale README destination after a second workspace root gains a ${change} during approval`, async () => {
    const secondRoot = join(dir, "secondary");
    const { projects, db, files, tasks, atlas, principalId, nodeId } = setupHost("ask", undefined, [join(dir, "projects"), secondRoot]);
    const alias = change === "reassigned alias";
    const project = getProject(db, atlas.projectId)!;
    if (alias) upsertProject(db, { ...project, aliases: ["Maps"] });
    const sent = await requestDraft(`Add these two images to the ${alias ? "Maps" : "Atlas"} README.`,
      files.slice(0, 2).map(({ ref }) => ref.attachmentId));
    expect(sent.body).toMatchObject({ resolution: "task-dispatched" });
    expect(await dispatcher.drain(30_000)).toBe(true);
    const taskId = tasks()[0]!.task_id;
    expect(getTask(db, taskId)).toMatchObject({ state: "waiting_approval", origin: { readmeImages: { projectId: atlas.projectId } } });
    const approval = oneRow<{ approval_id: string; operation_digest: string }>(
      db, "SELECT approval_id, operation_digest FROM approvals WHERE task_id = ? AND decision = 'pending'", taskId,
    );
    if (!approval) throw new Error("Expected a pending write approval");
    const other = repository(projects, alias ? "Orion" : "Atlas", secondRoot);
    if (alias) {
      upsertProject(db, project);
      upsertProject(db, { ...getProject(db, other.projectId)!, aliases: ["Maps"] });
    }
    expect(decideTaskApprovalForNode({ coordination: services.conductor, dispatch: dispatcher.dispatch }, {
      taskId, approvalId: approval.approval_id, decision: "granted",
      decidingPrincipal: { kind: "user", principalId, nodeId }, seenOperationDigest: approval.operation_digest,
    })).toMatchObject({ ok: true, redispatched: true });
    expect(await dispatcher.drain(30_000)).toBe(true);
    expect(getTask(db, taskId)?.state).toBe("failed");
    expect(effectsForTask(db, taskId)).toEqual([]);
    for (const { path } of [atlas, other]) {
      expect(git(path, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
      expect(git(path, "status", "--porcelain")).toBe("");
    }
  });
}

it("refuses the draft if a decoded attachment is withdrawn before the write", async () => {
  const { projects, db, files, tasks, atlas, worktreesDir } = setupHost();
  const sent = await requestDraft("Add these two images to the Atlas README.", files.slice(0, 2).map(({ ref }) => ref.attachmentId));
  expect(sent.body).toMatchObject({ resolution: "task-dispatched" });
  const taskId = tasks()[0]!.task_id;
  const tree = managedWorktreePath(worktreesDir, taskId, atlas.path);
  const roots = projects.roots;
  let withdrawn = false;
  // Source verification runs again after decoding. Leave the blob and original message intact.
  projects.roots = () => {
    if (!withdrawn && existsSync(join(tree, "README.md"))) {
      withdrawn = db.prepare("DELETE FROM attachments WHERE attachment_id = ?").run(files[1]!.ref.attachmentId).changes === 1;
    }
    return roots();
  };
  expect(await dispatcher.drain(30_000)).toBe(true);
  expect(withdrawn).toBe(true);
  expect(getTask(db, taskId)?.state).toBe("failed");
  expect(effectsForTask(db, taskId)).toEqual([]);
  expect(git(atlas.path, "status", "--porcelain")).toBe("");
});

it("does not inspect or draft the repository if read permission is revoked before write approval", async () => {
  const { files, projects, db, tasks, principalId, nodeId, atlas } = setupHost("ask");
  await requestDraft("Add these images to the Atlas README.", files.map(({ ref }) => ref.attachmentId));
  expect(await dispatcher.drain(30_000)).toBe(true);
  const taskId = tasks()[0]!.task_id;
  const approval = oneRow<{ approval_id: string; operation_digest: string }>(
    db, "SELECT approval_id, operation_digest FROM approvals WHERE task_id = ? AND decision = 'pending'", taskId,
  );
  if (!approval) throw new Error("Expected a pending write approval");
  expect(writeRegisteredPreference(services.conductor, {
    principalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
    value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [
      { effectCategory: "read", decision: "deny" }, { effectCategory: "local-write", decision: "ask" },
    ] },
  }).ok).toBe(true);
  const roots = projects.roots;
  let probes = 0;
  projects.roots = () => { probes++; return roots(); };
  expect(decideTaskApprovalForNode({ coordination: services.conductor, dispatch: dispatcher.dispatch }, {
    taskId, approvalId: approval.approval_id, decision: "granted",
    decidingPrincipal: { kind: "user", principalId, nodeId }, seenOperationDigest: approval.operation_digest,
  })).toMatchObject({ ok: true, redispatched: true });
  expect(await dispatcher.drain(30_000)).toBe(true);
  expect(probes).toBe(0);
  expect(getTask(db, taskId)?.state).toBe("failed");
  expect(effectsForTask(db, taskId)).toEqual([]);
  expect(git(atlas.path, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
});

it("respects the local read policy before inspecting a checkout on either path", async () => {
  const { files, tasks, principalId, tool } = setup();
  for (const decision of ["ask", "deny"]) {
    const stored = writeRegisteredPreference(services.conductor, {
      principalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "read", decision }] },
    });
    expect(stored.ok).toBe(true);
    const sent = await requestDraft("Add these images to the Atlas README.", files.map(({ ref }) => ref.attachmentId));
    expect(sent.body).toMatchObject({ resolution: "clarification", taskId: null });
    expect((await tool.execute({ project: "Atlas" })).text).toContain("permissions do not allow");
  }
  expect(tasks()).toEqual([]);
});

it("rejects a substituted message, a reordered selection or a non-owner before Git inspection", async () => {
  const text = "Add these images to the Atlas README.";
  const { db, files, principalId, tasks } = setup("execute", text);
  const [accepted] = messagesSince(db, conversationId, 0);
  const refs = files.map(({ ref }) => ref);
  for (const route of [
    readmeImagesTurn(services, principalId, "Add these images to the Orion README.", refs),
    readmeImagesTurn(services, principalId, text, refs.slice().reverse()),
    readmeImagesTurn(services, "prin_other", text, refs),
  ]) expect(await route.resolveAccepted!(accepted!)).not.toHaveProperty("taskId");
  expect(tasks()).toEqual([]);
});

for (const change of ["stop", "emergency stop", "revoked folder", "revoked file", "new alias"]) {
  it(`prevents a queued draft after ${change} during Git inspection`, async () => {
    const { files, projects, tasks, principalId, db, nodeId } = setupHost();
    const other = repository(projects, "Orion");
    const pending = answerSpokenSentence(services, {
      conversationId: conversationIdSchema.parse(conversationId), text: "Add these images to the Atlas README.",
      at: services.conductor.now(), attachmentRefs: files.map(({ ref }) => ref),
    });
    if (change === "stop") expect(stopTurnOnNode(services, { conversationId, source: "voice" })).toEqual({ stopped: true });
    if (change === "emergency stop") await performEmergencyStop({
      db, ownerPrincipalId: principalId, nodeId, newId: services.conductor.newId, taskDispatch: dispatcher,
    });
    if (change === "revoked folder") projects.roots = () => [other.path];
    if (change === "revoked file") db.prepare("DELETE FROM attachments WHERE attachment_id = ?").run(files[0]!.ref.attachmentId);
    if (change === "new alias") upsertProject(db, { ...getProject(db, other.projectId)!, aliases: ["Atlas"] });
    const { reply } = await pending;
    expect(tasks()).toEqual([]);
    if (change.endsWith("stop")) {
      expect(reply).toContain("Đã dừng");
      expect(listAuditEvents(db, principalId).filter((event) => event.kind === "stop")).toMatchObject([
        { outcome: "stopped", summary: expect.stringContaining("1 thao tác trong cuộc trò chuyện") },
      ]);
    }
  });
}

async function reopenDraft(readme = original) {
  const { run, dataDir, atlas, worktreesDir, principalId, files } = setup();
  if (readme !== original) {
    writeFileSync(join(atlas.path, "README.md"), readme);
    git(atlas.path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-am", "another guide");
  }
  const roots = (paths: string[]) => setPreference(services.conductor, {
    principalId, key: "workspace.roots", scope: "global", value: paths, source: "user",
  });
  roots([join(dir, "projects")]);
  const task = await run();
  expect(task.state).toBe("succeeded");
  dispatcher.close();
  services.runtime.close();
  services = bootNodeServices({ dataDir, label: "README test" });
  const { db, identity } = services.runtime;
  expect(services.projects.roots()).toEqual([join(dir, "projects")]);
  dispatcher = createTaskDispatcher({
    conductor: services.conductor, ...taskDispatchReports(services), ownerPrincipalId: () => identity.ownerPrincipalId,
    ownedRoots: () => services.projects.roots(), projectRoots: () => services.projects.roots(),
    worktreesDir: () => worktreesDir, readmeImages: { dataDir, projects: services.projects },
  });
  services.taskDispatch = dispatcher;
  const blocks = messagesSince(db, conversationId, 0).flatMap((message) => message.blocks);
  const summary = blocks.find((block) => block.type === "task-summary-card");
  if (!summary?.readmeReview) throw new Error("The task did not issue a review reference");
  expect(summary).not.toHaveProperty("gitObservations");
  const binding = summary.readmeReview;
  expect(blocks.some((block) => block.type === "code-diff-card")).toBe(false);
  const request = (action: "review" | "preview" | "undo") => (body: unknown = binding, headers: Record<string, string> = {}) => handleRequest({ services }, {
    method: "POST", path: `/tasks/${task.taskId}/readme-${action}`, query: {}, body: JSON.stringify(body),
    headers: { authorization: `Bearer ${identity.localToken}`, ...headers },
  });
  const undoTasks = () => allRows<{ task_id: string }>(db,
    "SELECT task_id FROM tasks WHERE conversation_id = ? AND task_id <> ?", conversationId, task.taskId,
  ).map(({ task_id }) => taskRecordSchema.parse(getTask(db, task_id)));
  const tree = managedWorktreePath(worktreesDir, task.taskId, atlas.path);
  return { db, task, binding, atlas, files, dataDir, tree, roots, undoTasks,
    check: request("review"), preview: request("preview"), undo: request("undo") };
}

const noGallery = { version: 1, status: "unavailable" };

it("previews only the ordered README gallery from a current owner review after restart", async () => {
  const { db, task, binding, tree, files, dataDir, check, preview, undoTasks } = await reopenDraft();
  const path = `/tasks/${task.taskId}/readme-preview`;
  expect(isPersonOnlyRoute("POST", path)).toBe(true);
  for (const surface of ["relay", "cli-api", "mcp"]) {
    expect(await preview(binding, { "x-clarkcant-surface": surface })).toMatchObject({
      status: 403, body: { code: "PERSON_ONLY" },
    });
  }
  expect(await preview({ ...binding, path: "README.md" })).toMatchObject({ status: 400, body: { code: "INVALID_SCHEMA" } });
  for (const altered of [
    { conversationId: "conv_other" }, { runId: "run_other" }, { taskRevision: binding.taskRevision + 1 },
    { digest: "sha256:" + "0".repeat(64) },
  ]) expect((await preview({ ...binding, ...altered })).body).toEqual(noGallery);

  const readme = readFileSync(join(tree, "README.md"), "utf8");
  const links = [...readme.matchAll(/^!\[([^\]]+)\]\(([^)]+)\)$/gm)];
  expect(links).toHaveLength(files.length);
  const images = files.map(({ ref, bytes }, i) => {
    const [, alt, path] = links[i]!;
    expect(readFileSync(join(tree, path!))).toEqual(bytes);
    return { path, alt, attachmentId: ref.attachmentId, sha256: ref.sha256, sizeBytes: bytes.length };
  });
  const origin = "http://127.0.0.1";
  const server = createNodeServer({ services, origin });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const post = (route: string) => fetch(`${origin}:${(server.address() as AddressInfo).port}${route}`, {
      method: "POST", headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, "content-type": "application/json" },
      body: JSON.stringify(binding),
    });
    const other = await post("/tasks/task_other/readme-preview");
    expect(other.headers.get("cache-control")).toBe("no-store");
    expect(await other.json()).toEqual(noGallery);
    const response = await post(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(readmeGalleryResponseSchema.parse(await response.json())).toEqual({
      version: 1, status: "current", digest: binding.digest, images,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const { ref, bytes } = files[1]!;
  const added = join(tree, images[1]!.path!);
  writeFileSync(added, files[0]!.bytes);
  expect((await preview()).body).toEqual(noGallery);
  writeFileSync(added, bytes);
  const blob = join(blobsDir(dataDir), ref.blobRef);
  writeFileSync(blob, png(230));
  expect((await check()).body).not.toHaveProperty("undoAvailable", true);
  expect((await preview()).body).toEqual(noGallery);
  writeFileSync(blob, bytes);
  db.prepare("UPDATE attachments SET principal_id = 'other' WHERE attachment_id = ?").run(ref.attachmentId);
  expect((await preview()).body).toEqual(noGallery);
  expect(effectsForTask(db, task.taskId)).toHaveLength(1);
  expect(undoTasks()).toEqual([]);
  expect(readFileSync(join(tree, "README.md"), "utf8")).toBe(readme);
});

it("reviews the recorded draft after restart and never discloses a replacement edit", async () => {
  const { db, task, binding, atlas, dataDir, tree, roots, check, preview } = await reopenDraft();
  const { ownerPrincipalId: principalId } = services.runtime.identity;
  expect(isPersonOnlyRoute("POST", `/tasks/${task.taskId}/readme-review`)).toBe(true);
  expect((await check(binding, { "x-clarkcant-surface": "relay" })).status).toBe(403);
  expect((await check({ ...binding, repoPath: atlas.path })).status).toBe(400);
  for (const altered of [
    { conversationId: "conv_other" }, { runId: "run_other" }, { taskRevision: binding.taskRevision + 1 },
    { digest: "sha256:" + "0".repeat(64) },
  ]) expect((await check({ ...binding, ...altered })).body).toEqual({ status: "unavailable" });
  const result = readmeReviewResponseSchema.parse((await check()).body);
  expect(result).toMatchObject({ status: "current", baseSha: atlas.head, digest: binding.digest });
  if (result.status !== "current") throw new Error("The current draft was unavailable");
  expect(result.card.files).toHaveLength(5);
  const readme = readFileSync(join(tree, "README.md"), "utf8");
  const links = [...readme.matchAll(/!\[[^\]]+\]\(([^)]+)\)/g)].map((match) => match[1]);
  expect(result.card.files.map((file) => file.path)).toEqual(["README.md", ...links]);
  expect(result.card.files[0]!.hunks.flatMap((hunk) => hunk.lines).filter((line) =>
    line.kind === "add" && line.text.includes("!["))).toHaveLength(4);
  expect(JSON.stringify(result)).not.toContain("A project guide.");
  expect(JSON.stringify(result)).not.toContain("worktrees");
  roots([dataDir]);
  expect((await check()).body).toEqual({ status: "unavailable" });
  expect((await preview()).body).toEqual(noGallery);
  roots([join(dir, "projects")]);
  for (const decision of ["deny", "execute"] as const) {
    expect(writeRegisteredPreference(services.conductor, {
      principalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "read", decision }] },
    }).ok).toBe(true);
    if (decision === "deny") {
      expect((await check()).body).toEqual({ status: "unavailable" });
      expect((await preview()).body).toEqual(noGallery);
    }
  }
  git(atlas.path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "next");
  writeFileSync(join(atlas.path, "README.md"), original + "\nWork in progress.\n");
  expect((await check()).body).toMatchObject({ status: "current", baseSha: atlas.head, digest: binding.digest });
  expect((await preview()).body).toMatchObject({ status: "current", digest: binding.digest });
  writeFileSync(join(atlas.path, "README.md"), original);
  writeFileSync(join(tree, "README.md"), readme + "\nThis edit was never reviewed.\n");
  expect((await check()).body).toEqual({ status: "stale", digest: binding.digest });
  const optIn = await handleRequest({ services }, {
    method: "POST", path: `/tasks/${task.taskId}/readme-review`, query: { includeGitObservation: "1" },
    body: JSON.stringify(binding), headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
  });
  const review = readmeReviewResponseSchema.parse(optIn.body);
  if (review.status !== "stale" || !review.gitObservation) throw new Error("Missing Git reference after a changed draft");
  const observation = review.gitObservation;
  expect(observation).toMatchObject({ ...binding, headSha: atlas.head, baseSha: atlas.head });
  const compare = (body: unknown = observation) => handleRequest({ services }, {
    method: "POST", path: `/tasks/${task.taskId}/diff-status`, query: {}, body: JSON.stringify(body),
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
  });
  expect((await compare({ ...observation, repositoryId: "1".repeat(64) })).body).toEqual({ status: "unavailable" });
  roots([dataDir]);
  expect((await compare()).body).toEqual({ status: "unavailable" });
  roots([join(dir, "projects")]);
  const compared = await compare();
  expect(compared.body).toMatchObject({ status: "stale", headSha: atlas.head, digest: expect.not.stringMatching(binding.digest) });
  expect(JSON.stringify(compared.body)).not.toContain("This edit was never reviewed.");
  writeFileSync(join(tree, "README.md"), readme);
  expect((await compare()).body).toMatchObject({ status: "current", digest: binding.digest });
  writeFileSync(join(tree, "README.md"), readme + "\nThis edit was never reviewed.\n");
  expect((await preview()).body).toEqual(noGallery);
  expect(effectsForTask(db, task.taskId)).toHaveLength(1);
  expect(readFileSync(join(atlas.path, "README.md"), "utf8")).toBe(original);
});

for (const outcome of ["submitted", "confirmed"] as const) {
  it(`recovers a ${outcome} README draft on boot only to the extent its evidence permits`, async () => {
    const { run, dataDir, db, atlas, worktreesDir } = setup();
    db.exec(`CREATE TEMP TRIGGER interrupt_task BEFORE UPDATE ON tasks
      WHEN OLD.state = 'running' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
    if (outcome === "submitted") db.exec(`CREATE TEMP TRIGGER interrupt_write BEFORE UPDATE ON effects
      WHEN OLD.state = 'submitted' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
    const task = await run();
    expect(task.state).toBe("running");
    expect(effectsForTask(db, task.taskId)).toMatchObject([{ state: outcome, submitAttempts: 1 }]);
    const file = join(managedWorktreePath(worktreesDir, task.taskId, atlas.path), "README.md");
    const changed = readFileSync(file);
    expect(changed.toString()).not.toBe(original);
    dispatcher.close();
    services.runtime.close();
    services = bootNodeServices({ dataDir, label: "README test" });
    recoverNodeTasks(services, services.conductor.newId("boot"));
    const restarted = services.runtime.db;
    const confirmed = outcome === "confirmed";
    expect(getTask(restarted, task.taskId)?.state).toBe(confirmed ? "succeeded" : "uncertain");
    expect(effectsForTask(restarted, task.taskId)).toMatchObject([{
      state: confirmed ? "confirmed" : "unknown", submitAttempts: 1,
    }]);
    const reviews = messagesSince(restarted, conversationId, 0).flatMap((message) => message.blocks)
      .filter((block) => block.type === "task-summary-card" && block.readmeReview);
    expect(reviews).toHaveLength(confirmed ? 1 : 0);
    expect(readFileSync(file)).toEqual(changed);
  });
}

for (const boundary of ["queued", "running", "verifying"] as const) {
  it(`settles the interrupted ${boundary} Undo on reboot without repeating the write`, async () => {
    const { db, tree, binding, check, undo, undoTasks, dataDir } = await reopenDraft();
    // Abort the next task-state commit. Temporary triggers disappear with this connection.
    db.exec(`CREATE TEMP TRIGGER interrupt_undo BEFORE UPDATE ON tasks
      WHEN OLD.state = '${boundary}' AND json_extract(OLD.origin, '$.readmeUndo') IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
    await undo();
    expect(await dispatcher.drain(60_000)).toBe(true);
    const [interrupted] = undoTasks();
    expect(interrupted?.state).toBe(boundary);
    const id = interrupted!.taskId;
    const effects = effectsForTask(db, id);
    if (boundary === "queued") expect(effects).toEqual([]);
    else expect(effects).toMatchObject([{ state: "confirmed", submitAttempts: 1 }]);
    const after = readFileSync(join(tree, "README.md"), "utf8");
    expect(after === original).toBe(boundary !== "queued");
    dispatcher.close();
    services.runtime.close();
    services = bootNodeServices({ dataDir, label: "README test" });
    const boot = services.conductor.newId("boot");
    recoverNodeTasks(services, boot);
    const restarted = services.runtime.db;
    expect(getTask(restarted, id)?.state).toBe(boundary === "queued" ? "failed" : "succeeded");
    const review = (await check()).body;
    if (boundary === "queued") {
      expect(review).toMatchObject({ status: "current", digest: binding.digest });
      expect(review).not.toHaveProperty("undoAvailable", true);
    } else expect(review).toEqual({ status: "undone", digest: binding.digest });
    const count = messagesSince(restarted, conversationId, 0).length;
    recoverNodeTasks(services, boot);
    expect(messagesSince(restarted, conversationId, 0)).toHaveLength(count);
    expect(effectsForTask(restarted, id)).toEqual(effects);
    expect(readFileSync(join(tree, "README.md"), "utf8")).toBe(after);
  });
}

it("keeps the original image order and reverses only the reviewed checkout after another root gains the same name", async () => {
  const { binding, atlas, tree, files, roots, preview, undo, undoTasks } = await reopenDraft();
  const secondRoot = join(dir, "secondary");
  mkdirSync(secondRoot);
  roots([join(dir, "projects"), secondRoot]);
  const other = repository(services.projects, "Atlas", secondRoot);
  const gallery = readmeGalleryResponseSchema.parse((await preview()).body);
  if (gallery.status !== "current") throw new Error("The original review was lost.");
  expect(gallery.images.map(({ attachmentId }) => attachmentId)).toEqual(files.map(({ ref }) => ref.attachmentId));
  expect(gallery.images.map(({ path }) => readFileSync(join(tree, path)))).toEqual(files.map(({ bytes }) => bytes));
  expect((await undo()).body).toEqual({ status: "undoing", digest: binding.digest });
  expect(await dispatcher.drain(60_000)).toBe(true);
  expect(undoTasks()).toMatchObject([{ state: "succeeded", resources: [{ kind: "repository", path: atlas.path }] }]);
  for (const path of [tree, atlas.path, other.path]) {
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe(original);
    expect(git(path, "status", "--porcelain", "--ignored")).toBe("");
  }
  expect(git(other.path, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
});

it("still shows and undoes a draft that was placed before its README's gallery was known by that name", async () => {
  const heading = "## 📸 Screenshots";
  const readme = `# Atlas\n\n## Usage\n\n![Map](docs/images/map.png)\n\n${heading}\n\n![Old](media/old.png)\n`;
  earlierRule.heading = heading;
  const { binding, atlas, tree, check, preview, undo, undoTasks } = await reopenDraft(readme)
    .finally(() => { earlierRule.heading = ""; });
  expect(readFileSync(join(tree, "README.md"), "utf8")).toMatch(/^# Atlas\n\n## Screenshots\n\n!\[/);
  expect((await check()).body).toMatchObject({ status: "current", undoAvailable: true });
  expect((await preview()).body).toMatchObject({ status: "current", digest: binding.digest });
  expect((await undo()).body).toEqual({ status: "undoing", digest: binding.digest });
  expect(await dispatcher.drain(60_000)).toBe(true);
  expect(undoTasks()).toMatchObject([{ state: "succeeded" }]);
  for (const path of [tree, atlas.path]) {
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe(readme);
    expect(git(path, "status", "--porcelain", "--ignored")).toBe("");
  }
});

it("allows only a person to undo the reviewed draft once after restart, even with concurrent requests", async () => {
  const { db, task, binding, atlas, tree, undoTasks, check, preview, undo } = await reopenDraft();
  const { digest, runId, taskRevision } = binding;
  const countLocation = () => messagesSince(db, conversationId, 0).flatMap((message) => message.blocks)
    .filter((block) => block.type === "text" && block.content.includes(tree)).length;
  expect(countLocation()).toBe(1);
  await sweepTaskWorktrees(services, { worktreesDir: join(services.runtime.dataDir, "worktrees") });
  expect(countLocation()).toBe(1);
  const checkouts = git(atlas.path, "worktree", "list", "--porcelain");
  expect(checkouts.match(/^worktree /gm)).toHaveLength(2);
  expect(isPersonOnlyRoute("POST", `/tasks/${task.taskId}/readme-undo`)).toBe(true);
  expect((await undo(binding, { "x-clarkcant-surface": "relay" })).status).toBe(403);
  expect((await undo({ ...binding, repoPath: atlas.path })).status).toBe(400);
  for (const altered of [
    { conversationId: "conv_other" }, { runId: "run_other" }, { taskRevision: taskRevision + 1 },
    { digest: "sha256:" + "0".repeat(64) },
  ]) expect((await undo({ ...binding, ...altered })).body).toEqual({ status: "unavailable" });

  const readme = join(tree, "README.md");
  const draft = readFileSync(readme, "utf8");
  const edited = draft + "\nKeep this newer edit.\n";
  writeFileSync(readme, edited);
  expect((await undo()).body).toEqual({ status: "stale", digest });
  expect(readFileSync(readme, "utf8")).toBe(edited);
  expect(undoTasks()).toEqual([]);
  writeFileSync(readme, draft);
  expect(readmeReviewResponseSchema.parse((await check()).body)).toMatchObject({ status: "current", digest, undoAvailable: true });
  // An ineligible source may still be reviewed. It must not consume the one reversal.
  writeFileSync(join(atlas.path, "README.md"), original + "\nWork in progress.\n");
  const dirty = readmeReviewResponseSchema.parse((await check()).body);
  expect(dirty.status).toBe("current");
  expect(dirty).not.toHaveProperty("undoAvailable", true);
  expect((await undo()).body).toEqual({ status: "unavailable" });
  expect(undoTasks()).toEqual([]);
  writeFileSync(join(atlas.path, "README.md"), original);
  const replies = (await Promise.all([undo(), undo()])).map((reply) => readmeUndoResponseSchema.parse(reply.body));
  expect(replies).toContainEqual({ status: "undoing", digest });
  for (const reply of replies) expect(reply).toEqual({ status: expect.stringMatching(/^(undoing|undone)$/), digest });
  expect(await dispatcher.drain(60_000)).toBe(true);
  expect((await undo()).body).toEqual({ status: "undone", digest });
  expect((await check()).body).toEqual({ status: "undone", digest });
  expect((await preview()).body).toEqual(noGallery);
  const tasks = undoTasks();
  expect(tasks).toMatchObject([{
    state: "succeeded", resources: task.resources, origin: { kind: "interactive", turnOrigin: "person",
      readmeUndo: { version: 1, taskId: task.taskId, runId, taskRevision, digest } },
  }]);
  const undoId = tasks[0]!.taskId;
  expect(messagesSince(db, conversationId, 0).at(-1)?.blocks).toMatchObject([
    { type: "text", content: ownerHostText(services.runtime).tasks.draftUndone },
  ]);
  expect(effectsForTask(db, undoId)).toMatchObject([{
    state: "confirmed", category: "local-write", capabilityRef: CONTROLLED_CODE_TASK.ref, submitAttempts: 1,
  }]);
  expect(effectsForTask(db, task.taskId)).toMatchObject([{ state: "confirmed", runId, submitAttempts: 1 }]);
  expect(git(atlas.path, "worktree", "list", "--porcelain")).toBe(checkouts);
  expect(git(atlas.path, "branch", "--list", managedBranchFor(undoId))).toBe("");
  for (const path of [tree, atlas.path]) {
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe(original);
    expect(git(path, "rev-parse", "HEAD")).toBe(atlas.head);
    expect(git(path, "status", "--porcelain", "--ignored")).toBe("");
  }
});

for (const missing of ["attachment grant", "image file"]) {
  it(`preserves the one Undo until the original ${missing} is available again`, async () => {
    const { db, task, binding, files, tree, dataDir, check, preview, undo, undoTasks } = await reopenDraft();
    const { ref } = files[1]!;
    const blob = join(blobsDir(dataDir), ref.blobRef);
    const applied = readFileSync(join(tree, "README.md"));
    const owner = db.prepare("UPDATE attachments SET principal_id = ? WHERE attachment_id = ?");
    if (missing === "attachment grant") expect(owner.run("other", ref.attachmentId).changes).toBe(1);
    else renameSync(blob, blob + ".saved");

    const review = readmeReviewResponseSchema.parse((await check()).body);
    expect(review).toMatchObject({ status: "current", digest: binding.digest });
    expect(review).not.toHaveProperty("undoAvailable", true);
    expect((await preview()).body).toEqual(noGallery);
    expect((await undo()).body).toEqual({ status: "unavailable" });
    expect(undoTasks()).toEqual([]);
    expect(effectsForTask(db, task.taskId)).toHaveLength(1);
    expect(readFileSync(join(tree, "README.md"))).toEqual(applied);

    if (missing === "attachment grant") expect(owner.run(services.runtime.identity.ownerPrincipalId, ref.attachmentId).changes).toBe(1);
    else renameSync(blob + ".saved", blob);
    expect((await preview()).body).toMatchObject({ status: "current", digest: binding.digest });
    expect((await undo()).body).toEqual({ status: "undoing", digest: binding.digest });
    expect(await dispatcher.drain(60_000)).toBe(true);
    expect(undoTasks()).toMatchObject([{ state: "succeeded" }]);
    expect(readFileSync(join(tree, "README.md"), "utf8")).toBe(original);
  });
}

it("does not spend Undo when an image disappears during the Git checks", async () => {
  const { task, binding, files, tree, dataDir, undo, undoTasks } = await reopenDraft();
  const applied = readFileSync(join(tree, "README.md"));
  const blob = join(blobsDir(dataDir), files[1]!.ref.blobRef);
  const roots = services.projects.roots;
  const pending = undoReadmeDraft(services, task.taskId, binding);
  // The initial root checks have run. Withdraw the original file when the host rechecks
  // the project after Git inspection, leaving the attachment row and draft copy intact.
  services.projects.roots = () => {
    services.projects.roots = roots;
    renameSync(blob, blob + ".saved");
    return roots();
  };
  const result = await pending;
  expect(existsSync(blob + ".saved")).toBe(true);
  expect(result).toEqual({ status: "unavailable" });
  expect(undoTasks()).toEqual([]);
  expect(readFileSync(join(tree, "README.md"))).toEqual(applied);
  renameSync(blob + ".saved", blob);
  expect((await undo()).body).toEqual({ status: "undoing", digest: binding.digest });
  expect(await dispatcher.drain(60_000)).toBe(true);
  expect(undoTasks()).toMatchObject([{ state: "succeeded" }]);
  expect(readFileSync(join(tree, "README.md"), "utf8")).toBe(original);
});

it("keeps a legacy draft reviewable without offering undo or creating a reversal task", async () => {
  const { db, task, binding, tree, check, preview, undo, undoTasks } = await reopenDraft();
  const applied = readFileSync(join(tree, "README.md"), "utf8");
  expect(db.prepare("DELETE FROM conditional_documents WHERE document_id = ?").run(README_RECOVERY_PREFIX + task.taskId).changes).toBe(1);
  const review = readmeReviewResponseSchema.parse((await check()).body);
  expect(review).toMatchObject({ status: "current", digest: binding.digest });
  expect(review).not.toMatchObject({ undoAvailable: true });
  expect((await preview()).body).toEqual(noGallery);
  expect((await undo()).body).toEqual({ status: "unavailable" });
  expect(undoTasks()).toEqual([]);
  expect(readFileSync(join(tree, "README.md"), "utf8")).toBe(applied);
});

for (const change of ["attachment", "attachment grant", "source HEAD", "local-write policy"]) {
  it(`refuses undo when the ${change} changes while approval is pending`, async () => {
    const { db, binding, atlas, tree, files, dataDir, check, preview, undo, undoTasks } = await reopenDraft();
    const applied = readFileSync(join(tree, "README.md"), "utf8");
    localWrite("ask");
    expect((await undo()).body).toEqual({ status: "undoing", digest: binding.digest });
    expect(await dispatcher.drain(30_000)).toBe(true);
    const tasks = undoTasks();
    expect(tasks).toMatchObject([{ state: "waiting_approval" }]);
    const taskId = tasks[0]!.taskId;
    expect((await check()).body).toEqual({ status: "undoing", digest: binding.digest });
    expect((await preview()).body).toEqual(noGallery);
    const approval = oneRow<{ approval_id: string; operation_digest: string }>(
      db, "SELECT approval_id, operation_digest FROM approvals WHERE task_id = ? AND decision = 'pending'", taskId,
    );
    if (!approval) throw new Error("Undo did not request approval");
    if (change === "attachment") writeFileSync(join(blobsDir(dataDir), files[2]!.ref.blobRef), png(230));
    else if (change === "attachment grant") {
      expect(db.prepare("DELETE FROM attachments WHERE attachment_id = ?").run(files[2]!.ref.attachmentId).changes).toBe(1);
    } else if (change === "source HEAD") {
      git(atlas.path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "next");
    } else localWrite("deny");
    const { ownerPrincipalId: principalId, nodeId } = services.runtime.identity;
    expect(decideTaskApprovalForNode({ coordination: services.conductor, dispatch: dispatcher.dispatch }, {
      taskId, approvalId: approval.approval_id, decision: "granted",
      decidingPrincipal: { kind: "user", principalId, nodeId }, seenOperationDigest: approval.operation_digest,
    })).toMatchObject({ ok: true, redispatched: true });
    expect(await dispatcher.drain(30_000)).toBe(true);
    expect(getTask(db, taskId)?.state).toBe("failed");
    expect(effectsForTask(db, taskId)).toEqual([]);
    expect((await undo()).body).toEqual({ status: "unavailable" });
    expect((await preview()).body).toEqual(noGallery);
    expect(undoTasks()).toHaveLength(1);
    expect(readFileSync(join(tree, "README.md"), "utf8")).toBe(applied);
    expect(git(atlas.path, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
    expect(git(atlas.path, "status", "--porcelain")).toBe("");
  });
}

it("drafts the four voice selections once in a separate checkout and records a verifiable diff", async () => {
  const { atlas, files, run, deps, db, principalId, nodeId, worktreesDir } = setup();
  const task = await run();
  const { taskId } = task;
  expect(task).toMatchObject({
    state: "succeeded", executionNodeId: nodeId, resources: [{ kind: "repository", path: atlas.path }],
    origin: { kind: "interactive", principalId, turnOrigin: "person", readmeImages: {
      messageId, projectId: atlas.projectId, count: 4, head: atlas.head, branch: "main",
    } },
  });
  expect(await run()).toEqual(task);
  const effects = effectsForTask(db, taskId);
  expect(effects).toMatchObject([{
    state: "confirmed", category: "local-write", capabilityRef: CONTROLLED_CODE_TASK.ref, submitAttempts: 1,
    reconciliationEvidence: expect.stringContaining("390 and 1280 px"),
  }]);
  const runs = allRows<{ run_id: string; task_revision: number }>(
    db, "SELECT run_id, task_revision FROM runs WHERE task_id = ?", taskId,
  );
  expect(runs).toHaveLength(1);
  const record = runs[0]!;
  expect(record.run_id).toBe(effects[0]?.runId);
  expect(await readTaskDiff(deps, {
    taskId, runId: record.run_id, taskRevision: record.task_revision, repoPath: atlas.path,
  })).toMatchObject({ status: "current", recorded: { kind: "file-diff", verdict: "verified" } });

  const tree = managedWorktreePath(worktreesDir, taskId, atlas.path);
  expect(git(atlas.path, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
  expect(git(tree, "branch", "--show-current")).toBe(managedBranchFor(taskId));
  expect(git(tree, "rev-parse", "HEAD")).toBe(atlas.head);
  expect(git(tree, "diff", "--cached", "--name-only")).toBe("");
  const readme = readFileSync(join(tree, "README.md"), "utf8");
  expect(readme).toContain("A project guide.");
  expect(readme).toContain("## Usage\n\nOpen the map.");
  const links = Array.from(readme.matchAll(/!\[[^\]]+\]\(([^)]+)\)/g), (match) => match[1]!);
  expect(links).toHaveLength(4);
  for (const [index, link] of links.entries()) {
    expect(link).toMatch(/^(?:[\w-]+\/)*[\w-]+\.png$/);
    expect(readFileSync(join(tree, link))).toEqual(files[index]!.bytes);
  }
  expect(git(tree, "ls-files", "--others", "--exclude-standard").split("\n").sort()).toEqual(links.sort());
  expect(git(atlas.path, "rev-parse", "HEAD")).toBe(atlas.head);
  expect(git(atlas.path, "status", "--porcelain")).toBe("");
  expect(readFileSync(join(atlas.path, "README.md"), "utf8")).toBe(original);
});

for (const instruction of [
  "Thêm mấy ảnh vừa rồi vào README của Atlas.",
  "Add those same images to the README of Atlas.",
  "nhét mấy tấm này vô README Atlas giùm mình nha",
  "Clark ơi, đưa các hình vừa chụp vào README dự án Atlas đi",
  "them may anh nay vao README cua Atlas",
  "Can you drop these screenshots into the Atlas README?",
  "I want these pictures in the README for Atlas, please",
]) {
  it("accepts the corrected project and selection once: " + instruction, async () => {
    const { run, tasks } = setup("execute", instruction);
    const task = await run();
    expect(task.state).toBe("succeeded");
    expect(await run()).toEqual(task);
    expect(tasks()).toHaveLength(1);
  });
}

it("refuses an unnamed or different indexed project before creating a task", async () => {
  const { tool, tasks, projects } = setup();
  const other = repository(projects, "Orion");
  // Naming the file in the request does not select a repository of the same name.
  repository(projects, "README");
  for (const input of [{}, { project: "Orion" }, { project: "README" }, { project: "Atlas", command: "git push" }]) {
    expect((await tool.execute(input)).text).toContain("No draft started");
  }
  expect(tasks()).toEqual([]);
  expect(git(other.path, "status", "--porcelain")).toBe("");
});

it("does not let the model choose between two repositories named in a single request", async () => {
  const { tool, tasks, projects } = setup("execute", "Thêm mấy ảnh này vào README của Atlas hay Orion?");
  repository(projects, "Orion");
  expect((await tool.execute({ project: "Atlas" })).text).toContain("No draft started");
  expect(tasks()).toEqual([]);
});

it("rejects an intermediate junction or link outside the authorized root", () => {
  const { projects } = setup();
  const outside = join(dir, "outside");
  mkdirSync(join(outside, "Atlas"), { recursive: true });
  const link = join(dir, "projects", "redirect");
  symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  expect(ownsReadmeProject(projects, join(link, "Atlas"))).toBe(false);
});

for (const instruction of [
  "Compare these with the Atlas README.",
  "Add two images to the Atlas README.",
  "Do not add these to the Atlas README.",
  "Add those same images to the README of Atlas only if I agree.",
  "Đừng thêm mấy ảnh vừa rồi vào README của Atlas.",
  "Đừng thêm vào README của Atlas.",
  "Before you add these to the Atlas README, ask me to confirm.",
  "Wait before you add these to the Atlas README.",
  "Add these to the Atlas README only after I confirm.",
  "Translate “Add these to the Atlas README”.",
  "Thêm ảnh vào README của Atlas khi mình đồng ý.",
  "Thêm ảnh vào README của Atlas được không?",
  "Bỏ mấy ảnh này trong README của Atlas.",
  "Drop these images in the Atlas README.",
  "Can you add these to the Atlas README or not?",
  "Mình không muốn thêm mấy ảnh này vào README của Atlas.",
  "Cho mình xem ảnh này vào README của Atlas thế nào",
]) {
  it("refuses a proposed write for: " + instruction, async () => {
    const { tool, tasks } = setup("execute", instruction);
    expect((await tool.execute({ project: "Atlas" })).text).toContain("No draft started");
    expect(tasks()).toEqual([]);
  });
}

it("does not create a checkout after its lease expired during source verification", async () => {
  const { run, atlas, db } = setup("execute", undefined, 1);
  const task = await run();
  expect(task.state).toBe("failed");
  expect(effectsForTask(db, task.taskId)).toEqual([]);
  expect(git(atlas.path, "branch", "--list", managedBranchFor(task.taskId))).toBe("");
});

it("refuses a modified README hidden from status by the index", async () => {
  const { atlas, tool, tasks } = setup();
  git(atlas.path, "update-index", "--assume-unchanged", "README.md");
  writeFileSync(join(atlas.path, "README.md"), "Uncommitted work");
  expect(git(atlas.path, "status", "--porcelain")).toBe("");
  await tool.execute({ project: "Atlas" });
  expect(tasks()).toEqual([]);
});

it("preserves checkout line endings when Git stores the README with LF", async () => {
  const { run, atlas, worktreesDir } = setup("execute", "Please add these screenshots to the Atlas README.");
  writeFileSync(join(atlas.path, ".gitattributes"), "README.md text eol=crlf\n");
  git(atlas.path, "add", ".gitattributes");
  git(atlas.path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "checkout settings");
  git(atlas.path, "checkout-index", "-f", "README.md");
  const task = await run();
  expect(task.state).toBe("succeeded");
  const readme = readFileSync(join(managedWorktreePath(worktreesDir, task.taskId, atlas.path), "README.md"), "utf8");
  expect(readme).toContain("\r\n");
  expect(readme).not.toMatch(/(?<!\r)\n/);
});

it("declines an unsupported HTML layout before submitting the README patch", async () => {
  const { atlas, run, db } = setup();
  const text = "# Project\n\nHere is a <span hidden>private</span> section.\n";
  writeFileSync(join(atlas.path, "README.md"), text);
  git(atlas.path, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-am", "use inline HTML");
  const task = await run();
  expect(task.state).toBe("failed");
  expect(effectsForTask(db, task.taskId)).toEqual([]);
  expect(readFileSync(join(atlas.path, "README.md"), "utf8")).toBe(text);
  expect(git(atlas.path, "status", "--porcelain")).toBe("");
});

it("respects a local-write denial before creating a worktree", async () => {
  const { atlas, run, db } = setup("deny");
  const task = await run();
  expect(task.state).toBe("failed");
  expect(effectsForTask(db, task.taskId)).toEqual([]);
  expect(git(atlas.path, "branch", "--list", managedBranchFor(task.taskId))).toBe("");
  expect(git(atlas.path, "status", "--porcelain")).toBe("");
});

/** The result cards the host wrote about a task, in order. */
const cardsOf = (taskId: string) => messagesSince(services.runtime.db, conversationId, 0)
  .flatMap(({ role, blocks }) => role === "assistant" ? blocks : [])
  .flatMap((block) => block.type === "task-summary-card" && block.taskId === taskId ? [block] : []);

it("reports a draft that failed as a result, with why and the next step, like one that worked", async () => {
  const { run } = setup("deny");
  const task = await run();
  expect(task.state).toBe("failed");
  const [card, ...more] = cardsOf(task.taskId);
  expect(more).toEqual([]);
  expect(card).toMatchObject({ outcome: "failed", evidence: "not-verified", goal: "Bản nháp README.md · Atlas", changes: [] });
  expect(card).not.toHaveProperty("readmeReview");
  expect(card?.summary).toMatch(/^Đã từ chối: .+\. README\.md gốc vẫn giữ nguyên\. .*yêu cầu lại\.$/u);
});

it("names each reason a draft was not made in the owner's language, never in the record's English", async () => {
  const { run, db, principalId } = setup("deny");
  const { taskId } = await run();
  const said = (summary: string, outcome: "failed" | "uncertain" = "failed") => {
    taskDispatchReports(services).onSettled({
      taskId, conversationId, outcome, message: summary, ran: true,
      reason: { code: "not-accepted", gate: { kind: "nothing-verified" }, runSummary: summary },
    });
    return cardsOf(taskId).at(-1)!;
  };
  for (const locale of ["vi", "en"] as const) {
    setPreference(services.conductor, { principalId, key: "experience.language", scope: "global", value: locale, source: "user" });
    const copy = hostText(locale).tasks;
    const told = Object.values(README_DRAFT_FAILURES).map((recorded) => {
      const { summary } = said(recorded);
      expect(summary).not.toContain(recorded);
      expect(summary).toMatch(locale === "vi" ? /README\.md gốc vẫn giữ nguyên\. Hãy .+\.$/u : /Your original README\.md is unchanged\. [A-Z].+\.$/u);
      return summary;
    });
    expect(new Set(told)).toEqual(new Set(Object.values(copy.draftFailed).map(({ why, next }) => copy.draftNotMade(why, next))));
    // Whether the edit landed is open, so the card neither calls it failed nor offers to try again first.
    const open = said("whatever the run said", "uncertain");
    expect(open.outcome).toBe("not-verified");
    expect(open.summary).toContain(copy.draftFailed.unconfirmed.next);
  }
  expect(getTask(db, taskId)?.state).toBe("failed");
});

for (const change of ["attachment", "branch", "task branch", "checkout identity"]) {
  it(`refuses the approved edit if the ${change} changed while waiting`, async () => {
    const { atlas, run, db, files, dataDir, principalId, nodeId } = setup("ask");
    const task = await run();
    expect(task.state).toBe("waiting_approval");
    const approval = oneRow<{ approval_id: string; operation_digest: string }>(
      db, "SELECT approval_id, operation_digest FROM approvals WHERE task_id = ? AND decision = 'pending'", task.taskId,
    );
    if (!approval) throw new Error("The README task did not request approval");
    if (change === "attachment") writeFileSync(join(blobsDir(dataDir), files[2]!.ref.blobRef), png(230));
    else if (change === "branch") git(atlas.path, "switch", "-q", "-c", "another-branch");
    else if (change === "checkout identity") {
      const parked = join(dir, "previous");
      renameSync(atlas.path, parked);
      git(dir, "clone", "--no-hardlinks", parked, atlas.path);
      expect(git(atlas.path, "rev-parse", "HEAD")).toBe(atlas.head);
      expect(git(atlas.path, "branch", "--show-current")).toBe("main");
    } else git(atlas.path, "branch", managedBranchFor(task.taskId));
    expect(decideTaskApprovalForNode({ coordination: services.conductor, dispatch: dispatcher.dispatch }, {
      taskId: task.taskId, approvalId: approval.approval_id, decision: "granted",
      decidingPrincipal: { kind: "user", principalId, nodeId }, seenOperationDigest: approval.operation_digest,
    })).toMatchObject({ ok: true, redispatched: true });
    expect(await dispatcher.drain(30_000)).toBe(true);
    expect(getTask(db, task.taskId)?.state).toBe("failed");
    expect(effectsForTask(db, task.taskId)).toEqual([]);
    expect(git(atlas.path, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(git(atlas.path, "status", "--porcelain")).toBe("");
  });
}

for (const timing of ["before", "after"]) {
  it(`counts and audits an emergency stop ${timing} the host submits the README edit`, async () => {
    const { atlas, db, principalId, nodeId, tool, tasks } = setup();
    await tool.execute({ project: "Atlas" });
    const taskId = tasks()[0]!.task_id;
    expect(getTask(db, taskId)?.state).toBe("running");
    if (timing === "after") {
      await expect.poll(() => effectsForTask(db, taskId)[0]?.state, { interval: 5, timeout: 45_000 }).toBe("submitted");
    }
    const report = await performEmergencyStop({
      db, ownerPrincipalId: principalId, nodeId, newId: services.conductor.newId, taskDispatch: dispatcher,
    });
    expect(await dispatcher.drain(30_000)).toBe(true);
    expect({ tasks: report.tasks, state: getTask(db, taskId)?.state }).toEqual({
      tasks: 1, state: timing === "before" ? "cancelled" : "uncertain",
    });
    expect(listAuditEvents(db, principalId).filter((event) => event.kind === "stop")).toMatchObject([{ outcome: "stopped" }]);
    expect(effectsForTask(db, taskId)).toMatchObject(timing === "before" ? [] : [{ state: "unknown", submitAttempts: 1 }]);
    expect(git(atlas.path, "status", "--porcelain")).toBe("");
  });
}
