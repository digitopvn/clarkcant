import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect } from "vitest";

import { attachmentRefSchema, instantSchema, type Instant } from "@clarkcant/contracts";
import { managedRepositoryId } from "@clarkcant/project-work";
import { fireDueTimers, handleUserMessage, matchDueSignals, prepareIntentRun, setPreference } from "@clarkcant/core";
import { appendMessage, createConversation, getTask, listPersistentIntents, messageById, nextMessageSequence } from "@clarkcant/storage";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { png } from "./fixtures/selected-images.ts";
import { createAutomationTools, type AutomationToolDeps } from "../src/automation-tools.ts";
import { projectAliases } from "../src/project-aliases.ts";
import { indexDirectoryPath, refreshProjectIndex } from "../src/project-finder.ts";
import { githubSelfLogins } from "../src/routes/github-signals.ts";
import { scheduledProjectScope } from "../src/scheduled-project-scope.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

const { it, settled } = trackedTests(30_000);
const conversationId = "conv_named_timer";
const request = "In one minute, read and edit README.md locally in the Atlas project.";
const timer = {
  summary: "Update local documentation", action: "task", goal: "Update README.md",
  project: "Atlas", schedule: { afterMinutes: 1 }, allowedEffects: ["read", "local-write"],
};
let dir: string;
let repository: string;
let projectId: string;
let services: NodeServices;
let now: Instant;

function indexRepository(path: string) {
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: path, windowsHide: true,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  git("init", "--initial-branch=main");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "initial");
  const indexed = indexDirectoryPath(services.projects, path);
  if (!indexed.ok) throw new Error(indexed.message);
  return indexed.projectId;
}

function approveRoot(root: string) {
  setPreference(services.conductor, {
    principalId: services.runtime.identity.ownerPrincipalId, key: "workspace.roots", scope: "global", value: [root], source: "user",
  });
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-named-timer-")));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "Named project timer" });
  const root = join(dir, "projects");
  approveRoot(root);
  repository = join(root, "Atlas");
  projectId = indexRepository(repository);
  now = services.conductor.now();
  createConversation(services.runtime.db, { conversationId, homeNodeId: services.conductor.nodeId, at: now });
});

afterEach(async () => {
  await settled();
  try {
    services.runtime.close();
  } finally {
    await removeTestDirectory(dir);
  }
});

function turn(content = request, surface: "composer" | "voice" = "composer", author?: string): AutomationToolDeps {
  const { conductor, projects, runtime: { db, identity: { nodeId, ownerPrincipalId: principalId } } } = services;
  const messageId = conductor.newId("msg");
  appendMessage(db, {
    conversationId, messageId, authorNodeId: nodeId, authorPrincipalId: author ?? principalId, role: "user",
    surface, origin: "person", delivery: "accepted", createdAt: now,
    blocks: [{ type: "text", format: "plain", streaming: false, content }],
  }, nextMessageSequence(db, conversationId));
  return {
    db, nodeId, principalId, conversationId, now: () => now, newId: conductor.newId, ownedRoots: projects.roots,
    projects, ownerPrincipalId: principalId, origin: () => "person", userMessageId: () => messageId,
  };
}

function ask(text: string, surface: "composer" | "voice") {
  const { ownerPrincipalId, nodeId } = services.runtime.identity;
  return handleUserMessage(services.conductor, {
    conversationId: conversationId as never, text, origin: "person", surface, channel: surface === "voice" ? "voice" : "chat",
    principal: { principalId: ownerPrincipalId as never, nodeId: nodeId as never, kind: "user" },
  });
}

for (const surface of ["voice", "composer"] as const) it(`keeps a local project request out of generic task routing on ${surface}`, async () => {
  for (const text of [
    "Find the local Git project Atlas-UI and check why the addition test fails.",
    "Tìm dự án At Lat trên máy và kiểm tra lỗi.",
    "Where is the local Git project Atlas-UI?",
    "Please fix the bug in project Atlas-UI.",
    "Sửa lỗi trong dự án Atlas-UI.",
    "In one minute fix the bug in the local Git repository Unknown.",
    "In 1 minute update project Unknown and project Atlas.",
    "In 1 minute update project Atlas and Unknown.",
    "Một phút nữa, sửa dự án Atlas và Orion.",
    "Một phút nữa, sửa lỗi trong kho Git Atlas hoặc Beta trên máy này.",
  ]) {
    const outcome = await ask(text, surface);
    expect(outcome.resolution, text).toBe("clarification");
    expect(outcome.taskId).toBeUndefined();
    expect(JSON.stringify(outcome.messages)).not.toContain(dir);
  }
  expect(JSON.stringify((await ask("Dự án Atlas nằm ở đâu?", surface)).messages)).toContain("Atlas");
  const found = await ask("Find the local Git project Atlas.", surface);
  expect(found.taskId).toBeUndefined();
  expect(JSON.stringify(found.messages)).toContain("Atlas");
  expect(JSON.stringify(found.messages)).not.toContain(dir);
  approveRoot(join(dir, "other"));
  const stale = await ask("Tìm dự án Atlas trên máy này.", surface);
  expect(stale.resolution).toBe("clarification");
  expect(JSON.stringify(stale.messages)).not.toContain("Atlas");
  expect((await ask("Search all drives on this computer for README.md", surface)).resolution).not.toBe("clarification");
});

for (const surface of ["voice", "composer"] as const) it(`verifies the checkout when its name precedes the project word on ${surface}`, async () => {
  const longName = "North-East-Regional-Analytics-SDK-v2";
  indexRepository(join(dir, "projects", longName));
  const long = await ask(`Fix the bug in the ${longName} project.`, surface);
  expect(long.taskId).toBeUndefined();
  expect(JSON.stringify(long.messages)).toContain(longName);
  for (const name of [longName, "Tools-for-Teams", "Tools_for_Teams", "Tools.for.Teams"]) {
    if (name !== longName) indexRepository(join(dir, "projects", name));
    const result = await ask(`Find the ${name} project.`, surface);
    expect(result.resolution, name).toBe("clarification");
    expect(result.taskId).toBeUndefined();
    expect(JSON.stringify(result.messages)).toContain(name);
  }
  for (const text of [
    "Fix the bug in the Atlas project.", "Edit README.md in the Atlas repository.", "Update the Atlas repo.",
    "Fix the bug in the Atlas project, run tests.", "Fix the bug in the Atlas project please.",
  ]) {
    const result = await ask(text, surface);
    expect(result.resolution, text).toBe("clarification");
    expect(result.taskId).toBeUndefined();
    expect(JSON.stringify(result.messages)).toContain("Atlas");
  }
  approveRoot(join(dir, "other"));
  for (const text of ["Fix the bug in the Atlas project.", "Edit README.md in the Unknown repo.", "Fix the Atlas or Unknown project."]) {
    const result = await ask(text, surface);
    expect(result.resolution, text).toBe("clarification");
    expect(result.taskId).toBeUndefined();
    expect(JSON.stringify(result.messages)).not.toContain("Atlas");
  }
  expect(services.runtime.db.prepare("SELECT count(*) AS n FROM tasks").get()).toMatchObject({ n: 0 });
});

for (const [surface, text] of [
  ["voice", "Một phút nữa, sửa lỗi trong kho Git Atlas trên máy này."],
  ["composer", "In 1 minute fix the addition bug in the local Git project Atlas."],
] as const) it(`binds the accepted ${surface} request to the same authorized checkout at dispatch`, () => {
  const deps = turn(text, surface);
  const message = messageById(deps.db, conversationId, deps.userMessageId!()!);
  if (!message) throw new Error("missing accepted request");
  const result = services.conductor.resolveLocalProject!({
    conversationId: conversationId as never, text, surface, origin: "person",
    principal: { principalId: deps.principalId as never, kind: "user", nodeId: deps.nodeId as never },
  }, message, "en");
  expect(result?.timer?.name).toBe("Atlas");
  expect(result?.timer?.current()).toBe(true);
  renameSync(repository, join(dir, "original"));
  indexRepository(repository);
  expect(result?.timer?.current()).toBe(false);
  expect(listPersistentIntents(deps.db, deps.principalId, { includeRemoved: true })).toEqual([]);
});

it("retains the named project boundary when a voice turn includes an image or the model retries setup", async () => {
  const bytes = png(76);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const attachment = attachmentRefSchema.parse({
    attachmentId: "att_pick", filename: "selection.png", mime: "image/png", kind: "image",
    sizeBytes: bytes.length, sha256: `sha256:${digest}`, blobRef: `${digest.slice(0, 32)}.png`,
  });
  for (const photo of ["Edit the attached photo for the Atlas project.", "I'm working in the Atlas project. Edit the attached photo."]) {
    const accepted = turn(photo, "voice");
    expect(services.conductor.resolveLocalProject!({
      conversationId: conversationId as never, text: photo, surface: "voice", channel: "voice", origin: "person",
      attachmentRefs: [attachment],
      principal: { principalId: accepted.principalId as never, kind: "user", nodeId: accepted.nodeId as never },
    }, messageById(accepted.db, conversationId, accepted.userMessageId!()!)!, "en")).toBeUndefined();
  }
  for (const text of ["Find project Atlas.", request]) {
    const deps = turn(text, "voice");
    const message = messageById(deps.db, conversationId, deps.userMessageId!()!);
    if (!message) throw new Error("missing accepted request");
    const result = services.conductor.resolveLocalProject!({
      conversationId: conversationId as never, text, surface: "voice", channel: "voice", origin: "person",
      attachmentRefs: [attachment],
      principal: { principalId: deps.principalId as never, kind: "user", nodeId: deps.nodeId as never },
    }, message, "en");
    if (text === request) {
      expect(result?.timer?.current()).toBe(true);
      expect((await tool(deps).execute(timer)).text).toContain("Set up.");
      expect(result?.timer?.current()).toBe(false);
    } else {
      expect(result?.text).toContain("Atlas");
      expect(result?.timer).toBeUndefined();
    }
  }
});

it("binds a whole name containing a project marker, never its indexed prefix", async () => {
  const name = "Atlas Project";
  const fullId = indexRepository(join(dir, "projects", name));
  const found = await ask("Find the local project Atlas Project.", "voice");
  expect(JSON.stringify(found.messages)).toContain(name);
  const deps = turn('In one minute, edit README.md in project "Atlas Project".');
  await expectRefusal(deps);
  expect((await tool(deps).execute({ ...timer, project: name })).text).toContain("Set up.");
  expect(listPersistentIntents(deps.db, deps.principalId)[0]?.namedProject?.projectId).toBe(fullId);
});

it("keeps both explicitly requested delays available through the accepted voice binding", async () => {
  const text = "After 1 minute and 5 minutes, update the README in project Atlas.";
  const deps = turn(text, "voice");
  const message = messageById(deps.db, conversationId, deps.userMessageId!()!);
  if (!message) throw new Error("missing accepted request");
  const bound = services.conductor.resolveLocalProject!({
    conversationId: conversationId as never, text, surface: "voice", channel: "voice", origin: "person",
    principal: { principalId: deps.principalId as never, kind: "user", nodeId: deps.nodeId as never },
  }, message, "en")?.timer;
  for (const afterMinutes of [1, 5]) {
    expect(bound?.current()).toBe(true);
    expect((await tool(deps).execute({ ...timer, schedule: { afterMinutes } })).text).toContain("Set up.");
  }
  expect(bound?.current()).toBe(false);
  expect(listPersistentIntents(deps.db, deps.principalId).map((i) => i.nextFireAt).sort()).toEqual([later(60_000), later(300_000)]);
});

it("does not let a one-time project request write unrelated preferences or create a recurring timer", async () => {
  const deps = turn();
  await tool(deps).execute({ ...timer, githubSelfLogins: ["canary-account"] });
  expect.soft(githubSelfLogins(deps.db, deps.principalId, deps.now)).toEqual([]);
  await tool(deps).execute({ ...timer, schedule: { everyMinutes: 1 } });
  expect(listPersistentIntents(deps.db, deps.principalId, { includeRemoved: true })).toEqual([]);
});

function tool(deps: AutomationToolDeps, name = "create_automation") {
  return createAutomationTools(deps).find((entry) => entry.name === name)!;
}

async function expectRefusal(deps: AutomationToolDeps, overrides: Record<string, unknown> = {}) {
  const { text } = await tool(deps).execute({ ...timer, ...overrides });
  expect(text).not.toContain("Set up.");
  expect(text).not.toContain(dir);
  expect(listPersistentIntents(deps.db, deps.principalId, { includeRemoved: true }), text).toEqual([]);
}

it("does not bind an alias to a replacement Git directory at the same path", async () => {
  const name = "Đám Mây";
  const target = { projectId, name: "Atlas", path: repository, repositoryId: managedRepositoryId(projectId, repository) };
  expect(projectAliases(services.projects, target, { kind: "add", alias: name }).ok).toBe(true);
  const text = request.replace("Atlas", name);
  renameSync(join(repository, ".git"), join(dir, "prior-git"));
  expect(indexRepository(repository)).toBe(projectId);
  await expectRefusal(turn(text, "voice"), { project: name });
  await refreshProjectIndex(services.projects, { full: true });
  await expectRefusal(turn(text), { project: name });
  const replacement = { ...target, repositoryId: managedRepositoryId(projectId, repository) };
  expect(projectAliases(services.projects, replacement, { kind: "remove", alias: name }).ok).toBe(true);
  expect(projectAliases(services.projects, replacement, { kind: "add", alias: name }).ok).toBe(true);
  expect((await tool(turn(text, "voice")).execute({ ...timer, project: name })).text).toContain("Set up.");
});

function later(ms: number) {
  return instantSchema.parse(new Date(Date.parse(now) + ms).toISOString());
}

function fireProjectTimer(deps: AutomationToolDeps) {
  now = later(60_000);
  expect(fireDueTimers(deps).fired).toHaveLength(1);
  const [run] = matchDueSignals(deps).runs;
  expect(prepareIntentRun(deps, run!).kind).toBe("parked");
  return getTask(deps.db, run!.taskId)!;
}

for (const surface of ["composer", "voice"] as const) {
  it(`binds one local repository to the owner's ${surface} turn and preserves the first deadline on retry`, async () => {
    const deps = turn(surface === "voice" ? "Một phút nữa, đọc và sửa tệp README.md cục bộ trong dự án Atlas." : request, surface);
    const due = later(60_000);
    const setup = await tool(deps).execute(timer);
    expect(setup.text).toContain("Set up.");
    const intents = listPersistentIntents(deps.db, deps.principalId);
    expect(intents).toMatchObject([{
      conversationId, principalId: deps.principalId, state: "active", nextFireAt: due,
      namedProject: { version: 1, projectId, repositoryId: expect.any(String), creationKey: expect.any(String) },
      do: { kind: "task", goal: timer.goal, allowedCategories: timer.allowedEffects, resources: [{ kind: "repository", path: repository }] },
    }]);
    const intent = intents[0]!;
    expect(intent.localProjectRequest).toEqual({ version: 1, messageId: deps.userMessageId!() });
    expect(intent.schedule).toEqual({ at: due });
    now = later(30_000);
    const retry = await tool(deps).execute(timer);
    const status = await tool(deps, "list_automations").execute({});
    for (const { text } of [setup, retry, status]) {
      expect(text).toContain(intent.intentId);
      expect(text).toContain("Atlas");
      expect(text).toContain(due);
      expect(text).not.toContain(dir);
    }
    expect(listPersistentIntents(deps.db, deps.principalId)).toEqual(intents);
    expect(fireDueTimers(deps).fired).toEqual([]);
    now = due;
    expect(fireDueTimers(deps).fired).toEqual([intent.intentId]);
    now = later(60_000);
    expect(fireDueTimers(deps).fired).toEqual([]);
  });
}

for (const target of ["project name", "absolute repository path"]) {
  it(`keeps distinct delays for the same ${target} in one turn`, async () => {
    const deps = turn("In one minute and again in five minutes, read and edit README.md locally in Atlas.");
    const { project, ...task } = timer;
    const destination = target === "project name" ? { project } : { repositories: [repository] };
    for (const afterMinutes of [1, 5]) {
      const result = await tool(deps).execute({ ...task, ...destination, schedule: { afterMinutes } });
      expect(result.text).toContain("Set up.");
    }
    const intents = listPersistentIntents(deps.db, deps.principalId);
    expect(intents.map((intent) => intent.nextFireAt).sort()).toEqual([later(60_000), later(300_000)]);
  });
}

for (const state of ["active", "removed"]) {
  it(`does not recreate an edited ${state} timer when the original setup is retried`, async () => {
    const deps = turn();
    const all = () => listPersistentIntents(deps.db, deps.principalId, { includeRemoved: true });
    expect((await tool(deps).execute(timer)).text).toContain("Set up.");
    const { intentId, namedProject } = all()[0]!;
    now = later(10_000);
    const edit = turn("Change the Atlas timer to update the README title only.");
    const goal = "Update the README title only";
    const changed = await tool(edit, "update_automation").execute({ intentId, goal });
    expect(changed.text).not.toContain(dir);
    expect(all()[0]!.localProjectRequest?.messageId).toBe(edit.userMessageId!());
    if (state === "removed") {
      const remove = turn("Remove the Atlas timer.");
      await tool(remove, "update_automation").execute({ intentId, change: "remove" });
    }
    const beforeRetry = all();
    expect(beforeRetry).toMatchObject([{ intentId, state, do: { goal } }]);
    expect(beforeRetry[0]!.namedProject).toEqual(namedProject);
    now = later(10_000);
    const retry = await tool(deps).execute(timer);
    expect(retry.text).not.toContain(dir);
    expect(all()).toEqual(beforeRetry);
    now = later(60_000);
    expect(fireDueTimers(deps).fired).toEqual(state === "removed" ? [] : [intentId]);
  });
}

for (const field of ["goal", "match"]) {
  it(`keeps a named target private and bound across a pause with a ${field} change and a resume`, async () => {
    const deps = turn();
    const current = () => listPersistentIntents(deps.db, deps.principalId)[0]!;
    expect((await tool(deps).execute(timer)).text).toContain("Set up.");
    const original = current();
    const { intentId } = original;
    const edit = field === "goal" ? { goal: "Edit the README title" } : { match: [{ path: "payload.scheduledAt", op: "exists" }] };
    const pause = tool(turn("Pause the Atlas timer and adjust its instructions."), "update_automation");
    const combined = await pause.execute({ intentId, change: "pause", ...edit });
    expect(combined.text).not.toContain(dir);
    if (current().state === "active") {
      expect(current()).toEqual(original);
      expect((await pause.execute({ intentId, change: "pause" })).text).not.toContain(dir);
    }
    expect(current().state).toBe("paused");
    expect((await tool(deps, "list_automations").execute({})).text).not.toContain(dir);
    const resume = turn("Resume the Atlas timer.");
    const resumed = await tool(resume, "update_automation").execute({ intentId, change: "resume" });
    expect(resumed.text).not.toContain(dir);
    expect(current()).toMatchObject({
      intentId, state: "active", namedProject: original.namedProject,
      localProjectRequest: { messageId: resume.userMessageId!() },
    });
    expect(scheduledProjectScope(deps, fireProjectTimer(deps), deps.principalId, "pending")).toBe(repository);
  });
}

for (const alternative of [
  'In one minute edit README in project Atlas and "Read Tools".',
  'In one minute edit README in project "Atlas" and "Check Out".',
  "Một phút nữa, sửa dự án Atlas và “Sửa nhà”.",
  "In one minute, update project Atlas and Unknown.",
  "In one minute, update project Unknown and Atlas.",
  "In one minute, update project “Atlas”, “Unknown”.",
  "Một phút nữa, sửa dự án Atlas và Orion.",
  "In one minute, edit README.md locally in Atlas or Orion.",
  "Một phút nữa, sửa tệp README.md cục bộ trong dự án Atlas hoặc Orion.",
  "In one minute, edit Atlas.md in Atlas or Orion.",
  "In one minute, edit README.md in “Atlas” or “Orion”.",
  "In one minute, edit README.md in (`Orion` or `Atlas`).",
  "Một phút nữa, sửa README.md trong (Atlas) hoặc (Orion).",
]) {
  it(`refuses a choice even when only Atlas is indexed: ${alternative}`, async () => {
    await expectRefusal(turn(alternative));
  });
}

it("keeps a file choice separate from the target and rejects a negated project", async () => {
  await expectRefusal(turn("In one minute, edit Orion, not Atlas."));
  await expectRefusal(turn("Một phút nữa, đừng sửa dự án Atlas."));
  await expectRefusal(turn("In one minute, edit Orion or the Atlas repository."));
  const deps = turn("In one minute, read and edit the title or subtitle locally in the Atlas project.");
  expect((await tool(deps).execute(timer)).text).toContain("Set up.");
});

it("refuses an unknown name, a partial match, an unrelated project or a choice between repositories", async () => {
  await expectRefusal(turn("In 1 minute update project Unknown and project Atlas."));
  await expectRefusal(turn("In one minute, edit Orion locally."), { project: "Orion" });
  await expectRefusal(turn("In one minute, edit Atlas-UI locally."));
  await expectRefusal(turn("In one minute, edit Orion locally."));
  indexRepository(join(dir, "projects", "Orion"));
  await expectRefusal(turn("In one minute, edit Atlas or Orion locally."));
  indexRepository(join(dir, "projects", "other", "Atlas"));
  await expectRefusal(turn());
});

it("requires a current local owner turn, a single approved repository and only read and local-write", async () => {
  const deps = turn();
  await expectRefusal({ ...deps, origin: () => "relay" });
  await expectRefusal({ ...deps, userMessageId: () => undefined });
  await expectRefusal(turn(request, "composer", "principal_other"));
  await expectRefusal(deps, { allowedEffects: ["read"] });
  await expectRefusal(deps, { allowedEffects: [...timer.allowedEffects, "external-write"] });
  await expectRefusal(deps, { repositories: [repository] });
  await expectRefusal(deps, { folders: [{ path: repository, access: "write" }] });
  await expectRefusal(deps, { executor: "peer" });
  await expectRefusal({ ...deps, ownedRoots: () => [services.runtime.dataDir] });
  approveRoot(services.runtime.dataDir);
  await expectRefusal(deps);
});

it("rejects invalid delays and a delay combined with a recurrence or a fixed time", async () => {
  const deps = turn();
  for (const afterMinutes of [0, -1, 1.5, "1", Number.MAX_SAFE_INTEGER]) {
    await expectRefusal(deps, { schedule: { afterMinutes } });
  }
  await expectRefusal(deps, { schedule: { afterMinutes: 1, everyMinutes: 1 } });
  await expectRefusal(deps, { schedule: { afterMinutes: 1, at: later(60_000) } });
});

for (const replaced of ["repository", ".git"]) {
  it(`refuses a timer if the ${replaced} directory was replaced before firing without changing the index ID`, async () => {
    const deps = turn();
    expect((await tool(deps).execute(timer)).text).toContain("Set up.");
    renameSync(replaced === "repository" ? repository : join(repository, ".git"), join(dir, "archived"));
    expect(indexRepository(repository)).toBe(projectId);
    const task = fireProjectTimer(deps);
    expect(scheduledProjectScope(deps, task, deps.principalId, "pending")).toBeUndefined();
  });
}

it("does not transfer a waiting edit to a newly indexed repository at the original path", async () => {
  const deps = turn();
  expect((await tool(deps).execute(timer)).text).toContain("Set up.");
  const task = fireProjectTimer(deps);
  expect(scheduledProjectScope(deps, task, deps.principalId, "pending")).toBe(repository);

  renameSync(repository, join(dir, "archived"));
  expect((await refreshProjectIndex(services.projects)).removed).toBe(1);
  expect(indexRepository(repository)).not.toBe(projectId);
  expect(scheduledProjectScope(deps, task, deps.principalId, "pending")).toBeUndefined();
});
