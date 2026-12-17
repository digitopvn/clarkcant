import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { conversationIdSchema, DEFAULT_EXECUTION_POLICY_CONFIG } from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, writeRegisteredPreference } from "@clarkcant/core";
import { allRows, createConversation, messagesSince } from "@clarkcant/storage";
import { buildRecognitionContext, spokenSymbolCollisions } from "@clarkcant/voice-adapters";
import { afterEach, beforeEach, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { answerSpokenQuestion, answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { indexDirectoryPath } from "../src/project-finder.ts";
import { answerQuestionForNode, interactionDepsFor } from "../src/routes/conversations.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { askQuestionAgain, pendingForConversation } from "../src/interactions.ts";
import { spokenSymbolAnswer, symbolSpeech } from "../src/spoken-symbol-turn.ts";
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
  ]) {
    const result = await ask(text);
    expect(result.pendingInteraction).toBeUndefined();
    expect(result.reply).toContain("Chưa");
    expect(result.reply).not.toContain("legacy.ts");
  }
  noWork();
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
