import { type CellValue, ROW_ID_FIELD } from "./composition-expression.ts";
import type { CompositionGraph } from "./composition-graph.ts";
import type { LayoutNode } from "./composition-layout.ts";
import { type CompositionDocument, type PartRows, currentDataSpec, currentPart } from "./composition-edits.ts";
import {
  type ColumnType,
  type CompositionColumn,
  type CompositionDataSpec,
  type CompositionSourceRows,
  type CompositionTable,
  type DerivedTable,
  calculationWorkProblem,
  checkCompositionDataSpec,
  isEditable,
  missingEssentials,
  readTableRows,
} from "./composition-tables.ts";
import type { SurfaceCompositionSpec } from "./surface-composition.ts";

/**
 * A composed tool without this person's data.
 *
 * The surface a person has been changing holds three things that live differently: how it is made (parts, tables,
 * calculations, relations, order, saved transformations), the rows in it, and what it is bound to (datasets, action
 * bindings, pictures). A blueprint is the first one alone, as it stands after the person's changes. It names no dataset
 * and grants nothing, so it can be kept, given a version and opened over other rows.
 */

export interface BlueprintPart {
  sectionId: string;
  definitionId: string;
  props: Record<string, unknown>;
  rowsFrom?: PartRows;
}

export interface CompositionBlueprint {
  layout?: LayoutNode;
  parts: BlueprintPart[];
  graph?: CompositionGraph;
  data: CompositionDataSpec;
}

/** One table a blueprint has to be given, as the typed input it is. */
export interface CompositionInputTable {
  table: string;
  label: string;
  /** Rows keep their own names when the data gives them. */
  rowId?: string;
  fields: { field: string; label: string; type: ColumnType; required: boolean; unit?: string; options?: string[]; min?: number; max?: number }[];
}

/**
 * Take the blueprint out of a surface.
 *
 * Parts that read a dataset or a picture of their own are named in `bound`: they cannot be opened over other data as
 * they are, and a blueprint that left them out silently would open as a different tool.
 */
export function blueprintOf(composition: SurfaceCompositionSpec, document?: CompositionDocument): { blueprint?: CompositionBlueprint; bound: string[] } {
  if (composition.data === undefined) return { bound: composition.sections.filter((section) => section.dataRefs.length > 0).map((section) => section.sectionId) };
  const sections = composition.sections.map((section) => currentPart(section, document));
  const bound = sections.filter((section) => section.rowsFrom === undefined && section.dataRefs.length > 0).map((section) => section.sectionId);
  return {
    bound,
    blueprint: {
      ...(composition.layout === undefined ? {} : { layout: composition.layout }),
      parts: sections.map((section) => ({
        sectionId: section.sectionId, definitionId: section.definitionRef.id, props: section.props,
        ...(section.rowsFrom === undefined ? {} : { rowsFrom: section.rowsFrom }),
      })),
      ...(composition.graph === undefined ? {} : { graph: composition.graph }),
      data: currentDataSpec(composition.data, document),
    },
  };
}

/** A column a person may not change still gets its values from somewhere, and only a calculated one works them out. */
const isFilledIn = (table: CompositionTable, column: CompositionColumn): boolean =>
  column.calculate === undefined && (column.key === table.rowId || column.required === true || isEditable(table, { ...column, editable: true }));

/** What a blueprint has to be given before it can be opened: every column a person or a file fills in. */
export function compositionInputTables(data: CompositionDataSpec): CompositionInputTable[] {
  return data.tables.map((table) => ({
    table: table.key,
    label: table.label,
    ...(table.rowId === undefined ? {} : { rowId: table.rowId }),
    fields: table.columns.filter((column) => isFilledIn(table, column)).map((column) => ({
      field: column.key, label: column.label, type: column.type, required: column.required === true,
      ...(column.unit === undefined ? {} : { unit: column.unit }),
      ...(column.options === undefined ? {} : { options: column.options }),
      ...(column.min === undefined ? {} : { min: column.min }),
      ...(column.max === undefined ? {} : { max: column.max }),
    })),
  }));
}

/** Whether other rows can stand under a specification, with every reason they cannot. */
export function checkCompositionRows(data: CompositionDataSpec, rows: CompositionSourceRows, state?: CompositionGraph["state"]): string[] {
  const known = new Set(data.tables.map((table) => table.key));
  const problems = Object.keys(rows).filter((key) => !known.has(key)).map((key) => `there is no table "${key}"; the tables are ${[...known].join(", ")}`);
  problems.push(...checkCompositionDataSpec(data, state));
  const counts: Record<string, number> = {};
  for (const table of data.tables) {
    const read = readTableRows(table, rows[table.key] ?? []);
    if (read.ok) counts[table.key] = read.rows.length;
    else problems.push(...read.problems);
  }
  const work = calculationWorkProblem(data, counts);
  return work === undefined ? problems : [...problems, work];
}

/** The rows as plain values, the way a dataset or a file would hold them. */
export function plainRows(table: DerivedTable): Record<string, CellValue>[] {
  return table.rows.map((row) => ({ ...(Object.hasOwn(row.cells, ROW_ID_FIELD) ? {} : { [ROW_ID_FIELD]: row.id }), ...row.cells }));
}

/** Questions worth asking before the tool can do its work, one per missing essential, and nothing else. */
export function questionsFor(tables: readonly DerivedTable[]): { table: string; label: string; field: string; rows: string[] }[] {
  const asked = new Map<string, { table: string; label: string; field: string; rows: string[] }>();
  for (const missing of missingEssentials(tables)) {
    const spec = tables.find((table) => table.key === missing.table)?.spec;
    for (const field of missing.fields) {
      const key = `${missing.table}.${field}`;
      const held = asked.get(key) ?? { table: missing.table, label: spec?.columns.find((column) => column.key === field)?.label ?? field, field, rows: [] };
      held.rows.push(missing.row);
      asked.set(key, held);
    }
  }
  return [...asked.values()];
}
