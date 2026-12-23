import type { CompositionExpression, ExpressionOp } from "./composition-expression.ts";
import type { CompositionDataSpec, CompositionTable, CompositionTransform, TableRank } from "./composition-tables.ts";
import { type NamedUnit, unitKey, unitNamed } from "./units.ts";

/**
 * Whether a formula puts amounts in different units together.
 *
 * 20 USD and 500,000 VND have no sum, and a number that comes out anyway looks finished. So a formula that adds,
 * subtracts or compares amounts in two units is refused when it is made, and so is one whose result stands in a column
 * said to be in another unit. Multiplying and dividing are how an amount is converted, so what comes out of them is in
 * whatever unit the formula's maker says it is, and a plain number fits beside any unit.
 *
 * It is asked where a formula is made and not where a surface is read, so one that was kept before still opens.
 */

/** Operations whose parts have to be in one unit. The value of `if` and of `first-filled` is one of its parts. */
const TOGETHER: Partial<Record<ExpressionOp, string>> = {
  add: "adds", subtract: "subtracts", min: "compares", max: "compares",
  equals: "compares", "not-equals": "compares", less: "compares", "at-most": "compares", greater: "compares", "at-least": "compares",
  if: "gives either", "first-filled": "gives either",
};
/** What these give is in the unit of what they are given. */
const KEEPS_UNIT: ReadonlySet<ExpressionOp> = new Set(["add", "subtract", "min", "max", "if", "first-filled", "round", "floor", "ceil", "abs", "negate"]);

interface Amount {
  /** What the person or the model calls it: a field, or a field of another table. */
  name: string;
  /** The unit as it was written. */
  said: string;
  unit: NamedUnit;
}

const keyOf = (unit: NamedUnit): string => unitKey(unit).toLowerCase().normalize("NFC");
const amount = (name: string, said: string | undefined): Amount | undefined => {
  const unit = said === undefined ? undefined : unitNamed(said);
  return unit === undefined || said === undefined ? undefined : { name, said, unit };
};
const both = (left: Amount, right: Amount, word: string): string => `${left.name} in ${left.said} ${word} ${right.name} in ${right.said}`;
const REMEDY = "multiply one of them by a rate first, and write one unit the same way everywhere";

function reader(spec: CompositionDataSpec) {
  const problems: string[] = [];
  const column = (table: string, field: string) => spec.tables.find((entry) => entry.key === table)?.columns.find((entry) => entry.key === field);
  /** The unit of a column: the one it says, or the one its own formula leads to. A circle has none and is refused elsewhere. */
  const unitIn = (table: string, field: string, name: string, through: ReadonlySet<string>): Amount | undefined => {
    const found = column(table, field);
    const at = `${table}.${field}`;
    if (found === undefined || found.type !== "number") return undefined;
    if (found.unit !== undefined) return amount(name, found.unit);
    if (found.calculate === undefined || through.has(at)) return undefined;
    // Its own problems are reported for that column, not again for each one that reads it.
    const behind = read(table, found.calculate, new Set([...through, at]), []);
    return behind === undefined ? undefined : { ...behind, name };
  };
  const read = (table: string, node: CompositionExpression, through: ReadonlySet<string>, found: string[]): Amount | undefined => {
    if (node === null || typeof node !== "object" || "input" in node) return undefined;
    if ("field" in node) return unitIn(table, node.field, `"${node.field}"`, through);
    if ("lookup" in node) return unitIn(node.lookup.table, node.lookup.field, `"${node.lookup.field}" of "${node.lookup.table}"`, through);
    if ("total" in node) {
      if (node.of === undefined || node.total === "count") return undefined;
      return unitIn(node.from ?? table, node.of, `the ${node.total} of "${node.of}"${node.from === undefined ? "" : ` of "${node.from}"`}`, through);
    }
    const args = node.args.map((arg) => read(table, arg, through, found));
    const verb = TOGETHER[node.op];
    // A condition and a number of decimals are not amounts beside the others.
    const beside = (node.op === "if" ? args.slice(1) : args).filter((arg) => arg !== undefined);
    const [first] = beside;
    if (first !== undefined && verb !== undefined) {
      const other = beside.find((arg) => keyOf(arg.unit) !== keyOf(first.unit));
      if (other !== undefined) {
        found.push(`${node.op} ${verb} ${both(first, other, verb === "gives either" ? "or" : verb === "compares" ? "with" : "and")}; ${REMEDY}`);
        return undefined;
      }
    }
    return KEEPS_UNIT.has(node.op) ? first : undefined;
  };
  return {
    problems,
    /** Check one formula, and the unit of what holds its result when it has one. */
    check: (where: string, table: string, expression: CompositionExpression, into?: { name: string; unit: string | undefined }) => {
      const found: string[] = [];
      const result = read(table, expression, new Set(), found);
      const target = into === undefined ? undefined : amount(into.name, into.unit);
      if (result !== undefined && target !== undefined && keyOf(result.unit) !== keyOf(target.unit)) {
        found.push(`it gives ${result.name} in ${result.said}, and ${target.name} is in ${target.said}; ${REMEDY}`);
      }
      problems.push(...found.map((problem) => `${where}: ${problem}`));
    },
  };
}

type Reader = ReturnType<typeof reader>;

function checkInto(work: Reader, table: CompositionTable, transform: CompositionTransform): void {
  const at = `“${transform.name}”`;
  if (transform.where !== undefined) work.check(`${at}, which rows`, table.key, transform.where);
  for (const { field, to } of transform.set) {
    work.check(`${at}, "${field}"`, table.key, to, { name: `"${field}"`, unit: table.columns.find((column) => column.key === field)?.unit });
  }
}

/** Every formula of a specification that puts two units together, with words that name both. */
export function compositionUnitProblems(spec: CompositionDataSpec): string[] {
  const work = reader(spec);
  for (const table of spec.tables) {
    for (const column of table.columns) {
      if (column.calculate !== undefined) work.check(`table "${table.key}", "${column.key}"`, table.key, column.calculate, { name: `"${column.key}"`, unit: column.unit });
    }
    if (table.rank !== undefined) work.check(`the order of "${table.key}"`, table.key, table.rank.by);
  }
  for (const transform of spec.transforms ?? []) {
    const table = spec.tables.find((entry) => entry.key === transform.table);
    if (table !== undefined) checkInto(work, table, transform);
  }
  return [...new Set(work.problems)];
}

export function transformUnitProblems(spec: CompositionDataSpec, transform: CompositionTransform): string[] {
  const work = reader(spec);
  const table = spec.tables.find((entry) => entry.key === transform.table);
  if (table !== undefined) checkInto(work, table, transform);
  return [...new Set(work.problems)];
}

export function rankUnitProblems(spec: CompositionDataSpec, table: string, rank: TableRank): string[] {
  const work = reader(spec);
  work.check(`the order of "${table}"`, table, rank.by);
  return [...new Set(work.problems)];
}
