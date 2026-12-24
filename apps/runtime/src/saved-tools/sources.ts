import type { SavedToolCell, SavedToolSource, SavedToolSourceView } from "@clarkcant/contracts";

import { MAX_STATED_COLUMNS, MAX_STATED_ROWS, MAX_STATED_TEXT } from "../stated-data.ts";
import { keepsEveryDigit } from "./values.ts";

/**
 * Text a person pasted, or a file they picked, read as a table.
 *
 * Read the way it is written and no further: a cell stays the text it was, so nothing about a number or a date is
 * decided here. What does not fit is refused whole with the reason. A tool drawn from the first half of a file would be a
 * wrong answer that looks right.
 */

export interface SourceTable {
  columns: string[];
  rows: Record<string, SavedToolCell>[];
}

export type SourceRead = { ok: true; table: SourceTable } | { ok: false; problem: NonNullable<SavedToolSourceView["problem"]> };

const COLUMN_NAME_LIMIT = 64;

/** The number a source went over, so that the person knows how much to take out. */
export const SOURCE_LIMITS: Readonly<Partial<Record<NonNullable<SavedToolSourceView["problem"]>, number>>> = {
  "too-many-rows": MAX_STATED_ROWS, "too-many-columns": MAX_STATED_COLUMNS, "long-cell": MAX_STATED_TEXT,
};

export function readSource(source: SavedToolSource): SourceRead {
  const text = source.text.replace(/^\uFEFF/u, "");
  if (text.trim() === "") return { ok: false, problem: "empty" };
  if (/^\s*\[/u.test(text)) return readJsonRows(text);
  return readMarkdown(text) ?? readDelimited(text);
}

function finish(columns: string[], rows: Record<string, SavedToolCell>[]): SourceRead {
  if (columns.length === 0 || rows.length === 0) return { ok: false, problem: "empty" };
  if (columns.length > MAX_STATED_COLUMNS) return { ok: false, problem: "too-many-columns" };
  if (rows.length > MAX_STATED_ROWS) return { ok: false, problem: "too-many-rows" };
  const names = new Set(columns);
  if (names.size !== columns.length || columns.some((name) => name === "" || name.length > COLUMN_NAME_LIMIT || name === "__proto__")) {
    return { ok: false, problem: "bad-header" };
  }
  for (const row of rows) {
    for (const cell of Object.values(row)) {
      if (typeof cell === "string" && cell.length > MAX_STATED_TEXT) return { ok: false, problem: "long-cell" };
    }
  }
  return { ok: true, table: { columns, rows } };
}

/** A number as the text it was written in when reading it as one would round it. */
const wholeNumbers = (_key: string, value: unknown, context?: { source?: string }): unknown =>
  typeof value === "number" && context?.source !== undefined && !keepsEveryDigit(context.source) ? context.source : value;

function readJsonRows(text: string): SourceRead {
  let value: unknown;
  try {
    value = JSON.parse(text, wholeNumbers);
  } catch {
    return { ok: false, problem: "not-a-table" };
  }
  if (!Array.isArray(value)) return { ok: false, problem: "not-a-table" };
  const columns: string[] = [];
  const rows: Record<string, SavedToolCell>[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return { ok: false, problem: "not-a-table" };
    const row: Record<string, SavedToolCell> = {};
    for (const [name, cell] of Object.entries(item as Record<string, unknown>)) {
      if (cell !== null && typeof cell !== "string" && typeof cell !== "number" && typeof cell !== "boolean") {
        return { ok: false, problem: "not-a-table" };
      }
      const key = name.trim();
      // Checked before the assignment: on a plain object this one name sets the prototype instead of keeping a value.
      if (key === "__proto__") return { ok: false, problem: "bad-header" };
      if (!columns.includes(key)) columns.push(key);
      row[key] = cell;
    }
    rows.push(row);
    if (rows.length > MAX_STATED_ROWS || columns.length > MAX_STATED_COLUMNS) break;
  }
  return finish(columns, rows);
}

const DELIMITERS = ["\t", ";", ","] as const;

/** The mark that splits the heading into the most cells. A tab is rarely typed by accident, so it wins a tie. */
function delimiterOf(text: string): string {
  let best: string = ",";
  let most = 0;
  for (const mark of DELIMITERS) {
    const cells = splitRecords(text, mark, 1)[0]?.length ?? 0;
    if (cells > most) {
      most = cells;
      best = mark;
    }
  }
  return best;
}

/** Records of delimited text, quotes read as RFC 4180 writes them. Stops after `limit` records. */
function splitRecords(text: string, delimiter: string, limit: number): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let quoted = false;
  const endCell = (): void => {
    record.push(cell.trim());
    cell = "";
  };
  const endRecord = (): void => {
    endCell();
    if (record.some((value) => value !== "")) records.push(record);
    record = [];
  };
  for (let index = 0; index < text.length && records.length < limit; index += 1) {
    const mark = text[index] as string;
    if (quoted) {
      if (mark !== '"') cell += mark;
      else if (text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else quoted = false;
    } else if (mark === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (mark === delimiter) endCell();
    else if (mark === "\n" || mark === "\r") {
      if (mark === "\r" && text[index + 1] === "\n") index += 1;
      endRecord();
    } else cell += mark;
  }
  if (records.length < limit && (cell !== "" || record.length > 0)) endRecord();
  return records;
}

/** A Markdown table, or nothing when the text is not one. Prose under it, or a second table, is refused and not read as rows. */
function readMarkdown(text: string): SourceRead | undefined {
  const lines = text.split(/\r\n|\n|\r/u).filter((line) => line.trim() !== "").slice(0, MAX_STATED_ROWS + 3);
  const [heading, rule, ...rows] = lines;
  if (heading === undefined || rule === undefined || !heading.includes("|") || !isMarkdownRule(rule)) return undefined;
  if (rows.some((line) => !line.includes("|") || isMarkdownRule(line))) return { ok: false, problem: "not-a-table" };
  return tableOf([heading, ...rows].map(markdownCells));
}

/** A bar inside a cell is written `\|`; the bars at both ends of a line are only its frame. */
function markdownCells(line: string): string[] {
  const cells = line.trim().replace(/^\|/u, "").replace(/(?<!\\)\|$/u, "").split(/(?<!\\)\|/u);
  return cells.map((cell) => cell.replaceAll("\\|", "|").trim());
}

const isMarkdownRule = (line: string): boolean => line.includes("|") && markdownCells(line).every((cell) => /^:?-+:?$/u.test(cell));

/** The cells of delimited text, one to a line, so a mark between two of them is never read as part of either. */
export const delimitedCells = (text: string): string => splitRecords(text, delimiterOf(text), Number.POSITIVE_INFINITY).map((record) => record.join("\n")).join("\n");

function readDelimited(text: string): SourceRead {
  return tableOf(splitRecords(text, delimiterOf(text), MAX_STATED_ROWS + 2));
}

/** The first record names the columns. */
function tableOf([heading, ...records]: string[][]): SourceRead {
  if (heading === undefined) return { ok: false, problem: "empty" };
  // A cell past the heading belongs to a column nobody named, so there is no honest place to put it.
  if (records.some((record) => record.length > heading.length && record.slice(heading.length).some((cell) => cell !== ""))) {
    return { ok: false, problem: "not-a-table" };
  }
  if (heading.some((name) => name === "__proto__")) return { ok: false, problem: "bad-header" };
  return finish(
    heading,
    records.map((record) => Object.fromEntries(heading.map((name, index) => {
      const cell = record[index] ?? "";
      return [name, cell === "" ? null : cell];
    }))),
  );
}
