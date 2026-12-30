import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  COMPOSER_SURFACE_HEADER,
  contractError,
  ContractViolation,
  DEFAULT_EXECUTION_POLICY_CONFIG,
  MODEL_DATA_CLASS_UNAVAILABLE,
  type Instant,
  type MessageBlock,
} from "@clarkcant/contracts";
import type { ModelTurnInput, ModelTurnReply } from "@clarkcant/core";
import { allRows } from "@clarkcant/storage";

import { sweepExpired } from "../src/expiry-notices.ts";
import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { waitingItems } from "../src/inbox.ts";
import { createMapTilesTool } from "../src/map-tiles-tool.ts";
import { bootNodeServices, buildTimeline, type NodeServices } from "../src/services.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * What a person's answer to a card leads to: the turn that carries on after an approval, a refusal or a saved secret,
 * and the way on from a message that was not sent for its data class.
 */

const SECRET_VALUE = "sk-fixture-value-that-must-never-reach-a-model";
const PROVIDER = { origin: "https://tiles.example", template: "/{z}/{x}/{y}.png", attribution: "© Example", maxZoom: 17 };

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let conversationId: string;
let asked: ModelTurnInput[];
let reply: (input: ModelTurnInput) => Promise<ModelTurnReply["segments"]>;
let clock: number;

const at = (): Instant => new Date(clock).toISOString() as Instant;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-continuation-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  clock = Date.now();
  asked = [];
  reply = async () => [{ kind: "text", text: "Xong." }];
  services.conductor.respondWithModel = async (input) => {
    asked.push(input);
    return { text: "Xong.", segments: await reply(input), provider: "test-provider", model: "test-model", elapsedMs: 5 };
  };
  deps = { services, now: at };
  const created = await request("POST", "/conversations", { title: "continuation" });
  conversationId = (created.body as { conversationId: string }).conversationId;
});

afterEach(async () => {
  services.runtime.close();
  await removeTestDirectory(dir);
});

function request(method: string, path: string, body?: unknown): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    // The composer's own mark: these are the person's messages and presses.
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: "composer" },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

const say = (text: string): Promise<GatewayResponse> => request("POST", `/conversations/${conversationId}/messages`, { text });

const messages = () => buildTimeline(services, { conversationId }).messages as unknown as {
  messageId: string;
  role: string;
  hostWritten?: { cause?: string };
  blocks: Record<string, unknown>[];
}[];

function blockOf<T extends MessageBlock["type"]>(type: T): Extract<MessageBlock, { type: T }> {
  const found = messages().flatMap((message) => message.blocks).find((block) => block.type === type);
  if (found === undefined) throw new Error(`no ${type} in the conversation`);
  return found as unknown as Extract<MessageBlock, { type: T }>;
}

const stored = (): string =>
  allRows<{ document: string }>(services.runtime.db, "SELECT document FROM messages").map((row) => row.document).join("\n");

/** A turn in which the model proposes map tiles and the host puts its approval card in the reply. */
async function proposeTiles() {
  reply = async () => {
    const tool = createMapTilesTool({
      deps: () => ({
        db: services.runtime.db,
        nodeId: services.runtime.identity.nodeId,
        now: at,
        newId: services.conductor.newId,
        principalId: services.runtime.identity.ownerPrincipalId,
      }),
      conversationId,
      channel: () => "chat",
    });
    const proposed = await tool.execute({ action: "set", ...PROVIDER });
    return [{ kind: "host-card", block: proposed.hostCard as unknown as Record<string, unknown> }];
  };
  const set = await request("PUT", "/preferences/execution.policy", { value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "ask" } });
  expect(set.status).toBe(200);
  await say("đổi nền bản đồ");
  reply = async () => [{ kind: "text", text: "Tiếp tục." }];
  return blockOf("approval-card");
}

const decide = (card: { approvalId: string; operationDigest: string }, decision: "granted" | "denied", note?: string) =>
  request("POST", `/conversations/${conversationId}/approvals/${card.approvalId}/decide`, {
    decision,
    digest: card.operationDigest,
    ...(note === undefined ? {} : { note }),
  });

describe("after an approval card is answered", () => {
  it("carries on with the receipt when a model's turn asked", async () => {
    const card = await proposeTiles();
    expect((await decide(card, "granted")).status).toBe(200);

    expect(asked).toHaveLength(2);
    expect(asked[1]?.text).toContain("Thao tác đã được duyệt");
    expect(asked[1]?.data).toBeTruthy();
    expect(messages().some((message) => message.role === "user" && message.hostWritten !== undefined)).toBe(true);
  });

  it("tells the model of a refusal and its reason, and changes nothing", async () => {
    const card = await proposeTiles();
    expect((await decide(card, "denied", "không muốn gọi máy chủ ngoài")).status).toBe(200);

    expect(asked).toHaveLength(2);
    expect(asked[1]?.note).toContain("không muốn gọi máy chủ ngoài");
    expect(messages().find((message) => message.hostWritten !== undefined)?.hostWritten?.cause).toBe("denied");
    expect((await request("GET", "/map-tiles")).body).toMatchObject({ provider: null });
    expect((await decide(card, "granted")).status).toBe(409);
  });
});

describe("after a secret is saved on its card", () => {
  const card = (expiresAt: Instant) => ({
    type: "credential-card",
    owner: "host",
    requestId: "cred_test",
    purpose: "Khoá để thử",
    destination: "vault-node",
    fields: [{ name: "fixture_key", label: "Khoá", masked: true, hostOwned: true }],
    expiresAt,
  });

  async function askForSecret(ttlMs = 60_000) {
    reply = async () => [{ kind: "host-card", block: card(new Date(clock + ttlMs).toISOString() as Instant) }];
    await say("cần khoá");
    reply = async () => [{ kind: "text", text: "Tiếp tục." }];
  }

  const save = () =>
    request("POST", "/credentials", { requestId: "cred_test", fields: [{ name: "fixture_key", value: SECRET_VALUE }] });

  it("carries on once, without the value anywhere a model or the transcript can read it", async () => {
    await askForSecret();
    expect(waitingItems(services, at()).some((item) => item.kind === "credential-request")).toBe(true);

    expect((await save()).body).toMatchObject({ ok: true, resumed: true });
    await expect.poll(() => messages().filter((message) => message.hostWritten?.cause === "secret-saved").length).toBe(1);
    await expect.poll(() => asked.length).toBe(2);
    expect(asked[1]?.note).toContain('secretRef "fixture_key"');
    expect(JSON.stringify(asked)).not.toContain(SECRET_VALUE);
    expect(stored()).not.toContain(SECRET_VALUE);
    expect(waitingItems(services, at()).some((item) => item.kind === "credential-request")).toBe(false);

    expect((await save()).body).toMatchObject({ resumed: false });
    expect(asked).toHaveLength(2);
  });

  it("expires with a notice and starts no turn when nobody answers", async () => {
    await askForSecret(1_000);
    clock += 5_000;
    sweepExpired(services, at());
    sweepExpired(services, at());

    const notices = allRows(services.runtime.db, "SELECT 1 FROM notifications WHERE dedup_key = 'expired:cred_test'");
    expect(notices).toHaveLength(1);
    expect(waitingItems(services, at()).some((item) => item.kind === "credential-request")).toBe(false);
    expect((await save()).body).toMatchObject({ resumed: false });
    expect(asked).toHaveLength(1);
  });
});

describe("a message that was not sent for its data class", () => {
  const eligible = { provider: "local", id: "private-model" };

  async function refused() {
    services.conductor.dataClassRecovery = async () => eligible;
    reply = async () => {
      throw new ContractViolation(contractError(MODEL_DATA_CLASS_UNAVAILABLE, "policy", "không gửi", {
        dataClass: "secret",
        model: "cloud/model",
      }));
    };
    await say("nội dung mật");
    reply = async () => [{ kind: "text", text: "Đã nhận." }];
    const card = blockOf("system-card");
    return card.recovery as { messageId: string; model: { provider: string; id: string } };
  }

  const retry = (messageId: string, model: { provider: string; id: string }) =>
    request("POST", `/conversations/${conversationId}/messages/${messageId}/retry-with-model`, model);

  it("offers an eligible model and sends the message again on it, once", async () => {
    const recovery = await refused();
    expect(recovery.model).toEqual(eligible);

    expect(await retry(recovery.messageId, { provider: "cloud", id: "model" })).toMatchObject({ status: 409 });
    expect(asked).toHaveLength(1);

    expect((await retry(recovery.messageId, eligible)).status).toBe(200);
    expect(asked[1]).toMatchObject({ text: "nội dung mật", turnModel: eligible });
    expect(await retry(recovery.messageId, eligible)).toMatchObject({ status: 409, body: { code: "RETRY_SUPERSEDED" } });

    await say("câu tiếp theo");
    expect(asked[2]?.turnModel).toBeUndefined();
  });

  it("refuses when the offered model is no longer the one the settings give", async () => {
    const recovery = await refused();
    services.conductor.dataClassRecovery = async () => undefined;
    expect(await retry(recovery.messageId, eligible)).toMatchObject({ status: 409, body: { code: "RETRY_MODEL_CHANGED" } });
    expect(asked).toHaveLength(1);
  });
});
