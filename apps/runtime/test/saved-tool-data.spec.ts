import { describe, expect, it } from "vitest";

import type { SavedToolBinding, SavedToolField, SavedToolInput } from "@clarkcant/contracts";

import { bindInput, profileTable } from "../src/saved-tools/binding.ts";
import { plainWords, proposeColumns } from "../src/saved-tools/matching.ts";
import { type SourceTable, readSource } from "../src/saved-tools/sources.ts";
import { measureRate, mentionsUnit, profileColumn, readDate, readNumber, unitOfHeading, unitOfWord, writeQuantity } from "../src/saved-tools/values.ts";
import { RowValues } from "../src/saved-tools/words.ts";
import { MAX_STATED_ROWS } from "../src/stated-data.ts";

/** How a pasted table is read, understood and led to a tool's fields. Every rule here either answers or asks. */

function table(text: string): SourceTable {
  const read = readSource({ sourceId: "file", name: "file", text });
  if (!read.ok) throw new Error(read.problem);
  return read.table;
}

const refusal = (text: string): string | undefined => {
  const read = readSource({ sourceId: "file", name: "file", text });
  return read.ok ? undefined : read.problem;
};

describe("reading pasted data", () => {
  it("reads commas, semicolons, tabs and JSON rows, with quotes and blanks as the file wrote them", () => {
    const expected = { columns: ["Tên", "Chi phí"], rows: [{ Tên: "Phòng, 2 đêm", "Chi phí": "1.250" }, { Tên: "Say \"hi\"", "Chi phí": null }] };
    expect(table("\uFEFFTên,Chi phí\r\n\"Phòng, 2 đêm\",1.250\r\n\"Say \"\"hi\"\"\",\r\n\r\n")).toEqual(expected);
    expect(table("Tên;Chi phí\n\"Phòng, 2 đêm\";1.250\n\"Say \"\"hi\"\"\";")).toEqual(expected);
    expect(table("Tên\tChi phí\nPhòng, 2 đêm\t1.250\nSay \"hi\"\t")).toEqual(expected);
    expect(table('[{"Tên":"A","n":1},{"Tên":"B","ok":true}]')).toEqual({ columns: ["Tên", "n", "ok"], rows: [{ Tên: "A", n: 1 }, { Tên: "B", ok: true }] });
  });

  it("keeps a JSON number with more digits than can be held exactly as the text it was written in", () => {
    expect(table('[{"id":12345678901234567890,"n":9007199254740993},{"id":-0.10,"n":1e400}]').rows).toEqual([
      { id: "12345678901234567890", n: "9007199254740993" }, { id: -0.1, n: "1e400" },
    ]);
  });

  it("reads a Markdown table, with or without the bars at its ends and with a bar inside a cell", () => {
    const expected = { columns: ["Tên", "Chi phí"], rows: [{ Tên: "Phòng | 2 đêm", "Chi phí": "1.250" }, { Tên: "Taxi", "Chi phí": null }] };
    expect(table("| Tên | Chi phí |\n| :--- | ---: |\n| Phòng \\| 2 đêm | 1.250 |\n| Taxi |  |\n")).toEqual(expected);
    expect(table("Tên | Chi phí\r\n--- | ---\r\nPhòng \\| 2 đêm | 1.250\r\nTaxi |")).toEqual(expected);
    // A bar in an ordinary file is part of a cell.
    expect(table("Tên,Mã\nA,x|y").rows).toEqual([{ Tên: "A", Mã: "x|y" }]);
  });

  it.each([
    ["  \n ", "empty"],
    ["a,b\n", "empty"],
    ["a,a\n1,2", "bad-header"],
    ["a,\n1,2", "bad-header"],
    ["__proto__,b\n1,2", "bad-header"],
    ['[{"__proto__":1}]', "bad-header"],
    ["a,b\n1,2,3", "not-a-table"],
    ["| a | b |\n|---|---|", "empty"],
    ["| a | b |\n|---|---|\n| 1 | 2 | 3 |", "not-a-table"],
    ["| a | b |\n|---|---|\n| 1 | 2 |\n\nTổng cộng là 3.", "not-a-table"],
    ["| a | b |\n|---|---|\n| 1 | 2 |\n\n| c | d |\n|---|---|\n| 3 | 4 |", "not-a-table"],
    ['[{"a":{"b":1}}]', "not-a-table"],
    ["[1,2]", "not-a-table"],
    [`a,b\n${"1,2\n".repeat(MAX_STATED_ROWS + 1)}`, "too-many-rows"],
    [`${Array.from({ length: 33 }, (_, index) => `c${String(index)}`).join(",")}\n1`, "too-many-columns"],
    [`a\n${"x".repeat(501)}`, "long-cell"],
  ])("refuses %j whole instead of reading a part of it", (text, problem) => {
    expect(refusal(text)).toBe(problem);
  });
});

describe("what a column of values means", () => {
  it.each([
    ["Cost (USD)", "USD"], ["Chi phí, VNĐ", "VND"], ["Amount EUR", "EUR"], ["Distance [km]", "km"], ["Thời gian (phút)", "min"],
  ])("reads the unit in the heading %s", (heading, unit) => {
    const found = unitOfHeading(heading);
    expect(found?.kind === "currency" ? found.code : found?.symbol).toBe(unit);
  });

  it.each(["Sent in", "Ghi chú (nội bộ)", "Status", "Time spent"])("does not take a unit out of the ordinary heading %s", (heading) => {
    expect(unitOfHeading(heading)).toBeUndefined();
  });

  it("settles thousands and decimals from the whole column, and says when nothing in it does", () => {
    expect(profileColumn("n", ["1.250", "3.400,50"])).toMatchObject({ type: "number", decimal: "comma" });
    expect(profileColumn("n", ["1,250", "3,400.50"])).toMatchObject({ type: "number", decimal: "dot" });
    expect(profileColumn("n", ["1.250", "3.400"])).toMatchObject({ type: "number", unclear: "decimal" });
    // Nobody writes a fraction of a đồng.
    expect(profileColumn("Chi phí (VND)", ["1.250", "3.400"])).toMatchObject({ decimal: "comma", units: [{ kind: "currency", code: "VND" }] });
    expect(profileColumn("n", ["1.250", "3.400"]).unclear).toBe("decimal");
    expect(readNumber("−1 250,5 €", "comma")).toBe(-1250.5);
    expect(readNumber("1,25,0", "dot")).toBeUndefined();
  });

  it.each(["12345678901234567890", "9007199254740993", "1.234.567.890.123.456.789,5", "1234567890123.45678"])(
    "does not round %s, which has more digits than can be held exactly", (written) => {
      expect(readNumber(written, written.includes(",") ? "comma" : "dot")).toBeUndefined();
      expect(profileColumn("Mã đơn", [written, written]).type).toBe("text");
    });

  it.each([
    ["9007199254740991", 9_007_199_254_740_991], ["120000000000000000000000", 1.2e23], ["0.30000000000000004", 0.30000000000000004],
    ["0.10000000000000001", 0.1], ["000012.500000000000000000", 12.5],
  ])("still reads %s, which is held exactly", (written, value) => {
    expect(readNumber(written, "dot")).toBe(value);
  });

  it("settles day and month from the whole column, and says when nothing in it does", () => {
    expect(profileColumn("d", ["03/04/2027", "25/04/2027"])).toMatchObject({ type: "date", dateOrder: "day-first" });
    expect(profileColumn("d", ["03/04/2027", "04/25/2027"])).toMatchObject({ type: "date", dateOrder: "month-first" });
    expect(profileColumn("d", ["03/04/2027", "05/06/2027"])).toMatchObject({ unclear: "date-order" });
    expect(readDate("31/02/2027", "day-first")).toBeUndefined();
  });

  it("reports two currencies in one column, and words among numbers", () => {
    expect(profileColumn("Cost", ["$12", "€10"]).units).toHaveLength(2);
    expect(profileColumn("Cost", ["12", "10", "n/a"]).type).toBe("mixed");
    expect(profileColumn("Room", ["12A", "Hall"]).type).toBe("text");
    // A code is a name: "T1" is no tonne and "m2" no two metres. Money is written before its number.
    expect(profileColumn("Site code", ["T1", "T2", "m2"]).type).toBe("text");
    expect(profileColumn("Cost", ["VND 5000", "$12"]).units).toHaveLength(2);
  });

  it("knows the size of one length in another and never a rate between currencies", () => {
    expect(measureRate(unitOfWord("miles") as never, unitOfWord("km") as never)).toBeCloseTo(1.609344);
    expect(measureRate(unitOfWord("USD") as never, unitOfWord("VND") as never)).toBeUndefined();
    expect(measureRate(unitOfWord("kg") as never, unitOfWord("km") as never)).toBeUndefined();
    expect(writeQuantity(1250000, { kind: "currency", code: "VND" }, "vi")).toBe("1.250.000 ₫");
    expect(mentionsUnit("Chi phí (₫)", { kind: "currency", code: "VND" })).toBe(true);
    expect(mentionsUnit("Chi phí theo ngày", { kind: "currency", code: "VND" })).toBe(false);
  });
});

const field = (key: string, label: string, extra: Partial<SavedToolField> = {}): SavedToolField => ({ key, label, type: "text", cell: "text", required: true, ...extra });
const vnd = { kind: "currency", code: "VND" } as const;
const cost = field("cost", "Chi phí", { type: "number", cell: "number", unit: vnd });

function propose(fields: SavedToolField[], text: string): Record<string, [string | null, string]> {
  const { table: read, profiles } = profileTable(table(text));
  const found = proposeColumns(fields, read.columns.map((name) => ({ name, profile: profiles.get(name) as never })));
  return Object.fromEntries([...found].map(([key, match]) => [key, [match.column, match.why]]));
}

describe("which column fills which field", () => {
  it("finds a renamed, reordered column in the other language and by a name the tool has met before", () => {
    expect(plainWords("Chi phí (USD)")).toBe("chi phi");
    expect(propose([field("item", "Hạng mục"), cost, field("day", "Ngày", { type: "date" })], "Date,Amount (USD),Product\n2027-01-02,12,Taxi")).toEqual({
      item: ["Product", "similar-meaning"], cost: ["Amount (USD)", "similar-meaning"], day: ["Date", "similar-meaning"],
    });
    expect(propose([{ ...cost, knownAs: ["Outlay"] }], "Outlay,Amount\n1,2")).toEqual({ cost: ["Outlay", "known-name"] });
  });

  it("takes the only column that fits, and proposes none when two would do", () => {
    expect(propose([cost], "Who,Zed\nAn,12")).toEqual({ cost: ["Zed", "only-one-that-fits"] });
    expect(propose([cost], "Zed,Yot\n1,12")).toEqual({ cost: [null, "none"] });
    expect(propose([field("note", "Ghi chú", { required: false })], "Zed\nx")).toEqual({ note: [null, "none"] });
  });

  it("proposes neither of two columns whose names fit equally well, and says which two", () => {
    const place = field("place", "Địa điểm");
    expect(propose([place], "Site,Address\nA,B")).toEqual({ place: [null, "several"] });
    expect(bind([place], "Site,Address\nA,B").preview.fields[0]?.issues).toEqual([{ code: "several", choice: true, detail: { found: "Site, Address" } }]);
    expect(bind([place], "Site,Address\nA,B", { place: { column: "Address" } }).filled?.rows).toEqual([{ place: "B" }]);
    // What another field is sure of is no longer in question.
    expect(propose([place, field("lodging", "Chỗ nghỉ", { knownAs: ["Address"] })], "Site,Address\nA,B")).toEqual({
      place: ["Site", "similar-meaning"], lodging: ["Address", "known-name"],
    });
    // A heading that holds the field's own name is no tie with one that only means something like it.
    expect(propose([field("item", "Hạng mục")], "Expense item,Site name\nA,B")).toEqual({ item: ["Expense item", "similar-meaning"] });
    // A field the tool can do without is asked about too, and "none of them" is an answer to it.
    const optional = [{ ...place, required: false }, field("day", "Ngày")];
    expect(issuesOf(bind(optional, "Site,Address,Date\nA,B,C"))).toEqual(["several"]);
    expect(bind(optional, "Site,Address,Date\nA,B,C", { place: { column: null } }).filled?.rows).toEqual([{ day: "C" }]);
  });
});

function bind(fields: SavedToolField[], text: string, choices: SavedToolBinding["fields"] = {}, extra: { maxRows?: number; skipBlank?: boolean; positions?: Map<string, "latitude"> } = {}) {
  const input: SavedToolInput = { inputId: "data-1", label: "Dữ liệu", rows: "many", maxRows: extra.maxRows ?? 500, fields };
  return bindInput({
    input, parts: [], positions: extra.positions ?? new Map(), source: profileTable(table(text)), locale: "vi",
    binding: { inputId: "data-1", sourceId: "file", fields: choices, ...(extra.skipBlank === undefined ? {} : { skipBlank: extra.skipBlank }) },
  });
}
const issuesOf = (bound: ReturnType<typeof bind>) => bound.preview.fields.flatMap((shown) => shown.issues.map((issue) => issue.code));

describe("fitting data to a tool", () => {
  it("asks about another currency and converts only by the rate given", () => {
    const text = "Chi phí (USD)\n12.50\n3";
    expect(issuesOf(bind([cost], text))).toEqual(["unit-conflict"]);
    expect(bind([cost], text).filled).toBeUndefined();
    const kept = bind([cost], text, { cost: { column: "Chi phí (USD)", convert: { how: "keep" } } });
    expect([kept.filled?.rows, kept.filled?.units.get("cost")]).toEqual([[{ cost: 12.5 }, { cost: 3 }], { kind: "currency", code: "USD" }]);
    const rated = bind([cost], text, { cost: { column: "Chi phí (USD)", convert: { how: "rate", rate: 25_000 } } });
    expect([rated.filled?.rows, rated.filled?.units.get("cost")]).toEqual([[{ cost: 312_500 }, { cost: 75_000 }], vnd]);
  });

  it("asks which unit bare numbers are in, and suggests a size only for measures", () => {
    expect(issuesOf(bind([cost], "Chi phí\n12\n13"))).toEqual(["unit-unknown"]);
    expect(bind([cost], "Chi phí\n12\n13", { cost: { column: "Chi phí", unit: vnd } }).preview.ready).toBe(true);
    const distance = field("far", "Khoảng cách", { type: "number", cell: "number", unit: { kind: "measure", symbol: "km" } });
    const [issue] = bind([distance], "Distance (miles)\n10").preview.fields[0]?.issues ?? [];
    expect(issue).toMatchObject({ code: "unit-conflict", detail: { expected: "km", found: "mi", suggestedRate: 1.609344 } });
  });

  it("does not add up two currencies in one column, whatever unit it is said to be", () => {
    const bound = bind([cost], "Chi phí\n$12\n€10", { cost: { column: "Chi phí", unit: vnd } });
    expect(bound.preview.fields[0]?.issues).toEqual([{ code: "unit-mixed", choice: false, detail: { found: "USD, EUR" } }]);
  });

  it("refuses words where amounts belong, and asks about an unclear mark, an unclear date and blanks", () => {
    expect(bind([cost], "Chi phí\n12 ₫\n13 ₫\nchưa rõ").preview.fields[0]?.issues).toEqual([
      { code: "type", choice: false, detail: { count: 1, total: 3, expected: "number", example: "chưa rõ" } },
    ]);
    const amount = field("n", "Số", { type: "number", cell: "number" });
    expect(issuesOf(bind([amount], "Số\n1.250\n3.400"))).toEqual(["decimal"]);
    expect(bind([amount], "Số\n1.250\n3.400", { n: { column: "Số", decimal: "comma" } }).filled?.rows).toEqual([{ n: 1250 }, { n: 3400 }]);
    expect(issuesOf(bind([field("day", "Ngày", { type: "date" })], "Ngày\n03/04/2027"))).toEqual(["date-order"]);
    const gaps = "Tên,Số\nA,1\nB,\nC,3";
    const both = [field("name", "Tên"), amount];
    expect(issuesOf(bind(both, gaps))).toEqual(["blank"]);
    expect(bind(both, gaps, {}, { skipBlank: true }).filled?.rows).toEqual([{ name: "A", n: 1 }, { name: "C", n: 3 }]);
  });

  it("counts only the values that do not read, in a column that reads mostly as words", () => {
    const read = field("read", "Đã đọc", { type: "boolean", cell: "boolean" });
    expect(bind([read], "Đã đọc\ncó\nđể sau\nCó").preview.fields[0]?.issues).toEqual([
      { code: "type", choice: false, detail: { count: 1, total: 3, expected: "boolean", example: "để sau" } },
    ]);
    const day = field("day", "Ngày", { type: "date" });
    expect(bind([day], "Ngày\n2027-01-02\nmai\nmốt\n2027-02-03").preview.fields[0]?.issues).toEqual([
      { code: "type", choice: false, detail: { count: 2, total: 4, expected: "date", example: "mai" } },
    ]);
    const amount = field("n", "Số", { type: "number", cell: "number" });
    expect(bind([amount], "Số\n1,5\nchưa\nrồi").preview.fields[0]?.issues).toEqual([
      { code: "type", choice: false, detail: { count: 2, total: 3, expected: "number", example: "chưa" } },
    ]);
  });

  it("reads \"rồi\" and \"chưa\" as yes and no, and shows yes and no in the reader's words", () => {
    const paid = field("paid", "Đã trả", { type: "boolean", cell: "boolean" });
    const written = bind([paid], "Đã trả\nrồi\nChưa\ncó");
    expect(written.preview.fields[0]?.issues).toEqual([]);
    expect(written.filled?.rows).toEqual([{ paid: true }, { paid: false }, { paid: true }]);
    expect(written.preview.fields[0]?.examples).toEqual([{ from: "rồi", to: "có" }, { from: "Chưa", to: "không" }, { from: "có", to: "có" }]);
    // A JSON source writes its own true and false, which are nobody's words.
    expect(bind([paid], '[{"Đã trả":true},{"Đã trả":false}]').preview.fields[0]?.examples).toEqual([
      { from: "có", to: "có" },
      { from: "không", to: "không" },
    ]);
    expect(profileColumn("Đã trả", ["rồi", "chưa"]).type).toBe("boolean");
  });

  it("reads an average as databases write it, with more decimals than anybody measures", () => {
    const averages = "avg\n2.6666666666666667\n12.3333333333333333\n0.33333333333333333333";
    const read = bind([field("n", "avg", { type: "number", cell: "number" })], averages);
    expect(read.preview.fields[0]?.issues).toEqual([]);
    expect(read.filled?.rows).toEqual([{ n: 8 / 3 }, { n: 37 / 3 }, { n: 1 / 3 }]);
    expect(table('[{"avg":2.6666666666666667}]').rows).toEqual([{ avg: 8 / 3 }]);
  });

  it("says that a number has too many digits instead of rounding it, and keeps it whole as text", () => {
    const amount = field("n", "Số", { type: "number", cell: "number" });
    const digits = (count: number, total: number) => [{ code: "digits", choice: false, detail: { count, total, expected: "number", example: "12345678901234567890" } }];
    expect(bind([amount], "Số\n12345678901234567890").preview.fields[0]?.issues).toEqual(digits(1, 1));
    expect(bind([amount], "Số\n1\n2\n12345678901234567890").preview.fields[0]?.issues).toEqual(digits(1, 3));
    expect(bind([amount], '[{"Số":1},{"Số":12345678901234567890}]').preview.fields[0]?.issues).toEqual(digits(1, 2));
    expect(bind([field("code", "Mã")], "Mã\n12345678901234567890").filled?.rows).toEqual([{ code: "12345678901234567890" }]);
  });

  it("reads a position the one way it exists on Earth, and refuses one that exists neither way", () => {
    const latitude = field("lat", "Vĩ độ", { type: "number", cell: "number" });
    const positions = new Map([["lat", "latitude" as const]]);
    expect(bind([latitude], "Latitude\n41.149\n16.054", {}, { positions }).filled?.rows).toEqual([{ lat: 41.149 }, { lat: 16.054 }]);
    expect(issuesOf(bind([latitude], "Latitude\n141.1\n16.054", {}, { positions }))).toEqual(["place"]);
  });

  it("does not draw the first part of data that is too long", () => {
    const bound = bind([field("name", "Tên")], "Tên\nA\nB\nC", {}, { maxRows: 2 });
    expect([bound.preview.overLimit, bound.preview.ready, bound.filled]).toEqual([1, false, undefined]);
  });
});

describe("a row's value among the words of a tool", () => {
  it("is found whole, inside a sentence, and with its digits grouped, and not inside another word", () => {
    const values = new RowValues();
    values.add([{ name: "An Phú", cost: 1450000, code: "7" }]);
    expect(values.trace("an  phú")).toBe("same");
    expect(values.trace("Báo cáo cho An Phú, quý 4")).toBe("contains");
    expect(values.trace("Tổng 1.450.000 ₫")).toBe("contains");
    expect(values.trace("Lan Phúc")).toBeUndefined();
    expect(values.trace("7")).toBeUndefined();
  });
});
