import { z } from "zod";

import {
  type CellValue,
  type CompositionExpression,
  type ExpressionScope,
  type ExpressionTotal,
  type ValueType,
  EXPRESSION_TOTALS,
  MAX_EXPRESSION_NODES,
  ROW_ID_FIELD,
  canBeDate,
  checkExpression,
  compositionExpressionSchema,
  compositionFieldSchema,
  compositionTableKeySchema,
  evaluateExpression,
  expressionReads,
  tidyNumber,
} from "./composition-expression.ts";
import { oneLineText, withoutHiddenCharacters } from "./text-rules.ts";
import { type WrittenDateLocale, isIsoDay, writeDay } from "./written-dates.ts";

/**
 * The tables a composed surface works on.
 *
 * A layout places parts and a graph says how a choice in one narrows another. This adds the third piece: rows the
 * person can change, what is worked out from them, and which rows depend on which. It names no kind of work. A film's
 * scenes are rows with a start and a duration, a survey's shops are rows with a place, and a voice-over that has to be
 * recorded again is a row that `follows` another and no longer matches it.
 *
 * What is written here is the *specification*: columns, calculations, relations and rules, with no rows and nothing
 * bound to this person's data. The rows are datasets the node keeps, and what was changed since is the surface's own
 * state (`composition-edits.ts`), so the same specification can be used again with other rows.
 */

export const MAX_COMPOSITION_TABLES = 6;
export const MAX_TABLE_COLUMNS = 24;
export const MAX_TABLE_ROWS = 300;
export const MAX_COMPOSITION_CELLS = 12_000;
/** The most work one recalculation may take: parts of every calculation times the rows it is worked out for. */
export const MAX_CALCULATION_WORK = 120_000;
export const MAX_NAMED_TRANSFORMS = 12;
export const MAX_COMPOSITION_GAPS = 6;
export const MAX_CELL_TEXT = 500;
export const MAX_TRANSFORM_FIELDS = 8;

/**
 * Where a value came from. Shown next to it, because a number a person gave and one Clark assumed are not alike. `file`
 * was found in the file; `stated` is what Clark says stands in a file that could not be looked in, and only the host says so.
 */
export const VALUE_ORIGINS = ["user", "file", "stated", "calculated", "assumed"] as const;
export type ValueOrigin = (typeof VALUE_ORIGINS)[number];

export const COLUMN_TYPES = ["text", "number", "date", "boolean", "choice", "picture", "crop"] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];

export const compositionColumnSchema = z.strictObject({
  key: compositionFieldSchema,
  label: oneLineText(80, true),
  type: z.enum(COLUMN_TYPES),
  unit: oneLineText(16, true).optional(),
  /** What a `choice` offers. */
  options: z.array(oneLineText(80, true)).min(1).max(40).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  /** The tool cannot do its work without it; an empty one is asked for instead of being filled in. */
  required: z.boolean().optional(),
  /** A person may change it. True unless it is calculated or this says otherwise. */
  editable: z.boolean().optional(),
  origin: z.enum(VALUE_ORIGINS).optional(),
  /** Worked out from other fields every time they change, and never written by hand. */
  calculate: compositionExpressionSchema.optional(),
});
export type CompositionColumn = z.infer<typeof compositionColumnSchema>;

export const INTERVAL_ARRANGEMENTS = ["free", "push", "packed"] as const;
export type IntervalArrangement = (typeof INTERVAL_ARRANGEMENTS)[number];

/** Which columns play which part when a row is drawn: its name, its picture, its place, its stretch of time. */
export const tableRolesSchema = z.strictObject({
  label: compositionFieldSchema.optional(),
  note: compositionFieldSchema.optional(),
  picture: compositionFieldSchema.optional(),
  /** Which part of the picture to use, as left,top,width,height in fractions of it. */
  crop: compositionFieldSchema.optional(),
  group: compositionFieldSchema.optional(),
  place: z.strictObject({ longitude: compositionFieldSchema, latitude: compositionFieldSchema }).optional(),
  /**
   * A stretch on a track. `free` leaves every row where it is put, `push` moves later rows out of the way, and
   * `packed` keeps rows end to end in their own order, so their starts are worked out from the durations.
   */
  interval: z.strictObject({ start: compositionFieldSchema, duration: compositionFieldSchema, arrange: z.enum(INTERVAL_ARRANGEMENTS) }).optional(),
  /** Which rows are chosen (true), left out (false) or undecided (empty). */
  choose: z.strictObject({ field: compositionFieldSchema, mode: z.enum(["one", "many"]) }).optional(),
});
export type TableRoles = z.infer<typeof tableRolesSchema>;

/**
 * Rows that depend on rows of another table.
 *
 * Each row names the one it was made for in `by`. When one of the `fields` of that row changes, the dependent row is
 * marked as out of step until somebody says it matches again: nothing is changed for them, because a recording does not
 * become right by moving its bar.
 */
export const tableFollowsSchema = z.strictObject({
  table: compositionTableKeySchema,
  by: compositionFieldSchema,
  fields: z.array(compositionFieldSchema).min(1).max(8),
  /** What it means to be out of step, in the person's words: "voice-over no longer fits". */
  label: oneLineText(120, true),
});
export type TableFollows = z.infer<typeof tableFollowsSchema>;

export const tableRankSchema = z.strictObject({
  by: compositionExpressionSchema,
  order: z.enum(["asc", "desc"]),
  label: oneLineText(120, true),
});
export type TableRank = z.infer<typeof tableRankSchema>;

export const compositionTotalSchema = z.strictObject({
  label: oneLineText(80, true),
  total: z.enum(EXPRESSION_TOTALS),
  of: compositionFieldSchema.optional(),
  unit: oneLineText(16, true).optional(),
});
export type CompositionTotal = z.infer<typeof compositionTotalSchema>;

export const compositionTableSchema = z.strictObject({
  key: compositionTableKeySchema,
  label: oneLineText(80, true),
  /** Where the rows came from, in words a person can check: "from your message", "budget.xlsx, sheet 2". */
  source: oneLineText(160, true).optional(),
  origin: z.enum(VALUE_ORIGINS),
  /** By field, the rows whose value somebody assumed in a column whose other values came from where it says. */
  assumed: z.record(compositionFieldSchema, z.array(z.string().min(1).max(80)).min(1).max(MAX_TABLE_ROWS)).optional(),
  /** The field that names each row. Without it the rows are named by their order. */
  rowId: compositionFieldSchema.optional(),
  columns: z.array(compositionColumnSchema).min(1).max(MAX_TABLE_COLUMNS),
  roles: tableRolesSchema.optional(),
  follows: z.array(tableFollowsSchema).max(2).optional(),
  rank: tableRankSchema.optional(),
  totals: z.array(compositionTotalSchema).max(8).optional(),
});
export type CompositionTable = z.infer<typeof compositionTableSchema>;

/**
 * A change to many rows at once, with a name a person can use again.
 *
 * "Shorten every scene by 10%" is `{ table: "scenes", set: [{ field: "duration", to: duration × 0.9 }] }`. Every new
 * value is worked out from the row as it was before the change, so the order of `set` never matters.
 */
export const compositionTransformSchema = z.strictObject({
  name: oneLineText(120, true),
  table: compositionTableKeySchema,
  where: compositionExpressionSchema.optional(),
  set: z.array(z.strictObject({ field: compositionFieldSchema, to: compositionExpressionSchema })).min(1).max(MAX_TRANSFORM_FIELDS),
});
export type CompositionTransform = z.infer<typeof compositionTransformSchema>;

/**
 * Something the person asked for that no operation here can do.
 *
 * The rest of the tool works without it. The person chooses between asking for an extension with exactly this reach and
 * doing the step by hand; nothing is installed because this says so.
 */
export const compositionGapSchema = z.strictObject({
  id: compositionTableKeySchema,
  need: oneLineText(200, true),
  extension: z.strictObject({
    name: oneLineText(80, true),
    does: oneLineText(300, true),
    /** What it would have to be allowed to read or reach, in words. */
    reach: z.array(oneLineText(160, true)).max(8),
  }),
  manual: z.strictObject({ step: oneLineText(500, true) }),
});
export type CompositionGap = z.infer<typeof compositionGapSchema>;

export const compositionDataSpecSchema = z.strictObject({
  tables: z.array(compositionTableSchema).min(1).max(MAX_COMPOSITION_TABLES),
  transforms: z.array(compositionTransformSchema).max(MAX_NAMED_TRANSFORMS).optional(),
  gaps: z.array(compositionGapSchema).max(MAX_COMPOSITION_GAPS).optional(),
});
export type CompositionDataSpec = z.infer<typeof compositionDataSpecSchema>;

/** Rows as a dataset holds them, by table key. */
export type CompositionSourceRows = Readonly<Record<string, readonly Readonly<Record<string, unknown>>[]>>;
/** The graph values a calculation may read, by state key. */
export type CompositionInputs = Readonly<Record<string, unknown>>;

/** One row as the surface keeps it. */
export interface CompositionRow {
  id: string;
  cells: Record<string, CellValue>;
  /** Only the cells whose value did not come from where the column's values come from. */
  origins?: Record<string, ValueOrigin>;
  /** For each relation, what the row it follows looked like when the two last matched. */
  basis?: Record<string, Record<string, CellValue>>;
  /** For each relation, when the row stopped matching. */
  staleSince?: Record<string, string>;
}

/* ------------------------------------------------------------------ *
 * Values
 * ------------------------------------------------------------------ */

const CROP = /^(?:0|1|0?\.\d{1,4})(?:,(?:0|1|0?\.\d{1,4})){3}$/u;

/** A crop as four fractions, or undefined when the text is not one that fits inside the picture. */
export function readCrop(value: unknown): { left: number; top: number; width: number; height: number } | undefined {
  if (typeof value !== "string" || !CROP.test(value)) return undefined;
  const [left = 0, top = 0, width = 0, height = 0] = value.split(",").map(Number);
  if (width < 0.01 || height < 0.01 || left + width > 1.0001 || top + height > 1.0001) return undefined;
  return { left, top, width, height };
}

const fraction = (value: number) => String(Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000);
export function writeCrop(crop: { left: number; top: number; width: number; height: number }): string {
  const width = Math.min(1, Math.max(0.01, crop.width));
  const height = Math.min(1, Math.max(0.01, crop.height));
  return [Math.min(Math.max(0, crop.left), 1 - width), Math.min(Math.max(0, crop.top), 1 - height), width, height].map(fraction).join(",");
}

export function valueTypeOf(column: Pick<CompositionColumn, "type">): ValueType {
  return column.type === "number" || column.type === "boolean" || column.type === "date" ? column.type : "text";
}

/** Whether what a calculation gives can stand in a column. A day it writes out itself is text that stands for a date. */
const givesColumn = (column: CompositionColumn, given: ValueType, expression: CompositionExpression): boolean =>
  given === "empty" || given === valueTypeOf(column) || (column.type === "date" && canBeDate(expression));
/** What to do about a result of the wrong kind, where that is not plain from the two kinds. */
const kindHint = (column: CompositionColumn, given: ValueType): string =>
  given !== "text" ? "" : column.type === "date" ? "; a date is written YYYY-MM-DD" : "; a formula is written as an operation, not as text";

/** A value a column can hold, or why it cannot. Empty text is no value. */
export function columnValue(column: CompositionColumn, value: unknown): { ok: true; value: CellValue } | { ok: false; problem: string } {
  if (value === null || value === undefined || value === "") return { ok: true, value: null };
  const refuse = (problem: string) => ({ ok: false as const, problem: `"${column.label}" ${problem}` });
  switch (column.type) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return refuse("takes a number");
      // Past this a number is a neighbouring one: what is shown, and every total over it, would no longer be what was written.
      if (Math.abs(value) > Number.MAX_SAFE_INTEGER) return refuse(`is too large to keep exactly; the largest is ${String(Number.MAX_SAFE_INTEGER)}`);
      if (column.min !== undefined && value < column.min) return refuse(`cannot be less than ${String(column.min)}`);
      if (column.max !== undefined && value > column.max) return refuse(`cannot be more than ${String(column.max)}`);
      return { ok: true, value: tidyNumber(value) };
    }
    case "boolean":
      return typeof value === "boolean" ? { ok: true, value } : refuse("takes true or false");
    case "choice":
      if (typeof value !== "string") return refuse("takes one of its options");
      return column.options === undefined || column.options.includes(value) ? { ok: true, value } : refuse(`takes one of ${column.options.join(", ")}`);
    case "date":
      return isIsoDay(value) ? { ok: true, value } : refuse("takes a date, written YYYY-MM-DD");
    case "crop":
      return readCrop(value) === undefined ? refuse("takes left,top,width,height as fractions of the picture") : { ok: true, value: value as string };
    case "picture":
      return typeof value === "string" && value.length <= 200 ? { ok: true, value } : refuse("takes a picture");
    case "text": {
      if (typeof value !== "string") return refuse("takes text");
      // A row is called by its text, on buttons and to a screen reader, so it has to read the way it is drawn.
      const text = withoutHiddenCharacters(value);
      return text.length <= MAX_CELL_TEXT ? { ok: true, value: text === "" ? null : text } : refuse(`takes at most ${String(MAX_CELL_TEXT)} characters`);
    }
  }
}

export function isEditable(table: CompositionTable, column: CompositionColumn): boolean {
  if (column.calculate !== undefined || column.editable === false) return false;
  // In a packed track the starts follow from the durations, so a start is moved by reordering, never typed.
  return !(table.roles?.interval?.arrange === "packed" && table.roles.interval.start === column.key);
}

/* ------------------------------------------------------------------ *
 * Checking a specification
 * ------------------------------------------------------------------ */

export const followKey = (follows: TableFollows) => `${follows.table}.${follows.by}`;

const fieldTypes = (table: CompositionTable) => Object.fromEntries(table.columns.map((column) => [column.key, valueTypeOf(column)]));

/** What a calculation in one table may read. */
export function tableScope(spec: CompositionDataSpec, table: CompositionTable, inputs: Readonly<Record<string, ValueType>>): ExpressionScope {
  return {
    fields: fieldTypes(table),
    inputs,
    tables: Object.fromEntries(spec.tables.map((entry) => [entry.key, fieldTypes(entry)])),
  };
}

/** The kinds of the state values a calculation may read; a list has no single value to calculate with. */
export function inputTypes(state: Readonly<Record<string, { type: string }>> | undefined): Record<string, ValueType> {
  const types: Record<string, ValueType> = {};
  for (const [key, decl] of Object.entries(state ?? {})) {
    if (decl.type === "number" || decl.type === "boolean") types[key] = decl.type;
    else if (decl.type === "string") types[key] = "text";
  }
  return types;
}

/** Calculated columns in the order they have to be worked out, or the circle that makes that impossible. */
export function calculationOrder(spec: CompositionDataSpec): { ok: true; order: { table: string; field: string }[] } | { ok: false; circle: string[] } {
  const reads = new Map<string, string[]>();
  for (const table of spec.tables) {
    for (const column of table.columns) {
      if (column.calculate === undefined) continue;
      const read = expressionReads(column.calculate);
      reads.set(`${table.key}.${column.key}`, [
        ...read.fields.map((field) => `${table.key}.${field}`),
        ...read.tables.flatMap((entry) => (entry.field === undefined ? [] : [`${entry.table}.${entry.field}`])),
      ]);
    }
  }
  const order: string[] = [];
  const state = new Map<string, "open" | "done">();
  const path: string[] = [];
  const visit = (node: string): string[] | undefined => {
    if (!reads.has(node) || state.get(node) === "done") return undefined;
    if (state.get(node) === "open") return [...path.slice(path.indexOf(node)), node];
    state.set(node, "open");
    path.push(node);
    for (const next of reads.get(node) ?? []) {
      const circle = visit(next);
      if (circle !== undefined) return circle;
    }
    path.pop();
    state.set(node, "done");
    order.push(node);
    return undefined;
  };
  for (const node of reads.keys()) {
    const circle = visit(node);
    if (circle !== undefined) return { ok: false, circle };
  }
  return { ok: true, order: order.map((node) => ({ table: node.slice(0, node.indexOf(".")), field: node.slice(node.indexOf(".") + 1) })) };
}

/**
 * Every reason a specification cannot be used.
 *
 * Names nothing has, a calculation given the wrong kind of value, and anything that goes round in a circle are refused
 * together and before a row is read, each with what is available, so one correction can fix them all.
 */
export function checkCompositionDataSpec(value: unknown, state?: Readonly<Record<string, { type: string }>>): string[] {
  const parsed = compositionDataSpecSchema.safeParse(value);
  if (!parsed.success) {
    return parsed.error.issues.slice(0, 12).map((issue) => `${issue.path.length === 0 ? "the tables" : issue.path.join(".")}: ${issue.message}`);
  }
  const spec = parsed.data;
  const problems: string[] = [];
  const inputs = inputTypes(state);
  const byKey = new Map(spec.tables.map((table) => [table.key, table]));
  if (byKey.size !== spec.tables.length) problems.push("two tables have the same key");
  for (const table of spec.tables) problems.push(...tableProblems(spec, table, inputs, byKey));
  const names = new Set<string>();
  for (const transform of spec.transforms ?? []) {
    if (names.has(transform.name)) problems.push(`two transformations are called “${transform.name}”`);
    names.add(transform.name);
    problems.push(...checkTransform(spec, transform, state));
  }
  if (new Set((spec.gaps ?? []).map((gap) => gap.id)).size !== (spec.gaps ?? []).length) problems.push("two missing abilities have the same id");
  if (problems.length > 0) return [...new Set(problems)];
  const order = calculationOrder(spec);
  if (!order.ok) problems.push(`these calculations go round in a circle: ${order.circle.join(" → ")}`);
  const circle = followCircle(spec);
  if (circle !== undefined) problems.push(`these tables follow each other in a circle: ${circle.join(" → ")}`);
  return problems;
}

function tableProblems(spec: CompositionDataSpec, table: CompositionTable, inputs: Readonly<Record<string, ValueType>>, byKey: ReadonlyMap<string, CompositionTable>): string[] {
  const problems: string[] = [];
  const where = `table "${table.key}"`;
  const columns = new Map(table.columns.map((column) => [column.key, column]));
  if (columns.size !== table.columns.length) problems.push(`${where} has two columns with the same key`);
  const known = `its fields are ${[...columns.keys()].join(", ")}`;
  const scope = tableScope(spec, table, inputs);
  for (const column of table.columns) {
    if (column.key === ROW_ID_FIELD && column.key !== table.rowId) problems.push(`${where}: "id" is the row's own name; say "rowId":"id" or use another key`);
    if (column.type === "choice" && column.options === undefined) problems.push(`${where}: "${column.key}" is a choice and needs options`);
    if (column.min !== undefined && column.max !== undefined && column.min > column.max) problems.push(`${where}: "${column.key}" has a least value above its greatest`);
    if (column.calculate === undefined) continue;
    const checked = checkExpression(column.calculate, scope);
    problems.push(...checked.problems.map((problem) => `${where}, "${column.key}": ${problem}`));
    if (checked.problems.length === 0 && !givesColumn(column, checked.type, column.calculate)) {
      problems.push(`${where}: "${column.key}" is a ${column.type} column and its calculation gives ${checked.type}`);
    }
  }
  if (table.rowId !== undefined && columns.get(table.rowId)?.calculate !== undefined) problems.push(`${where}: a calculated column cannot name the rows`);
  const roles = table.roles ?? {};
  const role = (name: string, key: string | undefined, types: readonly ColumnType[]) => {
    if (key === undefined) return;
    const column = columns.get(key);
    if (column === undefined) problems.push(`${where}: ${name} names "${key}"; ${known}`);
    else if (!types.includes(column.type)) problems.push(`${where}: ${name} needs a ${types.join(" or ")} column, and "${key}" is ${column.type}`);
  };
  role("roles.label", roles.label, ["text", "choice", "number", "date"]);
  role("roles.note", roles.note, ["text", "choice", "number", "date"]);
  role("roles.group", roles.group, ["text", "choice", "date"]);
  role("roles.picture", roles.picture, ["picture"]);
  role("roles.crop", roles.crop, ["crop"]);
  role("roles.place.longitude", roles.place?.longitude, ["number"]);
  role("roles.place.latitude", roles.place?.latitude, ["number"]);
  role("roles.interval.start", roles.interval?.start, ["number"]);
  role("roles.interval.duration", roles.interval?.duration, ["number"]);
  role("roles.choose.field", roles.choose?.field, ["boolean"]);
  if (roles.interval !== undefined) {
    if (roles.interval.start === roles.interval.duration) problems.push(`${where}: a start and a duration are two columns`);
    for (const key of [roles.interval.start, roles.interval.duration]) {
      if (columns.get(key)?.calculate !== undefined) problems.push(`${where}: "${key}" is moved on a track, so it cannot be calculated`);
    }
  }
  if (roles.choose !== undefined && columns.get(roles.choose.field)?.calculate !== undefined) problems.push(`${where}: a calculated column cannot hold a choice`);
  const followed = new Set<string>();
  for (const follows of table.follows ?? []) {
    const source = byKey.get(follows.table);
    if (followed.has(followKey(follows))) problems.push(`${where} follows "${follows.table}" by "${follows.by}" twice`);
    followed.add(followKey(follows));
    if (source === undefined) {
      problems.push(`${where} follows "${follows.table}", which is not a table; the tables are ${[...byKey.keys()].join(", ")}`);
      continue;
    }
    if (!columns.has(follows.by)) problems.push(`${where} follows by "${follows.by}"; ${known}`);
    const fields = new Set(source.columns.map((column) => column.key));
    for (const field of follows.fields) {
      if (!fields.has(field)) problems.push(`${where} follows "${field}" of "${source.key}"; its fields are ${[...fields].join(", ")}`);
    }
  }
  if (table.rank !== undefined) problems.push(...checkRank(spec, table, table.rank, inputs));
  for (const total of table.totals ?? []) {
    const column = total.of === undefined ? undefined : columns.get(total.of);
    if (total.total !== "count" && total.of === undefined) problems.push(`${where}: the total “${total.label}” needs a field`);
    if (total.of !== undefined && column === undefined) problems.push(`${where}: the total “${total.label}” names "${total.of}"; ${known}`);
    if (column !== undefined && total.total !== "count" && column.type !== "number") problems.push(`${where}: "${column.key}" is not a number, so it has no ${total.total}`);
    // Adding up dollars gives dollars: another unit beside the sum would be a wrong amount that looks finished.
    if (column?.unit !== undefined && total.unit !== undefined && total.total !== "count" && total.unit !== column.unit) {
      problems.push(`${where}: the total “${total.label}” says ${total.unit} but "${column.key}" is in ${column.unit}; leave the unit out, or convert it in a calculated field`);
    }
  }
  return problems;
}

function checkRank(spec: CompositionDataSpec, table: CompositionTable, rank: TableRank, inputs: Readonly<Record<string, ValueType>>): string[] {
  return checkExpression(rank.by, tableScope(spec, table, inputs)).problems.map((problem) => `the order of "${table.key}": ${problem}`);
}

export function rankProblems(spec: CompositionDataSpec, tableKey: string, rank: unknown, state?: Readonly<Record<string, { type: string }>>): string[] {
  const table = spec.tables.find((entry) => entry.key === tableKey);
  if (table === undefined) return [`there is no table "${tableKey}"; the tables are ${spec.tables.map((entry) => entry.key).join(", ")}`];
  const parsed = tableRankSchema.safeParse(rank);
  if (!parsed.success) return parsed.error.issues.map((issue) => `the order${issue.path.length === 0 ? "" : ` ${issue.path.join(".")}`}: ${issue.message}`);
  return checkRank(spec, table, parsed.data, inputTypes(state));
}

/** Two tables that follow each other could never both be right, so the relation between tables runs one way. */
function followCircle(spec: CompositionDataSpec): string[] | undefined {
  const next = new Map(spec.tables.map((table) => [table.key, (table.follows ?? []).map((entry) => entry.table).filter((key) => key !== table.key)]));
  for (const start of next.keys()) {
    const waiting = (next.get(start) ?? []).map((key) => [start, key]);
    const seen = new Set<string>();
    while (waiting.length > 0) {
      const path = waiting.pop() ?? [];
      const at = path[path.length - 1] ?? "";
      if (at === start) return path;
      if (seen.has(at)) continue;
      seen.add(at);
      for (const key of next.get(at) ?? []) waiting.push([...path, key]);
    }
  }
  return undefined;
}

/** Why a transformation cannot run on these tables, with what it could name instead. */
export function checkTransform(spec: CompositionDataSpec, transform: unknown, state?: Readonly<Record<string, { type: string }>>): string[] {
  const parsed = compositionTransformSchema.safeParse(transform);
  if (!parsed.success) return parsed.error.issues.slice(0, 8).map((issue) => `the transformation${issue.path.length === 0 ? "" : ` ${issue.path.join(".")}`}: ${issue.message}`);
  const { name, table: key, where, set } = parsed.data;
  const at = `“${name}”`;
  const table = spec.tables.find((entry) => entry.key === key);
  if (table === undefined) return [`${at} changes "${key}", which is not a table; the tables are ${spec.tables.map((entry) => entry.key).join(", ")}`];
  const scope = tableScope(spec, table, inputTypes(state));
  const problems: string[] = [];
  if (where !== undefined) {
    const checked = checkExpression(where, scope);
    problems.push(...checked.problems.map((problem) => `${at}, which rows: ${problem}`));
    if (checked.problems.length === 0 && checked.type !== "boolean") problems.push(`${at}: "where" has to be a condition, not ${checked.type}`);
  }
  const written = new Set<string>();
  for (const { field, to } of set) {
    const column = table.columns.find((entry) => entry.key === field);
    if (column === undefined) {
      problems.push(`${at} sets "${field}", which "${key}" does not have; its fields are ${table.columns.map((entry) => entry.key).join(", ")}`);
      continue;
    }
    if (written.has(field)) problems.push(`${at} sets "${field}" twice`);
    written.add(field);
    if (column.calculate !== undefined) problems.push(`${at} sets "${field}", which is calculated; change what it is calculated from`);
    else if (!isEditable(table, column)) problems.push(`${at} sets "${field}", which cannot be changed here`);
    const checked = checkExpression(to, scope);
    problems.push(...checked.problems.map((problem) => `${at}, "${field}": ${problem}`));
    if (checked.problems.length === 0 && !givesColumn(column, checked.type, to)) {
      problems.push(`${at}: "${field}" is a ${column.type} column and this gives ${checked.type}${kindHint(column, checked.type)}`);
    }
  }
  return [...new Set(problems)];
}

/* ------------------------------------------------------------------ *
 * Rows
 * ------------------------------------------------------------------ */

/**
 * Check rows against a table and give them names.
 *
 * This is what a table's typed input is: anything that puts new rows under the same specification goes through here, and
 * a value of the wrong kind is named by its row and column instead of being shown as if it were right.
 */
export function readTableRows(table: CompositionTable, rows: readonly Readonly<Record<string, unknown>>[]): { ok: true; rows: CompositionRow[] } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  if (rows.length > MAX_TABLE_ROWS) return { ok: false, problems: [`"${table.key}" has ${String(rows.length)} rows; at most ${String(MAX_TABLE_ROWS)}`] };
  const ids = new Set<string>();
  const read = rows.map((row, index): CompositionRow => {
    const given = table.rowId === undefined ? undefined : row[table.rowId];
    const id = given === undefined || given === null || given === "" ? `r${String(index + 1)}` : withoutHiddenCharacters(String(given));
    if (id.length > 80) problems.push(`"${table.key}" row ${String(index + 1)}: a row's name is at most 80 characters`);
    if (ids.has(id)) problems.push(`"${table.key}" has two rows called "${id.slice(0, 80)}"`);
    ids.add(id);
    const cells: Record<string, CellValue> = {};
    for (const column of table.columns) {
      if (column.calculate !== undefined) continue;
      const value = columnValue(column, row[column.key]);
      if (value.ok) cells[column.key] = value.value;
      else problems.push(`"${table.key}" row ${String(index + 1)}: ${value.problem}`);
    }
    const assumed = Object.entries(table.assumed ?? {}).flatMap(([field, rows]) => (rows.includes(id) ? [[field, "assumed"] as const] : []));
    return { id, cells, ...(assumed.length === 0 ? {} : { origins: Object.fromEntries(assumed) }) };
  });
  return problems.length > 0 ? { ok: false, problems: problems.slice(0, 12) } : { ok: true, rows: read };
}

export interface StaleMark {
  /** Which relation, as `followKey` names it. */
  relation: string;
  label: string;
  /** The row it no longer matches. */
  table: string;
  row: string;
  since?: string;
  /** The row it followed is gone. */
  gone: boolean;
  changes: { field: string; was: CellValue; now: CellValue }[];
}

export interface DerivedRow {
  id: string;
  /** Every column, calculated ones included. */
  cells: Record<string, CellValue>;
  origins: Record<string, ValueOrigin>;
  /** Columns the tool needs and this row does not give. */
  missing: string[];
  stale: StaleMark[];
}

/**
 * What a person is told a row is called while it has no name of its own. An id the node made, `n1` for a row added here
 * and `r3` for the third row of data that brought none, is how it tells rows apart and means nothing to them.
 */
export function unnamedRowName(id: string, locale: WrittenDateLocale): string {
  const [, made, number] = /^([nr])(\d+)$/u.exec(id) ?? [];
  if (number === undefined) return id;
  if (made === "n") return locale === "vi" ? `Mục mới ${number}` : `New item ${number}`;
  return locale === "vi" ? `Dòng ${number}` : `Row ${number}`;
}

/**
 * What a row is called: its label column, or its own name when that is empty. With a locale the answer is for a person
 * to read: a date is said in their language, and a row they added is not called by its id.
 */
export function rowLabel(table: CompositionTable, row: Pick<DerivedRow, "id" | "cells">, field?: string, locale?: WrittenDateLocale): string {
  const key = field ?? table.roles?.label;
  const value = key === undefined ? null : row.cells[key] ?? null;
  if (value === null || value === "") {
    // A row that brought its own id is called by it, whatever it looks like; only the others were given one.
    const own = table.rowId !== undefined && (row.cells[table.rowId] ?? null) !== null;
    return locale === undefined || own ? row.id : unnamedRowName(row.id, locale);
  }
  const dated = locale !== undefined && typeof value === "string" && table.columns.find((column) => column.key === key)?.type === "date";
  return dated ? writeDay(value, locale) : String(value);
}

export interface DerivedTotal extends CompositionTotal {
  value: number | null;
  /** Rows left out because they have no value to add: a total over them would look complete and not be. */
  without: number;
}

/** What a total is counted in: its own unit, or that of the column it adds up. A count of rows has none. */
export function totalUnit(total: CompositionTotal, columns: readonly CompositionColumn[]): string | undefined {
  return total.unit ?? (total.total === "count" ? undefined : columns.find((column) => column.key === total.of)?.unit);
}

export interface DerivedTable {
  key: string;
  spec: CompositionTable;
  /** In the order they are kept, which on a packed track is the order they play in. */
  rows: DerivedRow[];
  /** In the order they are shown: by the table's rule when it has one. */
  ranked: DerivedRow[];
  totals: DerivedTotal[];
}

function totalOf(kind: ExpressionTotal, values: readonly CellValue[]): number | null {
  if (kind === "count") return values.length;
  const numbers = values.filter((value): value is number => typeof value === "number");
  if (numbers.length === 0) return kind === "sum" ? 0 : null;
  if (kind === "min") return Math.min(...numbers);
  if (kind === "max") return Math.max(...numbers);
  const sum = numbers.reduce((left, right) => left + right, 0);
  return tidyNumber(kind === "sum" ? sum : sum / numbers.length);
}

function sizeOf(expression: CompositionExpression): number {
  if (expression === null || typeof expression !== "object" || !("op" in expression)) return 1;
  return 1 + expression.args.reduce((sum: number, arg) => sum + sizeOf(arg), 0);
}

/** Why these tables with this many rows would be too much to recalculate while a person drags. */
export function calculationWorkProblem(spec: CompositionDataSpec, counts: Readonly<Record<string, number>>): string | undefined {
  let cells = 0;
  let work = 0;
  for (const table of spec.tables) {
    const rows = counts[table.key] ?? 0;
    if (rows > MAX_TABLE_ROWS) return `"${table.key}" would have ${String(rows)} rows; at most ${String(MAX_TABLE_ROWS)}`;
    cells += rows * table.columns.length;
    for (const column of table.columns) if (column.calculate !== undefined) work += rows * Math.min(MAX_EXPRESSION_NODES, sizeOf(column.calculate));
  }
  if (cells > MAX_COMPOSITION_CELLS) return `the tables would hold ${String(cells)} values together; at most ${String(MAX_COMPOSITION_CELLS)}`;
  return work > MAX_CALCULATION_WORK ? "the calculations are too much work for this many rows; use fewer rows or simpler calculations" : undefined;
}

export type CompositionRows = Readonly<Record<string, readonly CompositionRow[]>>;

/** Order two values the way a person reads a list: numbers by size, text by its letters, and what is missing last. */
function compareCells(left: CellValue, right: CellValue, order: "asc" | "desc"): number {
  if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
  const direction = order === "asc" ? 1 : -1;
  if (typeof left === "number" && typeof right === "number") return (left - right) * direction;
  return String(left).localeCompare(String(right), "vi", { numeric: true }) * direction;
}

/** What an expression reads for one row, over rows whose calculations are already done as far as it needs them. */
export function rowReader(working: ReadonlyMap<string, ReadonlyMap<string, Record<string, CellValue>>>, inputs: CompositionInputs) {
  const totals = new Map<string, number | null>();
  const groups = new Map<string, Map<CellValue, { values: CellValue[]; totals: Map<ExpressionTotal, number | null> }>>();
  return {
    /** Totals are kept while one column is worked out, and forgotten when the next may have changed what they add up. */
    forget: () => { totals.clear(); groups.clear(); },
    environment: (table: string, id: string, cells: Readonly<Record<string, CellValue>>) => ({
      field: (name: string): CellValue => (name === ROW_ID_FIELD && !Object.hasOwn(cells, name) ? id : cells[name] ?? null),
      input: (key: string): CellValue => {
        const value = Object.hasOwn(inputs, key) ? inputs[key] : null;
        return typeof value === "string" ? (value === "" ? null : value) : typeof value === "number" || typeof value === "boolean" ? value : null;
      },
      lookup: (from: string, row: CellValue, field: string): CellValue => {
        const found = working.get(from)?.get(String(row));
        return found === undefined ? null : field === ROW_ID_FIELD && !Object.hasOwn(found, field) ? String(row) : found[field] ?? null;
      },
      total: (kind: ExpressionTotal, of: string | undefined, from: string | undefined, matching: { theirs: string; mine: CellValue } | undefined): CellValue => {
        const source = from ?? table;
        const valueIn = (row: string, values: Record<string, CellValue>, field: string) => (field === ROW_ID_FIELD && !Object.hasOwn(values, field) ? row : values[field] ?? null);
        if (matching === undefined) {
          const key = `${kind} ${source} ${of ?? ""}`;
          if (!totals.has(key)) {
            const values = [...(working.get(source) ?? [])].map(([row, entry]) => (of === undefined ? row : valueIn(row, entry, of)));
            totals.set(key, totalOf(kind, of === undefined ? values : values.filter((value) => value !== null)));
          }
          return totals.get(key) ?? null;
        }
        const key = `${source} ${of ?? ""} ${matching.theirs}`;
        let group = groups.get(key);
        if (group === undefined) {
          group = new Map();
          for (const [row, entry] of working.get(source) ?? []) {
            const at = valueIn(row, entry, matching.theirs);
            const value = of === undefined ? row : valueIn(row, entry, of);
            if (value === null) continue;
            const held = group.get(at);
            if (held === undefined) group.set(at, { values: [value], totals: new Map() });
            else held.values.push(value);
          }
          groups.set(key, group);
        }
        const held = group.get(matching.mine);
        if (held === undefined) return totalOf(kind, []);
        if (!held.totals.has(kind)) held.totals.set(kind, totalOf(kind, held.values));
        return held.totals.get(kind) ?? null;
      },
    }),
  };
}

/**
 * Everything the parts of a surface show, worked out from the rows and the rules.
 *
 * Calculated columns, totals, order, what is missing, where each value came from and which rows are out of step all come
 * from here and are never stored, so no part can show a cost that the durations next to it no longer give.
 */
export function deriveTables(spec: CompositionDataSpec, rows: CompositionRows, inputs: CompositionInputs = {}): DerivedTable[] {
  const working = new Map<string, Map<string, Record<string, CellValue>>>(
    spec.tables.map((table) => [table.key, new Map((rows[table.key] ?? []).map((row) => [row.id, { ...row.cells }]))]),
  );
  const reader = rowReader(working, inputs);
  const columns = new Map(spec.tables.flatMap((table) => table.columns.map((column) => [`${table.key}.${column.key}`, column] as const)));
  const order = calculationOrder(spec);
  for (const { table, field } of order.ok ? order.order : []) {
    const column = columns.get(`${table}.${field}`);
    if (column?.calculate === undefined) continue;
    reader.forget();
    const results = [...(working.get(table) ?? [])].map(([id, cells]) => evaluateExpression(column.calculate ?? null, reader.environment(table, id, cells)));
    let index = 0;
    for (const cells of working.get(table)?.values() ?? []) {
      cells[field] = results[index] ?? null;
      index += 1;
    }
  }
  reader.forget();
  return spec.tables.map((table): DerivedTable => {
    const kept = rows[table.key] ?? [];
    const derived = kept.map((row): DerivedRow => {
      const cells = working.get(table.key)?.get(row.id) ?? {};
      const packedStart = table.roles?.interval?.arrange === "packed" ? table.roles.interval.start : undefined;
      return {
        id: row.id,
        cells,
        origins: Object.fromEntries(table.columns.map((column) => [
          column.key,
          column.calculate !== undefined || column.key === packedStart ? "calculated" : row.origins?.[column.key] ?? column.origin ?? table.origin,
        ])),
        missing: table.columns.filter((column) => column.required === true && (cells[column.key] ?? null) === null).map((column) => column.key),
        stale: (table.follows ?? []).flatMap((follows) => staleMark(follows, row, working)),
      };
    });
    const rank = table.rank;
    const ranked = rank === undefined
      ? derived
      : derived
          .map((row) => ({ row, by: evaluateExpression(rank.by, reader.environment(table.key, row.id, row.cells)) }))
          .sort((left, right) => compareCells(left.by, right.by, rank.order))
          .map((entry) => entry.row);
    const totals = (table.totals ?? []).map((total): DerivedTotal => {
      const values = derived.map((row) => (total.of === undefined ? row.id : row.cells[total.of] ?? null));
      const given = values.filter((value) => value !== null);
      return { ...total, value: totalOf(total.total, given), without: values.length - given.length };
    });
    return { key: table.key, spec: table, rows: derived, ranked, totals };
  });
}

function staleMark(follows: TableFollows, row: CompositionRow, working: ReadonlyMap<string, ReadonlyMap<string, Record<string, CellValue>>>): StaleMark[] {
  const relation = followKey(follows);
  const target = row.cells[follows.by] ?? null;
  const basis = row.basis?.[relation];
  if (target === null || basis === undefined) return [];
  const source = working.get(follows.table)?.get(String(target));
  const since = row.staleSince?.[relation];
  const mark = { relation, label: follows.label, table: follows.table, row: String(target), ...(since === undefined ? {} : { since }) };
  if (source === undefined) return [{ ...mark, gone: true, changes: [] }];
  const changes = follows.fields
    .map((field) => ({ field, was: basis[field] ?? null, now: source[field] ?? null }))
    .filter((change) => change.was !== change.now);
  return changes.length === 0 ? [] : [{ ...mark, gone: false, changes }];
}

/** What the row a follower names looks like now, which is what it is matched against from here on. */
export function followBasis(tables: readonly DerivedTable[], follows: TableFollows, target: CellValue): Record<string, CellValue> | undefined {
  if (target === null) return undefined;
  const source = tables.find((table) => table.key === follows.table)?.rows.find((row) => row.id === String(target));
  return source === undefined ? undefined : Object.fromEntries(follows.fields.map((field) => [field, source.cells[field] ?? null]));
}

/**
 * Put a table's stretches where its arrangement says they go.
 *
 * `moved` is the row that was just changed, which a `push` track keeps in place while the later ones make room.
 */
export function arrangeIntervals(table: CompositionTable, rows: readonly CompositionRow[], moved?: string): CompositionRow[] {
  const interval = table.roles?.interval;
  if (interval === undefined || interval.arrange === "free") return [...rows];
  const { start, duration } = interval;
  const length = (row: CompositionRow) => (typeof row.cells[duration] === "number" ? row.cells[duration] : 0);
  const placed = (row: CompositionRow, at: number): CompositionRow => (row.cells[start] === at ? row : { ...row, cells: { ...row.cells, [start]: at } });
  if (interval.arrange === "packed") {
    let at = 0;
    return rows.map((row) => {
      const next = placed(row, at);
      at = tidyNumber(at + length(row)) ?? at;
      return next;
    });
  }
  const startOf = (row: CompositionRow) => (typeof row.cells[start] === "number" ? row.cells[start] : undefined);
  const moving = [...rows]
    .filter((row) => startOf(row) !== undefined)
    .sort((left, right) => (startOf(left) ?? 0) - (startOf(right) ?? 0) || (left.id === moved ? -1 : right.id === moved ? 1 : 0));
  const positions = new Map<string, number>();
  let free = Number.NEGATIVE_INFINITY;
  for (const row of moving) {
    const at = Math.max(startOf(row) ?? 0, free);
    positions.set(row.id, at);
    free = tidyNumber(at + length(row)) ?? at;
  }
  return rows.map((row) => {
    const at = positions.get(row.id);
    return at === undefined ? row : placed(row, at);
  });
}

/** Essential values nobody has given yet, by row: what is asked for, and the only thing that is. */
export function missingEssentials(tables: readonly DerivedTable[]): { table: string; row: string; fields: string[] }[] {
  return tables.flatMap((table) => table.rows.filter((row) => row.missing.length > 0).map((row) => ({ table: table.key, row: row.id, fields: row.missing })));
}
