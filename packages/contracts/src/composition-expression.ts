import { z } from "zod";

import { hiddenCharacterProblem } from "./text-rules.ts";
import { daysBetween, isIsoDay, writeDay } from "./written-dates.ts";

/**
 * Calculations over a composed surface's own rows.
 *
 * A person says "shorten every scene by 10%" and a model writes that down as one of these: a small tree of named
 * operations over the fields of a table the surface already holds. It is data the host reads, never code it runs. The
 * operations are the whole vocabulary, there is no loop, no name lookup outside the tables and no way to call anything,
 * so the most an expression can cost is its own size times the number of rows it is applied to.
 *
 * The same functions run on the page and on the node: the page to show a preview and to follow a drag, the node to
 * decide what is kept.
 */

export type CellValue = string | number | boolean | null;

export const EXPRESSION_MATH_OPS = ["add", "subtract", "multiply", "divide", "min", "max", "round", "floor", "ceil", "abs", "negate"] as const;
export const EXPRESSION_COMPARE_OPS = ["equals", "not-equals", "less", "at-most", "greater", "at-least"] as const;
export const EXPRESSION_LOGIC_OPS = ["and", "or", "not", "if", "is-empty", "first-filled"] as const;
export const EXPRESSION_TEXT_OPS = ["join"] as const;
/** The whole of what is worked out from dates: how many days lie from the first to the second. */
export const EXPRESSION_DATE_OPS = ["days-between"] as const;
export const EXPRESSION_OPS = [...EXPRESSION_MATH_OPS, ...EXPRESSION_COMPARE_OPS, ...EXPRESSION_LOGIC_OPS, ...EXPRESSION_TEXT_OPS, ...EXPRESSION_DATE_OPS] as const;
export type ExpressionOp = (typeof EXPRESSION_OPS)[number];
export const EXPRESSION_TOTALS = ["sum", "average", "min", "max", "count"] as const;
export type ExpressionTotal = (typeof EXPRESSION_TOTALS)[number];

export const MAX_EXPRESSION_DEPTH = 8;
export const MAX_EXPRESSION_NODES = 64;
export const MAX_EXPRESSION_ARGS = 12;
export const MAX_EXPRESSION_TEXT = 200;

export type CompositionExpression =
  | CellValue
  /** A field of the same row. */
  | { field: string }
  /** A number, text or true/false the surface's own controls hold, by its state key. */
  | { input: string }
  | { op: ExpressionOp; args: CompositionExpression[] }
  /** A field of one row of another table: the row whose id is in this row's `by` field. */
  | { lookup: { table: string; by: string; field: string } }
  /** One number over many rows: of this table, or of the rows of `from` whose `theirs` equals this row's `mine`. */
  | { total: ExpressionTotal; of?: string; from?: string; matching?: { theirs: string; mine: string } };

/** A date is kept as text, `YYYY-MM-DD`, and is a kind of its own so nothing adds one up or compares it with a word. */
export type ValueType = "text" | "number" | "boolean" | "date" | "empty";

/** The id of a row, readable as a field wherever a row is. */
export const ROW_ID_FIELD = "id";

/** `__proto__` is no field: writing it on a row would change the row itself and lose the value. */
const FIELD = /^(?!__proto__$)[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u;
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/u;
export const compositionFieldSchema = z.string().regex(FIELD, "a field is a short name of letters, digits, _, - or .");
export const compositionTableKeySchema = z.string().regex(NAME, "a table key is a short name of letters, digits, _ or -");

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * How big a value is, counted without recursion, so a tree nested thousands deep is refused instead of overflowing the
 * reader that measures it.
 */
function measured(root: unknown): { depth: number; nodes: number } {
  let depth = 0;
  let nodes = 0;
  const waiting: { value: unknown; depth: number }[] = [{ value: root, depth: 1 }];
  while (waiting.length > 0 && nodes <= MAX_EXPRESSION_NODES && depth <= MAX_EXPRESSION_DEPTH) {
    const next = waiting.pop();
    if (next === undefined) break;
    nodes += 1;
    depth = Math.max(depth, next.depth);
    if (isRecord(next.value) && Array.isArray(next.value.args)) {
      for (const arg of next.value.args.slice(0, MAX_EXPRESSION_NODES + 1)) waiting.push({ value: arg, depth: next.depth + 1 });
    }
  }
  return { depth, nodes };
}

/** Why something is not an expression at all, before its fields are looked up. Undefined when its shape is right. */
export function expressionShapeProblem(value: unknown): string | undefined {
  const size = measured(value);
  if (size.depth > MAX_EXPRESSION_DEPTH) return `the calculation is nested more than ${String(MAX_EXPRESSION_DEPTH)} deep`;
  if (size.nodes > MAX_EXPRESSION_NODES) return `the calculation has more than ${String(MAX_EXPRESSION_NODES)} parts`;
  return shapeProblem(value);
}

function shapeProblem(value: unknown): string | undefined {
  if (value === null || typeof value === "boolean") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? undefined : "a number in the calculation is not finite";
  if (typeof value === "string") {
    const hidden = hiddenCharacterProblem(value, { lineBreaks: true });
    if (hidden !== undefined) return `text in a calculation ${hidden}`;
    return value.length > MAX_EXPRESSION_TEXT ? `text in a calculation is at most ${String(MAX_EXPRESSION_TEXT)} characters` : undefined;
  }
  if (!isRecord(value)) return "a calculation is a value, {field}, {input}, {op,args}, {lookup} or {total}";
  const keys = Object.keys(value);
  const only = (...allowed: string[]) => keys.filter((key) => !allowed.includes(key));
  if ("field" in value) {
    if (only("field").length > 0) return `{field} takes nothing else, not ${only("field").join(", ")}`;
    return typeof value.field === "string" && FIELD.test(value.field) ? undefined : "{field} needs the name of a field";
  }
  if ("input" in value) {
    if (only("input").length > 0) return `{input} takes nothing else, not ${only("input").join(", ")}`;
    return typeof value.input === "string" && FIELD.test(value.input) ? undefined : "{input} needs the name of a state value";
  }
  if ("lookup" in value) {
    const lookup = value.lookup;
    if (only("lookup").length > 0 || !isRecord(lookup)) return '{lookup} is {"lookup":{"table","by","field"}}';
    if (Object.keys(lookup).some((key) => !["table", "by", "field"].includes(key))) return "{lookup} takes only table, by and field";
    if (typeof lookup.table !== "string" || !NAME.test(lookup.table)) return "{lookup} needs a table";
    if (typeof lookup.by !== "string" || !FIELD.test(lookup.by) || typeof lookup.field !== "string" || !FIELD.test(lookup.field)) {
      return '{lookup} needs "by", the field of this row that holds the other row\'s id, and the "field" to read';
    }
    return undefined;
  }
  if ("total" in value) {
    if (only("total", "of", "from", "matching").length > 0) return `{total} does not take ${only("total", "of", "from", "matching").join(", ")}`;
    if (!(EXPRESSION_TOTALS as readonly unknown[]).includes(value.total)) return `{total} is one of ${EXPRESSION_TOTALS.join(", ")}`;
    if (value.total !== "count" && (typeof value.of !== "string" || !FIELD.test(value.of))) return `{total:"${String(value.total)}"} needs "of", the field to add up`;
    if (value.of !== undefined && (typeof value.of !== "string" || !FIELD.test(value.of))) return '{total} "of" is a field name';
    if (value.from !== undefined && (typeof value.from !== "string" || !NAME.test(value.from))) return '{total} "from" is a table key';
    if (value.matching !== undefined) {
      const matching = value.matching;
      if (!isRecord(matching) || Object.keys(matching).length !== 2 || typeof matching.theirs !== "string" || !FIELD.test(matching.theirs) ||
          typeof matching.mine !== "string" || !FIELD.test(matching.mine)) {
        return '{total} "matching" is {"theirs","mine"}: a field of the rows added up and the field of this row it must equal';
      }
    }
    return undefined;
  }
  if ("op" in value) {
    if (only("op", "args").length > 0) return `{op} takes only args, not ${only("op", "args").join(", ")}`;
    if (!(EXPRESSION_OPS as readonly unknown[]).includes(value.op)) return `"${String(value.op).slice(0, 40)}" is not an operation; use ${EXPRESSION_OPS.join(", ")}`;
    if (!Array.isArray(value.args) || value.args.length === 0 || value.args.length > MAX_EXPRESSION_ARGS) {
      return `${String(value.op)} needs 1 to ${String(MAX_EXPRESSION_ARGS)} args`;
    }
    for (const arg of value.args as unknown[]) {
      const problem = shapeProblem(arg);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }
  return `a calculation does not have ${keys.slice(0, 4).join(", ") || "an empty object"}; use {field}, {input}, {op,args}, {lookup} or {total}`;
}

export const compositionExpressionSchema = z.custom<CompositionExpression>().superRefine((value, context) => {
  const problem = expressionShapeProblem(value);
  if (problem !== undefined) context.addIssue({ code: "custom", message: problem });
});

/** What an expression may read, for checking it before it meets a row. */
export interface ExpressionScope {
  /** Fields of the row's own table and what they hold. */
  fields: Readonly<Record<string, ValueType>>;
  inputs: Readonly<Record<string, ValueType>>;
  tables: Readonly<Record<string, Readonly<Record<string, ValueType>>>>;
}

const BESIDE_A_DATE: ReadonlySet<ExpressionOp> = new Set([...EXPRESSION_COMPARE_OPS, "if", "first-filled"]);
/** Text that stands for a date where one is wanted: a day written `YYYY-MM-DD`, or the value a control holds. */
export const canBeDate = (node: CompositionExpression): boolean => isIsoDay(node) || (typeof node === "object" && node !== null && "input" in node);

const named = (names: readonly string[]) => (names.length === 0 ? "nothing" : names.slice(0, 24).join(", "));

/**
 * What an expression produces, and every reason it cannot be used with these fields.
 *
 * A name the tables do not have, and an operation given the wrong kind of value, are both refused here with what is
 * available, so a model or a person can correct the calculation instead of guessing why nothing changed.
 */
export function checkExpression(expression: CompositionExpression, scope: ExpressionScope): { type: ValueType; problems: string[] } {
  const shape = expressionShapeProblem(expression);
  if (shape !== undefined) return { type: "empty", problems: [shape] };
  const problems: string[] = [];
  const typeOf = (node: CompositionExpression): ValueType => {
    if (node === null) return "empty";
    if (typeof node === "number") return "number";
    if (typeof node === "string") return "text";
    if (typeof node === "boolean") return "boolean";
    if ("field" in node) {
      const type = node.field === ROW_ID_FIELD ? "text" : Object.hasOwn(scope.fields, node.field) ? scope.fields[node.field] : undefined;
      if (type === undefined) problems.push(`there is no field "${node.field}"; the fields are ${named(Object.keys(scope.fields))}`);
      return type ?? "empty";
    }
    if ("input" in node) {
      const type = Object.hasOwn(scope.inputs, node.input) ? scope.inputs[node.input] : undefined;
      if (type === undefined) problems.push(`there is no state value "${node.input}"; the values are ${named(Object.keys(scope.inputs))}`);
      return type ?? "empty";
    }
    if ("lookup" in node) {
      const table = Object.hasOwn(scope.tables, node.lookup.table) ? scope.tables[node.lookup.table] : undefined;
      if (table === undefined) {
        problems.push(`there is no table "${node.lookup.table}"; the tables are ${named(Object.keys(scope.tables))}`);
        return "empty";
      }
      if (node.lookup.by !== ROW_ID_FIELD && !Object.hasOwn(scope.fields, node.lookup.by)) {
        problems.push(`there is no field "${node.lookup.by}" to find the other row by; the fields are ${named(Object.keys(scope.fields))}`);
      }
      const type = node.lookup.field === ROW_ID_FIELD ? "text" : Object.hasOwn(table, node.lookup.field) ? table[node.lookup.field] : undefined;
      if (type === undefined) problems.push(`"${node.lookup.table}" has no field "${node.lookup.field}"; its fields are ${named(Object.keys(table))}`);
      return type ?? "empty";
    }
    if ("total" in node) {
      const table = node.from === undefined ? scope.fields : Object.hasOwn(scope.tables, node.from) ? scope.tables[node.from] : undefined;
      if (table === undefined) {
        problems.push(`there is no table "${String(node.from)}"; the tables are ${named(Object.keys(scope.tables))}`);
        return "number";
      }
      if (node.of !== undefined) {
        const type = Object.hasOwn(table, node.of) ? table[node.of] : undefined;
        if (type === undefined) problems.push(`there is no field "${node.of}" to add up; the fields are ${named(Object.keys(table))}`);
        else if (node.total !== "count" && type !== "number") problems.push(`"${node.of}" holds ${type}, so it has no ${node.total}`);
      }
      if (node.matching !== undefined) {
        if (node.matching.theirs !== ROW_ID_FIELD && !Object.hasOwn(table, node.matching.theirs)) problems.push(`there is no field "${node.matching.theirs}" to match on; the fields are ${named(Object.keys(table))}`);
        if (node.matching.mine !== ROW_ID_FIELD && !Object.hasOwn(scope.fields, node.matching.mine)) problems.push(`there is no field "${node.matching.mine}" to match with; the fields are ${named(Object.keys(scope.fields))}. For the rows that hold one value, total a calculated column of theirs such as {"op":"if","args":[{"op":"equals","args":[{"field":"${node.matching.theirs}"},"${node.matching.mine}"]},${node.of === undefined ? "1" : `{"field":"${node.of}"}`},0]}`);
        // 1 and "1" are never the same value, so such a total would be a 0 that looks like an answer.
        const kindIn = (fields: Readonly<Record<string, ValueType>>, field: string) => (Object.hasOwn(fields, field) ? fields[field] : field === ROW_ID_FIELD ? "text" : undefined);
        const [theirs, mine] = [kindIn(table, node.matching.theirs), kindIn(scope.fields, node.matching.mine)];
        if (theirs !== undefined && mine !== undefined && theirs !== mine) problems.push(`{total} matches ${theirs} with ${mine} ("${node.matching.theirs}" with "${node.matching.mine}"), which are never the same; give both fields one type`);
      }
      return "number";
    }
    const args = node.args.map(typeOf);
    // Beside a date, a day written out in the calculation is that day, and so is what a date control holds.
    if (node.op === "days-between" || (BESIDE_A_DATE.has(node.op) && args.includes("date"))) {
      node.args.forEach((arg, index) => {
        if (args[index] !== "text" || (node.op === "if" && index === 0)) return;
        if (canBeDate(arg)) args[index] = "date";
        else if (typeof arg === "string") {
          problems.push(`${node.op} needs a date, and "${arg.slice(0, 40)}" is not one written as YYYY-MM-DD`);
          args[index] = "date";
        }
      });
    }
    const every = (wanted: ValueType, what: string) => {
      args.forEach((type, index) => {
        if (type !== wanted && type !== "empty") problems.push(`${node.op} needs ${what}, and part ${String(index + 1)} holds ${type}`);
      });
    };
    const count = (least: number, most: number, what: string) => {
      if (args.length < least || args.length > most) problems.push(`${node.op} takes ${what}, not ${String(args.length)}`);
    };
    switch (node.op) {
      case "add":
      case "multiply":
      case "min":
      case "max":
        count(2, MAX_EXPRESSION_ARGS, "two or more numbers");
        every("number", "numbers");
        return "number";
      case "subtract":
      case "divide":
        count(2, 2, "two numbers");
        every("number", "numbers");
        return "number";
      case "round":
        count(1, 2, "a number and how many decimals to keep");
        every("number", "numbers");
        return "number";
      case "floor":
      case "ceil":
      case "abs":
      case "negate":
        count(1, 1, "one number");
        every("number", "a number");
        return "number";
      case "equals":
      case "not-equals":
      case "less":
      case "at-most":
      case "greater":
      case "at-least": {
        count(2, 2, "two values");
        const [left, right] = args;
        if (left !== undefined && right !== undefined && left !== right && left !== "empty" && right !== "empty") {
          problems.push(`${node.op} compares ${left} with ${right}, which are never the same kind`);
        }
        if (node.op !== "equals" && node.op !== "not-equals" && (left === "boolean" || right === "boolean")) problems.push(`${node.op} cannot order true and false`);
        return "boolean";
      }
      case "and":
      case "or":
        count(2, MAX_EXPRESSION_ARGS, "two or more conditions");
        every("boolean", "conditions");
        return "boolean";
      case "not":
        count(1, 1, "one condition");
        every("boolean", "a condition");
        return "boolean";
      case "is-empty":
        count(1, 1, "one value");
        return "boolean";
      case "if": {
        count(3, 3, "a condition, a value and another value");
        if (args[0] !== undefined && args[0] !== "boolean" && args[0] !== "empty") problems.push(`if needs a condition first, not ${args[0]}`);
        return sameType(node.op, args.slice(1), problems);
      }
      case "first-filled":
        count(2, MAX_EXPRESSION_ARGS, "two or more values");
        return sameType(node.op, args, problems);
      case "join":
        return "text";
      case "days-between":
        count(2, 2, "two dates, the earlier one first");
        every("date", "dates");
        return "number";
    }
  };
  return { type: typeOf(expression), problems: [...new Set(problems)] };
}

function sameType(op: string, types: readonly ValueType[], problems: string[]): ValueType {
  const kinds = [...new Set(types.filter((type) => type !== "empty"))];
  if (kinds.length > 1) problems.push(`${op} gives ${kinds.join(" or ")}; every outcome has to be the same kind`);
  return kinds[0] ?? "empty";
}

/** What an expression reads while it is being worked out for one row. */
export interface ExpressionEnvironment {
  field: (name: string) => CellValue;
  input: (key: string) => CellValue;
  lookup: (table: string, rowId: CellValue, field: string) => CellValue;
  total: (total: ExpressionTotal, of: string | undefined, from: string | undefined, matching: { theirs: string; mine: CellValue } | undefined) => CellValue;
}

/**
 * The same arithmetic everywhere, without the last digits of binary fractions: 0.1 + 0.2 is 0.3.
 *
 * A whole number has no such digits, so all of it is kept: a sum in đồng, an order number. A large amount with a
 * fraction keeps as many digits as a number can hold.
 */
export function tidyNumber(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const tidy = Number.isSafeInteger(value) ? value : Number(value.toPrecision(Math.abs(value) >= 1e9 ? 15 : 12));
  return Object.is(tidy, -0) ? 0 : tidy;
}

/**
 * Work an expression out for one row.
 *
 * A missing value stays missing: a cost worked out from a duration nobody gave is empty, never a number that looks
 * real. Dividing by zero and anything else without a finite result is empty for the same reason.
 */
export function evaluateExpression(expression: CompositionExpression, environment: ExpressionEnvironment): CellValue {
  if (expression === null || typeof expression !== "object") return expression;
  if ("field" in expression) return environment.field(expression.field);
  if ("input" in expression) return environment.input(expression.input);
  if ("lookup" in expression) {
    const id = environment.field(expression.lookup.by);
    return id === null ? null : environment.lookup(expression.lookup.table, id, expression.lookup.field);
  }
  if ("total" in expression) {
    const matching = expression.matching === undefined ? undefined : { theirs: expression.matching.theirs, mine: environment.field(expression.matching.mine) };
    if (matching !== undefined && matching.mine === null) return null;
    return environment.total(expression.total, expression.of, expression.from, matching);
  }
  const { op, args } = expression;
  const at = (index: number): CellValue => evaluateExpression(args[index] ?? null, environment);
  switch (op) {
    case "is-empty": {
      const value = at(0);
      return value === null || value === "";
    }
    case "if": {
      const condition = at(0);
      return condition === null ? null : condition === true ? at(1) : at(2);
    }
    case "first-filled": {
      for (let index = 0; index < args.length; index += 1) {
        const value = at(index);
        if (value !== null && value !== "") return value;
      }
      return null;
    }
    case "join": {
      const parts = args.map((_, index) => at(index));
      if (parts.some((part) => part === null)) return null;
      return parts.map(String).join("").slice(0, MAX_EXPRESSION_TEXT);
    }
    case "days-between": {
      const [from, to] = [at(0), at(1)];
      return typeof from === "string" && typeof to === "string" ? daysBetween(from, to) : null;
    }
    case "and":
    case "or": {
      const parts = args.map((_, index) => at(index));
      if (op === "and" ? parts.includes(false) : parts.includes(true)) return op === "or";
      return parts.includes(null) ? null : op === "and";
    }
    case "not": {
      const value = at(0);
      return typeof value === "boolean" ? !value : null;
    }
    case "equals":
    case "not-equals": {
      const [left, right] = [at(0), at(1)];
      if (left === null || right === null) return null;
      return (left === right) === (op === "equals");
    }
    case "less":
    case "at-most":
    case "greater":
    case "at-least": {
      const [left, right] = [at(0), at(1)];
      if (left === null || right === null || typeof left !== typeof right) return null;
      if (op === "less") return left < right;
      if (op === "at-most") return left <= right;
      return op === "greater" ? left > right : left >= right;
    }
    default: {
      const numbers: number[] = [];
      for (let index = 0; index < args.length; index += 1) {
        const value = at(index);
        if (typeof value !== "number") return null;
        numbers.push(value);
      }
      return arithmetic(op, numbers);
    }
  }
}

function arithmetic(op: (typeof EXPRESSION_MATH_OPS)[number], numbers: readonly number[]): number | null {
  const [first = Number.NaN, second = Number.NaN] = numbers;
  switch (op) {
    case "add": return tidyNumber(numbers.reduce((sum, value) => sum + value, 0));
    case "multiply": return tidyNumber(numbers.reduce((product, value) => product * value, 1));
    case "subtract": return tidyNumber(first - second);
    case "divide": return tidyNumber(first / second);
    case "min": return tidyNumber(Math.min(...numbers));
    case "max": return tidyNumber(Math.max(...numbers));
    case "floor": return tidyNumber(Math.floor(first));
    case "ceil": return tidyNumber(Math.ceil(first));
    case "abs": return tidyNumber(Math.abs(first));
    case "negate": return tidyNumber(-first);
    case "round": {
      const decimals = numbers.length > 1 ? Math.min(6, Math.max(0, Math.trunc(second))) : 0;
      const scale = 10 ** decimals;
      // Rounded on the tidied product, so 1.005 at two decimals is 1.01 rather than the 1 its binary form would give.
      const scaled = tidyNumber(first * scale);
      return scaled === null ? null : tidyNumber(Math.sign(scaled) * Math.round(Math.abs(scaled)) / scale);
    }
  }
}

/** Every field, table and state value an expression reads, for ordering calculated columns and finding circles. */
export function expressionReads(expression: CompositionExpression): { fields: string[]; tables: { table: string; field?: string }[]; inputs: string[] } {
  const fields = new Set<string>();
  const inputs = new Set<string>();
  const tables: { table: string; field?: string }[] = [];
  const walk = (node: CompositionExpression) => {
    if (node === null || typeof node !== "object") return;
    if ("field" in node) fields.add(node.field);
    else if ("input" in node) inputs.add(node.input);
    else if ("lookup" in node) {
      fields.add(node.lookup.by);
      tables.push({ table: node.lookup.table, field: node.lookup.field });
    } else if ("total" in node) {
      if (node.matching !== undefined) {
        fields.add(node.matching.mine);
        if (node.from === undefined) fields.add(node.matching.theirs);
        else tables.push({ table: node.from, field: node.matching.theirs });
      }
      if (node.of !== undefined) {
        if (node.from === undefined) fields.add(node.of);
        else tables.push({ table: node.from, field: node.of });
      } else if (node.from !== undefined) tables.push({ table: node.from });
    } else node.args.forEach(walk);
  };
  walk(expression);
  return { fields: [...fields], tables, inputs: [...inputs] };
}

type TotalNode = Extract<CompositionExpression, { total: ExpressionTotal }>;

/** Every total an expression adds up, wherever in it that happens. */
export function expressionTotals(expression: CompositionExpression): TotalNode[] {
  if (expression === null || typeof expression !== "object") return [];
  if ("total" in expression) return [expression];
  return "op" in expression ? expression.args.flatMap(expressionTotals) : [];
}

const SYMBOL: Partial<Record<ExpressionOp, string>> = {
  add: "+", subtract: "−", multiply: "×", divide: "÷", equals: "=", "not-equals": "≠", less: "<", "at-most": "≤", greater: ">", "at-least": "≥",
};
const WORDS = {
  en: {
    round: "round", floor: "round down", ceil: "round up", abs: "size of", negate: "minus", min: "smallest of", max: "largest of",
    and: " and ", or: " or ", not: "not", "is-empty": "is empty", if: "if", then: "then", else: "otherwise", "first-filled": "first given of", days: "days from", to: "to",
    sum: "sum of", average: "average of", count: "number of rows", totalMin: "lowest", totalMax: "highest", of: "of", in: "in", empty: "empty", yes: "yes", no: "no",
  },
  vi: {
    round: "làm tròn", floor: "làm tròn xuống", ceil: "làm tròn lên", abs: "độ lớn của", negate: "trừ", min: "số nhỏ nhất trong", max: "số lớn nhất trong",
    and: " và ", or: " hoặc ", not: "không phải", "is-empty": "đang trống", if: "nếu", then: "thì", else: "nếu không thì", "first-filled": "giá trị có trước trong", days: "số ngày từ", to: "đến",
    sum: "tổng", average: "trung bình", count: "số dòng", totalMin: "thấp nhất", totalMax: "cao nhất", of: "của", in: "trong", empty: "trống", yes: "có", no: "không",
  },
} as const;
export type ExpressionLocale = keyof typeof WORDS;

export interface ExpressionNames {
  field: (key: string, table?: string) => string;
  table: (key: string) => string;
  input: (key: string) => string;
}

/** An expression in words and signs, so what a preview is about to do can be read without knowing its form. */
export function describeExpression(expression: CompositionExpression, names: ExpressionNames, locale: ExpressionLocale): string {
  const words = WORDS[locale];
  const number = (value: number) => value.toLocaleString(locale === "vi" ? "vi-VN" : "en-US", { maximumFractionDigits: 6 });
  const say = (node: CompositionExpression, nested: boolean): string => {
    if (node === null) return words.empty;
    if (typeof node === "number") return number(node);
    if (typeof node === "boolean") return node ? words.yes : words.no;
    if (typeof node === "string") return isIsoDay(node) ? writeDay(node, locale) : `“${node}”`;
    if ("field" in node) return names.field(node.field);
    if ("input" in node) return names.input(node.input);
    if ("lookup" in node) return `${names.field(node.lookup.field, node.lookup.table)} ${words.of} ${names.field(node.lookup.by)}`;
    if ("total" in node) {
      const what = node.total === "count" ? words.count : `${node.total === "min" ? words.totalMin : node.total === "max" ? words.totalMax : words[node.total]} ${names.field(node.of ?? "", node.from)}`;
      return node.from === undefined ? what : `${what} ${words.in} ${names.table(node.from)}`;
    }
    const symbol = SYMBOL[node.op];
    if (symbol !== undefined) {
      const text = node.args.map((arg) => say(arg, true)).join(` ${symbol} `);
      return nested ? `(${text})` : text;
    }
    const args = node.args.map((arg) => say(arg, false));
    if (node.op === "and" || node.op === "or") return `(${node.args.map((arg) => say(arg, true)).join(words[node.op])})`;
    if (node.op === "days-between") return `${words.days} ${args[0] ?? ""} ${words.to} ${args[1] ?? ""}`;
    if (node.op === "is-empty") return `${args[0] ?? ""} ${words["is-empty"]}`;
    if (node.op === "if") return `${words.if} ${args[0] ?? ""} ${words.then} ${args[1] ?? ""}, ${words.else} ${args[2] ?? ""}`;
    if (node.op === "join") return node.args.map((arg) => say(arg, true)).join(" & ");
    return `${words[node.op as "round"]} (${args.join("; ")})`;
  };
  return say(expression, false);
}
