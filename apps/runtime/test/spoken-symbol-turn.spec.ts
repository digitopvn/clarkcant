import { createHash, randomUUID } from "node:crypto";
import { type ChildProcess, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMPOSER_SURFACE_HEADER, conversationIdSchema, DEFAULT_EXECUTION_POLICY_CONFIG, gitObservationResponseSchema, instantSchema,
  leaseIdSchema, MACHINE_SURFACE_HEADER,
  type RecognitionProvenance, selectedPatchResponseSchema, taskIdSchema,
} from "@clarkcant/contracts";
import { acquireLease, EXECUTION_POLICY_PREFERENCE_KEY, releaseLease, settleDispatchedTask, writeRegisteredPreference } from "@clarkcant/core";
import { captureManagedDiff, CONTROLLED_CODE_TASK, ensureManagedWorktree } from "@clarkcant/project-work";
import { allRows, createConversation, eventsSince, getTask, getWorkRun, listProjects, messagesSince, readCredential, recordRun, taskEventDocuments } from "@clarkcant/storage";
import { buildRecognitionContext, GeminiTranscribeLiveAdapter, normalizeTranscript, spokenSymbolCollisions } from "@clarkcant/voice-adapters";
import { afterEach, beforeEach, expect } from "vitest";
import { WebSocket } from "ws";

import { attachVoiceGateway } from "../src/voice-session.ts";
import { FixtureLiveAdapter } from "../src/test-support/voice-fixture.ts";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { nodeAllowedDataClasses } from "../src/bootstrap/model-bootstrap.ts";
import { taskWorkSource } from "../src/bootstrap/runtime-bootstrap.ts";
import { nodeWork } from "../src/work-supervisor.ts";
import { STUB_MODEL, STUB_PROVIDER, startStubProvider, writeStubAgentDir } from "./stub-model-provider.ts";
import { answerSpokenQuestion, answerSpokenSentence, attachNodeVoice, voiceQuestion } from "../src/bootstrap/voice-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { indexDirectoryPath } from "../src/project-finder.ts";
import { retainReviewedPatch, reviewedPatch } from "../src/reviewed-patches.ts";
import { answerQuestionForNode, appendHostReply, interactionDepsFor } from "../src/routes/conversations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { askQuestionAgain, createQuestion, pendingForConversation } from "../src/interactions.ts";
import { spokenSymbolAnswer, spokenSymbolTurn, symbolSpeech } from "../src/spoken-symbol-turn.ts";
import { prepareVoiceProject } from "../src/voice-project.ts";
import { recoverUnfinishedWork } from "../src/work-recovery.ts";
import { sweepTaskWorktrees } from "../src/worktree-sweep.ts";
import { taskDispatchReports } from "../src/task-reporting.ts";
import { createTaskDispatcher } from "../src/task-dispatch.ts";
import { createPatchReviewer } from "../src/selected-patch-review.ts";
import { nodeWorkerModel } from "../src/worker-model.ts";
import { runWorkerProcess } from "../src/worker-process.ts";
import { createWorkJournal } from "../src/work-journal.ts";
import { validSymbolEdit, symbolEditAttempt, symbolEditInstruction } from "../src/symbol-edit-scope.ts";
import { cancelActionRuns } from "../src/application/action-runs.ts";

const { it, settled } = trackedTests(30_000);
const conversationId = conversationIdSchema.parse("conv_spoken");
let dir: string;
let services: NodeServices;
let path: string;

function git(...args: string[]) {
  return execFileSync("git", args, {
    cwd: path, windowsHide: true, encoding: "utf8",
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_EMAIL: "test@example.invalid" },
  }).trim();
}

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-voice-symbol-")));
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "spoken symbol" });
  const { conductor, runtime: { db, identity: { nodeId } } } = services;
  services.projects = { ...conductor, home: () => dir, roots: () => [join(dir, "projects")], ignore: () => [] };
  path = join(dir, "projects", "Atlas");
  mkdirSync(path, { recursive: true });
  git("init", "--initial-branch=main");
  writeFileSync(join(path, "account.ts"), "export function getUserId() { return 1; }\n");
  git("add", "account.ts");
  git("commit", "-m", "initial");
  git("checkout", "-qb", "dev");
  writeFileSync(join(path, "legacy.ts"), "export const getUserID = () => 2;\n");
  git("add", "legacy.ts");
  git("commit", "-m", "include older spelling");
  git("checkout", "-q", "main");
  expect(indexDirectoryPath(services.projects, path).ok).toBe(true);
  createConversation(db, { conversationId, homeNodeId: nodeId, at: conductor.now() });
});

afterEach(async () => {
  await settled();
  await services.taskDispatch?.drain(30_000);
  services.taskDispatch?.close();
  services.runtime.close();
  await removeTestDirectory(dir);
});

const vi = "Trong dự án Atlas sửa get user ID trên main, à không, nhánh dev.";
const en = "Fix getUserId in project Atlas on branch dev.";
async function ask(text = vi) {
  const context = buildRecognitionContext({ symbols: ["getUserId", "getUserID"] });
  const symbolCollisions = spokenSymbolCollisions(text, context);
  expect(symbolCollisions).toHaveLength(1);
  return answerSpokenSentence(services, { conversationId, text, at: services.conductor.now(), symbolCollisions });
}

async function question(text = vi) {
  const result = await ask(text);
  const card = result.pendingInteraction;
  if (card?.kind !== "question") throw new Error("Expected a question. Got " + result.reply);
  expect(card.prompt).toContain("dev");
  expect(card.options.map((option) => option.label)).toEqual(["1. getUserId", "2. getUserID"]);
  const [stored] = pendingForConversation(interactionDepsFor(services, conversationId));
  expect(stored?.options.map((option) => option.description)).toEqual(["account.ts", "legacy.ts"]);
  return card;
}

function choose(questionId: string, option: string, origin: "person" | "mcp" = "person") {
  const { ownerPrincipalId, nodeId } = services.runtime.identity;
  return answerQuestionForNode(services, { conversationId, questionId, optionIds: [option], origin,
    principal: { principalId: ownerPrincipalId, kind: "user", nodeId }, at: services.conductor.now() });
}

function noWork() {
  expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);
  expect(git("branch", "--show-current")).toBe("main");
  expect(git("status", "--porcelain")).toBe("");
}

it("asks about dev after a spoken correction, keeps the source sentence and records just one choice", async () => {
  const card = await question();
  expect(await choose(card.questionId, card.options[0]!.id, "mcp")).toMatchObject({ ok: false });
  const selected = await choose(card.questionId, card.options[1]!.id);
  expect(selected.ok).toBe(true);
  expect(await choose(card.questionId, card.options[1]!.id)).toMatchObject({ ok: false });
  const messages = messagesSince(services.runtime.db, conversationId, 0);
  expect(messages[0]?.blocks[0]).toMatchObject({ type: "text", content: vi });
  expect(messages.at(-1)?.blocks[0]).toMatchObject({ type: "text", content: expect.stringContaining("getUserID") });
  expect(JSON.stringify(messages.at(-1))).toContain("legacy.ts");
  expect(JSON.stringify(messages)).not.toContain(JSON.stringify(dir).slice(1, -1));
  noWork();
});

it("does not substitute a project, a branch, an unverified correction or just the single spelling in main", async () => {
  for (const text of [
    "Giao Claude sửa get user ID trên main, à không, nhánh dev.",
    "Fix getUserId in project Atlas on branch other.",
    "Fix getUserId in project Atlas on branch main.",
    "Giao Claude sửa getUserId trong dự án Atlas trên main a0 nhánh dev.",
    "Fix getUserId in project Atlas on branch main or branch dev.",
    "Trong dự án Atlas sửa get user ID chi nhánh dev.",
  ]) {
    const result = await ask(text);
    expect(result.pendingInteraction).toBeUndefined();
    expect(result.reply).toContain("Chưa");
    expect(result.reply).not.toContain("legacy.ts");
  }
  noWork();
});

for (const symbols of [[], ["getUserId"]]) {
  it("withholds an edit with competing branches when the vocabulary has " + symbols.length + " matching spellings", async () => {
    const context = buildRecognitionContext({ symbols });
    const reached: string[] = [];
    services.conductor.respondWithModel = async ({ text }) => {
      reached.push(text);
      throw new Error("An ambiguous branch reached the model");
    };
    for (const heard of [
      "Giao Claude sửa get user ID trên nhánh main, A0, nhánh dev.",
      "Giao Claude sửa get user I D trên main, A0, nhánh dev.",
      "Clark ơi, giao Claude sửa get user I D trên main, A0, nhánh dev, nhớ thêm unit test luôn.",
      "Fix fetchUser on branch main or branch release/v2 and add tests.",
      "Fix getUserId on branch main, A0, branch dev, branch main.",
      "Fix getUserId on branch main, A0, on dev.",
      "Fix getUserId on the branch main, A0, branch dev.",
      "Sửa getUserId trên nhánh main, A0, trên dev.",
      "Trong dự án Atlas sửa getUserId trên main rồi nhánh dev.".normalize("NFD"),
      "Ask Claude to fix getUserId in project Atlas on branch feature/test-a or branch feature/test-A.",
    ]) {
      const text = normalizeTranscript(heard, context).text;
      const symbolCollisions = spokenSymbolCollisions(text, context);
      expect(symbolCollisions).toEqual([]);
      const result = await answerSpokenSentence(services, { conversationId, text, at: services.conductor.now(), symbolCollisions });
      expect(reached).toEqual([]);
      expect(result.reply).toContain("một nhánh");
      expect(result.pendingInteraction).toBeUndefined();
      expect(messagesSince(services.runtime.db, conversationId, 0).at(-2)?.blocks[0]).toMatchObject({ type: "text", content: text });
    }
    noWork();
  });
}

it("preserves comparisons, explicit corrections and literal branch or symbol names", () => {
  for (const text of [
    "Compare the fix on branch main with branch dev.",
    "So sánh bản sửa trên nhánh main và nhánh dev.",
    "Giao Claude sửa get user ID trên nhánh main, à không, nhánh dev.",
    "Fix getUserId on branch main, I mean branch dev.",
    "Fix getUserId on branch main, I mean branch dev, and add tests.",
    "Fix A0 on branch dev.",
    "Fix getUserId on branch A0.",
    "Fix getUserId on branch main, branch main.",
    "Fix getUserId on branch dev using the version from branch main.",
    "Fix getUserId based on branch main on branch dev.",
    "Fix getUserId on the branch dev.",
    "Fix getUserId on the branch main, I mean branch dev.",
    "Fix getUserId on branch main, no, on the branch dev.",
    "Fix getUserId on branch dev and compare it to branch main.",
    "Sửa getUserId dựa trên nhánh main trên nhánh dev.",
  ]) expect(spokenSymbolTurn(services, text, undefined).resolveAccepted, text).toBeUndefined();
});

it("reads only the case differences, requires a whole number and never sends paths to the reader", async () => {
  const { options } = await question();
  const speech = symbolSpeech(options, true);
  expect(speech).toContain("lowercase d");
  expect(speech).toContain("uppercase D");
  expect(speech).not.toMatch(/Atlas|getUser|account|legacy|dev/u);
  expect(symbolSpeech(options, false)).toContain("chữ D viết hoa");
  for (const answer of ["getUserId", "getUserID", "one or two", "không chọn hai", "chọn số 1, à không, số 2", "3"]) {
    expect(spokenSymbolAnswer(options, answer)).toBeUndefined();
  }
  for (const answer of ["two", "chọn số hai.", "choose number 2!"]) {
    expect(spokenSymbolAnswer(options, answer)).toEqual({ optionIds: [options[1]!.id] });
  }
});

it("keeps the short local question when eight file descriptions would overflow the card", async () => {
  git("checkout", "-q", "dev");
  for (let index = 0; index < 6; index++) {
    const name = `another-reference-to-the-same-account-identifier-in-module-${index}.ts`;
    writeFileSync(join(path, name), "getUserId();\n");
    git("add", name);
  }
  git("commit", "-m", "add matching files");
  git("checkout", "-q", "main");
  await ask();
  const [stored] = pendingForConversation(interactionDepsFor(services, conversationId));
  expect(stored?.options).toHaveLength(8);
  expect(voiceQuestion(stored!).voicePrompt).toBe(stored!.prompt);
  expect(symbolSpeech(stored!.options, true)).toBe("Check the files on the card and choose a number.");
  noWork();
});

it("rejects a forged option, cancellation replay, and a stale reissue after expiry", async () => {
  const card = await question(en);
  const deps = interactionDepsFor(services, conversationId);
  expect(await choose(card.questionId, "invented")).toMatchObject({ ok: false });
  expect(askQuestionAgain({ ...deps, now: () => "2099-01-01T00:00:00.000Z" as ReturnType<typeof deps.now> }, card.questionId))
    .toMatchObject({ ok: false, code: "QUESTION_CLOSED" });
  const cancel = { conversationId, questionId: card.questionId, commandLimit: { forbidden: false }, cancel: true };
  expect(await answerSpokenQuestion(services, cancel)).toMatchObject({ ok: true });
  expect(await answerSpokenQuestion(services, cancel)).toMatchObject({ ok: false });
  expect(await choose(card.questionId, card.options[0]!.id)).toMatchObject({ ok: false });
  expect(pendingForConversation(deps)).toEqual([]);
  noWork();
});

it("cancels the local Git inspection on Stop before offering any names", async () => {
  const pending = ask();
  expect(cancelActionRuns(conversationId)).toBe(1);
  expect((await pending).pendingInteraction).toBeUndefined();
  noWork();
});

const selectedEdit = "Giao Claude sửa get user ID trên main, à không, nhánh dev.";
const branchEdit = "Sửa get user ID chi nhánh dev.";

function projectSelection() {
  const project = listProjects(services.runtime.db, services.runtime.identity.nodeId, -1).find((entry) => entry.path === path);
  if (!project) throw new Error("Missing indexed project");
  return { version: 1 as const, conversationId, projectId: project.projectId, label: project.name, revision: randomUUID() };
}

for (const scenario of ["select", "trên nhánh", "chi nhánh", "superseded", "expired", "stale", "wrong revision", "moved branch", "changed conversation", "machine",
  "Live Kelvin sign", "dedicated Kelvin sign", "recased branch", "rewritten symbol",
  "wrong label", "mixed", "unknown version", "pending", "revoked", "conflict", "plain command", "moved before answer", "homophone",
  "append context", "withdrawn context"]) {
  it("keeps a spoken project selection bound to its opening and one question: " + scenario, async () => {
    const selection = projectSelection();
    const kelvin = scenario.endsWith("Kelvin sign");
    if (kelvin) git("branch", "feature/K", "dev");
    if (scenario === "recased branch") git("branch", "Playwright", "dev");
    if (scenario === "rewritten symbol") {
      git("checkout", "-q", "dev");
      writeFileSync(join(path, "browser.ts"), "export const Playwright = 1, PlayWright = 2;\n");
      git("add", "browser.ts");
      git("commit", "-m", "include two spellings of another identifier");
      git("checkout", "-q", "main");
    }
    const text = scenario === "conflict" ? "Fix getUserId in project Other on branch dev."
      : kelvin ? "Sửa get user ID chi nhánh feature/\u212A."
      : scenario === "recased branch" ? "Sửa get user ID chi nhánh playwright."
      : scenario === "rewritten symbol" ? "Sửa playwrigt chi nhánh dev."
      : scenario === "trên nhánh" ? "Sửa get user ID trên nhánh dev."
      : scenario === "chi nhánh" ? branchEdit
      : scenario === "homophone" ? "dao Morgan sửa get user ID trên main a không nhánh dev"
      : scenario === "plain command" ? "Open settings." : selectedEdit;
    const words = [text, "chọn số hai", "Open settings."];
    const adapter = new FixtureLiveAdapter({ words: () => words.shift() });
    const contexts: string[] = [];
    const appends = scenario.endsWith(" context");
    if (appends) Object.assign(adapter, { context: {
      mode: "append" as const,
      apply: async (update: { revision: number; items: unknown[] }) => {
        contexts.push(JSON.stringify(update.items));
        return { revision: update.revision };
      },
    } });
    const server = createServer();
    let time = Date.now();
    let connects = 0;
    let selectedId: string | undefined;
    let appCommands = 0;
    const turns: string[] = [];
    const recognitions: RecognitionProvenance[] = [];
    let deliver: ((frame: string) => void) | undefined;
    if (scenario === "pending") await question();
    const gateway = attachVoiceGateway({
      services, server, credential: () => "fixture", now: () => instantSchema.parse(new Date(time).toISOString()),
      createAdapter: () => { connects++; return adapter; },
      ...(appends && { contextBudget: { debounceMs: 5, refreshMs: 20 } }),
      onRecognition: (entry) => recognitions.push(entry),
      ...(scenario === "dedicated Kelvin sign" && {
        createRecognizer: () => new GeminiTranscribeLiveAdapter({
          createSocket: () => ({
            onOpen: (listener) => queueMicrotask(listener),
            onMessage: (listener) => {
              deliver = listener;
              queueMicrotask(() => listener(JSON.stringify({ setupComplete: {} })));
            },
            onClose() {}, onError() {}, close() {}, send() {},
          }),
        }),
      }),
      recognitionContext: async ({ projectId }) => {
        selectedId = projectId;
        return buildRecognitionContext({ symbols: [] });
      },
      resolveAppIntent: () => { appCommands++; return { kind: "none" }; },
      pendingFor: (id) => {
        const pending = pendingForConversation(interactionDepsFor(services, id)).at(-1);
        return pending && voiceQuestion(pending);
      },
      answer: async (input) => {
        turns.push(input.text);
        const result = await answerSpokenSentence(services, input);
        if (scenario === "superseded") {
          createQuestion(interactionDepsFor(services, conversationId), {
            kind: "confirm", question: "Tiếp tục?", voicePrompt: "private narration",
          });
        }
        return result;
      },
      answerQuestion: (input) => answerSpokenQuestion(services, input),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const ws = new WebSocket("ws://127.0.0.1:" + (server.address() as AddressInfo).port + "/voice",
      { headers: scenario === "machine" ? { [MACHINE_SURFACE_HEADER]: "mcp" } : {} });
    const frames: Record<string, unknown>[] = [];
    const frame = (type: string) => frames.find((row) => row["type"] === type);
    const speak = () => { for (let i = 0; i < 10; i++) ws.send(Buffer.alloc(3200)); };
    // The Git reader has a ten-second I/O deadline. Wait for its actual protocol response.
    const response = { timeout: 10_000 };
    const denied = async () => {
      await expect.poll(() => frame("denied")?.["code"], response).toBe("VOICE_PROJECT_UNAVAILABLE");
      expect(turns).toEqual([]);
    };
    try {
      ws.on("message", (bytes, binary) => { if (!binary) frames.push(JSON.parse(bytes.toString())); });
      await once(ws, "open");
      ws.send(JSON.stringify({ type: "auth", token: services.runtime.identity.localToken, conversationId,
        projectSelection: { ...selection, ...(scenario === "wrong label" && { label: "Other" }),
          ...(scenario === "unknown version" && { version: 2 }) },
        ...(scenario === "mixed" && { websiteReview: {} }),
      }));
      if (["machine", "wrong label", "mixed", "unknown version", "pending"].includes(scenario)) {
        await denied();
        expect(connects).toBe(0);
        return;
      }
      await expect.poll(() => frame("ready")?.["projectSelectionVersion"], response).toBe(1);
      expect(selectedId).toBe(selection.projectId);
      if (scenario === "moved branch") {
        git("checkout", "-q", "dev");
        git("commit", "--allow-empty", "-m", "same paths, another commit");
        git("checkout", "-q", "main");
      }
      speak();
      deliver?.(JSON.stringify({ serverContent: { inputTranscription: { text } } }));
      await expect.poll(() => frame("check-voice-project")).toMatchObject({ revision: selection.revision });
      if (scenario === "expired") time += 120_000;
      if (scenario === "changed conversation") await ask("Fix getUserId in project Atlas on branch main.");
      if (scenario === "revoked") services.projects.roots = () => [];
      ws.send(JSON.stringify({ ...frame("check-voice-project"), type: "voice-project-current",
        revision: scenario === "wrong revision" ? randomUUID() : selection.revision, current: scenario !== "stale" }));
      if (["expired", "stale", "wrong revision", "changed conversation"].includes(scenario)) {
        await denied();
        return;
      }
      await expect.poll(() => frames.some((row) => row["role"] === "assistant" && row["final"]), response).toBe(true);
      const questions = () => pendingForConversation(interactionDepsFor(services, conversationId));
      const local = () => frames.findLast((row) => row["type"] === "transcript" && row["role"] === "assistant" && row["final"])?.["text"];
      if (scenario === "superseded") {
        expect(questions()).toHaveLength(2);
        const expected = "Tiếp tục? Đồng ý hay không?";
        await expect.poll(local, response).toBe(expected);
        expect(adapter.spoken).toEqual([expected]);
        expect(JSON.stringify(frames)).not.toMatch(/account\.ts|legacy\.ts|private narration/u);
        return;
      }
      if (["select", "trên nhánh", "chi nhánh", "homophone", "moved before answer"].includes(scenario) || appends) {
        expect(questions()[0]?.prompt).toContain("Atlas");
        expect(questions()[0]?.prompt).toContain("dev");
        await expect.poll(local, response).toContain("1. getUserId, account.ts. 2. getUserID, legacy.ts");
        expect(adapter.spoken).toEqual([symbolSpeech(questions()[0]!.options, false)]);
        const stored = messagesSince(services.runtime.db, conversationId, 0)[0]!;
        expect(stored.blocks[0]).toMatchObject({ type: "text", content: text });
        expect(stored.blocks[1]).toEqual({ type: "reference", note: git("rev-parse", "dev"), reference: {
          kind: "project", projectId: selection.projectId, label: "Atlas",
        } });
        expect(JSON.stringify(stored)).not.toContain(selection.revision);
        if (scenario === "moved before answer") {
          git("branch", "-f", "dev", "main");
          speak();
          await expect.poll(() => questions().length, response).toBe(0);
          expect(JSON.stringify(messagesSince(services.runtime.db, conversationId, 0))).not.toContain('"decision":"answered"');
          expect(turns).toEqual([text]);
          return;
        }
        speak();
        await expect.poll(() => questions().length, response).toBe(0);
        expect(JSON.stringify(messagesSince(services.runtime.db, conversationId, 0).at(-1))).toContain("legacy.ts");
        if (appends) {
          // The spent pin is not lost access: the session stays open and still names the project.
          await new Promise((resolve) => setTimeout(resolve, 80));
          expect(frame("denied")).toBeUndefined();
          expect(contexts.at(-1)).toContain(selection.projectId);
          if (scenario === "withdrawn context") {
            services.projects.roots = () => [];
            await expect.poll(() => frame("denied")?.["code"], response).toBe("VOICE_CONTEXT_CHANGED");
            expect(turns).toEqual([text]);
            return;
          }
        }
        speak();
        await expect.poll(() => frame("denied")?.["code"], response).toBe("VOICE_PROJECT_UNAVAILABLE");
      } else {
        expect(questions()).toHaveLength(0);
        expect(JSON.stringify(frames)).not.toContain("legacy.ts");
        expect(JSON.stringify(frames)).toContain("mở lại Tra tên mã bằng giọng nói");
        if (kelvin || scenario === "recased branch" || scenario === "rewritten symbol") {
          expect(recognitions[0]?.normalization).toEqual([]);
          if (scenario === "dedicated Kelvin sign") expect(recognitions[0]?.provider).toBe("gemini-transcribe");
          const stored = messagesSince(services.runtime.db, conversationId, 0)[0]!;
          expect(stored.blocks[0]).toMatchObject({ type: "text", content: text });
          if (scenario !== "rewritten symbol") expect(stored.blocks[1]).not.toHaveProperty("note");
        }
      }
      expect(turns).toEqual([text]);
    } finally {
      ws.terminate();
      await gateway.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      expect(appCommands).toBe(0);
      noWork();
    }
  });
}

it("does not normalize an unsupported symbol to an existing ASCII identifier on the same branch", async () => {
  git("checkout", "-q", "dev");
  writeFileSync(join(path, "key.ts"), "export const fetchKey = 1, fetchKEY = 2;\n");
  git("add", "key.ts");
  git("commit", "-m", "record exact key spellings");
  git("checkout", "-q", "main");
  const voiceProject = await prepareVoiceProject(services, projectSelection(), new AbortController().signal);
  if (!voiceProject) throw new Error("Missing local project");
  const check = (text: string) => answerSpokenSentence(services, { conversationId, text, voiceProject, at: services.conductor.now() });
  expect((await check("Sửa fetch \u212Aey chi nhánh dev.")).pendingInteraction).toBeUndefined();
  expect((await check("Sửa fetch Key chi nhánh dev.".normalize("NFD"))).pendingInteraction).toMatchObject({ kind: "question" });
  noWork();
});

it("keeps a literal pinned K distinct from a Kelvin sign in the spoken branch", async () => {
  git("branch", "feature/K", "dev");
  const voiceProject = await prepareVoiceProject(services, projectSelection(), new AbortController().signal);
  if (!voiceProject) throw new Error("Missing local project");
  const check = (text: string) => answerSpokenSentence(services, { conversationId, text, voiceProject, at: services.conductor.now() });
  expect((await check("Sửa get user ID chi nhánh feature/\u212A.")).pendingInteraction).toBeUndefined();
  expect((await check("Sửa get user ID chi nhánh feature/K.")).pendingInteraction).toMatchObject({ kind: "question" });
  noWork();
});

it("refuses ambiguous chi nhánh requests and branches absent from the opening snapshot", async () => {
  const voiceProject = await prepareVoiceProject(services, projectSelection(), new AbortController().signal);
  if (!voiceProject) throw new Error("Missing local project");
  git("branch", "later", "dev");
  const check = (text: string) => answerSpokenSentence(services, { conversationId, text, voiceProject, at: services.conductor.now() });
  for (const text of [
    "Đừng sửa get user ID chi nhánh dev.",
    "Sửa get user ID không chi nhánh dev.",
    "Sửa get user ID trong dự án Borealis chi nhánh dev.",
    "Sửa get user ID và get order ID chi nhánh dev.",
    "Sửa get user ID trên main chi nhánh dev.",
    "Sửa get user ID chi nhánh main hay chi nhánh dev.",
    "Sửa get user ID chi nhánh dev rồi dừng.",
    "Sửa get user ID chi nhánh Dev.",
    "Sửa get user ID chi nhánh later.",
    "Sửa get user IDs chi nhánh dev.",
  ]) {
    const result = await check(text);
    expect(result.pendingInteraction, text).toBeUndefined();
    expect(result.reply, text).toContain("Chưa chạy tác vụ");
  }
  const roots = services.projects.roots;
  services.projects.roots = () => [];
  expect((await check(branchEdit)).pendingInteraction).toBeUndefined();
  services.projects.roots = roots;
  git("checkout", "-q", "dev");
  git("commit", "--allow-empty", "-m", "advance the requested branch without changing the names");
  git("checkout", "-q", "main");
  expect((await check(branchEdit)).pendingInteraction).toBeUndefined();
  noWork();
});

it("accepts ordinary prepositions but declines another branch or project in an edit", () => {
  expect(symbolEditInstruction("Ask Pi to edit the selected file to return null on failure")).toMatchObject({
    detail: "to return null on failure",
  });
  expect(symbolEditInstruction("Giao Pi sửa tệp vừa chọn để hiển thị kết quả trên màn hình")).toMatchObject({
    detail: "để hiển thị kết quả trên màn hình",
  });
  for (const suffix of ["on branch other", "on main", "in project West", "on the dev branch", "trên nhánh dev", "trên main"]) {
    expect(symbolEditInstruction("Ask Pi to edit the selected file " + suffix)).toEqual({});
  }
});

const piRequest = "Giao Pi sửa tệp vừa chọn để trả về số ba.";
async function selectSpelling(text: string, index: number) {
  const voiceProject = await prepareVoiceProject(services, projectSelection(), new AbortController().signal);
  if (!voiceProject) throw new Error("Missing local project");
  const result = await answerSpokenSentence(services, { conversationId, text, voiceProject, at: services.conductor.now() });
  const card = result.pendingInteraction;
  if (card?.kind !== "question") throw new Error("Expected a project choice");
  expect((await choose(card.questionId, card.options[index]!.id)).ok).toBe(true);
}

async function selectForEdit(maxConcurrent = 1, text = selectedEdit) {
  await selectSpelling(text, 1);
  noWork();
  const { conductor, projects } = services;
  services.taskDispatch = createTaskDispatcher({
    conductor, maxConcurrent, ...taskDispatchReports(services), scheduledProjects: projects, projectRoots: projects.roots, ownedRoots: projects.roots,
    ownerPrincipalId: () => services.runtime.identity.ownerPrincipalId, worktreesDir: () => join(dir, "worktrees"),
  });
}

function edit(text = piRequest) {
  return answerSpokenSentence(services, { conversationId, text, at: services.conductor.now() });
}

async function startTwoPiEdits() {
  git("checkout", "-q", "dev");
  mkdirSync(join(path, "src"));
  git("mv", "account.ts", "src/legacy.js");
  git("mv", "legacy.ts", "legacy.js");
  git("commit", "-qm", "same basename");
  git("checkout", "-q", "main");
  const base = git("rev-parse", "dev");
  const { conductor, projects, runtime: { db, identity } } = services;
  expect((await services.loadProjectWorkPack({ timeoutMs: 30_000 })).ran).toBe(true);

  // The only simulated component is the remote model. Hold each second provider call
  // after its actual write tool has run so both children are still accepting additions.
  const requests = new Map<string, string[]>();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const provider = await startStubProvider(async (_, messages) => {
    const prompt = JSON.stringify(messages);
    const file = prompt.includes("src/legacy.js") ? "src/legacy.js" : "legacy.js";
    const turns = requests.get(file) ?? [];
    requests.set(file, turns);
    turns.push(prompt);
    if (turns.length === 1) {
      const contents = file === "legacy.js" ? "export const getUserID = () => 3;\n" : "export function getUserId() { return 3; }\n";
      return { kind: "tools", calls: [{ name: "write_project_file", arguments: { path: file, contents } }] };
    }
    await wait;
    return { kind: "text", text: "Edited the selected file." };
  });
  const model = { provider: STUB_PROVIDER, id: STUB_MODEL };
  const workerModel = nodeWorkerModel({
    modelTurn: { workerModel: async () => ({ ...model, via: "configured" }) }, candidates: () => [model],
    env: { PI_CODING_AGENT_DIR: writeStubAgentDir(join(dir, "pi"), provider.baseUrl) },
    storedCredential: (name) => name === STUB_PROVIDER ? "local-provider" : undefined,
  });
  const worktrees = join(dir, "worktrees");
  const children: { taskId: string; child: ChildProcess }[] = [];
  const dispatcher = services.taskDispatch = createTaskDispatcher({
    conductor, workerModel, ...taskDispatchReports(services), scheduledProjects: projects, projectRoots: projects.roots,
    ownedRoots: projects.roots, ownerPrincipalId: () => identity.ownerPrincipalId, worktreesDir: () => worktrees,
    allowedDataClasses: (chosen) => nodeAllowedDataClasses(services, chosen),
    journal: createWorkJournal({ db, nodeId: identity.nodeId }),
    runWorker: (options) => runWorkerProcess({
      ...options,
      onChild(child) {
        children.push({ taskId: options.brief.taskId, child });
        options.onChild?.(child);
      },
    }),
  });
  const detach = nodeWork().addSource(taskWorkSource(conductor, dispatcher));
  const close = async () => {
    release();
    detach();
    await dispatcher.drain(30_000);
    await provider.close();
  };
  try {
    for (const index of [0, 1]) {
      await selectSpelling(branchEdit, index);
      expect((await edit()).reply).toContain("Đã xếp hàng cho Pi");
    }
    await expect.poll(() => [...requests.values()].map((turns) => turns.length), { timeout: 25_000 }).toEqual([2, 2]);
    const live = dispatcher.runningEdits!(conversationId);
    expect(live.map((edit) => edit.file).sort()).toEqual(["legacy.js", "src/legacy.js"]);
    const root = live.find(({ file }) => file === "legacy.js")!;
    const nested = live.find(({ file }) => file === "src/legacy.js")!;
    const leases = allRows<{ lease_id: string; holder_run_id: string }>(db,
      "SELECT lease_id, holder_run_id FROM leases WHERE resource_kind = 'worktree' AND released_at IS NULL");
    expect(leases.map((lease) => lease.holder_run_id).sort()).toEqual([root.runId, nested.runId].sort());
    const checkout = (task: string) => join(worktrees, task, readdirSync(join(worktrees, task))[0]!);
    const rootDir = checkout(root.taskId);
    const nestedDir = checkout(nested.taskId);
    const changed = (cwd: string) => git("-C", cwd, "diff", "--name-only", base);
    expect(changed(rootDir)).toBe(root.file);
    expect(changed(nestedDir)).toBe(nested.file);
    return { base, dispatcher, requests, children, root, nested, rootDir, leases, release, close };
  } catch (error) {
    await close();
    throw error;
  }
}

it("steers only the root file of two dispatched edits and rechecks live authority and checkouts", async () => {
  const { conductor, runtime: { db, identity } } = services;
  const { base, dispatcher, requests, root, nested, rootDir, leases, release, close } = await startTwoPiEdits();
  try {
    const submit = async (text: string) => {
      const response = await handleRequest({ services }, {
        method: "POST", path: "/conversations/" + conversationId + "/messages", query: {},
        headers: { authorization: "Bearer " + identity.localToken, [COMPOSER_SURFACE_HEADER]: "composer" },
        body: JSON.stringify({ text }),
      });
      expect(response).toMatchObject({ status: 202, body: { resolution: "clarification", taskId: null } });
      const block = messagesSince(db, conversationId, 0).at(-1)?.blocks[0];
      return block?.type === "text" && block.content;
    };
    expect(await submit("Add unit tests to legacy.js.")).toMatch(/nêu đúng tên/i);
    expect(await submit("Add unit tests to src/../legacy.js.")).toMatch(/nêu đúng tên/i);
    expect(await submit("Add unit tests to ./legacy.js.")).toMatch(/đã nhận/i);
    const more = "Cover edge cases for ./legacy.js.";
    const policy = (deny: boolean) => writeRegisteredPreference(conductor, {
      principalId: identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: deny ? [{ effectCategory: "local-write", decision: "deny" }] : [] },
    });
    expect(policy(true).ok).toBe(true);
    expect(await submit(more)).toMatch(/bỏ qua/i);
    expect(policy(false).ok).toBe(true);
    git("checkout", "-q", "dev");
    expect(await submit(more)).toMatch(/bỏ qua/i);
    git("checkout", "-q", "main");
    writeFileSync(join(rootDir, "src", "legacy.js"), "another change");
    expect(await submit(more)).toMatch(/bỏ qua/i);
    git("-C", rootDir, "restore", "--", "src/legacy.js");
    const held = leases.find((lease) => lease.holder_run_id === nested.runId)!;
    expect(releaseLease(conductor, leaseIdSchema.parse(held.lease_id))).toBe(true);
    expect(await submit("Cover edge cases for src/legacy.js.")).toMatch(/bỏ qua/i);
    expect(dispatcher.runningEdits!(conversationId).map(({ runId }) => runId).sort()).toEqual([root.runId, nested.runId].sort());
    expect(taskEventDocuments(db, { taskId: root.taskId, kind: "worker.addition" })).toMatchObject([
      { runId: root.runId, kind: "unit-tests", status: "queued" },
      { runId: root.runId, kind: "unit-tests", status: "requested" },
    ]);
    expect(taskEventDocuments(db, { taskId: nested.taskId, kind: "worker.addition" })).toEqual([]);
    release();
    expect(await dispatcher.drain(30_000)).toBe(true);
    expect(getTask(db, root.taskId)?.state).toBe("succeeded");
    expect(requests.get(root.file)).toHaveLength(3);
    expect(requests.get(root.file)?.at(-1)).toContain("Also add unit tests");
    expect(requests.get(root.file)?.at(-1)).not.toContain("Also handle edge cases");
    expect(requests.get(nested.file)).toHaveLength(2);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("rev-parse", "dev")).toBe(base);
  } finally {
    await close();
  }
}, 100_000);

it("keeps two Pi edits across voice reconnect and stops only the numbered worker after silencing playback", async () => {
  const { db, identity } = services.runtime;
  const { dispatcher, children, root, nested, requests, release, close } = await startTwoPiEdits();
  const server = createServer();
  const words: string[] = [];
  const sockets: WebSocket[] = [];
  const gateway = attachNodeVoice({
    server, services, env: {},
    fixtureVoice: {
      service: { setWords: (text) => { words.push(text); } },
      createAdapter: () => new FixtureLiveAdapter({ words: () => words.shift() }),
    },
  });
  const open = async () => {
    const ws = new WebSocket("ws://127.0.0.1:" + (server.address() as AddressInfo).port + "/voice");
    sockets.push(ws);
    const frames: Record<string, unknown>[] = [];
    let audio = 0;
    ws.on("message", (bytes, binary) => {
      if (binary) audio += 1;
      else frames.push(JSON.parse(bytes.toString()));
    });
    await once(ws, "open");
    ws.send(JSON.stringify({ type: "auth", token: identity.localToken, conversationId, playbackVersion: 1 }));
    await expect.poll(() => frames.find((row) => row["type"] === "ready"), { timeout: 10_000 }).toMatchObject({ playbackVersion: 1 });
    return {
      ws, frames, audio: () => audio,
      reply: () => frames.findLast((row) => row["role"] === "assistant" && row["final"])?.["text"],
      say(text: string) {
        services.voiceFixture!.setWords(text);
        for (let i = 0; i < 10; i++) ws.send(Buffer.alloc(3200));
      },
    };
  };
  const bothRunning = () => {
    expect(children).toHaveLength(2);
    expect(dispatcher.runningEdits!(conversationId).map((item) => item.runId).sort()).toEqual([root.runId, nested.runId].sort());
    for (const { taskId, child } of children) {
      expect(child.connected).toBe(true);
      expect(getTask(db, taskId)?.state).toBe("running");
      expect(getWorkRun(db, taskId)).toMatchObject({ state: "running", pid: child.pid });
    }
  };
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const first = await open();
    first.say("Đang làm tới đâu rồi?");
    await expect.poll(first.reply).toBe("Có 2 việc đang chạy.");
    await expect.poll(first.audio).toBeGreaterThan(0);
    bothRunning();
    first.ws.close();
    await once(first.ws, "close");
    const second = await open();
    bothRunning();

    const pending = () => pendingForConversation(interactionDepsFor(services, conversationId));
    second.say("Hủy việc đó đi.");
    await expect.poll(second.reply).toContain("Bạn muốn hủy việc nào?");
    await expect.poll(second.audio).toBeGreaterThan(0);
    const card = pending()[0]!;
    expect(card.options).toHaveLength(2);
    expect(second.reply()).toBe(card.prompt);
    expect(card.prompt).not.toContain("legacy.js");
    bothRunning();

    // The page has queued audio and has not reported a drain. Silence must leave the choice intact.
    expect(second.frames.some((row) => row["type"] === "playback-interrupted")).toBe(false);
    second.say("Dừng");
    await expect.poll(() => second.frames.some((row) => row["text"] === "Dừng" && row["final"])).toBe(true);
    expect(second.frames.filter((row) => row["type"] === "playback-interrupted")).toHaveLength(1);
    expect(pending()).toEqual([card]);
    bothRunning();

    // Read the order shown to the person. Either child can reach the provider first.
    const [keep, stop] = card.options[1]!.label.includes("src/legacy.js") ? [root, nested] : [nested, root];
    expect(card.options[0]!.label).toContain(JSON.stringify(keep.file));
    expect(card.options[1]!.label).toContain(JSON.stringify(stop.file));
    second.say("Số hai.");
    await expect.poll(second.reply).toBe("Đã yêu cầu dừng. Đang chờ việc kết thúc.");
    expect(pending()).toEqual([]);
    await expect.poll(() => dispatcher.holds(stop.taskId), { timeout: 15_000 }).toBe(false);
    const stopped = children.find(({ taskId }) => taskId === stop.taskId)!.child;
    expect(stopped.exitCode !== null || stopped.signalCode !== null).toBe(true);
    expect(getTask(db, stop.taskId)?.state).toBe("cancelled");
    expect(getWorkRun(db, stop.taskId)?.state).toBe("stopped");
    expect(taskEventDocuments(db, { taskId: stop.taskId, kind: "task.state_changed", limit: 2 })).toMatchObject([
      { event: "cancel.confirmed", state: "cancelled" }, { event: "cancel.requested", state: "cancel_requested" },
    ]);
    expect(dispatcher.runningEdits!(conversationId)).toEqual([keep]);
    expect(keep.ready()).toBe(true);
    expect(getTask(db, keep.taskId)?.state).toBe("running");
    second.say("Tiến độ thế nào rồi?");
    await expect.poll(second.reply).toBe("Có 1 việc đang chạy.");
    second.ws.send(JSON.stringify({ type: "end" }));
    await once(second.ws, "close");
    expect(keep.ready()).toBe(true);
    release();
    expect(await dispatcher.drain(30_000)).toBe(true);
    expect(getTask(db, keep.taskId)?.state).toBe("succeeded");
    expect(getWorkRun(db, keep.taskId)?.state).toBe("done");
    expect(children).toHaveLength(2);
    expect(allRows(db, "SELECT task_id FROM tasks")).toHaveLength(2);
    expect([...requests.values()].map((turns) => turns.length)).toEqual([2, 2]);
    expect(git("status", "--porcelain")).toBe("");
  } finally {
    for (const ws of sockets) ws.terminate();
    await gateway.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await close();
  }
}, 100_000);

it("reaches both live Pi edits through a separate host emergency stop", async () => {
  const { db, identity } = services.runtime;
  const { dispatcher, children, close } = await startTwoPiEdits();
  try {
    const response = await handleRequest({ services }, {
      method: "POST", path: "/stop", query: {}, body: "", headers: { authorization: "Bearer " + identity.localToken },
    });
    expect(response).toMatchObject({ status: 200, body: { ok: true, stopped: { tasks: 2 } } });
    expect(await dispatcher.drain(30_000)).toBe(true);
    expect(children).toHaveLength(2);
    for (const { taskId, child } of children) {
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
      // Emergency Stop kills the workers directly. It does not send individual task cancellation requests.
      expect(getWorkRun(db, taskId)?.state).toBe("stopped");
      expect(getTask(db, taskId)?.state).toBe("failed");
    }
    expect(nodeWork().list({ conversationId })).toEqual([]);
    expect(git("status", "--porcelain")).toBe("");
  } finally {
    await close();
  }
}, 100_000);

it("binds a separate Pi instruction to the exact selected spelling, file and other branch, refusing a missing model", async () => {
  await selectForEdit();
  const reply = await edit();
  expect(reply.reply).toContain("Đã xếp hàng cho Pi");
  expect(reply.reply).not.toContain("legacy.ts");
  const { runtime: { db, identity: { ownerPrincipalId } }, conductor, projects, taskDispatch } = services;
  expect(await taskDispatch!.drain(30_000)).toBe(true);
  const [row] = allRows<{ task_id: string }>(db, "SELECT task_id FROM tasks");
  const task = getTask(db, row!.task_id)!;
  expect(task.state).toBe("failed");
  expect(task.origin).toMatchObject({ kind: "interactive", symbolEdit: {
    symbol: "getUserID", path: "legacy.ts", head: git("rev-parse", "dev"),
    pinnedBranch: { branch: "dev", sourceBranch: "main", sourceHead: git("rev-parse", "main") },
  } });
  expect(task.goal).toContain("để trả về số ba");
  expect(task.goal).not.toContain(dir);
  expect(validSymbolEdit(conductor, projects, ownerPrincipalId, task)).toBe(true);
  expect(validSymbolEdit(conductor, projects, ownerPrincipalId, { ...task, goal: "Overwrite account.ts" })).toBe(false);
  expect((await edit()).reply).not.toContain("legacy.ts");
  expect(allRows(db, "SELECT task_id FROM tasks")).toHaveLength(1);
  expect(allRows(db, "SELECT run_id FROM runs")).toEqual([]);
  expect(git("branch", "--show-current")).toBe("main");
  expect(git("status", "--porcelain")).toBe("");
});

async function startSelectedEdit(worktreesDir: string, text = selectedEdit) {
  // Admit the real request but hold the dispatcher so the test can make the edit without a model.
  await selectForEdit(0, text);
  await edit();
  services.taskDispatch!.close();
  const [row] = allRows<{ task_id: string }>(services.runtime.db, "SELECT task_id FROM tasks");
  const task = getTask(services.runtime.db, row!.task_id)!;
  if (task.state !== "running" || task.origin?.kind !== "interactive" || !task.origin.symbolEdit) throw new Error("Missing edit");
  const { pinnedBranch, head, path: relativePath } = task.origin.symbolEdit;
  const made = await ensureManagedWorktree({ repoPath: path, taskId: task.taskId, worktreesDir, pinnedBranch, freshAt: head });
  if (!made.ok) throw new Error(made.message);
  return { task, tree: made.worktree, relativePath, file: join(made.worktree.path, relativePath) };
}

it("rechecks chi nhánh in another repository and isolates the separately requested edit on its exact branch", async () => {
  path = join(dir, "projects", "Borealis");
  mkdirSync(path);
  git("init", "--initial-branch=main");
  writeFileSync(join(path, "current.ts"), "export function loadOrderId() { return 1; }\n");
  git("add", "current.ts");
  git("commit", "-m", "initial");
  const branch = "feature/Orders-V2";
  git("checkout", "-qb", branch);
  writeFileSync(join(path, "older.ts"), "export const loadOrderID = () => 2;\n");
  git("add", "older.ts");
  git("commit", "-m", "add a second spelling");
  const head = git("rev-parse", branch);
  git("checkout", "-q", "main");
  expect(indexDirectoryPath(services.projects, path).ok).toBe(true);

  const { task, tree, file } = await startSelectedEdit(join(dir, "worktrees"), "Sửa load order ID chi nhánh feature/Orders-V2.");
  expect(task.origin).toMatchObject({ symbolEdit: {
    symbol: "loadOrderID", path: "older.ts", head, pinnedBranch: { branch, sourceBranch: "main" },
  } });
  expect(tree.repoPath).toBe(path);
  expect(tree.baseSha).toBe(head);
  writeFileSync(file, "export const loadOrderID = () => 3;\n");
  expect(git("-C", tree.path, "diff", "--name-only")).toBe("older.ts");
  expect(git("branch", "--show-current")).toBe("main");
  expect(git("rev-parse", branch)).toBe(head);
  expect(git("status", "--porcelain")).toBe("");
});

async function completedSelectedEdit() {
  const { conductor, runtime } = services;
  const { db, now, nodeId, newId } = conductor;
  const { task, tree, relativePath, file } = await startSelectedEdit(join(runtime.dataDir, "worktrees"));
  const taskId = taskIdSchema.parse(task.taskId);
  const held = acquireLease(conductor, {
    resourceNodeId: nodeId, resourceKind: "capability", resourceId: CONTROLLED_CODE_TASK.ref, holderTaskId: taskId, ttlMs: 30_000,
  });
  if (!held.ok) throw new Error(held.code);
  try {
    const content = "export const getUserID = () => 3;\n";
    writeFileSync(file, content);
    const output = { path: file, sha256: createHash("sha256").update(content).digest("hex") };
    const observation = await captureManagedDiff({ ...tree, expectedEdit: { relativePath, output } }, now);
    recordRun(db, {
      runId: newId("run"), taskId, taskRevision: task.revision, executionNodeId: nodeId,
      leaseEpoch: held.lease.epoch, startedAt: held.lease.acquiredAt, endedAt: now(), evidence: [observation],
    });
    const { outcome, message } = settleDispatchedTask(conductor, taskId, {
      kind: "file-diff", summary: observation.summary, verified: observation.verdict === "verified",
    });
    expect(outcome).toBe("succeeded");
    taskDispatchReports(services).onSettled({ taskId, conversationId, outcome, message, ran: true });
  } finally {
    releaseLease(conductor, held.lease.leaseId);
  }
  const card = messagesSince(db, conversationId, 0).flatMap((message) => message.blocks)
    .find((block) => block.type === "task-summary-card");
  const binding = card?.gitObservations?.[0];
  if (!card || !binding) throw new Error("Missing selected-file observation");
  const journal = () => ({
    task: getTask(db, taskId), runs: allRows(db, "SELECT document FROM runs WHERE task_id = ?", taskId),
    work: allRows(db, "SELECT * FROM work_runs"), taskIds: allRows(db, "SELECT task_id FROM tasks"),
    messages: messagesSince(db, conversationId, 0), events: eventsSince(db, { afterSequence: 0 }),
  });
  const post = (route: string, body: unknown, query: Record<string, string> = {}, surface?: string) => handleRequest({ services }, {
    method: "POST", path: `/tasks/${taskId}/${route}`, query, body: JSON.stringify(body),
    headers: { authorization: `Bearer ${runtime.identity.localToken}`, [MACHINE_SURFACE_HEADER]: surface },
  });
  return { card, tree, file, binding, journal, post };
}

it("opens only the selected patch just compared by the owner and preserves the recorded edit", async () => {
  const { tree, file, binding, journal, post } = await completedSelectedEdit();
  const recorded = journal();
  expect((await post("diff-status", binding)).body).toEqual({
    status: "current", headSha: binding.headSha, digest: binding.digest, observedAt: expect.any(String),
  });

  // A second edit on the same commit is inspectable only under the newly compared digest.
  writeFileSync(file, "export const getUserID = () => 4;\n");
  const comparison = await post("diff-status", binding, { includeSelectedPatch: "1" });
  expect(comparison).toMatchObject({ status: 200, cache: "no-store" });
  const live = gitObservationResponseSchema.parse(comparison.body);
  if (live.status !== "stale") throw new Error("Expected a changed file");
  expect(live).toMatchObject({ headSha: binding.headSha, canPreviewPatch: true });
  expect(live.digest).not.toBe(binding.digest);
  const request = { version: 1, binding, headSha: live.headSha, digest: live.digest };
  const preview = async (body: unknown = request) => {
    const response = await post("selected-patch", body);
    expect(response).toMatchObject({ status: 200, cache: "no-store" });
    return selectedPatchResponseSchema.parse(response.body);
  };
  const patch = git("-C", tree.path, "diff", "--full-index", binding.baseSha, "--") + "\n";
  expect(await preview()).toEqual({
    status: "available", headSha: live.headSha, digest: live.digest, observedAt: expect.any(String), patch,
  });
  for (const surface of ["mcp", "cli-api", "relay"]) {
    expect(await post("selected-patch", request, {}, surface)).toMatchObject({ status: 403, body: { code: "PERSON_ONLY" } });
  }
  expect(await post("selected-patch", { ...request, path: "account.ts" }))
    .toMatchObject({ status: 400, body: { code: "INVALID_SCHEMA" } });
  for (const change of [{ runId: "run_other" }, { conversationId: "conv_other" }, { digest: live.digest }]) {
    expect(await preview({ ...request, binding: { ...binding, ...change } })).toEqual({ status: "unavailable" });
  }
  const roots = services.projects.roots;
  services.projects.roots = () => [];
  expect(await preview()).toEqual({ status: "unavailable" });
  services.projects.roots = roots;
  writeFileSync(file, "export const getUserID = () => 5;\n");
  expect(await preview()).toEqual({ status: "changed" });
  expect(journal()).toEqual(recorded);
  expect(git("branch", "--show-current")).toBe("main");
  expect(git("status", "--porcelain")).toBe("");
  expect(git("rev-parse", "dev")).toBe(binding.baseSha);
});

async function reviewedSelectedEdit() {
  const edit = await completedSelectedEdit();
  const { card, binding, post } = edit;
  const { db } = services.runtime;
  const { newId, now } = services.conductor;
  const { taskId } = card;
  const a = { version: 1 as const, binding, headSha: binding.headSha, digest: binding.digest };
  const preview = selectedPatchResponseSchema.parse((await post("selected-patch", a)).body);
  if (preview.status !== "available") throw new Error("Missing initial patch");
  const publish = (workId: string) => {
    const { messageId } = appendHostReply(services, { conversationId, at: now(), blocks: [{
      ...card, evidence: "not-verified", patchReview: {
        version: 1, workId, headSha: a.headSha, digest: a.digest, observedAt: preview.observedAt,
        findings: "The function returns the constant 3.", model: "test/local", tokens: 8,
      },
    }] });
    retainReviewedPatch(db, taskId, messageId, workId, a, preview.patch);
    return messageId;
  };
  const workId = newId("work");
  const messageId = publish(workId);
  return { ...edit, taskId, a, preview, workId, messageId, publish, query: { includeReview: "1", sinceReview: workId } };
}

it("compares a published review with a same-HEAD edit only while both versions are authorized", async () => {
  const { taskId, file, binding, journal, post, a, preview, workId, messageId, publish, query } = await reviewedSelectedEdit();
  const { db } = services.runtime;
  const { newId, nodeId } = services.conductor;
  const recorded = journal();
  writeFileSync(file, "export const getUserID = () => 4;\n");
  const checked = gitObservationResponseSchema.parse((await post("diff-status", binding)).body);
  if (checked.status !== "stale") throw new Error("Expected the follow-up edit");
  const b = { ...a, digest: checked.digest };
  const result = await post("selected-patch", b, query);
  expect(result).toMatchObject({ status: 200, cache: "no-store" });
  const answer = selectedPatchResponseSchema.parse(result.body);
  expect(answer).toMatchObject({
    status: "available", headSha: b.headSha, digest: b.digest,
    sinceReview: { status: "available", workId, headSha: a.headSha, digest: a.digest,
      patch: expect.stringContaining("-export const getUserID = () => 3;\n+export const getUserID = () => 4;\n") },
  });
  expect((await post("selected-patch", b, { includeReview: "1" })).body).not.toHaveProperty("sinceReview");
  expect((await post("selected-patch", b, { ...query, sinceReview: newId("work") })).body)
    .toMatchObject({ status: "available", sinceReview: { status: "unavailable" } });
  expect((await post("selected-patch", a, query)).body).toEqual({ status: "changed" });
  expect((await post("selected-patch", b, { ...query, sinceReview: "x".repeat(129) })).status).toBe(400);
  for (const surface of ["mcp", "cli-api", "relay"]) {
    expect((await post("selected-patch", b, query, surface)).status).toBe(403);
  }
  expect(journal()).toEqual(recorded);
  expect(JSON.stringify(recorded)).not.toContain("diff --git");
  services.projects.roots = () => [];
  expect((await post("selected-patch", b, query)).body).toEqual({ status: "unavailable" });

  const find = (id: string, at = Date.now()) => reviewedPatch(db, nodeId, taskId, binding, id, at);
  expect(find(workId)?.patch).toBe(preview.patch);
  expect(find(workId, Date.now() + 600_000)).toBeUndefined();
  expect(reviewedPatch(db, nodeId, newId("task"), binding, workId)).toBeUndefined();
  expect(reviewedPatch(db, nodeId, taskId, { ...binding, runId: newId("run") }, workId)).toBeUndefined();
  const unrelated = newId("work");
  retainReviewedPatch(db, taskId, messageId, unrelated, a, preview.patch);
  expect(find(unrelated)).toBeUndefined();
  for (let i = 0; i < 6; i++) publish(newId("work"));
  expect(find(workId)?.patch).toBe(preview.patch);
  publish(newId("work"));
  expect(find(workId)).toBeUndefined();
});

it("shows a reversal after restoring the selected file, including a clean revert commit", async () => {
  const { tree, file, binding, post, workId, query, a } = await reviewedSelectedEdit();
  const current = async () => {
    const checked = gitObservationResponseSchema.parse((await post("diff-status", binding)).body);
    if (checked.status !== "stale") throw new Error("Expected a stale review");
    return { ...a, headSha: checked.headSha, digest: checked.digest };
  };
  const restored = async (b: typeof a) => {
    const reversal = selectedPatchResponseSchema.parse((await post("selected-patch", b, query)).body);
    expect(reversal).toMatchObject({
      status: "restored", digest: b.digest, headSha: b.headSha,
      sinceReview: { status: "available", workId, digest: a.digest, headSha: a.headSha,
        patch: expect.stringContaining("-export const getUserID = () => 3;\n+export const getUserID = () => 2;\n") },
    });
    expect(reversal).not.toHaveProperty("canReview");
    expect(reversal).not.toHaveProperty("patch");
  };
  const original = "export const getUserID = () => 2;\n";
  writeFileSync(file, original);
  const clean = await current();
  expect(clean.headSha).toBe(binding.headSha);
  await restored(clean);
  expect((await post("selected-patch", clean)).body).toEqual({ status: "unavailable" });
  expect((await post("selected-patch", clean, { ...query, sinceReview: "old" })).body).toEqual({ status: "unavailable" });

  writeFileSync(file, "export const getUserID = () => 7;\n");
  git("-C", tree.path, "commit", "-qam", "Edit the selected file");
  writeFileSync(file, original);
  git("-C", tree.path, "commit", "-qam", "Restore the selected file");
  const reverted = await current();
  expect(reverted.headSha).not.toBe(clean.headSha);
  await restored(reverted);
  git("-C", tree.path, "update-index", "--assume-unchanged", "legacy.ts");
  writeFileSync(file, "hidden change\n");
  expect(git("-C", tree.path, "status", "--porcelain")).toBe("");
  expect((await post("diff-status", binding)).body).toEqual({ status: "unavailable" });
  expect((await post("selected-patch", reverted, query)).body).toEqual({ status: "unavailable" });
});

it("refuses selected patch reviews without a model and rechecks the compared worktree before dispatch", async () => {
  const { tree, file, binding, journal, post } = await completedSelectedEdit();
  const recorded = journal();
  const request = { version: 1, binding, headSha: binding.headSha, digest: binding.digest };
  const preview = await post("selected-patch", request, { includeReview: "1" });
  expect(preview).toMatchObject({ status: 200, cache: "no-store" });
  const result = selectedPatchResponseSchema.parse(preview.body);
  if (result.status !== "available") throw new Error("Expected the selected patch");
  expect(result).not.toHaveProperty("canReview");
  const review = async (body: unknown = request) => {
    const response = await post("review-selected-patch", body);
    expect(response).toMatchObject({ status: 200, cache: "no-store" });
    return response.body;
  };
  expect(await review()).toEqual({ status: "unavailable" });
  for (const surface of ["mcp", "cli-api", "relay"]) {
    expect(await post("review-selected-patch", request, {}, surface)).toMatchObject({ status: 403, body: { code: "PERSON_ONLY" } });
  }
  for (const extra of [{ path: "account.ts" }, { patch: result.patch }]) {
    expect(await post("review-selected-patch", { ...request, ...extra }))
      .toMatchObject({ status: 400, body: { code: "INVALID_SCHEMA" } });
  }

  const { db, identity } = services.runtime;
  let credentialReads = 0;
  const models = nodeWorkerModel({
    modelTurn: undefined, env: {},
    storedCredential: (name) => {
      credentialReads++;
      return readCredential(db, identity.ownerPrincipalId, name);
    },
  });
  services.reviewSelectedPatch = createPatchReviewer(services, models, (model) => nodeAllowedDataClasses(services, model));
  // The first check owns the task until Git returns. A second click cannot start a second review.
  expect(await Promise.all([review(), review()])).toEqual([{ status: "unavailable" }, { status: "busy" }]);
  expect(git("-C", tree.path, "diff", "--full-index", binding.baseSha, "--") + "\n").toBe(result.patch);
  const changed = "export const getUserID = () => 4;\n";
  writeFileSync(file, changed);
  expect(await review()).toEqual({ status: "changed" });
  expect(await review({ ...request, binding: { ...binding, runId: "run_other" } })).toEqual({ status: "unavailable" });
  expect(credentialReads).toBe(0);
  expect(journal()).toEqual(recorded);
  expect(readFileSync(file, "utf8")).toBe(changed);
  expect(git("-C", tree.path, "rev-parse", "HEAD")).toBe(binding.headSha);
  expect(git("-C", tree.path, "diff", "--cached")).toBe("");
  expect(git("status", "--porcelain")).toBe("");
  expect(git("rev-parse", "dev")).toBe(binding.baseSha);
});

it("recovers the pinned checkout once after a restart without deleting normalized edits or claiming another branch", async () => {
  git("checkout", "-q", "dev");
  writeFileSync(join(path, ".gitattributes"), "*.ts text eol=lf\n");
  git("add", ".gitattributes");
  git("commit", "-qm", "normalize TypeScript");
  git("checkout", "-q", "main");
  const worktreesDir = join(dir, "worktrees");
  const { task, tree, file } = await startSelectedEdit(worktreesDir);
  const bytes = readFileSync(file, "utf8").replaceAll(/\r?\n/g, "\r\n");
  writeFileSync(file, bytes);
  // Refresh the stat cache after conversion. Git still has exactly the original LF blob.
  git("-C", tree.path, "add", "legacy.ts");
  expect(git("-C", tree.path, "status", "--porcelain")).toBe("");
  services.runtime.close();
  services = bootNodeServices({ dataDir: join(dir, "node"), label: "spoken symbol" });
  services.projects = { ...services.conductor, home: () => dir, roots: () => [join(dir, "projects")], ignore: () => [] };
  const { db, nodeId, newId, now } = services.conductor;
  const reports: string[] = [];
  const recovery = recoverUnfinishedWork({
    db, nodeId, newId, now, nodeBootId: randomUUID(), machineBootId: undefined,
    policyMode: () => "autonomous", report: (_, text) => reports.push(text),
    rerun: () => { throw new Error("An interrupted edit must not run again"); },
  });
  expect(recovery.uncertainTasks).toBe(1);
  expect(reports).toHaveLength(1);
  const sweep = () => sweepTaskWorktrees(services, { worktreesDir });
  const mentions = () => messagesSince(db, conversationId, 0).flatMap(m => m.blocks)
    .filter(b => b.type === "text" && b.content.includes(tree.path));
  const location = { taskId: task.taskId, path: tree.path, branch: tree.branch };
  expect(await sweep()).toEqual({ removed: [], kept: [location] });
  expect(readFileSync(file, "utf8")).toBe(bytes);
  await sweep();
  expect(mentions()).toHaveLength(1);
  // Losing the binding must never turn a retained edit into a disposable, Git-clean checkout.
  db.exec("SAVEPOINT damaged_binding");
  for (const origin of [null, JSON.stringify({ ...task.origin, symbolEdit: undefined })]) {
    db.prepare("UPDATE tasks SET state='failed', origin=? WHERE task_id=?").run(origin, task.taskId);
    expect(await sweep()).toEqual({ removed: [], kept: [] });
    expect(readFileSync(file, "utf8")).toBe(bytes);
    expect(mentions()).toHaveLength(1);
  }
  db.exec("ROLLBACK TO damaged_binding; RELEASE damaged_binding");
  git("-C", tree.path, "switch", "-qc", "other-owner");
  expect(await sweep()).toEqual({ removed: [], kept: [] });
  expect(existsSync(file)).toBe(true);
  writeFileSync(file, "someone else's work");
  expect(await sweep()).toEqual({ removed: [], kept: [] });
  expect(mentions()).toHaveLength(1);
  expect(readFileSync(file, "utf8")).toBe("someone else's work");
  expect(getTask(db, task.taskId)?.state).toBe("uncertain");
  expect(allRows(db, "SELECT task_id FROM tasks")).toHaveLength(1);
});

it("leaves unrelated Pi questions alone after a selection and protects incomplete edits", async () => {
  await selectForEdit();
  const attempt = (text: string) => symbolEditAttempt(services.conductor, conversationId, text);
  for (const text of ["Ask Pi to explain recursion.", "Nhờ Pi giải thích đệ quy.", "Have Pi count to ten."]) {
    expect(attempt(text)).toBeUndefined();
  }
  for (const text of ["Ask Pi to edit it.", "Nhờ Pi sửa.", "Ask Pie to modify the chosen file.", "Giao diện sửa tệp vừa chọn."]) {
    expect(attempt(text)?.selectionId).toBeDefined();
  }
  noWork();
});

it("rejects a moved selected branch before queuing Pi and never retargets to the open project branch", async () => {
  await selectForEdit();
  git("branch", "-f", "dev", "main");
  expect((await edit("Ask Pi to edit the selected file to return 3.")).reply).toContain("Chưa");
  noWork();
});

it("rejects an incomplete Pi instruction, a different branch, and an answer separated by another turn", async () => {
  await selectForEdit();
  expect(symbolEditInstruction("Ask Claude to edit the selected file to return 4")).toBeUndefined();
  expect(symbolEditInstruction("Ask Pi to edit the selected file on branch other")).toEqual({});
  expect((await edit("Ask Pi to edit the selected file.")).reply).toContain("Chưa");
  expect((await edit()).reply).toContain("Chưa");
  noWork();
});

for (const text of [
  "Dao Pi sửa tệp vừa chọn để trả về số ba.",
  "Giao Pi sửa tệp vừa chọn, à không, đừng sửa.",
  "Ask Pi to edit the selected file to return 3. No, don't edit it.",
  "Ask Claude to edit the selected file to return 3.",
  "Ask Pi to edit the selected file to return 3 on main.",
]) it("does not redirect an uncertain, corrected or different agent request to a general tool: " + text, async () => {
  await selectForEdit();
  expect((await edit(text)).reply).toContain("Chưa bắt đầu sửa");
  noWork();
});

it("declines additional locations even when the selected project is named first", async () => {
  const selection = projectSelection();
  const other = join(dir, "projects", "Borealis");
  mkdirSync(other);
  writeFileSync(join(other, "package.json"), "{}");
  expect(indexDirectoryPath(services.projects, other).ok).toBe(true);
  const voiceProject = await prepareVoiceProject(services, selection, new AbortController().signal);
  if (!voiceProject) throw new Error("Expected an approved project");
  for (const text of [
    "Fix getUserId within Borealis on branch dev.",
    "Fix getUserId in project Atlas in Borealis on branch dev.",
    "Ở Borealis sửa get user ID trên nhánh dev.",
    "Sửa get user ID trong dự án khác trên nhánh dev.",
    "Fix get user ID for the Borealis repository on branch dev.",
  ]) {
    const result = await answerSpokenSentence(services, { conversationId, text, voiceProject, at: services.conductor.now() });
    expect(result.pendingInteraction).toBeUndefined();
    expect(result.reply).not.toContain("legacy.ts");
  }
  noWork();
});

for (const phase of ["lookup", "selection"]) {
  it("keeps speech received during " + phase + " out of the general agent turn", async () => {
    const checkingAnswer = phase === "selection";
    if (checkingAnswer) await question(en);
    const words = checkingAnswer ? ["choose number two", "stop"] : [en, "skip"];
    const adapter = new FixtureLiveAdapter({ words: () => words.shift() });
    const server = createServer();
    let unlock!: () => void;
    const blocked = new Promise<void>((resolve) => { unlock = resolve; });
    let entered = false;
    let ended = false;
    const turnTexts: string[] = [];
    const gateway = attachVoiceGateway({
      services, server, credential: () => "fixture", createAdapter: () => adapter,
      recognitionContext: async () => buildRecognitionContext({ symbols: ["getUserId", "getUserID"] }),
      pendingFor: (id) => {
        const pending = pendingForConversation(interactionDepsFor(services, id)).at(-1);
        return pending && voiceQuestion(pending);
      },
      answer: async (input) => {
        turnTexts.push(input.text);
        entered = true;
        await blocked;
        const result = await answerSpokenSentence(services, input);
        ended = true;
        return result;
      },
      answerQuestion: async (input) => {
        entered = true;
        await blocked;
        const result = await answerSpokenQuestion(services, input);
        ended = true;
        return result;
      },
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const ws = new WebSocket("ws://127.0.0.1:" + (server.address() as AddressInfo).port + "/voice");
    try {
      const received: string[] = [];
      ws.on("message", (bytes, binary) => { if (!binary) received.push(bytes.toString()); });
      await once(ws, "open");
      ws.send(JSON.stringify({ type: "auth", token: services.runtime.identity.localToken, conversationId }));
      await expect.poll(() => received.some((frame) => JSON.parse(frame).type === "ready")).toBe(true);
      const speak = () => { for (let index = 0; index < 10; index++) ws.send(Buffer.alloc(3200)); };
      speak();
      await expect.poll(() => entered).toBe(true);
      speak();
      await expect.poll(() => words.length).toBe(0);
      unlock();
      await expect.poll(() => ended).toBe(true);
      ws.close();
      await once(ws, "close");
      expect(turnTexts).toEqual(checkingAnswer ? [] : [en]);
      expect(pendingForConversation(interactionDepsFor(services, conversationId))).toHaveLength(0);
      expect(JSON.stringify(messagesSince(services.runtime.db, conversationId, 0))).not.toContain('"decision":"answered"');
      noWork();
    } finally {
      unlock();
      ws.terminate();
      await gateway.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}

it("admits just one concurrent answer even when both choices are real", async () => {
  const card = await question();
  const results = await Promise.all(card.options.map(({ id }) => choose(card.questionId, id)));
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  noWork();
});

for (const changed of ["revision", "policy", "root", "request"]) {
  it("rejects a compact spelling's earlier answer after a change of " + changed, async () => {
    const card = await question(en);
    if (changed === "revision") {
      git("checkout", "-q", "dev");
      git("commit", "--allow-empty", "-m", "same files on a new revision");
      git("checkout", "-q", "main");
    }
    if (changed === "request") await ask("Fix getUserId in project Atlas on branch main.");
    if (changed === "root") services.projects.roots = () => [];
    if (changed === "policy") expect(writeRegisteredPreference(services.conductor, {
      principalId: services.runtime.identity.ownerPrincipalId, key: EXECUTION_POLICY_PREFERENCE_KEY, source: "user",
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory: "read", decision: "deny" }] },
    }).ok).toBe(true);
    expect(await choose(card.questionId, card.options[0]!.id)).toMatchObject({ ok: false });
    expect(pendingForConversation(interactionDepsFor(services, conversationId))).toEqual([]);
    noWork();
  });
}
