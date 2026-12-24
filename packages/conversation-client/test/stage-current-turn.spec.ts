import { describe, expect, it } from "vitest";

import { arrivedAfter, currentTurnStart, waitingOnPerson } from "../src/stage/current-turn.ts";

const messages = ["user", "assistant", "user", "assistant", "assistant"].map((role, index) => ({ role, messageId: `m${String(index)}` }));

describe("the current turn on the stage", () => {
  it("starts at the newest message the person sent", () => {
    expect(currentTurnStart(messages, -1, false)).toBe(2);
  });

  it("keeps the turn when the node carries it on itself after an approval", () => {
    const carried = [...messages, { role: "user", messageId: "m5", hostWritten: { kind: "host-continuation" } }, { role: "assistant", messageId: "m6" }];
    expect(currentTurnStart(carried, -1, false)).toBe(2);
  });

  it("is empty while the person's message is still on its way", () => {
    expect(currentTurnStart(messages, -1, true)).toBe(messages.length);
  });

  it("keeps the row the Undo sits under", () => {
    expect(currentTurnStart(messages, 1, false)).toBe(1);
    expect(currentTurnStart(messages, 4, false)).toBe(2);
  });

  it("shows everything when the person has sent nothing", () => {
    expect(currentTurnStart([{ role: "assistant" }], -1, false)).toBe(0);
  });

  it("knows what arrived after the newest message seen", () => {
    expect(arrivedAfter(messages, "m2")).toEqual(["m3", "m4"]);
    expect(arrivedAfter(messages, undefined)).toEqual([]);
    expect(arrivedAfter(messages, "gone")).toEqual([]);
  });
});

describe("what still waits for the person", () => {
  const now = Date.parse("2026-12-24T12:00:00.000Z");
  const message = (messageId: string, ...blocks: Record<string, unknown>[]) => ({ messageId, blocks });
  const question = (over: Record<string, unknown> = {}) => ({ type: "question-card", questionId: "q1", status: "waiting", ...over });
  const approval = (over: Record<string, unknown> = {}) => ({
    type: "approval-card",
    approvalId: "a1",
    decision: "pending",
    expiresAt: "2026-12-24T13:00:00.000Z",
    ...over,
  });

  it("is a question or an approval with no answer on record", () => {
    const held = [message("m1", { type: "text" }), message("m2", question()), message("m3", approval())];
    expect([...waitingOnPerson(held, {}, now)]).toEqual(["m2", "m3"]);
  });

  it("is not one the node recorded as answered, decided, closed or past its time", () => {
    const held = [
      message("answered", question()),
      message("decided", approval()),
      message("cancelled", question({ questionId: "q2", status: "cancelled" })),
      message("expired", approval({ approvalId: "a2", expiresAt: "2026-12-24T11:00:00.000Z" })),
      message("granted", approval({ approvalId: "a3", decision: "granted" })),
    ];
    expect([...waitingOnPerson(held, { answeredQuestions: ["q1"], decidedApprovals: ["a1"] }, now)]).toEqual([]);
  });
});
