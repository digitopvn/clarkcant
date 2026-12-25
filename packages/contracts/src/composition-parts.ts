import { type AssumedValues, type LeftOutValues, MAX_ASSUMED_NAMES, assumedAmong, leftOutAmong } from "./composition-assumed.ts";
import { type CellValue, tidyNumber } from "./composition-expression.ts";
import { type CompositionGraph, type GraphValues, graphKeepsRow } from "./composition-graph.ts";
import type { PartRows } from "./composition-edits.ts";
import {
  type ColumnType,
  type CompositionColumn,
  type CompositionDataSpec,
  type CompositionTable,
  type DerivedRow,
  type DerivedTable,
  type DerivedTotal,
  readCrop,
  rowLabel,
  totalUnit,
  valueTypeOf,
} from "./composition-tables.ts";
import { MAX_LIST_ITEMS } from "./form-fields.ts";
import { MAX_MAP_DESCRIPTION, MAX_MAP_FEATURES, MAX_MAP_LABEL } from "./map-view.ts";
import { MAX_DETAIL_ITEMS } from "./status-cards.ts";
import { writeDay } from "./written-dates.ts";
import { MAX_CHART_SERIES } from "./xy-charts.ts";

/**
 * What each kind of part shows of the surface's rows.
 *
 * A part names the tables it shows, and everything else follows from the roles their columns play: the same rows are
 * bars on a track, pins on a map, thumbnails to choose from and lines in a table. A part is handed values the host
 * worked out and never a way to work them out itself, so adding a kind of part adds a projection here and nothing to
 * the rules above it.
 */

export const TRACK_ID = "canvas.track@1";
export const PICKS_ID = "canvas.picks@1";
export const SKETCH_ID = "canvas.sketch@1";
export const TRACK_SELECT_EVENT = "track.select";
export const PICKS_SELECT_EVENT = "picks.select";
export const MAX_TRACK_LANES = 4;
export const MAX_PICKS = 60;
const MAX_GALLERY_PICTURES = 48;

export type PartLocale = "en" | "vi";

/** A stretch on a lane. */
export interface TrackItem {
  id: string;
  label: string;
  start: number;
  duration: number;
  group?: string;
  /** Why it no longer matches what it follows, in the words of the relation. */
  stale?: string;
}
export interface TrackLane {
  table: string;
  label: string;
  unit?: string;
  arrange: "free" | "push" | "packed";
  editable: boolean;
  /** The least and the most a stretch may last here, and the step an arrow key moves it by. */
  least?: number;
  most?: number;
  step?: number;
  items: TrackItem[];
}

export interface PickItem {
  id: string;
  label: string;
  note?: string;
  picture?: string;
  crop?: string;
  chosen: boolean | null;
}

export interface ProjectedPart {
  props: Record<string, unknown>;
  /** Rows for the parts that draw a dataset. */
  rows?: Record<string, unknown>[];
  /** Rows the part cannot place, by name: shown beside it, and never given a place nobody said. */
  unplaced: { id: string; name: string; reason: "no-place" | "bad-place" | "no-picture" | "no-time" | "no-value" }[];
  /** Rows left out only because the part shows a bounded number. */
  hidden: number;
  /** How many rows the part was given, before it could place them. */
  shown: number;
  /** The values behind the drawing that nobody gave; absent when there are none. */
  assumed?: AssumedValues;
  /** Empty values the drawn numbers were added up without; absent when there are none. */
  leftOut?: LeftOutValues;
  /** The controls hide every row the part has: nothing matches, which is not the same as there being nothing. */
  noMatch?: true;
  /** Every value behind the part was assumed, also while the controls hide all of its rows. */
  example?: true;
}

type RoleNeed = (table: CompositionTable, rows: PartRows) => string | undefined;

const labelled: RoleNeed = (table, rows) => (rows.label ?? table.roles?.label) === undefined ? `"${table.key}" needs roles.label, the column that names a row` : undefined;
const pictured: RoleNeed = (table, rows) => (table.roles?.picture === undefined ? `"${table.key}" needs roles.picture, the column holding each row's picture` : labelled(table, rows));
const charted: RoleNeed = (table, rows) => {
  // Rows put into groups are counted when no number is named, and a group is its own label.
  if (rows.group !== undefined && rows.value === undefined && rows.fields === undefined) return undefined;
  // Words among several fields are refused of a chart being made. One already kept with them has always drawn its number.
  const value = rows.value ?? table.columns.find((column) => column.type === "number" && rows.fields?.includes(column.key) === true)?.key ?? firstNumber(table);
  if (value === undefined) return `"${table.key}" has no number column to draw; give "value"`;
  const column = table.columns.find((entry) => entry.key === value);
  if (column !== undefined && column.type !== "number") return `"${value}" is ${column.type}, and a chart draws numbers`;
  return rows.group === undefined ? labelled(table, rows) : undefined;
};

/** Parts that can show the surface's own rows, how many tables each takes at once and what those tables need. */
export const ROW_PARTS: Readonly<Record<string, { tables: number; needs: RoleNeed }>> = {
  "canvas.table@1": { tables: 1, needs: () => undefined },
  "canvas.list@1": { tables: 1, needs: labelled },
  "canvas.details@1": { tables: 4, needs: (table, rows) => (rows.fields === undefined && (table.totals ?? []).length === 0 ? `"${table.key}" has no totals to show; give it totals, or "fields" to show the chosen row's` : undefined) },
  "canvas.bar@1": { tables: 1, needs: charted },
  "canvas.line@1": { tables: 1, needs: charted },
  "canvas.donut@1": { tables: 1, needs: charted },
  "canvas.gallery@1": { tables: 1, needs: pictured },
  "canvas.carousel@1": { tables: 1, needs: pictured },
  "canvas.map@1": { tables: 1, needs: (table, rows) => (table.roles?.place === undefined ? `"${table.key}" needs roles.place, its longitude and latitude columns` : labelled(table, rows)) },
  [TRACK_ID]: { tables: MAX_TRACK_LANES, needs: (table, rows) => (table.roles?.interval === undefined ? `"${table.key}" needs roles.interval, its start and duration columns` : labelled(table, rows)) },
  [PICKS_ID]: { tables: 1, needs: (table, rows) => (table.roles?.choose === undefined ? `"${table.key}" needs roles.choose, the true/false column a choice is kept in` : labelled(table, rows)) },
};

/** Props a part takes itself; everything a row decides is refused, so a part never shows a value no row holds. */
const OWN_PROPS: Readonly<Record<string, readonly string[]>> = {
  "canvas.table@1": ["title", "pageSize", "selection", "searchable"],
  "canvas.list@1": ["title", "selection", "pageSize", "emptyText"],
  "canvas.details@1": ["title"],
  "canvas.bar@1": ["title"],
  "canvas.line@1": ["title"],
  "canvas.donut@1": ["title"],
  "canvas.gallery@1": ["title"],
  "canvas.carousel@1": ["title"],
  "canvas.map@1": ["title", "view"],
  [TRACK_ID]: ["title"],
  [PICKS_ID]: ["title"],
};

const CHARTS: ReadonlySet<string> = new Set(["canvas.bar@1", "canvas.line@1", "canvas.donut@1"]);

/**
 * Why a chart cannot draw these fields as asked, or a part cannot group rows.
 *
 * Asked of a part being made and not of one already kept: a kept one that names more than it can draw still draws the
 * rest, and refusing it would take the whole surface away.
 */
export function chartRowsProblems(spec: CompositionDataSpec, definitionId: string, rows: PartRows): string[] {
  if (!CHARTS.has(definitionId)) return rows.group === undefined ? [] : [`${definitionId} does not group rows; "group" belongs to ${[...CHARTS].join(", ")}`];
  const problems: string[] = [];
  if (rows.fields !== undefined && rows.value !== undefined) problems.push(`${definitionId} takes "value" for one number or "fields" for several, not both`);
  if (rows.fields === undefined) return problems;
  const columns = spec.tables.find((table) => table.key === rows.tables[0])?.columns.filter((column) => rows.fields?.includes(column.key)) ?? [];
  const words = columns.filter((column) => column.type !== "number");
  if (words.length > 0) problems.push(`${definitionId} draws numbers, and ${words.map((column) => `"${column.key}" is ${column.type}`).join(", ")}; name what the rows are called by in "label" and put rows together by "group"`);
  if (rows.fields.length > 1 && definitionId !== "canvas.bar@1") problems.push(`${definitionId} draws one number; name it in "value", or use canvas.bar@1 for several side by side`);
  if (rows.fields.length > MAX_CHART_SERIES) problems.push(`a bar chart draws ${String(MAX_CHART_SERIES)} numbers side by side at most`);
  const units = new Set(columns.map((column) => column.unit ?? ""));
  if (units.size > 1) problems.push(`one chart has one unit, and these fields are in ${[...units].map((unit) => unit || "no unit").join(", ")}; use one chart for each unit`);
  return problems;
}

/** The numbers a chart draws, in the order asked for: only those it can show on one scale. */
function chartColumns(rows: PartRows, table: CompositionTable, definitionId: string): CompositionColumn[] {
  if (rows.group !== undefined && rows.value === undefined && rows.fields === undefined) return [];
  const numbersAmong = (keys: readonly (string | undefined)[]) => keys.flatMap((key) => table.columns.find((column) => column.key === key && column.type === "number") ?? []);
  const named = numbersAmong(rows.value === undefined ? rows.fields ?? [] : [rows.value]);
  const numbers = named.length > 0 ? named : numbersAmong([firstNumber(table)]);
  return numbers.filter((column) => column.unit === numbers[0]?.unit).slice(0, definitionId === "canvas.bar@1" ? MAX_CHART_SERIES : 1);
}

function firstNumber(table: CompositionTable): string | undefined {
  const placed = new Set([table.roles?.place?.longitude, table.roles?.place?.latitude, table.roles?.interval?.start]);
  return table.columns.find((column) => column.type === "number" && !placed.has(column.key))?.key;
}

/** The fields of the surface's rows one part is narrowed by: every table it shows has to have the field. */
export function partFields(spec: CompositionDataSpec, rows: PartRows | undefined): Record<string, string> | undefined {
  if (rows === undefined) return undefined;
  const tables = rows.tables.flatMap((key) => spec.tables.find((table) => table.key === key) ?? []);
  const [first, ...others] = tables;
  if (first === undefined) return {};
  return Object.fromEntries(first.columns
    .filter((column) => others.every((table) => table.columns.some((entry) => entry.key === column.key && valueTypeOf(entry) === valueTypeOf(column))))
    // What a control holds is compared with a date as the text both are kept as.
    .map((column) => [column.key, column.type === "date" ? "text" : valueTypeOf(column)]));
}

/** Why a part cannot show these rows, or an empty list when it can. */
export function partRowsProblems(spec: CompositionDataSpec, definitionId: string, rows: PartRows, props: Readonly<Record<string, unknown>>): string[] {
  const part = Object.hasOwn(ROW_PARTS, definitionId) ? ROW_PARTS[definitionId] : undefined;
  if (part === undefined) return [`${definitionId} does not show rows; the parts that do are ${Object.keys(ROW_PARTS).join(", ")}`];
  const problems: string[] = [];
  if (rows.tables.length > part.tables) problems.push(`${definitionId} shows ${String(part.tables)} table${part.tables === 1 ? "" : "s"} at most, not ${String(rows.tables.length)}`);
  if (new Set(rows.tables).size !== rows.tables.length) problems.push("a part names the same table twice");
  for (const key of rows.tables) {
    const table = spec.tables.find((entry) => entry.key === key);
    if (table === undefined) {
      problems.push(`there is no table "${key}"; the tables are ${spec.tables.map((entry) => entry.key).join(", ")}`);
      continue;
    }
    const known = new Set(table.columns.map((column) => column.key));
    for (const field of [...(rows.fields ?? []), rows.label, rows.value, rows.group]) {
      if (field !== undefined && !known.has(field)) problems.push(`"${key}" has no field "${field}"; its fields are ${[...known].join(", ")}`);
    }
    const need = part.needs(table, rows);
    if (need !== undefined) problems.push(`${definitionId}: ${need}`);
  }
  const own = OWN_PROPS[definitionId] ?? [];
  const extra = Object.keys(props).filter((key) => !own.includes(key));
  if (extra.length > 0) problems.push(`${definitionId} takes ${extra.join(", ")} from its rows; beside "rows" it takes ${own.join(", ")}`);
  return problems;
}

/* ------------------------------------------------------------------ *
 * Showing values
 * ------------------------------------------------------------------ */

const YES_NO = { en: ["yes", "no"], vi: ["có", "không"] } as const;

/** A number the way a person reads it here, with its unit when it has one. A very small one is never shown as 0. */
export function formatAmount(value: number, unit: string | undefined, locale: PartLocale): string {
  const text = value.toLocaleString(locale === "vi" ? "vi-VN" : "en-US", value !== 0 && Math.abs(value) < 0.01 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 3 });
  return unit === undefined ? text : `${text} ${unit}`;
}

const GROUPED = { en: /^[-+]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/u, vi: /^[-+]?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/u } as const;

/**
 * Read a number a person typed, the way it is shown to them: "1.160" beside "1.160 USD" is over a thousand in
 * Vietnamese. The mark for thousands counts as one only where every group it makes has three digits, so "3.5" and
 * "3,5" are three and a half in both languages. Without `grouped` it is always the decimal mark, for a coordinate.
 */
export function readAmount(text: string, locale: PartLocale, grouped = true): number | undefined {
  const typed = text.replace(/\s/gu, "");
  const plain = (grouped && GROUPED[locale].test(typed) ? typed.replaceAll(locale === "vi" ? "." : ",", "") : typed).replace(",", ".");
  return /^[-+]?(?:\d+\.?\d*|\.\d+)$/u.test(plain) ? Number(plain) : undefined;
}

/** A number in a field, which `readAmount` reads back as the same one: no thousands, no unit, nothing rounded. */
export function writeAmount(value: number, locale: PartLocale): string {
  const plain = String(value);
  // Written out in full where JavaScript would shorten it to a power of ten, which nobody types and nothing here reads.
  const text = plain.includes("e") ? value.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 17 }) : plain;
  return locale === "vi" ? text.replace(".", ",") : text;
}

export function formatCell(value: CellValue | undefined, column: Pick<CompositionColumn, "type" | "unit">, locale: PartLocale): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return formatAmount(value, column.unit, locale);
  if (typeof value === "boolean") return YES_NO[locale][value ? 0 : 1];
  if (column.type === "date") return writeDay(value, locale);
  if (column.type === "crop") {
    const crop = readCrop(value);
    return crop === undefined ? "" : `${String(Math.round(crop.width * 100))}% × ${String(Math.round(crop.height * 100))}%`;
  }
  return value;
}

const oneLine = (text: string, most: number) => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > most ? `${flat.slice(0, most - 1)}…` : flat;
};
const UNREADABLE: readonly ColumnType[] = ["picture", "crop"];

/**
 * The columns that say something in words when nobody chose which to show.
 *
 * A row's own name ("k1") is for telling rows apart, so it is left out unless somebody gave its column a name people
 * read or the rows have no other.
 */
export function readableColumns(table: CompositionTable): CompositionColumn[] {
  const readable = table.columns.filter((column) => !UNREADABLE.includes(column.type));
  const said = readable.filter((column) => column.key !== table.rowId || column.label !== column.key || column.key === table.roles?.label);
  return said.length === 0 ? readable : said;
}

/** The rows a part shows now: its table's order, narrowed by whatever the surface's controls say. */
export function rowsInView(table: DerivedTable, graph: CompositionGraph | undefined, values: GraphValues, sectionId: string): DerivedRow[] {
  return table.ranked.filter((row) => graphKeepsRow(graph, values, sectionId, row));
}

export interface PartRequestView {
  sectionId: string;
  definitionId: string;
  props: Readonly<Record<string, unknown>>;
  rows: PartRows;
}

/** The columns of a table one kind of part draws, the name of a row last: what matters is what is said about it. */
function drawnFields(part: PartRequestView, table: CompositionTable): string[] {
  const roles = table.roles ?? {};
  const label = part.rows.label ?? roles.label;
  const fields: (string | undefined)[] = (() => {
    switch (part.definitionId) {
      case "canvas.table@1": return part.rows.fields ?? readableColumns(table).map((column) => column.key);
      case "canvas.list@1": return [...(part.rows.fields ?? [roles.note]), part.rows.value, label];
      // A total has no row to name.
      case "canvas.details@1": return part.rows.fields ?? (table.totals ?? []).map((total) => total.of);
      case "canvas.bar@1":
      case "canvas.line@1":
      case "canvas.donut@1": return [...chartColumns(part.rows, table, part.definitionId).map((column) => column.key), part.rows.group ?? label];
      case "canvas.gallery@1":
      case "canvas.carousel@1": return [roles.picture, roles.note, label];
      case "canvas.map@1": return [roles.place?.longitude, roles.place?.latitude, roles.note, label];
      case TRACK_ID: return [roles.interval?.start, roles.interval?.duration, roles.group, label];
      // Choosing and cropping are decisions, not facts somebody could have assumed.
      case PICKS_ID: return [roles.picture, roles.note, label];
      default: return [];
    }
  })();
  return fields.filter((field): field is string => field !== undefined);
}

/** One part, drawn from the rows it names, with which of the values behind it were only assumed or still missing. */
export function projectPart(part: PartRequestView, derived: readonly DerivedTable[], graph: CompositionGraph | undefined, values: GraphValues, locale: PartLocale): ProjectedPart {
  const totals = part.definitionId === "canvas.details@1" && part.rows.fields === undefined;
  const drawn = part.rows.tables.flatMap((key) => {
    const table = derived.find((entry) => entry.key === key);
    return table === undefined ? [] : [{ table, rows: totals ? table.rows : rowsInView(table, graph, values, part.sectionId), fields: drawnFields(part, table.spec) }];
  });
  const assumed = assumedAmong(drawn, derived, locale);
  const noMatch = drawn.every((entry) => entry.rows.length === 0) && drawn.some((entry) => entry.table.rows.length > 0);
  // With no row in view, what the part holds is still what says whether it is a sample.
  const example = (noMatch ? assumedAmong(drawn.map((entry) => ({ ...entry, rows: entry.table.rows })), derived, locale) : assumed)?.all === true;
  const parts = drawPart(part, derived, graph, values, locale);
  const without = [parts.leftOut, leftOutAmong(drawn, derived, locale)].filter((entry) => entry !== undefined);
  const leftOut = { count: without.reduce((count, entry) => count + entry.count, 0), names: without.flatMap((entry) => entry.names).slice(0, MAX_ASSUMED_NAMES) };
  return { ...parts, ...(assumed === undefined ? {} : { assumed }), ...(leftOut.count === 0 ? {} : { leftOut }), ...(noMatch ? { noMatch: true as const } : {}), ...(example ? { example: true as const } : {}) };
}

function drawPart(part: PartRequestView, derived: readonly DerivedTable[], graph: CompositionGraph | undefined, values: GraphValues, locale: PartLocale): ProjectedPart {
  const tables = part.rows.tables.flatMap((key) => derived.find((table) => table.key === key) ?? []);
  const [table] = tables;
  const base: ProjectedPart = { props: { ...part.props }, unplaced: [], hidden: 0, shown: 0 };
  if (table === undefined) return base;
  const rows = rowsInView(table, graph, values, part.sectionId);
  base.shown = rows.length;
  const labelOf = (row: DerivedRow) => oneLine(rowLabel(table.spec, row, part.rows.label, locale), 200) || row.id;
  const leave = (row: DerivedRow, reason: ProjectedPart["unplaced"][number]["reason"]) => base.unplaced.push({ id: row.id, name: labelOf(row), reason });
  const column = (key: string | undefined) => table.spec.columns.find((entry) => entry.key === key);
  const roles = table.spec.roles ?? {};
  /** A note as text: a date in the reader's language, anything else as it is. */
  const said = (row: DerivedRow, key: string): string => {
    const text = String(row.cells[key] ?? "");
    return column(key)?.type === "date" ? writeDay(text, locale) : text;
  };

  switch (part.definitionId) {
    case "canvas.table@1": {
      const columns = part.rows.fields?.flatMap((key) => column(key) ?? []) ?? readableColumns(table.spec);
      return {
        ...base,
        rows: rows.map((row) => ({ ...Object.fromEntries(columns.map((entry) => [entry.key, UNREADABLE.includes(entry.type) ? formatCell(row.cells[entry.key], entry, locale) : row.cells[entry.key] ?? null])), id: row.id })),
        props: {
          ...part.props,
          datasetRef: `rows:${table.key}`,
          rowIdField: "id",
          columns: columns.map((entry) => ({
            key: entry.key,
            label: entry.label,
            type: valueTypeOf(entry),
            ...(entry.unit === undefined ? {} : { format: { unit: entry.unit } }),
          })),
        },
      };
    }
    case "canvas.list@1": {
      const note = column(roles.note);
      const fields = (part.rows.fields ?? []).flatMap((key) => column(key) ?? []);
      const meta = column(part.rows.value);
      const items = rows.slice(0, MAX_LIST_ITEMS).map((row) => {
        const subtitle = fields.length > 0
          ? fields.map((entry) => { const text = formatCell(row.cells[entry.key], entry, locale); return text === "" ? "" : `${entry.label}: ${text}`; }).filter((text) => text !== "").join(" · ")
          : note === undefined ? "" : formatCell(row.cells[note.key], note, locale);
        const end = meta === undefined ? "" : formatCell(row.cells[meta.key], meta, locale);
        return { id: row.id, title: labelOf(row), ...(subtitle === "" ? {} : { subtitle: oneLine(subtitle, 300) }), ...(end === "" ? {} : { meta: oneLine(end, 80) }) };
      });
      return { ...base, hidden: rows.length - items.length, props: { ...part.props, items } };
    }
    case "canvas.details@1":
      return { ...base, props: { ...part.props, items: detailItems(part, tables, graph, values, locale) } };
    case "canvas.bar@1":
    case "canvas.line@1":
    case "canvas.donut@1": {
      const group = column(part.rows.group);
      const values = chartColumns(part.rows, table.spec, part.definitionId);
      if (values.length === 0 && group === undefined) return base;
      const names = values.length === 0 ? [PART_TEXT[locale].rows] : values.map((value) => (value.label === "label" || values.some((other) => other !== value && other.label === value.label) ? value.key : value.label));
      const drawn = rows.filter((row) => {
        if ((group === undefined || (row.cells[group.key] ?? null) !== null) && (values.length === 0 || values.some((value) => typeof row.cells[value.key] === "number"))) return true;
        leave(row, "no-value");
        return false;
      });
      const numbersOf = (row: DerivedRow) => (values.length === 0 ? [1] : values.map((value) => row.cells[value.key] ?? null));
      const props = { ...part.props, datasetRef: `rows:${table.key}`, series: names, ...(values[0]?.unit === undefined ? {} : { unit: values[0].unit }) };
      if (group === undefined) return { ...base, rows: drawn.map((row) => ({ label: labelOf(row), ...Object.fromEntries(numbersOf(row).map((number, index) => [names[index] ?? "", number])) })), props };
      const groups = new Map<string | number | boolean, (number | null)[]>();
      for (const row of drawn) {
        const key = row.cells[group.key] ?? "";
        const sums = groups.get(key) ?? names.map(() => null);
        groups.set(key, numbersOf(row).map((number, index) => (typeof number === "number" ? tidyNumber((sums[index] ?? 0) + number) : sums[index] ?? null)));
      }
      // A group added up without one of its rows is still a number, and looks finished.
      const without = drawn.flatMap((row) => values.flatMap((value) => ((row.cells[value.key] ?? null) === null ? [`${labelOf(row)} (${value.label})`] : [])));
      if (without.length > 0) base.leftOut = { count: without.length, names: without.slice(0, MAX_ASSUMED_NAMES) };
      const ordered = [...groups];
      // Days and numbers have an order of their own; words keep the order the rows are in.
      if (group.type === "date" || group.type === "number") ordered.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
      return {
        ...base,
        rows: ordered.map(([key, sums]) => {
          const said = oneLine(formatCell(key, group, locale), 200);
          return { label: group.type === "boolean" ? `${group.label}: ${said}` : said, ...Object.fromEntries(sums.map((sum, index) => [names[index] ?? "", sum])) };
        }),
        props,
      };
    }
    case "canvas.gallery@1":
    case "canvas.carousel@1": {
      const pictures = rows.filter((row) => {
        if (typeof row.cells[roles.picture ?? ""] === "string") return true;
        leave(row, "no-picture");
        return false;
      });
      const kept = pictures.slice(0, MAX_GALLERY_PICTURES);
      return {
        ...base,
        hidden: pictures.length - kept.length,
        rows: kept.map((row) => ({ imageRef: row.cells[roles.picture ?? ""] })),
        props: { ...part.props, imageRefs: kept.map((row) => row.cells[roles.picture ?? ""]), alts: kept.map((row) => oneLine([labelOf(row), roles.note === undefined ? "" : said(row, roles.note)].filter((text) => text !== "").join(": "), 300)) },
      };
    }
    case "canvas.map@1": {
      const features: Record<string, unknown>[] = [];
      let hidden = 0;
      for (const row of rows) {
        const longitude = row.cells[roles.place?.longitude ?? ""];
        const latitude = row.cells[roles.place?.latitude ?? ""];
        if (typeof longitude !== "number" || typeof latitude !== "number") leave(row, "no-place");
        else if (Math.abs(longitude) > 180 || Math.abs(latitude) > 85) leave(row, "bad-place");
        else if (features.length >= MAX_MAP_FEATURES) hidden += 1;
        else {
          const note = roles.note === undefined ? "" : oneLine(said(row, roles.note), MAX_MAP_DESCRIPTION);
          features.push({ id: row.id, label: oneLine(labelOf(row), MAX_MAP_LABEL), ...(note === "" ? {} : { description: note }), geometry: { type: "Point", coordinates: [longitude, latitude] } });
        }
      }
      return { ...base, hidden, props: { ...part.props, features } };
    }
    case TRACK_ID: {
      const lanes = tables.map((entry): TrackLane => {
        const interval = entry.spec.roles?.interval;
        const duration = entry.spec.columns.find((candidate) => candidate.key === interval?.duration);
        const start = entry.spec.columns.find((candidate) => candidate.key === interval?.start);
        const items: TrackItem[] = [];
        for (const row of entry.rows.filter((candidate) => graphKeepsRow(graph, values, part.sectionId, candidate))) {
          const at = row.cells[interval?.start ?? ""];
          const length = row.cells[interval?.duration ?? ""];
          const name = oneLine(rowLabel(entry.spec, row, undefined, locale), 200) || row.id;
          if (typeof at !== "number" || typeof length !== "number") {
            base.unplaced.push({ id: row.id, name, reason: "no-time" });
            continue;
          }
          const grouped = entry.spec.columns.find((candidate) => candidate.key === entry.spec.roles?.group);
          const group = grouped === undefined ? null : row.cells[grouped.key] ?? null;
          items.push({ id: row.id, label: name, start: at, duration: length, ...(group === null ? {} : { group: grouped?.type === "date" ? writeDay(String(group), locale) : String(group) }), ...(row.stale[0] === undefined ? {} : { stale: row.stale[0].label }) });
        }
        return {
          table: entry.key, label: entry.spec.label, arrange: interval?.arrange ?? "free",
          ...(duration?.unit === undefined ? {} : { unit: duration.unit }),
          editable: duration?.editable !== false && (interval?.arrange === "packed" || start?.editable !== false),
          ...(duration?.min === undefined ? {} : { least: duration.min }),
          ...(duration?.max === undefined ? {} : { most: duration.max }),
          ...(duration?.step === undefined ? {} : { step: duration.step }),
          items,
        };
      });
      return { ...base, props: { ...part.props, lanes } };
    }
    case PICKS_ID: {
      const items = rows.slice(0, MAX_PICKS).map((row): PickItem => {
        const picture = row.cells[roles.picture ?? ""] ?? null;
        const crop = row.cells[roles.crop ?? ""] ?? null;
        const note = roles.note === undefined ? "" : said(row, roles.note);
        const chosen = row.cells[roles.choose?.field ?? ""] ?? null;
        return {
          id: row.id, label: labelOf(row), chosen: typeof chosen === "boolean" ? chosen : null,
          ...(note === "" ? {} : { note: note.slice(0, 500) }),
          ...(typeof picture === "string" ? { picture } : {}),
          ...(typeof crop === "string" ? { crop } : {}),
        };
      });
      return { ...base, hidden: rows.length - items.length, props: { ...part.props, mode: roles.choose?.mode ?? "many", pictures: roles.picture !== undefined, items } };
    }
    default:
      return base;
  }
}

/** Totals of the tables, or the fields of the one row a control has chosen. */
function detailItems(part: PartRequestView, tables: readonly DerivedTable[], graph: CompositionGraph | undefined, values: GraphValues, locale: PartLocale): { label: string; value: string }[] {
  const items: { label: string; value: string }[] = [];
  const add = (label: string, value: string) => { if (value !== "" && items.length < MAX_DETAIL_ITEMS) items.push({ label: oneLine(label, 80), value: oneLine(value, 300) }); };
  for (const table of tables) {
    if (part.rows.fields !== undefined) {
      const rows = rowsInView(table, graph, values, part.sectionId);
      const [row] = rows;
      if (row === undefined || rows.length !== 1) continue;
      for (const key of part.rows.fields) {
        const column = table.spec.columns.find((entry) => entry.key === key);
        if (column !== undefined) add(column.label, formatCell(row.cells[key], column, locale));
      }
      continue;
    }
    for (const total of table.totals) add(total.label, describeTotal(total, table.spec, locale));
  }
  return items;
}

/** A total with its unit, and how many rows it could not count when some have no value. */
export function describeTotal(total: DerivedTotal, table: CompositionTable, locale: PartLocale): string {
  if (total.value === null) return "";
  const text = formatAmount(total.value, totalUnit(total, table.columns), locale);
  if (total.without === 0 || total.total === "count") return text;
  return `${text} (${locale === "vi" ? `chưa tính ${String(total.without)} dòng còn thiếu` : `${String(total.without)} rows still missing`})`;
}

const PART_TEXT = {
  en: { rows: "Rows", more: (count: number) => `and ${String(count)} more`, none: "no rows", noMatch: "no rows match", stale: "out of step", missing: "missing", chosen: "chosen", left: "left out", unplaced: "Not placed", example: "Every value here was assumed, not given", assumed: (names: string, more: number) => `Assumed, not given: ${names}${more > 0 ? ` and ${String(more)} more` : ""}`, without: (count: number, names: string) => `Worked out without ${String(count)} empty value${count === 1 ? "" : "s"}: ${names}` },
  vi: { rows: "Số dòng", more: (count: number) => `và ${String(count)} dòng nữa`, none: "chưa có dòng nào", noMatch: "không có dòng nào khớp", stale: "không còn khớp", missing: "còn thiếu", chosen: "đã chọn", left: "đã loại", unplaced: "Chưa xếp chỗ", example: "Mọi giá trị ở đây đều do Clark giả định", assumed: (names: string, more: number) => `Clark giả định: ${names}${more > 0 ? ` và ${String(more)} giá trị nữa` : ""}`, without: (count: number, names: string) => `Chưa tính ${String(count)} giá trị còn trống: ${names}` },
} as const;

/**
 * A part in words, for a reader who cannot see it and for a turn that is told what the person has in front of them.
 *
 * Written from the same rows the part draws, one line per row, so it says a row is out of step or has no place exactly
 * when the drawing does.
 */
export function partText(part: PartRequestView, derived: readonly DerivedTable[], graph: CompositionGraph | undefined, values: GraphValues, locale: PartLocale, limit: number): string {
  const say = PART_TEXT[locale];
  const projected = projectPart(part, derived, graph, values, locale);
  // First, so a text cut short never leaves it out.
  const assumed = projected.assumed;
  const lines: string[] = assumed === undefined ? [] : [assumed.all ? say.example : say.assumed(assumed.names.join(", "), assumed.count - assumed.names.length)];
  if (projected.leftOut !== undefined) lines.push(say.without(projected.leftOut.count, `${projected.leftOut.names.join(", ")}${projected.leftOut.count > projected.leftOut.names.length ? "…" : ""}`));
  if (part.definitionId === "canvas.details@1") {
    for (const item of projected.props.items as { label: string; value: string }[]) lines.push(`${item.label}: ${item.value}`);
  } else if (part.rows.group !== undefined && CHARTS.has(part.definitionId)) {
    const unit = typeof projected.props.unit === "string" ? projected.props.unit : undefined;
    for (const { label, ...sums } of projected.rows ?? []) {
      lines.push(`${String(label)} — ${Object.entries(sums).flatMap(([name, sum]) => (typeof sum === "number" ? [`${name} ${formatAmount(sum, unit, locale)}`] : [])).join(", ")}`);
    }
    if (projected.shown === 0) lines.push(projected.noMatch === true ? say.noMatch : say.none);
  } else {
    for (const key of part.rows.tables) {
      const table = derived.find((entry) => entry.key === key);
      if (table === undefined) continue;
      const rows = rowsInView(table, graph, values, part.sectionId);
      if (part.rows.tables.length > 1) lines.push(`${table.spec.label}:`);
      if (rows.length === 0) lines.push(table.rows.length > 0 ? say.noMatch : say.none);
      const label = part.rows.label ?? table.spec.roles?.label;
      const interval = table.spec.roles?.interval;
      const fields = part.rows.fields ?? (part.definitionId === TRACK_ID && interval !== undefined ? [interval.start, interval.duration] : readableColumns(table.spec).map((column) => column.key));
      for (const row of rows) {
        const values_ = fields.filter((field) => field !== label && field !== table.spec.rowId).flatMap((field) => {
          const column = table.spec.columns.find((entry) => entry.key === field);
          const text = column === undefined ? "" : formatCell(row.cells[field], column, locale);
          return column === undefined || text === "" ? [] : [`${column.label} ${text}`];
        });
        const choice = part.definitionId === PICKS_ID ? row.cells[table.spec.roles?.choose?.field ?? ""] : null;
        const notes = [
          ...(choice === true ? [say.chosen] : choice === false ? [say.left] : []),
          ...row.stale.map((mark) => `${say.stale}: ${mark.label}`),
          ...row.missing.map((field) => `${say.missing}: ${table.spec.columns.find((column) => column.key === field)?.label ?? field}`),
        ];
        lines.push(`${rowLabel(table.spec, row, part.rows.label, locale)}${values_.length === 0 ? "" : ` — ${values_.join(", ")}`}${notes.length === 0 ? "" : ` (${notes.join("; ")})`}`);
      }
    }
  }
  if (projected.unplaced.length > 0) lines.push(`${say.unplaced}: ${projected.unplaced.map((row) => row.name).join(", ")}`);
  const kept: string[] = [];
  let length = 0;
  for (const [index, text] of lines.entries()) {
    const more = say.more(lines.length - index);
    if (length + text.length + 1 + more.length > limit) {
      kept.push(more);
      break;
    }
    kept.push(text);
    length += text.length + 1;
  }
  return kept.join("\n").slice(0, limit) || say.none;
}
