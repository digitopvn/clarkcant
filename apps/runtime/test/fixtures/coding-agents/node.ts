import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  CODING_AGENT_POSTURE_PREFERENCE, DEFAULT_EXECUTION_POLICY_CONFIG, conversationIdSchema, inboxResponseSchema,
  type AttachmentRef, type CodingAgentPosture, type ExecutionPolicyConfig, type MessageRecord,
} from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, writeRegisteredPreference } from "@clarkcant/core";
import { appendMessage, codingAgentRunForTask, createConversation, getTask, insertAttachment, messagesSince, nextMessageSequence } from "@clarkcant/storage";

import { attachmentRefFromRecord } from "../../../src/attachments.ts";
import { writeBlob } from "../../../src/blobs.ts";
import { releaseFollowUps } from "../../../src/coding-agents/follow-up.ts";
import { createCodingAgentHost } from "../../../src/coding-agents/host.ts";
import { createCodingAgentTool } from "../../../src/coding-agents/tool.ts";
import { indexDirectoryPath } from "../../../src/project-finder.ts";
import { type GatewayRequest, type GatewayResponse, handleRequest } from "../../../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../../../src/services.ts";
import { createTaskDispatcher, type TaskDispatcherDeps } from "../../../src/task-dispatch.ts";
import { taskDispatchReports } from "../../../src/task-reporting.ts";
import { createWorkJournal, type NodeWorkJournal } from "../../../src/work-journal.ts";
import { removeTestDirectory } from "../../../../../tools/test-cleanup.ts";
import { installFakeAgents } from "./index.ts";

export const conversationId = conversationIdSchema.parse("conv_agents");

/** Git as a test runs it: nothing of the machine's own configuration, and an author that is nobody. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd, windowsHide: true, encoding: "utf8",
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_EMAIL: "test@example.invalid" },
  }).trim();
}

export async function until<T>(what: string, look: () => T | undefined | false, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = look();
    if (found !== undefined && found !== false) return found;
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/**
 * What becomes of the agent of a node that went down. On Linux and macOS the next start can prove the process is its own
 * and ends it. Windows gives no such proof, so there the stand-in goes the way an agent does whose node's pipes closed.
 */
export async function goesWithItsNode(pid: number): Promise<void> {
  if (process.platform !== "win32") return;
  process.kill(pid);
  await until("the agent has gone", () => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });
}

/**
 * A real node over a real repository, with stand-in agents installed: the dispatcher, storage, worktrees, routes and
 * tool a person's message goes through, and only the agents' own programs replaced.
 */
export function agentNode(options: {
  installed?: Parameters<typeof installFakeAgents>[1]; dispatcher?: Partial<TaskDispatcherDeps>;
  /** What the owner chose in Settings before anything else. Without it, they chose nothing. */
  posture?: CodingAgentPosture;
} = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-agents-")));
  const fake = installFakeAgents(join(dir, "agents"), options.installed);
  const project = join(dir, "projects", "Atlas");
  mkdirSync(project, { recursive: true });
  git(project, "init", "--initial-branch=main");
  writeFileSync(join(project, "account.ts"), "export function getUserId() { return 1; }\n");
  git(project, "add", "account.ts");
  git(project, "commit", "-m", "initial");

  const open = (): NodeServices => {
    const services = bootNodeServices({ dataDir: join(dir, "node"), label: "coding agents" });
    services.projects = { ...services.conductor, home: () => dir, roots: () => [join(dir, "projects")], ignore: () => [] };
    return services;
  };
  let services = open();
  let journal: NodeWorkJournal;
  let told = 0;

  const wire = (): void => {
    const { runtime, conductor } = services;
    journal = createWorkJournal({ db: runtime.db, nodeId: conductor.nodeId });
    const codingAgents = createCodingAgentHost(services, fake.source);
    services.codingAgents = codingAgents;
    services.taskDispatch = createTaskDispatcher({
      conductor, codingAgents, ...taskDispatchReports(services), onRunEnded: () => { releaseFollowUps(services); }, scheduledProjects: services.projects,
      ownerPrincipalId: () => runtime.identity.ownerPrincipalId, ownedRoots: () => [join(dir, "projects"), runtime.dataDir],
      projectRoots: () => services.projects.roots(), worktreesDir: () => join(runtime.dataDir, "worktrees"), journal, ...options.dispatcher,
    });
  };
  wire();
  if (options.posture !== undefined) {
    writeRegisteredPreference(services.conductor, {
      principalId: services.runtime.identity.ownerPrincipalId, key: CODING_AGENT_POSTURE_PREFERENCE, value: options.posture, source: "user",
    });
  }
  if (!indexDirectoryPath(services.projects, project).ok) throw new Error("The project was not indexed.");
  createConversation(services.runtime.db, {
    conversationId, homeNodeId: services.conductor.nodeId, at: services.conductor.now(),
  });

  /** What the person says, by hand or by voice. */
  const say = (
    text: string, from: Pick<MessageRecord, "surface" | "origin"> = { surface: "composer", origin: "person" }, files: readonly AttachmentRef[] = [],
  ): string => {
    const { runtime: { db, identity }, conductor } = services;
    const messageId = `msg_said_${++told}`;
    appendMessage(db, {
      messageId, conversationId, authorNodeId: identity.nodeId, authorPrincipalId: identity.ownerPrincipalId, role: "user",
      ...from, delivery: "accepted", createdAt: conductor.now(), blocks: [
        { type: "text", format: "plain", content: text, streaming: false }, ...files.map((attachment) => ({ type: "attachment", attachment })),
      ],
    } as Parameters<typeof appendMessage>[1], nextMessageSequence(db, conversationId));
    return messageId;
  };
  /** A file the person has in the composer, as any upload stores it. */
  const attach = (filename: string, bytes: Buffer | string, mime = "text/plain"): AttachmentRef => {
    const { runtime: { db, dataDir, identity }, conductor } = services;
    const content = Buffer.from(bytes);
    const blob = writeBlob({ dataDir, bytes: content, extension: mime === "image/png" ? "png" : "txt" });
    const record = {
      attachmentId: conductor.newId("att"), principalId: identity.ownerPrincipalId, conversationId, filename, mime,
      kind: mime.startsWith("image/") ? "image" as const : "text" as const, sizeBytes: content.length, sha256: blob.digest,
      blobPath: blob.blobPath, createdAt: conductor.now(),
    };
    insertAttachment(db, record);
    return attachmentRefFromRecord(record);
  };
  const call = async (messageId: string, params: Record<string, unknown>, origin: "person" | "widget" = "person"): Promise<string> => {
    const tool = createCodingAgentTool({
      services: () => services, conversationId, principalId: services.runtime.identity.ownerPrincipalId,
      origin: () => origin as "person", userMessageId: () => messageId, signal: () => new AbortController().signal,
    });
    return (await tool.execute(params, {} as never)).text;
  };
  /** One message and the one call the model makes for it. */
  const ask = (text: string, params: Record<string, unknown>): Promise<string> => call(say(text), params);
  const started = async (text: string, params: Record<string, unknown>): Promise<string> => {
    const answer = await ask(text, params);
    const taskId = /as (task_agent_[0-9a-f]{64})/u.exec(answer)?.[1];
    if (taskId === undefined) throw new Error(`Nothing was started: ${answer}`);
    return taskId;
  };

  const nodeRequest = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<GatewayResponse> => {
    const [pathname = path, search = ""] = path.split("?");
    const request: GatewayRequest = {
      method, path: pathname, query: Object.fromEntries(new URLSearchParams(search)), body: body === undefined ? "" : JSON.stringify(body),
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...headers },
    };
    return handleRequest({ services, now: services.conductor.now }, request);
  };

  return {
    dir, project, fake, say, attach, call, ask, started,
    get services() { return services; },
    get journal() { return journal; },
    get db() { return services.runtime.db; },
    get dispatcher() {
      if (services.taskDispatch === undefined) throw new Error("No dispatcher.");
      return services.taskDispatch;
    },
    task: (taskId: string) => getTask(services.runtime.db, taskId),
    run: (taskId: string) => codingAgentRunForTask(services.runtime.db, taskId),
    worktree: (taskId: string): string | undefined => {
      const found = git(project, "worktree", "list", "--porcelain").split("\n\n")
        .map((entry) => entry.split("\n")).find((entry) => entry.some((line) => line.startsWith("branch ") && line.includes(taskId)))?.[0]?.slice("worktree ".length);
      // Git writes "/" on every system.
      return found === undefined ? undefined : resolve(found);
    },
    settled: (taskId: string) => until(`${taskId.slice(0, 20)} settles`, () => {
      const task = getTask(services.runtime.db, taskId);
      return task !== undefined && ["succeeded", "failed", "cancelled", "uncertain"].includes(task.state) &&
        services.taskDispatch?.holds(taskId) === false && task;
    }, 30_000),
    /** Everything the node said in the conversation. */
    said: (): string => messagesSince(services.runtime.db, conversationId, 0).filter(({ role }) => role === "assistant")
      .flatMap(({ blocks }) => blocks).map((block) => (block.type === "text" ? block.content : JSON.stringify(block))).join("\n"),
    cards: () => messagesSince(services.runtime.db, conversationId, 0).flatMap(({ blocks }) => blocks)
      .flatMap((block) => (block.type === "task-summary-card" ? [block] : [])),
    request: nodeRequest,
    /** What waits for the person, as the inbox shows it. */
    waiting: async () => inboxResponseSchema.parse((await nodeRequest("GET", "/inbox")).body).waiting,
    /** The person's own answer to one waiting item. */
    decide: (item: { taskId: string; approvalId: string; operationDigest: string }, decision: "granted" | "denied") =>
      nodeRequest("POST", `/tasks/${item.taskId}/approvals/${item.approvalId}/decide`, { decision, digest: item.operationDigest }),
    policy(rules: { effectCategory: string; decision: "deny" | "ask" }[], mode: ExecutionPolicyConfig["mode"] = DEFAULT_EXECUTION_POLICY_CONFIG.mode) {
      const written = writeRegisteredPreference(services.conductor, {
        principalId: services.runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode, rules },
      });
      if (!written.ok) throw new Error(written.message);
    },
    /** The node goes away under whatever it was doing, and a new one opens the same data. */
    restart(before?: (closed: NodeServices) => void): NodeServices {
      before?.(services);
      services.runtime.close();
      services = open();
      return services;
    },
    wire,
    async close() {
      services.taskDispatch?.close();
      services.taskDispatch?.stopAll();
      await services.taskDispatch?.drain(30_000);
      if (services.runtime.db.isOpen) services.runtime.close();
      await removeTestDirectory(dir);
    },
  };
}

export type AgentNode = ReturnType<typeof agentNode>;
