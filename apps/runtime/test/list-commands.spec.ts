import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COMPOSER_SURFACE_HEADER, type CommandCard, type Instant, isPersonOnlyRoute, sentenceSlashCommand } from "@clarkcant/contracts";
import { createAutomation, listAutomations } from "@clarkcant/core";
import { messagesSince } from "@clarkcant/storage";

import { handleRequest, type GatewayDeps } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { nodeWork } from "../src/work-supervisor.ts";

/**
 * The list commands: running work, automations, projects, the inbox and memory, asked for by command or by a whole
 * sentence, and acted on through the same routes the card's buttons call.
 */

const AT = "2026-10-05T06:00:00.000Z";

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-list-"));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "test node" });
  deps = { services, now: () => AT, newConversationId: () => "conv_list" };
  expect((await call("POST", "/conversations", { title: "lists" })).status).toBe(201);
});

afterEach(() => {
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

function call(method: string, path: string, body?: unknown) {
  return handleRequest(deps, {
    method,
    path,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, [COMPOSER_SURFACE_HEADER]: "composer" },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

async function say(text: string): Promise<{ card: CommandCard | undefined; body: Record<string, unknown> }> {
  const response = await call("POST", "/conversations/conv_list/messages", { text });
  expect(response.status).toBe(200);
  const last = messagesSince(services.runtime.db, "conv_list", 0, 40).at(-1);
  const card = last?.blocks.find((block) => block.type === "command-card");
  return { card: card as CommandCard | undefined, body: response.body as Record<string, unknown> };
}

describe("sentences that are a list command", () => {
  it("reads only a whole sentence, in English and Vietnamese", () => {
    expect(sentenceSlashCommand("Show my automations.")?.command).toBe("automations");
    expect(sentenceSlashCommand("Xem việc đang chạy")?.command).toBe("processes");
    expect(sentenceSlashCommand("mở dự án của tôi")?.command).toBe("projects");
    expect(sentenceSlashCommand("show my projects from last week")).toBeUndefined();
    expect(sentenceSlashCommand("What do you remember about me?")?.command).toBe("memory");
    expect(sentenceSlashCommand("xem ghi nhớ của bạn")?.command).toBe("memory");
    expect(sentenceSlashCommand("what do you remember about my sister")).toBeUndefined();
    expect(sentenceSlashCommand("Show my saved permissions")?.command).toBe("policy");
    expect(sentenceSlashCommand("xem quyền đã nhớ")?.command).toBe("policy");
    expect(sentenceSlashCommand("mở dự án agentkit")).toBeUndefined();
  });
});

describe("list commands", () => {
  it("lists running work on /processes with a Stop button that stops that run", async () => {
    nodeWork().submitBackground({
      conversationId: "conv_list",
      title: "long job",
      run: (signal) => new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    });
    const { card } = await say("/processes");
    const row = card?.rows.find((entry) => entry.label === "long job");
    const stop = row?.actions.find((entry) => entry.action.kind === "stop-work")?.action;
    expect(stop).toBeDefined();
    const sessions = (await say("/sessions")).card?.rows.find((entry) => entry.label === "long job");
    expect(sessions?.actions.map((entry) => entry.action)).toContainEqual(stop);
    if (stop?.kind !== "stop-work") return;
    expect((await call("POST", `/work/${stop.workId}/cancel`, {})).status).toBe(200);
  });

  it("pauses, resumes and removes an automation from /automations, for the person only", async () => {
    const principalId = services.runtime.identity.ownerPrincipalId;
    const created = createAutomation(
      { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => AT as Instant, newId: services.conductor.newId },
      { principalId, conversationId: "conv_list", summary: "Stand up", do: { kind: "remind", message: "stand up" }, schedule: { everyMinutes: 60 } },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const state = () => listAutomations({ db: services.runtime.db }, principalId)[0]?.intent.state;
    const { card } = await say("show my automations");
    const actions = card?.rows[0]?.actions.map((entry) => entry.action);
    expect(actions).toContainEqual({ kind: "set-automation", intentId: created.intent.intentId, state: "paused" });
    const path = `/automations/${created.intent.intentId}/state`;
    for (const next of ["paused", "active", "removed"]) {
      expect((await call("POST", path, { state: next })).status).toBe(200);
      expect(state()).toBe(next === "removed" ? undefined : next);
    }
    expect((await call("POST", path, { state: "active" })).status).toBe(404);
    expect(isPersonOnlyRoute("POST", path)).toBe(true);
    expect(isPersonOnlyRoute("GET", "/automations")).toBe(false);
  });

  it("opens the inbox and the Memory settings through the app intents, and answers in the person's language", async () => {
    expect((await say("/inbox")).body.appIntent).toMatchObject({ intent: { kind: "inbox.open" } });
    expect((await say("/memory")).body.appIntent).toMatchObject({ intent: { kind: "settings.tab", tab: "memory" } });
    expect((await call("PUT", "/preferences/experience.language", { value: "en" })).status).toBe(200);
    expect((await say("/processes")).card?.title).toBe("Running work");
  });
});

describe("/terminal and /voice", () => {
  const terminalCards = () => messagesSince(services.runtime.db, "conv_list", 0, 40)
    .flatMap((message) => message.blocks).filter((block) => block.type === "terminal-session-card");

  it("reads the whole sentence only", () => {
    expect(sentenceSlashCommand("Open a terminal.")?.command).toBe("terminal");
    expect(sentenceSlashCommand("mở một terminal mới")?.command).toBe("terminal");
    expect(sentenceSlashCommand("open a terminal in the demo project")).toBeUndefined();
  });

  it("starts voice through the voice.open app intent", async () => {
    expect((await say("/voice")).body.appIntent).toMatchObject({ intent: { kind: "voice.open" } });
  });

  it("opens nothing for a client that is not the person", async () => {
    const response = await handleRequest(deps, {
      method: "POST",
      path: "/conversations/conv_list/messages",
      query: {},
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
      body: JSON.stringify({ text: "/terminal" }),
    });
    expect(response.status).toBe(200);
    expect(terminalCards()).toHaveLength(0);
    expect(services.terminals.list()).toHaveLength(0);
  });

  it("says why in the person's language when the folder does not exist, and opens nothing", async () => {
    // The text itself, not its JSON form: a Windows path gains backslashes when serialised.
    const answered = () => (messagesSince(services.runtime.db, "conv_list", 0, 40).at(-1)?.blocks ?? [])
      .map((block) => (block.type === "text" ? block.content : "")).join("\n");
    const missing = join(dir, "missing");
    await say(`/terminal ${missing}`);
    expect(answered()).toContain(`Không có thư mục ${missing}`);
    expect((await call("PUT", "/preferences/experience.language", { value: "en" })).status).toBe(200);
    await say(`/terminal ${missing}`);
    expect(answered()).toContain(`There is no folder ${missing}`);
    expect(terminalCards()).toHaveLength(0);
    expect(services.terminals.list()).toHaveLength(0);
  });

  it("reports the failure the node really had, not a guess", async () => {
    expect((await call("PUT", "/preferences/experience.language", { value: "en" })).status).toBe(200);
    services.terminals.open = async () => ({ ok: false, reason: "x", reasonEn: "this computer cannot open a command window: no pty" });
    await say("/terminal");
    const text = JSON.stringify(messagesSince(services.runtime.db, "conv_list", 0, 40).at(-1)?.blocks);
    expect(text).toContain("cannot open a command window: no pty");
    expect(terminalCards()).toHaveLength(0);
  });

  it("opens a shell for the person and writes its host card, or says the node has none", async () => {
    const available = await services.terminals.availability();
    await say(`/terminal ${dir}`);
    expect(terminalCards()).toHaveLength(available.ok ? 1 : 0);
    for (const terminal of services.terminals.list()) services.terminals.kill(terminal.terminalId);
  });
});

describe("a scheduled project edit on /automations", () => {
  async function scheduled(): Promise<{ intentId: string; path: string }> {
    await call("POST", "/conversations/conv_list/messages", { text: "every 60 minutes fix the typo in demo" });
    const message = messagesSince(services.runtime.db, "conv_list", 0, 40).find((entry) => entry.role === "user");
    const principalId = services.runtime.identity.ownerPrincipalId;
    const created = createAutomation(
      { db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => AT as Instant, newId: services.conductor.newId },
      {
        principalId,
        conversationId: "conv_list",
        summary: "Fix typos",
        do: { kind: "task", goal: "fix typos", resources: [{ kind: "repository", path: dir }], allowedCategories: ["read", "local-write"] },
        schedule: { everyMinutes: 60 },
        localProjectRequest: { version: 1, messageId: message?.messageId ?? "" },
      },
    );
    expect(created.ok).toBe(true);
    const intentId = created.ok ? created.intent.intentId : "";
    return { intentId, path: `/automations/${intentId}/state` };
  }

  it("resumes on the owner's own press, keeping the request it was bound to", async () => {
    const { path } = await scheduled();
    expect((await call("POST", path, { state: "paused" })).status).toBe(200);
    expect((await say("/automations")).card?.rows[0]?.actions.map((entry) => entry.actionId)).toContain("toggle");
    expect((await call("POST", path, { state: "active" })).status).toBe(200);
    const [listed] = listAutomations({ db: services.runtime.db }, services.runtime.identity.ownerPrincipalId);
    expect(listed?.intent.state).toBe("active");
    expect(listed?.intent.localProjectRequest).toBeDefined();
  });

  it("offers no Resume, and says why, once that message cannot be read", async () => {
    const { path } = await scheduled();
    expect((await call("POST", path, { state: "paused" })).status).toBe(200);
    services.runtime.db.prepare("DELETE FROM messages WHERE conversation_id = ?").run("conv_list");
    const row = (await say("/automations")).card?.rows[0];
    expect(row?.actions.map((entry) => entry.actionId)).not.toContain("toggle");
    expect(row?.note).toContain("Không chạy lại được");
    expect((await call("POST", path, { state: "active" })).status).toBe(409);
  });
});
