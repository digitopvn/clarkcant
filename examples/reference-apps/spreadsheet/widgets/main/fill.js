/*
 * Filling cells on Clark's request, as one change the person keeps or takes back.
 *
 * Clark gives a range and either one formula for its first cell, which is moved down and across as a column fill moves
 * it, or one value per cell. Nothing is applied that cannot be undone: the record holds what each cell held before and
 * what Clark put there, so Undo puts back the old value only where the person has not typed something since.
 */

import { parseFormula } from "./formula.js";
import { shiftFormula } from "./refs.js";
import { MAX_CELL_CHARS, cellName, columnIndex, parseCellName, parseRangeName, rangeName } from "./sheet.js";

/** The most cells one fill writes. */
export const MAX_FILL_CELLS = 200;
/** The undo record a fill may keep in widget state (the host's ceiling for all state is 16 KiB). */
export const MAX_FILL_RECORD_BYTES = 6 * 1024;

const COLUMN_ONLY = /^[A-Za-z]{1,3}$/u;

/**
 * The cells a fill request writes, or why it cannot. `used` is the target sheet's used size; a column letter alone means
 * the rows under its header, down to the last row in use.
 */
export function planFill(input, used) {
  const text = String(input.range ?? "").trim();
  let range;
  if (COLUMN_ONLY.test(text)) {
    const column = columnIndex(text);
    if (used.rows < 2) return { ok: false, reason: "no-rows" };
    range = { top: 1, left: column, bottom: used.rows - 1, right: column };
  } else {
    range = parseRangeName(text);
    if (range === undefined) return { ok: false, reason: "range" };
  }
  const hasFormula = typeof input.formula === "string" && input.formula !== "";
  const hasValues = Array.isArray(input.values);
  if (hasFormula === hasValues) return { ok: false, reason: "one-of" };
  const width = range.right - range.left + 1;
  const count = (range.bottom - range.top + 1) * width;
  if (count > MAX_FILL_CELLS) return { ok: false, reason: "too-many" };
  const cells = [];
  if (hasFormula) {
    const source = input.formula;
    if (!source.startsWith("=") || parseFormula(source.slice(1)).type === "error") return { ok: false, reason: "formula" };
  } else if (input.values.length !== count) {
    return { ok: false, reason: "count", count };
  }
  for (let row = range.top; row <= range.bottom; row += 1) {
    for (let column = range.left; column <= range.right; column += 1) {
      let value;
      if (hasFormula) {
        value = shiftFormula(input.formula, row - range.top, column - range.left);
        if (value === undefined) return { ok: false, reason: "formula" };
      } else {
        value = String(input.values[cells.length] ?? "");
      }
      if (value.length > MAX_CELL_CHARS) return { ok: false, reason: "too-long" };
      cells.push({ row, column, value });
    }
  }
  return { ok: true, range: rangeName(range), cells };
}

/** The record Keep drops and Undo reads: `{ sheet, created, cells: { "F2": [before, after] } }`. */
export function fillRecord(sheetIndex, created, cells, before) {
  const record = { sheet: sheetIndex, created, cells: {} };
  for (const cell of cells) record.cells[cellName(cell.row, cell.column)] = [before(cell.row, cell.column), cell.value];
  return record;
}

/** A record read from state, or `undefined` when it is not one. */
export function readFillRecord(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { sheet, cells } = value;
  if (!Number.isInteger(sheet) || sheet < 0 || typeof cells !== "object" || cells === null) return undefined;
  const kept = {};
  for (const [name, pair] of Object.entries(cells)) {
    if (parseCellName(name) !== undefined && Array.isArray(pair) && pair.length === 2) kept[name] = [String(pair[0]), String(pair[1])];
  }
  return Object.keys(kept).length === 0 ? undefined : { sheet, created: value.created === true, cells: kept };
}

/**
 * What Undo writes back: the old value of each cell that still holds what Clark put there. `changed` counts the cells the
 * person has since edited, which are left as they are.
 */
export function undoFill(record, raw) {
  const changes = [];
  let changed = 0;
  for (const [name, [before, after]] of Object.entries(record.cells)) {
    const cell = parseCellName(name);
    if (cell === undefined) continue;
    if (raw(cell.row, cell.column) !== after) changed += 1;
    else changes.push({ row: cell.row, column: cell.column, value: before });
  }
  return { changes, changed };
}
