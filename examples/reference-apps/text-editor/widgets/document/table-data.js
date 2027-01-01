/*
 * A sheet inside a document: a CSV or TSV file the person picked becomes a table of the document, and a table with
 * figures can be drawn as a bar chart. It is a copy taken when it was inserted, never a link to the file: the document
 * says where it came from, and changing the file does not change the document.
 */

import { tableRows } from "./blocks.js";

export const EMBED_LIMITS = Object.freeze({ rows: 40, columns: 8, cellChars: 200, bars: 20 });

/** The rows of a delimited file, quoted fields and line breaks inside them included. */
export function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const source = String(text).replace(/^\uFEFF/u, "");
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else quoted = false;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[at + 1] === "\n") at += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length > 0) rows.push([...row, cell]);
  return rows.filter((cells) => cells.some((value) => value.trim() !== ""));
}

const cellText = (value) =>
  value.replace(/\s+/gu, " ").trim().slice(0, EMBED_LIMITS.cellChars).replace(/\|/gu, "\uFF5C");

/** The file's rows as a Markdown table, and whether some were left out to keep the document readable. */
export function tableMarkdown(rows) {
  const kept = rows.slice(0, EMBED_LIMITS.rows);
  const columns = Math.min(EMBED_LIMITS.columns, Math.max(0, ...kept.map((row) => row.length)));
  if (columns === 0) return undefined;
  const line = (cells) => `| ${Array.from({ length: columns }, (_, at) => cellText(cells[at] ?? "")).join(" | ")} |`;
  const [head, ...rest] = kept;
  return {
    markdown: [line(head), `|${" --- |".repeat(columns)}`, ...rest.map(line)].join("\n"),
    cut: rows.length > kept.length || rows.some((row) => row.length > columns),
  };
}

/**
 * The number a cell writes, or nothing. In a Vietnamese document a dot groups thousands and a comma is the decimal
 * mark, in an English one the reverse; a cell with both says which is which by which comes last.
 */
export function numberOf(text, locale) {
  const bare = String(text).replace(/[\s\u00a0%$€£₫]|USD|VND/giu, "");
  if (!/^[+-]?\d[\d.,]*$/u.test(bare)) return undefined;
  const dot = bare.lastIndexOf(".");
  const comma = bare.lastIndexOf(",");
  let decimal;
  if (dot !== -1 && comma !== -1) decimal = dot > comma ? "." : ",";
  else {
    const mark = dot !== -1 ? "." : ",";
    const grouping = locale === "vi" ? "." : ",";
    const groups = new RegExp(`^[+-]?\\d{1,3}(?:[${mark}]\\d{3})+$`, "u").test(bare);
    decimal = mark === grouping && groups ? undefined : mark;
    if (decimal !== undefined && bare.indexOf(decimal) !== bare.lastIndexOf(decimal)) decimal = undefined;
  }
  const plain = [...bare].filter((char) => (char !== "." && char !== ",") || char === decimal).join("").replace(",", ".");
  const value = Number(plain);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * What a table draws as bars: its first column names each bar and the first later column whose every filled cell is a
 * number gives the lengths. Nothing when the table has no such column or no row under its header.
 */
export function chartOf(rows, locale) {
  const [head, ...body] = rows;
  if (head === undefined || body.length === 0) return undefined;
  for (let column = 1; column < head.length; column += 1) {
    const filled = body.filter((row) => (row[column] ?? "").trim() !== "");
    if (filled.length === 0 || filled.some((row) => numberOf(row[column], locale) === undefined)) continue;
    return {
      title: head[column],
      points: filled.slice(0, EMBED_LIMITS.bars).map((row) => ({ label: row[0] ?? "", text: row[column], value: numberOf(row[column], locale) })),
    };
  }
  return undefined;
}

const CHART_OPEN = /^```chart\s*\n/u;

/** Whether a block is a chart: a fenced `chart` block holding the table it draws. */
export const isChartBlock = (entry) => entry.type === "code" && CHART_OPEN.test(entry.source);

/** The table a chart block holds. */
export function chartTable(entry) {
  return entry.source.replace(CHART_OPEN, "").replace(/\n```\s*$/u, "");
}

export const chartRows = (entry) => tableRows({ type: "table", source: chartTable(entry) });

/** A table block's source as a chart block's, and back. */
export const asChartSource = (tableSource) => `\`\`\`chart\n${tableSource}\n\`\`\``;
