import { type Instant, type SurfaceCompositionSpec, MAX_CHART_POINTS } from "@clarkcant/contracts";
import { type Database, deleteDatasetForPrincipal, getDatasetForPrincipal, payloadDigest, upsertDataset } from "@clarkcant/storage";

/**
 * Rows a model states for a view, kept as a dataset the person owns.
 *
 * A chart or a table draws a dataset by reference, so a large result never enters the transcript and freshness is said
 * next to the view. That left one honest question unanswered: where does a dataset come from when the numbers are ones
 * the model has just gathered, from a page it read or a comparison it was asked for? Nowhere, before this — so the
 * model answered in prose, or wrote a widget package to draw a bar chart. `show_view` now takes those rows under a name,
 * the node keeps them as a dataset labelled as saved data (never live), and every `datasetRef` in the props that uses
 * the name is pointed at it.
 *
 * Bounded, because a stated dataset is something a model wrote into a tool call: a few hundred rows of plain values,
 * not a result set. Anything larger belongs to a capability that reads it where it lives.
 */

export const MAX_STATED_DATASETS = 8;
export const MAX_STATED_ROWS = MAX_CHART_POINTS;
export const MAX_STATED_COLUMNS = 32;
export const MAX_STATED_TEXT = 500;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const COLUMN_LIMIT = 64;

export type StatedCell = string | number | boolean | null;

export interface StatedDataset {
  name: string;
  columns: string[];
  rows: Record<string, StatedCell>[];
}

/** Only the host assigns an id. The short name is local to the proposal and is never used for a lookup in storage. */
export interface StatedLayoutDataset extends StatedDataset {
  datasetId: string;
}

export function statedRevision({ columns, rows }: StatedDataset): string {
  // Charts read fields in row order. Preserve that order as arrays because payloadDigest sorts object keys.
  return payloadDigest({ columns, rows: rows.map((row) => Object.entries(row)) });
}

/** Resolve each saved id once, only for this reader and only at the revision the composition captured. */
export function statedLayoutRows(
  db: Database,
  principalId: string,
  composition: SurfaceCompositionSpec,
): Map<string, StatedDataset["rows"] | undefined> {
  const rows = new Map<string, StatedDataset["rows"] | undefined>();
  const refs = [...composition.sections.flatMap((section) => section.dataRefs), ...(composition.tableSources ?? []).map((source) => source.ref)];
  for (const ref of new Set(refs)) {
    if (!ref.startsWith("stated_")) continue;
    rows.set(ref, undefined);
    const source = composition.provenance.sourceRevisions.find((candidate) => candidate.ref === ref);
    if (source === undefined) continue;
    const saved = getDatasetForPrincipal(db, ref, principalId, "owned");
    if (saved?.freshness !== "cached") continue;
    const read = readOne("saved", saved.document);
    if (typeof read !== "string" && statedRevision(read) === source.revision) rows.set(ref, read.rows);
  }
  return rows;
}

/** What the node is asked to keep: one stated dataset, for the person whose turn stated it. */
export interface StatedDatasetInput {
  principalId: string;
  dataset: StatedDataset;
}

export type StatedDataOutcome = { ok: true; datasets: StatedDataset[] } | { ok: false; problem: string };

/** The JSON Schema the model sees for `data`. */
export const STATED_DATA_SCHEMA: Record<string, unknown> = {
  type: "object",
  description:
    `Rows you gathered, under a name of your choosing ({"<name>":{"rows":[{...}],"columns"?:[...]}}). Each name is kept ` +
    `as a dataset. Put its name in props.datasetRef on a standalone chart, table or calendar, or on table, bar, line, donut, area or scatter leaves of props.layout, or make it a table the person can change with props.tables. Up to ` +
    `${String(MAX_STATED_DATASETS)} names, ${String(MAX_STATED_ROWS)} rows and ${String(MAX_STATED_COLUMNS)} fields each; ` +
    `a value is text, a number, true/false or null. For a table in props.tables that the person fills in from nothing, give "columns" and an empty "rows"; do not invent sample rows. Numbers must be JSON numbers, never text like "12%"; one of more than 15 digits, such as an account number, is text.`,
  maxProperties: MAX_STATED_DATASETS,
  additionalProperties: {
    type: "object",
    required: ["rows"],
    properties: {
      columns: { type: "array", items: { type: "string" }, maxItems: MAX_STATED_COLUMNS },
      rows: { type: "array", items: { type: "object" }, maxItems: MAX_STATED_ROWS },
    },
  },
};

/**
 * Read the `data` argument, or say exactly what does not fit.
 *
 * Refused whole rather than trimmed: a chart drawn from half the rows a model meant to show is a wrong chart, and the
 * model can correct the call in the same turn when it reads why.
 */
export function readStatedData(raw: unknown): StatedDataOutcome {
  if (raw === undefined) return { ok: true, datasets: [] };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, problem: "data must be an object of named datasets" };
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_STATED_DATASETS) {
    return { ok: false, problem: `data names ${String(entries.length)} datasets; at most ${String(MAX_STATED_DATASETS)}` };
  }
  const datasets: StatedDataset[] = [];
  for (const [name, value] of entries) {
    if (!NAME.test(name)) {
      return { ok: false, problem: `data name "${name.slice(0, 80)}" must be 1-64 letters, digits, "_", "-" or "."` };
    }
    const read = readOne(name, value);
    if (typeof read === "string") return { ok: false, problem: read };
    for (const [index, row] of read.rows.entries()) {
      const field = Object.keys(row).find((key) => isRounded(row[key]));
      if (field !== undefined) return { ok: false, problem: `data.${name}.rows[${String(index)}].${field} has more digits than a number keeps exactly; give that field as text, copied as it is written` };
    }
    datasets.push(read);
  }
  return { ok: true, datasets };
}

/** A dataset with no rows is the start of a table the person fills in; nothing else has anything to draw from it. */
export function blankOutsideTables(datasets: readonly StatedDataset[], tables: unknown): string | undefined {
  const filled = new Set((Array.isArray(tables) ? tables : []).map((table: unknown) => {
    const { data, key } = (typeof table === "object" && table !== null ? table : {}) as { data?: unknown; key?: unknown };
    return data ?? key;
  }));
  return datasets.find((dataset) => dataset.rows.length === 0 && !filled.has(dataset.name))?.name;
}

/** The first stated dataset no `datasetRef` in a standalone view's props names: kept, its rows would be drawn by nothing. */
export function unusedStatedData(datasets: readonly StatedDataset[], props: unknown): string | undefined {
  const named = new Set(datasetRefsIn(props));
  return datasets.find((dataset) => !named.has(dataset.name))?.name;
}

function datasetRefsIn(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(datasetRefsIn);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => (key === "datasetRef" ? [item] : datasetRefsIn(item)));
}

function readOne(name: string, value: unknown): StatedDataset | string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return `data.${name} must be {"rows":[...]}`;
  const record = value as Record<string, unknown>;
  const rows = record.rows;
  const fields = Array.isArray(record.columns) ? (record.columns as unknown[]) : [];
  if (!Array.isArray(rows) || (rows.length === 0 && fields.length === 0)) {
    return `data.${name}.rows must be a non-empty list of rows, or empty with "columns" for a table the person fills in`;
  }
  if (rows.length > MAX_STATED_ROWS) {
    return `data.${name} has ${String(rows.length)} rows; at most ${String(MAX_STATED_ROWS)}`;
  }
  const seen: string[] = [];
  const kept: Record<string, StatedCell>[] = [];
  for (const [index, row] of rows.entries()) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) return `data.${name}.rows[${String(index)}] must be an object`;
    const cells: Record<string, StatedCell> = {};
    for (const [field, cell] of Object.entries(row as Record<string, unknown>)) {
      if (field === "" || field.length > COLUMN_LIMIT) return `data.${name} has a field name that is empty or longer than ${String(COLUMN_LIMIT)}`;
      // A row is a plain object, where this one name would set the prototype instead of keeping a value.
      if (field === "__proto__") return `data.${name} has a field named __proto__, which a row cannot keep`;
      if (!seen.includes(field)) {
        seen.push(field);
        if (seen.length > MAX_STATED_COLUMNS) return `data.${name} has more than ${String(MAX_STATED_COLUMNS)} fields`;
      }
      const problem = cellProblem(cell);
      if (problem !== undefined) return `data.${name}.rows[${String(index)}].${field} ${problem}`;
      cells[field] = cell as StatedCell;
    }
    kept.push(cells);
  }
  const declared = record.columns;
  let columns = seen;
  if (declared !== undefined) {
    if (!Array.isArray(declared) || declared.some((column) => typeof column !== "string")) {
      return `data.${name}.columns must be a list of field names`;
    }
    if (declared.length > MAX_STATED_COLUMNS) return `data.${name}.columns has more than ${String(MAX_STATED_COLUMNS)} fields`;
    if (rows.length === 0) {
      // With no rows these names are all the data has, so they are checked as a row's own fields are.
      const usable = (column: string, index: number) => column !== "" && column.length <= COLUMN_LIMIT && column !== "__proto__" && (declared as string[]).indexOf(column) === index;
      if (!(declared as string[]).every(usable)) return `data.${name}.columns has a name that is empty, repeated, too long or __proto__`;
      return { name, columns: declared as string[], rows: [] };
    }
    const missing = (declared as string[]).filter((column) => !seen.includes(column));
    if (missing.length > 0) return `data.${name}.columns names ${missing.join(", ")}, which no row has`;
    // The declared order first, then any field the rows have that the list left out: nothing a row holds is hidden.
    columns = [...(declared as string[]), ...seen.filter((column) => !(declared as string[]).includes(column))];
  }
  return { name, columns, rows: kept };
}

/** A whole number this long was rounded when the call was read. One written with zeros, such as 6e23, was not. */
export const isRounded = (cell: unknown): boolean =>
  typeof cell === "number" && Number.isInteger(cell) && !Number.isSafeInteger(cell) && String(Math.abs(cell)).replace(/e.*$|0+$|\./gu, "").length > 15;

function cellProblem(cell: unknown): string | undefined {
  if (cell === null || typeof cell === "boolean") return undefined;
  if (typeof cell === "number") return Number.isFinite(cell) ? undefined : "is not a finite number";
  if (typeof cell === "string") return cell.length > MAX_STATED_TEXT ? `is longer than ${String(MAX_STATED_TEXT)} characters` : undefined;
  return "must be text, a number, true/false or null";
}

/**
 * Keep one stated dataset for the person, and return its reference.
 *
 * Labelled `cached` — "saved data" in the interface — because that is what it is: a snapshot the model collected, which
 * nothing refreshes. Never `live`, and never `sample`: the numbers are real ones the model gathered, and a chart over
 * them must neither claim to be current nor be dismissed as made up.
 */
export function keepStatedDataset(
  deps: { db: Database; nodeId: string; newId: (prefix: string) => string; now: () => Instant },
  input: StatedDatasetInput,
): string {
  const datasetId = deps.newId("dataset");
  upsertDataset(deps.db, {
    datasetId,
    originNodeId: deps.nodeId,
    rowCount: input.dataset.rows.length,
    freshness: "cached",
    updatedAt: deps.now(),
    document: { columns: input.dataset.columns, rows: input.dataset.rows },
    ownerPrincipalId: input.principalId,
  });
  return datasetId;
}

/** Take back rows kept for a view that was then not made. */
export function discardStatedDataset(deps: { db: Database }, input: { principalId: string; datasetId: string }): void {
  deleteDatasetForPrincipal(deps.db, input.datasetId, input.principalId);
}

/**
 * The props with every `datasetRef` that names a stated dataset pointed at the one the node kept.
 *
 * Walked through the whole tree because a layout keeps its leaves' props several levels down; any other value, and a
 * `datasetRef` naming something else, is left exactly as the model wrote it.
 */
export function bindStatedRefs(value: unknown, kept: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(value)) return value.map((item) => bindStatedRefs(item, kept));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      key === "datasetRef" && typeof item === "string" && kept.has(item) ? kept.get(item) : bindStatedRefs(item, kept),
    ]),
  );
}
