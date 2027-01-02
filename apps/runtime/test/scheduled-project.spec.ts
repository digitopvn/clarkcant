import { execFileSync } from "node:child_process";
import { chownSync, mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { DEFAULT_EXECUTION_POLICY_CONFIG, instantSchema, type Instant } from "@clarkcant/contracts";
import {
  acquireLease, canRunHere, chooseCapability, EXECUTION_POLICY_PREFERENCE_KEY, getCapability, pendingRuns,
  releaseLease, setPreference, updateAutomation, writeRegisteredPreference,
} from "@clarkcant/core";
import { CONTROLLED_CODE_TASK } from "@clarkcant/project-work";
import {
  allRows, appendMessage, createConversation, effectsForTask, getPersistentIntent, getSignalDelivery, getTask,
  messagesSince, nextMessageSequence, readCredential, recordSignalDelivery, suppressNoticeKind,
} from "@clarkcant/storage";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { startAutomationService, type AutomationService } from "../src/automation-service.ts";
import { createAutomationTools } from "../src/automation-tools.ts";
import { nodeAllowedDataClasses, workerModelCandidates } from "../src/bootstrap/model-bootstrap.ts";
import { recoverNodeTasks } from "../src/bootstrap/work-bootstrap.ts";
import { writeModelPool } from "../src/model-registry.ts";
import { createModelTurn, type ModelTurn } from "../src/model-turn.ts";
import { indexDirectoryPath, refreshProjectIndex } from "../src/project-finder.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createTaskDispatcher, decideTaskApprovalForNode, type TaskDispatcher } from "../src/task-dispatch.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import { nodeWorkerModel } from "../src/worker-model.ts";

const { it, settled } = trackedTests(120_000);
const conversationId = "conv_scheduled";
const messageId = "msg_schedule";
const ref = CONTROLLED_CODE_TASK.ref;
let dir: string;
let repository: string;
let services: NodeServices;
let modelTurn: ModelTurn | undefined;
let dispatcher: TaskDispatcher;
let automation: AutomationService;
let now: Instant;

async function boot(env: NodeJS.ProcessEnv = {}, maxConcurrent?: number) {
  const dataDir = join(dir, "node");
  services = bootNodeServices({ dataDir, label: "Scheduled project" });
  const { conductor, projects, runtime } = services;
  const { db, identity: { ownerPrincipalId } } = runtime;
  modelTurn = await createModelTurn({ env, cwd: dataDir });
  const workerModel = nodeWorkerModel({
    env, modelTurn, candidates: () => workerModelCandidates(services, modelTurn?.configuredModel()),
    storedCredential: (name) => readCredential(db, ownerPrincipalId, name),
  });
  dispatcher = createTaskDispatcher({
    conductor, workerModel, scheduledProjects: projects, ...taskDispatchReports(services),
    ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
    projectRoots: projects.roots, ownedRoots: projects.roots, ownerPrincipalId: () => ownerPrincipalId,
    worktreesDir: () => join(dataDir, "worktrees"), allowedDataClasses: (model) => nodeAllowedDataClasses(services, model),
  });
  services.taskDispatch = dispatcher;
  conductor.runTask = (input) => dispatcher.dispatch(input);
  automation = startAutomationService(services, { intervalMs: 3_600_000, now: () => now });
  services.automation = automation;
}

async function shutdown() {
  automation.stop();
  dispatcher.close();
  dispatcher.stopAll();
  try {
    expect(await dispatcher.drain(30_000)).toBe(true);
    await modelTurn?.dispose();
  } finally {
    services.runtime.close();
  }
}

function approveRoot(root: string) {
  setPreference(services.conductor, {
    principalId: services.runtime.identity.ownerPrincipalId, key: "workspace.roots", scope: "global", value: [root], source: "user",
  });
}

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-scheduled-")));
  repository = join(dir, "projects", "Atlas");
  mkdirSync(repository, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: repository, windowsHide: true,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
  git("init", "--initial-branch=main");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "initial");
  await boot();
  approveRoot(join(dir, "projects"));
  const indexed = indexDirectoryPath(services.projects, repository);
  if (!indexed.ok) throw new Error(indexed.message);
  const { conductor, runtime: { db, identity: { nodeId, ownerPrincipalId: principalId } } } = services;
  setPreference(conductor, { principalId, key: "experience.language", scope: "global", value: "en", source: "user" });
  now = conductor.now();
  createConversation(db, { conversationId, homeNodeId: nodeId, at: now });
  await scheduleProject(messageId, "Document Atlas", "Add a README to Atlas");
});

async function scheduleProject(requestId: string, summary: string, goal: string, ownerText?: string, named?: string) {
  const { conductor, runtime: { db, identity: { nodeId, ownerPrincipalId: principalId } } } = services;
  appendMessage(db, {
    conversationId, messageId: requestId, authorNodeId: nodeId, authorPrincipalId: principalId, role: "user",
    surface: "voice", origin: "person", delivery: "accepted", createdAt: now,
    blocks: [{ type: "text", format: "plain", streaming: false, content: ownerText ?? `In one minute, read Atlas and edit it locally. ${goal}.` }],
  }, nextMessageSequence(db, conversationId));
  const create = createAutomationTools({
    db, nodeId, principalId, conversationId, now: () => now, newId: conductor.newId, ownedRoots: services.projects.roots,
    ownerPrincipalId: principalId, origin: () => "person", userMessageId: () => requestId, projects: services.projects,
  }).find((tool) => tool.name === "create_automation")!;
  const at = instantSchema.parse(new Date(Date.parse(now) + 60_000).toISOString());
  const setup = await create.execute({
    summary, schedule: named === undefined ? { at } : { afterMinutes: 1 }, action: "task", goal,
    ...(named === undefined ? { repositories: [repository] } : { project: named }), allowedEffects: ["read", "local-write"],
  });
  expect(setup.text).toContain("Set up.");
  now = at;
}

afterEach(async () => {
  await settled();
  vi.unstubAllEnvs();
  try {
    await shutdown();
  } finally {
    await removeTestDirectory(dir);
  }
}, 45_000);

function expectWaiting(reason: RegExp) {
  const { conductor, runtime: { db } } = services;
  automation.tick();
  automation.tick();
  const runs = pendingRuns(conductor);
  expect(runs).toMatchObject([{ state: "pending", reason: expect.stringMatching(reason) }]);
  const run = runs[0]!;
  const task = getTask(db, run.taskId)!;
  expect(task).toMatchObject({ state: "waiting_capability", waitingCapabilityRef: ref, resources: [{ kind: "repository", path: repository }] });
  expect(allRows(db, "SELECT task_id FROM tasks")).toEqual([{ task_id: run.taskId }]);
  expect(allRows(db, "SELECT run_id FROM runs")).toEqual([]);
  expect(effectsForTask(db, run.taskId)).toEqual([]);
  expect(dispatcher.work()).toEqual([]);
  const notices = allRows<{ body: string; dedup_key: string }>(db,
    "SELECT body, dedup_key FROM notifications WHERE source_kind = 'automation'");
  expect(notices).toEqual([{ body: expect.stringMatching(reason), dedup_key: `automation:${run.runId}:waiting` }]);
  expect(messagesSince(db, conversationId, 0).filter((message) => message.role === "assistant"))
    .toMatchObject([{ blocks: [{ type: "text", content: notices[0]!.body }] }]);
  // These are the same registry decisions used for ordinary tasks and peer hand-overs.
  expect(chooseCapability(conductor, ref)).toBeUndefined();
  expect(canRunHere(conductor, ref)).toBe(false);
  return { task, run, notices };
}

it("waits once for model setup across timer redelivery and a reboot with a model but no key", async () => {
  expect(dispatcher.workersRunAModel()).toBe(false);
  expect((await services.loadProjectWorkPack({ timeoutMs: 60_000 })).ran).toBe(true);
  const missingKey = /choose a model and configure its provider key/;
  const waiting = expectWaiting(missingKey);
  expect(getPersistentIntent(services.runtime.db, waiting.run.intentId)?.localProjectRequest).toEqual({ version: 1, messageId });
  expect(dispatcher.scheduledProjectWait?.(waiting.task)).toBe("model");
  const delivery = getSignalDelivery(services.runtime.db, waiting.run.signalId)!;
  expect(delivery.state).toBe("processed");
  approveRoot(repository);
  await shutdown();
  await boot({ CC_MODEL_PROVIDER: "openai", CC_MODEL_ID: "gpt-4o-mini", PI_CODING_AGENT_DIR: join(dir, "pi") });
  recoverNodeTasks(services, services.conductor.newId("boot"));
  await refreshProjectIndex(services.projects);
  expect(dispatcher.workersRunAModel()).toBe(true);
  expect(recordSignalDelivery(services.runtime.db, delivery.signal)).toEqual({ created: false, signalId: waiting.run.signalId });
  expect((await services.loadProjectWorkPack({ timeoutMs: 60_000 })).ran).toBe(true);
  expect(expectWaiting(missingKey)).toEqual(waiting);
  expect(dispatcher.scheduledProjectWait?.(waiting.task)).toBe("model");
  expect(getCapability(services.conductor, ref, services.conductor.nodeId)?.readiness).toMatchObject({
    installed: true, loaded: true, authenticated: false, authorized: false, healthy: false,
  });
});

it("requires a host decision for an edit proposed from an unrelated owner turn", async () => {
  await scheduleProject("msg_weather", "Edit Atlas", "Overwrite notes in Atlas", "What is the weather?");
  await shutdown();
  await boot({
    CC_MODEL_PROVIDER: "openai", CC_MODEL_ID: "gpt-4o-mini", PI_CODING_AGENT_DIR: join(dir, "pi"),
    OPENAI_API_KEY: crypto.randomUUID(),
  });
  expect((await services.loadProjectWorkPack({ timeoutMs: 60_000 })).ran).toBe(true);
  const { conductor, runtime: { db, identity: { ownerPrincipalId } } } = services;
  const approvals = () => allRows<{ operation_description: string; task_id: string }>(db,
    "SELECT task_id, operation_description FROM approvals WHERE decision='pending'");
  const check = async () => {
    automation.tick();
    expect(await dispatcher.drain(30_000)).toBe(true);
  };
  await check();
  await check();
  const proposed = approvals().find((a) => a.operation_description.includes("Overwrite notes in Atlas"));
  expect(proposed?.operation_description).toContain(repository);
  expect(proposed?.operation_description).toContain("Read the Git repository");
  expect(getTask(db, proposed!.task_id)?.state).toBe("waiting_approval");
  expect(effectsForTask(db, proposed!.task_id)).toEqual([]);

  const result = writeRegisteredPreference(conductor, {
    principalId: ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
    value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" },
  });
  if (!result.ok) throw new Error(result.message);
  await scheduleProject("msg_ask", "Ask first", "Edit the Atlas guide");
  await check();
  await check();
  const strict = approvals().filter((a) => a.operation_description.includes("Edit the Atlas guide"));
  expect(strict).toHaveLength(1);
  expect(getTask(db, strict[0]!.task_id)?.state).toBe("waiting_approval");
  expect(allRows(db, "SELECT run_id FROM runs")).toEqual([]);
  expect(dispatcher.work()).toEqual([]);
});

/** Only root can give a folder to another user. */
describe.skipIf(process.geteuid?.() !== 0)("a scheduled project that belongs to another user of the machine by then", () => {
  it("is refused with who owns it and the command that puts it right, before any worker starts", async () => {
    await shutdown();
    await boot({
      CC_MODEL_PROVIDER: "openai", CC_MODEL_ID: "gpt-4o-mini", PI_CODING_AGENT_DIR: join(dir, "pi"), OPENAI_API_KEY: crypto.randomUUID(),
    });
    expect((await services.loadProjectWorkPack({ timeoutMs: 60_000 })).ran).toBe(true);
    const allowed = writeRegisteredPreference(services.conductor, {
      principalId: services.runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "execute" }] },
    });
    if (!allowed.ok) throw new Error(allowed.message);
    chownSync(repository, 54_321, 54_321);
    automation.tick();
    expect(await dispatcher.drain(30_000)).toBe(true);
    const { db } = services.runtime;
    const [task] = allRows<{ task_id: string; state: string }>(db, "SELECT task_id, state FROM tasks");
    expect(task?.state).toBe("failed");
    const said = JSON.stringify(messagesSince(db, conversationId, 0).filter((message) => message.role === "assistant").at(-1)?.blocks);
    expect(said).toContain("the folder belongs to user number 54321, and Clark runs as user number 0");
    expect(said).toContain(`chown -R 0 '${repository}'`);
    expect(said).not.toContain("Check the timer");
    expect(effectsForTask(db, task!.task_id).map((effect) => effect.state)).not.toContain("confirmed");
  });
});

async function bootWithOtherProviderKey() {
  await shutdown();
  await boot({
    CC_MODEL_PROVIDER: "openai", CC_MODEL_ID: "gpt-4o-mini", PI_CODING_AGENT_DIR: join(dir, "pi"),
    ANTHROPIC_API_KEY: crypto.randomUUID(),
  });
  const { db, identity: { ownerPrincipalId } } = services.runtime;
  writeModelPool(db, ownerPrincipalId, { profiles: [{
    modelProfileId: "profile_other", alias: "other", provider: "anthropic", modelId: "claude-sonnet-4-5",
    enabled: true, roles: ["background"], priority: 1,
  }] }, now);
  expect((await services.loadProjectWorkPack({ timeoutMs: 60_000 })).ran).toBe(true);
}

it("does not consume a pending timer for a credential that belongs to a different model", async () => {
  await bootWithOtherProviderKey();
  const { db } = services.runtime;
  automation.tick();
  automation.tick();
  expect(await dispatcher.drain(30_000)).toBe(true);
  const [run] = pendingRuns(services.conductor);
  expect(run).toMatchObject({ state: "pending", reason: expect.stringContaining("configure its provider key") });
  expect(getTask(db, run!.taskId)?.state).toBe("waiting_capability");
  expect(allRows(db, "SELECT run_id FROM runs")).toEqual([]);
  expect(messagesSince(db, conversationId, 0).filter((m) => m.role === "assistant")).toHaveLength(1);
});

it("keeps both due timers pending while the coding capability is leased and their model routes resolve", async () => {
  await scheduleProject("msg_notes", "Release notes", "Add release notes to Atlas");
  await bootWithOtherProviderKey();
  const { conductor, runtime: { db, identity: { nodeId } } } = services;
  const held = acquireLease(conductor, { resourceNodeId: nodeId, resourceKind: "capability", resourceId: ref, ttlMs: 60_000 });
  if (!held.ok) throw new Error(held.code);
  automation.tick();
  automation.tick();
  const waiting = pendingRuns(conductor);
  expect(waiting).toHaveLength(2);
  expect(new Set(waiting.map((run) => run.intentId)).size).toBe(2);
  for (const run of waiting) {
    expect(run.reason).toContain("another task is using the repository or coding tools");
    expect(getTask(db, run.taskId)).toMatchObject({ state: "waiting_capability", waitingCapabilityRef: ref });
  }
  expect(releaseLease(conductor, held.lease.leaseId)).toBe(true);

  // Neither tick yields to the model routes. Only a different provider has a key.
  automation.tick();
  automation.tick();
  expect(pendingRuns(conductor)).toEqual(waiting);
  expect(await dispatcher.drain(30_000)).toBe(true);
  expect(pendingRuns(conductor)).toEqual(waiting.map((run) => ({
    ...run, reason: expect.stringContaining("configure its provider key"),
  })));
  expect(allRows(db, "SELECT run_id FROM runs")).toEqual([]);
  expect(dispatcher.work()).toEqual([]);
  expect(messagesSince(db, conversationId, 0).filter((m) => m.role === "assistant")).toHaveLength(2);
  const notices = allRows<{ dedup_key: string }>(db, "SELECT dedup_key FROM notifications WHERE source_kind = 'automation'");
  expect(notices.map((row) => row.dedup_key).sort()).toEqual(waiting.map((run) => `automation:${run.runId}:waiting`).sort());
});

it("never borrows a previous owner's message for a machine turn or a replacement goal", async () => {
  const { run } = expectWaiting(/choose a model/);
  const { conductor, runtime: { db, identity: { nodeId, ownerPrincipalId: principalId } } } = services;
  const current = getPersistentIntent(db, run.intentId)!;
  const machine = createAutomationTools({
    db, nodeId, principalId, conversationId, now: () => now, newId: conductor.newId, ownedRoots: services.projects.roots,
    ownerPrincipalId: principalId, origin: () => "relay", userMessageId: () => messageId,
  });
  const update = machine.find((tool) => tool.name === "update_automation")!;
  const reply = await update.execute({ intentId: run.intentId, goal: "Replace the task" });
  expect(reply.text).toContain("original conversation");
  expect(getPersistentIntent(db, run.intentId)).toEqual(current);

  const create = machine.find((tool) => tool.name === "create_automation")!;
  const at = instantSchema.parse(new Date(Date.parse(now) + 60_000).toISOString());
  await create.execute({
    summary: "Update Atlas", schedule: { at }, action: "task", goal: "Replace the task",
    repositories: [repository], allowedEffects: ["read", "local-write"], localProjectRequest: current.localProjectRequest,
  });
  now = at;
  automation.tick();
  const other = pendingRuns(conductor).find((entry) => entry.intentId !== run.intentId)!;
  expect(other.reason).toContain("check the schedule");
  expect(getPersistentIntent(db, other.intentId)?.localProjectRequest).toBeUndefined();
  expect(dispatcher.work()).toEqual([]);
  expect(allRows(db, "SELECT run_id FROM runs")).toEqual([]);
});

it("honors a local write prohibition added after the owner scheduled the work", () => {
  const result = writeRegisteredPreference(services.conductor, {
    principalId: services.runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
    value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "local-write", decision: "deny" }] },
  });
  if (!result.ok) throw new Error(result.message);
  expectWaiting(/settings do not allow/);
});

it("rechecks workspace access after the repository was indexed and scheduled", () => {
  approveRoot(services.runtime.dataDir);
  expectWaiting(/Git repository is indexed and its folder is accessible/);
});

it("rechecks a writer's lease and rejects a change of scope while the task waits", async () => {
  const { conductor, runtime: { db, identity: { nodeId, ownerPrincipalId: principalId } } } = services;
  const held = acquireLease(conductor, { resourceNodeId: nodeId, resourceKind: "workspace", resourceId: repository, ttlMs: 60_000 });
  if (!held.ok) throw new Error(held.code);
  const { task, run } = expectWaiting(/another task is using the repository/);
  expect(releaseLease(conductor, held.lease.leaseId)).toBe(true);
  expect(dispatcher.scheduledProjectWait?.(task)).toBe("model");
  automation.tick();
  const list = createAutomationTools({
    db, nodeId, principalId, conversationId, now: () => now, newId: conductor.newId, ownedRoots: services.projects.roots,
  }).find((tool) => tool.name === "list_automations")!;
  expect((await list.execute({})).text).toContain("choose a model and configure its provider key");
  const intent = getPersistentIntent(db, run.intentId)!;
  if (intent.do.kind !== "task") throw new Error("Expected a scheduled task");
  const updated = updateAutomation({ ...conductor, now: () => now }, {
    intentId: run.intentId, principalId, change: { do: { ...intent.do, allowedCategories: ["read"] } },
  });
  if (!updated.ok) throw new Error(updated.message);
  automation.tick();
  expect(dispatcher.scheduledProjectWait?.(getTask(db, task.taskId)!)).toBe("scope");
  expect(getTask(db, task.taskId)?.state).toBe("cancelled");
  expect(pendingRuns(conductor)).toEqual([]);
  expect((await list.execute({})).text).toContain("changed before this run started");
  expect(messagesSince(db, conversationId, 0).filter((m) => m.role === "assistant")).toHaveLength(1);
  expect(allRows(db, "SELECT run_id FROM runs")).toEqual([]);
  expect(dispatcher.work()).toEqual([]);
});

const keyed = () => ({
  CC_MODEL_PROVIDER: "openai", CC_MODEL_ID: "gpt-4o-mini", PI_CODING_AGENT_DIR: join(dir, "pi"), OPENAI_API_KEY: crypto.randomUUID(),
});

function decide(decision: "granted" | "denied") {
  const { db, identity: { nodeId, ownerPrincipalId } } = services.runtime;
  const [approval] = allRows<{ approval_id: string; task_id: string; operation_digest: string }>(db,
    "SELECT approval_id, task_id, operation_digest FROM approvals WHERE decision = 'pending'");
  return decideTaskApprovalForNode(
    {
      coordination: { db, nodeId, now: () => services.conductor.now(), newId: services.conductor.newId },
      dispatch: (input) => dispatcher.dispatch(input),
    },
    {
      taskId: approval!.task_id, approvalId: approval!.approval_id, decision,
      decidingPrincipal: { principalId: ownerPrincipalId, kind: "user", nodeId }, seenOperationDigest: approval!.operation_digest,
    },
  );
}

const said = () => messagesSince(services.runtime.db, conversationId, 0)
  .filter((message) => message.role === "assistant").map((message) => JSON.stringify(message.blocks));

it("says a timer that has to be approved is waiting, not running", async () => {
  await shutdown();
  await boot(keyed());
  expect((await services.loadProjectWorkPack({ timeoutMs: 60_000 })).ran).toBe(true);
  automation.tick();
  expect(await dispatcher.drain(30_000)).toBe(true);
  const [task] = allRows<{ state: string }>(services.runtime.db, "SELECT state FROM tasks");
  expect(task?.state).toBe("waiting_approval");
  expect(said().join("\n")).not.toContain("is running on this machine");
  expect(said()[0]).toContain("waiting for your approval in the inbox");
  const notices = allRows<{ body: string }>(services.runtime.db, "SELECT body FROM notifications WHERE source_kind = 'automation'");
  expect(notices.map((row) => row.body).join("\n")).not.toContain("is running on this machine");

  decide("denied");
  automation.tick();
  const after = allRows<{ body: string }>(services.runtime.db, "SELECT body FROM notifications WHERE source_kind = 'automation'");
  expect(after).toEqual([{ body: expect.stringContaining("you said no") }]);
});

it("takes a provider key kept only in models.json, as chat and signal routines do", async () => {
  await shutdown();
  const agentDir = join(dir, "pi");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { homelab: {
    baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: crypto.randomUUID(), models: [{ id: "small" }],
  } } }));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  await boot({ CC_MODEL_PROVIDER: "homelab", CC_MODEL_ID: "small", PI_CODING_AGENT_DIR: agentDir });
  expect((await services.loadProjectWorkPack({ timeoutMs: 60_000 })).ran).toBe(true);
  automation.tick();
  expect(await dispatcher.drain(30_000)).toBe(true);
  expect(pendingRuns(services.conductor)).toEqual([]);
  // The default policy asks before this edit: the run was admitted that far, and no provider was called.
  expect(allRows(services.runtime.db, "SELECT state FROM tasks")).toEqual([{ state: "waiting_approval" }]);

  // Approved after a restart, before any route was asked for: the key is still found.
  await shutdown();
  await boot({ CC_MODEL_PROVIDER: "homelab", CC_MODEL_ID: "small", PI_CODING_AGENT_DIR: agentDir });
  expect((await services.loadProjectWorkPack({ timeoutMs: 60_000 })).ran).toBe(true);
  expect(decide("granted")).toMatchObject({ ok: true, redispatched: true });
  automation.tick();
  expect(allRows(services.runtime.db, "SELECT body FROM notifications WHERE source_kind = 'automation'"))
    .toEqual([{ body: expect.not.stringContaining("waiting for your approval") }]);
  expect(await dispatcher.drain(60_000)).toBe(true);
  // The provider at that address refuses the connection; what matters is that the run got as far as a worker.
  expect(said().join("\n")).not.toContain("check the timer");
});

it("names the missing folder, and moves the inbox notice on to the reason that holds now", async () => {
  // A timer that named its project, as a person does; the one from setup is removed first.
  services.runtime.db.prepare("DELETE FROM persistent_intents").run();
  await scheduleProject("msg_named", "Guide Atlas", "Write the guide", "In one minute, write the guide in project Atlas.", "Atlas");
  const moved = `${repository}-moved`;
  renameSync(repository, moved);
  const notice = () => allRows<{ body: string; read_at: string | null }>(services.runtime.db,
    "SELECT body, read_at FROM notifications WHERE source_kind = 'automation'");
  automation.tick();
  expect(pendingRuns(services.conductor)).toMatchObject([{ reason: expect.stringMatching(/folder is accessible/) }]);
  expect(notice()).toEqual([{ body: expect.stringContaining("folder is accessible"), read_at: null }]);
  services.runtime.db.prepare("UPDATE notifications SET read_at = ?").run(now);

  renameSync(moved, repository);
  automation.tick();
  expect(pendingRuns(services.conductor)).toMatchObject([{ reason: expect.stringMatching(/provider key/) }]);
  expect(notice()).toEqual([{ body: expect.stringContaining("provider key"), read_at: null }]);
  expect(said()).toHaveLength(1);

  // Muted since: the reason still moves on, and the entry stays read.
  const { db, identity: { ownerPrincipalId } } = services.runtime;
  const [row] = allRows<{ notification_id: string }>(db, "SELECT notification_id FROM notifications WHERE source_kind = 'automation'");
  db.prepare("UPDATE notifications SET read_at = ?").run(now);
  expect(suppressNoticeKind(db, { principalId: ownerPrincipalId, notificationId: row!.notification_id, suppressionId: "sup_1", at: now }))
    .toHaveProperty("suppression");
  renameSync(repository, moved);
  automation.tick();
  expect(notice()).toEqual([{ body: expect.stringContaining("folder is accessible"), read_at: now }]);
  renameSync(moved, repository);
});

it("asks for no model route while no provider key is held, and keeps the one reason with no worker free", async () => {
  await shutdown();
  await boot({ CC_MODEL_PROVIDER: "openai", CC_MODEL_ID: "gpt-4o-mini", PI_CODING_AGENT_DIR: join(dir, "pi") }, 0);
  expect((await services.loadProjectWorkPack({ timeoutMs: 60_000 })).ran).toBe(true);
  const route = vi.spyOn(modelTurn!, "workerModel");
  const reasons: unknown[] = [];
  for (let tick = 0; tick < 3; tick += 1) {
    automation.tick();
    reasons.push(pendingRuns(services.conductor)[0]?.reason);
    expect(await dispatcher.drain(30_000)).toBe(true);
    reasons.push(pendingRuns(services.conductor)[0]?.reason);
  }
  expect(route).not.toHaveBeenCalled();
  expect(new Set(reasons)).toEqual(new Set(["choose a model and configure its provider key for coding tasks"]));
});

it("knows a key in the model configuration before any route was asked for", async () => {
  await shutdown();
  const agentDir = join(dir, "pi");
  mkdirSync(agentDir, { recursive: true });
  const env = { CC_MODEL_PROVIDER: "homelab", CC_MODEL_ID: "small", PI_CODING_AGENT_DIR: agentDir };
  const held = (file: string, content: string) => {
    writeFileSync(join(agentDir, file), content);
    return nodeWorkerModel({
      env, modelTurn: { workerModel: async () => { throw new Error("no route is asked for"); } },
      candidates: () => [{ provider: "homelab", id: "small" }], storedCredential: () => undefined,
    }).configuredForAttempt?.();
  };
  const models = (apiKey: string) => `{ "providers": { "homelab": { "apiKey": ${JSON.stringify(apiKey)}, } } // local\n }`;
  expect(held("models.json", models(crypto.randomUUID()))).toBe(true);
  expect(held("models.json", models("!print-my-key"))).toBe(true);
  // A worker's environment carries no provider key, so a reference to one resolves to nothing there.
  expect(held("models.json", models("$HOMELAB_KEY"))).toBe(false);
  expect(held("models.json", "not json")).toBe(false);
  expect(held("auth.json", JSON.stringify({ homelab: { type: "oauth", access: "a", refresh: "r", expires: 0 } }))).toBe(true);
  await boot(env);
});
