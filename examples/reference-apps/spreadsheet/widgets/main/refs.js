/*
 * Rewriting the references inside a formula's text: moving them when one formula is filled down or across, and renaming
 * the sheet they name. Only references are touched; the rest of the formula is kept as written.
 */

import { MAX_COLUMNS, MAX_ROWS, columnIndex, columnName } from "./sheet.js";

const REFERENCE =
  /(?<![\p{L}\p{N}_$.'])((?:'(?:[^']|'')*'|[\p{L}_][\p{L}\p{N}_]*)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![\p{L}\p{N}_(])/gu;

const BARE_SHEET = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/** A sheet's name as a formula writes it before `!`. */
export function sheetReference(name) {
  return BARE_SHEET.test(name) ? name : `'${name.replaceAll("'", "''")}'`;
}

function unquoted(prefix) {
  const name = prefix.slice(0, -1);
  return name.startsWith("'") ? name.slice(1, -1).replaceAll("''", "'") : name;
}

/**
 * The formula moved `rows` down and `columns` right: every reference not held with `$` moves with it, as filling a
 * column does. `undefined` when a reference would leave the sheet.
 */
export function shiftFormula(source, rows, columns) {
  let outside = false;
  const shifted = source.replace(REFERENCE, (match, prefix, columnLock, letters, rowLock, digits) => {
    const column = columnIndex(letters) + (columnLock === "" ? columns : 0);
    const row = Number(digits) - 1 + (rowLock === "" ? rows : 0);
    if (column < 0 || column >= MAX_COLUMNS || row < 0 || row >= MAX_ROWS) {
      outside = true;
      return match;
    }
    return `${prefix ?? ""}${columnLock}${columnName(column)}${rowLock}${String(row + 1)}`;
  });
  return outside ? undefined : shifted;
}

/** The formula with references to the sheet `from` (in any case) naming `to` instead. */
export function renameSheetReferences(source, from, to) {
  const wanted = from.toLocaleLowerCase("vi");
  return source.replace(REFERENCE, (match, prefix) =>
    prefix !== undefined && unquoted(prefix).toLocaleLowerCase("vi") === wanted ? `${sheetReference(to)}!${match.slice(prefix.length)}` : match,
  );
}
