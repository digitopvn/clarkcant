/*
 * The document laid out on A4 pages, in points. A page is a list of things to paint and, beside it, each line of words
 * with its place, which the PDF keeps as text a reader can select and search. Nothing here touches a canvas except
 * `paint`, so the layout can be checked with any measure of text.
 */

import { inlineParts, itemsOf, plainBlock, tableRows } from "./blocks.js";
import { chartOf, chartRows, isChartBlock } from "./table-data.js";

export const PAGE = Object.freeze({ width: 595, height: 842, margin: 56 });
const CONTENT = PAGE.width - PAGE.margin * 2;
const INK = { text: "#18181b", muted: "#52525b", line: "#b4b4be", fill: "#eeeef2", code: "#f4f4f5", accent: "#4f46e5" };
const HEADING_SIZES = [18, 15, 13];

export const fontOf = (font) =>
  `${font.italic ? "italic " : ""}${font.bold ? "700" : "400"} ${String(font.size)}px ${font.mono ? "ui-monospace, Menlo, Consolas, monospace" : "system-ui, 'Segoe UI', Roboto, sans-serif"}`;

/** A line's inline parts as runs of one font each. A link keeps its address beside its words. */
function runsOf(text, font) {
  return inlineParts(text).map((part) => {
    if (part.type === "bold") return { text: part.text, font: { ...font, bold: true } };
    if (part.type === "italic") return { text: part.text, font: { ...font, italic: true } };
    if (part.type === "code") return { text: part.text, font: { ...font, mono: true } };
    if (part.type === "link") return { text: part.href === part.text ? part.text : `${part.text} (${part.href})`, font, color: INK.accent };
    return { text: part.text, font };
  });
}

/** Runs broken into lines no wider than `width`: at spaces, and through a word only when it alone is too wide. */
export function wrapRuns(runs, width, measure) {
  const lines = [[]];
  let used = 0;
  const put = (text, run) => {
    const line = lines[lines.length - 1];
    const last = line[line.length - 1];
    if (last !== undefined && last.font === run.font && last.color === run.color) last.text += text;
    else line.push({ text, font: run.font, ...(run.color === undefined ? {} : { color: run.color }) });
    used += measure(text, run.font);
  };
  const next = () => {
    lines.push([]);
    used = 0;
  };
  for (const run of runs) {
    for (const token of run.text.match(/\s+|\S+/gu) ?? []) {
      const space = /^\s/u.test(token);
      const size = measure(token, run.font);
      if (used + size <= width) {
        if (!space || used > 0) put(token, run);
        continue;
      }
      if (used > 0) next();
      if (space) continue;
      if (size <= width) {
        put(token, run);
        continue;
      }
      for (const char of token) {
        if (used > 0 && used + measure(char, run.font) > width) next();
        put(char, run);
      }
    }
  }
  return lines;
}

/** What draws one line of runs with its baseline at `y`, and the same words as one line of text. */
function lineOps(line, x, y, size, measure, color = INK.text) {
  const ops = [];
  let at = x;
  for (const run of line) {
    ops.push({ kind: "text", x: at, y, text: run.text, font: run.font, color: run.color ?? color });
    at += measure(run.text, run.font);
  }
  const text = line.map((run) => run.text).join("").trimEnd();
  return { ops, words: text === "" ? undefined : { x, y, size, width: at - x, text } };
}

/** A table's bars, from the top of its own space: the column's name, then a label, a bar and the figure per row. */
export function chartOps(rows, locale, width, measure) {
  const chart = chartOf(rows, locale);
  if (chart === undefined) return undefined;
  const ops = [];
  const words = [];
  const bold = { size: 11, bold: true };
  const plain = { size: 9.5 };
  const add = (text, x, y, font, color) => {
    let shown = text;
    while (shown.length > 1 && measure(shown, font) > 150) shown = `${shown.slice(0, -2)}…`;
    const made = lineOps([{ text: shown, font }], x, y, font.size, measure, color);
    ops.push(...made.ops);
    if (made.words !== undefined) words.push(made.words);
  };
  add(chart.title, 0, 12, bold);
  const most = Math.max(...chart.points.map((point) => Math.abs(point.value)), 0);
  const labels = Math.min(150, Math.max(60, ...chart.points.map((point) => measure(point.label, plain))) + 8);
  const figures = Math.max(40, ...chart.points.map((point) => measure(point.text, plain))) + 8;
  const room = width - labels - figures;
  chart.points.forEach((point, index) => {
    const top = 20 + index * 16;
    add(point.label, 0, top + 10, plain, INK.muted);
    ops.push({ kind: "rect", x: labels, y: top + 2, w: room, h: 9, color: INK.fill });
    if (most > 0) ops.push({ kind: "rect", x: labels, y: top + 2, w: (Math.abs(point.value) / most) * room, h: 9, color: point.value < 0 ? "#b91c1c" : INK.accent });
    add(point.text, width - figures + 8, top + 10, plain);
  });
  return { ops, words, height: 24 + chart.points.length * 16 };
}

const moved = (item, dx, dy) => ({ ...item, x: item.x + dx, y: item.y + dy });

export function layoutDocument({ title, blocks, locale, measure }) {
  const pages = [{ ops: [], words: [] }];
  const bottom = PAGE.height - PAGE.margin;
  let y = PAGE.margin;
  const page = () => pages[pages.length - 1];
  const turn = () => {
    pages.push({ ops: [], words: [] });
    y = PAGE.margin;
  };
  const room = (height) => {
    if (y + height > bottom && y > PAGE.margin) turn();
  };
  const gap = (height) => {
    if (y > PAGE.margin) y += height;
  };
  const place = (made) => {
    page().ops.push(...made.ops);
    if (made.words !== undefined) page().words.push(made.words);
  };

  /** Wrapped text from `x`; `before` paints under each line, at its top, once its page is known. */
  const flow = (runs, { x = PAGE.margin, width = CONTENT, size = 11, color, before, marker }) => {
    const height = size * 1.45;
    wrapRuns(runs, width, measure).forEach((line, index) => {
      room(height);
      before?.(y, height);
      if (index === 0 && marker !== undefined) place(lineOps([{ text: marker.text, font: { size } }], marker.x, y + size, size, measure));
      place(lineOps(line, x, y + size, size, measure, color));
      y += height;
    });
  };

  const table = (rows) => {
    const columns = Math.max(1, ...rows.map((row) => row.length));
    const width = CONTENT / columns;
    const size = 9.5;
    const height = size * 1.4;
    const cellsOf = (row, bold) => Array.from({ length: columns }, (_, at) => wrapRuns(runsOf(row[at] ?? "", { size, ...(bold ? { bold } : {}) }), width - 8, measure));
    const drawRow = (cells, header) => {
      const tall = Math.min(Math.max(...cells.map((lines) => lines.length)) * height + 8, bottom - PAGE.margin);
      if (header) page().ops.push({ kind: "rect", x: PAGE.margin, y, w: CONTENT, h: tall, color: INK.fill });
      cells.forEach((lines, column) => {
        const left = PAGE.margin + column * width;
        page().ops.push({ kind: "stroke", x: left, y, w: width, h: tall, color: INK.line });
        lines.slice(0, Math.floor((tall - 8) / height + 0.001)).forEach((line, index) => place(lineOps(line, left + 4, y + 4 + size + index * height, size, measure)));
      });
      y += tall;
    };
    const tallOf = (cells) => Math.max(...cells.map((lines) => lines.length)) * height + 8;
    const head = cellsOf(rows[0] ?? [], true);
    room(tallOf(head) + height + 8);
    drawRow(head, true);
    for (const row of rows.slice(1)) {
      const cells = cellsOf(row, false);
      if (y + tallOf(cells) > bottom) {
        turn();
        drawRow(head, true);
      }
      drawRow(cells, false);
    }
    y += 8;
  };

  if (!(blocks[0]?.type === "heading" && plainBlock(blocks[0]) === title)) {
    flow([{ text: title, font: { size: 22, bold: true } }], { size: 22 });
    y += 10;
  }
  for (const entry of blocks) {
    if (isChartBlock(entry)) {
      const rows = chartRows(entry);
      const chart = chartOps(rows, locale, CONTENT, measure);
      if (chart === undefined) table(rows);
      else {
        room(chart.height);
        page().ops.push(...chart.ops.map((op) => moved(op, PAGE.margin, y)));
        page().words.push(...chart.words.map((word) => moved(word, PAGE.margin, y)));
        y += chart.height + 8;
      }
      continue;
    }
    if (entry.type === "heading") {
      const size = HEADING_SIZES[Math.min(entry.level, 3) - 1];
      gap(8);
      // A heading is not left alone at the foot of a page.
      room(size * 1.45 + 32);
      flow(runsOf(entry.source.replace(/^#{1,6}\s+/u, ""), { size, bold: true }), { size });
      y += 4;
    } else if (entry.type === "bullets" || entry.type === "numbers") {
      itemsOf(entry).forEach((item, index) => {
        flow(runsOf(item, { size: 11 }), { x: PAGE.margin + 20, width: CONTENT - 20, marker: { x: PAGE.margin + 4, text: entry.type === "bullets" ? "•" : `${String(index + 1)}.` } });
      });
      y += 6;
    } else if (entry.type === "quote") {
      const bar = (top, height) => page().ops.push({ kind: "rect", x: PAGE.margin, y: top, w: 3, h: height, color: INK.line });
      flow(runsOf(itemsOf(entry).join(" "), { size: 11, italic: true }), { x: PAGE.margin + 14, width: CONTENT - 14, color: INK.muted, before: bar });
      y += 6;
    } else if (entry.type === "table") {
      table(tableRows(entry));
    } else if (entry.type === "code") {
      const shade = (top, height) => page().ops.push({ kind: "rect", x: PAGE.margin, y: top, w: CONTENT, h: height, color: INK.code });
      for (const line of plainBlock(entry).split("\n")) {
        flow([{ text: line === "" ? " " : line.replace(/\t/gu, "    ").replace(/ /gu, "\u00a0"), font: { size: 9.5, mono: true } }], { x: PAGE.margin + 6, width: CONTENT - 12, size: 9.5, before: shade });
      }
      y += 8;
    } else if (entry.type === "rule") {
      room(14);
      page().ops.push({ kind: "rect", x: PAGE.margin, y: y + 6, w: CONTENT, h: 0.8, color: INK.line });
      y += 14;
    } else {
      flow(runsOf(entry.source.split("\n").join(" "), { size: 11 }), {});
      y += 6;
    }
  }
  return pages;
}

/** Paint a page's things on a canvas context already scaled from points. */
export function paint(context, ops) {
  for (const op of ops) {
    if (op.kind === "text") {
      context.font = fontOf(op.font);
      context.fillStyle = op.color;
      context.textBaseline = "alphabetic";
      context.fillText(op.text, op.x, op.y);
    } else if (op.kind === "rect") {
      context.fillStyle = op.color;
      context.fillRect(op.x, op.y, op.w, op.h);
    } else {
      context.strokeStyle = op.color;
      context.lineWidth = 0.6;
      context.strokeRect(op.x, op.y, op.w, op.h);
    }
  }
}
