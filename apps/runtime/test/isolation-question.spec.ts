import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type ApprovalStanding, type ConversationId, DEFAULT_EXECUTION_POLICY_CONFIG, type ExecutionPolicyConfig,
  type Instant, type IntentOrigin, MACHINE_SURFACES, MACHINE_SURFACE_HEADER, type Principal, standingOffer,
} from "@clarkcant/contracts";
import {
  advanceResolving, applyTaskEvent, createTask, type ModelTurnReply, readExecutionPolicy, registerCapability, setPreference,
} from "@clarkcant/core";
import { CONTROLLED_CODE_TASK } from "@clarkcant/project-work";
import { allRows, appendMessage, createConversation, getTask, nextMessageSequence, oneRow } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { writePolicyPreference, UNISOLATED_COMMANDS_KEY } from "../src/autonomy-settings.ts";
import { sweepExpired } from "../src/expiry-notices.ts";
import { type GatewayDeps, handleRequest } from "../src/gateway.ts";
import { readInbox } from "../src/inbox.ts";
import { type CommandToolDeps, createRunCommandTool } from "../src/node-tools.ts";
import { ownedResources } from "../src/preflight.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { createTaskDispatcher, type TaskDispatcherDeps } from "../src/task-dispatch.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import type { WorkerProcessResult } from "../src/worker-process.ts";
import { releaseIsolationWaiters } from "../src/isolation-release.ts";
import { isolatingScopes, unisolatingScopes } from "./scope-fixtures.ts";

/**
 * The question a computer that cannot isolate a command makes Clark ask.
 *
 * It is about the computer, so it is asked once while it is unanswered, a person can answer it for good where it is
 * asked, and work nobody is watching waits for the answer instead of failing for want of one.
 */

const AUTOMATION: IntentOrigin = {
  kind: "persistent", principalId: "user_test", intentId: "intent_1", triggerSignalId: "signal_1", allowedCategories: ["read", "local-write"],
};
const said = (text: string): ModelTurnReply => ({ text, segments: [{ kind: "text", text }], provider: "test-provider", model: "test-model", elapsedMs: 1 });

let home: string;
let project: string;
let services: NodeServices;
let gateway: GatewayDeps;
let clock: number;
let heard: string[];

const at = (): Instant => new Date(clock).toISOString() as Instant;
const owner = (): string => services.runtime.identity.ownerPrincipalId;

beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-isolation-question-")));
  project = join(home, "work", "atlas");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "package.json"), "{}");
  services = bootNodeServices({ dataDir: join(home, "node"), label: "Isolation question" });
  clock = Date.now();
  heard = [];
  services.conductor = {
    ...services.conductor, now: at,
    respondWithModel: async (input: { note?: string }) => { heard.push(input.note ?? ""); return said("Going on."); },
  } as NodeServices["conductor"];
  gateway = { services, now: at, newConversationId: () => services.conductor.newId("conv") };
});

afterEach(async () => {
  await services.taskDispatch?.drain?.(5_000);
  if (services.runtime.db.isOpen) services.runtime.close();
  await removeTestDirectory(home);
});

async function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await handleRequest(gateway, {
    method, path, query: {}, headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...headers },
    body: body === undefined ? "" : JSON.stringify(body),
  });
  return { status: response.status, body: response.body as Record<string, unknown> };
}

function conversation(id: string): string {
  createConversation(services.runtime.db, { conversationId: id as ConversationId, homeNodeId: services.runtime.identity.nodeId, at: at() });
  return id;
}

const policy = (): ExecutionPolicyConfig => readExecutionPolicy({ db: services.runtime.db, now: at }, owner());
const linesOf = (conversationId: string): string =>
  allRows<{ document: string }>(services.runtime.db, "SELECT document FROM messages WHERE conversation_id = ? ORDER BY sequence", conversationId)
    .map((row) => row.document).join("\n");

/** What a command tool is given on a computer that cannot isolate one, unless told otherwise. */
function commandDeps(conversationId: string, change: Partial<CommandToolDeps> & { messageId?: string } = {}): CommandToolDeps {
  const { messageId, ...rest } = change;
  const { db, nodeId, newId } = services.conductor;
  return {
    approvals: () => services.conductor, autonomy: policy, resources: () => ownedResources([join(home, "work")]),
    scopes: unisolatingScopes({ resources: () => ownedResources([join(home, "work")]) }),
    fallbackCwd: () => project, guardrails: async () => ({ status: "allow" }), newId: () => newId("op"), language: () => "en",
    effectAudit: () => ({ deps: { db, nodeId, now: at, newId }, principalId: owner(), conversationId, messageId }),
    ...rest,
  };
}

/** What `run_command` answers, with the card saved in the conversation as the answer that raised it is. */
async function propose(tool: ReturnType<typeof createRunCommandTool>, conversationId: string, command: string, save = true) {
  const result = await tool.execute({ command, cwd: project });
  const card = result["hostCard"] as { approvalId: string; operationDigest: string; operationDescription: string } | undefined;
  if (card !== undefined && save) show(conversationId, card);
  return { text: result.text, card };
}

function show(conversationId: string, card: object): void {
  const { db, nodeId, newId } = services.conductor;
  appendMessage(db, {
    messageId: newId("msg"), conversationId, role: "assistant", authorNodeId: nodeId, createdAt: at(), delivery: "accepted", blocks: [card],
  } as never, nextMessageSequence(db, conversationId));
}

const decideCard = (conversationId: string, card: { approvalId: string; operationDigest: string }, answer: object, headers?: Record<string, string>) =>
  request("POST", `/conversations/${conversationId}/approvals/${card.approvalId}/decide`, { digest: card.operationDigest, ...answer }, headers);

const FOR_GOOD = { decision: "granted", standing: "unisolated-commands" satisfies ApprovalStanding };

describe("the card a command raises on a computer that cannot isolate it", () => {
  it("offers the standing answer only when isolation is the only thing to ask about", async () => {
    const id = conversation("conv_offer");
    const { card } = await propose(createRunCommandTool(commandDeps(id)), id, "echo one > made.txt");
    expect(standingOffer(card!.operationDigest)).toBe("unisolated-commands");
    expect(card!.operationDescription.toLowerCase()).toContain("isolat");

    // The same question for another reason as well: a mode that asks before every change would have asked anyway.
    const asking = conversation("conv_asks_anyway");
    const strict = commandDeps(asking, { autonomy: () => ({ ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" }) });
    const other = await propose(createRunCommandTool(strict), asking, "echo one > made.txt");
    expect(other.card).toBeDefined();
    expect(standingOffer(other.card!.operationDigest)).toBeUndefined();
    expect(await decideCard(asking, other.card!, FOR_GOOD)).toMatchObject({ status: 409, body: { code: "STANDING_NOT_OFFERED" } });

    // And a computer that can isolate has nothing to ask.
    const held = conversation("conv_isolates");
    const isolates = commandDeps(held, { scopes: isolatingScopes({ resources: () => ownedResources([join(home, "work")]) }), run: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false }) });
    expect((await propose(createRunCommandTool(isolates), held, "echo one > made.txt")).card).toBeUndefined();
  });

  it("asks once in a conversation while nobody has answered, and again when its card was never shown", async () => {
    const id = conversation("conv_once");
    const tool = createRunCommandTool(commandDeps(id, { messageId: "msg_first" }));
    const first = await propose(tool, id, "echo one > made.txt", false);
    // A second command of the same answer, before that answer is saved.
    const second = await propose(tool, id, "echo two > made.txt", false);
    expect(second.card).toBeUndefined();
    expect(second.text).toMatch(/not run/iu);
    show(id, first.card!);
    // And of a later answer, by a session that never heard of the first.
    const later = createRunCommandTool(commandDeps(id, { messageId: "msg_later" }));
    expect((await propose(later, id, "echo three > made.txt")).card).toBeUndefined();

    // An answer that failed took its card with it: the question is asked again rather than pointing at nothing.
    const lost = conversation("conv_lost");
    const failed = await propose(createRunCommandTool(commandDeps(lost, { messageId: "msg_failed" })), lost, "echo one > made.txt", false);
    const again = await propose(createRunCommandTool(commandDeps(lost, { messageId: "msg_next" })), lost, "echo one > made.txt");
    expect(again.card).toBeDefined();
    expect(again.card!.approvalId).not.toBe(failed.card!.approvalId);
    expect(readInbox(services, at()).waiting).toHaveLength(1);
  });

  it("runs the one command on a plain yes, and still asks before the next", async () => {
    const id = conversation("conv_plain");
    const tool = createRunCommandTool(commandDeps(id));
    const { card } = await propose(tool, id, "echo one > made.txt");
    expect((await decideCard(id, card!, { decision: "granted" })).status).toBe(200);
    expect(existsSync(join(project, "made.txt"))).toBe(true);
    expect(policy().unisolatedCommands).not.toBe("run");
    expect((await propose(tool, id, "echo two > other.txt")).card).toBeDefined();
  });

  it("keeps the standing answer where Settings shows it, and carries on every conversation that waited", async () => {
    const [here, there] = [conversation("conv_here"), conversation("conv_there")];
    const { card } = await propose(createRunCommandTool(commandDeps(here)), here, "echo here > here.txt");
    await propose(createRunCommandTool(commandDeps(there)), there, "echo there > there.txt");
    // Both wait, and the list shows the question once.
    expect(readInbox(services, at()).waiting).toHaveLength(1);

    expect((await decideCard(here, card!, FOR_GOOD)).status).toBe(200);
    expect(policy().unisolatedCommands).toBe("run");
    expect(existsSync(join(project, "here.txt"))).toBe(true);
    await expect.poll(() => existsSync(join(project, "there.txt")), { timeout: 5_000 }).toBe(true);
    await expect.poll(() => heard.length, { timeout: 5_000 }).toBe(2);
    expect(readInbox(services, at()).waiting).toEqual([]);
    expect(linesOf(here)).toContain("cô lập");
    // From here on nothing is asked.
    const run: string[] = [];
    const next = commandDeps(here, { run: async (asked) => { run.push(asked.command); return { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false }; } });
    expect((await propose(createRunCommandTool(next), here, "echo next")).card).toBeUndefined();
    expect(run).toEqual(["echo next"]);
  });

  it("leaves the card of a program's risky command waiting when the person has asked to be asked about those since", async () => {
    const write = (key: string, value: unknown) =>
      writePolicyPreference({ db: services.runtime.db, now: at }, { principalId: owner(), key: key as never, value });
    expect(write("execution.mode", "autonomous")).toMatchObject({ ok: true });
    const [mine, programs] = [conversation("conv_mine"), conversation("conv_program")];
    const { card } = await propose(createRunCommandTool(commandDeps(mine)), mine, "echo mine > mine.txt");
    writeFileSync(join(project, "kept.txt"), "still here");
    const waiting = await propose(createRunCommandTool(commandDeps(programs, { origin: () => "mcp" })), programs, "rm -rf kept.txt");
    expect(standingOffer(waiting.card!.operationDigest)).toBe("unisolated-commands");
    expect(write("execution.machineTurns", "ask")).toMatchObject({ ok: true });

    expect((await decideCard(mine, card!, FOR_GOOD)).status).toBe(200);
    await expect.poll(() => heard.length, { timeout: 5_000 }).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(join(project, "kept.txt"))).toBe(true);
    // It is still the person's to allow, on its own card.
    expect((await decideCard(programs, waiting.card!, { decision: "granted" })).status).toBe(200);
    expect(existsSync(join(project, "kept.txt"))).toBe(false);
  });

  it("takes the standing answer from the owner's own screen only, together with a yes", async () => {
    const id = conversation("conv_who");
    const { card } = await propose(createRunCommandTool(commandDeps(id)), id, "echo one > made.txt");
    for (const surface of MACHINE_SURFACES) {
      const refused = await decideCard(id, card!, FOR_GOOD, { [MACHINE_SURFACE_HEADER]: surface });
      expect(refused.status).toBe(403);
    }
    expect((await decideCard(id, card!, { decision: "granted", standing: "everything" })).status).toBe(400);
    expect((await decideCard(id, card!, { decision: "denied", standing: "unisolated-commands" })).status).toBe(409);
    expect(policy().unisolatedCommands).not.toBe("run");
    expect(existsSync(join(project, "made.txt"))).toBe(false);
    // Nothing above decided it: the person still can.
    expect((await decideCard(id, card!, FOR_GOOD)).status).toBe(200);
  });
});

const verified = (): WorkerProcessResult => ({
  adapter: "fake", adapterVersion: "fake-1.0.0", stopReason: "settled", withheldCapabilities: [], usage: { turns: 1 },
  record: {
    runId: "run_fake", taskId: "task_fake", taskRevision: 0, executionNodeId: "node_test", leaseEpoch: 1, startedAt: at(), endedAt: at(),
    evidence: [{ kind: "file-diff", summary: "done", verdict: "verified", observedAt: at() }],
  },
});

describe("a background task that reaches a command this computer cannot isolate", () => {
  /** Every command a worker was let run, and every answer it was given. */
  let ran: string[];
  let answers: { taskId: string; kind: string; text: string }[];
  let briefs: string[];

  function dispatcher(change: Partial<TaskDispatcherDeps> = {}): void {
    ran = [];
    answers = [];
    briefs = [];
    const { conductor, runtime } = services;
    registerCapability({ db: runtime.db, nodeId: runtime.identity.nodeId }, {
      ...CONTROLLED_CODE_TASK, executionNodeId: runtime.identity.nodeId as never,
      readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true },
    });
    services.taskDispatch = createTaskDispatcher({
      conductor, projectRoots: () => [project], ownedRoots: () => [join(home, "work")], ownerPrincipalId: owner,
      commandDeps: () => commandDeps("conv_unused", {
        run: async ({ command }) => { ran.push(command); return { exitCode: 0, stdout: "ok", stderr: "", durationMs: 1, timedOut: false }; },
      }),
      runWorker: async (options) => {
        briefs.push(JSON.stringify(options.brief));
        for (const command of ["git status", "echo two"]) {
          const reply = (await options.onCommand?.({ command })) as { kind: string; text: string };
          answers.push({ taskId: options.brief.taskId, kind: reply.kind, text: reply.text });
          if (reply.kind === "refused") break;
        }
        return verified();
      },
      ...taskDispatchReports(services),
      onRunEnded: () => { releaseIsolationWaiters(services, at()); },
      ...change,
    });
  }

  function start(conversationId: string, origin: IntentOrigin = AUTOMATION): string {
    const { conductor, runtime } = services;
    const task = createTask(conductor, {
      conversationId: conversationId as ConversationId, goal: "tidy the project",
      principal: { principalId: owner(), kind: "user", nodeId: runtime.identity.nodeId } as unknown as Principal,
      origin, resources: [{ kind: "folder", path: project, access: "write" }],
    });
    applyTaskEvent(conductor, task.taskId, "resolve.start");
    advanceResolving(conductor, task.taskId, { kind: "ready", executionNodeId: runtime.identity.nodeId });
    applyTaskEvent(conductor, task.taskId, "dispatch.acknowledged");
    services.taskDispatch!.dispatch({ taskId: task.taskId, capabilityRef: CONTROLLED_CODE_TASK.ref, executionNodeId: runtime.identity.nodeId });
    return task.taskId;
  }

  const stateOf = (taskId: string) => getTask(services.runtime.db, taskId)?.state;
  const parked = async (taskId: string) => { await expect.poll(() => stateOf(taskId), { timeout: 5_000 }).toBe("waiting_approval"); };
  const approvalOf = (taskId: string) => oneRow<{ approval_id: string; operation_digest: string; operation_description: string; expires_at: string }>(
    services.runtime.db, "SELECT * FROM approvals WHERE task_id = ? ORDER BY rowid DESC LIMIT 1", taskId)!;
  const decideTask = (taskId: string, answer: object, headers?: Record<string, string>) => {
    const row = approvalOf(taskId);
    return request("POST", `/tasks/${taskId}/approvals/${row.approval_id}/decide`, { digest: row.operation_digest, ...answer }, headers);
  };

  it("waits in the inbox for a day instead of failing, and goes on after a yes without asking about its other commands", async () => {
    dispatcher();
    const id = conversation("conv_task");
    const taskId = start(id);
    await parked(taskId);
    expect(ran).toEqual([]);
    expect(answers).toHaveLength(1);
    const row = approvalOf(taskId);
    expect(row.operation_description).toContain("git status");
    expect(row.operation_description).toContain(project);
    expect(standingOffer(row.operation_digest)).toBe("unisolated-commands");
    expect(readInbox(services, at()).waiting).toMatchObject([{ kind: "task-approval", taskId, operationDigest: row.operation_digest }]);

    // Hours later, still waiting for whoever comes back.
    clock += 20 * 60 * 60_000;
    sweepExpired(services, at());
    expect(stateOf(taskId)).toBe("waiting_approval");

    expect(await decideTask(taskId, { decision: "granted" })).toMatchObject({ status: 200, body: { redispatched: true } });
    await expect.poll(() => stateOf(taskId), { timeout: 5_000 }).toBe("succeeded");
    expect(ran).toEqual(["git status", "echo two"]);
    expect(briefs).toHaveLength(2);
    expect(briefs[1]).toContain("earlier run of this task");
    // The yes was for this task: the next one asks for itself.
    expect(policy().unisolatedCommands).not.toBe("run");
    const next = start(id);
    await parked(next);
  });

  it("ends as refused after a no, and runs nothing", async () => {
    dispatcher();
    const taskId = start(conversation("conv_no"));
    await parked(taskId);
    expect((await decideTask(taskId, { decision: "denied" })).status).toBe(200);
    expect(stateOf(taskId)).toBe("failed");
    sweepExpired(services, at());
    await services.taskDispatch!.drain(5_000);
    expect(ran).toEqual([]);
  });

  it("asks once for every task that waits, and one standing answer starts them all, one after the other", async () => {
    dispatcher({ maxConcurrent: 1 });
    const id = conversation("conv_many");
    const tasks = [start(id), start(id), start(id)];
    for (const taskId of tasks) await parked(taskId);
    expect(readInbox(services, at()).waiting).toHaveLength(1);

    expect((await decideTask(tasks[0]!, FOR_GOOD, { [MACHINE_SURFACE_HEADER]: MACHINE_SURFACES[0] })).status).toBe(403);
    expect((await decideTask(tasks[0]!, FOR_GOOD)).status).toBe(200);
    expect(policy().unisolatedCommands).toBe("run");
    for (const taskId of tasks) await expect.poll(() => stateOf(taskId), { timeout: 5_000 }).toBe("succeeded");
    expect(ran).toHaveLength(6);
    expect(readInbox(services, at()).waiting).toEqual([]);
  });

  it("starts a task the person allowed once the one using the same executor has ended", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let hold = false;
    dispatcher({
      runWorker: async (options) => {
        if (hold) await gate;
        const reply = (await options.onCommand?.({ command: "git status" })) as { kind: string; text: string };
        answers.push({ taskId: options.brief.taskId, kind: reply.kind, text: reply.text });
        return verified();
      },
    });
    const id = conversation("conv_turns");
    const first = start(id);
    await parked(first);
    const waiting = start(id);
    await parked(waiting);
    hold = true;
    expect(await decideTask(first, { decision: "granted" })).toMatchObject({ body: { redispatched: true } });
    expect(await decideTask(waiting, { decision: "granted" })).toMatchObject({ body: { redispatched: false, waitsItsTurn: true } });
    expect(stateOf(waiting)).toBe("waiting_approval");
    release();
    for (const taskId of [first, waiting]) await expect.poll(() => stateOf(taskId), { timeout: 5_000 }).toBe("succeeded");
  });

  it("goes on when the person answers in Settings instead", async () => {
    dispatcher();
    const taskId = start(conversation("conv_settings"));
    await parked(taskId);
    expect((await request("PUT", `/preferences/${UNISOLATED_COMMANDS_KEY}`, { value: "run" })).status).toBe(200);
    await expect.poll(() => stateOf(taskId), { timeout: 5_000 }).toBe("succeeded");
    expect(ran).toEqual(["git status", "echo two"]);
  });

  it("starts an allowed task after a restart, from what is written down alone", async () => {
    dispatcher();
    const taskId = start(conversation("conv_restart"));
    await parked(taskId);
    const row = approvalOf(taskId);
    services.runtime.db.prepare("UPDATE approvals SET decision = 'granted' WHERE approval_id = ?").run(row.approval_id);
    dispatcher();
    sweepExpired(services, at());
    await expect.poll(() => stateOf(taskId), { timeout: 5_000 }).toBe("succeeded");
  });

  it("does not start a task that has been asked something else since", async () => {
    dispatcher();
    const taskId = start(conversation("conv_since"));
    await parked(taskId);
    // The person now wants to be asked before every change, so the task's own effect is a question too.
    setPreference({ db: services.runtime.db, now: at }, {
      principalId: owner(), key: "execution.policy", scope: "global", source: "user", value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" },
    });
    const before = approvalOf(taskId).approval_id;
    expect((await decideTask(taskId, { decision: "granted" })).status).toBe(200);
    await expect.poll(() => approvalOf(taskId).approval_id, { timeout: 5_000 }).not.toBe(before);
    await services.taskDispatch!.drain(5_000);
    for (let round = 0; round < 3; round += 1) sweepExpired(services, at());
    await services.taskDispatch!.drain(5_000);
    expect(allRows(services.runtime.db, "SELECT 1 FROM approvals WHERE task_id = ?", taskId)).toHaveLength(2);
    expect(stateOf(taskId)).toBe("waiting_approval");
    expect(ran).toEqual([]);
  });

  it("refuses the command of a routine that only the built-in worker may run, rather than asking", async () => {
    dispatcher();
    const { runtime } = services;
    registerCapability({ db: runtime.db, nodeId: runtime.identity.nodeId }, {
      ...CONTROLLED_CODE_TASK, executionNodeId: runtime.identity.nodeId as never,
      readiness: { installed: true, loaded: true, authenticated: false, authorized: false, healthy: false },
    });
    const taskId = start(conversation("A routine"));
    await expect.poll(() => answers.length, { timeout: 5_000 }).toBeGreaterThan(0);
    await services.taskDispatch!.drain(5_000);

    expect(answers[0]).toMatchObject({ kind: "refused" });
    expect(answers[0]!.text).toContain("needs a person");
    expect(ran).toEqual([]);
    expect(stateOf(taskId)).not.toBe("waiting_approval");
    expect(approvalOf(taskId)).toBeUndefined();
  });

  it("still refuses at once what needs a person for another reason", async () => {
    dispatcher({
      runWorker: async (options) => {
        const reply = (await options.onCommand?.({ command: "git push origin main" })) as { kind: string; text: string };
        answers.push({ taskId: options.brief.taskId, kind: reply.kind, text: reply.text });
        return verified();
      },
    });
    expect(writePolicyPreference({ db: services.runtime.db, now: at }, { principalId: owner(), key: UNISOLATED_COMMANDS_KEY, value: "ask" })?.ok).toBe(true);
    const taskId = start(conversation("conv_push"));
    await expect.poll(() => stateOf(taskId), { timeout: 5_000 }).not.toBe("running");
    await services.taskDispatch!.drain(5_000);
    expect(answers[0]).toMatchObject({ kind: "refused" });
    expect(stateOf(taskId)).not.toBe("waiting_approval");
    expect(allRows(services.runtime.db, "SELECT 1 FROM approvals WHERE task_id = ?", taskId)).toEqual([]);
  });
});

describe("a node nobody has used yet", () => {
  /** Everything that asks the person to allow something: the approvals, the cards in the conversations, what waits. */
  const asked = () => ({
    approvals: allRows(services.runtime.db, "SELECT approval_id FROM approvals").length,
    cards: allRows<{ document: string }>(services.runtime.db, "SELECT document FROM messages")
      .flatMap(({ document }) => (JSON.parse(document) as { blocks: { type: string }[] }).blocks)
      .filter(({ type }) => type === "approval-card" || type === "question-card" || type === "credential-card").length,
    waiting: readInbox(services, at()).waiting.length,
  });
  /** What a page reads before anybody has touched it. */
  async function open(): Promise<void> {
    for (const path of ["/node", "/readiness", "/environment", "/preferences", "/autonomy", "/voice/capabilities", "/workspace", "/conversations", "/inbox", "/suggestions"]) {
      expect((await request("GET", path)).status, path).toBe(200);
    }
  }

  it("asks nothing when it starts, is opened and answers, and one thing once when the first command needs it", async () => {
    const none = { approvals: 0, cards: 0, waiting: 0 };
    await open();
    expect(asked()).toEqual(none);
    const made = await request("POST", "/conversations", { title: "Lần đầu" });
    expect(made.status).toBe(201);
    const id = (made.body["conversation"] as { conversationId: string } | undefined)?.conversationId ?? String(made.body["conversationId"]);
    for (const text of ["Chào Clark", "Tóm tắt giúp mình ba ý"]) {
      expect((await request("POST", `/conversations/${id}/messages`, { text })).status).toBeLessThan(300);
    }
    expect(heard).toHaveLength(2);
    expect(asked()).toEqual(none);

    // The first thing that does need the person's word is asked once, however often it is tried and the page is opened.
    const once = { approvals: 1, cards: 1, waiting: 1 };
    for (const command of ["echo one > made.txt", "echo one > made.txt", "echo two > made.txt"]) {
      await propose(createRunCommandTool(commandDeps(id)), id, command);
      await open();
      expect(asked(), command).toEqual(once);
    }
    services.runtime.close();
    services = bootNodeServices({ dataDir: join(home, "node"), label: "Isolation question" });
    gateway = { ...gateway, services };
    await open();
    expect(asked()).toEqual(once);
  });
});
