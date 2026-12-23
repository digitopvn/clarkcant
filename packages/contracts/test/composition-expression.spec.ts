import { describe, expect, it } from "vitest";

import {
  type CellValue,
  type CompositionExpression,
  type ExpressionScope,
  MAX_EXPRESSION_DEPTH,
  MAX_EXPRESSION_NODES,
  checkExpression,
  compositionFieldSchema,
  compositionExpressionSchema,
  describeExpression,
  evaluateExpression,
  expressionReads,
  expressionShapeProblem,
} from "../src/index.ts";

const scope: ExpressionScope = {
  fields: { length: "number", title: "text", done: "boolean", scene: "text" },
  inputs: { budget: "number" },
  tables: { scenes: { cost: "number", title: "text" } },
};
const row: Record<string, CellValue> = { length: 10, title: "Chợ", done: true, scene: "s1", empty: null };
const run = (expression: CompositionExpression, cells = row) =>
  evaluateExpression(expression, {
    field: (name) => cells[name] ?? null,
    input: (key) => (key === "budget" ? 500 : null),
    lookup: (_table, id, field) => (id === "s1" && field === "cost" ? 70 : null),
    total: () => 12,
  });

describe("calculations over a row", () => {
  it("works out numbers without the last digits of binary fractions", () => {
    expect(run({ op: "add", args: [0.1, 0.2] })).toBe(0.3);
    expect(run({ op: "multiply", args: [{ field: "length" }, 0.9] })).toBe(9);
    expect(run({ op: "round", args: [1.005, 2] })).toBe(1.01);
  });

  it("keeps a missing value missing instead of making up a number from it", () => {
    expect(run({ op: "multiply", args: [{ field: "empty" }, 3] })).toBeNull();
    expect(run({ op: "divide", args: [1, 0] })).toBeNull();
    expect(run({ op: "is-empty", args: [{ field: "empty" }] })).toBe(true);
    expect(run({ op: "first-filled", args: [{ field: "empty" }, 5] })).toBe(5);
  });

  it("reads another table's row, a state value and a condition", () => {
    expect(run({ lookup: { table: "scenes", by: "scene", field: "cost" } })).toBe(70);
    expect(run({ op: "if", args: [{ op: "less", args: [{ field: "length" }, { input: "budget" }] }, "trong", "vượt"] })).toBe("trong");
  });

  it("refuses names the tables do not have and says which there are", () => {
    const checked = checkExpression({ op: "multiply", args: [{ field: "duration" }, 0.9] }, scope);
    expect(checked.problems).toEqual(['there is no field "duration"; the fields are length, title, done, scene']);
  });

  it("refuses an operation on the wrong kind of value", () => {
    expect(checkExpression({ op: "multiply", args: [{ field: "title" }, 2] }, scope).problems.join()).toContain("part 1 holds text");
    expect(checkExpression({ op: "less", args: [{ field: "done" }, true] }, scope).problems.join()).toContain("cannot order true and false");
    expect(checkExpression({ op: "if", args: [{ field: "done" }, 1, "a"] }, scope).problems.join()).toContain("same kind");
  });

  it("refuses to match rows by two fields that can never be equal, which would add up to a zero that looks real", () => {
    const spent = (theirs: string, mine: string): CompositionExpression => ({ total: "sum", of: "cost", from: "scenes", matching: { theirs, mine } });
    expect(checkExpression(spent("cost", "scene"), scope).problems).toEqual([expect.stringContaining("matches number with text")]);
    expect(checkExpression(spent("cost", "id"), scope).problems).toHaveLength(1);
    expect(checkExpression(spent("title", "scene"), scope).problems).toEqual([]);
    expect(checkExpression(spent("id", "scene"), scope).problems).toEqual([]);
  });

  it("refuses text that would read differently from how it is drawn", () => {
    expect(expressionShapeProblem({ op: "join", args: [{ field: "title" }, "\u202e"] })).toContain("U+202E");
  });

  it("refuses code, unknown operations and unknown shapes", () => {
    for (const forged of [{ op: "eval", args: ["process.exit()"] }, { call: "fetch" }, { op: "add", args: [1, 2], then: 1 }, [1, 2], { field: "__proto__ x" }]) {
      expect(compositionExpressionSchema.safeParse(forged).success).toBe(false);
    }
    expect(expressionShapeProblem({ op: "eval", args: [1] })).toContain("is not an operation; use add, subtract");
  });

  it("refuses a calculation that is too deep or too large without running out of stack", () => {
    let deep: unknown = 1;
    for (let level = 0; level < 20_000; level += 1) deep = { op: "negate", args: [deep] };
    expect(expressionShapeProblem(deep)).toContain(`more than ${String(MAX_EXPRESSION_DEPTH)} deep`);
    const wide = { op: "add", args: Array.from({ length: 12 }, () => ({ op: "add", args: Array.from({ length: 12 }, () => 1) })) };
    expect(expressionShapeProblem(wide)).toContain(`more than ${String(MAX_EXPRESSION_NODES)} parts`);
  });

  it("does not find inherited names among the fields", () => {
    expect(checkExpression({ field: "constructor" }, scope).problems).toHaveLength(1);
    expect(checkExpression({ lookup: { table: "toString", by: "scene", field: "cost" } }, scope).problems).toHaveLength(1);
  });

  it("refuses the one name that would change the row instead of being written on it", () => {
    expect(compositionFieldSchema.safeParse("__proto__").success).toBe(false);
    expect(checkExpression({ field: "__proto__" }, scope).problems).toHaveLength(1);
    expect(compositionFieldSchema.safeParse("constructor").success).toBe(true);
  });

  it("says a calculation in words and lists what it reads", () => {
    const names = { field: (key: string) => (key === "length" ? "Dài" : key), table: (key: string) => key, input: (key: string) => key };
    const expression: CompositionExpression = { op: "multiply", args: [{ field: "length" }, 0.9] };
    expect(describeExpression(expression, names, "vi")).toBe("Dài × 0,9");
    expect(describeExpression({ op: "round", args: [expression] }, names, "en")).toBe("round (Dài × 0.9)");
    expect(expressionReads({ total: "sum", of: "cost", from: "scenes", matching: { theirs: "title", mine: "title" } })).toEqual({
      fields: ["title"], tables: [{ table: "scenes", field: "title" }, { table: "scenes", field: "cost" }], inputs: [],
    });
  });
});
