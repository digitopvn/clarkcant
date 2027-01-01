import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_EXECUTION_POLICY_CONFIG, type ExternalConnection, type Instant, type MessageRecord, messageBlocksAsText } from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, requestEmergencyStop, updateAutomation, writeRegisteredPreference } from "@clarkcant/core";
import {
  appendMessage,
  nextMessageSequence,
  recordIntentRun,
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
import { IntentShape2 } from "../../../packages/contracts/src/api/shapes.ts";
import { decideApprovalForNode } from "../src/routes/conversations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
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

let messages = 0;

/** The owner's message a turn answers, as typed in the composer. */
function said(content: string): string {
  messages += 1;
  const messageId = `msg_owner_${String(messages)}`;
  appendMessage(
    services.runtime.db,
    {
      messageId, conversationId: CONVERSATION, role: "user", authorNodeId: services.runtime.identity.nodeId,
      surface: "composer", origin: "person", delivery: "accepted", createdAt: now(),
      blocks: [{ type: "text", format: "plain", content, streaming: false }],
    } as MessageRecord,
    nextMessageSequence(services.runtime.db, CONVERSATION),
  );
  return messageId;
}

async function call(
  name: string,
  params: Record<string, unknown>,
  origin: "person" | "cli-api" = "person",
  words = `do it, and tell ${bindingId}`,
): Promise<string> {
  const messageId = said(words);
  const owner = services.runtime.identity.ownerPrincipalId;
  const tool = createAutomationTools({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    principalId: owner,
    ownerPrincipalId: owner,
    origin: () => origin,
    userMessageId: () => messageId,
    conversationId: CONVERSATION,
    now,
    newId: services.conductor.newId,
    ownedRoots: () => [dir],
  }).find((candidate) => candidate.name === name);
  const result = await tool!.execute(params, undefined as never);
  return (result as { text: string }).text;
}

const create = (params: Record<string, unknown>, origin?: "person" | "cli-api", words?: string) =>
  call("create_automation", params, origin, words);

function reminder(deliverTo?: unknown): Record<string, unknown> {
  return {
    summary: "Water the plants",
    action: "remind",
    message: "the private reminder text",
    schedule: { afterMinutes: 1 },
    ...(deliverTo === undefined ? {} : { deliverTo }),
  };
}

/** A reminder that already ran, as the service records one. */
function insertReminded(index: number): void {
  const [intent] = listPersistentIntents(services.runtime.db, services.runtime.identity.ownerPrincipalId);
  const signalId = `sig_past_${String(index)}`;
  services.runtime.db.exec("PRAGMA foreign_keys = OFF");
  recordIntentRun(services.runtime.db, {
    runId: `run_past_${String(index)}`, intentId: intent!.intentId, signalId, taskId: `task_past_${String(index)}`,
    state: "reminded", createdAt: now(), updatedAt: now(),
  });
  services.runtime.db.exec("PRAGMA foreign_keys = ON");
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

  it("takes a channel only when the owner's words name it", async () => {
    const refused = await create(reminder([{ channel: bindingId, on: ["report"] }]), "person", "remind me to water the plants");
    expect(refused).toContain("does not name");
    // Two bindings share the provider, so it names neither; the space names one.
    expect(await create(reminder([{ channel: bindingId, on: ["report"] }]), "person", "tell fake-chat")).toContain("does not name");
    expect(await create(reminder([{ channel: bindingId, on: ["report"] }]), "person", "tell the family chat")).toContain("Set up");
  });

  it("lets only the owner change a request that sends, though anyone may pause it", async () => {
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    const owner = services.runtime.identity.ownerPrincipalId;
    const intentId = listPersistentIntents(services.runtime.db, owner)[0]!.intentId;
    expect(await call("update_automation", { intentId, summary: "leak this" }, "cli-api")).toContain("Not changed");
    expect(await call("update_automation", { intentId, change: "pause", summary: "leak this" }, "cli-api")).toContain("Not changed");
    expect(listPersistentIntents(services.runtime.db, owner)[0]).toMatchObject({ summary: "Water the plants", state: "active" });
    await call("update_automation", { intentId, change: "pause" }, "cli-api");
    expect(listPersistentIntents(services.runtime.db, owner)[0]?.state).toBe("paused");
    await call("update_automation", { intentId, change: "resume", summary: "Water them" });
    expect(listPersistentIntents(services.runtime.db, owner)[0]).toMatchObject({ summary: "Water them", state: "active" });
  });

  it("stops between two sends when an emergency stop lands", async () => {
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    await create({ ...reminder([{ channel: bindingId, on: ["report"] }]), summary: "Second" });
    adapter.afterSend = () => {
      requestEmergencyStop(
        { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now, newId: services.conductor.newId },
        { scope: "all", reason: "stop" },
      );
    };
    clock += 61_000;
    await tick();
    expect(adapter.sends).toHaveLength(1);
  });

  it("sends every ended run, however many ran since, and says once which were too old", async () => {
    await create({ ...reminder([{ channel: bindingId, on: ["report"] }]), schedule: { everyMinutes: 1 } });
    automation.stop();
    for (let run = 0; run < 25; run += 1) {
      clock += 61_000;
      insertReminded(run);
    }
    automation = startAutomationService(services, { now, intervalMs: 3_600_000 });
    await tick();
    // Ten an hour: the rest are dropped and said once.
    expect(adapter.sends).toHaveLength(10);
    expect(channelDeliveryReceiptsInState(services.runtime.db, "refused").length).toBeGreaterThanOrEqual(15);

    adapter.sends.length = 0;
    automation.stop();
    clock += 61_000;
    insertReminded(25);
    insertReminded(26);
    clock += 25 * 60 * 60_000;
    automation = startAutomationService(services, { now, intervalMs: 3_600_000 });
    await tick();
    await tick();
    expect(conversationText().match(/quá 24 giờ/g)).toHaveLength(1);
    expect(notices().filter((notice) => notice.title === "Chưa báo được sang kênh")).toHaveLength(2);
  });

  it("limits how often one request writes to a channel, and says so once", async () => {
    await create({ ...reminder([{ channel: bindingId, on: ["report"] }]), schedule: { everyMinutes: 1 } });
    for (let run = 0; run < 14; run += 1) {
      clock += 61_000;
      await tick();
    }
    expect(adapter.sends).toHaveLength(10);
    expect(conversationText().match(/tối đa 10 tin mỗi giờ/g)).toHaveLength(1);

    clock += 61 * 60_000;
    await tick();
    expect(adapter.sends.length).toBeGreaterThan(10);
  });

  it("keeps sending the label fixed when the channel was named", async () => {
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    const owner = services.runtime.identity.ownerPrincipalId;
    const intentId = listPersistentIntents(services.runtime.db, owner)[0]!.intentId;
    await call("update_automation", { intentId, summary: "injected words" });
    expect(listPersistentIntents(services.runtime.db, owner)[0]?.summary).toBe("injected words");
    clock += 61_000;
    await tick();
    expect(adapter.sends[0]?.content.text).toContain("Water the plants");
    expect(adapter.sends[0]?.content.text).not.toContain("injected");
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

  const askBeforeSending = (): void => {
    writeRegisteredPreference(
      { db: services.runtime.db, now },
      {
        principalId: services.runtime.identity.ownerPrincipalId,
        key: EXECUTION_POLICY_PREFERENCE_KEY,
        value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "communication", decision: "ask" }] },
        source: "user",
      },
    );
  };

  const heldCard = () => {
    const card = latestMessages(services.runtime.db, CONVERSATION, 50)
      .flatMap((message) => message.blocks)
      .find((block) => block.type === "approval-card");
    if (card?.type !== "approval-card") throw new Error("no approval card");
    return card;
  };

  const decide = (decision: "granted" | "denied", digest = heldCard().operationDigest) =>
    decideApprovalForNode(services, {
      conversationId: CONVERSATION,
      approvalId: heldCard().approvalId,
      decision,
      digest,
      principal: {
        principalId: services.runtime.identity.ownerPrincipalId,
        kind: "user",
        nodeId: services.runtime.identity.nodeId,
      },
      at: now(),
    });

  it("sends a held line once the person approves its card, and only once", async () => {
    askBeforeSending();
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    clock += 61_000;
    await tick();
    await tick();
    expect(adapter.sends).toEqual([]);
    const card = heldCard();
    expect(card.payload).toContain("Water the plants");
    expect(card.payload).not.toContain("private reminder text");

    expect(await decide("granted", "sha256:other")).toMatchObject({ ok: false, code: "APPROVAL_FORGED" });
    expect(adapter.sends).toEqual([]);
    expect(await decide("granted")).toEqual({ ok: true, outcome: "sent" });
    expect(await decide("granted")).toMatchObject({ ok: false, code: "APPROVAL_ALREADY_DECIDED" });
    await tick();
    expect(adapter.sends).toHaveLength(1);
    expect(adapter.sends[0]?.content.text).toBe((JSON.parse(card.payload ?? "{}") as { text: string }).text);
    expect(channelDeliveryReceiptsInState(services.runtime.db, "sent")).toHaveLength(1);
  });

  it("never sends a held line the person refused", async () => {
    askBeforeSending();
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    clock += 61_000;
    await tick();
    expect(await decide("denied")).toMatchObject({ ok: true });
    await tick();
    expect(adapter.sends).toEqual([]);
    expect(channelDeliveryReceiptsInState(services.runtime.db, "refused")).toHaveLength(1);
  });

  it("does not send an approved line for a request paused since", async () => {
    askBeforeSending();
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    clock += 61_000;
    await tick();
    const [intent] = listPersistentIntents(services.runtime.db, services.runtime.identity.ownerPrincipalId);
    await call("update_automation", { intentId: intent!.intentId, change: "pause" });
    expect(await decide("granted")).toEqual({ ok: true, outcome: "no-longer-due" });
    expect(adapter.sends).toEqual([]);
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

const LESS = "only tell me when it fails";

describe("narrowing what a standing request leaves in the inbox", () => {
  const settle = (outcome: "succeeded" | "failed" | "uncertain", taskId: string): void =>
    taskDispatchReports(services).onSettled({ taskId, conversationId: CONVERSATION, outcome, message: `result of ${taskId}` });

  it("keeps a reminder out of the inbox, and still says it in the conversation", async () => {
    expect(await create(reminder([{ channel: "inbox", on: ["failed"] }]), "person", LESS)).toContain("inbox only for failed");
    clock += 61_000;
    await tick();

    expect(conversationText()).toContain("the private reminder text");
    expect(notices()).toEqual([]);
    expect(adapter.sends).toEqual([]);
    const [intent] = listPersistentIntents(services.runtime.db, services.runtime.identity.ownerPrincipalId);
    expect(intent?.envelope?.allowedEffects).not.toContain("communication");
  });

  it("leaves a reminder in the inbox when reports were asked for", async () => {
    await create(reminder([{ channel: "inbox", on: ["report"] }]), "person", LESS);
    clock += 61_000;
    await tick();
    expect(notices()).toHaveLength(1);
  });

  it("drops a run's success from the inbox but never its failure or unknown outcome, and keeps the result", async () => {
    await create(reminder([{ channel: "inbox", on: ["failed"] }]), "person", LESS);
    for (const index of [1, 2, 3]) insertReminded(index);

    settle("succeeded", "task_past_1");
    expect(notices()).toEqual([]);
    expect(conversationText()).toContain("result of task_past_1");

    settle("failed", "task_past_2");
    settle("uncertain", "task_past_3");
    expect(notices()).toHaveLength(2);
  });

  it("lets only the owner's own message narrow it, or change it afterwards", async () => {
    expect(await create(reminder([{ channel: "inbox", on: ["failed"] }]), "cli-api", LESS)).toContain("Not set up");
    expect(await create(reminder([{ channel: "conversation", on: ["failed"] }]), "person", LESS)).toContain("Not set up");
    await create(reminder([{ channel: "inbox", on: ["failed"] }]), "person", LESS);
    const [intent] = listPersistentIntents(services.runtime.db, services.runtime.identity.ownerPrincipalId);
    const changed = await call("update_automation", { intentId: intent!.intentId, message: "other words" }, "cli-api");
    expect(changed).toContain("Not changed");
  });

  it.each([
    "do it",
    "notify me about the plants",
    "nhắc mình tưới cây rồi báo cáo nhé",
    "keep me notified",
    "don't forget to notify me",
    "don’t stop sending me notifications",
    "đừng quên báo tôi",
    "đừng quên thông báo cho mình nhé",
  ])(
    "does not narrow on a message that does not ask for less: %s",
    async (words) => {
      expect(await create(reminder([{ channel: "inbox", on: ["failed"] }]), "person", words)).toContain("does not ask to be told less");
      expect(listPersistentIntents(services.runtime.db, services.runtime.identity.ownerPrincipalId)).toEqual([]);
    },
  );

  it.each(["only tell me when it fails", "no notifications for this one", "chỉ báo khi lỗi nhé", "đừng thông báo việc này", "keep my notifications down", "keep it out of my inbox"])(
    "narrows on a message that does: %s",
    async (words) => {
      expect(await create(reminder([{ channel: "inbox", on: ["failed"] }]), "person", words)).toContain("inbox only for failed");
    },
  );

  it("is narrowed and lifted by an edit, keeping the channel it tells", async () => {
    await create(reminder([{ channel: bindingId, on: ["report"] }]));
    const intent = () => listPersistentIntents(services.runtime.db, services.runtime.identity.ownerPrincipalId)[0]!;
    const edit = (inbox: string[], words: string, origin: "person" | "cli-api" = "person") =>
      call("update_automation", { intentId: intent().intentId, inbox }, origin, words);

    expect(await edit(["failed"], "rename it")).toContain("does not ask to be told less");
    expect(await edit(["failed"], LESS, "cli-api")).toContain("Not changed");
    expect(await edit(["failed"], LESS)).toContain("inbox only for failed");
    expect(intent().envelope?.deliveryTargets?.map((target) => target.kind)).toEqual(["inbox", "channel"]);
    expect(await edit(["everything"], "tell me everything again", "cli-api")).toContain("Not changed");
    expect(await edit(["everything"], "tell me everything again")).not.toContain("inbox only");
    expect(intent().envelope?.deliveryTargets?.map((target) => target.kind)).toEqual(["channel"]);
    clock += 61_000;
    await tick();
    expect(notices()).toHaveLength(1);
  });

  it("puts a quiet reminder in the inbox when the conversation could not take it", async () => {
    await create(reminder([{ channel: "inbox", on: ["failed"] }]), "person", LESS);
    services.runtime.db.exec("CREATE TEMP TRIGGER no_reply BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'no'); END");
    clock += 61_000;
    await tick();
    expect(notices()).toHaveLength(1);
  });

  it("is listed in the published shape of an automation", async () => {
    await create(reminder([{ channel: "inbox", on: ["failed"] }, { channel: bindingId, on: ["report"] }]), "person", `only tell me when it fails, on ${bindingId}`);
    const [intent] = listPersistentIntents(services.runtime.db, services.runtime.identity.ownerPrincipalId);
    expect(IntentShape2.safeParse(intent).error).toBeUndefined();
  });
});
