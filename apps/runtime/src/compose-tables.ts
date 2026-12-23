import {
  type AppIntentLocale,
  type CellValue,
  type ColumnType,
  type CompositionDataSpec,
  type CompositionRows,
  type CompositionSourceRows,
  type PartRows,
  COLUMN_TYPES,
  MAX_COMPOSITION_TABLES,
  MAX_TABLE_COLUMNS,
  ROW_ID_FIELD,
  checkCompositionDataSpec,
  columnDateOrder,
  compositionUnitProblems,
  dateOrderOf,
  isIsoDay,
  partRowsSchema,
  readWrittenDay,
  startCompositionDocument,
  writeDay,
} from "@clarkcant/contracts";

import { type Given, withGivenValues } from "./given-values.ts";
import type { StatedLayoutDataset } from "./stated-data.ts";

/**
 * Reading the tables a model proposed for a composed surface.
 *
 * The rows are the datasets the same call stated; a table says what their columns mean. What a model leaves out and the
 * rows can answer is filled in from them: a column nobody described is still shown under its own name, its kind is read
 * from its values, and `id` names the rows when there is one. What the rows cannot answer, such as where the numbers
 * came from, is not guessed at: rows without an origin are shown as assumed.
 */

export interface CompiledTables {
  data: CompositionDataSpec;
  /** Which stated dataset fills each table. */
  sources: { table: string; ref: string }[];
  /** The same rows under each table's key, with pictures resolved to what the node holds. */
  rows: CompositionSourceRows;
  /** The rows as the surface holds them now, when a part is changed on one that is already in use. */
  current?: CompositionRows;
}

export type ReadTablesResult = { ok: true; tables?: CompiledTables } | { ok: false; problems: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What a column holds when nobody said: the kind every value in it shares, or text when they differ. */
function kindOf(rows: readonly Readonly<Record<string, CellValue>>[], field: string): ColumnType {
  const values = rows.map((row) => row[field]).filter((value) => value !== null && value !== undefined && value !== "");
  if (values.length > 0 && values.every((value) => typeof value === "string" && readWrittenDay(value).kind !== "none")) return "date";
  const kinds = new Set(values.map((value) => typeof value));
  return kinds.size === 1 && kinds.has("number") ? "number" : kinds.size === 1 && kinds.has("boolean") ? "boolean" : "text";
}

/** What a column a role made necessary is called when nobody named it: a field name such as "start" is not for a person. */
const ROLE_LABELS: Record<AppIntentLocale, Record<"start" | "duration" | "longitude" | "latitude", string>> = {
  en: { start: "Start", duration: "Length", longitude: "Longitude", latitude: "Latitude" },
  vi: { start: "Bắt đầu", duration: "Độ dài", longitude: "Kinh độ", latitude: "Vĩ độ" },
};

function roleLabels(table: Record<string, unknown>, locale: AppIntentLocale): Map<unknown, string> {
  const roles = isRecord(table.roles) ? table.roles : {};
  const interval = isRecord(roles.interval) ? roles.interval : {};
  const place = isRecord(roles.place) ? roles.place : {};
  const words = ROLE_LABELS[locale];
  return new Map([[interval.start, words.start], [interval.duration, words.duration], [place.longitude, words.longitude], [place.latitude, words.latitude]]);
}

function readColumns(table: Record<string, unknown>, dataset: StatedLayoutDataset, where: string, problems: string[], locale: AppIntentLocale): Record<string, unknown>[] {
  const given = table.columns;
  if (given !== undefined && (!Array.isArray(given) || given.some((column) => typeof column !== "string" && !isRecord(column)))) {
    problems.push(`${where}.columns is a list of {"key","label","type",…}`);
    return [];
  }
  const described = ((given ?? []) as (string | Record<string, unknown>)[]).map((column) => (typeof column === "string" ? { key: column } : column));
  for (const column of described) {
    if (typeof column.key !== "string") problems.push(`${where} has a column without a key`);
    else if (column.calculate === undefined && !dataset.columns.includes(column.key)) {
      problems.push(`${where}: no row of data.${dataset.name} has "${column.key}"; give it "calculate", or add the field to the rows (null where it is not known)`);
    } else if (column.calculate !== undefined && dataset.columns.includes(column.key)) {
      problems.push(`${where}: "${column.key}" is calculated, so data.${dataset.name} cannot also give it`);
    }
  }
  const named = new Set(described.map((column) => column.key));
  const labels = roleLabels(table, locale);
  const all: Record<string, unknown>[] = [...described, ...dataset.columns.filter((field) => !named.has(field)).map((key) => ({ key }))];
  return all.map((column) => {
    const key = String(column.key);
    const kind = column.type ?? (column.options !== undefined ? "choice" : column.calculate !== undefined ? "number" : kindOf(dataset.rows, key));
    return { label: labels.get(key) ?? key, ...column, key, type: kind };
  });
}

/**
 * Turn pictures the model named by description into the pictures the person holds.
 *
 * A description that fits no import, or more than one, is refused: a thumbnail of the wrong picture is a choice made
 * for the person without telling them.
 */
function resolvePictures(columns: readonly Record<string, unknown>[], rows: Record<string, CellValue>[], pictures: readonly { imageId: string; altText: string }[], where: string, problems: string[]): void {
  for (const column of columns) {
    if (column.type !== "picture") continue;
    const key = String(column.key);
    for (const [index, row] of rows.entries()) {
      const value = row[key];
      if (value === null || value === undefined || value === "") continue;
      const matches = pictures.filter((picture) => picture.imageId === value || picture.altText === value);
      if (matches.length === 1 && matches[0] !== undefined) row[key] = matches[0].imageId;
      else problems.push(`${where} row ${String(index + 1)}: "${String(value).slice(0, 80)}" ${matches.length === 0 ? "does not match a recent import" : "is ambiguous among recent imports"}; use an exact, unique description or null`);
    }
  }
}

/**
 * Dates as they were written, read once and kept as `YYYY-MM-DD`, so they sort and count as days.
 *
 * What the person wrote is read the way their language writes it, and a file the way the rest of its column shows. A date
 * that could still be two days is refused with both of them, because only the person knows which one it is.
 */
function readDates(columns: readonly Record<string, unknown>[], rows: Record<string, CellValue>[], fromFile: boolean, locale: AppIntentLocale, where: string, problems: string[]): Map<string, string> {
  const rewritten = new Map<string, string>();
  for (const column of columns) {
    if (column.type !== "date" || column.calculate !== undefined) continue;
    const key = String(column.key);
    const order = columnDateOrder(rows.map((row) => row[key])) ?? (fromFile || column.origin === "file" ? undefined : dateOrderOf(locale));
    for (const [index, row] of rows.entries()) {
      const value = row[key];
      if (value === null || value === undefined || value === "" || isIsoDay(value)) continue;
      const read = typeof value === "string" ? readWrittenDay(value, order) : { kind: "none" as const };
      if (read.kind === "day") {
        rewritten.set(String(value), read.day);
        row[key] = read.day;
        continue;
      }
      const at = `${where} row ${String(index + 1)}: "${String(value).slice(0, 40)}"`;
      problems.push(read.kind === "either"
        ? `${at} in "${key}" could be ${read.days.map((day) => `${writeDay(day, locale)} (${day})`).join(" or ")}; ask the person which they mean, then give every date in "${key}" as YYYY-MM-DD`
        : `${at} in "${key}" is not a date; write it as YYYY-MM-DD, or null where it is not known`);
      break;
    }
  }
  return rewritten;
}

/** Choices whose value is still a date as it was written: compared with the kept one they would find no row. */
function choicesAsWritten(node: unknown, rewritten: ReadonlyMap<string, string>): string[] {
  if (Array.isArray(node)) return node.flatMap((entry) => choicesAsWritten(entry, rewritten));
  if (!isRecord(node)) return [];
  const own = typeof node.value === "string" ? rewritten.get(node.value) : undefined;
  return [
    ...(own === undefined ? [] : [`a choice has the value "${String(node.value)}", and dates are kept as YYYY-MM-DD; give it "value":"${own}" and leave its label as it is`]),
    ...Object.values(node).flatMap((entry) => choicesAsWritten(entry, rewritten)),
  ];
}

export function readTables(
  input: { layout?: unknown; tables?: unknown; transforms?: unknown; gaps?: unknown; state?: unknown },
  datasets: ReadonlyMap<string, StatedLayoutDataset>,
  pictures: readonly { imageId: string; altText: string }[],
  locale: AppIntentLocale = "vi",
  given?: Given,
): ReadTablesResult {
  if (input.tables === undefined) {
    const orphans = (["transforms", "gaps"] as const).filter((key) => input[key] !== undefined);
    return orphans.length === 0 ? { ok: true } : { ok: false, problems: [`${orphans.join(" and ")} belong to a layout with tables`] };
  }
  if (!Array.isArray(input.tables) || input.tables.length === 0 || input.tables.length > MAX_COMPOSITION_TABLES) {
    return { ok: false, problems: [`tables is a list of 1 to ${String(MAX_COMPOSITION_TABLES)} tables`] };
  }
  const problems: string[] = [];
  const sources: CompiledTables["sources"] = [];
  const rows: Record<string, Record<string, CellValue>[]> = {};
  const tables = (input.tables as unknown[]).flatMap((entry, index) => {
    const where = `tables[${String(index)}]`;
    if (!isRecord(entry) || typeof entry.key !== "string") {
      problems.push(`${where} needs a key`);
      return [];
    }
    // Which single values were assumed is worked out by the host, never taken from the proposal.
    const { data: named, assumed: _assumed, ...table } = entry;
    const name = named === undefined ? entry.key : named;
    const dataset = typeof name === "string" ? datasets.get(name) : undefined;
    if (dataset === undefined) {
      problems.push(`${where} ("${entry.key}") needs "data" naming a dataset in this call's top-level data${datasets.size === 0 ? "" : `: ${[...datasets.keys()].join(", ")}`}`);
      return [];
    }
    const columns = readColumns(table, dataset, where, problems, locale);
    if (columns.length > MAX_TABLE_COLUMNS) problems.push(`${where} has ${String(columns.length)} columns; at most ${String(MAX_TABLE_COLUMNS)}`);
    const unknown = columns.find((column) => !(COLUMN_TYPES as readonly unknown[]).includes(column.type));
    if (unknown !== undefined) problems.push(`${where}: "${String(unknown.key)}" has type ${JSON.stringify(unknown.type)}; the types are ${COLUMN_TYPES.join(", ")}`);
    const copied = dataset.rows.map((row) => ({ ...row }));
    resolvePictures(columns, copied, pictures, where, problems);
    const rewritten = readDates(columns, copied, table.origin === "file", locale, where, problems);
    if (rewritten.size > 0) problems.push(...new Set(choicesAsWritten(input.layout, rewritten)));
    rows[entry.key] = copied;
    sources.push({ table: entry.key, ref: dataset.datasetId });
    const rowId = table.rowId ?? (dataset.columns.includes(ROW_ID_FIELD) ? ROW_ID_FIELD : undefined);
    return [{ label: entry.key, origin: "assumed", ...table, columns, ...(rowId === undefined ? {} : { rowId }) }];
  });
  if (problems.length > 0) return { ok: false, problems };
  const data = {
    tables,
    ...(input.transforms === undefined ? {} : { transforms: input.transforms }),
    ...(input.gaps === undefined ? {} : { gaps: input.gaps }),
  };
  const state = isRecord(input.state) ? Object.fromEntries(Object.entries(input.state).filter((entry): entry is [string, { type: string }] => isRecord(entry[1]) && typeof entry[1].type === "string")) : undefined;
  const checked = checkCompositionDataSpec(data, state);
  if (checked.length > 0) return { ok: false, problems: checked };
  const spec = data as unknown as CompositionDataSpec;
  const mixed = compositionUnitProblems(spec);
  if (mixed.length > 0) return { ok: false, problems: mixed };
  const opened = startCompositionDocument(spec, rows);
  if (!opened.ok) return { ok: false, problems: opened.problems };
  for (const table of spec.tables) {
    for (const follows of table.follows ?? []) {
      const known = new Set(opened.document.tables[follows.table]?.map((row) => row.id));
      const lost = opened.document.tables[table.key]?.find((row) => (row.cells[follows.by] ?? null) !== null && !known.has(String(row.cells[follows.by])));
      if (lost !== undefined) problems.push(`"${table.key}" row "${lost.id}" follows "${String(lost.cells[follows.by])}", which is no row of "${follows.table}"; its rows are ${[...known].slice(0, 12).join(", ")}`);
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, tables: { data: given === undefined ? spec : withGivenValues(spec, opened.document.tables, given), sources, rows } };
}

/** A leaf's `rows`: a table's key, several of them, or which fields of them to show. */
export function readPartRows(value: unknown): { ok: true; rows: PartRows } | { ok: false; problem: string } {
  const table = isRecord(value) ? value.table : undefined;
  const shape = typeof value === "string" ? { tables: [value] } : Array.isArray(value) ? { tables: value as unknown[] }
    : isRecord(value) && typeof table === "string" ? { ...Object.fromEntries(Object.entries(value).filter(([key]) => key !== "table")), tables: [table] } : value;
  const parsed = partRowsSchema.safeParse(shape);
  return parsed.success ? { ok: true, rows: parsed.data } : { ok: false, problem: `rows is a table's key, a list of them, or {"table"|"tables","fields","label","value","group"}: ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`.trim()).join("; ")}` };
}
