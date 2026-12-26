import {
  type ChartKind,
  type CompositionSection,
  type DataSemantic,
  type SurfaceCompositionSpec,
  type WidgetSemanticDoc,
  DATA_SEMANTIC_LIMITS,
  XY_CHART_KIND,
  chartSemantic,
  graphFeedState,
  graphValues,
  projectPart,
  readXyChart,
  readXyChartView,
  tableSemantic,
  xyChartData,
  xyChartSemantic,
} from "@clarkcant/contracts";
import { type WidgetDeps } from "@clarkcant/core";
import { BAR_CHART, DONUT_CHART, LINE_CHART, TABLE } from "@clarkcant/data-canvas";
import { getDatasetForPrincipal } from "@clarkcant/storage";

import { type ReadComposedView } from "./composition-view.ts";
import { taskMetricsForRange } from "./mini-app-data.ts";
import { keptTableView } from "./widget-view-reports.ts";

/**
 * What the tables and charts on screen hold, read from this node's own rows and narrowed the way the person sees them.
 */

const CHART_KINDS: Readonly<Record<string, ChartKind>> = { [BAR_CHART.id]: "bar", [LINE_CHART.id]: "line", [DONUT_CHART.id]: "donut" };

/** Whether a widget of this definition is a table or a chart drawn from rows. */
export function showsRows(definitionId: string): boolean {
  return definitionId === TABLE.id || CHART_KINDS[definitionId] !== undefined || XY_CHART_KIND[definitionId] !== undefined;
}

type Row = Record<string, unknown>;

function rowsOf(document: unknown): Row[] {
  const rows = typeof document === "object" && document !== null ? (document as { rows?: unknown }).rows : undefined;
  return Array.isArray(rows) ? rows.filter((row): row is Row => typeof row === "object" && row !== null && !Array.isArray(row)) : [];
}

const nameOf = (definitionId: string, props: Record<string, unknown>): string => {
  const kind = definitionId === TABLE.id ? "Table" : "Chart";
  return typeof props.title === "string" && props.title.trim() !== "" ? `${kind} "${props.title.trim()}"` : kind;
};

const unavailable = (definitionId: string, props: Record<string, unknown>): string =>
  `${nameOf(definitionId, props)}: its rows are not available on this node`;

/** A table or bar, line or donut chart that is a widget of its own; undefined for anything else. */
export function standaloneDataSemantic(
  deps: WidgetDeps,
  instance: { instanceId: string; ownerPrincipalId: string; definitionRef: { id: string }; props: Row },
): (DataSemantic & { freshness: WidgetSemanticDoc["freshness"] }) | undefined {
  const definitionId = instance.definitionRef.id;
  const kind = CHART_KINDS[definitionId];
  const ref = instance.props.datasetRef;
  if ((definitionId !== TABLE.id && kind === undefined) || typeof ref !== "string") return undefined;
  const dataset = getDatasetForPrincipal(deps.db, ref, instance.ownerPrincipalId);
  if (dataset === undefined) return { summary: unavailable(definitionId, instance.props), lines: [], freshness: "unknown" };
  const rows = rowsOf(dataset.document);
  const view = keptTableView(deps.db, instance.instanceId);
  const meaning = kind === undefined
    ? tableSemantic({ rows, props: instance.props, ...(view === undefined ? {} : { view }) })
    : chartSemantic({ kind, rows, props: instance.props });
  return { ...meaning, freshness: dataset.freshness };
}

/**
 * The tables and charts of a composed surface, part by part: each one's counts and view, then its sample.
 *
 * The rows are the ones the page draws: the surface's own tables as the person left them, the rows stated when it was
 * composed, or the node's task figures for the period shown.
 */
export function composedDataContent(
  deps: WidgetDeps,
  input: {
    instanceId: string;
    ownerPrincipalId: string;
    composition: SurfaceCompositionSpec;
    /** The surface's stored state: the period shown, the graph's values. */
    body: Row;
    own: ReadComposedView | undefined;
    saved: ReadonlyMap<string, Row[] | undefined>;
  },
): string[] {
  const { composition, own, body } = input;
  const graph = composition.graph;
  const values = own?.ok === true ? own.view.values : graph === undefined ? {} : graphValues(graph, body.graph);
  const sections = (own?.ok === true ? own.view.sections : composition.sections).filter((section) => showsRows(section.definitionRef.id));
  // One surface shares one budget, so more parts means fewer rows of each.
  const share = Math.max(1, sections.length);
  const maxRows = Math.min(DATA_SEMANTIC_LIMITS.rows, Math.max(2, Math.floor(12 / share)));
  const maxPoints = Math.min(DATA_SEMANTIC_LIMITS.points, Math.max(4, Math.floor(18 / share)));

  const statedRows = (section: CompositionSection): Row[] | undefined => {
    const ref = section.props.datasetRef;
    if (typeof ref !== "string") return undefined;
    if (ref.startsWith("stated_")) return input.saved.get(ref);
    if (/^inline:(trend|table):(week|month)$/u.test(ref)) {
      const period = body.period === "month" ? "month" : composition.initialState.period;
      const timezone = typeof body.timezone === "string" && body.timezone !== "" ? body.timezone : composition.initialState.timezone;
      return taskMetricsForRange(deps, { period, timezone, locale: "en" }).trendRows;
    }
    const dataset = getDatasetForPrincipal(deps.db, ref, input.ownerPrincipalId);
    return dataset === undefined ? undefined : rowsOf(dataset.document);
  };

  return sections.flatMap((section) => {
    const definitionId = section.definitionRef.id;
    let props: Row = section.props;
    let rows: Row[] | undefined;
    let noMatch = false;
    if (section.rowsFrom === undefined) rows = statedRows(section);
    else if (own?.ok === true) {
      const part = projectPart({ sectionId: section.sectionId, definitionId, props, rows: section.rowsFrom }, own.view.derived, graph, values, "en");
      props = part.props;
      rows = part.rows ?? [];
      noMatch = part.noMatch === true;
    }
    if (rows === undefined) return [unavailable(definitionId, props)];
    if (noMatch) return [`${nameOf(definitionId, props)}: no rows match the current choices`];

    const xyKind = XY_CHART_KIND[definitionId];
    if (xyKind !== undefined) {
      const chart = readXyChart(xyKind, props);
      if (chart === undefined) return [];
      return [xyChartSemantic(chart, xyChartData(chart, rows), readXyChartView(chart, body)).summary];
    }
    const fed = graphFeedState(graph, values, { sectionId: section.sectionId, definitionId, props });
    const kind = CHART_KINDS[definitionId];
    const meaning = kind === undefined
      // The page's report holds the whole view, what the surface's controls feed included; without one, the controls say.
      ? tableSemantic({ rows, props, view: keptTableView(deps.db, input.instanceId, section.sectionId) ?? fed, maxRows })
      : chartSemantic({ kind, rows, props, series: (fed.filters as Row | undefined)?.series, maxPoints });
    return [meaning.summary, ...meaning.lines];
  });
}
