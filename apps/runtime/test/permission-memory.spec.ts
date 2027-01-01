import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type ConversationId, type ExecutionPolicyConfig, type Instant, MACHINE_SURFACES, MACHINE_SURFACE_HEADER, isPersonOnlyRoute,
} from "@clarkcant/contracts";
import { type ModelTurnReply, readExecutionPolicy } from "@clarkcant/core";
import { allRows, appendMessage, createConversation, nextMessageSequence } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { writePolicyPreference } from "../src/autonomy-settings.ts";
import { type GatewayDeps, handleRequest } from "../src/gateway.ts";
import { type CommandToolDeps, createRunCommandTool } from "../src/node-tools.ts";
import { ownedResources } from "../src/preflight.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { isolatingScopes } from "./scope-fixtures.ts";

/*
 * An approved command is started by the route, not by the tool a test builds. It is held to the same faked isolation
 * here, and never really started: a machine that cannot isolate (Windows) would refuse a card worded as isolated.
 */
vi.mock("../src/run-command.ts", async (original) => {
  const real = await original<typeof import("../src/run-command.ts")>();
  const { isolatingScopes: isolating } = await import("./scope-fixtures.ts");
  return {
    ...real,
    runApprovedCommand: (input: Parameters<typeof real.runApprovedCommand>[0]) =>
      real.runApprovedCommand({
        ...input,
        scopes: isolating({ resources: () => input.resources }),
        run: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false }),
      }),
  };
});

/**
 * A yes a person asks to have remembered, from the card to the next command and back again when they revoke it.
 */

const said = (text: string): ModelTurnReply => ({ text, segments: [{ kind: "text", text }], provider: "test-provider", model: "test-model", elapsedMs: 1 });

let home: string;
let project: string;
let services: NodeServices;
let gateway: GatewayDeps;
let clock: number;
let ran: string[];

const at = (): Instant => new Date(clock).toISOString() as Instant;
const owner = (): string => services.runtime.identity.ownerPrincipalId;

beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-permission-memory-")));
  project = join(home, "work", "atlas");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "package.json"), "{}");
  services = bootNodeServices({ dataDir: join(home, "node"), label: "Permission memory" });
  clock = Date.now();
  ran = [];
  services.conductor = {
    ...services.conductor, now: at,
    respondWithModel: async () => { return said("Going on."); },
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
    scopes: isolatingScopes({ resources: () => ownedResources([join(home, "work")]) }),
    fallbackCwd: () => project, guardrails: async () => ({ status: "allow" }), newId: () => newId("op"), language: () => "en",
    grants: () => ({ db: services.runtime.db, principalId: owner(), now: at }),
    run: async (asked) => { ran.push(asked.command); return { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false }; },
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

type Card = { approvalId: string; operationDigest: string; remember?: { scopes: string[] } };
const guard = (): void => {
  const written = writePolicyPreference({ db: services.runtime.db, now: at }, { principalId: owner(), key: "execution.mode" as never, value: "guarded" });
  expect(written).toMatchObject({ ok: true });
};
const ask = async (conversationId: string, command: string, change: Partial<CommandToolDeps> = {}) =>
  (await propose(createRunCommandTool(commandDeps(conversationId, change)), conversationId, command)).card as Card | undefined;
const grants = async (): Promise<{ grantId: string }[]> => (await request("GET", "/permission-grants")).body["grants"] as { grantId: string }[];

describe("remembering a permission", () => {
  beforeEach(guard);

  it("asks, remembers for this folder, runs the next without asking, and asks again once revoked", async () => {
    const id = conversation("conv_remember");
    const card = await ask(id, "git push origin main");
    expect(card?.remember?.scopes).toEqual(["session", "standing"]);
    expect(ran).toEqual([]);
    expect((await decideCard(id, card!, { decision: "granted", remember: "standing" })).status).toBe(200);
    const other = conversation("conv_later");
    expect(await ask(other, "git push origin main")).toBeUndefined();
    expect(ran).toEqual(["git push origin main"]);
    // Any other words are a new question.
    expect(await ask(other, "git push origin feature")).toBeDefined();
    // A forced push is another kind of act, and a remembered push never covers it.
    const forced = await ask(other, "git push --force origin main");
    expect(forced).toBeDefined();
    expect(forced!.remember).toBeUndefined();

    const [grant] = await grants();
    expect((await request("DELETE", `/permission-grants/${grant!.grantId}`)).status).toBe(200);
    expect(await grants()).toEqual([]);
    expect(await ask(conversation("conv_after"), "git push origin main")).toBeDefined();
  });

  it("remembers nothing on a plain yes or a no", async () => {
    const id = conversation("conv_plain");
    expect((await decideCard(id, (await ask(id, "git push origin main"))!, { decision: "granted" })).status).toBe(200);
    expect(await grants()).toEqual([]);
    const next = (await ask(id, "git push origin main"))!;
    expect((await decideCard(id, next, { decision: "denied", remember: "standing" })).status).toBe(409);
    expect(await grants()).toEqual([]);
  });

  it("takes remember from the owner's own screen only, and only where the card offered it", async () => {
    const id = conversation("conv_who");
    const card = (await ask(id, "git push origin main"))!;
    for (const surface of MACHINE_SURFACES) {
      const refused = await decideCard(id, card, { decision: "granted", remember: "standing" }, { [MACHINE_SURFACE_HEADER]: surface });
      expect(refused.status, surface).toBe(403);
    }
    expect((await decideCard(id, card, { decision: "granted", remember: "forever" })).status).toBe(400);
    const destructive = (await ask(id, "rm -rf build"))!;
    expect(destructive.remember).toBeUndefined();
    expect(await decideCard(id, destructive, { decision: "granted", remember: "standing" }))
      .toMatchObject({ status: 409, body: { code: "REMEMBER_NOT_OFFERED" } });
    expect(await grants()).toEqual([]);
    expect(ran).toEqual([]);
  });

  it("says in /policy that everything is denied, and offers no mode to switch to", async () => {
    const id = conversation("conv_denied");
    expect((await request("POST", "/autonomy", { settings: { executionPolicy: "deny" } })).status).toBe(200);
    expect((await request("POST", `/conversations/${id}/messages`, { text: "/policy" })).status).toBe(200);
    expect(linesOf(id)).toContain("mode-deny");
    expect(linesOf(id)).not.toContain('"kind":"set-execution-mode"');
  });

  it("lists what is remembered for /policy, each with a way to revoke it", async () => {
    const id = conversation("conv_policy");
    await decideCard(id, (await ask(id, "git push origin main"))!, { decision: "granted", remember: "standing" });
    const sent = await request("POST", `/conversations/${id}/messages`, { text: "/policy" });
    expect(sent.status).toBe(200);
    const [grant] = await grants();
    expect(linesOf(id)).toContain(`"kind":"revoke-permission","grantId":"${grant!.grantId}"`);
    // The two modes not in force are offered to a press, and the one in force is marked and not.
    expect(linesOf(id).match(/"kind":"set-execution-mode"/gu)).toHaveLength(2);
    expect(linesOf(id)).toContain('"current":true');
    expect(isPersonOnlyRoute("PUT", "/preferences/execution.mode")).toBe(true);
  });
});
