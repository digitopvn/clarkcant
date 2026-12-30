import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ConversationId, ExecutionPolicyConfig, Instant } from "@clarkcant/contracts";
import { DEFAULT_EXECUTION_POLICY_CONFIG, type CapabilityRef } from "@clarkcant/contracts";
import { advanceResolving, applyTaskEvent, createTask, requestApproval } from "@clarkcant/core";
import {
  allRows, appendMessage, createConversation, getTask, nextMessageSequence, nodeStoreSecretBackend, putSecretMetadata,
} from "@clarkcant/storage";

import { recoverNodeTasks } from "../src/bootstrap/work-bootstrap.ts";
import { type CommandToolDeps, createRunCommandTool } from "../src/node-tools.ts";
import { ownedResources } from "../src/preflight.ts";
import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { unisolatingScopes } from "./scope-fixtures.ts";

/**
 * What an approval leads to: the command runs with the secret its card named, a use that fails still answers the card,
 * and a task allowed just before the node went down is started by the next boot.
 */

const SECRET_VALUE = "fixture-value-that-must-stay-in-the-child";

let home: string;
let project: string;
let services: NodeServices;
let gateway: GatewayDeps;

const at = (): Instant => new Date().toISOString() as Instant;
const owner = (): string => services.runtime.identity.ownerPrincipalId;

beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-approval-execution-")));
  project = join(home, "work", "atlas");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "package.json"), "{}");
  services = bootNodeServices({ dataDir: join(home, "node"), label: "Approval execution" });
  gateway = { services, now: at, newConversationId: () => services.conductor.newId("conv") };
});

afterEach(async () => {
  if (services.runtime.db.isOpen) services.runtime.close();
  await removeTestDirectory(home);
});

function conversation(id: string): string {
  createConversation(services.runtime.db, { conversationId: id as ConversationId, homeNodeId: services.runtime.identity.nodeId, at: at() });
  return id;
}

const linesOf = (conversationId: string): string =>
  allRows<{ document: string }>(services.runtime.db, "SELECT document FROM messages WHERE conversation_id = ? ORDER BY sequence", conversationId)
    .map((row) => row.document).join("\n");

function commandDeps(): CommandToolDeps {
  const { newId } = services.conductor;
  const policy: ExecutionPolicyConfig = { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" };
  const resources = () => ownedResources([join(home, "work")]);
  return {
    approvals: () => services.conductor, autonomy: () => policy, resources,
    scopes: unisolatingScopes({ resources }), fallbackCwd: () => project, newId: () => newId("op"), language: () => "en",
    guardrails: async () => ({ status: "allow" }),
    broker: { withSecret: () => { throw new Error("unused"); }, headersFor: () => { throw new Error("unused"); },
      environmentFor: () => { throw new Error("nothing may be read before the person approves"); } },
  };
}

async function proposeAndApprove(conversationId: string, command: string) {
  const result = await createRunCommandTool(commandDeps()).execute({ command, cwd: project, secretRef: "github_token" });
  const card = result["hostCard"] as { approvalId: string; operationDigest: string; operationDescription: string; payload: string };
  const { db, identity, localToken } = { ...services.runtime, localToken: services.runtime.identity.localToken };
  appendMessage(db, {
    messageId: services.conductor.newId("msg"), conversationId, role: "assistant", authorNodeId: identity.nodeId,
    createdAt: at(), delivery: "accepted", blocks: [card],
  } as never, nextMessageSequence(db, conversationId));
  const response = await handleRequest(gateway, {
    method: "POST", path: `/conversations/${conversationId}/approvals/${card.approvalId}/decide`, query: {},
    headers: { authorization: `Bearer ${localToken}` },
    body: JSON.stringify({ digest: card.operationDigest, decision: "granted" }),
  });
  return { card, status: response.status, body: response.body };
}

function storeSecret(): void {
  putSecretMetadata(services.runtime.db, {
    secretId: "secret_github_token", principalId: owner(), name: "github_token", description: "GitHub PAT", kind: "token",
    backend: "node-store", backendRef: "github_token", allowedConsumers: ["command:printf"], injectionPolicy: "process-env", at: at(),
  });
  nodeStoreSecretBackend(services.runtime.db, owner()).write("github_token", SECRET_VALUE, at());
}

describe("approving a command that names a secret", () => {
  it("names the secret on the card, gives it to the command, and never writes its value down", async () => {
    storeSecret();
    const id = conversation("conv_secret");
    const { card, status, body } = await proposeAndApprove(id, `printf %s "$GITHUB_TOKEN" > seen.txt`);

    expect(card.operationDescription).toContain("github_token");
    expect(JSON.parse(card.payload)).toMatchObject({ secretRef: "github_token", secretEnvVar: "GITHUB_TOKEN" });
    expect(status).toBe(200);
    expect(readFileSync(join(project, "seen.txt"), "utf8")).toBe(SECRET_VALUE);
    expect(linesOf(id)).not.toContain(SECRET_VALUE);
    expect(JSON.stringify(body)).not.toContain(SECRET_VALUE);
    expect(allRows(services.runtime.db, "SELECT 1 FROM audit_log WHERE kind = 'secret-use'")).toHaveLength(1);
  });

  it("answers the card with a failed receipt when the approved operation cannot run", async () => {
    const id = conversation("conv_no_secret");
    const { card, status } = await proposeAndApprove(id, `printf %s "$GITHUB_TOKEN" > seen.txt`);

    expect(status).toBe(409);
    const lines = linesOf(id);
    expect(lines).toContain("SECRET_NOT_FOUND");
    expect(lines).toContain(`"approvalId":"${card.approvalId}","decision":"granted"`);
    expect(lines).toContain('"status":"failed"');
  });
});

describe("a task allowed just before the node went down", () => {
  it("is queued by the next boot, with the approval that allowed it", () => {
    const conversationId = conversation("conv_resume");
    const nodeId = services.runtime.identity.nodeId;
    const principal = { principalId: owner(), kind: "user" as const, nodeId: nodeId as never };
    const task = createTask(services.conductor, { conversationId: conversationId as ConversationId, goal: "write", principal });
    applyTaskEvent(services.conductor, task.taskId, "resolve.start");
    advanceResolving(services.conductor, task.taskId, { kind: "ready", executionNodeId: nodeId });
    applyTaskEvent(services.conductor, task.taskId, "dispatch.acknowledged");
    const approval = requestApproval(services.conductor, {
      taskId: task.taskId, operationDigest: `sha256:task-effect:${task.taskId}:demo.write@1`,
      operationDescription: "write", effectCategory: "local-write", ttlMs: 60_000,
    });
    services.runtime.db.prepare("UPDATE approvals SET decision = 'granted', decided_at = ? WHERE approval_id = ?")
      .run(at(), approval.approvalId);
    const queued: unknown[] = [];
    services.taskDispatch = { dispatch: (job: unknown) => { queued.push(job); return true; } } as never;

    const report = recoverNodeTasks(services, "boot-next");

    expect(report).toMatchObject({ resumed: 1, uncertainTasks: 0 });
    expect(queued).toEqual([{
      taskId: task.taskId, capabilityRef: "demo.write@1" as CapabilityRef, executionNodeId: nodeId,
      authorizedByApprovalId: approval.approvalId,
    }]);
    expect(getTask(services.runtime.db, task.taskId)?.state).toBe("running");
  });
});
