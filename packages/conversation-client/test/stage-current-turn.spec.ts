import { describe, expect, it } from "vitest";

import { arrivedAfter, currentTurnStart } from "../src/stage/current-turn.ts";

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
