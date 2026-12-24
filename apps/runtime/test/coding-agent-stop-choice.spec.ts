import type { AppIntentResolution } from "@clarkcant/contracts";
import { matchAppIntent } from "@clarkcant/core";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { taskWorkSource } from "../src/bootstrap/runtime-bootstrap.ts";
import { answerSpokenQuestion, answerSpokenSentence, spokenStop } from "../src/bootstrap/voice-bootstrap.ts";
import { pendingForConversation } from "../src/interactions.ts";
import { interactionDepsFor } from "../src/routes/conversations.ts";
import { spokenWorkName } from "../src/work-stop-target.ts";
import { configureNodeWork, createWorkSupervisor, nodeWork, type WorkSupervisor } from "../src/work-supervisor.ts";
import { agentNode, conversationId, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * A stop that could mean either of two agents at work, through the composer's route and the one a finished transcript
 * takes. Speech is a transcript and the agents' programs are stand-ins; the runs, their processes and the stop are real.
 */
const { it, settled } = trackedTests(60_000);
let node: AgentNode;
let previous: WorkSupervisor;

beforeEach(() => {
  previous = nodeWork();
  node = agentNode({ dispatcher: { maxConcurrent: 3 } });
  configureNodeWork(createWorkSupervisor()).addSource(taskWorkSource(node.services.conductor, node.dispatcher));
  // Whatever reaches a model did not reach the host's own question.
  node.services.conductor.composeFromIntent = async () => ({ text: "MODEL", block: { type: "text", format: "plain", content: "MODEL", streaming: false } });
});
afterEach(async () => {
  await settled();
  await node.close();
  configureNodeWork(previous);
});

const start = (agent: "claude" | "codex", name: string, words = "Rename it") =>
  node.started(`Have ${agent} work on Atlas`, { action: "start", agent, project: "Atlas", instructions: `${words} [[wait ${name}]]` });
const pending = () => pendingForConversation(interactionDepsFor(node.services, conversationId));

async function say(how: "typed" | "spoken", text: string): Promise<string> {
  if (how === "typed") {
    const sent = await node.request("POST", `/conversations/${conversationId}/messages`, { text }, { "x-clarkcant-surface": "composer" });
    expect([200, 202]).toContain(sent.status);
    return "";
  }
  // As the voice session does: a command to the application first, and a sentence for the conversation otherwise.
  const command = matchAppIntent(text);
  if (command?.kind === "intent") {
    const done = spokenStop(node.services, { ...command, requiresConfirmation: false, readBack: "" } as AppIntentResolution, conversationId);
    return done.kind === "refused" ? done.say : "";
  }
  const answered = await answerSpokenSentence(node.services, { conversationId, text, at: node.services.conductor.now() });
  return answered.pendingInteraction?.kind === "question" ? answered.pendingInteraction.voicePrompt : answered.reply;
}
const choose = async (how: "typed" | "spoken", questionId: string, by: { optionIds: string[] } | { text: string }): Promise<boolean> => how === "spoken"
  ? (await answerSpokenQuestion(node.services, { conversationId, questionId, ...by, commandLimit: { forbidden: false } })).ok
  : (await node.request("POST", `/conversations/${conversationId}/questions/${questionId}/answer`, by, { "x-clarkcant-surface": "composer" })).status === 200;

describe.skipIf(process.platform === "win32")("a stop while two agents work", () => {
  for (const how of ["typed", "spoken"] as const) for (const words of ["Dừng lại", "Stop", "Stop the agent", "Dừng nó lại", "Stop the second one", "Dừng cái thứ hai"]) {
    it(`asks which one is meant by “${words}” when ${how}, and stops only the one chosen`, async () => {
      const first = await start("claude", "one");
      const second = await start("codex", "two");
      await until("both agents work", () => node.fake.reached("claude", "one") && node.fake.reached("codex", "two"));

      const heard = await say(how, words);
      const [card, ...more] = await until("the person is asked", () => pending().length > 0 && pending());
      expect(more).toEqual([]);
      // Told apart by the agent, although both were given the same words.
      expect(card?.options.map(({ label }) => label.split(" · ")[0])).toEqual(["1. Codex", "2. Claude Code"]);
      if (how === "spoken") expect(heard).toMatch(/1, Codex, .*2, Claude Code, /u);
      expect([node.task(first)?.state, node.task(second)?.state]).toEqual(["running", "running"]);
      expect(node.said()).not.toContain("MODEL");

      const codex = card?.options.find(({ label }) => label.includes("Codex"))?.id ?? "";
      expect(await choose(how, card?.questionId ?? "", { optionIds: [codex] })).toBe(true);
      expect((await node.settled(second)).state).toBe("cancelled");
      expect(node.task(first)?.state).toBe("running");
      // Both had the same words, so what is written about each has to say whose it was.
      expect(node.said()).toMatch(/dừng Codex\.|Codex đã dừng\./u);
      await until("the end is reported", () => /Đã hủy \(Codex · "Rename it/u.test(node.said()));
      expect(node.said()).not.toMatch(/dừng Claude Code|Claude Code đã dừng|Đã hủy \(Claude/u);
      // The same answer again, or the other one, finds a closed question.
      const other = card?.options.find(({ label }) => label.includes("Claude"))?.id ?? "";
      expect(await choose(how, card?.questionId ?? "", { optionIds: [other] })).toBe(false);
      expect(node.run(first)?.state).toBe("running");
      node.fake.release("claude", "one");
      expect((await node.settled(first)).state).toBe("succeeded");
      await until("the other's end is reported", () => /Xong \(Claude Code · "Rename it/u.test(node.said()));
    });
  }

  it("leaves a place in an order to Clark when nothing is at work: it is about another list, such as the timers", async () => {
    for (const words of ["Cancel the second one", "Hủy cái thứ hai", "Huỷ việc đầu tiên đi"]) expect(await say("spoken", words)).toBe("MODEL");
    // One that counts nothing can only mean work, and there is none.
    expect(await say("spoken", "Dừng nó lại")).toContain("không có việc nào");
    expect(pending()).toEqual([]);
  });

  for (const words of ["Dừng Codex", "Stop Codex.", "Dừng con Codex lại đi"]) it(`takes “${words}”, said while it asks which one, for Codex's run`, async () => {
    const first = await start("claude", "one");
    const second = await start("codex", "two");
    await until("both agents work", () => node.fake.reached("claude", "one") && node.fake.reached("codex", "two"));
    await say("spoken", "Dừng lại");
    expect(spokenWorkName(words)).toBeDefined();
    expect(await choose("spoken", pending()[0]?.questionId ?? "", { text: words })).toBe(true);
    expect((await node.settled(second)).state).toBe("cancelled");
    expect(node.task(first)?.state).toBe("running");
    node.fake.release("claude", "one");
    await node.settled(first);
  });

  it("stops nothing, and goes on asking, when the answer lets the named agent work", async () => {
    const first = await start("claude", "one");
    const second = await start("codex", "two");
    await until("both agents work", () => node.fake.reached("claude", "one") && node.fake.reached("codex", "two"));
    await say("spoken", "Dừng lại");
    const questionId = pending()[0]?.questionId ?? "";
    for (const words of [
      "Cho Codex chạy đi", "Cứ cho Codex làm việc", "Dừng lại cho Codex chạy", "dung lai cho codex chay", "Codex chạy lại đi", "Bảo Codex làm đi",
      "Codex can run", "Tell Codex to work", "Ask Codex",
    ]) expect(await choose("spoken", questionId, { text: words }), words).toBe(false);
    expect(pending()).toHaveLength(1);
    expect([node.task(first)?.state, node.task(second)?.state]).toEqual(["running", "running"]);
    expect(await choose("spoken", questionId, { text: "Con Codex đang chạy ấy" })).toBe(true);
    expect((await node.settled(second)).state).toBe("cancelled");
    expect(node.task(first)?.state).toBe("running");
    node.fake.release("claude", "one");
    await node.settled(first);
  });

  for (const words of ["Dừng lại", "Dừng Claude lại"]) it(`tells two runs of one agent on the same words apart by when they began, on “${words}”`, async () => {
    const first = await start("claude", "one");
    await until("the first works", () => node.fake.reached("claude", "one"));
    const second = await start("claude", "one");
    await until("both are at work", () => [first, second].every((taskId) => node.task(taskId)?.state === "running"));
    await say("typed", words);
    const [card] = await until("the person is asked", () => pending().length > 0 && pending());
    for (const { label } of card?.options ?? []) expect(label).toMatch(/ · \d\d:\d\d:\d\d$/u);
    expect(await choose("typed", card?.questionId ?? "", { optionIds: [card?.options[0]?.id ?? ""] })).toBe(true);
    expect((await node.settled(second)).state).toBe("cancelled");
    expect(node.task(first)?.state).toBe("running");
    node.fake.release("claude", "one");
    await node.settled(first);
  });

  it("takes the agent's name as the spoken answer, and nothing when that name still fits two", async () => {
    const first = await start("claude", "one");
    const second = await start("claude", "two", "Add a test");
    const third = await start("codex", "three");
    await until("all three work", () => node.fake.reached("claude", "one") && node.fake.reached("claude", "two") && node.fake.reached("codex", "three"));
    await say("spoken", "Stop");
    const questionId = pending()[0]?.questionId ?? "";
    expect(await choose("spoken", questionId, { text: "Claude" })).toBe(false);
    expect(pending()).toHaveLength(1);
    expect(await choose("spoken", questionId, { text: "The Codex one." })).toBe(true);
    expect((await node.settled(third)).state).toBe("cancelled");
    expect([node.task(first)?.state, node.task(second)?.state]).toEqual(["running", "running"]);

    // One agent named, two runs of it: only those two are asked about.
    await say("typed", "Dừng Claude lại");
    const [card] = await until("the person is asked", () => pending().length > 0 && pending());
    expect(card?.options).toHaveLength(2);
    expect(await choose("typed", card?.questionId ?? "", { optionIds: [card?.options.find(({ label }) => label.includes("Add a test"))?.id ?? ""] })).toBe(true);
    expect((await node.settled(second)).state).toBe("cancelled");
    expect(node.task(first)?.state).toBe("running");
    node.fake.release("claude", "one");
    await node.settled(first);
  });
});
