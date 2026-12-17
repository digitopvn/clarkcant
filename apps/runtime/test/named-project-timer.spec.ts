import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect } from "vitest";

import { instantSchema, type Instant } from "@clarkcant/contracts";
import { fireDueTimers, matchDueSignals, prepareIntentRun, setPreference } from "@clarkcant/core";
import { appendMessage, createConversation, getTask, listPersistentIntents, nextMessageSequence } from "@clarkcant/storage";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { createAutomationTools, type AutomationToolDeps } from "../src/automation-tools.ts";
import { indexDirectoryPath, refreshProjectIndex } from "../src/project-finder.ts";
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

function tool(deps: AutomationToolDeps, name = "create_automation") {
  return createAutomationTools(deps).find((entry) => entry.name === name)!;
}

async function expectRefusal(deps: AutomationToolDeps, overrides: Record<string, unknown> = {}) {
  const { text } = await tool(deps).execute({ ...timer, ...overrides });
  expect(text).not.toContain("Set up.");
  expect(text).not.toContain(dir);
  expect(listPersistentIntents(deps.db, deps.principalId, { includeRemoved: true }), text).toEqual([]);
}

function later(ms: number) {
  return instantSchema.parse(new Date(Date.parse(now) + ms).toISOString());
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
      localProjectRequest: { version: 1, messageId: deps.userMessageId!(), projectId },
      do: { kind: "task", goal: timer.goal, allowedCategories: timer.allowedEffects, resources: [{ kind: "repository", path: repository }] },
    }]);
    const intent = intents[0]!;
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

it("refuses an unknown name, a partial match, an unrelated project or a choice between repositories", async () => {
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

it("does not transfer a waiting edit to a newly indexed repository at the original path", async () => {
  const deps = turn();
  expect((await tool(deps).execute(timer)).text).toContain("Set up.");
  now = later(60_000);
  fireDueTimers(deps);
  const [run] = matchDueSignals(deps).runs;
  expect(prepareIntentRun(deps, run!).kind).toBe("parked");
  const task = getTask(deps.db, run!.taskId)!;
  expect(scheduledProjectScope(deps, task, deps.principalId, "pending")).toBe(repository);

  renameSync(repository, join(dir, "archived"));
  expect((await refreshProjectIndex(services.projects)).removed).toBe(1);
  expect(indexRepository(repository)).not.toBe(projectId);
  expect(scheduledProjectScope(deps, task, deps.principalId, "pending")).toBeUndefined();
});
