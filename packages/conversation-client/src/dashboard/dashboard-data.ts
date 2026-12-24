/**
 * What makes a composed surface a dashboard, and the one table its charts and figures read, for taking them away.
 */
import { DASHBOARD_PART_IDS, currentDataSpec, currentPart, deriveTables, graphValues, type TableColumn } from "@clarkcant/contracts";

import { openedDocument } from "../composition/composition-view.ts";
import type { CompositeSurfaceSection, CompositeSurfaceView } from "../mini-app-surface.tsx";

const DASHBOARD_PARTS: ReadonlySet<string> = new Set(DASHBOARD_PART_IDS);
const isDashboardPart = (section: { definitionRef: { id: string } }): boolean => DASHBOARD_PARTS.has(section.definitionRef.id);

export function isDashboard(view: CompositeSurfaceView): boolean {
  return view.sections.some(isDashboardPart);
}

export interface DashboardTable {
  columns: TableColumn[];
  rows: Record<string, unknown>[];
}

interface Figures {
  name: string;
  columns: readonly { key: string; label: string }[];
  rows: readonly Record<string, unknown>[];
}

/** The surface's own tables that a chart or figure reads, with the person's orders and calculated columns in place. */
function ownTables(view: CompositeSurfaceView): Figures[] {
  const data = view.data;
  if (data === undefined) return [];
  const values = view.graph === undefined ? {} : graphValues(view.graph, view.graphState);
  const document = openedDocument(data, values);
  if (document === undefined) return [];
  // Which tables a part reads is kept on the parts as composed, with what was changed since in the document.
  const read = new Set(
    data.parts
      .map((part) => currentPart(part, document))
      .filter(isDashboardPart)
      .flatMap((part) => part.rowsFrom?.tables ?? []),
  );
  return deriveTables(currentDataSpec(data.spec, document), document.tables, values)
    .filter((table) => read.has(table.key))
    .map((table) => ({
      name: table.spec.label,
      columns: table.spec.columns
        // An identifier nobody named is how rows are told apart, not a figure.
        .filter((column) => column.key !== table.spec.rowId || column.label !== column.key)
        .map((column) => ({ key: column.key, label: column.unit === undefined ? column.label : `${column.label} (${column.unit})` })),
      rows: table.ranked.map((row) => row.cells),
    }));
}

/** The rows the node gave each chart or figure, once for parts that show the same ones. */
function partRows(view: CompositeSurfaceView): Figures[] {
  const seen = new Set<string>();
  const figures: Figures[] = [];
  for (const section of view.sections.filter(isDashboardPart)) {
    const rows = section.rows ?? [];
    const signature = JSON.stringify(rows);
    if (rows.length === 0 || seen.has(signature)) continue;
    seen.add(signature);
    figures.push({
      name: typeof section.props.title === "string" ? section.props.title : section.sectionId,
      columns: [...new Set(rows.flatMap((row) => Object.keys(row)))].map((key) => ({ key, label: key })),
      rows,
    });
  }
  return figures;
}

/**
 * Every figure as one table, or undefined when there is none. Parts that read different rows share the table, with a
 * first column (`partHeading`) that says which each row belongs to.
 */
export function dashboardTable(view: CompositeSurfaceView, partHeading: string): DashboardTable | undefined {
  const own = ownTables(view);
  const figures = (own.length > 0 ? own : partRows(view)).filter((entry) => entry.rows.length > 0);
  if (figures.length === 0) return undefined;
  const several = figures.length > 1;
  // A key no table can use for a column of its own.
  const PART = " part";
  const columns = new Map<string, string>(several ? [[PART, partHeading]] : []);
  for (const entry of figures) for (const column of entry.columns) if (!columns.has(column.key)) columns.set(column.key, column.label);
  return {
    columns: [...columns].map(([key, label]) => ({ key, label, type: "text", align: "start" })),
    rows: figures.flatMap((entry) => entry.rows.map((row) => (several ? { ...row, [PART]: entry.name } : { ...row }))),
  };
}
