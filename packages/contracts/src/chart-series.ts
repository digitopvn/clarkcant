/**
 * Which numbers a bar or a line chart draws. The page draws by these rules and the node describes the chart to a model
 * by them, so both name the same series.
 */

/**
 * The series a line chart draws when nothing chose one: the props' first named series, then the sample chart's `runs`
 * when its unit says it counts runs (in either language) and the rows have that column, then the first numeric column.
 *
 * The column has to exist: a unit that merely mentions runs ("test runs") over rows keyed otherwise would draw nothing.
 */
export function defaultLineSeries(props: Record<string, unknown>, rows: readonly Record<string, unknown>[]): string {
  if (Array.isArray(props.series) && props.series.length > 0) return String(props.series[0]);
  const first = rows[0] ?? {};
  const countsRuns = typeof props.unit === "string" && (props.unit.includes("lần") || props.unit.includes("runs"));
  if (countsRuns && typeof first.runs === "number") return "runs";
  return Object.keys(first).find((key) => typeof first[key] === "number") ?? "value";
}

/** At most this many series side by side in one bar group, as the chart's props allow. */
export const MAX_BAR_SERIES = 8;

function plottable(raw: unknown): number | undefined {
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
  return Number.isFinite(value) ? value : undefined;
}

/**
 * The fields a bar chart draws: the series a surface chose, else the ones `props.series` names that the rows hold as
 * numbers, else the first numeric field.
 *
 * The bar chart used to ignore `props.series` and draw the first numeric field it met, so a comparison asked for as
 * "score of A and B" came back as one bar per row of whichever field happened to be first. A named field no row holds
 * as a number is left out rather than drawn as zeros.
 */
export function barSeries(
  props: Record<string, unknown>,
  rows: readonly Record<string, unknown>[],
  chosen?: string,
): string[] {
  if (chosen !== undefined) return [chosen];
  const named = Array.isArray(props.series) ? props.series.filter((item): item is string => typeof item === "string") : [];
  const held = [...new Set(named)].filter((key) => rows.some((row) => plottable(row[key]) !== undefined)).slice(0, MAX_BAR_SERIES);
  if (held.length > 0) return held;
  const first = rows[0] ?? {};
  return [Object.keys(first).find((key) => typeof first[key] === "number") ?? "value"];
}
