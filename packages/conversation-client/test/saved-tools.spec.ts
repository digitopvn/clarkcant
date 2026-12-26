import { assert, describe, expect, it, vi } from "vitest";

import { type AppIntent, type SavedToolFieldPreview, type SavedToolInputPreview, type SavedToolPreview, type SavedToolRecipe, type SavedToolSummary, writeAmount } from "@clarkcant/contracts";

import { runAppIntent, type AppIntentHost } from "../src/app-intents.ts";
import { CATALOGS } from "../src/i18n/messages.ts";
import { standInName } from "../src/saved-tools/saved-tool-text.ts";
import { moveWordEdits } from "../src/saved-tools/move-word-edits.ts";
import { NO_CHOICES, choicesForSources, dataBlockers, fitOf, openQuestions, readRate, reasonTexts, toolDataRequest, withField, withInput, withShownTable } from "../src/saved-tools/tool-data-request.ts";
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
    expect(offered.map((part) => standInName(part, offered, "vi"))).toEqual(["Biểu đồ cột", "Biểu đồ đường 1.0.0", "Biểu đồ đường 2.0.0", "acme.gauge@1"]);
    expect(offered.map((part) => standInName(part, offered, "en"))).toEqual(["Bar chart", "Line chart 1.0.0", "Line chart 2.0.0", "acme.gauge@1"]);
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

  it("saves the mini-app the node named, and leaves the choice to the page when it named none", async () => {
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

describe("data that stops a tool although there is nothing to choose", () => {
  const input = (extra: Partial<SavedToolInputPreview>): SavedToolInputPreview => ({
    inputId: "one", label: "Orders", parts: [], sourceId: "file", leftOut: false, fields: [], rowCount: 400, blankRows: 0, skipBlank: false, overLimit: 0, ready: false, ...extra,
  });
  const preview = (inputs: SavedToolInputPreview[], problem?: string): SavedToolPreview => ({
    inputs,
    sources: [{ sourceId: "file", name: "Data 1", rowCount: 400, columns: [], ...(problem === undefined ? {} : { problem }) }],
  } as unknown as SavedToolPreview);

  it("says how many rows to take out, without counting it as a choice", () => {
    const over = preview([input({ overLimit: 100 })]);
    expect(openQuestions(over)).toBe(0);
    expect(dataBlockers(over)).toEqual([{ kind: "over-limit", inputId: "one", label: "Orders", max: 300, extra: 100 }]);
    // Blank rows that are being left out are not among those the tool would show.
    expect(dataBlockers(preview([input({ overLimit: 80, blankRows: 20, skipBlank: true })]))).toEqual([expect.objectContaining({ max: 300, extra: 80 })]);
  });

  it("asks for rows when there are none, and for the data to be fixed when it could not be read", () => {
    const headerOnly = preview([input({ rowCount: 0 })], "empty");
    expect(openQuestions(headerOnly)).toBe(0);
    expect(dataBlockers(headerOnly)).toEqual([{ kind: "unreadable", inputId: "one", label: "Orders" }]);
    expect(dataBlockers(preview([input({ rowCount: 3, blankRows: 3, skipBlank: true })]))).toEqual([{ kind: "no-rows", inputId: "one", label: "Orders" }]);
  });

  it("still counts what really is a choice", () => {
    const unchosen = preview([input({ sourceId: null, rowCount: 0 })]);
    expect(openQuestions(unchosen)).toBe(1);
    expect(dataBlockers(unchosen)).toEqual([]);
    expect(dataBlockers(preview([input({ ready: true, rowCount: 3 })]))).toEqual([]);
  });
});

describe("why a tool cannot open although every column fits", () => {
  it("is said in the person's language about the part they know by name, never in the node's own words", () => {
    const reasons: NonNullable<SavedToolPreview["reasons"]> = [
      { kind: "mixed-units", what: "Thành tiền", units: ["EUR", "VND"] },
      { kind: "same-name", what: "Kho", value: "q1" },
      { kind: "cannot-show", what: "Bản đồ" },
      { kind: "cannot-show" },
    ];
    const said = (locale: "vi" | "en") => reasonTexts({ reasons }, (key) => CATALOGS[locale][key]);
    expect(said("vi")).toEqual([
      expect.stringContaining("“Thành tiền” sẽ tính chung EUR với VND"),
      expect.stringContaining("“Kho” có hai dòng cùng tên “q1”"),
      expect.stringContaining("“Bản đồ” không hiện được dữ liệu này"),
    ]);
    expect(said("en")[0]).toContain("“Thành tiền” would count EUR and VND together");
    expect([...said("vi"), ...said("en")].join(" ")).not.toMatch(/[{}]/u);
    // A computer that has not been updated gives no reasons. The line above the list still says that nothing was opened.
    expect(reasonTexts({}, (key) => CATALOGS.vi[key])).toEqual([]);
  });
});

describe("what is asked of the node about several tables", () => {
  const sources = ["a", "b"].map((sourceId) => ({ sourceId, name: `${sourceId}.csv`, text: "x\n1" }));
  const shown = { inputId: "one", sourceId: "b" };

  it("sends a column the person chose, with the table it was chosen from", () => {
    const editing = withShownTable(NO_CHOICES, shown);
    assert.isDefined(editing);
    const chosen = withField(editing, "one", "fee", { column: "x" });
    expect(toolDataRequest(1, sources, chosen).bindings).toEqual([{ inputId: "one", sourceId: "b", fields: { fee: { column: "x" } } }]);
    expect(withShownTable(chosen, shown)).toBe(chosen);
  });

  it("offers no field or blank-row edits from an earlier table after switching or leaving it out", () => {
    const switched = withInput(NO_CHOICES, "one", { sourceId: "a" });
    expect(withShownTable(switched, shown)).toBeUndefined();
    expect(withShownTable(withInput(switched, "one", { sourceId: null }), shown)).toBeUndefined();
    expect(withShownTable(NO_CHOICES, { inputId: "one", sourceId: null })).toBeUndefined();
    expect(toolDataRequest(1, sources, switched).bindings).toEqual([{ inputId: "one", sourceId: "a" }]);
  });

  it("forgets a table that was taken away", () => {
    const chosen = withInput(NO_CHOICES, "one", { sourceId: "b" });
    expect(toolDataRequest(1, sources.slice(0, 1), chosen).bindings).toEqual([{ inputId: "one", sourceId: "a" }]);
    expect(toolDataRequest(1, [...sources.slice(0, 1), { sourceId: "c", name: "c.csv", text: "x\n1" }], chosen).bindings).toBeUndefined();
  });

  it("never applies a removed table's exchange rate or missing-row choice to the last table left", () => {
    const chosen = withField(withInput(NO_CHOICES, "one", { sourceId: "b", skipBlank: true }), "one", "fee", { column: "x", convert: { how: "rate", rate: 27000 } });
    const remaining = sources.slice(0, 1);
    expect(choicesForSources(chosen, sources, remaining).inputs).toEqual({});
    // An edit on the old mapping can still arrive while its replacement is being read.
    expect(toolDataRequest(1, remaining, chosen).bindings).toEqual([{ inputId: "one", sourceId: "a" }]);
  });

  it("asks again how to read changed values even when the file and columns have the same names", () => {
    const first = [...sources.slice(0, 1), { sourceId: "b", name: "fees.csv", text: "Amount,Day\n€12,03/04/2027\n,04/05/2027" }];
    const next = [...sources.slice(0, 1), { sourceId: "b", name: "fees.csv", text: "Amount,Day\n$12,03/04/2027\n,04/05/2027" }];
    const chosen = withInput(withInput(NO_CHOICES, "other", { sourceId: "a", skipBlank: true }), "one", {
      sourceId: "b", skipBlank: true, fields: {
        fee: { column: "Amount", convert: { how: "rate", rate: 27000 }, unit: { kind: "currency", code: "EUR" }, decimal: "comma" },
        day: { column: "Day", dateOrder: "day-first" },
      },
    });
    const edited = { ...chosen, words: { "/title": "This week" } };
    const kept = choicesForSources(edited, first, next);
    expect(toolDataRequest(1, next, kept)).toEqual({
      version: 1, sources: next, words: [{ path: "/title", text: "This week" }],
      bindings: [
        { inputId: "other", sourceId: "a", skipBlank: true },
        { inputId: "one", sourceId: "b", fields: { fee: { column: "Amount" }, day: { column: "Day" } } },
      ],
    });
    expect(choicesForSources(edited, first, first.map((source) => ({ ...source })))).toBe(edited);
  });
});

describe("a rate a person writes", () => {
  it("is read the way their language writes numbers, and is no rate when it is nothing, negative or not a number", () => {
    expect(["27.500", "27500", "1,08", "1.08", "27.500,5"].map((text) => readRate(text, "vi"))).toEqual([27500, 27500, 1.08, 1.08, 27500.5]);
    expect(readRate(writeAmount(1e-9, "vi"), "vi")).toBe(1e-9);
    expect(["27,500", "0.9", "0,9"].map((text) => readRate(text, "en"))).toEqual([27500, 0.9, 0.9]);
    expect(["", " ", "0", "-3", "nhiều", "1.2.3"].map((text) => readRate(text, "vi"))).toEqual(Array(6).fill(undefined));
  });
});

describe("words typed while somebody else changed the tool", () => {
  const recipe = (sections: { sectionId: string; props: object }[], inputs: { inputId: string; fields: { key: string; label: string }[] }[] = []) => ({ title: "T", composition: { sections }, inputs, actions: [] }) as unknown as SavedToolRecipe;
  const [map, table, bar] = ["map", "table", "bar"].map((sectionId) => ({ sectionId, props: { title: sectionId, columns: [{ key: "a", label: "A" }, { key: "b", label: "B" }] } })) as [never, never, never];

  it("stay on the part and the column they were typed for, and go with a part that was taken out", () => {
    const typed = { "/title": "Name", "/composition/sections/2/props/title": "By day", "/composition/sections/1/props/columns/1/label": "Cost", "/composition/sections/0/props/title": "Places" };
    expect(moveWordEdits(typed, recipe([map, table, bar]), recipe([table, bar]))).toEqual({
      "/title": "Name", "/composition/sections/1/props/title": "By day", "/composition/sections/0/props/columns/1/label": "Cost",
    });
    const one = { inputId: "data-1", fields: [{ key: "x", label: "X" }] };
    const two = { inputId: "data-2", fields: [{ key: "y", label: "Y" }, { key: "z", label: "Z" }] };
    expect(moveWordEdits({ "/inputs/1/fields/1/label": "Fee" }, recipe([], [one, two]), recipe([], [{ ...two, fields: two.fields.slice(1) }]))).toEqual({ "/inputs/0/fields/0/label": "Fee" });
  });
});
