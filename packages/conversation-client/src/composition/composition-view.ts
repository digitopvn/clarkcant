import {
  type CompositionDataSpec,
  type CompositionDocument,
  type CompositionEdit,
  type CompositionEditContext,
  type CompositionGraph,
  type CompositionSection,
  type CompositionSourceRows,
  type DerivedTable,
  type EditSummary,
  type GraphValues,
  type PartLocale,
  type ProjectedPart,
  SKETCH_ID,
  currentDataSpec,
  currentPart,
  deriveTables,
  partText,
  projectPart,
  readCompositionDocument,
  startCompositionDocument,
  unnamedRowName,
  writeDay,
} from "@clarkcant/contracts";

import type { CompositionResponse } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import type { MessageKey } from "../i18n/messages.ts";
import type { CompositeSurfaceSection, RegionAvailability } from "../mini-app-surface.tsx";

/**
 * A composed surface's own tables, as the page reads them.
 *
 * The page works everything out with the same functions the node does (`@clarkcant/contracts`), from the rows the node
 * holds or, for a surface in the transcript, from the rows it was captured with.
 */
export interface CompositionDataView {
  spec: CompositionDataSpec;
  /** The parts as the surface was composed. The node sends the parts as they are now, which an undo here may undo. */
  parts: readonly CompositionSection[];
  /** What the node holds now: the rows, what is proposed and what can be undone. */
  document?: CompositionDocument;
  /** The rows a snapshot was captured with. */
  source?: CompositionSourceRows;
  /** Why the rows cannot be read. */
  problem?: string;
}

type SpecWithTables = { data?: CompositionDataSpec | undefined; sections: readonly CompositionResponse["spec"]["sections"][number][] } | undefined;

const opened = new WeakMap<object, CompositionDocument | null>();

/** One stored document, checked once however often it is drawn: what a person does here is kept against this object. */
function storedDocument(raw: unknown): CompositionDocument | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const held = opened.get(raw);
  if (held !== undefined) return held ?? undefined;
  const document = readCompositionDocument(raw);
  opened.set(raw, document ?? null);
  return document;
}

/** The tables of a live surface, or undefined when it has none. */
export function liveCompositionData(live: { spec: SpecWithTables; data?: { document: unknown } | { problem: string } | undefined }): CompositionDataView | undefined {
  if (live.spec?.data === undefined) return undefined;
  const base = { spec: live.spec.data, parts: live.spec.sections as readonly CompositionSection[] };
  if (live.data === undefined || "problem" in live.data) return { ...base, problem: live.data?.problem ?? "" };
  const document = storedDocument(live.data.document);
  return document === undefined ? { ...base, problem: "" } : { ...base, document };
}

/** The tables of a surface in the transcript, as they were when it was captured. */
export function capturedCompositionData(captured: { spec?: SpecWithTables; tableRows?: CompositionSourceRows | undefined }): CompositionDataView | undefined {
  if (captured.spec?.data === undefined) return undefined;
  const base = { spec: captured.spec.data, parts: captured.spec.sections as readonly CompositionSection[] };
  return captured.tableRows === undefined ? { ...base, problem: "" } : { ...base, source: captured.tableRows };
}

const startedFrom = new WeakMap<CompositionSourceRows, CompositionDocument | null>();

/** The document a view starts from. A capture never changes, so its rows are opened once however often it is drawn. */
export function openedDocument(data: CompositionDataView, inputs: GraphValues): CompositionDocument | undefined {
  if (data.document !== undefined) return data.document;
  if (data.source === undefined) return undefined;
  const held = startedFrom.get(data.source);
  if (held !== undefined) return held ?? undefined;
  const started = startCompositionDocument(data.spec, data.source, inputs);
  startedFrom.set(data.source, started.ok ? started.document : null);
  return started.ok ? started.document : undefined;
}

/** Every picture the tables or their parts name, so the page can ask for the bytes before a thumbnail is drawn. */
export function compositionPictures(data: CompositionDataView | undefined): string[] {
  if (data === undefined) return [];
  const refs = new Set<string>();
  const add = (value: unknown) => { if (typeof value === "string" && value !== "") refs.add(value); };
  for (const table of data.spec.tables) {
    const pictures = table.columns.filter((column) => column.type === "picture").map((column) => column.key);
    if (pictures.length === 0) continue;
    for (const row of data.document?.tables[table.key] ?? []) for (const key of pictures) add(row.cells[key]);
    if (data.document === undefined) for (const row of data.source?.[table.key] ?? []) for (const key of pictures) add(row[key]);
  }
  for (const part of Object.values(data.document?.parts ?? {})) {
    add(part.props.imageRef);
    if (Array.isArray(part.props.imageRefs)) for (const ref of part.props.imageRefs) add(ref);
  }
  return [...refs];
}

export interface DrawnComposition {
  /** The tables with the person's own orders and transformations in place. */
  spec: CompositionDataSpec;
  derived: DerivedTable[];
  sections: CompositeSurfaceSection[];
  availability: Record<string, RegionAvailability>;
  /** What each part that shows rows was given, and what it could not place. */
  projected: Map<string, ProjectedPart>;
}

/** The sections with their rows drawn in: a part a person changed, and every part that shows rows of the tables. */
export function drawComposition(
  given: { sections: readonly CompositeSurfaceSection[]; data: CompositionDataView; availability?: Readonly<Record<string, RegionAvailability>> | undefined },
  document: CompositionDocument,
  graph: CompositionGraph | undefined,
  values: GraphValues,
  locale: PartLocale,
): DrawnComposition {
  const spec = currentDataSpec(given.data.spec, document);
  const derived = deriveTables(spec, document.tables, values);
  const availability: Record<string, RegionAvailability> = { ...given.availability };
  const projected = new Map<string, ProjectedPart>();
  const sections = given.sections.map((section): CompositeSurfaceSection => {
    const original = given.data.parts.find((part) => part.sectionId === section.sectionId);
    const current: CompositeSurfaceSection = original === undefined ? section : currentPart(original, document);
    if (current.rowsFrom === undefined) {
      if (current.definitionRef.id === SKETCH_ID) {
        availability[current.sectionId] = "live";
        return { ...current, props: { ...current.props, ...document.sketches[current.sectionId] } };
      }
      // The node drew this part with its data. A part undone here a moment ago waits for the node to draw it again.
      if (section.definitionRef.id === current.definitionRef.id && JSON.stringify(section.dataRefs) === JSON.stringify(current.dataRefs)) return section;
      availability[current.sectionId] = "loading";
      return current;
    }
    const request = { sectionId: current.sectionId, definitionId: current.definitionRef.id, props: current.props, rows: current.rowsFrom };
    const part = projectPart(request, derived, graph, values, locale);
    projected.set(current.sectionId, part);
    // The surface's own rows are what was given and kept, not something read from a source just now.
    if (availability[current.sectionId] !== "denied") availability[current.sectionId] = "cached";
    const { rows: _rows, ...kept } = current;
    return {
      ...kept, props: part.props, ...(part.rows === undefined ? {} : { rows: part.rows }),
      textAlternative: partText(request, derived, graph, values, locale, 2000) || current.textAlternative,
    };
  });
  return { spec, derived, sections, availability, projected };
}

/** What an edit is checked against on the page. A changed part is the node's to check, so it is not given here. */
export function pageEditContext(input: {
  spec: CompositionDataSpec;
  graph: CompositionGraph | undefined;
  values: GraphValues;
  sections: readonly CompositeSurfaceSection[];
  gesture?: string | undefined;
}): CompositionEditContext {
  return {
    spec: input.spec,
    ...(input.graph === undefined ? {} : { state: input.graph.state }),
    inputs: input.values,
    sections: input.sections.map((section) => ({ sectionId: section.sectionId, definitionId: section.definitionRef.id })),
    at: new Date().toISOString(),
    by: "person",
    ...(input.gesture === undefined ? {} : { gesture: input.gesture }),
  };
}

type Say = (key: MessageKey) => string;

const STEP_KEYS: Readonly<Record<CompositionEdit["kind"], MessageKey>> = {
  set: "composition.step.set",
  move: "composition.step.move",
  place: "composition.step.place",
  add: "composition.step.add",
  remove: "composition.step.remove",
  choose: "composition.step.choose",
  transform: "composition.step.transform",
  "save-transform": "composition.step.save-transform",
  "drop-transform": "composition.step.drop-transform",
  rank: "composition.step.rank",
  part: "composition.step.part",
  sync: "composition.step.sync",
  sketch: "composition.step.sketch",
  gap: "composition.step.gap",
};

/** One step in the person's words: what was changed, by the names they know it by. */
export function describeSummary(t: Say, summary: EditSummary, spec: CompositionDataSpec, locale?: PartLocale): string {
  const table = spec.tables.find((entry) => entry.key === summary.table);
  const fields = (summary.fields ?? []).map((field) => table?.columns.find((column) => column.key === field)?.label ?? field).join(", ");
  const key = summary.kind === "rank" && summary.name === undefined ? "composition.step.unrank" : STEP_KEYS[summary.kind];
  // A step keeps a row with no name of its own under its id.
  const written = (name: string, language: PartLocale) => (name === summary.row ? unnamedRowName(name, language) : writeDay(name, language));
  return fillMessage(t(key), { name: summary.name === undefined ? table?.label ?? "" : locale === undefined ? summary.name : written(summary.name, locale), table: table?.label ?? "", fields, rows: summary.rows ?? 0 });
}
