import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect } from "vitest";

import { capabilityRefSchema, conversationIdSchema, instantSchema } from "@clarkcant/contracts";
import { handleUserMessage, readExecutionPolicy, registerCapability } from "@clarkcant/core";
import { FakePiAdapter, type ScriptedTurn } from "@clarkcant/pi-adapter";
import { allRows, createConversation, messagesSince } from "@clarkcant/storage";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { answerSpokenQuestion } from "../src/bootstrap/voice-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { askQuestionAgain, pendingForConversation } from "../src/interactions.ts";
import { createModelTurn } from "../src/model-turn.ts";
import { createNodeTools } from "../src/node-tools.ts";
import { ownedResources } from "../src/preflight.ts";
import { indexDirectoryPath, resolveProject } from "../src/project-finder.ts";
import { interactionDepsFor } from "../src/routes/conversations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

const { it, settled } = trackedTests(30_000);
const conversationId = conversationIdSchema.parse("conv_lookup_answer");
let dir: string;
let approved: string;
let other: string;
let services: NodeServices;
let turn: Awaited<ReturnType<typeof createModelTurn>>;
let scans: number;

const boot = () => bootNodeServices({ dataDir: join(dir, "node"), label: "Project lookup answers" });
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
  const { conductor, search } = services;
  const projects = { ...services.projects, roots: () => [approved], home: () => dir };
  turn = await createModelTurn({
    env: { CC_MODEL_PROVIDER: "test-provider", CC_MODEL_ID: "test-model" }, cwd: approved, adapter: new Adapter({ script }),
    extraTools: ({ beginProjectLookup, commandsForbidden }) => createNodeTools({
      search, projects, beginProjectLookup, commandsForbidden, interactions: interactions(), questions: conductor,
      roots: () => { scans++; return [approved, other]; },
      command: {
        autonomy: () => readExecutionPolicy(conductor, search.principalId), resources: () => ownedResources([approved]),
        fallbackCwd: () => approved, newId: () => conductor.newId("run"),
      },
      resolveFolder: async (intent) => {
        const result = await resolveProject(projects, { intent });
        if (result.status !== "clarify") throw new Error("Expected more than one folder");
        return { status: "ask", message: result.question, options: result.options };
      },
    }),
  });
  if (!turn) throw new Error("No model turn");
  conductor.respondWithModel = turn.answer;
}

function send(text: string) {
  const { nodeId, ownerPrincipalId: principalId } = services.runtime.identity;
  return handleUserMessage(services.conductor, { conversationId, text, principal: { nodeId, principalId, kind: "user" } });
}

function pending() {
  const questions = pendingForConversation(interactions());
  expect(questions).toHaveLength(1);
  return questions[0]!;
}

async function answer(questionId: string, body: { text: string } | { optionIds: string[] }) {
  return handleRequest({ services, now: services.conductor.now, newConversationId: () => conversationId }, {
    method: "POST", path: `/conversations/${conversationId}/questions/${questionId}/answer`, query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` }, body: JSON.stringify(body),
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
    { callTools: [find("Pine"), search], reply: "Found it." },
    { callTool: search, reply: "Searched." },
  );
  expect((await answer(first.questionId, { text: "Pine" })).status).toBe(200);
  expect(scans).toBe(0);
  expect(transcript()).toContain("1 match(es)");
  const second = pending();
  const reissued = askQuestionAgain({ ...interactions(), now: () => instantSchema.parse("2099-01-01T00:00:00.000Z") }, second.questionId);
  if (!reissued.ok) throw new Error(reissued.message);
  const spoken = { conversationId, questionId: reissued.questionId, optionIds: ["option-1"], commandLimit: { forbidden: true } };
  expect(await answerSpokenQuestion(services, spoken)).toMatchObject({ ok: true, message: "Found it." });
  expect((await answerSpokenQuestion(services, spoken)).ok).toBe(false);
  expect(scans).toBe(0);
  expect(transcript()).not.toContain("outside-marker.txt");
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  await send("Search all drives for outside-marker.");
  expect(scans).toBe(1);
  expect(transcript()).toContain("outside-marker.txt");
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
});

it("keeps the command's folder question away from a newly installed task runner", async () => {
  const second = join(approved, "copies", "Pine");
  mkdirSync(second, { recursive: true });
  expect(indexDirectoryPath({ ...services.projects, roots: () => [approved] }, second).ok).toBe(true);
  await model(
    { callTool: { name: "run_command", params: { where: "Pine", command: "check" } }, reply: "Which one?" },
    { callTools: [search, find("Pine")], reply: "Checked the index." },
  );
  await send("Check Pine.");
  const asked = pending();
  expect(asked.options).toHaveLength(2);
  // Exercise real routing and task storage without ever launching a worker on a regression.
  delete services.conductor.runTask;
  registerCapability(services.conductor, {
    ref: capabilityRefSchema.parse("project.code.change@1"), executionNodeId: services.conductor.nodeId,
    summary: "Apply changes", resourceKinds: ["workspace"], effectCategory: "local-write",
    supportsCancellation: true, requiresConnection: false, uiAffordances: [],
    readiness: { installed: true, loaded: true, authenticated: true, authorized: true, healthy: true },
  });
  expect((await answer(asked.questionId, { optionIds: [asked.options[0]!.id] })).status).toBe(200);
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  expect(scans).toBe(0);
  expect(transcript()).toContain("Checked the index.");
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
