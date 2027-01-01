/*
 * The note Clark leaves beside a sheet: its own words about what it read, and the cells they are about. It is only ever
 * what Clark sent through the widget's `notice` action; nothing here reads the sheet to make one up.
 */

import { parseRangeName, rangeName } from "./sheet.js";

export const NOTICE_LIMIT = 400;

/** One paragraph, without control characters or marks that would reorder what the person reads. */
const clean = (text) =>
  String(text)
    .replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .slice(0, NOTICE_LIMIT);

const rangeOf = (name, limits) => {
  const range = parseRangeName(String(name).trim().toUpperCase());
  return range === undefined || range.bottom >= limits.rows || range.right >= limits.columns ? undefined : range;
};

/** The note to keep for what Clark sent, or the reason none can be: `empty` or `range`. */
export function noticeFrom(input, sheet, limits) {
  const text = clean(input.text ?? "");
  if (text === "") return { problem: "empty" };
  if (typeof input.range !== "string" || input.range.trim() === "") return { note: { text, sheet } };
  const range = rangeOf(input.range, limits);
  return range === undefined ? { problem: "range" } : { note: { text, sheet, range: rangeName(range) } };
}

/** The note as saved in widget state, or `null` when there is none or it cannot be read. */
export function readNoticed(value, limits) {
  if (value === null || typeof value !== "object" || typeof value.text !== "string") return null;
  const sheet = Number.isInteger(value.sheet) && value.sheet >= 0 ? value.sheet : 0;
  const made = noticeFrom({ text: value.text, range: value.range }, sheet, limits);
  return made.note ?? null;
}
