/*
 * The sheets of one spreadsheet: their names, and the one file they are saved in when there is more than one.
 *
 * A single sheet is saved as CSV, as before. Two or more are saved as JSON, `{ v: 1, sheets: [{ name, rows }] }`, the
 * same bounds applied to each sheet on the way back in as on a CSV import.
 */

import { MAX_CELLS, MAX_CELL_CHARS, MAX_COLUMNS, MAX_ROWS, createSheet } from "./sheet.js";

export const MAX_SHEETS = 8;
export const MAX_SHEET_NAME = 30;

/** Why a name cannot be a sheet's: letters, digits, space, `_` and `-`, and no two sheets the same in any case. */
export function sheetNameProblem(name, taken) {
  const trimmed = String(name ?? "").trim();
  if (trimmed === "" || trimmed.length > MAX_SHEET_NAME) return "length";
  if (!/^[\p{L}\p{N}_ -]+$/u.test(trimmed)) return "characters";
  const lower = trimmed.toLocaleLowerCase("vi");
  if (taken.some((other) => other.toLocaleLowerCase("vi") === lower)) return "taken";
  return undefined;
}

/** A name no sheet has yet: `base`, or `base 2`, `base 3`, … */
export function freshSheetName(base, taken) {
  for (let number = 1; ; number += 1) {
    const name = number === 1 ? base : `${base} ${String(number)}`;
    if (sheetNameProblem(name, taken) === undefined) return name;
  }
}

/** The saved names, one per sheet; a missing or unusable list is one sheet. */
export function readSheetNames(value, fallback) {
  if (!Array.isArray(value)) return [fallback(0)];
  const names = [];
  for (const entry of value.slice(0, MAX_SHEETS)) {
    if (sheetNameProblem(entry, names) === undefined) names.push(String(entry).trim());
  }
  return names.length === 0 ? [fallback(0)] : names;
}

export function serializeWorkbook(sheets) {
  return JSON.stringify({ v: 1, sheets: sheets.map(({ name, sheet }) => ({ name, rows: sheet.rawRows() })) });
}

/** A workbook file read back, each sheet inside the sheet's own bounds; throws when it is not one. */
export function parseWorkbook(text) {
  const data = JSON.parse(text);
  if (data?.v !== 1 || !Array.isArray(data.sheets) || data.sheets.length === 0) throw new Error("not a workbook file");
  return data.sheets.slice(0, MAX_SHEETS).map((entry, index) => {
    const sheet = createSheet();
    let cells = 0;
    const rows = Array.isArray(entry?.rows) ? entry.rows.slice(0, MAX_ROWS) : [];
    rows.forEach((row, rowIndex) => {
      if (!Array.isArray(row)) return;
      row.slice(0, MAX_COLUMNS).forEach((value, column) => {
        const raw = typeof value === "string" ? value.slice(0, MAX_CELL_CHARS) : "";
        if (raw !== "" && cells < MAX_CELLS && sheet.set(rowIndex, column, raw)) cells += 1;
      });
    });
    const name = typeof entry?.name === "string" ? entry.name : `Sheet ${String(index + 1)}`;
    return { name, sheet };
  });
}

/** An edit's key: `B3` on the first sheet, `2:B3` on the third. */
export function editKey(sheetIndex, cell) {
  return sheetIndex === 0 ? cell : `${String(sheetIndex)}:${cell}`;
}

export function parseEditKey(key) {
  const split = key.indexOf(":");
  return split === -1 ? { sheet: 0, cell: key } : { sheet: Number(key.slice(0, split)), cell: key.slice(split + 1) };
}
