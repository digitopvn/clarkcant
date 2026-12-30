import { addCodingAgentAmendment, noteSecretCodingAgentAmendment, settleCodingAgentAmendment } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { trackedTests } from "../../../tools/test-cleanup.ts";
import { agentNode, until, type AgentNode } from "./fixtures/coding-agents/node.ts";

/**
 * A review is told what the person added to the work while it ran, by the direct path and by the one that waits, and
 * nothing that was added to other work or never reached the agent.
 */
const { it, settled } = trackedTests(60_000);
let node: AgentNode;

beforeEach(() => {
  node = agentNode({ posture: "restricted" });
  // The reviewer is given the request, markers and all, so its stand-in is let past every one of them beforehand.
  for (const marker of ["on", "one", "two", "three"]) node.fake.release("codex", marker);
});
afterEach(async () => {
  await settled();
  await node.close();
});

const write = (instructions: string) =>
  node.started(`Have Claude work on Atlas: ${instructions}`, { action: "start", agent: "Claude Code", project: "Atlas", instructions });
const tell = async (words: string, run?: string): Promise<void> => {
  expect(await node.ask(`Tell Claude: ${words}`, { action: "steer", agent: "claude", instructions: words, ...(run === undefined ? {} : { run }) }))
    .toContain("Claude Code has it");
};
/** What the reviewer was told, for the latest review it was handed. */
const reviewInstructions = (): string =>
  String((node.fake.notes("codex", "turns") as { params: { input: { text: string }[] } }[]).at(-1)?.params.input[0]?.text);
const beforeDiff = (words: string): string => words.slice(0, words.indexOf("BEGIN "));
const review = async (run?: string): Promise<string> => {
  const taskId = await node.started("Have Codex review what Claude did", { action: "review", agent: "codex", ...(run === undefined ? {} : { run }) });
  expect((await node.settled(taskId)).state).toBe("succeeded");
  return reviewInstructions();
};

const FIRST = "Add one comment above the function.";
const SECOND = "Keep the comment to one line.";

describe("what a review is told of additions to the work", () => {
  it("has the confirmed ones in order, ahead of the diff, when it is asked for directly", async () => {
    const author = await write("change the literal and keep the layout [[write account.ts|// id\nexport const getUserId = () => 2;]] [[wait on]]");
    await until("the writer works", () => node.fake.reached("claude", "on"));
    await tell(FIRST);
    await tell(SECOND);
    node.fake.release("claude", "on");
    await node.settled(author);

    const told = beforeDiff(await review());
    expect(told).toContain(`Confirmed by the writing agent: ${JSON.stringify(FIRST)}`);
    expect(told.indexOf(FIRST)).toBeLessThan(told.indexOf(SECOND));
  });

  it("has them when the review was waiting for the work to end", async () => {
    const author = await write("change the literal [[write account.ts|export const getUserId = () => 2;]] [[wait on]]");
    await until("the writer works", () => node.fake.reached("claude", "on"));
    await node.ask("Have Codex review it once Claude is done", { action: "review", agent: "codex", after: author });
    await tell(FIRST);
    node.fake.release("claude", "on");
    await until("the reviewer is handed the work", () => node.fake.notes("codex", "turns").length > 0, 30_000);
    expect(beforeDiff(reviewInstructions())).toContain(JSON.stringify(FIRST));
    await until("the review ends", () => node.cards().some(({ patchReview }) => patchReview !== undefined), 30_000);
  });

  it("tells apart what was not confirmed, and leaves out what never reached the agent", async () => {
    const author = await write("[[write account.ts|export const getUserId = () => 2;]]");
    await node.settled(author);
    const runId = node.run(author)?.runId ?? "";
    const at = node.services.conductor.now();
    addCodingAgentAmendment(node.db, runId, "maybe arrived", at);
    settleCodingAgentAmendment(node.db, addCodingAgentAmendment(node.db, runId, "turned away", at), "refused");
    noteSecretCodingAgentAmendment(node.db, runId, at);

    const told = await review();
    expect(told).toContain('Sent, but nothing confirms it arrived: "maybe arrived"');
    expect(told).not.toContain("turned away");
    expect(node.db.prepare("SELECT status, words FROM coding_agent_amendments ORDER BY seq").all()).toEqual([
      { status: "unconfirmed", words: "maybe arrived" }, { status: "refused", words: null }, { status: "secret", words: null },
    ]);
  });

  it("keeps nothing of guidance held back as a secret, in the record or the audit", async () => {
    const author = await write("[[write account.ts|x]] [[wait on]]");
    await until("the writer works", () => node.fake.reached("claude", "on"));
    const key = "sk-ant-" + "api03-" + "A1b2C3d4".repeat(10);
    await node.ask("Tell Claude the key", { action: "steer", agent: "claude", instructions: `Use ${key} for it.` });
    await tell(FIRST);
    node.fake.release("claude", "on");
    await node.settled(author);
    expect(node.db.prepare("SELECT status, words FROM coding_agent_amendments ORDER BY seq").all())
      .toEqual([{ status: "secret", words: null }, { status: "accepted", words: FIRST }]);
    const audit = JSON.stringify(node.db.prepare("SELECT * FROM audit_log").all());
    expect(audit).not.toContain(FIRST);
    expect(audit).not.toContain(key);
  });

  it("carries them through a restart into a resumed run, and never into other work", async () => {
    const author = await write("[[write account.ts|export const getUserId = () => 2;]] [[wait one]]");
    await until("the writer works", () => node.fake.reached("claude", "one"));
    await tell(FIRST);
    node.fake.release("claude", "one");
    await node.settled(author);
    node.restart();
    node.wire();

    const more = await node.started("Claude, carry on", { action: "continue", agent: "claude", run: author, instructions: "[[write b.txt|x]] [[wait two]]" });
    await until("it goes on", () => node.fake.reached("claude", "two"));
    await tell(SECOND);
    node.fake.release("claude", "two");
    await node.settled(more);

    const other = await write("[[write c.txt|y]] [[wait three]]");
    await until("the other works", () => node.fake.reached("claude", "three"));
    await tell("Only for the other copy.", other);
    node.fake.release("claude", "three");
    await node.settled(other);

    const told = await review(more);
    expect(told.indexOf(FIRST)).toBeGreaterThan(-1);
    expect(told.indexOf(FIRST)).toBeLessThan(told.indexOf(SECOND));
    expect(told).not.toContain("Only for the other copy.");
    expect(await review(other)).not.toContain(FIRST);
  });

  it("gives the reviewer a long request whole", async () => {
    const long = `change the literal ${"and keep everything else as it is ".repeat(12)}but never rename [[write account.ts|x]]`;
    await node.settled(await write(long));
    expect(beforeDiff(await review())).toContain("but never rename");
  });
});
