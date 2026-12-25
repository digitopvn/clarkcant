/*
 * A chart read from the sheet: one bar per row under the header, from one column's computed numbers, labelled by the
 * first column. It holds no data of its own, so it changes when the sheet does.
 */

import { classifyInput, columnName } from "./sheet.js";

/** Bars drawn at most; a chart of more rows says how many it left out. */
export const MAX_BARS = 24;

/** Whether a cell adds up its own column, so it is the column's total rather than one of its parts. */
function isTotal(raw, column) {
  const input = classifyInput(raw);
  if (input.kind !== "formula") return false;
  const letter = columnName(column);
  return new RegExp(`\\b(SUM|AVERAGE)\\(\\s*\\$?${letter}\\$?\\d+\\s*:\\s*\\$?${letter}\\$?\\d+`, "iu").test(input.source);
}

/**
 * `sheet` holds `used()` and `raw(row, column)`; `value(row, column)` is the computed value. Row 1 is the header.
 */
export function chartData(sheet, value, column, display = (number) => String(number)) {
  const size = sheet.used();
  const items = [];
  let omitted = 0;
  let totals = 0;
  for (let row = 1; row < size.rows; row += 1) {
    const number = value(row, column);
    if (typeof number !== "number") continue;
    if (isTotal(sheet.raw(row, column), column)) {
      totals += 1;
      continue;
    }
    if (items.length >= MAX_BARS) {
      omitted += 1;
      continue;
    }
    const label = value(row, 0);
    items.push({
      label: label === null || column === 0 ? String(row + 1) : String(typeof label === "object" ? "" : label),
      value: number,
      text: display(number, row),
    });
  }
  const header = value(0, column);
  const title = typeof header === "string" && header !== "" ? header : columnName(column);
  const largest = items.reduce((most, item) => Math.max(most, Math.abs(item.value)), 0);
  return { title, column: columnName(column), items, omitted, totals, largest };
}

/** The last column under a header that holds numbers: what a chart reads when nobody said which. */
export function defaultChartColumn(sheet, value) {
  const size = sheet.used();
  for (let column = size.columns - 1; column >= 0; column -= 1) {
    for (let row = 1; row < size.rows; row += 1) if (typeof value(row, column) === "number") return column;
  }
  return undefined;
}
