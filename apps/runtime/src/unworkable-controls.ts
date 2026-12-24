import {
  type CompositionGraph,
  type FormField,
  type GraphStateType,
  type GraphStep,
  MAX_GRAPH_MAP_ENTRIES,
  deriveTables,
  fieldFromProps,
  startCompositionDocument,
} from "@clarkcant/contracts";

import type { CompiledSection } from "./compose-mini-app.ts";
import type { CompiledTables } from "./compose-tables.ts";

/**
 * Controls that would look right and never do what they say.
 *
 * A graph can fit its leaves in every type and still hold a choice that hides every row, or an input whose value its key
 * refuses each time it is used. A person meets those as a control that does nothing, with no message, so they are refused
 * while the surface is being composed, each with the step that repairs it. Nothing here is asked of a surface already
 * kept: rows change after it was made, and a filter that finds none then is an honest answer.
 */

const CONTROLS: Readonly<Record<string, string>> = { "canvas.choice@1": "choice.change", "canvas.input@1": "input.change" };

/** What a control of each kind reports. A period is a pair of days, which no key holds. */
function reportsOf(kind: FormField["kind"]): GraphStateType | "period" {
  switch (kind) {
    case "toggle":
    case "checkbox": return "boolean";
    case "chips":
    case "multiselect": return "string-list";
    case "number":
    case "slider": return "number";
    case "date-range": return "period";
    default: return "string";
  }
}

const mapStep = (key: string, map: Record<string, unknown>): string => JSON.stringify({ op: "map-field", key, field: "value", map });
const numeric = (text: string): boolean => text.trim() !== "" && Number.isFinite(Number(text));

interface Held {
  /** Every value the column holds or says it may hold, as a filter reads it. */
  values: ReadonlySet<string>;
  type: string;
  /** Worked out, so what it holds follows from values that change. */
  calculated: boolean;
}

function readHeld(tables: CompiledTables | undefined): (section: CompiledSection, field: string) => Held | undefined {
  if (tables === undefined) return () => undefined;
  const opened = tables.current === undefined ? startCompositionDocument(tables.data, tables.rows) : { ok: true as const, document: { tables: tables.current } };
  const derived = opened.ok ? deriveTables(tables.data, opened.document.tables) : [];
  return (section, field) => {
    const shown = (section.rowsFrom?.tables ?? []).flatMap((key) => derived.find((table) => table.key === key) ?? []);
    if (shown.length === 0) return undefined;
    const columns = shown.flatMap((table) => table.spec.columns.find((column) => column.key === field) ?? []);
    const cells = shown.flatMap((table) => table.rows.map((row) => (columns.length === 0 ? row.id : row.cells[field] ?? null)));
    return {
      values: new Set([...columns.flatMap((column) => column.options ?? []), ...cells.flatMap((cell) => (cell === null ? [] : [String(cell)]))]),
      type: columns[0]?.type ?? "text",
      calculated: columns.some((column) => column.calculate !== undefined),
    };
  };
}

/** Whether a filter for this value can find a row now or once the rows change. */
function findable(held: Held, value: string): boolean {
  if (held.values.has(value) || held.calculated) return true;
  if (held.type === "boolean") return value === "true" || value === "false";
  if (held.type === "number") return numeric(value);
  return held.type === "date" && /^\d{4}-\d{2}-\d{2}$/u.test(value);
}

export function unworkableControls(graph: CompositionGraph, sections: readonly CompiledSection[], tables: CompiledTables | undefined): string[] {
  const problems: string[] = [];
  const heldBy = readHeld(tables);
  /** The rows each key is compared with, exactly: a word is looked for in these. */
  const compared = (key: string) => graph.feed.flatMap((feed) => {
    const section = feed.op === "filter-equals" && feed.key === key ? sections.find((entry) => entry.sectionId === feed.sectionId) : undefined;
    const held = section === undefined || feed.op !== "filter-equals" ? undefined : heldBy(section, feed.field);
    return section === undefined || held === undefined || feed.op !== "filter-equals" ? [] : [{ field: feed.field, held }];
  });

  for (const rule of graph.on) {
    const section = sections.find((entry) => entry.sectionId === rule.sectionId);
    const field = section === undefined || CONTROLS[section.definitionRef.id] !== rule.event ? undefined : fieldFromProps(section.props);
    if (field === undefined) continue;
    const at = `${rule.sectionId} (${field.kind} "${field.label}")`;
    const reports = reportsOf(field.kind);
    if (reports === "period") {
      problems.push(`${at} reports two days at once, which no state key holds; use two canvas.input@1 of kind date, one filter-range with side from and one with side to`);
      continue;
    }
    const options = (field.options ?? []).map((option) => option.value);
    for (const step of rule.steps) {
      if (step.op === "select-field") problems.push(...selectProblems(at, step, reports, graph, options, compared(step.key)));
      if (step.op === "map-field" && step.fallback === undefined) {
        const said = reports === "boolean" ? ["true", "false"] : options;
        const missing = said.filter((option) => !Object.hasOwn(step.map, option));
        if (missing.length > 0) problems.push(`${at}: picking ${missing.map((option) => `"${option}"`).join(", ")} would do nothing, because its map says nothing about it; add it to the map or give a fallback`);
      }
    }
  }

  for (const [key, { type, initial }] of Object.entries(graph.state)) {
    if (type !== "string" || typeof initial !== "string" || initial === "") continue;
    for (const { field, held } of compared(key)) {
      if (findable({ ...held, calculated: false }, initial)) continue;
      problems.push(`state "${key}" starts at "${initial}", and no row has that in "${field}", so the surface would open empty; start "${key}" at "" to show every row`);
      break;
    }
  }
  return problems;
}

function selectProblems(
  at: string, step: Extract<GraphStep, { op: "select-field" }>, reports: GraphStateType, graph: CompositionGraph, options: readonly string[],
  compared: readonly { field: string; held: Held }[],
): string[] {
  const holds = graph.state[step.key]?.type;
  if (holds === undefined) return [];
  if (holds !== reports) {
    const why = `${at} reports ${reports === "string" ? "text" : `a ${reports}`}, and "${step.key}" holds a ${holds}, so using it would change nothing`;
    if (reports === "boolean" && holds === "string") {
      return [`${why}; use ${mapStep(step.key, { true: "true", false: "" })} to show only the rows that hold true when it is on, and every row when it is off`];
    }
    if (reports === "string" && holds === "number" && options.length > 0 && options.length <= MAX_GRAPH_MAP_ENTRIES && options.every(numeric)) {
      return [`${why}; use ${mapStep(step.key, Object.fromEntries(options.map((option) => [option, Number(option)])))}`];
    }
    return [`${why}; declare "${step.key}" as ${reports}${options.length > 0 ? " or use map-field" : ""}`];
  }
  if (reports !== "string" && reports !== "string-list") return [];
  for (const { field, held } of compared) {
    const lost = options.filter((option) => !findable(held, option));
    if (lost.length === 0) continue;
    const named = lost.map((option) => `"${option}"`).join(", ");
    const everyRow = reports === "string" && options.length <= MAX_GRAPH_MAP_ENTRIES
      ? `If it means every row, use ${mapStep(step.key, Object.fromEntries(options.map((option) => [option, lost.includes(option) ? "" : option])))} and start "${step.key}" at ""`
      : "If it means every row, leave it out: an empty control already shows every row";
    return [`${at} offers ${named}, and no row has that in "${field}", so picking it would hide every row. ${everyRow}. If rows may hold it later, list it in the options of "${field}" in props.tables`];
  }
  return [];
}
