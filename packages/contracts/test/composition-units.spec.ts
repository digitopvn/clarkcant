import { describe, expect, it } from "vitest";

import { type CompositionDataSpec, type CompositionExpression, applyCompositionEdit, compositionUnitProblems, startCompositionDocument } from "../src/index.ts";
import { editContext } from "./composition-data-fixtures.ts";

const field = (name: string): CompositionExpression => ({ field: name });

/** A purchase priced in dollars with its shipping paid in đồng. */
function order(due: CompositionExpression, unit?: string): CompositionDataSpec {
  return {
    tables: [
      {
        key: "items", label: "Hàng", origin: "user",
        columns: [
          { key: "name", label: "Tên", type: "text" },
          { key: "price", label: "Giá", type: "number", unit: "USD" },
          { key: "tax", label: "Thuế", type: "number", unit: "$" },
          { key: "ship", label: "Phí giao", type: "number", unit: "đ" },
          { key: "local", label: "Phí trong nước", type: "number", unit: "VND" },
          { key: "quantity", label: "Số lượng", type: "number" },
          { key: "rate", label: "Tỷ giá", type: "number", unit: "đ/USD" },
          { key: "due", label: "Phải trả", type: "number", ...(unit === undefined ? {} : { unit }), calculate: due },
        ],
      },
      { key: "fees", label: "Phí khác", origin: "user", columns: [{ key: "fee", label: "Phí", type: "number", unit: "VND" }] },
    ],
  };
}
const problems = (due: CompositionExpression, unit?: string) => compositionUnitProblems(order(due, unit));

describe("amounts in two units", () => {
  it("are refused where a formula adds, subtracts or compares them, naming both", () => {
    for (const op of ["add", "subtract", "min", "max", "less", "at-most", "greater", "at-least", "equals", "not-equals"] as const) {
      const [problem, ...others] = problems({ op, args: [field("price"), field("ship")] });
      expect(others, op).toEqual([]);
      expect(problem, op).toContain('"price" in USD');
      expect(problem, op).toContain('"ship" in đ; multiply one of them by a rate');
    }
  });

  it("are found through another formula, a lookup, a total and a choice between them", () => {
    const spec = order({ op: "add", args: [field("sum"), field("ship")] });
    spec.tables[0]?.columns.push({ key: "sum", label: "Tạm tính", type: "number", calculate: { op: "add", args: [field("price"), field("tax")] } });
    expect(compositionUnitProblems(spec)).toEqual([expect.stringContaining('"sum" in USD and "ship" in đ')]);
    expect(problems({ op: "add", args: [field("price"), { lookup: { table: "fees", by: "name", field: "fee" } }] })).toHaveLength(1);
    expect(problems({ op: "subtract", args: [field("price"), { total: "sum", of: "fee", from: "fees" }] })).toEqual([expect.stringContaining('the sum of "fee" of "fees" in VND')]);
    expect(problems({ op: "if", args: [{ op: "is-empty", args: [field("ship")] }, field("price"), field("ship")] })).toHaveLength(1);
  });

  it("are refused where the result would stand in a column said to be in the other one", () => {
    expect(problems({ op: "add", args: [field("price"), field("tax")] }, "VND")).toEqual([expect.stringContaining('gives "price" in USD, and "due" is in VND')]);
  });

  it("may be multiplied and divided, which is how one becomes the other", () => {
    expect(problems({ op: "add", args: [{ op: "multiply", args: [field("price"), field("rate")] }, field("ship")] }, "VND")).toEqual([]);
    expect(problems({ op: "divide", args: [field("ship"), field("price")] })).toEqual([]);
  });

  it("are not one unit written two ways, nor a unit beside a plain number", () => {
    expect(problems({ op: "add", args: [field("price"), field("tax")] }, "USD")).toEqual([]);
    expect(problems({ op: "add", args: [field("ship"), field("local"), 5000] }, "đồng")).toEqual([]);
    expect(problems({ op: "add", args: [field("ship"), field("quantity")] })).toEqual([]);
    expect(problems({ op: "less", args: [field("ship"), 5000] })).toEqual([]);
    expect(problems({ total: "count", of: "fee", from: "fees" }, "USD")).toEqual([]);
  });

  it("are refused in a change to many rows and in an order, and nothing moves", () => {
    const spec = order(field("price"));
    const opened = startCompositionDocument(spec, { items: [{ name: "Đèn", price: 20, tax: 2, ship: 500000 }], fees: [] });
    if (!opened.ok) throw new Error(opened.problems.join());
    const refused = (edit: unknown) => {
      const outcome = applyCompositionEdit(opened.document, edit, editContext(spec));
      return outcome.ok ? "" : outcome.problem;
    };
    const copy = { name: "Gộp phí", table: "items", set: [{ field: "price", to: { op: "add", args: [field("price"), field("ship")] } }] };
    expect(refused({ kind: "transform", transform: copy })).toContain('"price" in USD and "ship" in đ');
    expect(refused({ kind: "save-transform", transform: { ...copy, set: [{ field: "price", to: field("ship") }] } })).toContain('"price" is in USD');
    expect(refused({ kind: "transform", transform: { ...copy, where: { op: "greater", args: [field("price"), field("ship")] }, set: [{ field: "price", to: 1 }] } })).toContain("which rows");
    expect(refused({ kind: "rank", table: "items", rank: { by: { op: "subtract", args: [field("price"), field("ship")] }, order: "asc", label: "Chênh" } })).toContain('the order of "items"');
  });
});
