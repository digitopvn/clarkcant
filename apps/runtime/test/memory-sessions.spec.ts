import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type ConversationId, DEFAULT_EXECUTION_POLICY_CONFIG, type MemoryRecord, type MessageRecord, type Principal } from "@clarkcant/contracts";
import { setPreference } from "@clarkcant/core";
import { RealPiAdapter } from "@clarkcant/pi-adapter";
import { appendMessage, indexHistory, listSessionFiles, searchHistory } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { contextWiring } from "../src/bootstrap/context-wiring.ts";
import { deleteMemory, memoryBrief } from "../src/memory.ts";
import { createModelTurn, type ModelTurn } from "../src/model-turn.ts";
import { createRememberTool } from "../src/node-tools.ts";
import { registerSessionFile, sessionsDirectory } from "../src/session-store.ts";
import { keep, openMemoryNode, scriptedReader, type MemoryNode } from "./fixtures/memory-node.ts";
import { startStubProvider, STUB_MODEL, STUB_PROVIDER, writeStubAgentDir, type StubProvider, type StubReply } from "./stub-model-provider.ts";

/**
 * What the model still holds of a note after the owner removes it.
 *
 * The sessions here are Pi's own, with their files on disk, talking to a stand-in provider on this machine, so what is
 * checked is what a provider is really sent and what is really left in the folder.
 */

const WEEK = "conv_week" as ConversationId;
const OTHER = "conv_other" as ConversationId;
const NOTE = "The quarterly report goes out in turquoise";
/** The heading a fresh session's first prompt opens the conversation so far with. */
const RECAP = "Mạch hội thoại trước đó";

let dir: string;
let node: MemoryNode;
let provider: StubProvider;
let turn: ModelTurn;
/** Everything the provider was sent, one entry for each request. */
let sent: string[];
let reply: (messages: string) => StubReply | Promise<StubReply>;

beforeEach(async () => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-memory-sessions-")));
  sent = [];
  reply = () => ({ kind: "text", text: "Noted." });
  provider = await startStubProvider(async (_index, messages) => {
    const all = JSON.stringify(messages);
    sent.push(all);
    return await reply(all);
  });
  vi.stubEnv("PI_CODING_AGENT_DIR", writeStubAgentDir(join(dir, "agent"), provider.baseUrl));
  await start();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await stop();
  await provider.close();
  await removeTestDirectory(dir);
});

async function start(): Promise<void> {
  node = openMemoryNode(dir);
  node.conversation(OTHER, "Chuyện khác");
  const { services, db, principalId } = node;
  const { newId } = services.conductor;
  const adapter = new RealPiAdapter({
    cwd: dir, isolated: true, builtinTools: [], model: { provider: STUB_PROVIDER, id: STUB_MODEL }, apiKey: "stand-in",
    sessionDir: sessionsDirectory(services.runtime.dataDir),
    onSessionFile: ({ sessionFile, ...session }) => void registerSessionFile(services.sessions, { ...session, principalId, path: sessionFile }),
  });
  const created = await createModelTurn({
    env: { CC_MODEL_PROVIDER: STUB_PROVIDER, CC_MODEL_ID: STUB_MODEL }, cwd: dir, adapter,
    ...contextWiring({ env: {}, db: () => db, ownerPrincipalId: () => principalId, historyPrincipalId: () => principalId, decider: () => undefined, newId }),
    memorySessions: services.memorySessions,
    extraTools: ({ conversationId, userMessageId, notesGiven }) => [
      createRememberTool({
        db, principalId, conversationId, now: node.now, newId, nodeId: services.runtime.identity.nodeId, userMessageId: () => userMessageId?.(), given: notesGiven,
      }),
    ],
  });
  if (created === undefined) throw new Error("the stand-in model was not configured");
  turn = created;
  services.memorySessions.runsOn(() => turn.dropOutdatedSessions());
}

async function stop(): Promise<void> {
  await turn.dispose();
  node.close();
}

/** The owner says something and Clark answers, with both kept in the conversation as the node keeps them. */
async function talk(text: string, conversationId: ConversationId = WEEK, over: Partial<MessageRecord> = {}): Promise<void> {
  const userMessageId = node.say(text, { conversationId, ...over });
  const owner: Principal = { kind: "user", principalId: node.principalId, nodeId: node.services.runtime.identity.nodeId };
  const answer = await turn.answer({ conversationId, principal: owner, text, messageId: `reply_${userMessageId}`, userMessageId });
  appendMessage(node.db, {
    messageId: `reply_${userMessageId}`, conversationId, role: "assistant", authorNodeId: node.services.runtime.identity.nodeId,
    blocks: [{ type: "text", format: "markdown", content: answer.text, streaming: false }], createdAt: node.now() as never, delivery: "accepted",
  }, 50_000 + sent.length);
}

const files = (): string[] => {
  const folder = sessionsDirectory(node.services.runtime.dataDir);
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".jsonl")).map((name) => readFileSync(join(folder, name), "utf8"));
};
const holding = (words: string): number => files().filter((content) => content.includes(words)).length;
const last = (): string => sent.at(-1) ?? "";

async function ok<T>(method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const response = await node.call(method, path, body);
  expect(response.status, JSON.stringify(response.body)).toBe(status);
  return response.body as T;
}
const write = (over: Record<string, unknown> = {}): Promise<MemoryRecord> =>
  ok<{ note: MemoryRecord }>("POST", "/memory/notes", { kind: "preference", scope: "node", text: NOTE, ...over }, 201).then(({ note }) => note);

describe("a removed note and the model's own sessions", () => {
  it("starts a fresh session where the note was given, deletes the old one's file, and leaves another conversation's session alone", async () => {
    const note = await write({ scope: "conversation", conversationId: WEEK });
    await talk("What is on for Monday?");
    expect(last()).toContain(NOTE);
    await talk("And what is on for Friday?", OTHER);
    expect(last()).not.toContain(NOTE);
    expect([files().length, holding(NOTE)]).toEqual([2, 1]);
    // What was indexed from the file for searching goes with it.
    const [given] = listSessionFiles(node.db).filter((file) => readFileSync(file.path, "utf8").includes(NOTE));
    indexHistory(node.db, { source: "session_entry", ref: `${given!.sessionId}:120`, text: NOTE, principalId: node.principalId, createdAt: node.now() });

    await ok("DELETE", `/memory/${note.memoryId}`);
    await expect.poll(() => [files().length, holding(NOTE)]).toEqual([1, 0]);
    expect(listSessionFiles(node.db).map((file) => file.sessionId)).not.toContain(given!.sessionId);
    expect(searchHistory(node.db, { principalId: node.principalId, text: "turquoise", limit: 5 })).toEqual([]);

    await talk("And on Tuesday?");
    expect(last()).not.toContain(NOTE);
    // Told what the conversation holds, as after a change of model.
    expect(last()).toContain(RECAP);
    expect(last()).toContain("What is on for Monday?");
    await talk("And on Saturday?", OTHER);
    // The same session goes on: its first exchange is there, and the new message told it nothing again.
    expect(last()).toContain("And what is on for Friday?");
    expect(JSON.stringify((JSON.parse(last()) as unknown[]).at(-1))).not.toContain(RECAP);
  });

  it("lets a reply that is being written finish, then ends its session before the next message", async () => {
    const note = await write();
    let answer: (value: StubReply) => void = () => undefined;
    reply = () => new Promise((resolve) => { answer = resolve; });
    const first = talk("What is on for Monday?");
    await expect.poll(() => sent.length).toBe(1);
    await ok("DELETE", `/memory/${note.memoryId}`);
    reply = () => ({ kind: "text", text: "Noted." });
    answer({ kind: "text", text: "Two meetings." });
    await first;
    await expect.poll(() => files().length).toBe(0);
    await talk("And on Tuesday?");
    expect(last()).not.toContain(NOTE);
    expect(last()).toContain("Two meetings.");
    expect(files()).toHaveLength(1);
  });

  it("does the same for all of a project's notes, for an edit, for taking an edit back and for undoing a check", async () => {
    const atlas = node.project("Atlas");
    await write({ text: `Atlas: ${NOTE}`, projectId: atlas });
    await talk("What is on for Monday?");
    expect(holding(NOTE)).toBe(1);
    await ok("POST", "/memory/forget-project", { projectId: atlas });
    await expect.poll(() => files().length).toBe(0);

    const note = await write({ text: "Meetings start at nine" });
    await talk("What is on for Tuesday?");
    await ok("PUT", `/memory/${note.memoryId}`, { text: "Meetings start at ten" });
    await expect.poll(() => holding("Meetings start at nine")).toBe(0);
    await talk("What is on for Wednesday?");
    expect(last()).toContain("Meetings start at ten");
    await ok("POST", `/memory/notes/${note.memoryId}/revisions/1/restore`);
    await expect.poll(() => holding("Meetings start at ten")).toBe(0);
    await talk("What is on for Thursday?");
    expect(last()).toContain("Meetings start at nine");
    expect(last()).not.toContain("Meetings start at ten");

    // Only where it counts changes: the words stand, so the session does too.
    const [before] = listSessionFiles(node.db);
    await ok("POST", "/memory/notes", { kind: "preference", scope: "node", text: "Lunch is at noon" }, 201);
    await talk("What is on for Friday?");
    expect(listSessionFiles(node.db).map((file) => file.sessionId)).toEqual([before!.sessionId]);

    node.choose();
    node.say("We always deploy on Sunday evening");
    const learning = node.learning(scriptedReader(keep("deploy")));
    learning.check();
    await learning.settled();
    await talk("What is on for Saturday?");
    expect(last()).toContain("We always deploy on Sunday evening");
    const [version] = learning.view().versions.filter((one) => one.cause === "before");
    await ok("POST", `/memory/versions/${String(version!.version)}/restore`);
    await expect.poll(() => listSessionFiles(node.db).map((file) => file.sessionId)).not.toContain(before!.sessionId);
    learning.close();
  });

  it("counts a note kept in the conversation itself as given to it", async () => {
    reply = (messages) => messages.includes("Remembered (preference)")
      ? { kind: "text", text: "I will." }
      : { kind: "tools", calls: [{ name: "remember", arguments: { kind: "preference", scope: "node", text: NOTE } }] };
    await talk(`Remember this: ${NOTE}.`);
    const [note] = node.notes();
    expect(note).toMatchObject({ text: NOTE });
    expect(files()).toHaveLength(1);
    await ok("DELETE", `/memory/${note!.memoryId}`);
    await expect.poll(() => files().length).toBe(0);
  });

  it("deletes the file of background work that was given the note, and not of work that was not", async () => {
    const note = await write();
    const owner: Principal = { kind: "user", principalId: node.principalId, nodeId: node.services.runtime.identity.nodeId };
    await turn.runInBackground({ conversationId: WEEK, principal: owner, text: "Draft the quarterly report" });
    expect(last()).toContain(NOTE);
    await turn.runInBackground({ conversationId: WEEK, principal: owner, text: "Count the open invoices" });
    expect(last()).not.toContain(NOTE);
    await expect.poll(() => files().length).toBe(2);
    await ok("DELETE", `/memory/${note.memoryId}`);
    await expect.poll(() => [files().length, holding(NOTE)]).toEqual([1, 0]);
  });

  it("finds the file after a restart, and finishes at the next start what a stopped node had begun", async () => {
    const [first, second] = [await write(), await write({ text: "Meetings start at nine" })];
    await talk("What is on for Monday?");
    await stop();
    await start();
    expect(holding(NOTE)).toBe(1);
    await ok("DELETE", `/memory/${first.memoryId}`);
    expect(files()).toHaveLength(0);

    await talk("What is on for Tuesday?");
    expect(holding("Meetings start at nine")).toBe(1);
    // The removal is written, and the node stops before it gets to the session.
    expect(deleteMemory({ db: node.db, now: node.now, newId: node.services.conductor.newId }, node.principalId, second.memoryId)).toBe(true);
    await stop();
    await start();
    expect(files()).toHaveLength(0);
  });

  it("finds the file after the node's folder was moved", async () => {
    const note = await write();
    await talk("What is on for Monday?");
    await stop();
    const moved = `${dir}-moved`;
    renameSync(dir, moved);
    dir = moved;
    vi.stubEnv("PI_CODING_AGENT_DIR", join(dir, "agent"));
    await start();
    expect(holding(NOTE)).toBe(1);
    await ok("DELETE", `/memory/${note.memoryId}`);
    expect(files()).toHaveLength(0);
  });

  it("does not miss a note removed between being read and being sent", async () => {
    const note = await write();
    const brief = memoryBrief({ db: node.db, now: node.now, newId: node.services.conductor.newId }, { principalId: node.principalId, conversationId: WEEK });
    expect(brief).toContain(NOTE);
    await ok("DELETE", `/memory/${note.memoryId}`);
    node.services.memorySessions.given("session_one", [note]);
    expect(node.services.memorySessions.outdated("session_one")).toBe(true);
    node.services.memorySessions.given("session_two", [await write({ text: "Meetings start at nine" })]);
    expect(node.services.memorySessions.outdated("session_two")).toBe(false);
  });
});

describe("a deleted conversation and the model's own sessions", () => {
  // Pi stamps its files with this machine's clock, so the messages are too.
  const ask = (text: string, conversationId: ConversationId): Promise<void> => talk(text, conversationId, { createdAt: new Date().toISOString() as never });
  const work = async (conversationId: ConversationId, text: string): Promise<void> => {
    const owner: Principal = { kind: "user", principalId: node.principalId, nodeId: node.services.runtime.identity.nodeId };
    await turn.runInBackground({ conversationId, principal: owner, text });
  };
  const remove = (conversationId: ConversationId): Promise<{ deleted: boolean; pendingFiles: number; readBack: string }> => {
    setPreference({ db: node.db, now: node.now as never }, {
      principalId: node.principalId, key: "execution.policy", scope: "global", source: "user", value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "autonomous" },
    });
    return ok("POST", `/conversations/${conversationId}/delete`, {});
  };

  it("leaves none of its session files on disk or in the table, and keeps another conversation's", async () => {
    await talk("What is on for Monday?");
    await work(WEEK, "Draft the quarterly report");
    await talk("And what is on for Friday?", OTHER);
    expect(files()).toHaveLength(3);

    expect(await remove(WEEK)).toMatchObject({ deleted: true, pendingFiles: 0 });
    expect([files().length, holding("Friday")]).toEqual([1, 1]);
    expect(listSessionFiles(node.db).map((file) => file.conversationId)).toEqual([OTHER]);
    await stop();
    await start();
    expect([files().length, holding("Friday")]).toEqual([1, 1]);
  });

  it("finds the ones written before a file said whose it was by the messages they answered", async () => {
    // The same words in both, so the words alone do not tell the files apart.
    await ask("What is on today?", OTHER);
    await ask("What is on today?", WEEK);
    await ask("What is on today?", OTHER);
    await ask("Only the week asks this", WEEK);
    expect(files()).toHaveLength(2);
    node.db.prepare("UPDATE session_files SET conversation_id = NULL").run();

    expect(await remove(WEEK)).toMatchObject({ deleted: true, pendingFiles: 0 });
    expect([files().length, holding("Only the week asks this")]).toEqual([1, 0]);
    expect(listSessionFiles(node.db)).toHaveLength(1);
  });

  it("removes them after the node's folder was moved, and says none is left only then", async () => {
    await talk("What is on for Monday?");
    await talk("And what is on for Friday?", OTHER);
    await stop();
    const moved = `${dir}-moved`;
    renameSync(dir, moved);
    dir = moved;
    vi.stubEnv("PI_CODING_AGENT_DIR", join(dir, "agent"));
    await start();
    expect(await remove(WEEK)).toMatchObject({ deleted: true, pendingFiles: 0 });
    expect([files().length, holding("Monday"), holding("Friday")]).toEqual([1, 0, 1]);
  });

  it("leaves another conversation's earlier file alone when both said the same words before it was answered", async () => {
    const ago = (ms: number) => ({ createdAt: new Date(Date.now() - ms).toISOString() as never });
    await talk("What is on today?", WEEK, ago(1_000));
    // Said first and answered last: it waited while the other one was being answered.
    await talk("What is on today?", OTHER, ago(2_000));
    const [others] = listSessionFiles(node.db).filter((file) => file.conversationId === OTHER);
    node.db.prepare("UPDATE session_files SET conversation_id = NULL WHERE conversation_id = ?").run(OTHER);
    expect(await remove(WEEK)).toMatchObject({ deleted: true });
    expect([files().length, existsSync(others!.path)]).toEqual([1, true]);
  });

  it("leaves an earlier file alone when it cannot tell whose it is", async () => {
    await ask("What is on for Monday?", WEEK);
    await work(OTHER, "Count the open invoices");
    node.db.prepare("UPDATE session_files SET conversation_id = NULL").run();
    expect(await remove(WEEK)).toMatchObject({ deleted: true });
    expect([files().length, holding("Count the open invoices")]).toEqual([1, 1]);
  });
});
