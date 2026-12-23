import { ROW_ID_FIELD, expressionReads, expressionTotals } from "./composition-expression.ts";
import { type DerivedRow, type DerivedTable, rowLabel } from "./composition-tables.ts";
import type { WrittenDateLocale } from "./written-dates.ts";

/** How many of the assumed or missing values are said by name. */
export const MAX_ASSUMED_NAMES = 3;

/**
 * The values behind a drawing that nobody gave: Clark assumed them.
 *
 * A bar, a pin and a total are drawn the same way wherever the number came from, so a part has to say it in words.
 */
export interface AssumedValues {
  /** Nothing under the drawing is anybody's own, which makes the whole of it an example. */
  all: boolean;
  count: number;
  /** Some of them are not drawn themselves: they only went into a number that is. */
  unseen: boolean;
  /** The first of them: "the row (the column)". */
  names: string[];
}

/** The rows of one table a part draws, and the columns it draws of them. */
export interface DrawnRows {
  table: DerivedTable;
  rows: readonly DerivedRow[];
  fields: readonly string[];
}

/**
 * Which of the values a part draws were assumed, followed through the calculations: a cost worked out from an assumed
 * rate is no more real than the rate.
 */
export function assumedAmong(drawn: readonly DrawnRows[], tables: readonly DerivedTable[], locale?: WrittenDateLocale): AssumedValues | undefined {
  const seen = new Set<string>();
  const waiting = drawn.flatMap(({ table, rows, fields }) => fields.map((field) => ({ table, rows, field, drawn: true })));
  const names: string[] = [];
  let unseen = false;
  let count = 0;
  let given = 0;
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    const { table, rows, field } = next;
    const column = table.spec.columns.find((entry) => entry.key === field);
    if (column === undefined || seen.has(`${table.key}.${field}`)) continue;
    seen.add(`${table.key}.${field}`);
    if (column.calculate !== undefined) {
      const reads = expressionReads(column.calculate);
      for (const read of reads.fields) waiting.push({ table, rows, field: read, drawn: false });
      for (const read of reads.tables) {
        const other = tables.find((entry) => entry.key === read.table);
        if (other !== undefined && read.field !== undefined) waiting.push({ table: other, rows: other.rows, field: read.field, drawn: false });
      }
      continue;
    }
    for (const row of rows) {
      const origin = row.origins[field];
      if (origin === undefined || origin === "calculated" || (row.cells[field] ?? null) === null) continue;
      given += 1;
      if (origin !== "assumed") continue;
      count += 1;
      if (!next.drawn) unseen = true;
      if (names.length < MAX_ASSUMED_NAMES) names.push(`${rowLabel(table.spec, row, undefined, locale)} (${column.label})`);
    }
  }
  return count === 0 ? undefined : { all: count === given, count, unseen, names };
}

/** Empty values a result was worked out without. */
export interface LeftOutValues {
  count: number;
  /** The first of them: "the row (the column)". */
  names: string[];
}

/**
 * Which values the calculated numbers a part draws were added up without.
 *
 * A cost with no duration is empty and shows it. A total of ten costs with one missing is still a number, and looks
 * finished: so a part says which one it does not have yet.
 */
export function leftOutAmong(drawn: readonly DrawnRows[], tables: readonly DerivedTable[], locale?: WrittenDateLocale): LeftOutValues | undefined {
  const seen = new Set<string>();
  const missing = new Map<string, string>();
  const waiting = drawn.flatMap(({ table, rows, fields }) => fields.map((field) => ({ table, rows, field })));
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    const { table, rows, field } = next;
    const calculate = table.spec.columns.find((entry) => entry.key === field)?.calculate;
    if (calculate === undefined || seen.has(`${table.key}.${field}`)) continue;
    seen.add(`${table.key}.${field}`);
    const reads = expressionReads(calculate);
    for (const read of reads.fields) waiting.push({ table, rows, field: read });
    for (const read of reads.tables) {
      const other = tables.find((entry) => entry.key === read.table);
      if (other !== undefined && read.field !== undefined) waiting.push({ table: other, rows: other.rows, field: read.field });
    }
    for (const total of expressionTotals(calculate)) {
      const { of, matching } = total;
      const source = total.from === undefined ? table : tables.find((entry) => entry.key === total.from);
      // A count says how many there are, which is not less true when one of them is empty.
      if (source === undefined || of === undefined || total.total === "count") continue;
      const valueIn = (row: DerivedRow, key: string) => (key === ROW_ID_FIELD && !Object.hasOwn(row.cells, key) ? row.id : row.cells[key] ?? null);
      const mine = matching === undefined ? undefined : new Set(rows.map((row) => valueIn(row, matching.mine)));
      for (const row of source.rows) {
        if ((row.cells[of] ?? null) !== null) continue;
        const theirs = matching === undefined ? undefined : valueIn(row, matching.theirs);
        if (mine !== undefined && (theirs === null || theirs === undefined || !mine.has(theirs))) continue;
        missing.set(`${source.key}.${of}.${row.id}`, `${rowLabel(source.spec, row, undefined, locale)} (${source.spec.columns.find((column) => column.key === of)?.label ?? of})`);
      }
    }
  }
  return missing.size === 0 ? undefined : { count: missing.size, names: [...missing.values()].slice(0, MAX_ASSUMED_NAMES) };
}
