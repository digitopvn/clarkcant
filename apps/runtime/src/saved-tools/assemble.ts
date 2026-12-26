import {
  type AppIntentLocale,
  type CompiledSection,
  type CompositionDataSpec,
  type CompositionGraph,
  type CompositionSection,
  type GraphStep,
  MAX_GRAPH_MAP_ENTRIES,
  type PartRows,
  ROW_ID_FIELD,
  type SavedToolCell,
  type SavedToolField,
  type SavedToolFill,
  type SavedToolReason,
  type SavedToolRecipe,
  type SavedToolRow,
  type SavedToolUnit,
  type SurfaceCompositionSpec,
  chartRowsProblems,
  clipWithMarker,
  describeLayout,
  savedToolPartName,
  savedToolPartsGoneWith,
  SNAPSHOT_TEXT_LIMIT,
  XY_CHART_KIND,
} from "@clarkcant/contracts";
import { primitivePropsProblems } from "@clarkcant/data-canvas";
import { type CatalogRegistry, definitionDigest, validateProps } from "@clarkcant/widget-host";

import { compileLeaf, documentAlternative, sectionText, statedLeafProblem } from "../compose-layout.ts";
import { leafProps } from "../compose-mini-app.ts";
import type { CompiledTables } from "../compose-tables.ts";
import { hostText } from "../host-text.ts";
import type { StatedLayoutDataset } from "../stated-data.ts";
import type { FilledInput } from "./binding.ts";
import { pruneComposition, replaceRefs } from "./prune.ts";
import { fillTables, tablesWith } from "./tables.ts";
import { savedToolText } from "./text.ts";
import { isBlank, sameUnit, unitLabel, unitNamed } from "./values.ts";

/**
 * A tool with data in it, as the parts and wiring one view is made of.
 *
 * The rows come from the person, now; the layout comes from the tool. Everything the tool only described is made again
 * here: the items of a list, the places on a map, the options of a choice and the value each item filters by. Each part
 * is then held to the same checks as one a model has just proposed, so a tool cannot place what a model could not.
 */

export interface AssembleInput {
  recipe: SavedToolRecipe;
  /** By input id. An input that is missing was left out, and so are the parts that need it. */
  filled: ReadonlyMap<string, FilledInput>;
  /** The needs the person turned on for this opening. */
  allowed: ReadonlySet<string>;
  registry: CatalogRegistry;
  newId: (prefix: string) => string;
  locale: AppIntentLocale;
  timezone: string;
  /** What this node holds, read only when a need is allowed. */
  rowsBySlot: Partial<Record<CompositionSection["slot"], Record<string, unknown>[]>>;
  imageRef?: { imageId: string; altText: string };
  pictureRefs: { imageId: string; altText: string }[];
}

export type Assembled =
  | {
      ok: true;
      sections: CompiledSection[];
      datasets: StatedLayoutDataset[];
      /** The tables the person can change, with the new rows. */
      tables?: CompiledTables;
      /** The composition's other parts, layout and wiring included, with nothing in them renamed or dropped. */
      composition: Omit<SurfaceCompositionSpec, "data" | "tableSources">;
      textAlternative: string;
    }
  | { ok: false; problems: string[]; reasons: SavedToolReason[] };

const nothingLeft = (problem: string) => ({ ok: false as const, problems: [problem], reasons: [{ kind: "nothing-left" as const }] });

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const textCell = (cell: SavedToolCell | undefined): string | undefined => (isBlank(cell) ? undefined : String(cell));

/* ------------------------------------------------------------------ *
 * Units and headings
 * ------------------------------------------------------------------ */

/** The unit a part shows, changed where the numbers now are in another one. */
function relabel(shown: unknown, fields: readonly SavedToolField[], units: FilledInput["units"]): unknown {
  if (typeof shown !== "string") return shown;
  const old = unitNamed(shown);
  const field = fields.find((candidate) => candidate.unit !== undefined && sameUnit(candidate.unit, old));
  if (field === undefined) return shown;
  const now = units.get(field.key);
  return now === undefined || sameUnit(now, field.unit) ? shown : unitLabel(now);
}

/** The series of a chart drawn under one unit, when the new data puts them in different ones. */
export function chartUnitsDisagree(props: Record<string, unknown>, units: ReadonlyMap<string, SavedToolUnit>): boolean {
  // A bar or line names its series in `series`; an area or scatter chart names them in `y`.
  const series = props.series ?? props.y;
  if (typeof props.unit !== "string" || !Array.isArray(series)) return false;
  const shown = new Set(series.filter((name): name is string => typeof name === "string").map((name) => {
    const unit = units.get(name);
    return unit === undefined ? "" : unitLabel(unit);
  }));
  return shown.size > 1;
}

function rowSectionProps(section: CompositionSection, recipe: SavedToolRecipe, filled: FilledInput, datasetId: string): Record<string, unknown> | undefined {
  const fields = recipe.inputs.find((input) => input.inputId === filled.inputId)?.fields ?? [];
  const { columns, totals, unit, ...settings } = section.props;
  const props: Record<string, unknown> = { ...settings, datasetRef: datasetId };
  if (unit !== undefined) {
    const named = section.props.series ?? section.props.y;
    const series = Array.isArray(named) ? named : [];
    props.unit = relabel(unit, series.length === 0 ? fields : fields.filter((field) => series.includes(field.key)), filled.units);
  }
  if (Array.isArray(columns)) {
    // A heading the tool never named says what the new source calls it. One it did name is a word of the tool's own.
    const shown = columns.flatMap((column) => {
      const key = record(column) ? String(column.key) : String(column);
      const source = filled.columns.get(key);
      if (source === undefined) return [];
      const own = record(column) ? column : { key };
      const format = record(own.format) ? { ...own.format, ...("unit" in own.format ? { unit: relabel(own.format.unit, fields.filter((field) => field.key === key), filled.units) } : {}) } : undefined;
      return [{ ...own, label: typeof own.label === "string" && own.label !== "" && own.label !== key ? own.label : source.slice(0, 120), ...(format === undefined ? {} : { format }) }];
    });
    if (shown.length === 0) return undefined;
    props.columns = shown;
  }
  if (Array.isArray(totals)) {
    props.totals = totals.filter((total) => !record(total) || filled.columns.has(String(total.column)));
  }
  return props;
}

/* ------------------------------------------------------------------ *
 * Content written into a part
 * ------------------------------------------------------------------ */

interface Items {
  props: Record<string, unknown>;
  /** Item id to the value other parts filter by, when the items have one. */
  codes?: Map<string, string>;
}

function fillContent(section: CompositionSection, fill: SavedToolFill, rows: readonly SavedToolRow[]): Items {
  const at = (row: SavedToolRow, place: string): SavedToolCell | undefined => row[fill.places[place] ?? ""];
  const optional = (row: SavedToolRow, places: readonly string[]): Record<string, string> =>
    Object.fromEntries(places.flatMap((place) => {
      const value = textCell(at(row, place));
      return value === undefined ? [] : [[place, value]];
    }));
  const itemCodes = rows.map((row) => textCell(at(row, "code")));
  const linked = fill.places.code !== undefined && itemCodes.every((code) => code !== undefined);
  // An item's id is what a click reports. When every item has its own value to filter by, that value can be the id.
  const own = linked && new Set(itemCodes).size === rows.length;
  const ids = rows.map((_row, index) => (own ? String(itemCodes[index]) : `item-${String(index + 1)}`));
  const codes = linked ? { codes: new Map(ids.map((id, index) => [id, String(itemCodes[index])])) } : {};
  const [first] = rows;

  switch (fill.part) {
    case "list":
      return { props: { ...section.props, items: rows.map((row, index) => ({ id: ids[index], title: textCell(at(row, "title")) ?? "", ...optional(row, ["subtitle", "meta"]) })) } };
    case "timeline":
      return {
        props: { ...section.props, entries: rows.map((row, index) => ({ id: ids[index], at: textCell(at(row, "at")) ?? "", title: textCell(at(row, "title")) ?? "", ...optional(row, ["description", "actor"]) })) },
        ...codes,
      };
    case "map":
      return {
        props: {
          ...section.props,
          features: rows.map((row, index) => ({
            id: ids[index], label: textCell(at(row, "label")) ?? "", ...optional(row, ["description"]),
            geometry: { type: "Point", coordinates: [at(row, "longitude"), at(row, "latitude")] },
          })),
        },
        ...codes,
      };
    case "details":
      return { props: { ...section.props, items: rows.map((row) => ({ label: textCell(at(row, "label")) ?? "", value: textCell(at(row, "value")) ?? "" })) } };
    case "status":
      return { props: { ...section.props, ...(first === undefined ? {} : optional(first, ["label", "detail"])) } };
    case "progress":
      return { props: { ...section.props, ...(first === undefined ? {} : { ...optional(first, ["label"]), value: at(first, "value"), max: at(first, "max") }) } };
  }
}

/** A table of visits names the same place once for each. On the map that is one place, not a pile of equal ones. */
function differentPlaces(fill: SavedToolFill, rows: readonly SavedToolRow[]): SavedToolRow[] {
  const keys = Object.values(fill.places);
  return [...new Map(rows.map((row) => [JSON.stringify(keys.map((key) => row[key] ?? null)), row] as const)).values()];
}

/** The step that writes a chosen item's or option's value, written for the ones there are now. */
function linkStep(step: GraphStep, codes: ReadonlyMap<string, string>): GraphStep | undefined {
  if (step.op === "map-field" && step.field === "value") {
    // The tool's own options keep what they write; each value of the new data writes itself.
    const map = { ...Object.fromEntries(codes), ...step.map };
    return Object.keys(map).length > MAX_GRAPH_MAP_ENTRIES
      ? undefined
      : { ...step, map };
  }
  if (step.op !== "select-field" || step.field !== "selectedId") return step;
  if ([...codes].every(([id, code]) => id === code)) return step;
  if (codes.size + 1 > MAX_GRAPH_MAP_ENTRIES) return undefined;
  return { op: "map-field", key: step.key, field: step.field, map: { "": "", ...Object.fromEntries(codes) }, fallback: "" };
}

/* ------------------------------------------------------------------ *
 * The whole view
 * ------------------------------------------------------------------ */

/** The parts that cannot be shown: what they read was not given, or not allowed. */
export function partsLeftOut(recipe: SavedToolRecipe, filled: ReadonlyMap<string, FilledInput>, allowed: ReadonlySet<string>): Set<string> {
  const gone = new Set(recipe.needs.filter((need) => !allowed.has(need.needId)).flatMap((need) => need.sectionIds));
  for (const fill of recipe.fills) if (!filled.has(fill.inputId)) gone.add(fill.sectionId);
  const { data, tableSources = [] } = recipe.composition;
  const empty = data === undefined ? new Set<string>() : tablesWith(data, tableSources.filter((source) => !filled.has(source.ref.slice("input:".length))).map((source) => source.table));
  for (const section of recipe.composition.sections) {
    if (section.rowsFrom?.tables.some((table) => empty.has(table)) === true) gone.add(section.sectionId);
    for (const ref of section.dataRefs) if (ref.startsWith("input:") && !filled.has(ref.slice("input:".length))) gone.add(section.sectionId);
  }
  for (const options of recipe.options) if (!filled.has(options.inputId)) gone.add(options.sectionId);
  return savedToolPartsGoneWith(recipe.composition, gone);
}

/**
 * What a part shows of the new rows: the columns they have. A tool kept before a part refused a field it had always
 * ignored goes on ignoring it.
 */
function rowsNow(rows: PartRows, definitionId: string, data: CompositionDataSpec | undefined): PartRows {
  if (data === undefined) return rows;
  const columns = new Set(rows.tables.flatMap((key) => data.tables.find((table) => table.key === key)?.columns.map((column) => column.key) ?? []));
  const { fields, ...others } = rows;
  const shown = fields?.filter((field) => columns.has(field) || field !== ROW_ID_FIELD);
  const now: PartRows = shown === undefined || shown.length === 0 ? others : { ...others, fields: shown };
  if (chartRowsProblems(data, definitionId, now).length === 0) return now;
  const { fields: _fields, group: _group, ...drawn } = now;
  return drawn;
}

export function assembleTool(input: AssembleInput): Assembled {
  const { recipe, filled, registry, locale } = input;
  const problems: string[] = [];
  const reasons: SavedToolReason[] = [];
  /** One thing that keeps a part from opening: in the node's words, and as a reason about the part the person knows by name. */
  const keepsFrom = (section: Parameters<typeof savedToolPartName>[0], problem: string, kind: "cannot-show" | "missing-part" | "one-scale" = "cannot-show"): void => {
    problems.push(problem);
    const what = savedToolPartName(section);
    if (!reasons.some((reason) => reason.kind === kind && "what" in reason && reason.what === what)) reasons.push({ kind, what });
  };
  const kept = pruneComposition(recipe.composition, partsLeftOut(recipe, filled, input.allowed));
  const say = savedToolText(locale).problem;
  if (kept === undefined) return nothingLeft(say.nothingLeft);

  const datasets = new Map<string, StatedLayoutDataset>();
  const datasetFor = (data: FilledInput): StatedLayoutDataset => {
    const known = datasets.get(data.inputId);
    if (known !== undefined) return known;
    const made = { name: data.inputId, datasetId: input.newId("stated"), columns: [...data.columns.keys()], rows: data.rows };
    datasets.set(data.inputId, made);
    return made;
  };
  const state = { period: kept.initialState.period, timezone: input.timezone };
  const given = fillTables({ recipe, composition: kept, filled, datasetOf: datasetFor, locale });
  if (!given.ok) return { ok: false, problems: given.problems, reasons: given.reasons };
  const { tables } = given;
  const codesOf = new Map<string, Map<string, string>>();
  const sections: CompiledSection[] = [];
  const emptied = new Set<string>();

  for (const section of kept.sections) {
    const part = savedToolPartName(section);
    const entry = registry.get(section.definitionRef.id, section.definitionRef.version);
    if (entry === undefined || definitionDigest(entry.definition) !== section.definitionRef.digest) {
      keepsFrom(section, say.partMissing(part), "missing-part");
      continue;
    }
    if (section.rowsFrom !== undefined || section.slot === "sketch") {
      const refused: string[] = [];
      const leaf = compileLeaf(
        { proposal: undefined, registry, rowsBySlot: {}, initialState: state, locale, ...(tables === undefined ? {} : { tables }) },
        { kind: "widget", widget: section.definitionRef.id, props: section.props, ...(section.rowsFrom === undefined ? {} : { rows: rowsNow(section.rowsFrom, section.definitionRef.id, tables?.data) }) },
        true, `"${part}"`, refused,
      );
      if (refused.length > 0) keepsFrom(section, say.cannotShow(part));
      if (leaf !== undefined) sections.push({ ...leaf, sectionId: section.sectionId, slot: section.slot, definitionRef: section.definitionRef });
      continue;
    }
    const fill = recipe.fills.find((candidate) => candidate.sectionId === section.sectionId);
    const ref = section.dataRefs[0];
    const data = fill !== undefined ? filled.get(fill.inputId) : ref?.startsWith("input:") === true ? filled.get(ref.slice("input:".length)) : undefined;
    let props: Record<string, unknown>;
    let rows: Record<string, unknown>[] | undefined;
    let stated: StatedLayoutDataset | undefined;
    // What the person asked the tool to keep goes back into the part that showed it.
    const shown = recipe.kept?.find((candidate) => candidate.sectionId === section.sectionId);
    let valuesFrom: CompiledSection["valuesFrom"];
    if (fill !== undefined && data !== undefined) {
      valuesFrom = data.example === true ? "sample" : "given";
      const items = fillContent(section, fill, fill.part === "map" ? differentPlaces(fill, data.rows) : data.rows);
      const fields = recipe.inputs.find((candidate) => candidate.inputId === fill.inputId)?.fields ?? [];
      props = leafProps(section.slot, "unit" in items.props ? { ...items.props, unit: relabel(items.props.unit, fields, data.units) } : items.props, { initialState: state, locale });
      if (items.codes !== undefined) codesOf.set(section.sectionId, items.codes);
    } else if (data !== undefined) {
      stated = datasetFor(data);
      const drawn = rowSectionProps(section, recipe, data, stated.datasetId);
      if (drawn === undefined) {
        emptied.add(section.sectionId);
        continue;
      }
      props = drawn;
      rows = data.rows;
    } else {
      const { datasetRef: _need, ...settings } = section.props;
      props = leafProps(section.slot, { ...shown?.props, ...settings }, {
        initialState: state, locale, pictureRefs: input.pictureRefs, ...(input.imageRef === undefined ? {} : { imageRef: input.imageRef }),
      });
      rows = input.rowsBySlot[section.slot];
      const options = recipe.options.find((candidate) => candidate.sectionId === section.sectionId);
      if (options !== undefined) {
        const values = differentValues(filled.get(options.inputId)?.rows ?? [], options.field);
        // The options the tool set itself, then each different value the new data has, in the order it appears.
        props.options = [...(Array.isArray(props.options) ? props.options : []), ...values.map((value) => ({ value, label: value }))];
        codesOf.set(section.sectionId, new Map(values.map((value) => [value, value])));
      }
    }

    const validation = validateProps(entry.definition, props);
    if (!validation.ok) {
      keepsFrom(section, say.cannotShow(part));
      continue;
    }
    if (stated !== undefined) {
      const feed = (kept.graph?.feed ?? []).filter((candidate) => candidate.sectionId === section.sectionId);
      const problem = statedLeafProblem({ kind: "widget", widget: section.definitionRef.id, props, feed }, stated, props);
      if (problem !== undefined) keepsFrom(section, say.cannotShow(part));
      if (data !== undefined && chartUnitsDisagree(section.props, data.units)) keepsFrom(section, say.twoUnitsInPart(part), "one-scale");
    }
    if (primitivePropsProblems(section.definitionRef.id, props).length > 0) keepsFrom(section, say.cannotShow(part));
    const dataRefs = typeof props.datasetRef === "string" ? [props.datasetRef] : [];
    sections.push({
      sectionId: section.sectionId, slot: section.slot, definitionRef: section.definitionRef, props, dataRefs,
      ...(rows === undefined ? {} : { rows }),
      ...(shown === undefined ? {} : { statedAt: shown.statedAt }),
      ...(valuesFrom === undefined ? {} : { valuesFrom }),
      textAlternative: section.slot === "document"
        ? documentAlternative({ props, fallback: sectionText(entry.definition, section.slot, props, rows, locale) })
        : stated === undefined || XY_CHART_KIND[entry.definition.id] !== undefined
        ? sectionText(entry.definition, section.slot, props, rows, locale)
        : hostText(locale).miniApp.describeSavedRows(String(props.title || hostText(locale).miniApp.slotTitle.other), stated.rows.length),
    });
  }
  if (problems.length > 0) return { ok: false, problems: [...new Set(problems)], reasons };

  const arranged = pruneComposition(kept, emptied);
  if (arranged === undefined) return nothingLeft(say.nothingLeft);
  let graph: CompositionGraph | undefined = arranged.graph;
  if (graph !== undefined && codesOf.size > 0) {
    graph = { ...graph, on: graph.on.map((rule) => {
      const codes = codesOf.get(rule.sectionId);
      if (codes === undefined) return rule;
      const steps = rule.steps.flatMap((step) => {
        const made = linkStep(step, codes);
        if (made !== undefined) return [made];
        const from = arranged.sections.find(({ sectionId }) => sectionId === rule.sectionId) ?? { sectionId: rule.sectionId, props: {} };
        keepsFrom(from, say.tooManyValues(savedToolPartName(from)));
        return [];
      });
      return { ...rule, steps };
    }) };
  }
  if (problems.length > 0) return { ok: false, problems: [...new Set(problems)], reasons };

  const refs = new Map([...datasets].map(([inputId, dataset]) => [`input:${inputId}`, dataset.datasetId]));
  const { sections: _sections, data: _data, tableSources: _sources, ...rest } = arranged;
  const textOf = new Map(sections.map((section) => [section.sectionId, section.textAlternative]));
  return {
    ok: true,
    sections,
    datasets: [...datasets.values()],
    ...(tables === undefined ? {} : { tables }),
    // Any part of the composition may name an input, so the names are replaced everywhere and not only where known.
    composition: { ...(replaceRefs(rest, refs) as typeof rest), sections: arranged.sections, ...(graph === undefined ? {} : { graph }) },
    textAlternative: clipWithMarker(
      arranged.layout === undefined ? [...textOf.values()].join(" ") : describeLayout(arranged.layout, (sectionId) => textOf.get(sectionId) ?? ""),
      SNAPSHOT_TEXT_LIMIT,
    ),
  };
}

function differentValues(rows: readonly SavedToolRow[], field: string): string[] {
  return [...new Set(rows.flatMap((row) => textCell(row[field]) ?? []))];
}
