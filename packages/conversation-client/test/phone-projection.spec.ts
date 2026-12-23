import { describe, expect, it } from "vitest";

import type { SceneItem, WaitingItem, WorkEntry } from "@clarkcant/contracts";

import type { TimelineMessage } from "../src/api.ts";
import { ENDED_SHOWN, phoneWork } from "../src/workspace/projection/phone-model.ts";
import { shapeOf } from "../src/workspace/projection/screen-shape.ts";
import { heldBack, notShown } from "../src/workspace/projection/shown-in-full.tsx";

/** What a phone makes of the workspace: which screens are one, what stands in its list, and what it holds back. */

const work = (over: Partial<WorkEntry> & Pick<WorkEntry, "workId">): WorkEntry => ({ kind: "task", title: over.workId, state: "running", startedAt: "2026-12-23T10:00:00.000Z", ...over });
const lists = (over: Partial<Parameters<typeof phoneWork>[0]>) => phoneWork({ work: [], waiting: [], messages: [], conversationId: "conv_1", items: [], ...over });
const card = (taskId: string, outcome: string): TimelineMessage =>
  ({ messageId: `msg_${taskId}`, role: "assistant", blocks: [{ type: "task-summary-card", owner: "host", taskId, goal: `Việc ${taskId}`, outcome, updatedAt: "2026-12-23T10:05:00.000Z" }] }) as unknown as TimelineMessage;
const command = (over: object = {}): WaitingItem =>
  ({ kind: "command-approval", approvalId: "a", conversationId: "conv_1", description: "Chạy lệnh", command: "git status", operationDigest: "d", requestedAt: "2026-12-23T10:00:00.000Z", ...over }) as unknown as WaitingItem;
const task = (over: object = {}): WaitingItem =>
  ({ kind: "task-approval", approvalId: "t", taskId: "task_1", description: "Ghi tệp", effectCategory: "local-write", requestedAt: "2026-12-23T10:00:00.000Z", ...over }) as unknown as WaitingItem;

describe("which kind of screen a page is on", () => {
  it.each([
    ["a phone upright", { coarse: true, width: 390, height: 844, pageWidth: 390 }, "phone"],
    ["the same phone on its side", { coarse: true, width: 844, height: 390, pageWidth: 844 }, "phone"],
    ["a tablet either way up", { coarse: true, width: 820, height: 1180, pageWidth: 820 }, "tablet"],
    ["a tablet that shares its screen with another app", { coarse: true, width: 1180, height: 820, pageWidth: 390 }, "phone"],
    ["a narrow window on a desktop", { coarse: false, width: 1440, height: 900, pageWidth: 380 }, "desktop"],
  ] as const)("%s", (_, traits, shape) => {
    expect(shapeOf(traits)).toBe(shape);
  });
});

describe("the list of work", () => {
  it("shows a task once, as the node has it, with the card that says what it changed", () => {
    const { running, ended } = lists({ work: [work({ workId: "task_1" }), work({ workId: "task_2", state: "done", endedAt: "2026-12-23T10:06:00.000Z" })], messages: [card("task_1", "succeeded"), card("task_2", "succeeded")] });
    expect(running.map(({ id, card: has }) => [id, has?.messageId])).toEqual([["task_1", "msg_task_1"]]);
    expect(ended.map(({ id, card: has }) => [id, has?.messageId])).toEqual([["task_2", "msg_task_2"]]);
  });

  it("still shows what ended after the node has forgotten it, from its card", () => {
    expect(lists({ messages: [card("task_1", "failed"), card("task_2", "something new")] }).ended.map(({ id, state }) => [id, state])).toEqual([["task_1", "failed"], ["task_2", "interrupted"]]);
  });

  it("leaves out terminals, and no more ended work than a glance takes in", () => {
    const many = Array.from({ length: ENDED_SHOWN + 3 }, (_, index) => work({ workId: `t${String(index)}`, state: "done", endedAt: `2026-12-23T10:${String(10 + index)}:00.000Z` }));
    const { running, ended } = lists({ work: [work({ workId: "term", kind: "terminal" }), ...many] });
    expect(running).toEqual([]);
    expect(ended.map(({ id }) => id)).toEqual(many.toReversed().slice(0, ENDED_SHOWN).map(({ workId }) => workId));
  });

  it("puts the question that runs out first at the top", () => {
    const order = lists({ waiting: [command({ approvalId: "never" }), command({ approvalId: "later", expiresAt: "2026-12-23T12:00:00.000Z" }), command({ approvalId: "soon", expiresAt: "2026-12-23T11:00:00.000Z" })] });
    expect(order.waiting.map((item) => "approvalId" in item && item.approvalId)).toEqual(["soon", "later", "never"]);
  });

  it("does not show a task a second time as a thing on the canvas", () => {
    const item = (itemId: string, target: object) => ({ itemId, target }) as unknown as SceneItem;
    const { things } = lists({ work: [work({ workId: "task_1" })], items: [item("a", { kind: "task", taskId: "task_1" }), item("b", { kind: "task", taskId: "task_9" }), item("c", { kind: "note" })] });
    expect(things.map(({ itemId }) => itemId)).toEqual(["b", "c"]);
  });
});

describe("what cannot be shown in full", () => {
  it.each([
    ["a command that is all there", command(), undefined],
    ["one the node says it cut", command({ leftOut: "command" }), "command"],
    ["one that is not there", command({ command: undefined }), "command"],
    ["one as long as an older node cut it to, which did not say so", command({ command: "x".repeat(2_000) }), "command"],
    ["an agent's files, named without what goes into them", task({ leftOut: "changes" }), "changes"],
    ["a description an older node ended in the middle", task({ description: "Ghi vào các tệp…" }), "description"],
    ["a task that says all of it", task(), undefined],
    ["a package with fields nobody here reads", { kind: "install-approval", unreadFields: ["x"] } as unknown as WaitingItem, "fields"],
  ])("%s", (_, item, missing) => {
    expect(notShown(item)).toBe(missing);
  });

  it("holds a yes back on a phone and nowhere else", () => {
    expect((["phone", "tablet", "desktop"] as const).map((shape) => heldBack(shape, "changes"))).toEqual([true, false, false]);
    expect(heldBack("phone", undefined)).toBe(false);
  });
});
