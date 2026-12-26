import {
  ROW_ID_FIELD,
  type AppIntentLocale,
  type CompositionGraph,
  type CompositionSection,
  type GraphStep,
  type Instant,
  MAX_DETAIL_ITEMS,
  MAX_MAP_FEATURES,
  MAX_SAVED_TOOL_CELL_TEXT,
  MAX_SAVED_TOOL_FALLBACK,
  MAX_SAVED_TOOL_FIELDS,
  MAX_SAVED_TOOL_NAME,
  MAX_SAVED_TOOL_SAMPLE_ROWS,
  MAX_TABLE_ROWS,
  MAX_TIMELINE_ENTRIES,
  SAVED_TOOL_CONTENT_PARTS,
  SAVED_TOOL_SCHEMA_VERSION,
  type SavedToolCell,
  type SavedToolDraft,
  type SavedToolField,
  type SavedToolFill,
  type SavedToolInput,
  type SavedToolLeftOut,
  type SavedToolNeed,
  type SavedToolRecipe,
  type SavedToolRow,
  type SurfaceCompositionSpec,
  clipWithMarker,
  compositionInputTables,
  describeLayout,
  savedToolComponents,
  savedToolPartName,
  savedToolRecipeSchema,
} from "@clarkcant/contracts";

import { MAX_STATED_ROWS } from "../stated-data.ts";
import { withPlainNames } from "./column-names.ts";
import { pruneComposition } from "./prune.ts";
import { columnsNeeded, keptTables, tablesWith } from "./tables.ts";
import { type ContentPlace, type SavedToolText, savedToolText } from "./text.ts";
import { isBlank, profileColumn, unitLabel, unitNamed } from "./values.ts";
import { RowValues, strayRowValues, toolWords } from "./words.ts";

/**
 * A mini-app turned into a tool: the layout kept, everything it showed left behind.
 *
 * Built up rather than cleaned. Each part keeps the settings it is known to have and gets an empty place where its data
 * was; a part whose content this code cannot tell from its settings is left out and named, so nothing travels because
 * nobody thought of it. What remains is searched for values from the rows before it can be stored.
 */

export interface ToolSource {
  composition: SurfaceCompositionSpec;
  title: string;
  /** Rows by dataset reference, with the columns in the order they were stated. Absent when they are gone. */
  datasets: ReadonlyMap<string, { columns: string[]; rows: SavedToolRow[] }>;
  /**
   * The tables the person can change, by key, as they stand now. `composition.data` says what they are, after the
   * person's own changes to it. Absent when their rows are gone.
   */
  tables?: ReadonlyMap<string, SavedToolRow[]>;
  /** Rows the tables held before: what they started from and what was changed or taken out since. */
  earlierRows?: readonly SavedToolRow[];
}

export type ExtractResult =
  | { ok: true; draft: SavedToolDraft; values: RowValues; rows: ReadonlyMap<string, SavedToolRow[]>; shown: ReadonlyMap<string, ShownContent> }
  | { ok: false; code: "nothing-left" | "row-values"; where: string[] };

/** The ids a kept layout carries: it is nobody's instance until it is opened. */
const NOWHERE = "saved-tool";
/** What one part showed by itself, and since when. */
type ShownContent = Omit<NonNullable<SavedToolRecipe["kept"]>[number], "sectionId">;
const LIST_ROWS = 200;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const words = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);

interface Collected {
  input: SavedToolInput;
  rows: SavedToolRow[];
}

/** A field read off the values it had: its type, its unit, and whether the layout drew it as text. */
function fieldOf(key: string, label: string, cells: readonly SavedToolCell[], required: boolean): SavedToolField {
  const profile = profileColumn(label === key ? key : `${key} ${label}`, cells);
  const filled = cells.filter((value) => !isBlank(value));
  const all = (type: "number" | "boolean"): boolean => filled.length > 0 && filled.every((value) => typeof value === type);
  const cell = all("number") ? "number" : all("boolean") ? "boolean" : "text";
  const unit = profile.units.length === 1 ? profile.units[0] : undefined;
  // Digits kept as text with no unit are as likely a code or a phone number as an amount, so they stay text.
  const type =
    profile.type === "mixed" || profile.type === "empty" || (profile.type === "number" && cell === "text" && unit === undefined)
      ? "text"
      : profile.type;
  return { key, label: label.slice(0, 120), type, cell, ...(unit === undefined || type !== "number" ? {} : { unit }), required };
}

/**
 * Rows as an input asks for them, which is what an example is kept from. A line a card was drawn without, or a column the
 * tool does not ask for, is not in them, and text longer than an example may hold is cut short and marked.
 */
function askedFor(rows: readonly SavedToolRow[], fields: readonly SavedToolField[]): SavedToolRow[] {
  return rows.map((row) => Object.fromEntries(fields.flatMap(({ key }) => {
    if (!Object.hasOwn(row, key)) return [];
    const cell = row[key] ?? null;
    return [[key, typeof cell === "string" ? clipWithMarker(cell, MAX_SAVED_TOOL_CELL_TEXT, "…") : cell]];
  })));
}

/* ------------------------------------------------------------------ *
 * What is being collected
 * ------------------------------------------------------------------ */

class Extraction {
  readonly text: SavedToolText;
  readonly leftOut: SavedToolLeftOut[] = [];
  readonly gone = new Set<string>();
  readonly inputs: Collected[] = [];
  readonly fills: SavedToolFill[] = [];
  readonly options: SavedToolRecipe["options"] = [];
  /** What each part that carries its own content shows, by section, and how the person is asked about it. */
  readonly shown = new Map<string, ShownContent>();
  readonly contents: SavedToolDraft["contents"] = [];
  readonly needs = new Map<SavedToolNeed["kind"], string[]>();
  readonly values = new RowValues();
  readonly fieldNames = new Set<string>();
  graph: CompositionGraph | undefined;
  readonly #source: ToolSource;
  readonly #byDataset = new Map<string, Collected>();
  readonly #byTable = new Map<string, Collected>();

  constructor(source: ToolSource, locale: AppIntentLocale) {
    this.#source = source;
    this.text = savedToolText(locale);
    this.graph = source.composition.graph === undefined ? undefined : structuredClone(source.composition.graph);
  }

  nameOf(section: CompositionSection): string {
    const name = savedToolPartName(section);
    return name === section.sectionId ? this.text.dataName : name;
  }

  leave(section: CompositionSection, reason: SavedToolLeftOut["reason"]): undefined {
    this.gone.add(section.sectionId);
    this.leftOut.push({ what: this.nameOf(section), reason });
    return undefined;
  }

  /** Whether a number may start on another value: one that is counted up or down is tied to where it starts. */
  startsFree(name: string): boolean {
    return this.graph?.on.some((rule) => rule.steps.some((step) => step.op === "adjust" && (rule.sectionId === name || step.key === name || step.previous === name))) !== true;
  }

  need(kind: SavedToolNeed["kind"], section: CompositionSection): string {
    this.needs.set(kind, [...(this.needs.get(kind) ?? []), section.sectionId]);
    return `need:${kind}`;
  }

  addInput(label: string, rows: SavedToolRow[], fields: SavedToolField[], maxRows: number, many: boolean): Collected {
    const inputId = `data-${String(this.inputs.length + 1)}`;
    const taken = new Set(this.inputs.map(({ input }) => input.label));
    // Two parts often share a title. A person choosing data for each has to tell them apart.
    const base = label.slice(0, 110);
    let name = base;
    for (let count = 2; taken.has(name); count += 1) name = `${base} ${String(count)}`;
    const added: Collected = { input: { inputId, label: name, rows: many ? "many" : "one", maxRows, fields }, rows: askedFor(rows, fields) };
    this.inputs.push(added);
    this.values.add(rows);
    for (const field of fields) this.fieldNames.add(field.key);
    return added;
  }

  /** The input a stated dataset becomes. Several parts may draw the same one, and then they share its input. */
  dataset(ref: string, section: CompositionSection): Collected | undefined {
    const known = this.#byDataset.get(ref);
    if (known !== undefined) return known;
    const data = this.#source.datasets.get(ref);
    if (data === undefined || data.columns.length > MAX_SAVED_TOOL_FIELDS) return undefined;
    const used = this.#columnsUsed(ref, data);
    const labels = this.#columnLabels(ref);
    const fields = data.columns.map((key) => {
      const label = labels.get(key) ?? key;
      const field = fieldOf(key, label, data.rows.map((row) => row[key] ?? null), used.has(key));
      return label === key ? field : { ...field, knownAs: [key] };
    });
    const added = this.addInput(this.nameOf(section), data.rows, fields, MAX_STATED_ROWS, true);
    this.#byDataset.set(ref, added);
    return added;
  }

  /** Each table the person can change as an input of its own. What a column is was already said, so it is not guessed. */
  readTables(): void {
    const { composition, tables, earlierRows = [] } = this.#source;
    if (composition.data === undefined || tables === undefined) return;
    const needed = columnsNeeded(composition);
    this.values.add(earlierRows);
    for (const table of composition.data.tables) for (const name of [table.key, ...table.columns.map((column) => column.key)]) this.fieldNames.add(name);
    for (const { table, label, fields } of compositionInputTables(composition.data)) {
      const rows = tables.get(table) ?? [];
      const asked = fields.map((field) => (field.field === ROW_ID_FIELD && field.label === ROW_ID_FIELD ? { ...field, label: this.text.rowCode } : field)).flatMap((field): SavedToolField[] => {
        if (field.type === "picture" || field.type === "crop") {
          this.leftOut.push({ what: field.label, reason: "pictures" });
          return [];
        }
        const read = fieldOf(field.field, field.label, rows.map((row) => row[field.field] ?? null), field.required || needed.get(table)?.has(field.field) === true);
        const unit = field.unit === undefined ? read.unit : unitNamed(field.unit);
        const type = field.type === "number" || field.type === "boolean" || field.type === "date" ? field.type : read.type === "date" || read.type === "datetime" ? read.type : "text";
        const { unit: _unit, ...rest } = read;
        return [{
          ...rest, type, cell: field.type === "number" || field.type === "boolean" ? field.type : "text",
          ...(unit === undefined || type !== "number" ? {} : { unit }), ...(field.label === field.field ? {} : { knownAs: [field.field] }),
        }];
      });
      if (asked.length > 0) this.#byTable.set(table, this.addInput(label, rows, asked, MAX_TABLE_ROWS, true));
    }
  }

  /** The inputs a part's own rows come from, or nothing when one of its tables cannot be asked for. */
  tableRefs(section: CompositionSection): string[] | undefined {
    const refs = section.rowsFrom?.tables.map((key) => this.#byTable.get(key)?.input.inputId);
    return refs === undefined || refs.includes(undefined) ? undefined : refs.map((inputId) => `input:${String(inputId)}`);
  }

  /** What the tables are, each fed by an input instead of a dataset. One with nothing to ask for goes, with those worked out from it. */
  tables(): Pick<SurfaceCompositionSpec, "data" | "tableSources"> {
    const { data } = this.#source.composition;
    if (data === undefined) return {};
    const lost = tablesWith(data, data.tables.filter((table) => !this.#byTable.has(table.key)).map((table) => table.key));
    const kept = keptTables({ ...data, tables: data.tables.filter((table) => !lost.has(table.key)) });
    return kept.tables.length === 0 ? {} : { data: kept, tableSources: kept.tables.map(({ key }) => ({ table: key, ref: `input:${String(this.#byTable.get(key)?.input.inputId)}` })) };
  }

  #readers(ref: string): CompositionSection[] {
    return this.#source.composition.sections.filter((section) => section.dataRefs.includes(ref));
  }

  #columnLabels(ref: string): Map<string, string> {
    const labels = new Map<string, string>();
    for (const { props } of this.#readers(ref)) {
      for (const column of Array.isArray(props.columns) ? props.columns.filter(record) : []) {
        const label = words(column.label);
        if (words(column.key) !== undefined && label !== undefined) labels.set(String(column.key), label.slice(0, 120));
      }
    }
    return labels;
  }

  /**
   * The columns something other than a table heading depends on: a chart's series and its categories, a filter, a total,
   * a row's id. A table can leave a column out and still be that table; a chart without its numbers is nothing.
   */
  #columnsUsed(ref: string, data: { columns: string[]; rows: SavedToolRow[] }): Set<string> {
    const used = new Set<string>();
    const use = (value: unknown): void => {
      if (typeof value === "string") {
        if (data.columns.includes(value)) used.add(value);
      } else if (Array.isArray(value)) value.forEach(use);
      else if (record(value)) Object.values(value).forEach(use);
    };
    const { sections: _sections, layout: _layout, graph, ...rest } = this.#source.composition;
    for (const section of this.#readers(ref)) {
      const { columns: shown, title: _title, ...settings } = section.props;
      use(settings);
      if (section.slot === "table" && Array.isArray(shown) && shown.length === 1) use(shown[0]);
      if (section.slot === "trend") {
        // The names a chart reads its categories from, and the number it draws when none is named.
        use(["week", "name", "label"]);
        if (!Array.isArray(section.props.series) || section.props.series.length === 0) {
          use(data.columns.find((name) => typeof data.rows[0]?.[name] === "number"));
        }
      }
      for (const feed of graph?.feed ?? []) if (feed.sectionId === section.sectionId && (feed.op === "filter-equals" || feed.op === "filter-range")) use(feed.field);
    }
    // A part this code does not know may name a column too; asking for one too many is better than breaking it.
    use(rest);
    return used;
  }

  /* ---------------- links between parts ---------------- */

  /** The parts that keep only the rows equal to a state key, and the field each one compares. */
  filteredBy(key: string): { section: CompositionSection; field: string }[] {
    return (this.graph?.feed ?? []).flatMap((feed) => {
      if (feed.op !== "filter-equals" || feed.key !== key || feed.field === "series") return [];
      const section = this.#source.composition.sections.find((candidate) => candidate.sectionId === feed.sectionId);
      return section === undefined ? [] : [{ section, field: feed.field }];
    });
  }

  #dropRule(section: CompositionSection, event: string): undefined {
    if (this.graph !== undefined) {
      this.graph = { ...this.graph, on: this.graph.on.filter((rule) => rule.sectionId !== section.sectionId || rule.event !== event) };
    }
    this.leftOut.push({ what: this.nameOf(section), reason: "link" });
    return undefined;
  }

  /**
   * Choosing an item writes a value other parts filter by. The value is a row's, so what is kept is that the item has
   * one: a field, filled from the new data, and a step that writes whichever value the chosen item holds.
   */
  linkValues(section: CompositionSection, event: string, ids: readonly string[]): Map<string, string> | undefined {
    const { graph } = this;
    const rule = graph?.on.find((candidate) => candidate.sectionId === section.sectionId && candidate.event === event);
    if (graph === undefined || rule === undefined) return undefined;
    const writes = rule.steps.filter((step) => (step.op === "select-field" || step.op === "map-field") && step.field === "selectedId");
    const linked = writes.filter((step) => this.filteredBy(step.key).length > 0);
    const [step] = linked;
    if (step === undefined) {
      // Nothing filters by it, so a map of the old rows' ids says nothing about new ones.
      return writes.some((write) => write.op === "map-field") ? this.#dropRule(section, event) : undefined;
    }
    const clears = step.op !== "map-field" || ((step.fallback ?? "") === "" && (step.map[""] ?? "") === "");
    const codes = new Map<string, string>();
    for (const id of ids) {
      const code = step.op === "map-field" ? step.map[id] ?? step.fallback : id;
      if (typeof code === "string") codes.set(id, code);
    }
    if (linked.length > 1 || !clears || codes.size !== new Set(ids).size) return this.#dropRule(section, event);
    this.#replaceStep(step, { op: "select-field", key: step.key, field: "selectedId" });
    return codes;
  }

  /** A choice whose options are values of a column: the options go, and the column they came from is remembered. */
  linkOptions(section: CompositionSection, props: Record<string, unknown>): Record<string, unknown> {
    const options = Array.isArray(props.options) ? props.options.filter(record) : [];
    const writes = (this.graph?.on ?? [])
      .filter((rule) => rule.sectionId === section.sectionId)
      .flatMap((rule) => rule.steps.filter((step) => (step.op === "select-field" || step.op === "map-field") && step.field === "value"));
    for (const { section: target, field, step } of writes.flatMap((step) => this.filteredBy(step.key).map((found) => ({ ...found, step })))) {
      const at = this.#fieldBehind(target, field);
      if (at === undefined) continue;
      // Yes and no are the same two answers in any data, so what the tool calls them stays.
      if (at.collected.input.fields.some((entry) => entry.key === at.key && entry.type === "boolean")) continue;
      const seen = new Set(at.collected.rows.map((row) => row[at.key] ?? null).filter((value) => !isBlank(value)).map(String));
      const kept = options.filter((option) => !seen.has(String(option.value)));
      if (kept.length === options.length) continue;
      if (step.op === "map-field") {
        // An "all" option needs a map, and a map has to name the others too. Theirs say only "this option is this value".
        const own = Object.entries(step.map).filter(([from]) => !seen.has(from));
        if (Object.entries(step.map).some(([from, to]) => seen.has(from) && to !== from)) continue;
        this.#replaceStep(step, own.length === 0 ? { op: "select-field", key: step.key, field: "value" } : { ...step, map: Object.fromEntries(own) });
      }
      this.options.push({ sectionId: section.sectionId, inputId: at.collected.input.inputId, field: at.key });
      const { value: _value, ...settings } = props;
      return { ...settings, options: kept };
    }
    return props;
  }

  /** The input and field behind what a part shows under a name: a dataset's column, or an item's place. */
  #fieldBehind(section: CompositionSection, name: string): { collected: Collected; key: string } | undefined {
    const fill = this.fills.find((candidate) => candidate.sectionId === section.sectionId);
    if (fill !== undefined) {
      const collected = this.inputs.find(({ input }) => input.inputId === fill.inputId);
      const key = fill.places[name];
      return collected === undefined || key === undefined ? undefined : { collected, key };
    }
    for (const table of section.rowsFrom?.tables ?? []) {
      const collected = this.#byTable.get(table);
      if (collected?.input.fields.some((field) => field.key === name) === true) return { collected, key: name };
    }
    for (const ref of section.rowsFrom === undefined ? section.dataRefs : []) {
      const collected = this.#byDataset.get(ref);
      if (collected !== undefined) return { collected, key: name };
    }
    return undefined;
  }

  #replaceStep(old: GraphStep, step: GraphStep): void {
    if (this.graph === undefined) return;
    this.graph = { ...this.graph, on: this.graph.on.map((rule) => ({ ...rule, steps: rule.steps.map((other) => (other === old ? step : other)) })) };
  }

  /** Whether a filter compares this place of a part, which makes it a value the part cannot do without. */
  comparedIn(section: CompositionSection, place: string): boolean {
    return (this.graph?.feed ?? []).some((feed) => (feed.op === "filter-equals" || feed.op === "filter-range") && feed.sectionId === section.sectionId && feed.field === place);
  }
}

/* ------------------------------------------------------------------ *
 * Parts that hold their content in their props
 * ------------------------------------------------------------------ */

const CONTENT = new Set(["canvas.list@1", "canvas.timeline@1", "canvas.map@1", "canvas.details@1", "canvas.status@1", "canvas.progress@1"]);
/** Parts that hold settings and words only. */
const CONTROLS = new Set(["canvas.choice@1", "canvas.input@1", "canvas.search@1", "canvas.filter@1", "canvas.cta@1", "canvas.sketch@1"]);
const POSITIONS = new Set<ContentPlace>(["longitude", "latitude"]);

/** Items of a part written in its own props, as rows named by the place each value had. */
function rowsOf(items: readonly unknown[], places: readonly ContentPlace[]): SavedToolRow[] {
  return items.filter(record).map((item) => Object.fromEntries(places.map((place) => {
    const value = item[place];
    return [place, typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null];
  })));
}

interface Content {
  part: SavedToolFill["part"];
  rows: SavedToolRow[];
  places: readonly ContentPlace[];
  /** Places the part cannot be drawn without. The others are kept only when the tool used them. */
  required: readonly ContentPlace[];
  maxRows: number;
  many?: boolean;
}

function keepContent(work: Extraction, section: CompositionSection, content: Content): void {
  const { part, rows, required } = content;
  const kept = content.places.filter((place) => required.includes(place) || rows.some((row) => !isBlank(row[place])));
  const fields = kept.map((place): SavedToolField => {
    const cells = rows.map((row) => row[place] ?? null);
    const field = fieldOf(place, work.text.places[place], cells, required.includes(place) || work.comparedIn(section, place));
    if (POSITIONS.has(place) || (part === "progress" && place !== "label")) return { ...field, type: "number", cell: "number" };
    if (place === "at") return { ...field, type: rows.some((row) => String(row.at).includes("T")) ? "datetime" : "date", cell: "text" };
    return field;
  });
  const { input } = work.addInput(work.nameOf(section), rows, fields, content.maxRows, content.many !== false);
  work.fills.push({ sectionId: section.sectionId, part, inputId: input.inputId, places: Object.fromEntries(kept.map((place) => [place, place])) });
}

/** The part's settings with its content taken out, its content kept as an input. */
function contentSection(work: Extraction, section: CompositionSection): Record<string, unknown> | undefined {
  const { props } = section;
  switch (section.definitionRef.id) {
    case "canvas.list@1": {
      const { items, ...settings } = props;
      const places = ["title", "subtitle", "meta"] as const;
      keepContent(work, section, { part: "list", rows: rowsOf(Array.isArray(items) ? items : [], places), places, required: ["title"], maxRows: LIST_ROWS });
      return { ...settings, items: [] };
    }
    case "canvas.timeline@1": {
      const { entries, truncated: _truncated, timezone: _timezone, ...settings } = props;
      const list = Array.isArray(entries) ? entries.filter(record) : [];
      const codes = work.linkValues(section, "timeline.select", list.map((entry) => String(entry.id)));
      const places = ["at", "title", "description", "actor"] as const;
      const rows = rowsOf(list, places).map((row, index) => (codes === undefined ? row : { ...row, code: codes.get(String(list[index]?.id)) ?? null }));
      keepContent(work, section, {
        part: "timeline", rows, maxRows: MAX_TIMELINE_ENTRIES,
        places: codes === undefined ? places : [...places, "code"],
        required: codes === undefined ? ["at", "title"] : ["at", "title", "code"],
      });
      return { ...settings, entries: [] };
    }
    case "canvas.map@1": {
      // The saved view is a position too, and with new places the map fits those.
      const { features, view: _view, ...settings } = props;
      const all = Array.isArray(features) ? features.filter(record) : [];
      const points = all.filter((feature) => record(feature.geometry) && feature.geometry.type === "Point");
      if (points.length === 0 && all.length > 0) return work.leave(section, "shapes");
      if (points.length < all.length) work.leftOut.push({ what: work.nameOf(section), reason: "shapes" });
      const codes = work.linkValues(section, "map.select", points.map((feature) => String(feature.id)));
      const rows = points.map((feature): SavedToolRow => {
        const [longitude, latitude] = (feature.geometry as { coordinates: [number, number] }).coordinates;
        return {
          label: String(feature.label),
          description: words(feature.description) ?? null,
          longitude,
          latitude,
          ...(codes === undefined ? {} : { code: codes.get(String(feature.id)) ?? null }),
        };
      });
      const places = ["label", "description", "longitude", "latitude"] as const;
      const required = ["label", "longitude", "latitude"] as const;
      keepContent(work, section, {
        part: "map", rows, maxRows: MAX_MAP_FEATURES,
        places: codes === undefined ? places : [...places, "code"],
        required: codes === undefined ? required : [...required, "code"],
      });
      return { ...settings, features: [] };
    }
    case "canvas.details@1": {
      const { items, asOf: _asOf, ...settings } = props;
      const places = ["label", "value"] as const;
      keepContent(work, section, { part: "details", rows: rowsOf(Array.isArray(items) ? items : [], places), places, required: places, maxRows: MAX_DETAIL_ITEMS });
      return { ...settings, items: [] };
    }
    case "canvas.status@1": {
      const { label: _label, detail: _detail, asOf: _asOf, tone: _tone, ...settings } = props;
      const places = ["label", "detail"] as const;
      keepContent(work, section, { part: "status", rows: rowsOf([props], places), places, required: ["label"], maxRows: 1, many: false });
      // A colour says good or bad about the old facts. The new ones have not been judged by anyone.
      return { ...settings, tone: "neutral" };
    }
    case "canvas.progress@1": {
      if (props.steps !== undefined) return work.leave(section, "steps");
      const { label: _label, value: _value, max: _max, asOf: _asOf, ...settings } = props;
      const places = ["label", "value", "max"] as const;
      keepContent(work, section, { part: "progress", rows: rowsOf([props], places), places, required: ["value", "max"], maxRows: 1, many: false });
      return settings;
    }
    default:
      return work.leave(section, "content");
  }
}

/* ------------------------------------------------------------------ *
 * Parts that read rows
 * ------------------------------------------------------------------ */

function giveUnit(collected: Collected, key: string, unit: SavedToolField["unit"]): void {
  if (unit === undefined) return;
  collected.input = {
    ...collected.input,
    fields: collected.input.fields.map((field) => (field.key === key && field.unit === undefined && field.type === "number" ? { ...field, unit } : field)),
  };
}

/** A part over the tables the person can change. What it draws follows from them, so its own settings hold no row. */
function tableSection(work: Extraction, section: CompositionSection): Record<string, unknown> | undefined {
  if (work.tableRefs(section) === undefined) return work.leave(section, "value");
  // The saved view of a map is a place too.
  const { view: _view, ...settings } = section.props;
  return settings;
}

/** A chart or a table over stated rows, or a part over this node's own records or pictures. */
function dataSection(work: Extraction, section: CompositionSection): Record<string, unknown> | undefined {
  const { props } = section;
  if (section.slot === "image" || section.slot === "pictures") {
    const { imageRef: _imageRef, imageRefs: _imageRefs, alt: _alt, alts: _alts, ...settings } = props;
    work.need("pictures", section);
    return settings;
  }
  const [ref, ...others] = section.dataRefs;
  if (ref === undefined || others.length > 0) return work.leave(section, "content");
  if (ref.startsWith("inline:")) {
    const { month: _month, timezone: _timezone, ...settings } = props;
    return { ...settings, datasetRef: work.need(section.slot === "calendar" ? "calendar" : "tasks", section) };
  }
  const collected = work.dataset(ref, section);
  if (collected === undefined) return work.leave(section, "value");
  // A part's own unit is the unit of what it draws, when the values and headings did not say one.
  if (typeof props.unit === "string") {
    const series = props.series ?? props.y;
    const named = Array.isArray(series) ? series.filter((name): name is string => typeof name === "string") : [];
    const drawn = named.length > 0 ? named : collected.input.fields.filter((field) => field.cell === "number").slice(0, 1).map((field) => field.key);
    for (const key of drawn) giveUnit(collected, key, unitNamed(props.unit));
  }
  for (const column of Array.isArray(props.columns) ? props.columns.filter(record) : []) {
    if (record(column.format) && typeof column.format.unit === "string") giveUnit(collected, String(column.key), unitNamed(column.format.unit));
  }
  return { ...props, datasetRef: `input:${collected.input.inputId}` };
}

/** State that starts on a row's value starts empty instead, and a step that writes one is not kept. */
function dropRowValuesFromGraph(work: Extraction): void {
  const { graph } = work;
  if (graph === undefined) return;
  const isRow = (value: unknown): boolean => typeof value === "string" && !work.fieldNames.has(value) && work.values.same(value);
  const holdsRow = (step: GraphStep): boolean => {
    if (step.op === "set") return Array.isArray(step.value) ? step.value.some(isRow) : isRow(step.value);
    if (step.op === "map-field") return [...Object.keys(step.map), ...Object.values(step.map).flat(), step.fallback].some(isRow);
    return false;
  };
  let dropped = false;
  const on = graph.on.flatMap((rule) => {
    // Pictures are never carried, so a rule written in their positions has nothing to stand on.
    const steps = rule.event === "media.select" ? rule.steps.filter((step) => step.op !== "map-field") : rule.steps.filter((step) => !holdsRow(step));
    dropped ||= steps.length < rule.steps.length;
    return steps.length === 0 ? [] : [{ ...rule, steps }];
  });
  if (dropped) work.leftOut.push({ what: work.text.dataName, reason: "link" });
  const state = Object.fromEntries(Object.entries(graph.state).map(([key, declared]) => {
    if (isRow(declared.initial)) return [key, { ...declared, initial: "" }];
    if (typeof declared.initial === "number" && work.values.same(String(declared.initial)) && work.startsFree(key)) return [key, { ...declared, initial: 0 }];
    if (Array.isArray(declared.initial)) return [key, { ...declared, initial: declared.initial.filter((value) => !isRow(value)) }];
    return [key, declared];
  }));
  work.graph = { ...graph, on, state };
}

/* ------------------------------------------------------------------ *
 * Parts that carry their own content
 * ------------------------------------------------------------------ */

/** How much of what a part shows the person reads before choosing to keep it. */
const PREVIEW_LIMIT = 600;

/**
 * Code, a diff, a tree, a diagram or a document: only how it is drawn goes into the layout. What it shows is set apart,
 * and the tool keeps it only when the person asks.
 */
function ownContentSection(work: Extraction, section: CompositionSection, settings: readonly string[], madeAt: Instant): Record<string, unknown> {
  const entries = Object.entries(section.props);
  work.shown.set(section.sectionId, { statedAt: section.statedAt ?? madeAt, props: Object.fromEntries(entries.filter(([key]) => !settings.includes(key))) });
  work.contents.push({ sectionId: section.sectionId, label: work.nameOf(section), preview: clipWithMarker(section.textAlternative, PREVIEW_LIMIT) });
  return Object.fromEntries(entries.filter(([key]) => settings.includes(key)));
}

/* ------------------------------------------------------------------ *
 * The whole tool
 * ------------------------------------------------------------------ */

/** Words that describe a tool without drawing it, for a reader who cannot see it and a node that cannot. */
export function describeTool(
  recipe: Pick<SavedToolRecipe, "title" | "description" | "inputs" | "composition" | "needs">,
  locale: AppIntentLocale,
): string {
  const say = savedToolText(locale);
  const names = new Map(recipe.composition.sections.map((section) => [section.sectionId, savedToolPartName(section)]));
  const nameOf = (sectionId: string): string => {
    const name = names.get(sectionId);
    return name === undefined || name === sectionId ? "" : `${name}.`;
  };
  const shown = recipe.composition.layout === undefined
    ? recipe.composition.sections.map((section) => nameOf(section.sectionId)).filter((name) => name !== "").join(" ")
    : describeLayout(recipe.composition.layout, nameOf).replace(/\s+/gu, " ").trim();
  const fieldText = (field: SavedToolField): string =>
    say.fallback.field(field.label, say.types[field.type], field.unit === undefined ? undefined : unitLabel(field.unit), field.required);
  const lines = [
    `${recipe.title}.`,
    ...(words(recipe.description) === undefined ? [] : [String(recipe.description)]),
    ...(shown === "" ? [] : [`${say.fallback.shows} ${shown}`]),
    ...recipe.inputs.map((input) => `${say.fallback.inputs} ${input.label}: ${input.fields.map(fieldText).join(", ")}.`),
    ...(recipe.needs.length === 0 ? [] : [say.fallback.uses(recipe.needs.map((need) => say.needs[need.kind]).join(", "))]),
  ];
  return clipWithMarker(lines.join("\n"), MAX_SAVED_TOOL_FALLBACK);
}

/** Make a tool from a mini-app. Nothing is stored; the person sees the draft first. */
export function extractTool(source: ToolSource, options: { locale: AppIntentLocale; now: Instant }): ExtractResult {
  const work = new Extraction(source, options.locale);
  const { composition } = source;
  const say = work.text;
  const kept = new Map<string, Record<string, unknown>>();

  // Data first: a control's options are recognised by the rows they came from.
  work.readTables();
  for (const section of composition.sections) {
    const id = section.definitionRef.id;
    if (CONTROLS.has(id)) continue;
    const own = SAVED_TOOL_CONTENT_PARTS[section.slot];
    const props = own !== undefined ? ownContentSection(work, section, own, composition.provenance.createdAt)
      : section.rowsFrom !== undefined ? tableSection(work, section) : CONTENT.has(id) ? contentSection(work, section) : dataSection(work, section);
    if (props !== undefined) kept.set(section.sectionId, props);
  }
  for (const section of composition.sections) {
    if (!CONTROLS.has(section.definitionRef.id)) continue;
    const { period: _period, timezone: _timezone, actionId: _actionId, ...settings } = section.props;
    const props = section.definitionRef.id === "canvas.choice@1" ? work.linkOptions(section, settings) : settings;
    if (typeof props.value === "string" && work.values.same(props.value)) delete props.value;
    // An amount of the first rows typed into a box is theirs too. A box that is counted up or down needs its start.
    else if (typeof props.value === "number" && work.values.same(String(props.value)) && work.startsFree(section.sectionId)) {
      delete props.value;
      work.leftOut.push({ what: work.nameOf(section), reason: "value" });
    }
    kept.set(section.sectionId, props);
  }
  dropRowValuesFromGraph(work);

  const needOf = new Map([...work.needs].flatMap(([kind, ids]) => ids.map((id) => [id, `need:${kind}`] as const)));
  const emptied = (section: CompositionSection): CompositionSection => {
    const props = kept.get(section.sectionId) ?? {};
    const ref = typeof props.datasetRef === "string" ? props.datasetRef : needOf.get(section.sectionId);
    return {
      sectionId: section.sectionId,
      slot: section.slot,
      definitionRef: { ...section.definitionRef },
      props,
      ...(section.rowsFrom === undefined ? {} : { rowsFrom: section.rowsFrom }),
      dataRefs: work.tableRefs(section) ?? (ref === undefined ? [] : [ref]),
      textAlternative: savedToolPartName({ sectionId: section.sectionId, props }),
    };
  };
  const { provenance: _provenance, graph: _graph, data: _data, tableSources: _sources, sections, ...rest } = structuredClone(composition);
  let layout = pruneComposition({
    ...rest,
    ...work.tables(),
    compositionId: NOWHERE,
    instanceId: NOWHERE,
    catalogDigest: NOWHERE,
    sections: sections.map((section) => (work.gone.has(section.sectionId) ? section : emptied(section))),
    initialState: { period: rest.initialState.period, timezone: "UTC" },
    actions: [],
    provenance: {
      createdAt: options.now,
      selector: { mode: "explicit", policyVersion: "1" },
      sourceRevisions: [],
      templateId: rest.templateId,
      templateVersion: rest.templateVersion,
    },
    ...(work.graph === undefined ? {} : { graph: work.graph }),
  }, work.gone);
  const nothingLeft = (): ExtractResult => ({ ok: false, code: "nothing-left", where: work.leftOut.map((item) => item.what) });
  if (layout === undefined) return nothingLeft();
  layout = withPlainNames(layout);

  const build = (spec: SurfaceCompositionSpec): SavedToolRecipe => {
    const present = new Set(spec.sections.map((section) => section.sectionId));
    const fills = work.fills.filter((fill) => present.has(fill.sectionId));
    const read = new Set([...spec.sections.flatMap((section) => section.dataRefs), ...fills.map((fill) => `input:${fill.inputId}`), ...(spec.tableSources ?? []).map((source) => source.ref)]);
    const inputs = work.inputs.map(({ input }) => input).filter((input) => read.has(`input:${input.inputId}`));
    const title = words(source.title) ?? say.defaultName;
    const recipe: SavedToolRecipe = {
      schemaVersion: SAVED_TOOL_SCHEMA_VERSION,
      name: title.slice(0, MAX_SAVED_TOOL_NAME),
      title: title.slice(0, 200),
      inputs,
      composition: spec,
      fills,
      options: work.options.filter((choice) => present.has(choice.sectionId) && read.has(`input:${choice.inputId}`)),
      components: savedToolComponents(spec),
      actions: composition.actions.filter((action) => present.has(action.sectionId)).map((action) => ({
        sectionId: action.sectionId,
        label: action.label,
        kind: action.kind,
        effectCategory: action.effectCategory,
        // The host makes its own view controls again. Anything else would need a binding the tool does not have.
        returns: action.kind === "view",
      })),
      needs: [...work.needs]
        .map(([kind, ids]) => ({ needId: kind, kind, sectionIds: ids.filter((id) => present.has(id)) }))
        .filter((need) => need.sectionIds.length > 0),
      provenance: { createdAt: options.now, from: "mini-app", templateId: composition.templateId, templateVersion: composition.templateVersion },
      textFallback: title,
    };
    return { ...recipe, textFallback: describeTool(recipe, options.locale) };
  };

  // A setting that repeats a row cannot be edited like a word, so the part that has one stays behind. Each pass takes at
  // least one part out, so this ends.
  let recipe = build(layout);
  for (;;) {
    const stray = strayRowValues(recipe, work.values, work.fieldNames);
    if (stray.length === 0) break;
    const holders = layout.sections.filter((section) => stray.some((where) => where.startsWith(`${section.sectionId} › `)));
    // Not in any part: in the layout's own wiring, or in something this code does not know. It cannot be taken out safely.
    if (holders.length === 0) return { ok: false, code: "row-values", where: stray };
    for (const section of holders) work.leave(section, "value");
    layout = pruneComposition(layout, new Set(holders.map((section) => section.sectionId)));
    if (layout === undefined) return nothingLeft();
    recipe = build(layout);
  }

  const parsed = savedToolRecipeSchema.safeParse(recipe);
  if (!parsed.success) return { ok: false, code: "nothing-left", where: parsed.error.issues.slice(0, 5).map((issue) => issue.path.map(String).join(".")) };
  const rows = new Map(work.inputs.map((collected) => [collected.input.inputId, collected.rows]));
  const present = new Set(parsed.data.composition.sections.map((section) => section.sectionId));
  return {
    ok: true,
    values: work.values,
    rows,
    shown: work.shown,
    draft: {
      recipe: parsed.data,
      words: toolWords(parsed.data, work.values),
      leftOut: work.leftOut,
      contents: work.contents.filter((part) => present.has(part.sectionId)),
      samples: parsed.data.inputs.map((input) => {
        const all = rows.get(input.inputId) ?? [];
        return {
          inputId: input.inputId,
          label: input.label,
          columns: input.fields.map((field) => field.label),
          rowCount: all.length,
          rows: all.slice(0, MAX_SAVED_TOOL_SAMPLE_ROWS).map((row) => input.fields.map((field) => String(row[field.key] ?? ""))),
        };
      }),
    },
  };
}
