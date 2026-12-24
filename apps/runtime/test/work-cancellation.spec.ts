import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect } from "vitest";

import { conversationIdSchema } from "@clarkcant/contracts";
import { setPreference } from "@clarkcant/core";
import { allRows, createConversation } from "@clarkcant/storage";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { answerSpokenQuestion, answerSpokenSentence } from "../src/bootstrap/voice-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { pendingForConversation } from "../src/interactions.ts";
import { answerQuestionForNode, interactionDepsFor } from "../src/routes/conversations.ts";
import { workStopTarget } from "../src/work-stop-target.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { configureNodeWork, createWorkSupervisor, nodeWork, type WorkSupervisor } from "../src/work-supervisor.ts";

const { it, settled } = trackedTests(30_000);
const conversationId = conversationIdSchema.parse("conv_cancel");
const other = conversationIdSchema.parse("conv_other");
const report = "Review the report";
const photos = "Organize photos";
let dir: string;
let services: NodeServices;
let previous: WorkSupervisor;
let aborted: string[];
let finishReport: () => Promise<void>;
let finishPhotos: () => Promise<void>;

function start(title: string, conversation = conversationId) {
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const result = nodeWork().submitBackground({
    conversationId: conversation, title, requestText: title,
    run(signal) {
      signal.addEventListener("abort", () => { aborted.push(title); finish(); }, { once: true });
      return done;
    },
  });
  expect(result).toMatchObject({ accepted: true, state: "running" });
  return () => { finish(); return done; };
}

beforeEach(() => {
  previous = nodeWork();
  configureNodeWork(createWorkSupervisor());
  dir = mkdtempSync(join(tmpdir(), "cc-work-cancel-"));
  services = bootNodeServices({ dataDir: dir, label: "Work cancellation" });
  for (const id of [conversationId, other]) {
    createConversation(services.runtime.db, { conversationId: id, homeNodeId: services.conductor.nodeId, at: services.conductor.now() });
  }
  aborted = [];
  finishReport = start(report);
  finishPhotos = start(photos);
});

afterEach(async () => {
  await settled();
  await nodeWork().drain(1_000);
  configureNodeWork(previous);
  services.runtime.close();
  await removeTestDirectory(dir);
});

const pending = () => pendingForConversation(interactionDepsFor(services, conversationId));
const noTasks = () => expect(allRows(services.runtime.db, "SELECT task_id FROM tasks")).toEqual([]);

async function ask(surface: "voice" | "composer") {
  const spoken = surface === "voice" && await answerSpokenSentence(services, {
    conversationId, text: "Cancel that job, please.", at: services.conductor.now(),
  });
  if (surface === "composer") {
    const response = await handleRequest({ services }, {
      method: "POST", path: `/conversations/${conversationId}/messages`, query: {},
      headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, "x-clarkcant-surface": "composer" },
      body: JSON.stringify({ text: "Hủy việc đó đi." }),
    });
    expect([200, 202]).toContain(response.status);
  }
  expect(aborted).toEqual([]);
  const waiting = pending();
  expect(waiting).toHaveLength(1);
  const card = waiting[0]!;
  expect(card).toMatchObject({ questionType: "single-choice", status: "waiting" });
  expect(card.options).toHaveLength(2);
  if (spoken) expect(spoken.pendingInteraction).toMatchObject({ kind: "question", questionId: card.questionId });
  noTasks();
  const choice = (title: string) => {
    const match = card.options.filter((option) => option.label.includes(title));
    expect(match).toHaveLength(1);
    return { conversationId, questionId: card.questionId, optionIds: [match[0]!.id] };
  };
  return { reportChoice: choice(report), photosChoice: choice(photos) };
}

it("asks by voice and stops only the selected job, even if a second answer names the other job", async () => {
  const { reportChoice, photosChoice } = await ask("voice");
  const commandLimit = { forbidden: false };
  expect((await answerSpokenQuestion(services, { ...photosChoice, commandLimit })).ok).toBe(true);
  expect(pending()).toEqual([]);
  expect((await answerSpokenQuestion(services, { ...reportChoice, commandLimit })).ok).toBe(false);
  expect(aborted).toEqual([photos]);
  expect(nodeWork().list()).toMatchObject([{ title: report, state: "running" }]);
  noTasks();
});

it("only accepts the person's choice from the conversation that asked in the composer", async () => {
  start("Review invoices", other);
  const { reportChoice } = await ask("composer");
  const { ownerPrincipalId, nodeId } = services.runtime.identity;
  const input = { ...reportChoice, principal: { principalId: ownerPrincipalId, kind: "user" as const, nodeId }, at: services.conductor.now() };
  expect((await answerQuestionForNode(services, { ...input, origin: "mcp" })).ok).toBe(false);
  expect((await answerQuestionForNode(services, { ...input, origin: "person", conversationId: other })).ok).toBe(false);
  expect(aborted).toEqual([]);
  expect((await answerQuestionForNode(services, { ...input, origin: "person" })).ok).toBe(true);
  expect(aborted).toEqual([report]);
  expect(nodeWork().list({ conversationId })).toMatchObject([{ title: photos, state: "running" }]);
  expect(pending()).toEqual([]);
  noTasks();
});

it("never transfers a stale choice to a new job with the same title or the other running job", async () => {
  const { reportChoice } = await ask("voice");
  await finishReport();
  expect(nodeWork().list()).toMatchObject([{ title: photos }]);
  start(report);
  await answerSpokenQuestion(services, { ...reportChoice, commandLimit: { forbidden: false } });
  expect(aborted).toEqual([]);
  expect(nodeWork().background().running).toBe(2);
  noTasks();
});

async function endedJobs() {
  const { reportChoice } = await ask("voice");
  await finishReport();
  await finishPhotos();
  return { ...reportChoice, commandLimit: { forbidden: false } };
}

function expectCancelledOnce(questionId: string, message: string) {
  const receipts = interactionDepsFor(services, conversationId).blocks().filter((block) =>
    block.type === "tool-activity" && block.name === "ask_user_question" && block.args.questionId === questionId);
  expect(receipts).toMatchObject([{ args: { decision: "cancelled" }, result: message }]);
}

for (const replacement of [false, true]) {
  const later = replacement ? "a new job has the same name" : "no jobs remain";
  it(`closes the original list on a late spoken name when ${later}`, async () => {
    const choice = await endedJobs();
    const { questionId, commandLimit } = choice;
    if (replacement) start(report);
    const result = await answerSpokenQuestion(services, { conversationId, questionId, text: `Name, ${report}.`, commandLimit });
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/Không còn việc nào.*Chưa gửi yêu cầu dừng/u) });
    expect(pending()).toEqual([]);
    expect((await answerSpokenQuestion(services, choice)).ok).toBe(false);
    expectCancelledOnce(questionId, result.message);
    expect(aborted).toEqual([]);
    noTasks();
  });
}

it("only lets the local owner retire an obsolete numbered choice, then accepts a new question and skip", async () => {
  const { ownerPrincipalId, nodeId } = services.runtime.identity;
  setPreference(services.conductor, {
    principalId: ownerPrincipalId, key: "experience.language", scope: "global", source: "user", value: "en",
  });
  const choice = await endedJobs();
  const principal = { principalId: ownerPrincipalId, kind: "user" as const, nodeId };
  const input = { ...choice, principal, at: services.conductor.now() };
  const remote = { ...principal, nodeId: "node_other" };
  expect((await answerQuestionForNode(services, { ...input, origin: "mcp" })).ok).toBe(false);
  expect((await answerQuestionForNode(services, { ...input, origin: "person", principal: remote })).ok).toBe(false);
  expect(pending()).toMatchObject([{ questionId: choice.questionId }]);
  const result = await answerSpokenQuestion(services, choice);
  expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/None of the jobs.*No stop was requested/u) });
  expectCancelledOnce(choice.questionId, result.message);

  start(report);
  start(photos);
  const { photosChoice } = await ask("voice");
  const skip = await answerSpokenQuestion(services, {
    conversationId, questionId: photosChoice.questionId, commandLimit: choice.commandLimit, cancel: true,
  });
  expect(skip).toMatchObject({ ok: true, message: expect.stringContaining("Skipped") });
  expect(pending()).toEqual([]);
  expect(aborted).toEqual([]);
  noTasks();
});

it("keeps the remaining choice available when the owner names a job that ended", async () => {
  const { photosChoice } = await ask("voice");
  await finishReport();
  const commandLimit = { forbidden: false };
  const stale = await answerSpokenQuestion(services, {
    conversationId, questionId: photosChoice.questionId, commandLimit, text: `Name, ${report}.`,
  });
  expect(stale.ok).toBe(false);
  expect(pending()).toMatchObject([{ questionId: photosChoice.questionId }]);
  expect((await answerSpokenQuestion(services, { ...photosChoice, commandLimit })).ok).toBe(true);
  expect(aborted).toEqual([photos]);
});

it("binds only one exact live target to the person's current request", async () => {
  const target = (text: string) => workStopTarget({ conversationId, origin: "person", text });
  const id = nodeWork().list().find((job) => job.title === report)!.workId;
  const otherId = nodeWork().list().find((job) => job.title === photos)!.workId;
  expect(target("Can we stop that one now?")).toBeUndefined();
  expect(target("Don't cancel " + report)).toBeUndefined();
  expect(target("Cancel " + report + " and " + photos)).toBeUndefined();
  expect(workStopTarget({ conversationId, origin: "mcp", text: "Cancel " + id })).toBeUndefined();
  const stop = target("Cancel " + report);
  expect(stop?.take(otherId)).toBe(false);
  expect(stop?.take(id)).toBe(true);
  expect(stop?.take(id)).toBe(false);
  const changed = target("Dừng " + id);
  changed?.revoke();
  expect(changed?.take(id)).toBe(false);
  const stale = target("Hủy việc " + report);
  expect(stale).toBeDefined();
  await finishReport();
  start(report);
  expect(stale?.take(id)).toBe(false);
  expect(stale?.take(nodeWork().list().find((job) => job.title === report)!.workId)).toBe(false);
});

it("binds an agent's name to the one run that agent has, and to none when it has two", () => {
  const run = (workId: string, agent: string) => ({
    workId, kind: "task" as const, title: `Work ${workId}`, state: "running" as const, conversationId, startedAt: services.conductor.now(), agent,
  });
  const runs = [run("task_one", "Claude Code"), run("task_two", "Codex")];
  nodeWork().addSource({ kind: "task", list: () => runs, cancel: () => true });
  const target = (text: string) => workStopTarget({ conversationId, origin: "person", text });
  expect(target("Stop Claude")?.take("task_two")).toBe(false);
  expect(target("Stop Claude")?.take("task_one")).toBe(true);
  expect(target("Dừng Codex")?.take("task_two")).toBe(true);
  expect(target("Stop Clau")).toBeUndefined();
  runs.push(run("task_three", "Codex"));
  expect(target("Dừng Codex")).toBeUndefined();
  expect(target("Stop task_three")?.take("task_three")).toBe(true);
});

it("reads a stop for one agent however a person says it, and nothing else as one", () => {
  const run = (workId: string, agent: string) => ({
    workId, kind: "task" as const, title: `Work ${workId}`, state: "running" as const, conversationId, startedAt: services.conductor.now(), agent,
  });
  const runs = [run("task_one", "Claude Code"), run("task_two", "Codex")];
  nodeWork().addSource({ kind: "task", list: () => runs, cancel: () => true });
  const stops = (text: string, workId: string) => workStopTarget({ conversationId, origin: "person", text })?.take(workId) === true;
  const bound = (text: string): string[] => ["task_one", "task_two"].filter((workId) => stops(text, workId));
  for (const text of [
    "Dừng con Codex lại đi", "Ngưng Codex", "Bảo Codex dừng lại nhé", "Cho Codex ngừng đi", "Hủy việc của Codex giúp mình", "Tắt Codex luôn đi",
    "Clark ơi, dừng Codex giúp tui với", "Dừng Codex được không?", "ngung codex di", "dung codex lai", "bao codex dung lai", "huy viec cua codex",
    "Kill Codex", "Tell Codex to stop", "Can you stop Codex, please?", "Stop the Codex run now", "Cancel Codex's job", "Codex, stop!",
    // The answer to the question which one, typed as a message of its own.
    "Codex", "con Codex", "The Codex one.", "Codex nhé",
  ]) expect(bound(text), text).toEqual(["task_two"]);
  expect(bound("Dừng con Claude Code lại")).toEqual(["task_one"]);
  for (const text of [
    "Đừng dừng Codex", "dung dung codex", "Không dừng Codex", "Don't stop Codex", "Never stop Codex", "Codex dừng chưa?", "Codex dừng rồi à?", "Did Codex stop?",
    "Dừng server mà Codex đang chạy", "Stop the server Codex started", "Tell Codex to stop using tabs", "Bảo Codex dừng sửa README lại",
    "Dừng Codex và Claude", "Dừng Claude, để Codex chạy tiếp", "dung codex di", "Codex đang làm gì?", "Dừng",
  ]) expect(bound(text), text).toEqual([]);
  runs.push(run("task_three", "Codex"));
  expect(bound("Bảo Codex dừng lại nhé")).toEqual([]);
});

it("requires the selected work reference to agree with the live title and the accepted message", () => {
  const workId = nodeWork().list().find((job) => job.title === report)!.workId;
  const input = { conversationId, userMessageId: "msg_pick", attached: true, origin: "person", text: "Cancel @" + report } as const;
  const chip = { type: "reference", reference: { kind: "background-work", label: report, workId } } as const;
  const selected = workStopTarget(input, (conversation, message) => {
    expect([conversation, message]).toEqual([conversationId, "msg_pick"]);
    return [chip];
  });
  expect(selected?.take(workId)).toBe(true);
  expect(workStopTarget(input, () => [chip, chip])).toBeUndefined();
  expect(workStopTarget({ ...input, text: "Summarize @" + report }, () => [chip])).toBeUndefined();
  expect(workStopTarget({ ...input, text: "Cancel @" + photos },
    () => [{ ...chip, reference: { ...chip.reference, label: photos } }])).toBeUndefined();
});

it("does not truncate a long job out of the question", async () => {
  await finishReport();
  start("A".repeat(200));
  await answerSpokenSentence(services, { conversationId, text: "Dừng việc đó lại.", at: services.conductor.now() });
  expect(pending()[0]?.options).toHaveLength(2);
  expect(aborted).toEqual([]);
});
