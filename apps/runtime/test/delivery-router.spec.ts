import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_EXECUTION_POLICY_CONFIG, type ExternalConnection, type Instant, messageBlocksAsText } from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, updateAutomation, writeRegisteredPreference } from "@clarkcant/core";
import {
  channelDeliveryReceiptsInState,
  createConversation,
  latestMessages,
  listNotifications,
  listPersistentIntents,
  recentIntentRuns,
} from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { type AutomationService, startAutomationService } from "../src/automation-service.ts";
import { createAutomationTools } from "../src/automation-tools.ts";
import { createChannelAdapterRegistry } from "../src/channels/channel-adapter-registry.ts";
import { startChannelService } from "../src/channels/channel-service.ts";
import { bindChannelSpace, createExternalConnection } from "../src/channels/channel-setup.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { type FakeChannelAdapter, createFakeChannelAdapter } from "./fake-channel-adapter.ts";

/** A standing request's result, told to the channel its envelope names: once, only there, and truthfully. */

const CONVERSATION = "conv_delivery";
let dir: string;
let services: NodeServices;
let adapter: FakeChannelAdapter;
let connection: ExternalConnection;
let automation: AutomationService;
let clock: number;
let bindingId: string;
let otherBindingId: string;

const now = (): Instant => new Date(clock).toISOString() as Instant;

function boot(): void {
  services = bootNodeServices({ dataDir: dir, label: "delivery node" });
  const registry = createChannelAdapterRegistry();
  registry.register(adapter);
  services.channels = startChannelService(services, { registry, now, intervalMs: 3_600_000 });
  automation = startAutomationService(services, { now, intervalMs: 3_600_000 });
}

async function shutdown(): Promise<void> {
  automation.stop();
  await services.channels?.stop();
  services.runtime.close();
}

async function tick(): Promise<void> {
  automation.tick();
  await automation.delivered();
}

async function create(params: Record<string, unknown>, origin: "person" | "cli-api" = "person"): Promise<string> {
  const owner = services.runtime.identity.ownerPrincipalId;
  const tool = createAutomationTools({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    principalId: owner,
    ownerPrincipalId: owner,
    origin: () => origin,
    conversationId: CONVERSATION,
    now,
    newId: services.conductor.newId,
    ownedRoots: () => [dir],
  }).find((candidate) => candidate.name === "create_automation");
  const result = await tool!.execute(params, undefined as never);
  return (result as { text: string }).text;
}

function reminder(deliverTo?: unknown): Record<string, unknown> {
  return {
    summary: "Water the plants",
    action: "remind",
    message: "the private reminder text",
    schedule: { afterMinutes: 1 },
    ...(deliverTo === undefined ? {} : { deliverTo }),
  };
}

const conversationText = (): string =>
  latestMessages(services.runtime.db, CONVERSATION, 50)
    .map((message) => messageBlocksAsText(message.blocks))
    .join("\n");

const notices = () => listNotifications(services.runtime.db, services.runtime.identity.ownerPrincipalId);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-delivery-"));
  clock = Date.UTC(2026, 9, 7, 9, 0);
  adapter = createFakeChannelAdapter();
  boot();
  createConversation(services.runtime.db, { conversationId: CONVERSATION, homeNodeId: services.runtime.identity.nodeId, at: now() });
  const setup = { db: services.runtime.db, now, newId: services.conductor.newId };
  connection = createExternalConnection(setup, {
    provider: "fake-chat",
    providerAccountId: "bot-1",
    principalId: services.runtime.identity.ownerPrincipalId,
    ingressMode: "webhook",
  });
  const bind = (space: string) =>
    bindChannelSpace(setup, { connectionRef: connection.connectionRef, externalSpaceId: space, spaceKind: "group", conversationId: CONVERSATION });
  const bound = bind("family");
  const other = bind("work");
  bindingId = (bound as { bindingId?: string }).bindingId ?? (bound as unknown as { binding: { bindingId: string } }).binding.bindingId;
  otherBindingId = (other as { bindingId?: string }).bindingId ?? (other as unknown as { binding: { bindingId: string } }).binding.bindingId;
});

afterEach(async () => {
  await shutdown();
  await removeTestDirectory(dir);
});

describe("delivery of a standing request's result", () => {
  it("sends one status line to the named channel only, and keeps one notice", async () => {
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    clock += 61_000;
    await tick();
    await tick();

    expect(adapter.sends).toHaveLength(1);
    expect(adapter.sends[0]?.address.externalSpaceId).toBe("family");
    expect(adapter.sends[0]?.content.text).toContain("Water the plants");
    expect(adapter.sends[0]?.content.text).not.toContain("private reminder text");
    expect(notices()).toHaveLength(1);
    expect(channelDeliveryReceiptsInState(services.runtime.db, "sent")).toHaveLength(1);
    expect(otherBindingId).not.toBe(bindingId);

    await shutdown();
    boot();
    await tick();
    expect(adapter.sends).toHaveLength(1);
  });

  it("sends nothing for a request that names no channel, or for an outcome it did not ask for", async () => {
    await create(reminder());
    await create({ ...reminder([{ channel: bindingId, on: ["failed"] }]), summary: "Only failures" });
    clock += 61_000;
    await tick();
    expect(adapter.sends).toEqual([]);
  });

  it("lets only the owner's own message name a channel", async () => {
    const said = await create(reminder([{ channel: bindingId, on: ["report"] }]), "cli-api");
    expect(said).toContain("Not set up");
    expect(listPersistentIntents(services.runtime.db, services.runtime.identity.ownerPrincipalId)).toEqual([]);
    expect(await create(reminder([{ channel: "chb_nobody", on: ["report"] }]))).toContain(bindingId);
  });

  it("tries a send that certainly did not happen a bounded number of times, then says so once", async () => {
    adapter.sendMode = "not-sent";
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    clock += 61_000;
    await tick();
    await tick(); // too soon to try again
    expect(channelDeliveryReceiptsInState(services.runtime.db, "failed")).toHaveLength(1);
    for (let pass = 0; pass < 5; pass += 1) {
      clock += 10 * 60_000;
      await tick();
    }
    expect(channelDeliveryReceiptsInState(services.runtime.db, "failed")).toHaveLength(3);
    expect(notices().filter((notice) => notice.title === "Chưa báo được sang kênh")).toHaveLength(1);
  });

  it("never sends an unknown outcome again, and says it is unknown", async () => {
    adapter.sendMode = "throw";
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    clock += 61_000;
    await tick();
    clock += 60 * 60_000;
    await tick();
    expect(adapter.sends).toHaveLength(1);
    expect(channelDeliveryReceiptsInState(services.runtime.db, "unknown")).toHaveLength(1);
    expect(conversationText()).toContain("không rõ đã tới chưa");
  });

  it("holds the send when a rule asks before communication", async () => {
    writeRegisteredPreference(
      { db: services.runtime.db, now },
      {
        principalId: services.runtime.identity.ownerPrincipalId,
        key: EXECUTION_POLICY_PREFERENCE_KEY,
        value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "communication", decision: "ask" }] },
        source: "user",
      },
    );
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    clock += 61_000;
    await tick();
    expect(adapter.sends).toEqual([]);
    expect(channelDeliveryReceiptsInState(services.runtime.db, "held")).toHaveLength(1);
  });

  it("does not let an edit of the work take up the communication the channel copy needed", async () => {
    await create({
      summary: "Tidy",
      action: "task",
      goal: "tidy",
      folders: [{ path: dir, access: "read" }],
      schedule: { everyMinutes: 5 },
      deliverTo: [{ channel: bindingId, on: ["succeeded"] }],
    });
    const owner = services.runtime.identity.ownerPrincipalId;
    const [intent] = listPersistentIntents(services.runtime.db, owner);
    expect(recentIntentRuns(services.runtime.db, intent!.intentId)).toEqual([]);
    const changed = updateAutomation(
      { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now, newId: services.conductor.newId },
      {
        intentId: intent!.intentId,
        principalId: owner,
        change: { do: { ...(intent!.do as Extract<NonNullable<typeof intent>["do"], { kind: "task" }>), allowedCategories: ["read", "communication"] } },
      },
    );
    expect(changed).toMatchObject({ ok: false, code: "AUTOMATION_WIDENING" });
  });
});
