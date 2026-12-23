import { describe, expect, it, vi } from "vitest";

import type { AppIntent, SavedToolFieldPreview, SavedToolInputPreview, SavedToolPreview, SavedToolSummary } from "@clarkcant/contracts";

import { runAppIntent, type AppIntentHost } from "../src/app-intents.ts";
import { standInName } from "../src/saved-tools/saved-tool-text.ts";
import { fitOf } from "../src/saved-tools/tool-data-request.ts";
import { toolsToShow } from "../src/saved-tools/tools-to-show.ts";

/** What the page does with a person's saved tools before anything is drawn. How it looks is for the browser journeys. */

const tool = (toolId: string, name: string, extra: Partial<SavedToolSummary> = {}): SavedToolSummary => ({
  toolId, name, version: 1, state: "ready", hasSample: false, createdAt: "2026-12-01T09:00:00.000Z", updatedAt: "2026-12-01T09:00:00.000Z", ...extra,
} as SavedToolSummary);
const survey = tool("t1", "Khảo sát hiện trường");
const store = tool("t2", "Khảo sát kho", { description: "Đếm hàng theo kệ" });
const trip = tool("t3", "Chuyến đi", { variantOf: { toolId: "t9", name: "Khảo sát mẫu" } });
const tools = [survey, store, trip];
type Offer = { id: string; version: string; name: string };

describe("which saved tools the list shows", () => {
  it("finds a tool by any words of its name, its description or the tool it came from, with or without accents", () => {
    expect(toolsToShow(tools, "", undefined)).toEqual(tools);
    expect(toolsToShow(tools, "  kho KHAO ", undefined)).toEqual([store]);
    expect(toolsToShow(tools, "đếm", undefined)).toEqual([store]);
    expect(toolsToShow(tools, "dem", undefined)).toEqual([store]);
    expect(toolsToShow(tools, "khảo sát", undefined)).toEqual(tools);
    expect(toolsToShow(tools, "hoá đơn", undefined)).toEqual([]);
  });

  it("shows only the tools a question is about, and all of them again as soon as something is typed", () => {
    const choice = { asked: "khảo sát", tools: [{ savedToolId: "t1", name: survey.name }, { savedToolId: "t2", name: store.name }] };
    expect(toolsToShow(tools, "", choice)).toEqual([survey, store]);
    expect(toolsToShow(tools, "chuyến", choice)).toEqual([trip]);
    // One of them was deleted after the question was asked.
    expect(toolsToShow([store, trip], "", choice)).toEqual([store]);
  });
});

describe("the name of a part offered in place of one that is gone", () => {
  it("is the widget library's, with the version only where two offers share it, and the id of a part the library does not know", () => {
    const [bar, line, newerLine, other] = ["canvas.bar@1", "canvas.line@1", "canvas.line@1", "acme.gauge@1"]
      .map((id, index) => ({ id, version: index === 2 ? "2.0.0" : "1.0.0", name: id })) as [Offer, Offer, Offer, Offer];
    const offered = [bar, line, newerLine, other];
    expect(offered.map((part) => standInName(part, offered))).toEqual(["Biểu đồ cột", "Biểu đồ đường 1.0.0", "Biểu đồ đường 2.0.0", "acme.gauge@1"]);
  });
});

describe("carrying out a request about saved tools", () => {
  const run = async (intent: AppIntent) => {
    const openSavedTools = vi.fn();
    const saveAsTool = vi.fn();
    const answer = await runAppIntent({ kind: "intent", intent, requiresConfirmation: false, readBack: "x" }, { openSavedTools, saveAsTool } as unknown as AppIntentHost);
    return { answer, opened: openSavedTools.mock.calls, saved: saveAsTool.mock.calls };
  };

  it("opens the list, the one tool, or the question, exactly as the node decided", async () => {
    const choice = { asked: "khảo sát", tools: [{ savedToolId: "t1", name: "A" }, { savedToolId: "t2", name: "B" }] };
    expect((await run({ kind: "tools.open" })).opened).toEqual([[undefined]]);
    expect((await run({ kind: "tools.open", savedToolId: "t1" })).opened).toEqual([[{ toolId: "t1" }]]);
    expect((await run({ kind: "tools.open", savedToolChoice: choice })).opened).toEqual([[{ choice }]]);
  });

  it("saves the mini-app a press was made under, and the newest one when none is named", async () => {
    expect((await run({ kind: "tools.save", savedToolSource: "inst_1" })).saved).toEqual([["inst_1"]]);
    expect((await run({ kind: "tools.save" })).saved).toEqual([[undefined]]);
  });
});

describe("what fits and what does not", () => {
  const field = (key: string, extra: Partial<SavedToolFieldPreview>): SavedToolFieldPreview => ({
    key, label: key.toUpperCase(), type: "text", required: true, column: key, why: "same-name", choice: { column: key }, issues: [], examples: [], ...extra,
  });
  const input = (inputId: string, fields: SavedToolFieldPreview[], leftOut = false): SavedToolInputPreview => ({
    inputId, label: inputId, parts: [], sourceId: leftOut ? null : "file", leftOut, fields, rowCount: 1, blankRows: 0, skipBlank: false, overLimit: 0, ready: false,
  });

  it("counts the places with data that fits, names the ones that wait, and leaves out parts that are not used", () => {
    const preview = {
      inputs: [
        input("one", [
          field("a", {}),
          field("b", { issues: [{ code: "unit-conflict", choice: true, detail: {} }] }),
          field("c", { column: null, required: false, why: "none", choice: { column: null } }),
        ]),
        input("two", [field("d", { column: null, issues: [{ code: "missing", choice: false, detail: {} }] })], true),
      ],
    } as unknown as SavedToolPreview;
    expect(fitOf(preview)).toEqual({ fits: 1, total: 3, open: [{ inputId: "one", key: "b", label: "B" }] });
  });
});
