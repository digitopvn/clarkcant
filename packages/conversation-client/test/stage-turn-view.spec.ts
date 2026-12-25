import { MODEL_NOTE_VERSION } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { dayStarts } from "../src/stage/day-labels.ts";
import { linkTo } from "../src/stage/stage-links.tsx";
import { LIFTED_BLOCK, onlyResults, replyHeadline, resultsIn, stageResults, turnElapsedMs, turnSteps, withoutLifted } from "../src/stage/turn-view.ts";

const text = (content: string) => ({ type: "text", format: "plain", content, streaming: false });
const surface = { type: "surface", snapshot: { textAlternative: "A table." } };
const step = (status: string, startedAt?: string, endedAt?: string) => ({
  type: "tool-activity",
  toolCallId: "c1",
  name: "run_command",
  label: "Run the check",
  status,
  ...(startedAt === undefined ? {} : { startedAt }),
  ...(endedAt === undefined ? {} : { endedAt }),
});
const modelNote = (elapsedMs: number, fallback?: unknown) => ({
  type: "system-card",
  title: "Model",
  body: "Which model answered.",
  subject: "connection",
  status: "done",
  modelNote: { version: MODEL_NOTE_VERSION, elapsedMs, ...(fallback === undefined ? {} : { fallback }) },
});

const message = (messageId: string, role: string, blocks: Record<string, unknown>[], hostWritten?: unknown) => ({
  messageId,
  role,
  blocks,
  ...(hostWritten === undefined ? {} : { hostWritten }),
});

const conversation = [
  message("m0", "user", [text("make a table")]),
  message("m1", "assistant", [text("Here it is."), surface]),
  message("m2", "user", [text("thanks")]),
  message("m3", "assistant", [text("You are welcome. Anything else?")]),
];

describe("what the stage draws from a turn", () => {
  it("makes a card of each thing made, and none of what was only said", () => {
    expect(resultsIn(conversation, 0, conversation.length).map((result) => result.key)).toEqual(["m1#1"]);
    expect(resultsIn([message("a", "assistant", [modelNote(10)])], 0, 1)).toEqual([]);
  });

  const keys = (messages: typeof conversation, turnStart: number, answered?: string[]): string[] =>
    stageResults(messages, turnStart, answered).map((result) => result.key);

  it("keeps the newest thing made through follow-ups that make nothing, and while one is on its way", () => {
    expect(keys(conversation, 2)).toEqual(["m1#1"]);
    // A message not yet stored starts a turn after the last row.
    expect(keys(conversation, conversation.length)).toEqual(["m1#1"]);
    expect(keys([message("a", "user", [text("hi")])], 0)).toEqual([]);
  });

  it("holds only the newest results when the loaded messages have no end to their turn", () => {
    const many = Array.from({ length: 15 }, (_, index) => message(`n${String(index)}`, "assistant", [surface]));
    expect(keys(many, 0)).toHaveLength(12);
    expect(keys(many, 0).at(0)).toBe("n3#0");
    expect(keys(many, 0).at(-1)).toBe("n14#0");
  });

  it("replaces it once a later turn makes something new", () => {
    const next = [...conversation, message("m4", "user", [text("again")]), message("m5", "assistant", [surface])];
    expect(keys(next, 4)).toEqual(["m5#0"]);
    expect(keys([...next, message("m6", "user", [text("ok")])], 6)).toEqual(["m5#0"]);
  });

  it("does not carry questions, command answers or notices into later turns", () => {
    const card = (type: string, extra: Record<string, unknown> = {}) => ({ type, ...extra });
    const talk = [
      ...conversation,
      message("m4", "user", [text("/sessions")]),
      message("m5", "assistant", [card("command-card"), card("system-card", { status: "failed" }), card("approval-card")]),
      message("m6", "user", [text("and")]),
    ];
    expect(keys(talk, 4)).toEqual(["m1#1", "m5#0", "m5#1", "m5#2"]);
    expect(keys(talk, 6)).toEqual(["m1#1"]);
  });

  it("keeps a question just answered while its answer is handled, and no longer", () => {
    const asked = [
      message("a", "user", [text("ask me")]),
      message("q", "assistant", [{ type: "question-card", questionId: "q1", status: "waiting" }]),
      message("u", "user", [text("This project")]),
      message("r", "assistant", [text("Noted.")]),
    ];
    expect(keys(asked, 2, ["q1"])).toEqual(["q#0"]);
    expect(keys(asked, 2, [])).toEqual([]);
    expect(keys([...asked, message("v", "user", [text("next")])], 4, ["q1"])).toEqual([]);
  });

  it("keeps a turn the node carried on itself in one piece", () => {
    const carried = [
      message("u", "user", [text("run it")]),
      message("a", "assistant", [surface]),
      message("h", "user", [text("carry on")], { kind: "host-continuation" }),
      message("b", "assistant", [text("Done.")]),
    ];
    expect(keys(carried, 0)).toEqual(["a#0"]);
    expect(replyHeadline(carried)).toEqual({ head: "Done.", detail: "" });
  });

  it("cuts an earlier message down to the results it left", () => {
    const made = conversation[1]!;
    expect(onlyResults(made, new Set(["m1#1"])).blocks.map((block) => block.type)).toEqual([LIFTED_BLOCK, "surface"]);
    expect(onlyResults(made, new Set(["m1"]))).toBe(made);
  });

  it("splits the reply at its first sentence", () => {
    expect(replyHeadline(conversation)).toEqual({ head: "You are welcome.", detail: "Anything else?" });
    expect(replyHeadline([message("a", "user", [text("hi")])])).toBeUndefined();
  });

  it("leaves a placeholder where a card was taken, so the blocks around it keep their places", () => {
    const made = conversation[1]!;
    const trimmed = withoutLifted(made, 1, { results: new Set(["m1#1"]), stepsFrom: undefined });
    expect(trimmed.blocks.map((block) => block.type)).toEqual(["text", LIFTED_BLOCK]);
    expect(withoutLifted(made, 1, { results: new Set(), stepsFrom: undefined })).toBe(made);
  });

  it("times a step only when the node recorded both ends", () => {
    const worked = [
      message("a", "assistant", [step("done", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:02.500Z"), step("running", "2026-01-01T00:00:03.000Z"), modelNote(4000)]),
    ];
    expect(turnSteps(worked, 0).map(({ status, durationMs }) => [status, durationMs])).toEqual([["done", 2500], ["running", undefined]]);
    expect(turnElapsedMs(worked, 0)).toBe(4000);
  });

  it("keeps the model note on screen when another model had to answer", () => {
    const fallback = message("a", "assistant", [step("done"), modelNote(4000, { from: "p/m" })]);
    const types = withoutLifted(fallback, 0, { results: new Set(), stepsFrom: 0 }).blocks.map((block) => block.type);
    expect(types[0]).toBe(LIFTED_BLOCK);
    expect(types[1]).toBe("system-card");
  });
});

describe("the day headings in the drawer", () => {
  const words = { today: "Today", yesterday: "Yesterday" };
  const at = (messageId: string, createdAt: Date) => ({ messageId, createdAt: createdAt.toISOString() });

  it("stand over the first message of each day", () => {
    const now = new Date(2026, 5, 15, 12);
    const starts = dayStarts(
      [at("a", new Date(2026, 5, 1, 9)), at("b", new Date(2026, 5, 14, 9)), at("c", new Date(2026, 5, 15, 9)), at("d", new Date(2026, 5, 15, 10))],
      now,
      "en",
      words,
    );
    expect([...starts]).toEqual([["a", "Jun 1"], ["b", "Yesterday"], ["c", "Today"]]);
  });
});

describe("the line from the Orb to a card", () => {
  const orb = { left: 500, right: 760, top: 100, bottom: 360 };
  const column = { left: 0, right: 400, top: 80, bottom: 700 };

  it("ends at the middle of the card's near edge", () => {
    expect(linkTo(orb, { left: 20, right: 392, top: 120, bottom: 420 }, column, "start")).toMatchObject({ x: 400, y: 190 });
  });

  it("is not drawn when there is no room or the card is out of view", () => {
    expect(linkTo(orb, { left: 100, right: 490, top: 120, bottom: 420 }, column, "start")).toBeUndefined();
    expect(linkTo(orb, { left: 20, right: 392, top: 720, bottom: 900 }, column, "start")).toBeUndefined();
  });
});
