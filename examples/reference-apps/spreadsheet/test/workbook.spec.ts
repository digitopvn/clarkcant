import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { runConformance } from "../../../../packages/widget-cli/src/conformance.ts";
import { chartData, defaultChartColumn } from "../widgets/main/chart.js";
import { fillRecord, planFill, readFillRecord, undoFill } from "../widgets/main/fill.js";
import { evaluateWorkbook } from "../widgets/main/formula.js";
import { renameSheetReferences, shiftFormula } from "../widgets/main/refs.js";
import { semanticDocument } from "../widgets/main/semantic.js";
import { createSheet } from "../widgets/main/sheet.js";
import { createStore } from "../widgets/main/store.js";
import { editKey, parseEditKey, parseWorkbook, readSheetNames, serializeWorkbook, sheetNameProblem } from "../widgets/main/workbook.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const usage = createSheet([
  ["Provider", "Token in", "Token out", "Cost"],
  ["Gemini", "10", "2", ""],
  ["DeepSeek", "20", "4", ""],
  ["Total", "=SUM(B2:B3)", "=SUM(C2:C3)", "=SUM(D2:D3)"],
]);
const prices = createSheet([
  ["Provider", "In", "Out"],
  ["Gemini", "3", "10"],
  ["DeepSeek", "1", "2"],
]);
const book = () => [
  { name: "December", sheet: createSheet(usage.rawRows()) },
  { name: "Giá", sheet: prices },
];

describe("a formula that reads another sheet", () => {
  it("reads cells and ranges by the sheet's name, in any case, and rounds", () => {
    const sheets = book();
    sheets[0]!.sheet.set(1, 3, "=ROUND((B2*Giá!B2+C2*giá!C2)/7, 2)");
    sheets[0]!.sheet.set(2, 3, "=SUM(Giá!B2:C3)");
    const result = evaluateWorkbook(sheets);
    expect(result.get(0, 1, 3)).toBeCloseTo(7.14, 5);
    expect(result.get(0, 2, 3)).toBe(16);
  });

  it("answers #REF! for a sheet that does not exist and #CIRC! for a cycle across sheets", () => {
    const sheets = book();
    sheets[0]!.sheet.set(1, 3, "=Nowhere!B2");
    sheets[0]!.sheet.set(2, 3, "=Giá!D2");
    sheets[1]!.sheet.set(1, 3, "=December!D3");
    const result = evaluateWorkbook(sheets);
    expect(result.get(0, 1, 3)).toMatchObject({ error: "#REF!" });
    expect(result.get(0, 2, 3)).toMatchObject({ error: "#CIRC!" });
    sheets[1]!.sheet.set(1, 3, "");
  });

  it("follows a renamed sheet and leaves other references as written", () => {
    expect(renameSheetReferences("=Giá!B2+B2+'My prices'!A1", "giá", "Unit price")).toBe("='Unit price'!B2+B2+'My prices'!A1");
  });
});

describe("filling cells for Clark", () => {
  it("moves one formula down a column, holding $ references", () => {
    expect(shiftFormula("=B2*Giá!$B$2+C$1", 2, 0)).toBe("=B4*Giá!$B$2+C$1");
    expect(shiftFormula("=A1", 0, -1)).toBeUndefined();
    const plan = planFill({ range: "D", formula: "=ROUND(B2*2,0)" }, usage.used());
    expect(plan.ok && plan.range).toBe("D2:D4");
    expect(plan.ok && plan.cells!.map((cell: { value: string }) => cell.value)).toEqual(["=ROUND(B2*2,0)", "=ROUND(B3*2,0)", "=ROUND(B4*2,0)"]);
  });

  it("refuses a request it cannot carry out whole", () => {
    expect(planFill({ range: "D2:D3" }, usage.used())).toMatchObject({ ok: false, reason: "one-of" });
    expect(planFill({ range: "D2:D3", values: ["1"] }, usage.used())).toMatchObject({ ok: false, reason: "count", count: 2 });
    expect(planFill({ range: "D2:D3", formula: "=(" }, usage.used())).toMatchObject({ ok: false, reason: "formula" });
    expect(planFill({ range: "A1:Z100", formula: "=1" }, usage.used())).toMatchObject({ ok: false, reason: "too-many" });
    expect(planFill({ range: "D", formula: "=1" }, { rows: 1, columns: 4 })).toMatchObject({ ok: false, reason: "no-rows" });
  });

  it("undoes only the cells the person has not changed since", () => {
    const sheet = createSheet([["a", "old"]]);
    const cells = [
      { row: 0, column: 1, value: "new" },
      { row: 1, column: 1, value: "added" },
    ];
    const record = readFillRecord(fillRecord(0, false, cells, sheet.raw));
    for (const cell of cells) sheet.set(cell.row, cell.column, cell.value);
    sheet.set(1, 1, "mine");
    const undo = undoFill(record!, sheet.raw);
    expect(undo.changes).toEqual([{ row: 0, column: 1, value: "old" }]);
    expect(undo.changed).toBe(1);
    expect(readFillRecord({ sheet: 0, cells: {} })).toBeUndefined();
  });
});

describe("the chart read from a sheet", () => {
  it("draws one bar per row under the header and leaves the total row out", () => {
    const sheets = book();
    sheets[0]!.sheet.set(1, 3, "30");
    sheets[0]!.sheet.set(2, 3, "10");
    const result = evaluateWorkbook(sheets);
    const value = (row: number, column: number) => result.get(0, row, column);
    const sheet = sheets[0]!.sheet;
    expect(defaultChartColumn(sheet, value)).toBe(3);
    const data = chartData(sheet, value, 3);
    expect(data.items.map((item) => [item.label, item.value])).toEqual([
      ["Gemini", 30],
      ["DeepSeek", 10],
    ]);
    expect(data).toMatchObject({ title: "Cost", column: "D", totals: 1, largest: 30 });
  });
});

describe("saving several sheets", () => {
  it("keeps names, raw text and formulas through one file", () => {
    const read = parseWorkbook(serializeWorkbook(book()));
    expect(read.map((entry: { name: string }) => entry.name)).toEqual(["December", "Giá"]);
    expect(read[0]!.sheet.raw(3, 1)).toBe("=SUM(B2:B3)");
    expect(() => parseWorkbook("{}")).toThrow();
    expect(parseEditKey(editKey(2, "B3"))).toEqual({ sheet: 2, cell: "B3" });
    expect(parseEditKey(editKey(0, "B3"))).toEqual({ sheet: 0, cell: "B3" });
    expect(sheetNameProblem("giá", ["Giá"])).toBe("taken");
    expect(sheetNameProblem("a!b", [])).toBe("characters");
    expect(readSheetNames(undefined, () => "Sheet 1")).toEqual(["Sheet 1"]);
  });

  it("writes a workbook checkpoint and reads every sheet back", async () => {
    const files = new Map<string, Uint8Array>();
    let next = 0;
    const artifacts = {
      create: () => {
        const ref = { id: `art_${String((next += 1))}` };
        files.set(ref.id, new Uint8Array());
        return Promise.resolve(ref);
      },
      write: (ref: { id: string }, chunk: Uint8Array) => {
        files.set(ref.id, new Uint8Array([...files.get(ref.id)!, ...chunk]));
        return Promise.resolve(ref);
      },
      finalize: (ref: { id: string }) => Promise.resolve(ref),
      read: (ref: { id: string }, range: { offset: number; length: number }) => {
        const bytes = files.get(ref.id)!.slice(range.offset, range.offset + range.length);
        return Promise.resolve({ bytes, eof: range.offset + bytes.byteLength >= files.get(ref.id)!.byteLength });
      },
      discard: (ref: { id: string }) => {
        files.delete(ref.id);
        return Promise.resolve();
      },
    };
    let held: Record<string, unknown> = {};
    let revision = 0;
    const state = {
      get: () => held,
      revision: () => revision,
      update: (_expected: number, patch: Record<string, unknown>) => {
        held = { ...held, ...patch };
        revision += 1;
        return Promise.resolve();
      },
    };
    const sheets = book();
    const store = createStore({ state, artifacts, snapshot: () => ({ workbook: sheets }) });
    await store.load();
    await store.persist({ sheetNames: ["December", "Giá"] });
    store.checkpointNow();
    await store.settled();
    expect(held).toMatchObject({ sourceFormat: "workbook", sourceKind: "checkpoint" });

    const reloaded = createStore({ state, artifacts, snapshot: () => [] });
    const loaded = await reloaded.load();
    expect(loaded.sheet.raw(1, 0)).toBe("Gemini");
    expect(loaded.others).toHaveLength(1);
    expect(loaded.others[0]!.raw(1, 1)).toBe("3");
  });
});

describe("what Clark is told about the sheets", () => {
  it("names the headers, the sheets and a fill still waiting", () => {
    const doc = semanticDocument({
      title: "Costs",
      locale: "en",
      size: usage.used(),
      selection: { top: 0, left: 0, bottom: 0, right: 0 },
      active: { row: 0, column: 0 },
      raw: usage.raw,
      value: () => null,
      formats: [],
      truncated: false,
      cycles: [],
      sheetName: "December",
      sheets: [
        { name: "December", rows: 4, columns: 4, headers: ["Provider"] },
        { name: "Giá", rows: 3, columns: 3, headers: ["Provider", "In", "Out"] },
      ],
      pendingFill: "2 cells on December wait for Keep or Undo",
    });
    expect(doc.values).toMatchObject({ headers: ["Provider", "Token in", "Token out", "Cost"], sheet: "December" });
    expect(doc.values.sheets).toEqual(["December (4×4): Provider", "Giá (3×3): Provider | In | Out"]);
    expect(doc.values.pendingFill).toContain("Keep or Undo");
  });
});

describe("the spreadsheet package", () => {
  it("passes the conformance suite with its offered fill and chart actions", () => {
    const result = runConformance(ROOT);
    expect(result.checks.filter((check) => check.status === "fail")).toEqual([]);
    const definition = JSON.parse(readFileSync(new URL("../widgets/main/widget.json", import.meta.url), "utf8")) as {
      offeredActions: { name: string }[];
    };
    expect(definition.offeredActions.map((action) => action.name)).toEqual(["format", "fill", "chart"]);
  });
});
