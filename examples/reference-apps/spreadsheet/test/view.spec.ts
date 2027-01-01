import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { matchingRows, positionOf, rowAfter } from "../widgets/main/filter.js";
import { NOTICE_LIMIT, noticeFrom, readNoticed } from "../widgets/main/noticed.js";

const NAMES = ["Tên", "Đà Lạt", "Hà Nội", "da nang", "Huế"];
const textAt = (row: number) => NAMES[row] ?? "";
const LIMITS = { rows: 2000, columns: 52 };

describe("the row filter", () => {
  it("keeps the header and the rows that hold the words, whatever their case and accents", () => {
    expect(matchingRows(5, textAt, "da")).toEqual([0, 1, 3]);
    expect(matchingRows(5, textAt, "  HÀ NỘI ")).toEqual([0, 2]);
    expect(matchingRows(5, textAt, "xyz")).toEqual([0]);
    expect(matchingRows(5, textAt, " ")).toBeNull();
  });

  it("moves the cursor over hidden rows", () => {
    const rows = [0, 1, 3];
    expect(rowAfter(rows, 1, 1)).toBe(3);
    expect(rowAfter(rows, 3, -1)).toBe(1);
    expect(rowAfter(rows, 3, 1)).toBe(3);
    // From a row the filter just hid, the next step down is the next shown row.
    expect(rowAfter(rows, 2, 1)).toBe(3);
    expect(rowAfter(rows, 2, -1)).toBe(1);
    expect(rowAfter(null, 7, 1)).toBe(8);
    expect(positionOf(rows, 3)).toBe(2);
    expect(positionOf(rows, 9)).toBe(2);
    expect(positionOf(null, 9)).toBe(9);
  });
});

describe("the note Clark leaves beside a sheet", () => {
  it("is Clark's words as one bounded paragraph, with the cells it is about", () => {
    expect(noticeFrom({ text: "  Gemini\u202E chiếm\n63%  ", range: "b2:b3" }, 1, LIMITS)).toEqual({
      note: { text: "Gemini chiếm 63%", sheet: 1, range: "B2:B3" },
    });
    expect(noticeFrom({ text: "x".repeat(NOTICE_LIMIT + 50) }, 0, LIMITS).note?.text).toHaveLength(NOTICE_LIMIT);
  });

  it("is refused without words or with cells the sheet cannot hold", () => {
    expect(noticeFrom({ text: " \u0007 " }, 0, LIMITS)).toEqual({ problem: "empty" });
    expect(noticeFrom({ text: "a", range: "ZZZ1" }, 0, LIMITS)).toEqual({ problem: "range" });
  });

  it("is read back from saved state only when it is one", () => {
    expect(readNoticed({ text: "a", sheet: 2, range: "A1" }, LIMITS)).toEqual({ text: "a", sheet: 2, range: "A1" });
    expect(readNoticed({ sheet: 0 }, LIMITS)).toBeNull();
    expect(readNoticed(null, LIMITS)).toBeNull();
  });

  it("is declared as an action Clark may call, kept in the widget's state", () => {
    const definition = JSON.parse(readFileSync(new URL("../widgets/main/widget.json", import.meta.url), "utf8")) as {
      offeredActions: { name: string; inputSchema: { required: string[] } }[];
      stateSchema: { properties: Record<string, unknown> };
    };
    expect(definition.offeredActions.find((action) => action.name === "notice")?.inputSchema.required).toEqual(["text"]);
    expect(definition.stateSchema.properties).toHaveProperty("noticed");
  });
});
