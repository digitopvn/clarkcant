import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, beforeEach, expect } from "vitest";

import { answerFromUtterance, conversationIdSchema, instantSchema, type ComposerReference, type VoiceProgress } from "@clarkcant/contracts";
import { handleUserMessage, readExecutionPolicy } from "@clarkcant/core";
import { FakePiAdapter, type ScriptedTurn } from "@clarkcant/pi-adapter";
import { allRows, createConversation, messagesSince } from "@clarkcant/storage";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { sseParser } from "../src/api-socket.ts";
import { answerSpokenQuestion, answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { askQuestionAgain, createQuestion, pendingForConversation } from "../src/interactions.ts";
import { currentProjectPrompt } from "../src/local-project-turn.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { createNodeTools } from "../src/node-tools.ts";
import { ownedResources } from "../src/preflight.ts";
import { bindProjectOption, indexDirectoryPath, resolveCommandFolder } from "../src/project-finder.ts";
import { appendHostReply, handleConversationRoutes, interactionDepsFor } from "../src/routes/conversations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { installTaskRunner } from "./fixtures/project-task-runner.ts";
import { RUNS_ANYWHERE } from "./scope-fixtures.ts";

const { it, settled } = trackedTests(30_000);
const conversationId = conversationIdSchema.parse("conv_lookup_answer");
let dir: string;
let approved: string;
let other: string;
let services: NodeServices;
let turn: Awaited<ReturnType<typeof createModelTurn>>;
let scans: number;

function boot() {
  const node = bootNodeServices({ dataDir: join(dir, "node"), label: "Project lookup answers" });
  node.projects.roots = () => [approved];
  node.projects.home = () => dir;
  return node;
}
const interactions = () => interactionDepsFor(services, conversationId);
const transcript = () => JSON.stringify(messagesSince(services.runtime.db, conversationId, 0));
const find = (query: string) => ({ name: "find_project", params: { query } });
const question = { name: "ask_user_question", params: { question: "Which folder?", kind: "text" } };
const choice = { name: "ask_user", params: { question: "Which one?", options: [{ label: "Pine" }, { label: "Elm" }] } };
const form = { name: "ask_user", params: { question: "Where?", fields: [{ label: "Folder" }] } };
const search = { name: "search_files", params: { query: "outside-marker", namesOnly: true } };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cc-lookup-answer-"));
  approved = join(dir, "approved");
  other = join(dir, "other");
  mkdirSync(join(approved, "Pine"), { recursive: true });
  mkdirSync(other);
  writeFileSync(join(approved, "Pine", "package.json"), "{}");
  writeFileSync(join(other, "outside-marker.txt"), "marker");
  services = boot();
  scans = 0;
  createConversation(services.runtime.db, { conversationId, homeNodeId: services.conductor.nodeId, at: services.conductor.now() });
  expect(indexDirectoryPath({ ...services.projects, roots: () => [approved] }, join(approved, "Pine")).ok).toBe(true);
});

afterEach(async () => {
  await settled();
  await turn?.dispose();
  services.runtime.close();
  await removeTestDirectory(dir);
});

async function model(...script: ScriptedTurn[]) {
  // Exercise dispatch even if the adapter fails to hide tools from a provider.
  class Adapter extends FakePiAdapter {
    override async setActiveTools() { throw new Error("Cannot change active tools"); }
  }
  const { conductor, search, projects } = services;
  const adapter = new Adapter({ script });
  turn = await createModelTurn({
    env: { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" }, cwd: approved, adapter,
    extraTools: ({ beginProjectLookup, commandsForbidden }) => createNodeTools({
      search, projects, beginProjectLookup, commandsForbidden, interactions: interactions(), questions: conductor,
      roots: () => { scans++; return [approved, other]; },
      command: {
        autonomy: () => ({ ...readExecutionPolicy(conductor, search.principalId), ...RUNS_ANYWHERE }),
        resources: () => ownedResources([approved]),
        fallbackCwd: () => approved, newId: () => conductor.newId("run"),
      },
      resolveFolder: (intent) => resolveCommandFolder(projects, intent),
    }),
  });
  if (!turn) throw new Error("No model turn");
  conductor.respondWithModel = turn.answer;
  return adapter;
}

function send(text: string) {
  const { nodeId, ownerPrincipalId: principalId } = services.runtime.identity;
  return handleUserMessage(services.conductor, { conversationId, text, principal: { nodeId, principalId, kind: "user" } });
}

async function request(text: string, surface: "composer" | "voice" | "stream") {
  if (surface === "voice") {
    await answerSpokenSentence(services, { conversationId, text, at: services.conductor.now() });
    return;
  }
  const result = await handleRequest({ services, now: services.conductor.now, newConversationId: () => conversationId }, {
    method: "POST", path: `/conversations/${conversationId}/messages${surface === "stream" ? "/stream" : ""}`, query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, "x-clarkcant-surface": "composer" },
    body: JSON.stringify({ text }),
  });
  expect([200, 202]).toContain(result.status);
  if (surface === "stream") {
    if (!result.stream) throw new Error("Expected a streamed reply");
    const chunks: string[] = [];
    await result.stream.run((chunk) => chunks.push(chunk));
    expect(chunks[0]).toMatch(/^event: delta/u);
    expect(chunks[1]).toMatch(/^event: done/u);
    expect(chunks.join("")).not.toMatch(/outside-marker|cc-lookup-answer-/u);
  }
}

function initCheckout(path: string) {
  execFileSync("git", ["init", "--initial-branch=main"], {
    cwd: path, windowsHide: true, env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
}

for (const surface of ["composer", "voice", "stream"] as const) {
  it("keeps a polite Vietnamese lookup and retry away from the task runner on " + surface, async () => {
    initCheckout(join(approved, "Pine"));
    installTaskRunner(services.conductor);
    await request("Tìm giúp mình dự án Cedar.", surface);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(currentProjectPrompt(services.projects, conversationId)?.explicitOnly).toBe(false);
    await request("Tìm lại giúp mình repo Pine.", surface);
    expect(latestReply()).toContain("“Pine”");
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT run_id FROM runs")).toEqual([]);
    expect(transcript()).not.toContain("outside-marker");
    expect(scans).toBe(0);
  });

  it("keeps explicit corrections local after a verified project and restart on " + surface, async () => {
    initCheckout(join(approved, "Pine"));
    const cedar = join(approved, "Cedar");
    mkdirSync(cedar);
    initCheckout(cedar);
    expect(indexDirectoryPath(services.projects, cedar).ok).toBe(true);
    await request("Find the local Git project Pine.", surface);
    expect(transcript()).toContain("“Pine”");
    services.runtime.close();
    services = boot();
    const adapter = await model({ callTool: search, reply: "Searched." });
    await request("I meant Cedar.", surface);
    expect(scans).toBe(0);
    expect(transcript()).toContain("“Cedar”");
    await request("Ý mình là Pine.", surface);
    expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
      type: "text", content: expect.stringContaining("“Pine”"),
    });
    await request("Thử lại.", surface);
    expect(transcript()).toMatch(/chưa xác minh được thư mục|couldn't verify that folder/u);
    expect(transcript()).not.toContain("outside-marker");
    expect(adapter.allPrompts()).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  });
}

for (const surface of ["composer", "voice"] as const) {
  it("keeps non-Git answers unresolved and respects a new path-led request on " + surface, async () => {
    const adapter = await model("A new task.");
    await request("Find the local Git project OldPine.", surface);
    for (const value of ["Pine", "~/Pine", "I meant Pine Forest.", "Ý mình là Pine Forest.", "I meant North Pine Forest.", "Ý mình là dự án thông xanh.", "I mean the project pine forest."]) {
      await request(value, surface);
      expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
        type: "text", content: expect.not.stringContaining("“Pine”"),
      });
    }
    initCheckout(join(approved, "Pine"));
    renameSync(join(approved, "Pine", ".git"), join(approved, "Pine", "former-git"));
    await request("Pine", surface);
    expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
      type: "text", content: expect.not.stringContaining("“Pine”"),
    });
    expect(adapter.allPrompts()).toHaveLength(0);
    await request("~/Pine needs a README update.", surface);
    expect(adapter.allPrompts()).toHaveLength(1);
    expect(transcript()).toContain("A new task.");
  });

  it("confines a bare correction after a local lookup miss on " + surface, async () => {
    initCheckout(join(approved, "Pine"));
    await request("Find the local Git project OldPine.", surface);
    expect(pendingForConversation(interactions())).toHaveLength(0);
    expect(transcript()).toMatch(/xác minh được một kho Git|verify a single Git checkout/u);
    services.runtime.close();
    services = boot();
    const adapter = await model({ callTool: search, reply: "Searched." });
    await request("Pine", surface);
    expect(scans).toBe(0);
    expect(transcript()).not.toContain("outside-marker");
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(adapter.allPrompts()).toEqual([]);
    expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
      type: "text", content: expect.stringContaining("“Pine”"),
    });
  });

  for (const words of [
    "Try again. Do not run commands.",
    "Không chạy lệnh. Thử lại.",
    "Ý mình là Pine. Không chạy lệnh.",
    "Don't run commands, I meant Pine.",
  ]) it(`keeps a correction with a command limit local on ${surface} (${words})`, async () => {
    initCheckout(join(approved, "Pine"));
    const adapter = await model({ callTool: search, reply: "Searched." });
    await request("Find the local Git project OldPine.", surface);
    await request(words, surface);
    expect(scans).toBe(0);
    expect(transcript()).not.toContain("outside-marker");
    expect(adapter.allPrompts()).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    if (words.includes("Pine")) {
      expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
        type: "text", content: expect.stringContaining("“Pine”"),
      });
    }
  });

  it("respects a distinct search with a command limit after a project miss on " + surface, async () => {
    const adapter = await model({ callTool: search, reply: "Searched." });
    await request("Find the local Git project OldPine.", surface);
    await request("Search all drives for outside-marker. Do not run commands.", surface);
    expect(scans).toBe(1);
    expect(adapter.allPrompts()).toHaveLength(1);
    expect(transcript()).toContain("outside-marker.txt");
  });

  it("keeps a correction local after permission loss without intercepting a new request on " + surface, async () => {
    initCheckout(join(approved, "Pine"));
    const adapter = await model("Inbox summary", { callTool: search, reply: "Searched." });
    await request("Find the local Git project OldPine.", surface);
    services.projects.roots = () => [];
    await request("I meant Pine.", surface);
    expect(adapter.allPrompts()).toHaveLength(0);
    expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
      type: "text", content: expect.not.stringContaining("“Pine”"),
    });
    services.projects.roots = () => [approved];
    await request("Ý mình là Pine.", surface);
    expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
      type: "text", content: expect.stringContaining("“Pine”"),
    });
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    await request("Find the local Git project OldPine.", surface);
    await request("Summarize my inbox.", surface);
    expect(adapter.allPrompts()).toHaveLength(1);
    expect(transcript()).toContain("Inbox summary");
    await request("Find the local Git project OldPine.", surface);
    await request("Search all drives for outside-marker.", surface);
    expect(scans).toBe(1);
    expect(transcript()).toContain("outside-marker.txt");
  });

  it("leaves a change of intent after a miss to the normal handler on " + surface, async () => {
    const adapter = await model("A short poem.", "Inbox summary", { callTool: search, reply: "Searched." });
    for (const followup of ["I mean write a poem.", "Ý mình là tóm tắt hộp thư.", "I meant search all drives for outside-marker."]) {
      await request("Find the local Git project OldPine.", surface);
      await request(followup, surface);
    }
    expect(adapter.allPrompts()).toHaveLength(3);
    expect(transcript()).toContain("A short poem.");
    expect(transcript()).toContain("Inbox summary");
    expect(scans).toBe(1);
  });

  it("requires disambiguation for a repeated name and accepts its approved relative path on " + surface, async () => {
    const duplicate = join(approved, "archive", "Pine");
    mkdirSync(duplicate, { recursive: true });
    initCheckout(duplicate);
    initCheckout(join(approved, "Pine"));
    expect(indexDirectoryPath(services.projects, duplicate).ok).toBe(true);
    const adapter = await model({ callTool: search, reply: "Searched." });
    await request("Locate the Pine project.", surface);
    await request("Pine", surface);
    expect(transcript()).not.toContain("“Pine”");
    await request("I meant “Pine Forest”.", surface);
    await request("'~/archive/Pine'", surface);
    expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
      type: "text", content: expect.stringContaining("“archive/Pine”"),
    });
    expect(adapter.allPrompts()).toHaveLength(0);
    expect(scans).toBe(0);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  });

  it("does not park a lookup retry as a new task on " + surface, async () => {
    await request("Tìm dự án OldPine trên máy.", surface);
    await request("Thử lại.", surface);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  });
}

function pending() {
  const questions = pendingForConversation(interactions());
  expect(questions).toHaveLength(1);
  return questions[0]!;
}

async function answer(questionId: string, body: { text: string } | { optionIds: string[] }) {
  return handleRequest({ services, now: services.conductor.now, newConversationId: () => conversationId }, {
    method: "POST", path: `/conversations/${conversationId}/questions/${questionId}/answer`, query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, "x-clarkcant-surface": "composer" },
    body: JSON.stringify(body),
  });
}

it("keeps HTTP and spoken clarifications inside the approved index after a miss, restart and reissue", async () => {
  await model({ callTools: [find("Missing"), question], reply: "Which folder?" });
  await send("Where is Missing?");
  const first = pending();
  await turn!.dispose();
  services.runtime.close();
  services = boot();
  await model(
    { callTools: [search, find("Pine"), search, choice], reply: "Which one?" },
    { callTool: search, reply: "Searched." },
  );
  expect((await answer(first.questionId, { text: "Pine" })).status).toBe(200);
  expect(scans).toBe(0);
  expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks).toContainEqual(
    expect.objectContaining({ type: "tool-activity", name: "find_project", status: "done",
      result: expect.stringMatching(/^1 match\(es\):\n- Pine .* at ~\/Pine$/u) }),
  );
  const second = pending();
  const reissued = askQuestionAgain({ ...interactions(), now: () => instantSchema.parse("2099-01-01T00:00:00.000Z") }, second.questionId);
  if (!reissued.ok) throw new Error(reissued.message);
  const spoken = { conversationId, questionId: reissued.questionId, optionIds: [second.options[0]!.id], commandLimit: { forbidden: true } };
  expect(await answerSpokenQuestion(services, spoken)).toMatchObject({ ok: true, message: expect.stringContaining("“Pine”") });
  expect((await answerSpokenQuestion(services, spoken)).ok).toBe(false);
  expect(scans).toBe(0);
  expect(transcript()).not.toContain("outside-marker.txt");
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  await send("Search all drives for outside-marker.");
  expect(scans).toBe(1);
  expect(transcript()).toContain("outside-marker.txt");
});

for (const failed of [false, true]) {
  it("does not revive a lookup after a newer host reply when the model " + (failed ? "fails" : "answers"), async () => {
    await model({ callTools: [find("Missing"), question], reply: "Which folder?" });
    await apiMessage("Locate the Missing project.", false);
    let started!: () => void;
    let release!: () => void;
    const answering = new Promise<void>((resolve) => { started = resolve; });
    const wait = new Promise<void>((resolve) => { release = resolve; });
    services.conductor.respondWithModel = async () => {
      started();
      await wait;
      if (failed) throw new Error("Provider unavailable");
      const text = "Checked the folder.";
      return { text, segments: [{ kind: "text", text }], provider: "test", model: "test", elapsedMs: 1 };
    };
    const pendingAnswer = answer(pending().questionId, { text: "Pine" });
    await answering;
    appendHostReply(services, { conversationId, text: "Other answer.", at: services.conductor.now() });
    release();
    expect((await pendingAnswer).status).toBe(200);
    if (failed) expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
      type: "system-card", status: "blocked",
    });
    else expect(latestReply()).toBe("Checked the folder.");
    expect(currentProjectPrompt(services.projects, conversationId)).toBeUndefined();
  });
}

it("accepts a new greeting after the model answers a lookup clarification", async () => {
  const adapter = await model(
    { callTools: [find("Missing"), question], reply: "Which folder?" },
    { callTool: find("Pine"), reply: "Checked the folder." },
    "Hello again.",
  );
  await apiMessage("Locate the Missing project.", true);
  expect((await answer(pending().questionId, { text: "Pine" })).status).toBe(200);
  expect(adapter.allPrompts()).toHaveLength(2);
  await request("Hello", "composer");
  expect(latestReply()).toContain("Hello again.");
  expect(adapter.allPrompts()).toHaveLength(3);
});

it("keeps a retry local after the model fails to answer a lookup clarification", async () => {
  installTaskRunner(services.conductor);
  await model({ callTools: [find("Missing"), question], reply: "Which folder?" });
  await apiMessage("Locate the Missing project.", false);
  services.conductor.respondWithModel = async () => { throw new Error("Provider unavailable"); };
  expect((await answer(pending().questionId, { text: "Pine" })).status).toBe(200);
  expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
    type: "system-card", status: "blocked",
  });
  await request("Thử lại.", "voice");
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  await request("Pine", "composer");
  expect(latestReply()).toContain("“Pine”");
  expect(allRows(services.runtime.db, "SELECT run_id FROM runs")).toEqual([]);
  expect(scans).toBe(0);
});

it("does not park work when a named lookup's answer arrives without a model", async () => {
  await model({ callTool: choice, reply: "Which one?" });
  await send("Locate the Pine project");
  delete services.conductor.respondWithModel;
  expect((await answer(pending().questionId, { optionIds: ["option-1"] })).status).toBe(200);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
    type: "text", content: expect.stringMatching(/thư mục được phép|approved folder/u),
  });
  await request("Try again.", "composer");
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  await request("~/Pine", "voice");
  expect(latestReply()).toContain("“Pine”");
});

function indexCopy() {
  const second = join(approved, "copies", "Pine");
  mkdirSync(second, { recursive: true });
  expect(indexDirectoryPath(services.projects, second).ok).toBe(true);
  return second;
}

function latestReply() {
  const blocks = messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks ?? [];
  return blocks.flatMap((block) => block.type === "text" ? [block.content] : []).join("\n");
}

function mixedFolderQuestion(kind: "single-choice" | "multi-choice") {
  const copies = join(approved, "copies");
  const folders = ["Cedar", "Elm"].map((name) => {
    const path = join(copies, name);
    mkdirSync(path, { recursive: true });
    expect(indexDirectoryPath(services.projects, path).ok).toBe(true);
    return bindProjectOption(services.projects, { id: name, label: "copies/" + name });
  });
  const asked = createQuestion(interactions(), {
    kind, question: "Which folder?", allowOther: true, options: [...folders, { id: "none", label: "None" }],
  }, "project-lookup");
  if (!asked.ok) throw new Error(asked.message);
  return { copies, cedar: join(copies, "Cedar"), questionId: asked.interaction.questionId, optionId: folders[0]!.id };
}

for (const correction of ["name", "absolute path"]) it("checks the original folder identity after changing roots and retrying by " + correction, async () => {
  const { copies, cedar, questionId, optionId } = mixedFolderQuestion("single-choice");
  services.projects.roots = () => [copies];
  renameSync(cedar, join(copies, "moved"));
  mkdirSync(cedar);
  expect((await answer(questionId, { optionIds: [optionId] })).status).toBe(200);
  expect(latestReply()).not.toContain("Cedar");
  const adapter = await model({ callTool: search, reply: "Searched." });
  await request(correction === "name" ? "Cedar" : `"${cedar}"`, "composer");
  expect(latestReply()).not.toContain("Cedar");
  await request("Elm", "voice");
  expect(latestReply()).toContain("“Elm”");
  expect(adapter.allPrompts()).toEqual([]);
  expect(transcript()).not.toMatch(/outside-marker|cc-lookup-answer-/u);
});

for (const kind of ["single-choice", "multi-choice"] as const) it("keeps the folder identities when no folder is chosen without a model on " + kind, async () => {
  const { copies, cedar, questionId } = mixedFolderQuestion(kind);
  expect((await answer(questionId, { optionIds: kind === "single-choice" ? ["none"] : [] })).status).toBe(200);
  expect(latestReply()).toMatch(/chưa có mô hình|no model/u);
  services.runtime.close();
  renameSync(cedar, join(copies, "moved"));
  mkdirSync(cedar);
  services = boot();
  const adapter = await model({ callTool: search, reply: "Searched." });
  await request("~/copies/Cedar", "voice");
  expect(latestReply()).not.toContain("Cedar");
  await request("~/copies/Elm", "composer");
  expect(latestReply()).toContain("“copies/Elm”");
  expect(adapter.allPrompts()).toEqual([]);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

it("accepts another indexed name after declining a card whose choices are still live", async () => {
  const { questionId } = mixedFolderQuestion("single-choice");
  expect((await answer(questionId, { optionIds: ["none"] })).status).toBe(200);
  await request("Pine", "composer");
  expect(latestReply()).toContain("“Pine”");
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

it("keeps a finder choice bound across restart without reading a location from the provider's option ID", async () => {
  indexCopy();
  const folders = { name: "ask_user_question", params: {
    question: "Which folder?", kind: "single-choice",
    options: [{ id: "copies", label: "~/Pine" }, { id: "original", label: "~/copies/Pine" }, { id: "again", label: "copies/Pine" }],
  } };
  await model({ callTools: [find("Pine"), folders], reply: "Which one?" });
  await send("Where is Pine?");
  expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks).toContainEqual(
    expect.objectContaining({ type: "tool-activity", name: "find_project",
      result: expect.stringMatching(/Ask which approved directory[\s\S]*~\/copies\/Pine/u) }),
  );
  await turn!.dispose();
  services.runtime.close();
  services = boot();
  const asked = pending();
  expect(asked.options.map((option) => option.label)).toEqual(["Pine", "copies/Pine"]);
  expect((await answer(asked.questionId, { optionIds: ["original"] })).status).toBe(409);
  const chosen = answerFromUtterance(asked, "copies Pine");
  expect(chosen).toEqual({ optionIds: [asked.options[1]!.id] });
  const spoken = { conversationId, questionId: asked.questionId, ...chosen, commandLimit: { forbidden: true } };
  expect(await answerSpokenQuestion(services, spoken)).toMatchObject({ ok: true, message: expect.stringContaining("“copies/Pine”") });
  expect(latestReply()).toContain("“copies/Pine”");
  expect(transcript()).not.toContain("cc-lookup-answer-");
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

it("refuses an old unbound folder choice even when a matching relative location is available", async () => {
  indexCopy();
  const asked = createQuestion(interactions(), {
    kind: "single-choice", question: "Which folder?",
    options: [{ id: "folder-1", label: "Pine" }, { id: "folder-2", label: "copies/Pine" }],
  }, "project-lookup");
  if (!asked.ok) throw new Error(asked.message);
  const adapter = await model({ callTools: [search, find("Pine")], reply: "Found a different project." });
  expect((await answer(asked.interaction.questionId, { optionIds: ["folder-2"] })).status).toBe(200);
  expect(latestReply()).toMatch(/thư mục được phép|approved folder/u);
  expect(latestReply()).not.toContain("Pine");
  expect(adapter.allPrompts()).toHaveLength(0);
  expect(scans).toBe(0);
});

async function apiMessage(text: string, stream: boolean) {
  const result = await handleRequest({ services }, {
    method: "POST", path: `/conversations/${conversationId}/messages${stream ? "/stream" : ""}`, query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
    body: JSON.stringify({ text }),
  });
  if (!stream) return result.body;
  if (!result.stream) throw new Error("Expected a streamed reply");
  const frames: { event: string; data: unknown }[] = [];
  await result.stream.run(sseParser((event, data) => frames.push({ event, data })));
  expect(JSON.stringify(frames)).not.toMatch(/outside-marker|cc-lookup-answer-/u);
  expect(frames.at(-1)?.event).toBe("done");
  return frames.at(-1)?.data;
}

for (const stream of [false, true]) {
  const route = stream ? "streaming" : "plain";
  it(`keeps a ${route} API lookup and its answer out of an installed task runner`, async () => {
    installTaskRunner(services.conductor);
    const adapter = await model(
      { callTools: [search, find("Missing"), question], reply: "Which folder?" },
      { callTools: [search, find("Pine"), search], reply: "Checked the folder." },
    );
    expect(await apiMessage("Locate the Missing project.", stream)).toMatchObject({ resolution: "model", taskId: null });
    expect((await answer(pending().questionId, { text: "Pine" })).status).toBe(200);
    await request(stream ? "Ý mình là Pine." : "I meant Pine.", stream ? "voice" : "composer");
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(latestReply()).toContain("“Pine”");
    expect(adapter.allPrompts()).toHaveLength(2);
    expect(scans).toBe(0);
    expect(transcript()).toContain("1 match(es)");
    expect(transcript()).not.toMatch(/outside-marker|cc-lookup-answer-/u);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT run_id FROM runs")).toEqual([]);
    expect(readFileSync(join(approved, "Pine", "package.json"), "utf8")).toBe("{}");
    expect(readFileSync(join(other, "outside-marker.txt"), "utf8")).toBe("marker");
    expect(await apiMessage("Search all drives for the Pine project.", stream)).toMatchObject({ resolution: "task-dispatched" });
  });

  it(`keeps a combined website and project request off the ${route} API runner`, async () => {
    installTaskRunner(services.conductor);
    const text = "Capture the website of the local Pine project and update README";
    expect(await apiMessage(text, stream)).toMatchObject({ resolution: "clarification", taskId: null });
    const adapter = await model({ callTool: search, reply: "Unable to capture the site." });
    expect(await apiMessage(text, stream)).toMatchObject({ resolution: "model", taskId: null });
    expect(adapter.allPrompts()).toHaveLength(1);
    expect(scans).toBe(0);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT run_id FROM runs")).toEqual([]);
    expect(transcript()).not.toContain("outside-marker");
  });

  it(`clarifies a ${route} API project request without a model instead of parking or delegating it`, async () => {
    expect(await apiMessage("Tìm dự án Pine trên máy.", stream)).toMatchObject({ resolution: "clarification", taskId: null });
    expect(latestReply()).toMatch(/thư mục được phép|approved folder/u);
    installTaskRunner(services.conductor);
    expect(await apiMessage("In one minute fix the bug in the Pine project.", stream))
      .toMatchObject({ resolution: "clarification", taskId: null });
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT run_id FROM runs")).toEqual([]);
  });
}

for (const [command, status, verdict, exitCode] of [
  ['node -e "process.exit(7)"', "failed", "contradicted", 7],
  ["echo Clark", "done", "verified", 0],
] as const) {
  it(`streams and saves the same outcome after exit ${exitCode} in the resolved voice project`, async () => {
    await model({ callTool: { name: "run_command", params: { where: "Pine", command } }, reply: "" });
    const events: VoiceProgress["event"][] = [];
    const spoken = await answerSpokenSentence(services, {
      conversationId, text: "Check Pine.", at: services.conductor.now(), onProgress: ({ event }) => events.push(event),
    });
    const blocks = messagesSince(services.runtime.db, conversationId, 0).at(-1)!.blocks;
    expect(blocks).toContainEqual(expect.objectContaining({
      type: "evidence", kind: "exit-status", verdict, summary: expect.stringMatching(new RegExp(`(?:code|mã) ${exitCode}\\b`, "u")),
    }));
    const start = events.find((event) => event.type === "tool-start");
    expect(start?.name).toBe("run_command");
    expect(events.filter((event) => event.type === "tool-end")).toMatchObject([{ toolCallId: start?.toolCallId, status }]);
    expect(blocks.filter((block) => block.type === "tool-activity")).toMatchObject([
      { status, args: { command, decision: "guarded" } },
      { status, toolCallId: start?.toolCallId },
    ]);
    expect(spoken.reply).toMatch(/Chat|cuộc trò chuyện/u);
    expect(spoken.reply).not.toMatch(/process\.exit|Clark|Pine|\bms\b|\d/u);
  });
}

it("verifies the chosen command folder locally without handing work to a newly installed task runner", async () => {
  indexCopy();
  await model(
    { callTool: { name: "run_command", params: { where: "Pine", command: "check" } }, reply: "Which one?" },
    { callTools: [search, find("copies/Pine")], reply: "Checked the index." },
  );
  await send("Check Pine.");
  const asked = pending();
  expect(asked.options).toHaveLength(2);
  installTaskRunner(services.conductor);
  const chosen = asked.options.find((option) => option.label === "copies/Pine")!;
  expect((await answer(asked.questionId, { optionIds: [chosen.id] })).status).toBe(200);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  expect(scans).toBe(0);
  expect(latestReply()).toContain("copies/Pine");
  expect(transcript()).not.toContain("Checked the index.");
  expect(transcript()).not.toContain("Ask which approved directory");
});

for (const change of ["revoked", "replaced", "moved", "ambiguous"]) it(`rejects the ${change} choice without switching to the other Pine`, async () => {
  const second = indexCopy();
  await model(
    { callTool: { name: "run_command", params: { where: "Pine", command: "check" } }, reply: "Which one?" },
    { callTools: [search, find("Pine")], reply: "Found the other Pine." },
  );
  await send("Check Pine.");
  const asked = pending();
  const chosen = asked.options.find((option) => option.label === "copies/Pine")!;
  if (change === "revoked" || change === "ambiguous") {
    const duplicate = join(other, "copies", "Pine");
    mkdirSync(duplicate, { recursive: true });
    services.projects.roots = () => change === "revoked" ? [other] : [other, approved];
    expect(indexDirectoryPath(services.projects, duplicate).ok).toBe(true);
  } else {
    renameSync(second, join(approved, "moved"));
    if (change === "replaced") mkdirSync(second);
  }
  const spoken = { conversationId, questionId: asked.questionId, optionIds: [chosen.id], commandLimit: { forbidden: false } };
  expect(await answerSpokenQuestion(services, spoken)).toMatchObject({
    ok: true, message: expect.stringMatching(/thư mục được phép|approved folder/u),
  });
  expect(latestReply()).not.toMatch(/Pine|outside-marker/u);
  expect((await answerSpokenQuestion(services, spoken)).ok).toBe(false);
  await request("Thử lại.", "voice");
  expect(scans).toBe(0);
  expect(latestReply()).not.toMatch(/Pine|outside-marker/u);
  if (change === "replaced") {
    await turn!.dispose();
    services.runtime.close();
    services = boot();
    await model({ callTool: search, reply: "Searched." });
  }
  await request("~/copies/Pine", "composer");
  expect(latestReply()).not.toMatch(/Pine|outside-marker/u);
  if (change !== "revoked") {
    await request("~/Pine", "voice");
    expect(latestReply()).toContain("“Pine”");
  }
  expect(scans).toBe(0);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

for (const surface of ["composer", "voice"] as const) {
  it("keeps corrections to a rejected folder local after restart on " + surface, async () => {
    indexCopy();
    await pendingFolderCorrection();
    services.runtime.close();
    services = boot();
    const adapter = await model({ callTool: search, reply: "Searched." });
    for (const correction of ["Try again.", "Thử lại.", "Pine", `"${other}"`, `"${join(other, "find", "project")}"`, "."]) {
      await request(correction, surface);
      expect(scans).toBe(0);
      expect(latestReply()).toMatch(/thư mục được phép|approved folder/u);
      expect(latestReply()).not.toContain("Pine");
    }
    expect(transcript()).not.toMatch(/outside-marker|cc-lookup-answer-/u);
    await request("~/copies/Pine", surface);
    expect(latestReply()).toContain("“copies/Pine”");
    expect(adapter.allPrompts()).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(readdirSync(other)).toEqual(["outside-marker.txt"]);
    expect(readFileSync(join(other, "outside-marker.txt"), "utf8")).toBe("marker");
  });

  it("permits a separate search immediately after a rejected folder on " + surface, async () => {
    await pendingFolderCorrection();
    await model({ callTool: search, reply: "Searched." });
    await request("Search all drives for outside-marker.", surface);
    expect(scans).toBe(1);
    expect(transcript()).toContain("outside-marker.txt");
  });
}

async function pendingFolderCorrection() {
  const asked = createQuestion(interactions(), question.params, "project-lookup");
  if (!asked.ok) throw new Error(asked.message);
  expect((await answer(asked.interaction.questionId, { text: other })).status).toBe(200);
}

function correctionRequest(text: string, stream: boolean, items: ComposerReference[] = []) {
  return {
    method: "POST", path: `/conversations/${conversationId}/messages${stream ? "/stream" : ""}`, query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, "x-clarkcant-surface": "composer" },
    body: JSON.stringify({ text, references: { version: 1, items } }),
  };
}

function projectChip(path: string) {
  const indexed = indexDirectoryPath(services.projects, path);
  if (!indexed.ok) throw new Error(indexed.message);
  return { kind: "project" as const, projectId: indexed.projectId, label: basename(path) };
}

async function submitChip(project: ReturnType<typeof projectChip>, stream: boolean, text = ` @${project.label}  `) {
  const response = await handleRequest({ services }, correctionRequest(text, stream, [project]));
  if (stream) {
    if (!response.stream) throw new Error("Expected a streamed reply");
    const chunks: string[] = [];
    await response.stream.run((chunk) => chunks.push(chunk));
    expect(chunks.at(-1)).toMatch(/^event: done/u);
  } else expect([200, 202]).toContain(response.status);
}

it("names the verified project when the selected checkout is itself the approved root", async () => {
  const path = join(approved, "Pine");
  initCheckout(path);
  services.projects.roots = () => [path];
  const chip = projectChip(path);
  await request("Find the local Git project OldPine.", "composer");
  await submitChip(chip, true);
  expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks[0]).toMatchObject({
    type: "text", content: expect.stringContaining("“Pine”"),
  });
});

for (const stream of [false, true]) {
  const route = stream ? "stream" : "POST";
  it("uses only the selected project chip after a Git miss on " + route, async () => {
    const copy = indexCopy();
    initCheckout(join(approved, "Pine"));
    const chip = projectChip(copy);
    const adapter = await model({ callTool: search, reply: "Searched." });
    await request("Find the local Git project OldPine.", "composer");
    await submitChip(chip, stream);
    expect(scans).toBe(0);
    expect(latestReply()).not.toContain("Pine");
    initCheckout(copy);
    await submitChip({ ...chip, label: "Not Pine" }, stream);
    expect(latestReply()).not.toContain("Pine");
    await submitChip(chip, stream);
    expect(latestReply()).toContain("“copies/Pine”");
    expect(adapter.allPrompts()).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(transcript()).not.toMatch(/outside-marker|cc-lookup-answer-/u);
  });

  it("keeps a multiword project chip local after a folder miss without a model on " + route, async () => {
    const path = join(approved, "Pine Forest");
    mkdirSync(path);
    const chip = projectChip(path);
    await pendingFolderCorrection();
    installTaskRunner(services.conductor);
    const unexpected = (): never => { throw new Error("A project correction changed another turn"); };
    services.turnControl = { running: () => [conversationId], interrupt: unexpected, steer: unexpected, runInBackground: unexpected };
    await submitChip(chip, stream);
    expect(latestReply()).toContain("“Pine Forest”");
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    expect(allRows(services.runtime.db, "SELECT run_id FROM runs")).toEqual([]);
  });
}

it("checks the original folder choice before accepting a project chip after replacement", async () => {
  const { copies, cedar, questionId } = mixedFolderQuestion("single-choice");
  const chip = projectChip(cedar);
  expect((await answer(questionId, { optionIds: ["none"] })).status).toBe(200);
  renameSync(cedar, join(copies, "moved"));
  mkdirSync(cedar);
  const adapter = await model({ callTool: search, reply: "Searched." });
  await submitChip(chip, true);
  expect(latestReply()).not.toContain("Cedar");
  await submitChip(projectChip(join(copies, "Elm")), false);
  expect(latestReply()).toContain("“copies/Elm”");
  expect(adapter.allPrompts()).toEqual([]);
  expect(scans).toBe(0);
});

it("keeps a project chip bound to the original choice when a second root adds the same display path", async () => {
  const { cedar, questionId } = mixedFolderQuestion("single-choice");
  const original = projectChip(cedar);
  expect((await answer(questionId, { optionIds: ["none"] })).status).toBe(200);
  const copy = join(other, "copies", "Cedar");
  mkdirSync(copy, { recursive: true });
  services.projects.roots = () => [other, approved];
  const adapter = await model({ callTool: search, reply: "Searched." });
  await submitChip(projectChip(copy), false);
  expect(latestReply()).not.toContain("Cedar");
  await submitChip(original, true);
  expect(latestReply()).toContain("“copies/Cedar”");
  expect(adapter.allPrompts()).toEqual([]);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

it("keeps a project chip with trailing whitespace local but requires the exact live label", async () => {
  const chip = projectChip(join(approved, "Pine"));
  await pendingFolderCorrection();
  const adapter = await model({ callTool: search, reply: "Searched." });
  await submitChip({ ...chip, label: "Pine " }, false);
  expect(scans).toBe(0);
  expect(latestReply()).not.toContain("Pine");
  await submitChip(chip, true);
  expect(latestReply()).toContain("“Pine”");
  expect(adapter.allPrompts()).toEqual([]);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

for (const label of ["Pine", "Pine "]) it(`discards a delayed project chip “${label}” when a lookup prompt arrives after Send`, async () => {
  const path = join(approved, "Pine");
  initCheckout(path);
  const chip = projectChip(path);
  const adapter = await model({ callTool: search, reply: "Searched." });
  const response = await handleRequest({ services }, correctionRequest("@Pine", true, [{ ...chip, label }]));
  if (!response.stream) throw new Error("Expected a streamed reply");
  await request("Find the local Git project OldPine.", "composer");
  const before = transcript();
  const chunks: string[] = [];
  await response.stream.run((chunk) => chunks.push(chunk));
  expect(chunks.map((chunk) => chunk.split("\n")[0])).toEqual(["event: error"]);
  expect(chunks[0]).toContain("TURN_FAILED");
  expect(transcript()).toBe(before);
  await submitChip(chip, false);
  expect(latestReply()).toContain("“Pine”");
  expect(adapter.allPrompts()).toEqual([]);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

it("preserves an independent instruction beside a delayed project chip across a new lookup prompt", async () => {
  const adapter = await model("Ready to review.");
  const chip = projectChip(join(approved, "Pine"));
  const response = await handleRequest({ services }, correctionRequest("@Pine summarize this project", true, [chip]));
  if (!response.stream) throw new Error("Expected a streamed reply");
  await request("Find the local Git project OldPine.", "composer");
  const chunks: string[] = [];
  await response.stream.run((chunk) => chunks.push(chunk));
  expect(chunks.at(-1)).toMatch(/^event: done/u);
  expect(adapter.allPrompts()).toHaveLength(1);
  expect(latestReply()).toContain("Ready to review.");
});

it("leaves an unprompted project chip on the ordinary turn route", async () => {
  const adapter = await model("Which task?");
  const interrupts: string[] = [];
  const unexpected = (): never => { throw new Error("A chip joined a running turn"); };
  services.turnControl = {
    running: () => [conversationId], steer: unexpected, runInBackground: unexpected,
    interrupt(id) { interrupts.push(id); return true; },
  };
  await submitChip(projectChip(join(approved, "Pine")), false);
  expect(interrupts).toEqual([conversationId]);
  expect(adapter.allPrompts()).toHaveLength(1);
  expect(latestReply()).toContain("Which task?");
});

it("discards a delayed multiword project chip if a different reply arrived first", async () => {
  const path = join(approved, "Pine Forest");
  mkdirSync(path);
  await pendingFolderCorrection();
  const adapter = await model({ callTool: search, reply: "Searched." });
  const response = await handleRequest({ services }, correctionRequest("@Pine Forest", true, [projectChip(path)]));
  if (!response.stream) throw new Error("Expected a streamed reply");
  appendHostReply(services, { conversationId, text: "Other answer.", at: services.conductor.now() });
  const before = transcript();
  const chunks: string[] = [];
  await response.stream.run((chunk) => chunks.push(chunk));
  expect(scans).toBe(0);
  expect(adapter.allPrompts()).toEqual([]);
  expect(chunks).toEqual([expect.stringMatching(/^event: error\ndata: .*TURN_FAILED/u)]);
  expect(transcript()).toBe(before);
});

it("rechecks a delayed project chip without substituting another checkout of the same name", async () => {
  const copy = indexCopy();
  const original = join(approved, "Pine");
  initCheckout(copy);
  initCheckout(original);
  await request("Find the local Git project OldPine.", "composer");
  const adapter = await model({ callTool: search, reply: "Searched." });
  const response = await handleRequest({ services }, correctionRequest("@Pine", true, [projectChip(copy)]));
  if (!response.stream) throw new Error("Expected a streamed reply");
  renameSync(copy, join(approved, "moved"));
  const chunks: string[] = [];
  await response.stream.run((chunk) => chunks.push(chunk));
  expect(chunks.at(-1)).toMatch(/^event: done/u);
  expect(latestReply()).not.toContain("Pine");
  await submitChip(projectChip(original), false);
  expect(latestReply()).toContain("“Pine”");
  expect(adapter.allPrompts()).toEqual([]);
  expect(scans).toBe(0);
});

it("preserves alias commands and explicit searches beside a project chip after a miss", async () => {
  const path = join(approved, "Pine");
  initCheckout(path);
  const chip = projectChip(path);
  const adapter = await model({ callTool: search, reply: "Searched." });
  await pendingFolderCorrection();
  await submitChip(chip, true, "@Pine list project aliases");
  expect(latestReply()).toMatch(/chưa có tên gọi khác|has no aliases/u);
  await pendingFolderCorrection();
  await submitChip(chip, false, "@Pine Search all drives for outside-marker.");
  expect(adapter.allPrompts()).toHaveLength(1);
  expect(scans).toBe(1);
  expect(transcript()).toContain("outside-marker.txt");
});

it("permits a separate request or a simple acknowledgement after finding the project", async () => {
  initCheckout(join(approved, "Pine"));
  const adapter = await model("You're welcome.", { callTool: search, reply: "Searched." });
  await request("Find the local Git project Pine.", "composer");
  await request("Thanks.", "voice");
  expect(latestReply()).toContain("You're welcome.");
  await request("Find the local Git project Pine.", "voice");
  await request("Search all drives for outside-marker.", "composer");
  expect(adapter.allPrompts()).toHaveLength(2);
  expect(scans).toBe(1);
  expect(transcript()).toContain("outside-marker.txt");
});

it("rechecks access and hides the path when correcting a verified Git location", async () => {
  initCheckout(join(approved, "Pine"));
  const adapter = await model({ callTool: search, reply: "Searched." });
  await request("Find the local Git project Pine.", "voice");
  await request("I meant ~/Pine.", "stream");
  expect(latestReply()).toContain("“Pine”");
  expect(transcript()).not.toContain("~/Pine");
  services.projects.roots = () => [];
  await request("I meant Pine.", "composer");
  expect(latestReply()).not.toContain("“Pine”");
  expect(adapter.allPrompts()).toEqual([]);
  expect(scans).toBe(0);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

it("rejects a late correction after a newer successful lookup of the same project", async () => {
  initCheckout(join(approved, "Pine"));
  const adapter = await model({ callTool: search, reply: "Searched." });
  await request("Find the local Git project Pine.", "voice");
  const response = await handleRequest({ services }, correctionRequest("I meant Cedar.", true));
  if (!response.stream) throw new Error("Expected a streamed reply");
  await request("Find the local Git project Pine.", "composer");
  const before = transcript();
  const chunks: string[] = [];
  await response.stream.run((chunk) => chunks.push(chunk));
  expect(chunks).toEqual([expect.stringMatching(/^event: error\ndata: .*TURN_FAILED/u)]);
  expect(transcript()).toBe(before);
  expect(adapter.allPrompts()).toEqual([]);
  expect(scans).toBe(0);
});

it("retains the original folder identity after a successful choice and a later correction", async () => {
  const second = indexCopy();
  await model({ callTool: { name: "run_command", params: { where: "Pine", command: "check" } }, reply: "Which one?" });
  await send("Check Pine.");
  const asked = pending();
  const chosen = asked.options.find((option) => option.label === "copies/Pine")!;
  expect((await answer(asked.questionId, { optionIds: [chosen.id] })).status).toBe(200);
  expect(latestReply()).toContain("“copies/Pine”");
  await request("I meant ~/Pine.", "composer");
  expect(latestReply()).toContain("“Pine”");
  renameSync(second, join(approved, "moved"));
  mkdirSync(second);
  expect(indexDirectoryPath(services.projects, second).ok).toBe(true);
  await request("Ý mình là ~/copies/Pine.", "voice");
  expect(latestReply()).not.toContain("Pine");
  expect(scans).toBe(0);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

it("discards a plain correction when another reply arrives during message validation", async () => {
  await pendingFolderCorrection();
  const adapter = await model({ callTool: search, reply: "Searched." });
  const waiting = handleConversationRoutes({
    services, request: correctionRequest("~/private-marker", false),
    segments: ["conversations", conversationId, "messages"], at: services.conductor.now,
  });
  appendHostReply(services, { conversationId, text: "Other answer.", at: services.conductor.now() });
  const before = transcript();
  const response = await waiting;
  expect(scans).toBe(0);
  expect(adapter.allPrompts()).toEqual([]);
  expect(response.status).toBe(409);
  expect(response.body).toMatchObject({ code: "TURN_FAILED", message: expect.stringMatching(/tìm lại dự án|find the project again/u) });
  expect(transcript()).toBe(before);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
});

for (const change of ["unrelated reply", "new retry of the same question"]) {
  it("discards a streamed correction after another answer (" + change + ")", async () => {
    await pendingFolderCorrection();
    const adapter = await model({ callTool: search, reply: "Searched." });
    const response = await handleRequest({ services }, correctionRequest("~/private-marker. Do not run commands.", true));
    if (!response.stream) throw new Error("Expected a streamed reply");
    if (change === "unrelated reply") {
      appendHostReply(services, { conversationId, text: "Other answer.", at: services.conductor.now() });
    } else {
      await request("Thử lại.", "voice");
    }
    const before = transcript();
    const chunks: string[] = [];
    await response.stream.run((chunk) => chunks.push(chunk));
    expect(scans).toBe(0);
    expect(adapter.allPrompts()).toEqual([]);
    expect(chunks).toEqual([expect.stringMatching(/^event: error\ndata: .*TURN_FAILED.*(?:tìm lại dự án|find the project again)/u)]);
    expect(chunks.join("")).not.toContain("private-marker");
    expect(transcript()).toBe(before);
    expect(JSON.stringify(allRows(services.runtime.db, "SELECT text FROM history_fts"))).not.toContain("private-marker");
    expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
    if (change === "new retry of the same question") {
      await request("~/Pine", "stream");
      expect(latestReply()).toContain("“Pine”");
    }
  });
}

it("preserves an independent streamed search even if another answer arrives first", async () => {
  await pendingFolderCorrection();
  const adapter = await model({ callTool: search, reply: "Searched." });
  const response = await handleRequest({ services }, correctionRequest("Search all drives for outside-marker. Do not run commands.", true));
  if (!response.stream) throw new Error("Expected a streamed reply");
  appendHostReply(services, { conversationId, text: "Other answer.", at: services.conductor.now() });
  const chunks: string[] = [];
  await response.stream.run((chunk) => chunks.push(chunk));
  expect(chunks.at(-1)).toMatch(/^event: done/u);
  expect(adapter.allPrompts()).toHaveLength(1);
  expect(scans).toBe(1);
  expect(transcript()).toContain("outside-marker.txt");
});

it("keeps folder corrections out of a running turn and a newly available task runner", async () => {
  await pendingFolderCorrection();
  installTaskRunner(services.conductor);
  const unexpected = (): never => { throw new Error("A folder correction changed another turn"); };
  services.turnControl = { running: () => [conversationId], interrupt: unexpected, steer: unexpected, runInBackground: unexpected };
  await request("Try again.", "composer");
  await request(`"${other}"`, "stream");
  await request("Pine", "voice");
  expect(latestReply()).toContain("“Pine”");
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  expect(allRows(services.runtime.db, "SELECT run_id FROM runs")).toEqual([]);
});

for (const kind of ["relative", "absolute", "outside"]) it(`keeps a typed ${kind} folder answer local`, async () => {
  const second = indexCopy();
  const adapter = await model(
    { callTools: [find("Pine"), question], reply: "Which folder?" },
    { callTools: [search, find("Pine")], reply: "Ambiguous." },
  );
  await send("Where is Pine?");
  const text = kind === "relative" ? "copies/Pine" : kind === "absolute" ? second : other;
  expect((await answer(pending().questionId, { text })).status).toBe(200);
  if (kind === "outside") expect(latestReply()).toMatch(/thư mục được phép|approved folder/u);
  else expect(latestReply()).toContain("copies/Pine");
  expect(transcript()).not.toContain("Ambiguous.");
  expect(adapter.allPrompts()).toHaveLength(1);
  expect(transcript()).not.toContain("cc-lookup-answer-");
  expect(scans).toBe(0);
});

for (const state of ["live", "moved", "revoked", "ambiguous"]) it(`checks the copied finder location when it is ${state}`, async () => {
  const original = indexCopy();
  const home = state === "ambiguous" ? other : join(other, "person");
  const homonym = join(home, "copies", "Pine");
  mkdirSync(homonym, { recursive: true });
  services.projects.home = () => home;
  services.projects.roots = () => [approved, other];
  expect(indexDirectoryPath(services.projects, homonym).ok).toBe(true);
  const adapter = await model({ callTools: [find("Pine"), question], reply: "Which folder?" });
  const result = await send("Where is Pine?");
  const lookup = result.messages.flatMap((message) => message.blocks)
    .find((block) => block.type === "tool-activity" && block.name === "find_project");
  if (lookup?.type !== "tool-activity") throw new Error("Missing project lookup");
  const displayed = lookup.result?.match(/ at (~\/copies\/Pine)$/mu)?.[1];
  if (!displayed) throw new Error("The lookup did not display the indexed location");
  if (state === "moved") renameSync(original, join(approved, "moved"));
  if (state === "revoked") services.projects.roots = () => [other];
  expect((await answer(pending().questionId, { text: displayed })).status).toBe(200);
  if (state === "live") expect(latestReply()).toContain("“copies/Pine”");
  else expect(latestReply()).not.toContain("Pine");
  expect(latestReply()).toMatch(/thư mục được phép|approved folder/u);
  expect(adapter.allPrompts()).toHaveLength(1);
  expect(scans).toBe(0);
});

it("bounds questions in a reply even when a provider asks before completing its lookup", async () => {
  await model(
    { callTools: [form, question, find("Unknown")], reply: "Which one?" },
    { callTool: search, reply: "Asked." },
  );
  await send("Where is Unknown?");
  expect(transcript()).not.toContain("form-card");
  expect(messagesSince(services.runtime.db, conversationId, 0).at(-1)?.blocks).toContainEqual(
    expect.objectContaining({ type: "tool-activity", name: "ask_user", status: "failed" }),
  );
  expect((await answer(pending().questionId, { text: "Pine" })).status).toBe(200);
  expect(scans).toBe(0);
});

it("only allows forms on independent requests, including after an ordinary question", async () => {
  await model(
    { callTools: [find("Unknown"), form], reply: "Which folder?" },
    { callTool: question, reply: "Which folder?" },
    { callTool: form, reply: "Fill this in." },
  );
  await send("Where is Unknown?");
  expect(transcript()).not.toContain("form-card");
  await send("Help me with a questionnaire.");
  expect((await answer(pending().questionId, { text: "Home" })).status).toBe(200);
  expect(transcript()).toContain("form-card");
});
