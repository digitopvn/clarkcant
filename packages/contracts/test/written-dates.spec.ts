import { describe, expect, it } from "vitest";

import {
  type CompositionDataSpec, applyCompositionEdit, checkCompositionDataSpec, columnDateOrder, dateOrderOf, daysBetween, deriveTables, describeExpression, formatCell, isIsoDay, partText,
  readWrittenDay, rowLabel, startCompositionDocument, typedDay, writeDay,
} from "../src/index.ts";
import { editContext } from "./composition-data-fixtures.ts";

describe("reading a written day", () => {
  it("reads digits the way the writer's language orders them, and gives both days back where it orders them two ways", () => {
    expect(readWrittenDay("3/4/2026", dateOrderOf("vi"))).toEqual({ kind: "day", day: "2026-04-03" });
    expect(readWrittenDay("3/4/2026", dateOrderOf("en"))).toEqual({ kind: "either", days: ["2026-04-03", "2026-03-04"] });
    expect(readWrittenDay("4/4/2026", dateOrderOf("en"))).toEqual({ kind: "day", day: "2026-04-04" });
  });

  it("reads the only day a writing can be, whatever the order", () => {
    for (const text of ["25.4.2026", "4/25/2026", "2026-4-25", "ngày 25 tháng 4 năm 2026", "25 thg 4, 2026", "Apr 25, 2026", "25th of April 2026", "25 Apr 2026"]) {
      for (const order of ["day-first", "month-first", undefined] as const) expect(readWrittenDay(text, order), text).toEqual({ kind: "day", day: "2026-04-25" });
    }
  });

  it("makes no day out of one the calendar does not have, a year cut short or a word", () => {
    for (const text of ["31/2/2026", "2026-02-30", "3/4/26", "3/4", "hôm qua", "12 Foo 2026", ""]) expect(readWrittenDay(text), text).toEqual({ kind: "none" });
    expect([isIsoDay("2026-02-28"), isIsoDay("2026-02-30"), isIsoDay("2026-2-3")]).toEqual([true, false, false]);
  });

  it("lets one date settle the order of its column, unless two of them disagree", () => {
    expect(columnDateOrder(["03/04/2026", "25/04/2026"])).toBe("day-first");
    expect(columnDateOrder(["03/04/2026", null, "04/25/2026"])).toBe("month-first");
    expect(columnDateOrder(["25/04/2026", "04/25/2026"])).toBeUndefined();
    expect(columnDateOrder(["03/04/2026"])).toBeUndefined();
  });

  it("writes a day so that it is read back as the same one, in both languages", () => {
    expect([writeDay("2026-04-03", "vi"), writeDay("2026-04-03", "en"), typedDay("2026-04-03", "vi")]).toEqual(["3 thg 4, 2026", "Apr 3, 2026", "03/04/2026"]);
    for (const locale of ["vi", "en"] as const) {
      for (const written of [typedDay("2026-04-03", locale), writeDay("2026-04-03", locale)]) {
        expect(readWrittenDay(written, dateOrderOf(locale))).toEqual({ kind: "day", day: "2026-04-03" });
      }
    }
  });

  it("counts days across a month, a leap day and backwards", () => {
    expect([daysBetween("2026-04-03", "2026-05-01"), daysBetween("2028-02-28", "2028-03-01"), daysBetween("2026-05-01", "2026-04-03"), daysBetween("2026-04-03", "soon")]).toEqual([28, 2, -28, null]);
  });
});

const BOOKINGS: CompositionDataSpec = {
  tables: [{
    key: "stays", label: "Đặt phòng", origin: "user", rowId: "id",
    columns: [
      { key: "id", label: "Mã", type: "text" },
      { key: "from", label: "Nhận phòng", type: "date" },
      { key: "to", label: "Trả phòng", type: "date" },
      { key: "nights", label: "Số đêm", type: "number", calculate: { op: "days-between", args: [{ field: "from" }, { field: "to" }] } },
      { key: "late", label: "Sau tháng Chín", type: "boolean", calculate: { op: "greater", args: [{ field: "from" }, "2026-09-30"] } },
    ],
    roles: { label: "from" },
    rank: { by: { field: "from" }, order: "asc", label: "Sớm nhất trước" },
  }],
};
const STAYS = { stays: [{ id: "a", from: "2026-10-02", to: "2026-10-05" }, { id: "b", from: "2026-09-30", to: "2026-10-01" }, { id: "c", from: null, to: "2026-10-01" }] };

describe("a column of dates", () => {
  const opened = () => {
    const started = startCompositionDocument(BOOKINGS, STAYS);
    if (!started.ok) throw new Error(started.problems.join());
    return started.document;
  };

  it("sorts by the day, counts the days between two and compares with a day", () => {
    expect(checkCompositionDataSpec(BOOKINGS)).toEqual([]);
    const [stays] = deriveTables(BOOKINGS, opened().tables);
    expect(stays?.ranked.map((row) => row.id)).toEqual(["b", "a", "c"]);
    expect(stays?.rows.map((row) => [row.cells.nights, row.cells.late])).toEqual([[3, true], [1, false], [null, null]]);
  });

  it("is said in the reader's language, as a value, a row's name and a part in words", () => {
    const [stays] = deriveTables(BOOKINGS, opened().tables);
    const [table] = BOOKINGS.tables;
    if (stays === undefined || table === undefined || stays.rows[0] === undefined) throw new Error("no table");
    expect(formatCell("2026-10-02", { type: "date" }, "vi")).toBe("2 thg 10, 2026");
    expect(rowLabel(table, stays.rows[0], undefined, "en")).toBe("Oct 2, 2026");
    const said = partText({ sectionId: "t", definitionId: "canvas.table@1", props: {}, rows: { tables: ["stays"] } }, [stays], undefined, {}, "vi", 2000);
    expect(said).toContain("Trả phòng 5 thg 10, 2026");
    expect(said).not.toContain("2026-10");
    const names = { field: (key: string) => key, table: (key: string) => key, input: (key: string) => key };
    expect(describeExpression({ op: "days-between", args: [{ field: "from" }, "2026-10-05"] }, names, "vi")).toBe("số ngày từ from đến 5 thg 10, 2026");
  });

  it("takes no other arithmetic and no text that is not a day", () => {
    const calculated = (calculate: unknown, type = "number") => {
      const spec = structuredClone(BOOKINGS) as { tables: { columns: unknown[] }[] };
      spec.tables[0]?.columns.push({ key: "x", label: "X", type, calculate });
      return checkCompositionDataSpec(spec).join("; ");
    };
    expect(calculated({ op: "add", args: [{ field: "from" }, 7] })).toContain("add needs numbers, and part 1 holds date");
    expect(calculated({ op: "days-between", args: [{ field: "from" }, 5] })).toContain("needs dates, and part 2 holds number");
    expect(calculated({ op: "less", args: [{ field: "from" }, "1/5/2026"] }, "boolean")).toContain('"1/5/2026" is not one written as YYYY-MM-DD');
    expect(calculated({ op: "if", args: [{ field: "late" }, { field: "to" }, "2026-05-01"] }, "date")).toBe("");
  });

  it("keeps a changed day as a day and refuses what is not one", () => {
    const set = (from: unknown) => applyCompositionEdit(opened(), { kind: "set", table: "stays", row: "a", cells: { from } }, editContext(BOOKINGS));
    expect(set("2026-08-01")).toMatchObject({ ok: true, changed: true });
    expect(set("1/8/2026")).toMatchObject({ ok: false, problem: expect.stringContaining("YYYY-MM-DD") });
    const all = applyCompositionEdit(opened(), { kind: "transform", transform: { name: "Dời lịch", table: "stays", set: [{ field: "to", to: "2026-11-01" }] } }, editContext(BOOKINGS));
    expect(all).toMatchObject({ ok: true, summary: { rows: 3 } });
  });
});
