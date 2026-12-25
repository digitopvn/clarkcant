import { MODEL_NOTE_VERSION } from "@clarkcant/contracts";
import { describe, expect, it } from "vitest";

import { dayStarts } from "../src/stage/day-labels.ts";
import { linkTo } from "../src/stage/stage-links.tsx";
import { LIFTED_BLOCK, newestResultRange, replyHeadline, resultsIn, turnElapsedMs, turnSteps, withoutLifted } from "../src/stage/turn-view.ts";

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

  it("holds the newest turn that made something beside the open chat", () => {
    expect(newestResultRange(conversation)).toEqual([0, 2]);
    expect(newestResultRange([message("a", "user", [text("hi")])])).toEqual([0, 0]);
  });

  it("keeps a turn the node carried on itself in one piece", () => {
    const carried = [
      message("u", "user", [text("run it")]),
      message("a", "assistant", [surface]),
      message("h", "user", [text("carry on")], { kind: "host-continuation" }),
      message("b", "assistant", [text("Done.")]),
    ];
    expect(newestResultRange(carried)).toEqual([0, 4]);
    expect(replyHeadline(carried)).toEqual({ head: "Done.", detail: "" });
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
