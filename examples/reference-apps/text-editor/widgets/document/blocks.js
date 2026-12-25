/*
 * Markdown as blocks: what the document editor draws and edits.
 *
 * A closed subset (headings, paragraphs, bulleted and numbered lists, quotes, pipe tables, fenced code, rules, and bold,
 * italic, code and links inside a line). A block keeps its own source text, so what is not understood is kept as written
 * and saved back unchanged. Nothing here produces HTML: the frame draws DOM nodes from these values.
 */

export const MAX_BLOCKS = 600;

const HEADING = /^(#{1,6})\s+(.*)$/u;
const RULE = /^(?:-{3,}|\*{3,}|_{3,})\s*$/u;
const FENCE = /^(```|~~~)/u;

function lineKind(line) {
  if (/^\s*[-*+]\s+/u.test(line)) return "bullets";
  if (/^\s*\d{1,9}[.)]\s+/u.test(line)) return "numbers";
  if (/^\s*\|/u.test(line)) return "table";
  if (/^\s*>/u.test(line)) return "quote";
  return "paragraph";
}

const startsBlock = (line) => HEADING.test(line) || RULE.test(line) || FENCE.test(line) || lineKind(line) !== "paragraph";

function block(type, lines) {
  const source = lines.join("\n");
  return type === "heading" ? { type, level: HEADING.exec(lines[0])[1].length, source } : { type, source };
}

/** The blocks of a document, in order; blank lines separate them and are not kept. */
export function parseBlocks(text) {
  const lines = String(text).replace(/\r\n?/gu, "\n").split("\n");
  const blocks = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at];
    if (line.trim() === "") {
      at += 1;
      continue;
    }
    const start = at;
    const fence = FENCE.exec(line);
    if (fence !== null) {
      at += 1;
      while (at < lines.length && !lines[at].startsWith(fence[1])) at += 1;
      at = Math.min(at + 1, lines.length);
      blocks.push(block("code", lines.slice(start, at)));
    } else if (HEADING.test(line)) {
      at += 1;
      blocks.push(block("heading", [line]));
    } else if (RULE.test(line)) {
      at += 1;
      blocks.push(block("rule", [line]));
    } else {
      const kind = lineKind(line);
      const list = kind === "bullets" || kind === "numbers";
      at += 1;
      while (at < lines.length && lines[at].trim() !== "") {
        const next = lines[at];
        const same = kind === "paragraph" ? !startsBlock(next) : lineKind(next) === kind || (list && /^\s{2,}\S/u.test(next));
        if (!same) break;
        at += 1;
      }
      blocks.push(block(kind, lines.slice(start, at)));
    }
  }
  return blocks;
}

export function serializeBlocks(blocks) {
  return blocks.length === 0 ? "" : `${blocks.map((entry) => entry.source).join("\n\n")}\n`;
}

/** A short identity of a block's text (FNV-1a), so a request or a comment can say which text it was about. */
export function hashText(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const INLINE =
  /\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`|\[([^\]]+)\]\(([^()\s]+)\)|\*([^*\s](?:[^*]*[^*\s])?)\*|(?<![\p{L}\p{N}])_([^_\s](?:[^_]*[^_\s])?)_(?![\p{L}\p{N}])/gu;

/** A line's parts: `{ type: "text" | "bold" | "italic" | "code" | "link", text, href? }`. */
export function inlineParts(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) parts.push({ type: "text", text: text.slice(last, match.index) });
    const bold = match[1] ?? match[2];
    if (bold !== undefined) parts.push({ type: "bold", text: bold });
    else if (match[3] !== undefined) parts.push({ type: "code", text: match[3] });
    else if (match[4] !== undefined) parts.push({ type: "link", text: match[4], href: match[5] });
    else parts.push({ type: "italic", text: match[6] ?? match[7] });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ type: "text", text: text.slice(last) });
  return parts;
}

const plainLine = (line) =>
  inlineParts(line)
    .map((part) => part.text)
    .join("");

/** The lines of a list or a quote without their markers. */
export function itemsOf(entry) {
  if (entry.type === "quote") return entry.source.split("\n").map((line) => line.replace(/^\s*>\s?/u, ""));
  const items = [];
  for (const line of entry.source.split("\n")) {
    const match = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(.*)$/u.exec(line);
    if (match !== null) items.push(match[1]);
    else if (items.length > 0) items[items.length - 1] += ` ${line.trim()}`;
  }
  return items;
}

/** A table's rows of cells; the separator row under the header is left out. */
export function tableRows(entry) {
  return entry.source
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^\||\|$/gu, "")
        .split("|")
        .map((cell) => cell.trim()),
    )
    .filter((cells) => !cells.every((cell) => /^:?-+:?$/u.test(cell)));
}

/** The text a person reads in a block, without the marks. */
export function plainBlock(entry) {
  switch (entry.type) {
    case "heading":
      return plainLine(HEADING.exec(entry.source)?.[2] ?? entry.source);
    case "bullets":
    case "numbers":
    case "quote":
      return itemsOf(entry).map(plainLine).join("\n");
    case "table":
      return tableRows(entry)
        .map((cells) => cells.map(plainLine).join("\t"))
        .join("\n");
    case "code":
      return entry.source.split("\n").filter((line) => !FENCE.test(line)).join("\n");
    case "rule":
      return "";
    default:
      return entry.source.split("\n").map(plainLine).join(" ");
  }
}

/** The headings, for the outline. */
export function outlineOf(blocks) {
  return blocks.flatMap((entry, index) => (entry.type === "heading" ? [{ index, level: entry.level, text: plainBlock(entry) }] : []));
}
