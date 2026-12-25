import {
  type AppIntentLocale,
  type CompositionDataSpec,
  type CompositionExpression,
  type CompositionTable,
  MAX_COMPOSITION_TABLES,
  ROW_ID_FIELD,
  type SavedToolReason,
  type SavedToolRecipe,
  type SavedToolUnit,
  type SurfaceCompositionSpec,
  checkCompositionDataSpec,
  compositionUnitProblems,
  expressionReads,
  startCompositionDocument,
} from "@clarkcant/contracts";

import type { CompiledTables } from "../compose-tables.ts";
import type { FilledInput } from "./binding.ts";
import { savedToolText } from "./text.ts";
import { sameUnit, unitLabel, unitNamed } from "./values.ts";

/**
 * The tables a person can change, kept with a tool and filled again from other data.
 *
 * The tool keeps what the tables are: their columns, units, formulas, order and saved transformations. Each table is an
 * input like any other, named in `tableSources` as `input:<id>` where a surface names its dataset. The rows, where they
 * came from and which values somebody assumed belong to the surface it was made from and stay there.
 */

/** A specification with nothing in it about the rows it once held. */
export function keptTables(data: CompositionDataSpec): CompositionDataSpec {
  return {
    ...data,
    tables: data.tables.map(({ source: _source, assumed: _assumed, ...table }) => ({
      ...table, origin: "file", columns: table.columns.map(({ origin: _origin, ...column }) => column),
    })),
  };
}

const calculations = (table: CompositionTable): CompositionExpression[] => table.columns.flatMap((column) => (column.calculate === undefined ? [] : [column.calculate]));

/** The other tables one table is worked out from or follows. */
function readsFrom(table: CompositionTable): string[] {
  const expressions = [...calculations(table), ...(table.rank === undefined ? [] : [table.rank.by])];
  return [...expressions.flatMap((expression) => expressionReads(expression).tables.map((read) => read.table)), ...(table.follows ?? []).map((follows) => follows.table)];
}

/** These tables and every one that cannot be worked out without them. */
export function tablesWith(data: CompositionDataSpec, tables: Iterable<string>): Set<string> {
  const all = new Set(tables);
  for (let pass = 0; pass < MAX_COMPOSITION_TABLES; pass += 1) {
    for (const table of data.tables) if (readsFrom(table).some((key) => all.has(key))) all.add(table.key);
  }
  return all;
}

/** The tables the shown ones need, and nothing about the others: an input nobody sees is not asked for. */
export function tablesFor(composition: Pick<SurfaceCompositionSpec, "sections" | "data" | "tableSources">): Pick<SurfaceCompositionSpec, "data" | "tableSources"> {
  const { data, tableSources } = composition;
  if (data === undefined) return {};
  const needed = new Set(composition.sections.flatMap((section) => section.rowsFrom?.tables ?? []));
  if (needed.size === 0) return {};
  for (let pass = 0; pass < MAX_COMPOSITION_TABLES; pass += 1) {
    for (const table of data.tables) if (needed.has(table.key)) for (const key of readsFrom(table)) needed.add(key);
  }
  const transforms = data.transforms?.filter((transform) => needed.has(transform.table)
    && [transform.where, ...transform.set.map((set) => set.to)].every((expression) => expression === undefined || expressionReads(expression).tables.every((read) => needed.has(read.table))));
  return {
    data: { ...data, tables: data.tables.filter((table) => needed.has(table.key)), ...(transforms === undefined ? {} : { transforms }) },
    ...(tableSources === undefined ? {} : { tableSources: tableSources.filter((source) => needed.has(source.table)) }),
  };
}

/** What parts report when a row of theirs is chosen: the names of rows. */
const ROWS_CHOSEN: ReadonlySet<string> = new Set(["rowIds", "selectedId", "selected"]);

/** The tables an expression finds one row of by its name. */
function lookedUp(expression: CompositionExpression): string[] {
  if (expression === null || typeof expression !== "object") return [];
  if ("lookup" in expression) return [expression.lookup.table];
  return "op" in expression ? expression.args.flatMap(lookedUp) : [];
}

/** The columns of each table something depends on: a formula, a total, a name, a place, a stretch of time, a filter. */
export function columnsNeeded(composition: SurfaceCompositionSpec): Map<string, Set<string>> {
  const needed = new Map((composition.data?.tables ?? []).map((table) => [table.key, new Set<string>()]));
  const need = (table: string, ...fields: (string | undefined)[]): void => {
    for (const field of fields) if (field !== undefined && field !== ROW_ID_FIELD) needed.get(table)?.add(field);
  };
  /** Rows named by their place need no name of their own, unless another table's rows say which one they mean. */
  const named = (key: string): void => {
    const rowId = composition.data?.tables.find((table) => table.key === key)?.rowId;
    if (rowId !== undefined) needed.get(key)?.add(rowId);
  };
  for (const table of composition.data?.tables ?? []) {
    for (const expression of calculations(table)) {
      const reads = expressionReads(expression);
      need(table.key, ...reads.fields);
      if (reads.fields.includes(ROW_ID_FIELD)) named(table.key);
      for (const read of reads.tables) {
        need(read.table, read.field);
        // Adding a table up needs no names; finding one of its rows by name does.
        if (read.field === ROW_ID_FIELD) named(read.table);
      }
      for (const key of lookedUp(expression)) if (key !== table.key) named(key);
    }
    for (const total of table.totals ?? []) need(table.key, total.of);
    for (const follows of table.follows ?? []) {
      need(table.key, follows.by);
      need(follows.table, ...follows.fields);
      named(follows.table);
    }
    const { label, place, interval } = table.roles ?? {};
    need(table.key, label, place?.longitude, place?.latitude, interval?.duration, interval?.start);
  }
  const tablesOf = (sectionId: string): string[] => composition.sections.find((section) => section.sectionId === sectionId)?.rowsFrom?.tables ?? [];
  // Rows chosen in one table can narrow another by the column that says which of them it means.
  for (const feed of composition.graph?.feed ?? []) {
    if (feed.op !== "filter-equals" || feed.field === ROW_ID_FIELD) continue;
    for (const rule of composition.graph?.on ?? []) {
      if (rule.steps.some((step) => "field" in step && step.key === feed.key && ROWS_CHOSEN.has(step.field ?? ""))) for (const key of tablesOf(rule.sectionId)) named(key);
    }
  }
  for (const section of composition.sections) {
    const compared = (composition.graph?.feed ?? []).flatMap((feed) => ((feed.op === "filter-equals" || feed.op === "filter-range") && feed.sectionId === section.sectionId ? [feed.field] : []));
    // A table can leave a column out and still be that table; a chart without one of its numbers is another chart.
    const drawn = section.slot === "trend" ? section.rowsFrom?.fields ?? [] : [];
    for (const table of section.rowsFrom?.tables ?? []) need(table, section.rowsFrom?.label, section.rowsFrom?.value, section.rowsFrom?.group, ...drawn, ...compared);
  }
  return needed;
}

/* ------------------------------------------------------------------ *
 * Units
 * ------------------------------------------------------------------ */

interface Shift {
  was: SavedToolUnit;
  now: SavedToolUnit;
}

const MIXES: ReadonlySet<string> = new Set(["add", "subtract", "min", "max", "equals", "not-equals", "less", "at-most", "greater", "at-least", "if", "first-filled"]);

/** Whether a formula puts a number of its own, or one a control holds, beside a value for which `shifted` is true. */
function besideOwnNumber(expression: CompositionExpression, shifted: (node: CompositionExpression) => boolean): boolean {
  if (expression === null || typeof expression !== "object" || !("op" in expression)) return false;
  const beside = expression.op === "if" ? expression.args.slice(1) : expression.args;
  const own = (node: CompositionExpression): boolean => (typeof node === "number" && node !== 0) || (typeof node === "object" && node !== null && "input" in node);
  return (MIXES.has(expression.op) && beside.some(own) && beside.some(shifted)) || expression.args.some((arg) => besideOwnNumber(arg, shifted));
}

/**
 * The tables said in the units the data is now in.
 *
 * Money that stays in its own currency takes every formula and total made from it along. Where a formula would then put
 * two units together, or an amount written into the formula beside money in another one, there is no honest number to
 * show, so that is a reason the data does not fit and the person gives a rate instead. The same goes for a control that
 * keeps the rows from or up to an amount: "up to 200" was said in the old unit.
 */
export function tablesInUnits(
  data: CompositionDataSpec,
  sources: NonNullable<SurfaceCompositionSpec["tableSources"]>,
  inputs: SavedToolRecipe["inputs"],
  units: (inputId: string) => ReadonlyMap<string, SavedToolUnit> | undefined,
  locale: AppIntentLocale,
  ranges: readonly { table: string; field: string }[] = [],
): { data: CompositionDataSpec; problems: string[]; reasons: SavedToolReason[] } {
  const problems: string[] = [];
  const reasons: SavedToolReason[] = [];
  const say = savedToolText(locale).problem;
  const shifts = new Map<string, Shift>();
  const at = (table: string, field: string): string => `${table}.${field}`;
  for (const table of data.tables) {
    const inputId = sources.find((source) => source.table === table.key)?.ref.slice("input:".length) ?? "";
    for (const field of inputs.find((input) => input.inputId === inputId)?.fields ?? []) {
      const now = units(inputId)?.get(field.key);
      if (now !== undefined) shifts.set(at(table.key, field.key), { was: field.unit ?? now, now });
    }
  }
  const formulas = new Map(data.tables.flatMap((table) => table.columns.flatMap((column) => (column.calculate === undefined ? [] : [[at(table.key, column.key), { table: table.key, column, calculate: column.calculate }] as const]))));
  /** Every column with a unit a value is worked out from, through other formulas and other tables. */
  const behind = (table: string, expression: CompositionExpression, seen: ReadonlySet<string> = new Set()): Shift[] => {
    const reads = expressionReads(expression);
    return [...reads.fields.map((field) => at(table, field)), ...reads.tables.flatMap((read) => (read.field === undefined ? [] : [at(read.table, read.field)]))].flatMap((key) => {
      const formula = formulas.get(key);
      const own = shifts.get(key);
      if (formula === undefined) return own === undefined ? [] : [own];
      return seen.has(key) ? [] : behind(formula.table, formula.calculate, new Set([...seen, key]));
    });
  };
  const moved = (shift: Shift): boolean => !sameUnit(shift.was, shift.now);
  /** The unit `shown` stands for now that the values behind it are in another one. */
  const follow = (shown: string | undefined, from: readonly Shift[]): string | undefined => {
    const change = shown === undefined ? undefined : from.find((shift) => moved(shift) && sameUnit(shift.was, unitNamed(shown)));
    return change === undefined ? shown : unitLabel(change.now);
  };
  const check = (what: string, table: string, expression: CompositionExpression): Shift[] => {
    const from = behind(table, expression);
    for (const shift of from.filter(moved)) {
      const other = from.find((entry) => sameUnit(entry.was, shift.was) && !sameUnit(entry.now, shift.now));
      if (other !== undefined) {
        // Said once for the two units, whichever of the amounts was looked at first.
        const units: [string, string] = [unitLabel(shift.now), unitLabel(other.now)];
        if (!reasons.some((reason) => reason.kind === "mixed-units" && reason.what === what && units.every((unit) => reason.units.includes(unit)))) {
          problems.push(say.twoUnitsTogether(what, ...units));
          reasons.push({ kind: "mixed-units", what, units });
        }
      }
    }
    if (besideOwnNumber(expression, (node) => behind(table, node).some(moved))) {
      const [shift] = from.filter(moved);
      if (shift !== undefined) {
        problems.push(say.needsRate(what, unitLabel(shift.was), unitLabel(shift.now)));
        reasons.push({ kind: "own-amount", what, units: [unitLabel(shift.was), unitLabel(shift.now)] });
      }
    }
    return from;
  };
  const withUnit = <T extends { unit?: string | undefined }>(value: T, unit: string | undefined): T => {
    const { unit: _unit, ...rest } = value;
    return (unit === undefined ? rest : { ...rest, unit }) as T;
  };
  const tables = data.tables.map((table): CompositionTable => {
    const columns = table.columns.map((column) => {
      if (column.calculate !== undefined) return withUnit(column, follow(column.unit, check(column.label, table.key, column.calculate)));
      const shift = shifts.get(at(table.key, column.key));
      if (shift === undefined || (column.unit !== undefined && !moved(shift))) return column;
      // Limits written for the old unit say nothing about the new one.
      const { min, max: _max, step: _step, ...kept } = column;
      return moved(shift) ? withUnit({ ...kept, ...(min === 0 ? { min } : {}) }, unitLabel(shift.now)) : withUnit(column, unitLabel(shift.now));
    });
    const totals = table.totals?.map((total) => (total.of === undefined ? total : withUnit(total, follow(total.unit, behind(table.key, { field: total.of })))));
    if (table.rank !== undefined) check(table.rank.label, table.key, table.rank.by);
    return { ...table, columns, ...(totals === undefined ? {} : { totals }) };
  });
  for (const transform of data.transforms ?? []) {
    for (const expression of [transform.where, ...transform.set.map((set) => set.to)]) if (expression !== undefined) check(transform.name, transform.table, expression);
  }
  for (const { table, field } of ranges) {
    const shift = behind(table, { field }).find(moved);
    const label = data.tables.find((entry) => entry.key === table)?.columns.find((column) => column.key === field)?.label ?? field;
    if (shift !== undefined) {
      problems.push(say.rangeNeedsRate(label, unitLabel(shift.was), unitLabel(shift.now)));
      reasons.push({ kind: "own-amount", what: label, units: [unitLabel(shift.was), unitLabel(shift.now)] });
    }
  }
  const said = new Map(reasons.map((reason) => [JSON.stringify(reason), reason]));
  return { data: { ...data, tables }, problems: [...new Set(problems)], reasons: [...said.values()] };
}

/* ------------------------------------------------------------------ *
 * New rows
 * ------------------------------------------------------------------ */

/** The first name two rows share, in the column that names a row. */
function sameName(table: CompositionTable, rows: FilledInput["rows"]): string | undefined {
  if (table.rowId === undefined) return undefined;
  const names = rows.map((row) => String(row[table.rowId ?? ""] ?? "")).filter((name) => name !== "");
  return names.find((name, index) => names.indexOf(name) !== index);
}

/** The tables with the new rows under them, held to the same rules as tables a model has just proposed. */
export function fillTables(request: {
  recipe: SavedToolRecipe;
  composition: SurfaceCompositionSpec;
  filled: ReadonlyMap<string, FilledInput>;
  datasetOf: (data: FilledInput) => { datasetId: string };
  locale: AppIntentLocale;
}): { ok: true; tables?: CompiledTables } | { ok: false; problems: string[]; reasons: SavedToolReason[] } {
  const { recipe, composition, filled } = request;
  const { data, tableSources = [] } = composition;
  if (data === undefined) return { ok: true };
  const ranges = (composition.graph?.feed ?? []).flatMap((feed) => (feed.op !== "filter-range" ? []
    : (composition.sections.find((section) => section.sectionId === feed.sectionId)?.rowsFrom?.tables ?? []).map((table) => ({ table, field: feed.field }))));
  const inUnits = tablesInUnits(data, tableSources, recipe.inputs, (inputId) => filled.get(inputId)?.units, request.locale, ranges);
  if (inUnits.problems.length > 0) return { ok: false, problems: inUnits.problems, reasons: inUnits.reasons };
  const rows: Record<string, FilledInput["rows"]> = {};
  const sources: CompiledTables["sources"] = [];
  const problems: string[] = [];
  const reasons: SavedToolReason[] = [];
  const say = savedToolText(request.locale).problem;
  const tables = inUnits.data.tables.map((table): CompositionTable => {
    const given = filled.get(tableSources.find((source) => source.table === table.key)?.ref.slice("input:".length) ?? "");
    if (given === undefined) {
      problems.push(say.noData(table.label));
      reasons.push({ kind: "no-data", what: table.label });
      return table;
    }
    rows[table.key] = given.rows;
    sources.push({ table: table.key, ref: request.datasetOf(given).datasetId });
    const { rowId, ...kept } = table;
    return {
      ...kept,
      origin: given.example === true ? "assumed" : "file",
      ...(given.sourceName === undefined ? {} : { source: given.sourceName.slice(0, 160) }),
      ...(rowId === undefined || !given.columns.has(rowId) ? {} : { rowId }),
      // Rows without names of their own are given them, so a column that only named the old rows has nothing to hold.
      // What a choice offers is what the tool offered, and what the new data already says.
      columns: table.columns.filter((column) => column.key !== ROW_ID_FIELD || given.columns.has(ROW_ID_FIELD)).map((column) => (column.type !== "choice" || column.options === undefined ? column : {
        ...column, options: [...new Set([...column.options, ...given.rows.flatMap((row) => (typeof row[column.key] === "string" && row[column.key] !== "" ? [String(row[column.key])] : []))])],
      })),
    };
  });
  if (problems.length > 0) return { ok: false, problems, reasons };
  // Checks on the tables as a whole. They name keys, which are no words for the person.
  const refuse = (found: string[]) => ({ ok: false as const, problems: found, reasons: [{ kind: "cannot-show" as const }] });
  const spec: CompositionDataSpec = { ...inUnits.data, tables };
  const refused = checkCompositionDataSpec(spec, composition.graph?.state);
  if (refused.length > 0) return refuse([say.tablesDoNotFit]);
  const mixed = compositionUnitProblems(spec);
  if (mixed.length > 0) return refuse([say.tablesDoNotFit]);
  const opened = startCompositionDocument(spec, rows);
  if (opened.ok) return { ok: true, tables: { data: spec, sources, rows } };
  const twice = tables.flatMap((table) => {
    const name = sameName(table, rows[table.key] ?? []);
    return name === undefined ? [] : [{ problem: say.sameRowName(table.label, name), reason: { kind: "same-name" as const, what: table.label, value: name.slice(0, 80) } }];
  });
  if (twice.length === 0) return refuse([say.tablesDoNotFit]);
  return { ok: false, problems: twice.map(({ problem }) => problem), reasons: twice.map(({ reason }) => reason) };
}
