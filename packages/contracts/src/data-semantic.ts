import { z } from "zod";

import { barSeries, defaultLineSeries } from "./chart-series.ts";
import { TABLE_LIMITS, tableCellText, tableNumericValue, tableSemanticState, tableView } from "./table-view.ts";

/**
 * What a table or a chart holds, as the few lines a model turn can carry.
 *
 * A model can only answer about rows it was given, and it is given a sample: the rows at the top of what is on screen,
 * in the person's own order and narrowed by their own search, with figures over everything else. A cut is always said,
 * so a sample is never taken for the whole. These lines are data from the screen and are passed on as such.
 */

export const DATA_SEMANTIC_LIMITS = {
  rows: 8,
  points: 12,
  columns: 8,
  /** Characters of one cell or label. */
  cell: 40,
  /** Selected rows listed beside the sample when it does not already hold them. */
  selected: 3,
  /** Columns or series that get figures over every row when rows are left out. */
  figured: 3,
} as const;

export interface DataSemantic {
  /** Counts, sort, search, and how much is left out. */
  summary: string;
  /** Columns and sampled rows or points. */
  lines: string[];
  /** The rows of a table the person has selected. */
  selectedIds?: string[];
}

/**
 * How a person's page says they are looking at a table: their order, search, filters, page and selected rows.
 *
 * The view and nothing else. The rows are the node's own, so a report cannot put a figure in front of a model that the
 * data does not hold. `changed` marks a person's own change, as against the page saying what it opened with.
 */
export const tableViewReportSchema = z.strictObject({
  /** The part of a composed surface; absent for a table that is a widget of its own. */
  sectionId: z.string().min(1).max(200).optional(),
  changed: z.boolean(),
  sort: z.strictObject({ column: z.string().max(200), direction: z.enum(["asc", "desc"]) }).nullable().optional(),
  query: z.string().max(TABLE_LIMITS.maxQueryLength).optional(),
  filters: z.record(z.string().max(200), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).optional(),
  page: z.number().int().min(1).optional(),
  selectedIds: z.array(z.string().max(TABLE_LIMITS.maxRowIdLength)).max(TABLE_LIMITS.maxSelectedIds).optional(),
});
export type TableViewReport = z.infer<typeof tableViewReportSchema>;

/** What the person did to their view of a table. */
export interface TableViewChoice {
  sort?: unknown;
  query?: unknown;
  filters?: unknown;
  page?: unknown;
  selectedIds?: unknown;
}

const clip = (text: string): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > DATA_SEMANTIC_LIMITS.cell ? `${flat.slice(0, DATA_SEMANTIC_LIMITS.cell - 1)}…` : flat;
};
const cellText = (value: unknown): string => clip(tableCellText(value)) || "-";
/** A sum of floating point amounts without the noise in its last places. */
const tidy = (value: number): string => String(Number(value.toPrecision(12)));
const named = (kind: string, title: unknown): string => (typeof title === "string" && title.trim() !== "" ? `${kind} "${clip(title)}"` : kind);

function figures(values: readonly number[]): string | undefined {
  if (values.length === 0) return undefined;
  const sum = values.reduce((total, value) => total + value, 0);
  return `min ${tidy(values.reduce((a, b) => Math.min(a, b)))}, max ${tidy(values.reduce((a, b) => Math.max(a, b)))}, sum ${tidy(sum)}`;
}

export function tableSemantic(input: {
  rows: readonly unknown[];
  props: Readonly<Record<string, unknown>>;
  view?: TableViewChoice;
  maxRows?: number;
}): DataSemantic {
  const { props } = input;
  const view = tableView(input.rows, {
    columns: props.columns, rowIdField: props.rowIdField, pageSize: props.pageSize, totals: props.totals,
    sort: input.view?.sort, query: input.view?.query, filters: input.view?.filters, page: input.view?.page,
  });
  const columns = view.columns.slice(0, DATA_SEMANTIC_LIMITS.columns);
  const listed = view.pageRows.slice(0, input.maxRows ?? DATA_SEMANTIC_LIMITS.rows);
  const state = tableSemanticState(view, {
    title: props.title, selectedIds: input.view?.selectedIds, selection: props.selection, listed: listed.length, brief: true,
  });
  const selected = new Set(state.selectedIds);
  const label = (key: string): string => clip(view.columns.find((column) => column.key === key)?.label ?? key);

  const unlisted = view.columns.length - columns.length;
  const lines = [
    `columns: ${columns.map((column) => `${clip(column.label)}${column.format?.unit === undefined ? "" : ` (${column.format.unit})`}`).join(" | ")}${unlisted > 0 ? ` (+${String(unlisted)} columns not listed)` : ""}`,
  ];
  const position = new Map(view.rows.map((entry, index) => [entry, index + 1]));
  const rowLine = (entry: (typeof view.rows)[number]): string =>
    `row ${String(position.get(entry))}: ${columns.map((column) => cellText(entry.row[column.key])).join(" | ")}${selected.has(entry.id) ? " (selected)" : ""}`;
  // Figures before rows: a note that runs out of room loses the end of the sample, not the totals.
  for (const total of view.totals) {
    if (total.value !== null) lines.push(`total: ${total.fn} of ${label(total.column)} = ${tidy(total.value)}`);
  }
  if (view.total > listed.length) {
    for (const column of columns.filter((entry) => entry.type === "number").slice(0, DATA_SEMANTIC_LIMITS.figured)) {
      const over = figures(view.rows.flatMap((entry) => tableNumericValue(entry.row[column.key]) ?? []));
      if (over !== undefined) lines.push(`${clip(column.label)} over all ${String(view.total)}: ${over}`);
    }
  }
  lines.push(...view.rows.filter((entry) => selected.has(entry.id) && !listed.includes(entry)).slice(0, DATA_SEMANTIC_LIMITS.selected).map(rowLine));
  lines.push(...listed.map(rowLine));
  return { summary: state.summary, lines, selectedIds: state.selectedIds };
}

export type ChartKind = "bar" | "line" | "donut";

const CHART_NAMES: Readonly<Record<ChartKind, string>> = { bar: "Bar chart", line: "Line chart", donut: "Donut chart" };

export function chartSemantic(input: {
  kind: ChartKind;
  rows: readonly Readonly<Record<string, unknown>>[];
  props: Readonly<Record<string, unknown>>;
  /** The series a control on the surface chose. */
  series?: unknown;
  maxPoints?: number;
}): DataSemantic {
  const { kind, rows, props } = input;
  const chosen = typeof input.series === "string" && rows.some((row) => typeof row[input.series as string] === "number") ? input.series : undefined;
  const firstNumber = (): string => Object.keys(rows[0] ?? {}).find((key) => typeof rows[0]?.[key] === "number") ?? "value";
  const series = chosen !== undefined ? [chosen]
    : kind === "bar" ? barSeries(props as Record<string, unknown>, rows)
    : [kind === "line" ? defaultLineSeries(props as Record<string, unknown>, rows) : firstNumber()];
  const labelKeys = kind === "donut" ? ["label", "name", "category"] : ["week", "name", "label"];
  const labelOf = (row: Readonly<Record<string, unknown>>): string =>
    cellText(row[labelKeys.find((key) => typeof row[key] === "string" || typeof row[key] === "number") ?? Object.keys(row)[0] ?? ""]);
  const max = input.maxPoints ?? DATA_SEMANTIC_LIMITS.points;
  const listed = rows.length <= max ? rows : [...rows.slice(0, Math.ceil(max / 2)), ...rows.slice(rows.length - Math.floor(max / 2))];

  const unit = typeof props.unit === "string" && props.unit.trim() !== "" ? ` in ${clip(props.unit)}` : "";
  const parts = [`${named(CHART_NAMES[kind], props.title)}: ${String(rows.length)} points of ${series.map(clip).join(", ")}${unit}`];
  if (listed.length < rows.length) parts.push(`first and last ${String(listed.length)} listed, ${String(rows.length - listed.length)} between them not listed`);

  const lines: string[] = [];
  if (listed.length < rows.length) {
    for (const key of series.slice(0, DATA_SEMANTIC_LIMITS.figured)) {
      const over = figures(rows.flatMap((row) => tableNumericValue(row[key]) ?? []));
      if (over !== undefined) lines.push(`${clip(key)} over all ${String(rows.length)}: ${over}`);
    }
  }
  lines.push(...listed.map((row) => `${labelOf(row)}: ${series.map((key) => cellText(row[key])).join(", ")}`));
  return { summary: parts.join("; "), lines };
}
