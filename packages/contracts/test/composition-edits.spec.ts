import { describe, expect, it } from "vitest";

import {
  type CompositionDataSpec,
  type CompositionDocument,
  type CompositionEdit,
  type CompositionEditContext,
  type CompositionExpression,
  MAX_COMPOSITION_DOCUMENT_BYTES,
  MAX_COMPOSITION_HISTORY,
  MAX_TABLE_ROWS,
  applyCompositionEdit,
  applyCompositionOperation,
  checkCompositionDataSpec,
  checkTransform,
  currentDataSpec,
  deriveTables,
  formatAmount,
  openCompositionDocument,
  partRowsProblems,
  partText,
  previewCompositionEdit,
  projectPart,
  questionsFor,
  readAmount,
  readableColumns,
  rowLabel,
  startCompositionDocument,
  writeAmount,
} from "../src/index.ts";
import { FILM, FILM_ROWS, SHORTEN, editContext } from "./composition-data-fixtures.ts";

function start(spec: CompositionDataSpec = FILM, rows = FILM_ROWS): CompositionDocument {
  const opened = startCompositionDocument(spec, rows);
  if (!opened.ok) throw new Error(opened.problems.join("; "));
  return opened.document;
}
function edit(document: CompositionDocument, change: CompositionEdit, context: CompositionEditContext = editContext(FILM)): CompositionDocument {
  const outcome = applyCompositionEdit(document, change, context);
  if (!outcome.ok) throw new Error(outcome.problem);
  return outcome.document;
}
const table = (document: CompositionDocument, key: string, spec = FILM) => {
  const found = deriveTables(currentDataSpec(spec, document), document.tables).find((entry) => entry.key === key);
  if (found === undefined) throw new Error(`no table ${key}`);
  return found;
};
const cells = (document: CompositionDocument, key: string, field: string) => table(document, key).rows.map((row) => row.cells[field]);

describe("a track of rows with a start and a length", () => {
  it("lays rows end to end and works out what depends on their lengths", () => {
    const document = start();
    expect(cells(document, "scenes", "start")).toEqual([0, 4, 14]);
    expect(cells(document, "scenes", "cost")).toEqual([4000, 20_000, 9000]);
    expect(table(document, "scenes").totals.map((total) => total.value)).toEqual([20, 33_000]);
    expect(table(document, "audio").rows.flatMap((row) => row.stale)).toEqual([]);
  });

  it("changes a length, moves what comes after it, recalculates the cost and marks the audio that depended on it", () => {
    const document = edit(start(), { kind: "move", table: "scenes", row: "s1", duration: 6 });
    expect(cells(document, "scenes", "start")).toEqual([0, 6, 16]);
    expect(cells(document, "scenes", "cost")).toEqual([6000, 20_000, 9000]);
    const stale = Object.fromEntries(table(document, "audio").rows.map((row) => [row.id, row.stale]));
    expect(stale.a1).toEqual([{ relation: "scenes.scene", label: "Lời đọc không còn khớp cảnh", table: "scenes", row: "s1", since: "2026-12-23T08:00:00.000Z", gone: false, changes: [{ field: "length", was: 4, now: 6 }] }]);
    expect(stale.a2?.[0]?.changes).toEqual([{ field: "start", was: 4, now: 6 }]);
    expect(stale.a3).toEqual([]);
  });

  it("keeps the first moment a row went out of step and clears it when the change is undone or said to match", () => {
    let document = edit(start(), { kind: "move", table: "scenes", row: "s1", duration: 6 });
    document = edit(document, { kind: "move", table: "scenes", row: "s1", duration: 8 }, editContext(FILM, { at: "2026-12-23T09:00:00.000Z" }));
    expect(table(document, "audio").rows[0]?.stale[0]?.since).toBe("2026-12-23T08:00:00.000Z");
    const matched = edit(document, { kind: "sync", table: "audio", row: "a1" });
    expect(table(matched, "audio").rows.map((row) => row.stale.length)).toEqual([0, 1, 0]);
    let undone = document;
    for (let step = 0; step < 2; step += 1) {
      const outcome = applyCompositionOperation(undone, "data.undo", {}, editContext(FILM));
      if (!outcome.ok) throw new Error(outcome.problem);
      undone = outcome.document;
    }
    expect(undone.tables).toEqual(start().tables);
  });

  it("drops a scene among the others by where its middle lands", () => {
    const document = edit(start(), { kind: "move", table: "scenes", row: "s3", start: 1 });
    expect(cells(document, "scenes", "title")).toEqual(["Mở đầu", "Kết", "Chợ sớm"]);
    expect(cells(document, "scenes", "start")).toEqual([0, 4, 10]);
    expect(cells(edit(start(), { kind: "place", table: "scenes", row: "s1", before: null }), "scenes", "title")).toEqual(["Chợ sớm", "Kết", "Mở đầu"]);
  });

  it("moves later rows out of the way on a track that pushes, and leaves them on one that does not", () => {
    const pushing: CompositionDataSpec = { tables: [{ ...FILM.tables[1]!, follows: undefined, roles: { label: "title", interval: { start: "start", duration: "length", arrange: "push" } } }] };
    const rows = { audio: [{ id: "a", title: "A", start: 0, length: 5 }, { id: "b", title: "B", start: 5, length: 5 }, { id: "c", title: "C", start: 20, length: 5 }] };
    const pushed = edit(start(pushing, rows), { kind: "move", table: "audio", row: "a", duration: 8 }, editContext(pushing));
    expect(table(pushed, "audio", pushing).rows.map((row) => row.cells.start)).toEqual([0, 8, 20]);
    const free = edit(start(), { kind: "move", table: "audio", row: "a1", duration: 9 });
    expect(cells(free, "audio", "start")).toEqual([0, 4, 0]);
  });

  it("refuses a length below its least, a start nobody types and a calculated cost", () => {
    const refused = (change: CompositionEdit) => {
      const outcome = applyCompositionEdit(start(), change, editContext(FILM));
      return outcome.ok ? "" : outcome.problem;
    };
    expect(refused({ kind: "move", table: "scenes", row: "s1", duration: 0.1 })).toBe('"Dài" cannot be less than 0.5');
    expect(refused({ kind: "set", table: "scenes", row: "s1", cells: { start: 3 } })).toContain("follows from the order");
    expect(refused({ kind: "set", table: "scenes", row: "s1", cells: { cost: 3 } })).toContain("is calculated");
    expect(refused({ kind: "set", table: "scenes", row: "s1", cells: { price: 3 } })).toContain("its fields are id, title, start, length, rate, cost");
    expect(refused({ kind: "set", table: "scenes", row: "s1", cells: { id: "x" } })).toContain("so it stays");
  });
});

describe("transformations a person names", () => {
  it("shows every row that would change with its values before and after, and changes nothing until it is applied", () => {
    const document = start();
    const preview = previewCompositionEdit(document, SHORTEN, editContext(FILM));
    if (!preview.ok) throw new Error(preview.problem);
    const scenes = preview.preview.rows.filter((row) => row.table === "scenes");
    expect(scenes.map((row) => [row.name, row.cells.find((cell) => cell.field === "length")])).toEqual([
      ["Mở đầu", { field: "length", before: 4, after: 3.6, follows: false }],
      ["Chợ sớm", { field: "length", before: 10, after: 9, follows: false }],
      ["Kết", { field: "length", before: 6, after: 5.4, follows: false }],
    ]);
    expect(scenes[1]?.cells.find((cell) => cell.field === "cost")).toEqual({ field: "cost", before: 20_000, after: 18_000, follows: true });
    expect(preview.preview.rows.filter((row) => row.table === "audio").map((row) => row.stale)).toEqual([["Lời đọc không còn khớp cảnh"], ["Lời đọc không còn khớp cảnh"]]);
    expect(preview.preview.totals).toContainEqual({ table: "scenes", label: "Tổng chi phí", unit: "đ", before: 33_000, after: 29_700 });

    const proposed = applyCompositionOperation(document, "data.propose", { edit: SHORTEN }, editContext(FILM, { by: "agent" }));
    if (!proposed.ok) throw new Error(proposed.problem);
    expect(proposed.document.tables).toEqual(document.tables);
    const applied = applyCompositionOperation(proposed.document, "data.apply", {}, editContext(FILM));
    if (!applied.ok) throw new Error(applied.problem);
    expect(cells(applied.document, "scenes", "length")).toEqual([3.6, 9, 5.4]);
    expect(applied.document.pending).toBeUndefined();
    expect(applied.document.past.map((step) => step.by)).toEqual(["agent"]);
  });

  it("is saved under its name, run again by that name and undone in one step", () => {
    let document = edit(start(), { ...SHORTEN, save: true });
    document = edit(document, { kind: "transform", name: "Rút ngắn mỗi cảnh 10%" });
    expect(cells(document, "scenes", "length")).toEqual([3.24, 8.1, 4.86]);
    const undone = applyCompositionOperation(document, "data.undo", {}, editContext(FILM));
    if (!undone.ok) throw new Error(undone.problem);
    expect(cells(undone.document, "scenes", "length")).toEqual([3.6, 9, 5.4]);
    expect(currentDataSpec(FILM, undone.document).transforms?.map((entry) => entry.name)).toEqual(["Rút ngắn mỗi cảnh 10%"]);
  });

  it("refuses one that names unknown fields, writes a calculated column, gives text for a number or changes no row", () => {
    const transform = SHORTEN.transform!;
    expect(checkTransform(FILM, { ...transform, set: [{ field: "duration", to: 1 }] }).join()).toContain("its fields are id, title, start, length, rate, cost");
    expect(checkTransform(FILM, { ...transform, set: [{ field: "cost", to: 1 }] }).join()).toContain("change what it is calculated from");
    expect(checkTransform(FILM, { ...transform, set: [{ field: "length", to: "length * 0.9" }] }).join()).toContain("a formula is written as an operation, not as text");
    expect(checkTransform(FILM, { ...transform, where: { field: "title" } }).join()).toContain("has to be a condition");
    const nothing = applyCompositionEdit(start(), { kind: "transform", transform: { ...transform, where: { op: "greater", args: [{ field: "length" }, 1000] } } }, editContext(FILM));
    expect(nothing).toMatchObject({ ok: false, problem: "“Rút ngắn mỗi cảnh 10%” changes no row" });
  });

  it("changes no row at all when one of them would end up outside what its column allows", () => {
    const document = start();
    const outcome = applyCompositionEdit(document, { kind: "transform", transform: { name: "Trừ 5 giây", table: "scenes", set: [{ field: "length", to: { op: "subtract", args: [{ field: "length" }, 5] } }] } }, editContext(FILM));
    expect(outcome).toEqual({ ok: false, problem: '“Trừ 5 giây” cannot run: for “Mở đầu”, "Dài" cannot be less than 0.5' });
    expect(cells(document, "scenes", "length")).toEqual([4, 10, 6]);
  });
});

describe("what a specification may not be", () => {
  const with_ = (change: (spec: CompositionDataSpec) => void) => {
    const spec = structuredClone(FILM);
    change(spec);
    return checkCompositionDataSpec(spec);
  };

  it("refuses calculations, tables and rows that go round in a circle", () => {
    expect(with_((spec) => { spec.tables[0]!.columns[4]!.calculate = { op: "divide", args: [{ field: "cost" }, { field: "length" }] }; })).toEqual([
      "these calculations go round in a circle: scenes.rate → scenes.cost → scenes.rate",
    ]);
    expect(with_((spec) => {
      spec.tables[0]!.columns.push({ key: "voice", label: "Lời", type: "text" });
      spec.tables[0]!.follows = [{ table: "audio", by: "voice", fields: ["length"], label: "x" }];
    })).toEqual(["these tables follow each other in a circle: scenes → audio → scenes"]);
    const self: CompositionDataSpec = { tables: [{ key: "tasks", label: "Việc", origin: "user", rowId: "id", columns: [{ key: "id", label: "Mã", type: "text" }, { key: "after", label: "Sau", type: "text" }, { key: "days", label: "Ngày", type: "number" }], follows: [{ table: "tasks", by: "after", fields: ["days"], label: "Lệch lịch" }] }] };
    expect(startCompositionDocument(self, { tasks: [{ id: "a", after: "b", days: 1 }, { id: "b", after: "a", days: 2 }] })).toMatchObject({ ok: false, problems: ['rows of "tasks" would follow each other in a circle, starting at "a"'] });
    const straight = start(self, { tasks: [{ id: "a", after: null, days: 1 }, { id: "b", after: "a", days: 2 }] });
    expect(applyCompositionEdit(straight, { kind: "set", table: "tasks", row: "a", cells: { after: "b" } }, editContext(self))).toMatchObject({ ok: false });
  });

  it("refuses unknown names, wrong kinds and unknown keys together, with what is available", () => {
    const problems = with_((spec) => {
      spec.tables[0]!.roles = { label: "name", interval: { start: "title", duration: "length", arrange: "packed" } };
      spec.tables[1]!.follows = [{ table: "shots", by: "scene", fields: ["start"], label: "x" }];
    });
    expect(problems).toContain('table "scenes": roles.label names "name"; its fields are id, title, start, length, rate, cost');
    expect(problems).toContain('table "scenes": roles.interval.start needs a number column, and "title" is text');
    expect(problems.join()).toContain('follows "shots", which is not a table; the tables are scenes, audio');
    expect(checkCompositionDataSpec({ ...FILM, script: "alert(1)" }).join()).toContain("script");
  });

  it("refuses too many rows, too much text to keep and too much work to recalculate", () => {
    const many = Array.from({ length: MAX_TABLE_ROWS + 1 }, (_, index) => ({ id: `s${String(index)}`, title: "x", length: 1 }));
    expect(startCompositionDocument(FILM, { scenes: many })).toMatchObject({ ok: false, problems: [`"scenes" has ${String(MAX_TABLE_ROWS + 1)} rows; at most ${String(MAX_TABLE_ROWS)}`] });
    const wordy: CompositionDataSpec = { tables: [{ key: "t", label: "T", origin: "user", columns: Array.from({ length: 8 }, (_, index) => ({ key: `c${String(index)}`, label: "C", type: "text" as const })) }] };
    const text = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`c${String(index)}`, "x".repeat(400)]));
    const opened = startCompositionDocument(wordy, { t: Array.from({ length: MAX_TABLE_ROWS }, () => text) });
    expect(opened.ok ? "" : opened.problems.join()).toContain("more text than a surface can start with");
    const heavy: CompositionDataSpec = { tables: [{ key: "t", label: "T", origin: "user", columns: [{ key: "a", label: "A", type: "number" }, ...Array.from({ length: 20 }, (_, index) => ({ key: `c${String(index)}`, label: "C", type: "number" as const, calculate: { op: "add" as const, args: Array.from({ length: 5 }, () => ({ op: "add" as const, args: Array.from({ length: 10 }, () => ({ field: "a" })) })) } }))] }] };
    expect(checkCompositionDataSpec(heavy)).toEqual([]);
    expect(startCompositionDocument(heavy, { t: Array.from({ length: 300 }, () => ({ a: 1 })) })).toMatchObject({ ok: false, problems: [expect.stringContaining("too much work")] });
  });
});

describe("editing without losing anything else", () => {
  const survey: CompositionDataSpec = {
    tables: [{
      key: "places", label: "Địa điểm", origin: "user",
      columns: [
        { key: "name", label: "Tên", type: "text", required: true },
        { key: "lon", label: "Kinh độ", type: "number" }, { key: "lat", label: "Vĩ độ", type: "number" },
        { key: "cost", label: "Chi phí", type: "number" }, { key: "crowd", label: "Độ đông", type: "number" }, { key: "use", label: "Dùng", type: "boolean" },
      ],
      roles: { label: "name", place: { longitude: "lon", latitude: "lat" }, choose: { field: "use", mode: "one" } },
    }],
  };
  const rows = { places: [{ name: "Quán A", lon: 106.7, lat: 10.7, cost: 50, crowd: 9 }, { name: "Quán B", cost: 20, crowd: 3 }, { name: null, cost: 30, crowd: 5 }] };
  const context = editContext(survey);

  it("changes the order in words, undoes only the last step and does it again", () => {
    let document = start(survey, rows);
    document = edit(document, { kind: "set", table: "places", row: "r1", cells: { cost: 55 } }, context);
    document = edit(document, { kind: "rank", table: "places", rank: { by: { field: "cost" }, order: "asc", label: "Rẻ nhất trước" } }, context);
    document = edit(document, { kind: "rank", table: "places", rank: { by: { field: "crowd" }, order: "desc", label: "Đông nhất trước" } }, context);
    const ranked = (from: CompositionDocument) => table(from, "places", survey).ranked.map((row) => row.id);
    expect(ranked(document)).toEqual(["r1", "r3", "r2"]);
    const undone = applyCompositionOperation(document, "data.undo", {}, context);
    if (!undone.ok) throw new Error(undone.problem);
    expect(ranked(undone.document)).toEqual(["r2", "r3", "r1"]);
    expect(table(undone.document, "places", survey).rows[0]?.cells.cost).toBe(55);
    const redone = applyCompositionOperation(undone.document, "data.redo", {}, context);
    if (!redone.ok) throw new Error(redone.problem);
    expect(ranked(redone.document)).toEqual(["r1", "r3", "r2"]);
  });

  it("says where each value came from and asks only for what is essential", () => {
    let document = start(survey, rows);
    document = edit(document, { kind: "set", table: "places", row: "r2", cells: { lon: 106, lat: 10 } }, editContext(survey, { by: "agent" }));
    document = edit(document, { kind: "set", table: "places", row: "r2", cells: { cost: 25 } }, context);
    const derived = deriveTables(survey, document.tables);
    expect(derived[0]?.rows[1]?.origins).toMatchObject({ lon: "assumed", lat: "assumed", cost: "user", crowd: "user" });
    expect(questionsFor(derived)).toEqual([{ table: "places", label: "Tên", field: "name", rows: ["r3"] }]);
  });

  it("says first which values behind a part were assumed, also through a calculation, and stops once the person gives them", () => {
    const text = (document: CompositionDocument, value: string) =>
      partText({ sectionId: "chart", definitionId: "canvas.bar@1", props: {}, rows: { tables: ["scenes"], value } }, deriveTables(FILM, document.tables), undefined, {}, "en", 2000);
    expect(text(start(), "cost").split("\n")[0]).toBe("Assumed, not given: Mở đầu (Đơn giá), Chợ sớm (Đơn giá), Kết (Đơn giá)");
    expect(text(start(), "length")).not.toContain("Assumed");
    let given = start();
    for (const row of ["s1", "s2", "s3"]) given = edit(given, { kind: "set", table: "scenes", row, cells: { rate: 1200 } });
    expect(text(given, "cost")).not.toContain("Assumed");
  });

  it("leaves a row's own identifier out of the columns nobody chose, unless it says something to a person", () => {
    const notes = (label: string, columns: readonly string[] = ["text"]) => ({ key: "notes", label: "Ghi chú", origin: "user" as const, rowId: "id", columns: [...columns.map((key) => ({ key, label: key, type: "text" as const })), { key: "id", label, type: "text" as const }] });
    expect(readableColumns(notes("id")).map((column) => column.key)).toEqual(["text"]);
    expect(readableColumns(notes("Mã đơn")).map((column) => column.key)).toEqual(["text", "id"]);
    expect(readableColumns(notes("id", [])).map((column) => column.key)).toEqual(["id"]);
  });

  it("chooses one row, leaves another out and takes a choice back", () => {
    let document = start(survey, rows);
    const chosen = () => table(document, "places", survey).rows.map((row) => row.cells.use);
    document = edit(document, { kind: "choose", table: "places", row: "r1", chosen: true }, context);
    document = edit(document, { kind: "choose", table: "places", row: "r2", chosen: true }, context);
    document = edit(document, { kind: "choose", table: "places", row: "r3", chosen: false }, context);
    expect(chosen()).toEqual([null, true, false]);
    document = edit(document, { kind: "choose", table: "places", row: "r2", chosen: null }, context);
    expect(chosen()).toEqual([null, null, false]);
  });

  it("names a new row once and never gives an undone row's name to another", () => {
    let document = edit(start(survey, rows), { kind: "add", table: "places", cells: { name: "Quán C" } }, context);
    expect(document.tables.places?.map((row) => row.id)).toEqual(["r1", "r2", "r3", "n1"]);
    const undone = applyCompositionOperation(document, "data.undo", {}, context);
    if (!undone.ok) throw new Error(undone.problem);
    document = edit(undone.document, { kind: "add", table: "places", cells: { name: "Quán D" }, before: "r1" }, context);
    expect(document.tables.places?.map((row) => row.id)).toEqual(["n2", "r1", "r2", "r3"]);
  });

  it("keeps a burst of small moves as one step, and only so many steps", () => {
    let document = start();
    for (const duration of [5, 6, 7]) document = edit(document, { kind: "move", table: "scenes", row: "s1", duration }, editContext(FILM, { gesture: "drag-1" }));
    expect(document.past).toHaveLength(1);
    const undone = applyCompositionOperation(document, "data.undo", {}, editContext(FILM));
    if (!undone.ok) throw new Error(undone.problem);
    expect(undone.document.tables).toEqual(start().tables);
    for (let turn = 0; turn < MAX_COMPOSITION_HISTORY + 5; turn += 1) document = edit(document, { kind: "move", table: "scenes", row: "s1", duration: 2 + (turn % 7) });
    expect(document.past.length).toBeLessThanOrEqual(MAX_COMPOSITION_HISTORY);
  });

  it("forgets the oldest steps before it grows past what is kept, and never the rows", () => {
    const wordy: CompositionDataSpec = { tables: [{ key: "t", label: "T", origin: "user", columns: Array.from({ length: 8 }, (_, index) => ({ key: `c${String(index)}`, label: "C", type: "text" as const })) }] };
    const cellsOf = (letter: string) => Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`c${String(index)}`, letter.repeat(100)]));
    let document = start(wordy, { t: Array.from({ length: 180 }, () => cellsOf("a")) });
    const letters = "bcdefgh";
    for (const letter of letters) {
      document = edit(document, { kind: "transform", transform: { name: letter, table: "t", set: Object.entries(cellsOf(letter)).map(([field, to]) => ({ field, to })) } }, editContext(wordy));
    }
    expect(new TextEncoder().encode(JSON.stringify(document)).length).toBeLessThanOrEqual(MAX_COMPOSITION_DOCUMENT_BYTES);
    expect(document.past.length).toBeLessThan(letters.length);
    expect(document.past.length).toBeGreaterThan(0);
    expect(document.tables.t).toHaveLength(180);
    expect(document.tables.t?.[0]?.cells.c0).toBe("h".repeat(100));
    // What was just done can always be taken back.
    const undone = applyCompositionOperation(document, "data.undo", {}, editContext(wordy));
    expect(undone.ok ? undone.document.tables.t?.[0]?.cells.c0 : undone.problem).toBe("g".repeat(100));
  });

  it("reads back what the node stored and starts over from the rows when it cannot", () => {
    const document = edit(start(), { kind: "move", table: "scenes", row: "s1", duration: 6 });
    const stored: unknown = JSON.parse(JSON.stringify(document));
    expect(openCompositionDocument(FILM, FILM_ROWS, stored)).toEqual({ ok: true, document });
    expect(openCompositionDocument(FILM, FILM_ROWS, { v: 9 })).toEqual({ ok: true, document: start() });
  });

  it("refuses an edit of an unknown kind and a part change only the node can check", () => {
    const context_ = editContext(FILM, { sections: [{ sectionId: "table-1", definitionId: "canvas.table@1" }] });
    expect(applyCompositionEdit(start(), { kind: "run", code: "x" }, context_)).toMatchObject({ ok: false });
    expect(applyCompositionEdit(start(), { kind: "part", section: "table-1", widget: "canvas.bar@1" }, context_)).toMatchObject({ ok: false, node: true });
    expect(applyCompositionOperation(start(), "data.undo", { edit: SHORTEN }, context_)).toMatchObject({ ok: false, problem: "data.undo does not take edit" });
  });
});

describe("a value nobody gave", () => {
  const rent: CompositionDataSpec = {
    tables: [
      {
        key: "sites", label: "Địa điểm", origin: "user", rowId: "id",
        columns: [
          { key: "name", label: "Tên", type: "text" },
          { key: "rent", label: "Tiền thuê", type: "number", unit: "USD", origin: "assumed" },
          { key: "guests", label: "Khách", type: "number" },
          { key: "each", label: "Mỗi khách", type: "number", unit: "USD", calculate: { op: "divide", args: [{ field: "rent" }, { field: "guests" }] } },
          { key: "fee", label: "Phí", type: "number", unit: "USD" },
        ],
        roles: { label: "name" },
      },
      { key: "days", label: "Ngày", origin: "user", rowId: "id", columns: [{ key: "price", label: "Giá", type: "number" }] },
    ],
  };
  const rows = { sites: [{ id: "a", name: "Quán A", rent: 100, guests: 10, fee: 5 }, { id: "b", name: "Quán B", rent: 80, guests: 4, fee: 7 }], days: [{ id: "d", price: 1 }] };
  const context = editContext(rent);
  const byClark = editContext(rent, { by: "agent" });
  const change = (field: string, to: CompositionExpression) => ({ kind: "transform" as const, transform: { name: "Đổi", table: "sites", set: [{ field, to }] } });
  const originOf = (document: CompositionDocument, field: string, row = 0) => table(document, "sites", rent).rows[row]?.origins[field];
  const assumedIn = (document: CompositionDocument, value: string) =>
    projectPart({ sectionId: "chart", definitionId: "canvas.bar@1", props: {}, rows: { tables: ["sites"], value } }, deriveTables(rent, document.tables), undefined, {}, "vi").assumed;

  it("stays assumed when a transformation only works on it, also through a calculation or another table", () => {
    const less = edit(start(rent, rows), change("rent", { op: "multiply", args: [{ field: "rent" }, 0.9] }), context);
    expect(table(less, "sites", rent).rows[0]?.cells.rent).toBe(90);
    expect(originOf(less, "rent")).toBe("assumed");
    expect(assumedIn(less, "rent")).toMatchObject({ count: 2, names: ["Quán A (Tiền thuê)", "Quán B (Tiền thuê)"] });
    expect(originOf(edit(start(rent, rows), change("fee", { field: "each" }), context), "fee")).toBe("assumed");
    const elsewhere = edit(start(rent, rows), { kind: "set", table: "days", row: "d", cells: { price: 3 }, origin: "assumed" }, byClark);
    expect(originOf(edit(elsewhere, change("fee", { op: "add", args: [{ field: "fee" }, { total: "sum", of: "price", from: "days" }] }), context), "fee")).toBe("assumed");
    // What was given and then worked on is a result, not a guess.
    expect(originOf(edit(start(rent, rows), change("fee", { op: "multiply", args: [{ field: "fee" }, 2] }), context), "fee")).toBe("calculated");
  });

  it("is what Clark wrote into every row, until the person applies it themselves", () => {
    const written = change("fee", 500);
    expect(originOf(edit(start(rent, rows), written, byClark), "fee")).toBe("assumed");
    expect(originOf(edit(start(rent, rows), written, context), "fee")).toBe("user");
    const proposed = applyCompositionOperation(start(rent, rows), "data.propose", { edit: written }, byClark);
    if (!proposed.ok) throw new Error(proposed.problem);
    const applied = (by: CompositionEditContext) => {
      const outcome = applyCompositionOperation(proposed.document, "data.apply", {}, by);
      if (!outcome.ok) throw new Error(outcome.problem);
      return outcome.document;
    };
    expect(originOf(applied(context), "fee")).toBe("user");
    expect(applied(context).past[0]?.by).toBe("agent");
    expect(originOf(applied(byClark), "fee")).toBe("assumed");
  });

  it("is the person's once they say it is right, without changing it", () => {
    const confirmed = edit(start(rent, rows), { kind: "set", table: "sites", row: "a", cells: { rent: 100 } }, context);
    expect(originOf(confirmed, "rent")).toBe("user");
    expect(assumedIn(confirmed, "rent")).toMatchObject({ count: 1, names: ["Quán B (Tiền thuê)"] });
    const undone = applyCompositionOperation(confirmed, "data.undo", {}, context);
    expect(undone.ok && originOf(undone.document, "rent")).toBe("assumed");
    // Clark writing the same number again confirms nothing, and a value that was given keeps where it came from.
    expect(applyCompositionEdit(start(rent, rows), { kind: "set", table: "sites", row: "a", cells: { rent: 100 } }, byClark)).toMatchObject({ ok: true, changed: false });
    const film = start();
    expect(applyCompositionEdit(film, { kind: "set", table: "scenes", row: "s1", cells: { length: 4 } }, editContext(FILM))).toMatchObject({ ok: true, changed: false });
  });
});

describe("a number added up while something is still missing", () => {
  const rota: CompositionDataSpec = {
    tables: [
      {
        key: "people", label: "Người", origin: "user", rowId: "id", roles: { label: "name" },
        columns: [
          { key: "name", label: "Tên", type: "text" }, { key: "rate", label: "Lương giờ", type: "number", unit: "VND" },
          { key: "hours", label: "Giờ", type: "number", unit: "h", calculate: { total: "sum", of: "hours", from: "shifts", matching: { theirs: "person", mine: "id" } } },
          { key: "pay", label: "Lương", type: "number", unit: "VND", calculate: { op: "multiply", args: [{ field: "hours" }, { field: "rate" }] } },
          { key: "shifts", label: "Số ca", type: "number", calculate: { total: "count", from: "shifts", matching: { theirs: "person", mine: "id" } } },
        ],
      },
      { key: "shifts", label: "Ca", origin: "user", rowId: "id", roles: { label: "name" }, columns: [{ key: "name", label: "Ca", type: "text" }, { key: "person", label: "Người", type: "text" }, { key: "hours", label: "Số giờ", type: "number", unit: "h" }] },
    ],
  };
  const rows = {
    people: [{ id: "an", name: "An", rate: 45_000 }, { id: "bi", name: "Bình", rate: 52_000 }],
    shifts: [{ id: "a", name: "Sáng T2", person: "an", hours: 8 }, { id: "b", name: "Đêm T2", person: "bi", hours: 8 }, { id: "c", name: "Sáng CN", person: "an", hours: null }],
  };
  const chart = (value: string) => ({ sectionId: "chart", definitionId: "canvas.bar@1", props: {}, rows: { tables: ["people"], value } });
  const leftOut = (value: string, from = rows) => projectPart(chart(value), deriveTables(rota, start(rota, from).tables), undefined, {}, "vi").leftOut;

  it("says which values the result was worked out without, also through another calculation", () => {
    expect(table(start(rota, rows), "people", rota).rows.map((row) => row.cells.pay)).toEqual([360_000, 416_000]);
    expect(leftOut("hours")).toEqual({ count: 1, names: ["Sáng CN (Số giờ)"] });
    expect(leftOut("pay")).toEqual({ count: 1, names: ["Sáng CN (Số giờ)"] });
    expect(partText(chart("pay"), deriveTables(rota, start(rota, rows).tables), undefined, {}, "en", 2000).split("\n")[0]).toBe("Worked out without 1 empty value: Sáng CN (Số giờ)");
  });

  it("says nothing for a count, for given values or once nothing it adds up is missing", () => {
    expect(leftOut("shifts")).toBeUndefined();
    expect(leftOut("rate")).toBeUndefined();
    expect(leftOut("pay", { ...rows, shifts: rows.shifts.map((shift) => ({ ...shift, hours: 8 })) })).toBeUndefined();
    // A shift nobody is on belongs to no person's pay.
    expect(leftOut("pay", { ...rows, shifts: rows.shifts.map((shift) => (shift.id === "c" ? { ...shift, person: "" } : shift)) })).toBeUndefined();
  });
});

describe("a burst that ends where it began", () => {
  it("leaves nothing to undo", () => {
    const own = edit(start(), { kind: "move", table: "scenes", row: "s1", duration: 6 });
    const burst = editContext(FILM, { gesture: "keys-1" });
    const there = edit(own, { kind: "move", table: "scenes", row: "s1", duration: 7 }, burst);
    const back = edit(there, { kind: "move", table: "scenes", row: "s1", duration: 6 }, burst);
    expect(back.tables).toEqual(own.tables);
    expect(back.past).toEqual(own.past);
  });
});

describe("what a cell may hold", () => {
  const spec: CompositionDataSpec = { tables: [{ key: "t", label: "T", origin: "user", rowId: "id", columns: [{ key: "name", label: "Tên", type: "text" }, { key: "n", label: "Số", type: "number" }], roles: { label: "name" }, totals: [{ label: "Tổng", total: "sum", of: "n" }] }] };
  const rows = { t: [{ id: "a", name: "A", n: 1_234_567_890_123 }, { id: "b", name: "B", n: 2 }] };
  const context = editContext(spec);

  it("keeps every digit of a large amount, typed, loaded or added up", () => {
    const document = start(spec, rows);
    expect(table(document, "t", spec).rows[0]?.cells.n).toBe(1_234_567_890_123);
    expect(table(document, "t", spec).totals[0]?.value).toBe(1_234_567_890_125);
    expect(table(edit(document, { kind: "set", table: "t", row: "b", cells: { n: 9_876_543_210_987 } }, context), "t", spec).rows[1]?.cells.n).toBe(9_876_543_210_987);
    expect(table(edit(document, { kind: "set", table: "t", row: "b", cells: { n: 1_234_567_890.75 } }, context), "t", spec).rows[1]?.cells.n).toBe(1_234_567_890.75);
  });

  it("drops characters that make a name read differently from how it is drawn, and keeps the letters and line breaks", () => {
    const document = start(spec, { t: [{ id: "a", name: "Quán\u202etaeb\u200b", n: 1 }] });
    expect(document.tables.t?.[0]?.cells.name).toBe("Quántaeb");
    const typed = edit(document, { kind: "set", table: "t", row: "a", cells: { name: "Dòng một\nCà phê\u2066 sữa 👨‍👩‍👧" } }, context);
    expect(typed.tables.t?.[0]?.cells.name).toBe("Dòng một\nCà phê sữa 👨‍👩‍👧");
    expect(edit(document, { kind: "set", table: "t", row: "a", cells: { name: "\u200b" } }, context).tables.t?.[0]?.cells.name).toBeNull();
  });
});

describe("a total and its unit", () => {
  it("is refused in another unit than the values it adds up, and is free to name one where they have none", () => {
    const spec = (unit: string | undefined, total: "sum" | "count", said: string) => ({
      tables: [{ key: "t", label: "T", origin: "user", columns: [{ key: "cost", label: "Chi phí", type: "number", ...(unit === undefined ? {} : { unit }) }], totals: [{ label: "Tổng", total, of: "cost", unit: said }] }],
    });
    expect(checkCompositionDataSpec(spec("USD", "sum", "VND"))).toEqual([expect.stringContaining('says VND but "cost" is in USD')]);
    expect(checkCompositionDataSpec(spec("USD", "sum", "USD"))).toEqual([]);
    expect(checkCompositionDataSpec(spec(undefined, "sum", "VND"))).toEqual([]);
    expect(checkCompositionDataSpec(spec("USD", "count", "món"))).toEqual([]);
  });
});

describe("the heaviest transformation the contract takes", () => {
  it("is worked out without holding up everything else on the node", () => {
    const spec: CompositionDataSpec = {
      tables: [{ key: "t", label: "T", origin: "user", columns: [{ key: "g", label: "G", type: "text" }, ...Array.from({ length: 8 }, (_, index) => ({ key: `v${String(index)}`, label: `V${String(index)}`, type: "number" as const }))] }],
    };
    const total: CompositionExpression = { total: "sum", of: "v0", matching: { theirs: "g", mine: "g" } };
    const many: CompositionExpression = { op: "add", args: Array.from({ length: 5 }, () => ({ op: "add" as const, args: Array.from({ length: 11 }, () => total) })) };
    const document = start(spec, { t: Array.from({ length: MAX_TABLE_ROWS }, () => ({ g: "one", ...Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`v${String(index)}`, 1])) })) });
    const began = performance.now();
    const after = edit(document, { kind: "transform", transform: { name: "x", table: "t", set: Array.from({ length: 8 }, (_, index) => ({ field: `v${String(index)}`, to: many })) } }, editContext(spec));
    const took = performance.now() - began;
    expect(after.tables.t?.[0]?.cells.v3).toBe(55 * MAX_TABLE_ROWS);
    // Several seconds when every total was added up again for every row; a busy machine is still far below this.
    expect(took).toBeLessThan(2_000);
  });
});

describe("a number typed by hand", () => {
  it("is read the way it is shown in each language, thousands and decimals alike", () => {
    expect([readAmount("1.160", "vi"), readAmount("1,160", "en"), readAmount("20 000", "vi"), readAmount("-1.234.567,5", "vi")]).toEqual([1160, 1160, 20_000, -1_234_567.5]);
    expect([readAmount("3,5", "vi"), readAmount("3.5", "vi"), readAmount("3,5", "en"), readAmount("0.125", "vi")]).toEqual([3.5, 3.5, 3.5, 0.125]);
    expect([readAmount("1,160", "vi"), readAmount("1.160", "en")]).toEqual([1.16, 1.16]);
  });

  it("is never taken for thousands in a coordinate, and is refused when it is not a number", () => {
    expect([readAmount("105.804", "vi", false), readAmount("21,028", "en", false)]).toEqual([105.804, 21.028]);
    expect(["", "12abc", "0x10", "1e5", "1.2.3", "1.160,5,5"].map((text) => readAmount(text, "vi"))).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it("is never shown as nothing when it is something", () => {
    expect([0.0004, -0.0001, 0.00012345, 0, 0.125, 1160.5, -0.5].map((value) => formatAmount(value, undefined, "en"))).toEqual(["0.0004", "-0.0001", "0.000123", "0", "0.125", "1,160.5", "-0.5"]);
    expect(formatAmount(0.0004, "USD", "vi")).toBe("0,0004 USD");
  });

  it("stands in a field so that leaving it alone changes nothing", () => {
    for (const locale of ["en", "vi"] as const) {
      for (const value of [0, 8.5, 10.125, 1160, 20_000.75, -4, 1e-7, -0.00000025, 1e21, 9_876_543_210_987]) expect(readAmount(writeAmount(value, locale), locale)).toBe(value);
    }
    expect(readAmount(formatAmount(1160, undefined, "vi"), "vi")).toBe(1160);
  });
});

describe("a chart of rows put into groups", () => {
  const SPENT: CompositionDataSpec = {
    tables: [{
      key: "spent", label: "Spent", origin: "user", rowId: "id",
      columns: [
        { key: "id", label: "id", type: "text" }, { key: "what", label: "What", type: "text" }, { key: "kind", label: "Kind", type: "text" }, { key: "day", label: "Day", type: "date" },
        { key: "amount", label: "Amount", type: "number", unit: "₫" }, { key: "tip", label: "Tip", type: "number", unit: "₫" }, { key: "people", label: "People", type: "number" }, { key: "paid", label: "Paid", type: "boolean" },
      ],
      roles: { label: "what" },
    }],
  };
  const derived = deriveTables(SPENT, start(SPENT, { spent: [
    { id: "r1", what: "Rice", kind: "Food", day: "2026-12-02", amount: 200, tip: 5, people: 2, paid: true },
    { id: "r2", what: "Bus", kind: "Travel", day: "2026-12-01", amount: 90, tip: 0, people: 1, paid: false },
    { id: "r3", what: "Dinner", kind: "Food", day: "2026-12-01", amount: 450, tip: 45, people: 4, paid: true },
    { id: "r4", what: "Gift", kind: null, day: null, amount: null, tip: null, people: null, paid: null },
  ] }).tables);
  const part = (rows: Record<string, unknown>, definitionId = "canvas.bar@1") => ({ sectionId: "chart", definitionId, props: {}, rows: { tables: ["spent"], ...rows } });
  const draw = (rows: Record<string, unknown>, definitionId?: string, locale: "en" | "vi" = "en") => projectPart(part(rows, definitionId), derived, undefined, {}, locale);
  const refused = (rows: Record<string, unknown>, definitionId = "canvas.bar@1") => partRowsProblems(SPENT, definitionId, { tables: ["spent"], ...rows }, {}).join("; ");

  it("adds up the value of each group, and names the row it could not add", () => {
    const chart = draw({ value: "amount", group: "kind" });
    expect(chart.rows).toEqual([{ label: "Food", Amount: 650 }, { label: "Travel", Amount: 90 }]);
    expect(chart.props).toMatchObject({ series: ["Amount"], unit: "₫" });
    expect(chart.unplaced).toEqual([{ id: "r4", name: "Gift", reason: "no-value" }]);
    expect(partText(part({ value: "amount", group: "kind" }), derived, undefined, {}, "en", 500)).toContain("Food — Amount 650 ₫");
  });

  it("says which number a group was added up without, when a row has only some of them", () => {
    const some = deriveTables(SPENT, start(SPENT, { spent: [
      { id: "r1", what: "Rice", kind: "Food", amount: 200, tip: 5 }, { id: "r2", what: "Dinner", kind: "Food", amount: 450, tip: null }, { id: "r3", what: "Bus", kind: "Travel", amount: 90, tip: 0 },
    ] }).tables);
    const chart = projectPart(part({ fields: ["amount", "tip"], group: "kind" }), some, undefined, {}, "en");
    expect(chart.rows?.[0]).toEqual({ label: "Food", Amount: 650, Tip: 5 });
    expect(chart.leftOut).toEqual({ count: 1, names: ["Dinner (Tip)"] });
    expect(partText(part({ fields: ["amount", "tip"], group: "kind" }), some, undefined, {}, "en", 500)).toContain("without 1 empty value: Dinner (Tip)");
  });

  it("goes on drawing the number of a chart kept before words among its fields were refused", () => {
    for (const rows of [{ fields: ["what", "tip"], value: "amount" }, { fields: ["what", "amount"] }, { fields: ["what"] }]) {
      expect(refused(rows)).toBe("");
      expect(draw(rows)).toMatchObject({ props: { series: ["Amount"] } });
    }
  });

  it("counts the rows of each group when no value is named, in the order of the days", () => {
    expect(refused({ group: "day" }, "canvas.line@1")).toBe("");
    expect(draw({ group: "day" }, "canvas.line@1").rows).toEqual([{ label: "Dec 1, 2026", Rows: 2 }, { label: "Dec 2, 2026", Rows: 1 }]);
    expect(draw({ group: "paid" }, "canvas.donut@1", "vi").rows).toEqual([{ label: "Paid: có", "Số dòng": 2 }, { label: "Paid: không", "Số dòng": 1 }]);
  });

  it("draws several numbers in one unit side by side on a bar chart, grouped or not", () => {
    expect(refused({ fields: ["amount", "tip"] })).toBe("");
    const chart = draw({ fields: ["amount", "tip"], group: "kind" });
    expect(chart.rows).toEqual([{ label: "Food", Amount: 650, Tip: 50 }, { label: "Travel", Amount: 90, Tip: 0 }]);
    expect(chart.props).toMatchObject({ series: ["Amount", "Tip"], unit: "₫" });
    expect(draw({ fields: ["amount", "tip"] }).rows?.[0]).toEqual({ label: "Rice", Amount: 200, Tip: 5 });
  });
});

describe("what a person reads about rows they added and rows a control hides", () => {
  const books: CompositionDataSpec = {
    tables: [{ key: "books", label: "Books", origin: "assumed", columns: [{ key: "name", label: "Name", type: "text" }, { key: "pages", label: "Pages", type: "number" }], roles: { label: "name" } }],
  };
  const searched = { state: { words: { type: "string" as const, initial: "" } }, on: [], feed: [{ sectionId: "list", op: "query" as const, key: "words" }] };
  const part = { sectionId: "list", definitionId: "canvas.table@1", props: {}, rows: { tables: ["books"] } };
  const opened = start(books, { books: [{ id: "b1", name: "Số đỏ", pages: 250 }] });
  const derivedOf = (document: CompositionDocument) => deriveTables(currentDataSpec(books, document), document.tables);
  const drawn = (words: string) => projectPart(part, derivedOf(opened), searched, { words }, "en");

  it("says that no row matches, and goes on calling sample rows sample rows", () => {
    expect(drawn("")).toMatchObject({ shown: 1, example: true });
    expect(drawn("").noMatch).toBeUndefined();
    expect(drawn("zzz")).toMatchObject({ rows: [], shown: 0, noMatch: true, example: true });
    expect(partText(part, derivedOf(opened), searched, { words: "zzz" }, "en", 500)).toBe("no rows match");
    expect(partText(part, derivedOf(opened), searched, { words: "zzz" }, "vi", 500)).toBe("không có dòng nào khớp");
  });

  it("does not say a filter hid anything when the table has no rows at all", () => {
    const none = projectPart(part, derivedOf(start(books, { books: [] })), searched, { words: "zzz" }, "en");
    expect(none.noMatch).toBeUndefined();
    expect(none.example).toBeUndefined();
  });

  it("calls a row the person added by a plain name until they give it one, and keeps its own name for the node", () => {
    const added = edit(opened, { kind: "add", table: "books", cells: { pages: 10 } }, editContext(books));
    const [table] = derivedOf(added);
    const row = table?.rows.find((entry) => entry.id === "n1");
    if (table === undefined || row === undefined) throw new Error("the row was not added");
    expect([rowLabel(table.spec, row, undefined, "en"), rowLabel(table.spec, row, undefined, "vi"), rowLabel(table.spec, row)]).toEqual(["New item 1", "Mục mới 1", "n1"]);
    const named = edit(added, { kind: "set", table: "books", row: "n1", cells: { name: "Dune" } }, editContext(books));
    expect(rowLabel(table.spec, derivedOf(named)[0]!.rows[1]!, undefined, "en")).toBe("Dune");
  });

  it("calls a row from data that has no id and no name by its place, and a row with its own id by that", () => {
    const [table] = derivedOf(start(books, { books: [{ name: "Số đỏ", pages: 250 }, { name: "", pages: 10 }] }));
    const unnamed = table?.rows[1];
    if (table === undefined || unnamed === undefined) throw new Error("the rows were not read");
    expect([rowLabel(table.spec, unnamed, undefined, "en"), rowLabel(table.spec, unnamed, undefined, "vi")]).toEqual(["Row 2", "Dòng 2"]);

    const coded: CompositionDataSpec = {
      tables: [{ key: "rooms", label: "Rooms", origin: "assumed", rowId: "code", columns: [{ key: "code", label: "Code", type: "text" }, { key: "name", label: "Name", type: "text" }], roles: { label: "name" } }],
    };
    const [rooms] = deriveTables(coded, start(coded, { rooms: [{ code: "r7", name: "" }] }).tables);
    if (rooms?.rows[0] === undefined) throw new Error("the room was not read");
    expect(rowLabel(rooms.spec, rooms.rows[0], undefined, "en")).toBe("r7");
  });
});

describe("the key other rows know a row by", () => {
  const stock: CompositionDataSpec = {
    tables: [
      { key: "items", label: "Items", origin: "user", rowId: "code", roles: { label: "name" }, columns: [{ key: "code", label: "Code", type: "text" }, { key: "name", label: "Name", type: "text" }, { key: "price", label: "Price", type: "number" }] },
      { key: "orders", label: "Orders", origin: "user", columns: [{ key: "item", label: "Item", type: "text" }, { key: "count", label: "Count", type: "number" }], follows: [{ table: "items", by: "item", fields: ["price"], label: "Price changed" }] },
    ],
  };
  const rows = { items: [{ code: "A1", name: "Tea", price: 2 }], orders: [{ item: "A1", count: 3 }] };
  const context = editContext(stock);
  const ids = (document: CompositionDocument, key: string) => (document.tables[key] ?? []).map((row) => row.id);

  it("is the one a new row is given with", () => {
    const added = edit(start(stock, rows), { kind: "add", table: "items", cells: { code: "B2", name: "Coffee" } }, context);
    expect(ids(added, "items")).toEqual(["A1", "B2"]);
    expect(added.tables.items?.[1]?.cells.code).toBe("B2");
    const taken = applyCompositionEdit(added, { kind: "add", table: "items", cells: { code: "B2" } }, context);
    expect(taken).toEqual({ ok: false, problem: '"Items" already has a row "B2"' });
  });

  it("can be given once to a row that has none, and what pointed at the row follows it", () => {
    let document = edit(start(stock, rows), { kind: "add", table: "items", cells: {} }, context);
    document = edit(document, { kind: "add", table: "orders", cells: { item: "n1", count: 1 } }, context);
    const named = edit(document, { kind: "set", table: "items", row: "n1", cells: { code: "B2" } }, context);
    expect(ids(named, "items")).toEqual(["A1", "B2"]);
    expect(named.tables.orders?.map((row) => row.cells.item)).toEqual(["A1", "B2"]);
    expect(table(named, "orders", stock).rows.flatMap((row) => row.stale)).toEqual([]);

    const again = applyCompositionEdit(named, { kind: "set", table: "items", row: "B2", cells: { code: "C3" } }, context);
    expect(again.ok ? "" : again.problem).toContain("so it stays");
    const undone = applyCompositionOperation(named, "data.undo", {}, context);
    if (!undone.ok) throw new Error(undone.problem);
    expect(undone.document.tables).toEqual(document.tables);
  });

  it("is refused when another row already has it", () => {
    const added = edit(start(stock, rows), { kind: "add", table: "items", cells: {} }, context);
    const taken = applyCompositionEdit(added, { kind: "set", table: "items", row: "n1", cells: { code: "A1" } }, context);
    expect(taken).toEqual({ ok: false, problem: '"Items" already has a row "A1"' });
  });
});

describe("a number too large to hold digit for digit", () => {
  it("is refused instead of being kept rounded, whoever writes it", () => {
    for (const by of ["person", "agent"] as const) {
      const outcome = applyCompositionEdit(start(), { kind: "set", table: "scenes", row: "s1", cells: { rate: Number("99999999999999999999") } }, editContext(FILM, { by }));
      expect(outcome.ok ? "" : outcome.problem).toContain("too large to keep exactly");
    }
    const largest = edit(start(), { kind: "set", table: "scenes", row: "s1", cells: { rate: Number.MAX_SAFE_INTEGER } });
    expect(largest.tables.scenes?.[0]?.cells.rate).toBe(Number.MAX_SAFE_INTEGER);
  });
});
