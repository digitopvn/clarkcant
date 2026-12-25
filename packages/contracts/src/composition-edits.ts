import { z } from "zod";

import {
  type CellValue,
  compositionFieldSchema,
  compositionTableKeySchema,
  evaluateExpression,
  expressionReads,
} from "./composition-expression.ts";
import { assumedAmong } from "./composition-assumed.ts";
import {
  type CompositionDataSpec,
  type CompositionInputs,
  type CompositionRow,
  type CompositionSourceRows,
  type CompositionTable,
  type CompositionTransform,
  type DerivedTable,
  type TableRank,
  type ValueOrigin,
  MAX_CELL_TEXT,
  MAX_NAMED_TRANSFORMS,
  MAX_TABLE_ROWS,
  VALUE_ORIGINS,
  arrangeIntervals,
  calculationWorkProblem,
  checkTransform,
  columnValue,
  compositionTransformSchema,
  deriveTables,
  followBasis,
  followKey,
  isEditable,
  rankProblems,
  readTableRows,
  rowReader,
  tableRankSchema,
  totalUnit,
} from "./composition-tables.ts";
import { rankUnitProblems, transformUnitProblems } from "./composition-units.ts";
import { oneLineText } from "./text-rules.ts";

/**
 * Changes to a composed surface's rows, rules and parts.
 *
 * One typed edit is what a drag, an arrow key, a typed number, a sentence and a call from Clark all become. The page
 * applies it at once so the person sees it, and the node applies the same edit again to what it holds, so what is kept
 * is what the rules say and never what a page claimed.
 *
 * Every edit is one step that can be undone. A step remembers only what it changed, so taking it back leaves every
 * other edit, selection and part as they are, and the steps are stored with the surface: they are still there after the
 * node restarts.
 */

export const MAX_COMPOSITION_HISTORY = 50;
export const MAX_COMPOSITION_DOCUMENT_BYTES = 768 * 1024;
/** What a surface may start with. A change to every row keeps each of them twice more, before and after. */
export const MAX_COMPOSITION_START_BYTES = MAX_COMPOSITION_DOCUMENT_BYTES / 4;
export const MAX_SKETCH_STROKES = 40;
export const MAX_SKETCH_POINTS = 2000;
export const MAX_EDIT_CELLS = 8;

/** The view operations that change a surface's data. Closed: nothing else is an edit. */
export const COMPOSITION_OPERATIONS = ["data.edit", "data.propose", "data.apply", "data.discard", "data.undo", "data.redo"] as const;
export type CompositionOperation = (typeof COMPOSITION_OPERATIONS)[number];
export const isCompositionOperation = (operation: string | undefined): operation is CompositionOperation =>
  (COMPOSITION_OPERATIONS as readonly unknown[]).includes(operation);

const cellSchema = z.union([z.string().max(MAX_CELL_TEXT), z.number(), z.boolean(), z.null()]);
const rowSchema = z.string().min(1).max(80);
const sectionSchema = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/u);
const cellsSchema = z.record(compositionFieldSchema, cellSchema).refine((cells) => {
  const count = Object.keys(cells).length;
  return count >= 1 && count <= MAX_EDIT_CELLS;
}, `an edit sets 1 to ${String(MAX_EDIT_CELLS)} fields of a row`);

export const compositionSketchSchema = z.strictObject({
  /** Each stroke as x,y pairs in fractions of the drawing area. */
  strokes: z.array(z.array(z.number().min(0).max(1)).min(2).max(MAX_SKETCH_POINTS * 2)).max(MAX_SKETCH_STROKES).optional(),
  /** Which offered example the person pointed at. */
  example: oneLineText(120, true).optional(),
  note: z.string().max(1000).optional(),
}).refine((sketch) => (sketch.strokes ?? []).reduce((sum, stroke) => sum + stroke.length, 0) <= MAX_SKETCH_POINTS * 2, `a sketch has at most ${String(MAX_SKETCH_POINTS)} points`)
  .refine((sketch) => (sketch.strokes ?? []).every((stroke) => stroke.length % 2 === 0), "a stroke is pairs of x and y");
export type CompositionSketch = z.infer<typeof compositionSketchSchema>;

export const GAP_CHOICES = ["extension", "manual", "done"] as const;
export type GapChoice = (typeof GAP_CHOICES)[number];
/** What the person decided about something no operation here can do, and the manual step in their own words. */
export interface GapState {
  choice: GapChoice;
  step?: string;
}

const tableRow = { table: compositionTableKeySchema, row: rowSchema };

/** Fields of an edit nobody gave a value for, whatever `origin` says about the others. The host fills this in for Clark. */
const assumedFields = { assumed: z.array(compositionFieldSchema).max(24).optional() };

/** Which rows a part shows and which of their fields; the rest follows from the table's own roles. */
export const partRowsSchema = z.strictObject({
  tables: z.array(compositionTableKeySchema).min(1).max(4),
  fields: z.array(compositionFieldSchema).min(1).max(24).optional(),
  label: compositionFieldSchema.optional(),
  value: compositionFieldSchema.optional(),
  group: compositionFieldSchema.optional(),
});
export type PartRows = z.infer<typeof partRowsSchema>;

export const compositionEditSchema = z.discriminatedUnion("kind", [
  /** Write fields of one row: a typed number, a caption, a corrected crop, a position put on a map. */
  z.strictObject({ kind: z.literal("set"), ...tableRow, cells: cellsSchema, origin: z.enum(["user", "file", "stated", "assumed"]).optional(), ...assumedFields }),
  /** Move a stretch or change how long it lasts. */
  z.strictObject({ kind: z.literal("move"), ...tableRow, start: z.number().optional(), duration: z.number().optional(), origin: z.enum(["user", "assumed"]).optional(), ...assumedFields }),
  /** Put a row before another one, or last. */
  z.strictObject({ kind: z.literal("place"), ...tableRow, before: rowSchema.nullable() }),
  z.strictObject({ kind: z.literal("add"), table: compositionTableKeySchema, cells: z.record(compositionFieldSchema, cellSchema), before: rowSchema.nullable().optional(), origin: z.enum(["user", "file", "stated", "assumed"]).optional(), ...assumedFields }),
  z.strictObject({ kind: z.literal("remove"), ...tableRow }),
  /** Choose a row (true), leave it out (false) or take the choice back (null). */
  z.strictObject({ kind: z.literal("choose"), ...tableRow, chosen: z.boolean().nullable() }),
  /** Run a transformation: one written here, or a saved one by its name. */
  z.strictObject({ kind: z.literal("transform"), transform: compositionTransformSchema.optional(), name: oneLineText(120, true).optional(), save: z.boolean().optional() })
    .refine((edit) => (edit.transform === undefined) !== (edit.name === undefined), "a transformation is written out or named, one of the two"),
  z.strictObject({ kind: z.literal("save-transform"), transform: compositionTransformSchema }),
  z.strictObject({ kind: z.literal("drop-transform"), name: oneLineText(120, true) }),
  z.strictObject({ kind: z.literal("rank"), table: compositionTableKeySchema, rank: tableRankSchema.nullable() }),
  /** Change one part of the surface: how it is drawn, what it is given or which rows it shows. */
  z.strictObject({
    kind: z.literal("part"),
    section: sectionSchema,
    widget: z.string().min(1).max(160).optional(),
    props: z.record(z.string(), z.unknown()).optional(),
    rows: partRowsSchema.optional(),
  }),
  /** Say that a row matches what it follows again. Without a row, every row of the table does. */
  z.strictObject({ kind: z.literal("sync"), table: compositionTableKeySchema, row: rowSchema.optional() }),
  z.strictObject({ kind: z.literal("sketch"), section: sectionSchema, sketch: compositionSketchSchema.nullable() }),
  /** Decide what to do about a missing ability; `step` rewrites the manual step in the person's own words. */
  z.strictObject({ kind: z.literal("gap"), gap: compositionTableKeySchema, choice: z.enum(GAP_CHOICES).nullable(), step: z.string().trim().min(1).max(500).optional() }),
]);
export type CompositionEdit = z.infer<typeof compositionEditSchema>;

/** One part as the person last changed it. The rest of the surface is untouched by it. */
export interface ChangedPart {
  slot: string;
  definitionRef: { id: string; version: string; digest: string };
  props: Record<string, unknown>;
  dataRefs: string[];
  rowsFrom?: PartRows;
  textAlternative: string;
}

export type EditActor = "person" | "agent";

/** What a step did, kept so an undo can say what it takes back. */
export interface EditSummary {
  kind: CompositionEdit["kind"];
  table?: string;
  row?: string;
  /** What the row, transformation, order or part is called. */
  name?: string;
  fields?: string[];
  /** How many rows it changed. */
  rows?: number;
}

interface SliceChange {
  key: string;
  before?: unknown;
  after?: unknown;
}

export interface HistoryStep {
  summary: EditSummary;
  by: EditActor;
  at: string;
  gesture?: string;
  changes: SliceChange[];
}

export interface CompositionContent {
  tables: Record<string, CompositionRow[]>;
  /** Orders that replace the specification's own; null is no order. */
  ranks: Record<string, TableRank | null>;
  /** The saved transformations once that list has changed. */
  transforms?: CompositionTransform[];
  parts: Record<string, ChangedPart>;
  sketches: Record<string, CompositionSketch>;
  gaps: Record<string, GapState>;
}

/** Everything a surface keeps about its data: what it holds, what is proposed, and how to go back. */
export interface CompositionDocument extends CompositionContent {
  v: 1;
  /** A change waiting for the person to say yes. Nothing in the tables has moved for it. */
  pending?: { edit: CompositionEdit; by: EditActor; at: string };
  past: HistoryStep[];
  future: HistoryStep[];
  /** Numbers new rows, and never goes back, so an undone row's name is not given to another. */
  next: number;
}

export interface PartRequest {
  section: string;
  widget?: string;
  props?: Record<string, unknown>;
  rows?: PartRows;
}

export interface CompositionEditContext {
  spec: CompositionDataSpec;
  /** The surface's state keys and their kinds, and the values they hold now. */
  state?: Readonly<Record<string, { type: string }>>;
  inputs?: CompositionInputs;
  sections: readonly { sectionId: string; definitionId: string }[];
  at: string;
  by: EditActor;
  /** The person saw every value this writes and said yes to it, whoever wrote it down. */
  confirmed?: boolean;
  /** Edits made in one gesture are one step to undo. */
  gesture?: string;
  /**
   * Check and compile a changed part. Only the node can: it holds the catalog, so a page that has no such check sends
   * the edit and waits instead of drawing a part nobody has checked.
   */
  compilePart?: (request: PartRequest, content: CompositionContent) => { ok: true; part: ChangedPart; name: string } | { ok: false; problem: string };
  /** Why a picture cannot be used here. Only the node knows which pictures the person holds. */
  pictureProblem?: (ref: string) => string | undefined;
}

export type EditOutcome =
  | { ok: true; document: CompositionDocument; summary?: EditSummary; changed: boolean }
  /** `node` marks an edit this side cannot decide; the node still can. */
  | { ok: false; problem: string; node?: true };

const refuse = (problem: string): Extract<EditOutcome, { ok: false }> => ({ ok: false, problem });

/* ------------------------------------------------------------------ *
 * Opening
 * ------------------------------------------------------------------ */

/** The specification as it stands after the person's own changes to the orders and the saved transformations. */
export function currentDataSpec(spec: CompositionDataSpec, document: Pick<CompositionContent, "ranks" | "transforms"> | undefined): CompositionDataSpec {
  if (document === undefined) return spec;
  return {
    ...spec,
    tables: spec.tables.map((table) => {
      if (!Object.hasOwn(document.ranks, table.key)) return table;
      const { rank: _own, ...kept } = table;
      const rank = document.ranks[table.key];
      return rank === null || rank === undefined ? kept : { ...kept, rank };
    }),
    ...(document.transforms === undefined ? {} : { transforms: document.transforms }),
  };
}

interface PartSection {
  sectionId: string;
  definitionRef: { id: string; version: string; digest: string };
  props: Record<string, unknown>;
  dataRefs: string[];
  rowsFrom?: PartRows | undefined;
  textAlternative: string;
}

/** One part after the person's changes to it: its place on the surface stays, and what fills the place is theirs. */
export function currentPart<T extends PartSection>(section: T, document: Pick<CompositionContent, "parts"> | undefined): T {
  const changed = document !== undefined && Object.hasOwn(document.parts, section.sectionId) ? document.parts[section.sectionId] : undefined;
  if (changed === undefined) return section;
  const { rowsFrom: _from, ...kept } = section;
  return {
    ...kept, slot: changed.slot, definitionRef: changed.definitionRef, props: changed.props, dataRefs: changed.dataRefs, textAlternative: changed.textAlternative,
    ...(changed.rowsFrom === undefined ? {} : { rowsFrom: changed.rowsFrom }),
  } as unknown as T;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What the node stored, when it is a document this version reads. Anything else is not guessed at. */
export function readCompositionDocument(stored: unknown): CompositionDocument | undefined {
  if (!isRecord(stored) || stored.v !== 1) return undefined;
  if (!isRecord(stored.tables) || !Object.values(stored.tables).every(Array.isArray)) return undefined;
  if (!["ranks", "parts", "sketches", "gaps"].every((key) => isRecord(stored[key])) || !Array.isArray(stored.past) || !Array.isArray(stored.future) || typeof stored.next !== "number") return undefined;
  return stored as unknown as CompositionDocument;
}

/**
 * The surface's data as it starts: the datasets' rows, arranged, each matched with the row it follows.
 *
 * Every row that follows another starts in step, because that is what the person was given; from here on a difference is
 * a change somebody made.
 */
export function startCompositionDocument(
  spec: CompositionDataSpec,
  source: CompositionSourceRows,
  inputs: CompositionInputs = {},
): { ok: true; document: CompositionDocument } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const tables: Record<string, CompositionRow[]> = {};
  for (const table of spec.tables) {
    const read = readTableRows(table, source[table.key] ?? []);
    if (read.ok) tables[table.key] = arrangeIntervals(table, read.rows);
    else problems.push(...read.problems);
  }
  if (problems.length > 0) return { ok: false, problems };
  const work = calculationWorkProblem(spec, Object.fromEntries(Object.entries(tables).map(([key, rows]) => [key, rows.length])));
  if (work !== undefined) return { ok: false, problems: [work] };
  const derived = deriveTables(spec, tables, inputs);
  for (const table of spec.tables) {
    const rows = tables[table.key] ?? [];
    if ((table.follows ?? []).length > 0) tables[table.key] = rows.map((row) => withBasis(table, row, derived));
    const loop = rowLoop(table, rows);
    if (loop !== undefined) problems.push(loop);
  }
  if (problems.length > 0) return { ok: false, problems };
  if (bytes(tables) > MAX_COMPOSITION_START_BYTES) return { ok: false, problems: [`the rows hold more text than a surface can start with (${String(MAX_COMPOSITION_START_BYTES / 1024)} KiB); use fewer rows, fewer columns or shorter text`] };
  return { ok: true, document: { v: 1, tables, ranks: {}, parts: {}, sketches: {}, gaps: {}, past: [], future: [], next: 1 } };
}

/** The surface's data now: what the node stored, or where it starts when nothing was changed yet. */
export function openCompositionDocument(spec: CompositionDataSpec, source: CompositionSourceRows, stored: unknown, inputs: CompositionInputs = {}): ReturnType<typeof startCompositionDocument> {
  const document = readCompositionDocument(stored);
  return document === undefined ? startCompositionDocument(spec, source, inputs) : { ok: true, document };
}

function withBasis(table: CompositionTable, row: CompositionRow, derived: readonly DerivedTable[], only?: (relation: string) => boolean): CompositionRow {
  const basis = { ...row.basis };
  const staleSince = { ...row.staleSince };
  for (const follows of table.follows ?? []) {
    const relation = followKey(follows);
    if (only !== undefined && !only(relation)) continue;
    const now = followBasis(derived, follows, row.cells[follows.by] ?? null);
    if (now === undefined) delete basis[relation];
    else basis[relation] = now;
    delete staleSince[relation];
  }
  const { basis: _basis, staleSince: _since, ...rest } = row;
  return { ...rest, ...(Object.keys(basis).length === 0 ? {} : { basis }), ...(Object.keys(staleSince).length === 0 ? {} : { staleSince }) };
}

/** Rows of one table may follow each other, but not in a loop: none of them could ever be in step. */
function rowLoop(table: CompositionTable, rows: readonly CompositionRow[]): string | undefined {
  for (const follows of table.follows ?? []) {
    if (follows.table !== table.key) continue;
    const next = new Map(rows.map((row) => [row.id, row.cells[follows.by] ?? null]));
    const settled = new Set<string>();
    for (const start of next.keys()) {
      const path = new Set<string>();
      let at: string | undefined = start;
      while (at !== undefined && !settled.has(at)) {
        if (path.has(at)) return `rows of "${table.key}" would follow each other in a circle, starting at "${at}"`;
        path.add(at);
        const to: CellValue | undefined = next.get(at);
        at = to === null || to === undefined ? undefined : String(to);
      }
      for (const id of path) settled.add(id);
    }
  }
  return undefined;
}

/* ------------------------------------------------------------------ *
 * Slices: the pieces an undo step remembers
 * ------------------------------------------------------------------ */

function slicesOf(content: CompositionContent): Map<string, unknown> {
  const slices = new Map<string, unknown>();
  for (const [table, rows] of Object.entries(content.tables)) {
    slices.set(`order:${table}`, rows.map((row) => row.id));
    for (const row of rows) slices.set(`row:${table}:${row.id}`, row);
  }
  for (const [table, rank] of Object.entries(content.ranks)) slices.set(`rank:${table}`, { rank });
  if (content.transforms !== undefined) slices.set("transforms", content.transforms);
  for (const [section, part] of Object.entries(content.parts)) slices.set(`part:${section}`, part);
  for (const [section, sketch] of Object.entries(content.sketches)) slices.set(`sketch:${section}`, sketch);
  for (const [gap, choice] of Object.entries(content.gaps)) slices.set(`gap:${gap}`, choice);
  return slices;
}

function contentOf(slices: ReadonlyMap<string, unknown>): CompositionContent {
  const content: CompositionContent = { tables: {}, ranks: {}, parts: {}, sketches: {}, gaps: {} };
  for (const [key, value] of slices) {
    const cut = key.indexOf(":");
    const [kind, name] = cut === -1 ? [key, ""] : [key.slice(0, cut), key.slice(cut + 1)];
    if (kind === "order") content.tables[name] = (value as string[]).flatMap((id) => (slices.get(`row:${name}:${id}`) as CompositionRow | undefined) ?? []);
    else if (kind === "rank") content.ranks[name] = (value as { rank: TableRank | null }).rank;
    else if (kind === "transforms") content.transforms = value as CompositionTransform[];
    else if (kind === "part") content.parts[name] = value as ChangedPart;
    else if (kind === "sketch") content.sketches[name] = value as CompositionSketch;
    else if (kind === "gap") content.gaps[name] = value as GapState;
  }
  return content;
}

const same = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);

function changesBetween(before: CompositionContent, after: CompositionContent): SliceChange[] {
  const from = slicesOf(before);
  const to = slicesOf(after);
  const changes: SliceChange[] = [];
  for (const key of new Set([...from.keys(), ...to.keys()])) {
    const [was, now] = [from.get(key), to.get(key)];
    if (!same(was, now)) changes.push({ key, ...(was === undefined ? {} : { before: was }), ...(now === undefined ? {} : { after: now }) });
  }
  return changes;
}

function moveThrough(document: CompositionDocument, step: HistoryStep, side: "before" | "after"): CompositionContent {
  const slices = slicesOf(document);
  for (const change of step.changes) {
    const value = change[side];
    if (value === undefined) slices.delete(change.key);
    else slices.set(change.key, value);
  }
  return contentOf(slices);
}

function documentWith(document: CompositionDocument, content: CompositionContent): CompositionDocument {
  const { transforms: _transforms, ...kept } = document;
  return { ...kept, ...content };
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * Keep the document inside its limit by forgetting the oldest steps, never by dropping what the person sees, and never
 * the newest step: a change that could not be undone is refused instead.
 */
function bounded(document: CompositionDocument): CompositionDocument | undefined {
  let current = document;
  let size = bytes(current);
  while (size > MAX_COMPOSITION_DOCUMENT_BYTES) {
    const history = current.past.length > 1 ? "past" : current.future.length > 0 ? "future" : undefined;
    if (history === undefined) return undefined;
    const dropped = history === "past" ? current.past[0] : current.future[current.future.length - 1];
    current = history === "past" ? { ...current, past: current.past.slice(1) } : { ...current, future: current.future.slice(0, -1) };
    size -= bytes(dropped);
  }
  return current;
}

/* ------------------------------------------------------------------ *
 * Applying an edit
 * ------------------------------------------------------------------ */

type Draft = { ok: true; content: CompositionContent; summary: EditSummary; next?: number } | { ok: false; problem: string; node?: true };

const rowName = (table: CompositionTable, row: CompositionRow) => {
  const label = table.roles?.label === undefined ? undefined : row.cells[table.roles.label];
  return label === undefined || label === null || label === "" ? row.id : String(label);
};

function editTables(document: CompositionDocument, edit: CompositionEdit, context: CompositionEditContext, spec: CompositionDataSpec): Draft {
  const content: CompositionContent = {
    tables: document.tables, ranks: document.ranks, parts: document.parts, sketches: document.sketches, gaps: document.gaps,
    ...(document.transforms === undefined ? {} : { transforms: document.transforms }),
  };
  const tableOf = (key: string) => spec.tables.find((table) => table.key === key);
  const noTable = (key: string) => refuse(`there is no table "${key}"; the tables are ${spec.tables.map((table) => table.key).join(", ")}`);
  const withRows = (table: CompositionTable, rows: readonly CompositionRow[], summary: EditSummary, moved?: string): Draft => {
    const arranged = arrangeIntervals(table, rows, moved);
    const loop = rowLoop(table, arranged);
    return loop === undefined ? { ok: true, content: { ...content, tables: { ...content.tables, [table.key]: arranged } }, summary } : refuse(loop);
  };
  const written = (table: CompositionTable, row: CompositionRow | undefined, cells: Readonly<Record<string, CellValue>>, given: ValueOrigin, assumed?: readonly string[]): { ok: true; row: CompositionRow } | { ok: false; problem: string } => {
    const next: CompositionRow = row === undefined ? { id: "", cells: {} } : { ...row, cells: { ...row.cells } };
    const origins: Record<string, ValueOrigin> = { ...next.origins };
    for (const [field, value] of Object.entries(cells)) {
      const column = table.columns.find((entry) => entry.key === field);
      if (column === undefined) return refuse(`"${table.key}" has no field "${field}"; its fields are ${table.columns.map((entry) => entry.key).join(", ")}`);
      if (column.calculate !== undefined) return refuse(`"${column.label}" is calculated; change what it is calculated from`);
      if (!isEditable(table, column)) return refuse(table.roles?.interval?.start === field ? `"${column.label}" follows from the order and the lengths before it; move the row instead` : `"${column.label}" cannot be changed here`);
      // A key is given once: other rows know this one by it, so a row that has one keeps it.
      if (row !== undefined && field === table.rowId && (row.cells[field] ?? null) !== null) return refuse(`"${column.label}" is what other rows know this one by, so it stays`);
      const read = columnValue(column, value);
      if (!read.ok) return refuse(read.problem);
      if (column.type === "picture" && typeof read.value === "string") {
        const problem = context.pictureProblem?.(read.value);
        if (problem !== undefined) return refuse(problem);
      }
      const interval = table.roles?.interval;
      const origin = assumed?.includes(field) === true ? "assumed" : given;
      if (typeof read.value === "number" && read.value < 0 && (field === interval?.duration || field === interval?.start)) return refuse(`"${column.label}" cannot be less than 0`);
      if ((next.cells[field] ?? null) === read.value) {
        // Saying that an assumed value is right makes it the person's; any other value keeps where it came from.
        if (read.value === null || origin === "assumed" || (origins[field] ?? column.origin ?? table.origin) !== "assumed") continue;
      }
      next.cells[field] = read.value;
      origins[field] = origin;
    }
    return { ok: true, row: Object.keys(origins).length === 0 ? next : { ...next, origins } };
  };
  const ownOrigin = (given: ValueOrigin | undefined): ValueOrigin => given ?? (context.by === "person" ? "user" : "assumed");
  /** A row is called by its key once it has one, so whatever points at it can be given the same words. */
  const keyed = (table: CompositionTable, rows: readonly CompositionRow[], row: CompositionRow): { ok: true; row: CompositionRow } | { ok: false; problem: string } => {
    const key = table.rowId === undefined ? null : row.cells[table.rowId] ?? null;
    if (key === null || String(key) === row.id) return { ok: true, row };
    const id = String(key);
    if (id.length > 80) return refuse(`a row's name is at most 80 characters`);
    return rows.some((entry) => entry.id === id) ? refuse(`"${table.label}" already has a row "${id}"`) : { ok: true, row: { ...row, id } };
  };
  /** Rows that follow a row by its name keep following it under the new one. */
  const renamed = (draft: Draft, table: CompositionTable, from: string, to: string): Draft => {
    if (!draft.ok || from === to) return draft;
    const tables = { ...draft.content.tables };
    for (const follower of spec.tables) {
      for (const follows of (follower.follows ?? []).filter((entry) => entry.table === table.key)) {
        tables[follower.key] = (tables[follower.key] ?? []).map((row) => (row.cells[follows.by] === from ? { ...row, cells: { ...row.cells, [follows.by]: to } } : row));
      }
    }
    return { ...draft, content: { ...draft.content, tables } };
  };

  switch (edit.kind) {
    case "set":
    case "choose":
    case "move": {
      const table = tableOf(edit.table);
      if (table === undefined) return noTable(edit.table);
      const rows = content.tables[table.key] ?? [];
      const row = rows.find((entry) => entry.id === edit.row);
      if (row === undefined) return refuse(`"${table.label}" has no row "${edit.row}"`);
      if (edit.kind === "choose") {
        const choose = table.roles?.choose;
        if (choose === undefined) return refuse(`rows of "${table.label}" are not chosen from; it has no field for a choice`);
        const chosen = rows.map((entry): CompositionRow => {
          const value = entry.id === row.id ? edit.chosen : choose.mode === "one" && edit.chosen === true && entry.cells[choose.field] === true ? null : entry.cells[choose.field] ?? null;
          return value === (entry.cells[choose.field] ?? null)
            ? entry
            : { ...entry, cells: { ...entry.cells, [choose.field]: value }, origins: { ...entry.origins, [choose.field]: ownOrigin(undefined) } };
        });
        return withRows(table, chosen, { kind: edit.kind, table: table.key, row: row.id, name: rowName(table, row) });
      }
      if (edit.kind === "move") {
        const interval = table.roles?.interval;
        if (interval === undefined) return refuse(`rows of "${table.label}" have no start and length, so they cannot be moved on a track`);
        if (edit.start === undefined && edit.duration === undefined) return refuse("a move changes a start, a length or both");
        const summary: EditSummary = { kind: edit.kind, table: table.key, row: row.id, name: rowName(table, row), fields: [...(edit.start === undefined ? [] : [interval.start]), ...(edit.duration === undefined ? [] : [interval.duration])] };
        const packed = interval.arrange === "packed";
        const next = written(table, row, { ...(edit.start === undefined || packed ? {} : { [interval.start]: edit.start }), ...(edit.duration === undefined ? {} : { [interval.duration]: edit.duration }) }, ownOrigin(edit.origin), edit.assumed);
        if (!next.ok) return next;
        let order = rows.map((entry) => (entry.id === row.id ? next.row : entry));
        if (packed && edit.start !== undefined) order = insertAt(order, next.row, packedIndex(table, order, next.row, edit.start));
        return withRows(table, order, summary, row.id);
      }
      const typed = written(table, row, edit.cells, ownOrigin(edit.origin), edit.assumed);
      if (!typed.ok) return typed;
      const next = keyed(table, rows, typed.row);
      if (!next.ok) return next;
      const id = next.row.id;
      const repointed = (table.follows ?? []).filter((follows) => follows.by in edit.cells && next.row.cells[follows.by] !== row.cells[follows.by]).map(followKey);
      const draft = renamed(withRows(table, rows.map((entry) => (entry.id === row.id ? next.row : entry)), { kind: edit.kind, table: table.key, row: id, name: rowName(table, next.row), fields: Object.keys(edit.cells) }, id), table, row.id, id);
      return repointed.length === 0 || !draft.ok ? draft : rematched(draft, spec, table, (changed, relation) => changed === id && repointed.includes(relation), context);
    }
    case "place": {
      const table = tableOf(edit.table);
      if (table === undefined) return noTable(edit.table);
      const rows = content.tables[table.key] ?? [];
      const row = rows.find((entry) => entry.id === edit.row);
      if (row === undefined) return refuse(`"${table.label}" has no row "${edit.row}"`);
      if (edit.before === row.id) return withRows(table, rows, { kind: edit.kind, table: table.key, row: row.id, name: rowName(table, row) });
      const others = rows.filter((entry) => entry.id !== row.id);
      const at = edit.before === null ? others.length : others.findIndex((entry) => entry.id === edit.before);
      if (at === -1) return refuse(`"${table.label}" has no row "${String(edit.before)}" to put it before`);
      return withRows(table, insertAt(rows, row, at), { kind: edit.kind, table: table.key, row: row.id, name: rowName(table, row) });
    }
    case "add": {
      const table = tableOf(edit.table);
      if (table === undefined) return noTable(edit.table);
      const rows = content.tables[table.key] ?? [];
      if (rows.length >= MAX_TABLE_ROWS) return refuse(`"${table.label}" already has ${String(MAX_TABLE_ROWS)} rows`);
      let number = document.next;
      while (rows.some((entry) => entry.id === `n${String(number)}`)) number += 1;
      const blank = Object.fromEntries(table.columns.filter((column) => column.calculate === undefined).map((column) => [column.key, null]));
      const entered = written(table, { id: `n${String(number)}`, cells: blank }, Object.fromEntries(Object.entries(edit.cells).filter(([, value]) => value !== null)), ownOrigin(edit.origin), edit.assumed);
      if (!entered.ok) return entered;
      const made = keyed(table, rows, entered.row);
      if (!made.ok) return made;
      const at = edit.before === undefined || edit.before === null ? rows.length : rows.findIndex((entry) => entry.id === edit.before);
      if (at === -1) return refuse(`"${table.label}" has no row "${String(edit.before)}" to put it before`);
      const draft = withRows(table, [...rows.slice(0, at), made.row, ...rows.slice(at)], { kind: edit.kind, table: table.key, row: made.row.id, name: rowName(table, made.row) }, made.row.id);
      return draft.ok ? { ...rematched(draft, spec, table, (id) => id === made.row.id, context), next: number + 1 } : draft;
    }
    case "remove": {
      const table = tableOf(edit.table);
      if (table === undefined) return noTable(edit.table);
      const rows = content.tables[table.key] ?? [];
      const row = rows.find((entry) => entry.id === edit.row);
      if (row === undefined) return refuse(`"${table.label}" has no row "${edit.row}"`);
      return withRows(table, rows.filter((entry) => entry.id !== row.id), { kind: edit.kind, table: table.key, row: row.id, name: rowName(table, row) });
    }
    case "transform": {
      const transform = edit.transform ?? (spec.transforms ?? []).find((entry) => entry.name === edit.name);
      if (transform === undefined) {
        const names = (spec.transforms ?? []).map((entry) => `“${entry.name}”`);
        return refuse(`there is no saved transformation “${String(edit.name)}”; ${names.length === 0 ? "none is saved" : `the saved ones are ${names.join(", ")}`}`);
      }
      const ran = runTransform(document, transform, context, spec);
      if (!ran.ok) return ran;
      const draft = withRows(ran.table, ran.rows, { kind: edit.kind, table: ran.table.key, name: transform.name, fields: transform.set.map((entry) => entry.field), rows: ran.changed });
      if (!draft.ok || edit.save !== true) return draft;
      const saved = saveTransform(spec, transform);
      return saved.ok ? { ...draft, content: { ...draft.content, transforms: saved.transforms } } : saved;
    }
    case "save-transform": {
      const problems = transformProblems(spec, edit.transform, context);
      if (problems.length > 0) return refuse(problems.join("; "));
      const saved = saveTransform(spec, edit.transform);
      return saved.ok ? { ok: true, content: { ...content, transforms: saved.transforms }, summary: { kind: edit.kind, table: edit.transform.table, name: edit.transform.name } } : saved;
    }
    case "drop-transform": {
      if (!(spec.transforms ?? []).some((entry) => entry.name === edit.name)) return refuse(`there is no saved transformation “${edit.name}”`);
      return { ok: true, content: { ...content, transforms: (spec.transforms ?? []).filter((entry) => entry.name !== edit.name) }, summary: { kind: edit.kind, name: edit.name } };
    }
    case "rank": {
      const table = tableOf(edit.table);
      if (table === undefined) return noTable(edit.table);
      if (edit.rank !== null) {
        const named = rankProblems(spec, edit.table, edit.rank, context.state);
        const problems = named.length > 0 ? named : rankUnitProblems(spec, edit.table, edit.rank);
        if (problems.length > 0) return refuse(problems.join("; "));
      }
      return { ok: true, content: { ...content, ranks: { ...content.ranks, [table.key]: edit.rank } }, summary: { kind: edit.kind, table: table.key, ...(edit.rank === null ? {} : { name: edit.rank.label }) } };
    }
    case "part": {
      if (!context.sections.some((section) => section.sectionId === edit.section)) return refuse(`there is no part "${edit.section}"; the parts are ${context.sections.map((section) => section.sectionId).join(", ")}`);
      if (edit.widget === undefined && edit.props === undefined && edit.rows === undefined) return refuse("a part changes its widget, its props or its rows");
      if (context.compilePart === undefined) return { ok: false, problem: "the node checks a changed part", node: true };
      const compiled = context.compilePart({
        section: edit.section,
        ...(edit.widget === undefined ? {} : { widget: edit.widget }),
        ...(edit.props === undefined ? {} : { props: edit.props }),
        ...(edit.rows === undefined ? {} : { rows: edit.rows }),
      }, content);
      if (!compiled.ok) return refuse(compiled.problem);
      return { ok: true, content: { ...content, parts: { ...content.parts, [edit.section]: compiled.part } }, summary: { kind: edit.kind, name: compiled.name } };
    }
    case "sync": {
      const table = tableOf(edit.table);
      if (table === undefined) return noTable(edit.table);
      if ((table.follows ?? []).length === 0) return refuse(`rows of "${table.label}" follow nothing, so there is nothing to bring back in step`);
      const rows = content.tables[table.key] ?? [];
      const row = rows.find((entry) => entry.id === edit.row);
      if (edit.row !== undefined && row === undefined) return refuse(`"${table.label}" has no row "${edit.row}"`);
      const draft: Draft = { ok: true, content, summary: { kind: edit.kind, table: table.key, ...(row === undefined ? {} : { row: row.id, name: rowName(table, row) }) } };
      return rematched(draft, spec, table, (id) => row === undefined || id === row.id, context);
    }
    case "sketch": {
      if (!context.sections.some((section) => section.sectionId === edit.section && section.definitionId === "canvas.sketch@1")) return refuse(`there is no place to sketch called "${edit.section}"`);
      const { [edit.section]: _old, ...others } = content.sketches;
      return { ok: true, content: { ...content, sketches: edit.sketch === null ? others : { ...others, [edit.section]: edit.sketch } }, summary: { kind: edit.kind } };
    }
    case "gap": {
      const gap = (spec.gaps ?? []).find((entry) => entry.id === edit.gap);
      if (gap === undefined) return refuse(`there is no missing ability "${edit.gap}"`);
      const { [edit.gap]: held, ...others } = content.gaps;
      const step = edit.step ?? held?.step;
      return { ok: true, content: { ...content, gaps: edit.choice === null ? others : { ...others, [edit.gap]: { choice: edit.choice, ...(step === undefined ? {} : { step }) } } }, summary: { kind: edit.kind, name: gap.need } };
    }
  }
}

/** Match chosen rows of a table with what they follow, as it looks once the rest of the edit has been made. */
function rematched(draft: Extract<Draft, { ok: true }>, spec: CompositionDataSpec, table: CompositionTable, which: (row: string, relation: string) => boolean, context: CompositionEditContext): Extract<Draft, { ok: true }> {
  const derived = deriveTables(spec, draft.content.tables, context.inputs);
  const rows = (draft.content.tables[table.key] ?? []).map((row) => withBasis(table, row, derived, (relation) => which(row.id, relation)));
  return { ...draft, content: { ...draft.content, tables: { ...draft.content.tables, [table.key]: rows } } };
}

function insertAt(rows: readonly CompositionRow[], row: CompositionRow, index: number): CompositionRow[] {
  const others = rows.filter((entry) => entry.id !== row.id);
  return [...others.slice(0, index), row, ...others.slice(index)];
}

/** Where a stretch dropped at `start` goes among stretches that lie end to end: past each one whose middle it has passed. */
function packedIndex(table: CompositionTable, rows: readonly CompositionRow[], row: CompositionRow, start: number): number {
  const duration = table.roles?.interval?.duration ?? "";
  const length = (entry: CompositionRow) => (typeof entry.cells[duration] === "number" ? entry.cells[duration] : 0);
  const centre = start + length(row) / 2;
  let at = 0;
  let index = 0;
  for (const other of rows) {
    if (other.id === row.id) continue;
    if (centre <= at + length(other) / 2) break;
    at += length(other);
    index += 1;
  }
  return index;
}

function saveTransform(spec: CompositionDataSpec, transform: CompositionTransform): { ok: true; transforms: CompositionTransform[] } | { ok: false; problem: string } {
  const others = (spec.transforms ?? []).filter((entry) => entry.name !== transform.name);
  if (others.length >= MAX_NAMED_TRANSFORMS) return refuse(`at most ${String(MAX_NAMED_TRANSFORMS)} transformations are saved; drop one first`);
  return { ok: true, transforms: [...others, transform] };
}

/** Why a transformation cannot run here. Units are looked at once every name and kind in it is known to be right. */
function transformProblems(spec: CompositionDataSpec, transform: CompositionTransform, context: CompositionEditContext): string[] {
  const problems = checkTransform(spec, transform, context.state);
  return problems.length > 0 ? problems : transformUnitProblems(spec, transform);
}

/**
 * Work a transformation out for every row it is about.
 *
 * All or nothing: when one row would end up empty or outside what its column allows, no row changes and the refusal
 * names that row, so a person never has to look for which of three hundred went wrong.
 *
 * A result is only as real as what it was worked out from. Ten percent off a rent somebody assumed is still assumed, and
 * a value that was not worked out from anything is its writer's: Clark's guess, until the person says yes to it.
 */
function runTransform(document: CompositionDocument, transform: CompositionTransform, context: CompositionEditContext, spec: CompositionDataSpec):
  { ok: true; table: CompositionTable; rows: CompositionRow[]; changed: number } | { ok: false; problem: string } {
  const problems = transformProblems(spec, transform, context);
  if (problems.length > 0) return refuse(problems.join("; "));
  const table = spec.tables.find((entry) => entry.key === transform.table);
  if (table === undefined) return refuse(`there is no table "${transform.table}"`);
  const derived = deriveTables(spec, document.tables, context.inputs);
  const reader = rowReader(new Map(derived.map((entry) => [entry.key, new Map(entry.rows.map((row) => [row.id, row.cells]))])), context.inputs ?? {});
  const own = derived.find((entry) => entry.key === table.key);
  const values = new Map(own?.rows.map((row) => [row.id, row]) ?? []);
  const written = transform.set.map(({ to }) => {
    const reads = expressionReads(to);
    const elsewhere = reads.tables.flatMap((read) => {
      const other = derived.find((entry) => entry.key === read.table);
      return other === undefined || read.field === undefined ? [] : [{ table: other, rows: other.rows, fields: [read.field] }];
    });
    const nothing = reads.fields.length === 0 && reads.tables.length === 0 && reads.inputs.length === 0;
    const constant: ValueOrigin | undefined = !nothing ? undefined : context.by === "person" || context.confirmed === true ? "user" : "assumed";
    const guessed = assumedAmong(elsewhere, derived) !== undefined;
    return (row: string): ValueOrigin => {
      if (constant !== undefined) return constant;
      const at = values.get(row);
      return guessed || (own !== undefined && at !== undefined && assumedAmong([{ table: own, rows: [at], fields: reads.fields }], derived) !== undefined) ? "assumed" : "calculated";
    };
  });
  let changed = 0;
  const rows: CompositionRow[] = [];
  for (const row of document.tables[table.key] ?? []) {
    const environment = reader.environment(table.key, row.id, values.get(row.id)?.cells ?? row.cells);
    if (transform.where !== undefined && evaluateExpression(transform.where, environment) !== true) {
      rows.push(row);
      continue;
    }
    const next: CompositionRow = { ...row, cells: { ...row.cells }, origins: { ...row.origins } };
    let touched = false;
    for (const [index, { field, to }] of transform.set.entries()) {
      const column = table.columns.find((entry) => entry.key === field);
      if (column === undefined) continue;
      const result = evaluateExpression(to, environment);
      const was = row.cells[field] ?? null;
      const read = columnValue(column, result);
      const name = rowName(table, row);
      if (!read.ok) return refuse(`“${transform.name}” cannot run: for “${name}”, ${read.problem}`);
      if (read.value === null && was !== null && to !== null) return refuse(`“${transform.name}” cannot run: it has no result for “${name}”, and would leave "${column.label}" empty`);
      const interval = table.roles?.interval;
      if (typeof read.value === "number" && read.value < 0 && (field === interval?.duration || field === interval?.start)) return refuse(`“${transform.name}” cannot run: "${column.label}" of “${name}” would be less than 0`);
      if (read.value === was) continue;
      next.cells[field] = read.value;
      next.origins = { ...next.origins, [field]: written[index]?.(row.id) ?? "calculated" };
      touched = true;
    }
    if (touched) changed += 1;
    rows.push(touched ? next : row);
  }
  if (changed === 0) return refuse(`“${transform.name}” changes no row`);
  return { ok: true, table, rows, changed };
}

/** Note when each row stopped matching what it follows, and forget it once it matches again. */
function markStale(content: CompositionContent, spec: CompositionDataSpec, context: CompositionEditContext): CompositionContent {
  if (spec.tables.every((table) => (table.follows ?? []).length === 0)) return content;
  const derived = deriveTables(spec, content.tables, context.inputs);
  const tables = { ...content.tables };
  for (const table of spec.tables) {
    if ((table.follows ?? []).length === 0) continue;
    const marks = new Map(derived.find((entry) => entry.key === table.key)?.rows.map((row) => [row.id, row.stale.map((mark) => mark.relation)]) ?? []);
    tables[table.key] = (tables[table.key] ?? []).map((row) => {
      const stale = marks.get(row.id) ?? [];
      const since = Object.fromEntries(stale.map((relation) => [relation, row.staleSince?.[relation] ?? context.at]));
      if (same(row.staleSince ?? {}, since)) return row;
      const { staleSince: _old, ...kept } = row;
      return stale.length === 0 ? kept : { ...kept, staleSince: since };
    });
  }
  return { ...content, tables };
}

/** Apply one edit to a document. The document given is never changed; a refused edit leaves nothing behind. */
export function applyCompositionEdit(document: CompositionDocument, edit: unknown, context: CompositionEditContext): EditOutcome {
  const parsed = compositionEditSchema.safeParse(edit);
  if (!parsed.success) {
    return refuse(`this is not an edit the surface knows: ${parsed.error.issues.slice(0, 4).map((issue) => `${issue.path.length === 0 ? "" : `${issue.path.join(".")} `}${issue.message}`).join("; ")}`);
  }
  const spec = currentDataSpec(context.spec, document);
  const draft = editTables(document, parsed.data, context, spec);
  if (!draft.ok) return draft;
  const work = calculationWorkProblem(spec, Object.fromEntries(Object.entries(draft.content.tables).map(([key, rows]) => [key, rows.length])));
  if (work !== undefined) return refuse(work);
  const content = markStale(draft.content, currentDataSpec(context.spec, draft.content), context);
  const changes = changesBetween(document, content);
  if (changes.length === 0) return { ok: true, document, summary: draft.summary, changed: false };
  const last = document.past[document.past.length - 1];
  const merges = context.gesture !== undefined && last?.gesture === context.gesture;
  const step: HistoryStep = {
    summary: draft.summary, by: context.by, at: context.at, ...(context.gesture === undefined ? {} : { gesture: context.gesture }),
    changes: merges ? mergedChanges(last.changes, changes) : changes,
  };
  // A burst that ends where it began is no step: undoing it would do nothing that anybody could see.
  const past = [...(merges ? document.past.slice(0, -1) : document.past), ...(step.changes.length === 0 ? [] : [step])].slice(-MAX_COMPOSITION_HISTORY);
  const next = bounded({ ...documentWith(document, content), past, future: [], next: draft.next ?? document.next });
  if (next === undefined) return refuse("this change would make the surface hold more than it can keep; use fewer rows or shorter text");
  return { ok: true, document: next, summary: draft.summary, changed: true };
}

function mergedChanges(first: readonly SliceChange[], second: readonly SliceChange[]): SliceChange[] {
  const merged = new Map(first.map((change) => [change.key, change]));
  for (const change of second) {
    const held = merged.get(change.key);
    if (held === undefined) merged.set(change.key, change);
    else merged.set(change.key, { key: change.key, ...(held.before === undefined ? {} : { before: held.before }), ...(change.after === undefined ? {} : { after: change.after }) });
  }
  return [...merged.values()].filter((change) => !same(change.before, change.after));
}

/** Take the last step back, or make it again. */
export function stepCompositionHistory(document: CompositionDocument, direction: "undo" | "redo"): EditOutcome {
  const step = direction === "undo" ? document.past[document.past.length - 1] : document.future[0];
  if (step === undefined) return refuse(direction === "undo" ? "there is nothing to undo" : "there is nothing to do again");
  const content = moveThrough(document, step, direction === "undo" ? "before" : "after");
  const moved = documentWith(document, content);
  return {
    ok: true,
    changed: true,
    summary: step.summary,
    document: direction === "undo"
      ? { ...moved, past: document.past.slice(0, -1), future: [step, ...document.future] }
      : { ...moved, past: [...document.past, step], future: document.future.slice(1) },
  };
}

/** One operation a surface's data accepts, whoever sends it. */
export function applyCompositionOperation(document: CompositionDocument, operation: CompositionOperation, input: Readonly<Record<string, unknown>>, context: CompositionEditContext): EditOutcome {
  const extra = Object.keys(input).filter((key) => !(operation === "data.edit" || operation === "data.propose" ? ["edit", "gesture"] : []).includes(key));
  if (extra.length > 0) return refuse(`${operation} does not take ${extra.slice(0, 4).join(", ")}`);
  switch (operation) {
    case "data.edit":
      return applyCompositionEdit(document, input.edit, typeof input.gesture === "string" && input.gesture.length <= 80 ? { ...context, gesture: input.gesture } : context);
    case "data.propose": {
      // Tried first and thrown away: a proposal that could never be applied is refused now, not after the person says yes.
      const tried = applyCompositionEdit(document, input.edit, context);
      if (!tried.ok) return tried;
      if (!tried.changed) return refuse("this would change nothing");
      return { ok: true, changed: true, ...(tried.summary === undefined ? {} : { summary: tried.summary }), document: { ...document, pending: { edit: compositionEditSchema.parse(input.edit), by: context.by, at: context.at } } };
    }
    case "data.apply": {
      if (document.pending === undefined) return refuse("no change is waiting to be applied");
      const { pending, ...rest } = document;
      return applyCompositionEdit(rest, pending.edit, { ...context, by: pending.by, ...(context.by === "person" ? { confirmed: true } : {}) });
    }
    case "data.discard": {
      if (document.pending === undefined) return refuse("no change is waiting to be dropped");
      const { pending: _pending, ...rest } = document;
      return { ok: true, document: rest, changed: true };
    }
    case "data.undo":
    case "data.redo":
      return stepCompositionHistory(document, operation === "data.undo" ? "undo" : "redo");
  }
}

/* ------------------------------------------------------------------ *
 * Previewing
 * ------------------------------------------------------------------ */

export interface PreviewCell {
  field: string;
  before: CellValue;
  after: CellValue;
  /** The value follows from the change rather than being written by it. */
  follows: boolean;
}
export interface PreviewRow {
  table: string;
  row: string;
  name: string;
  change: "changed" | "added" | "removed";
  cells: PreviewCell[];
  /** What the row would no longer match. */
  stale: string[];
}
export interface EditPreview {
  summary: EditSummary;
  rows: PreviewRow[];
  totals: { table: string; label: string; unit?: string; before: number | null; after: number | null }[];
}

/**
 * Exactly what an edit would do: every row and every value before and after, with what follows from it.
 *
 * Worked out by making the edit on a copy, so the preview and the change can never disagree.
 */
export function previewCompositionEdit(document: CompositionDocument, edit: unknown, context: CompositionEditContext): { ok: true; preview: EditPreview } | { ok: false; problem: string } {
  const outcome = applyCompositionEdit(document, edit, context);
  if (!outcome.ok) return outcome;
  const before = deriveTables(currentDataSpec(context.spec, document), document.tables, context.inputs);
  const after = deriveTables(currentDataSpec(context.spec, outcome.document), outcome.document.tables, context.inputs);
  return { ok: true, preview: { summary: outcome.summary ?? { kind: "set" }, ...compareTables(before, after, new Set(outcome.summary?.fields ?? []), outcome.summary?.table) } };
}

function compareTables(before: readonly DerivedTable[], after: readonly DerivedTable[], written: ReadonlySet<string>, target: string | undefined): Omit<EditPreview, "summary"> {
  const rows: PreviewRow[] = [];
  const totals: EditPreview["totals"] = [];
  for (const table of after) {
    const old = before.find((entry) => entry.key === table.key);
    const was = new Map((old?.rows ?? []).map((row) => [row.id, row]));
    const label = table.spec.roles?.label;
    const nameOf = (row: { id: string; cells: Record<string, CellValue> }) => (label === undefined || row.cells[label] === null || row.cells[label] === undefined ? row.id : String(row.cells[label]));
    for (const row of table.rows) {
      const earlier = was.get(row.id);
      const cells = table.spec.columns
        .map((column): PreviewCell => ({
          field: column.key, before: earlier?.cells[column.key] ?? null, after: row.cells[column.key] ?? null,
          follows: column.calculate !== undefined || table.key !== target || !written.has(column.key),
        }))
        .filter((cell) => cell.before !== cell.after);
      const earlierStale = new Set((earlier?.stale ?? []).map((mark) => mark.relation));
      const stale = row.stale.filter((mark) => !earlierStale.has(mark.relation)).map((mark) => mark.label);
      if (earlier === undefined || cells.length > 0 || stale.length > 0) rows.push({ table: table.key, row: row.id, name: nameOf(row), change: earlier === undefined ? "added" : "changed", cells, stale });
    }
    const kept = new Set(table.rows.map((row) => row.id));
    for (const row of old?.rows ?? []) if (!kept.has(row.id)) rows.push({ table: table.key, row: row.id, name: nameOf(row), change: "removed", cells: [], stale: [] });
    for (const total of table.totals) {
      const earlier = old?.totals.find((entry) => entry.label === total.label)?.value ?? null;
      const unit = totalUnit(total, table.spec.columns);
      if (earlier !== total.value) totals.push({ table: table.key, label: total.label, ...(unit === undefined ? {} : { unit }), before: earlier, after: total.value });
    }
  }
  return { rows, totals };
}

/** Where a value came from can be said by whoever gives it, but only as one of these. */
export const EDIT_ORIGINS = VALUE_ORIGINS;
