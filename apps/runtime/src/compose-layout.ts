import { isDeepStrictEqual } from "node:util";

import {
  type AppIntentLocale,
  type CompiledSection,
  type CompositionGraph,
  type CompositionSlot,
  type LayoutContainerKind,
  type LayoutNode,
  type PartRows,
  type WidgetDefinition,
  LAYOUT_CONTAINER_KINDS,
  MAX_COMPOSITION_SECTIONS,
  MAX_GRID_COLUMNS,
  MAX_LAYOUT_CHILDREN,
  MAX_LAYOUT_DEPTH,
  MAX_LAYOUT_NODES,
  MAX_GRAPH_FEEDS,
  MAX_GRAPH_RULES,
  SECTION_TEXT_LIMIT,
  SNAPSHOT_TEXT_LIMIT,
  ROW_PARTS,
  XY_CHART_KIND,
  chartRowsProblems,
  checkCompositionGraph,
  checkLayout,
  clipWithMarker,
  deriveTables,
  describeLayout,
  diagramPropsFromInput,
  diagramText,
  graphSections,
  mapText,
  markHiddenCharacters,
  normalizeTableColumns,
  partRowsProblems,
  partText,
  projectPart,
  readArtifactViewer,
  readDiagram,
  readMap,
  readStatusCard,
  readTimeline,
  readTree,
  readXyChart,
  artifactViewerText,
  startCompositionDocument,
  statusCardText,
  timelineText,
  treeText,
  xyChartData,
  xyChartProblems,
  xyChartText,
} from "@clarkcant/contracts";
import { ARTIFACT_VIEWER_KIND, STATUS_CARD_KIND, primitivePropsProblems } from "@clarkcant/data-canvas";
import { type CatalogRegistry, definitionDigest, validateProps } from "@clarkcant/widget-host";

import {
  type ComposeDeps,
  type ComposeInput,
  type ComposeOutcome,
  type CompileInput,
  type PersistRequest,
  composeLocale,
  dataDepsOf,
  describeSection,
  findTemplate,
  fixedRegionProps,
  leafProps,
  persistComposition,
  replayComposition,
  rowsBySlotOf,
} from "./compose-mini-app.ts";
import { type CompiledTables, readPartRows, readTables } from "./compose-tables.ts";
import { givenIn } from "./given-values.ts";
import { readDocumentProps } from "./held-sources.ts";
import { hostText } from "./host-text.ts";
import { MAX_COMPOSED_PICTURES, publishMiniAppData } from "./mini-app-data.ts";
import type { StatedDataset, StatedLayoutDataset } from "./stated-data.ts";
import { unworkableControls } from "./unworkable-controls.ts";

/**
 * Composing a surface from a layout tree a model proposed.
 *
 * A template is a recipe with fixed regions. A tree says where each region goes: a grid of three, a
 * card holding a filter above a table, two tabs. The model proposes the tree through the same
 * `show_view` it uses for everything else; the host turns each leaf into an ordinary section — the
 * widget looked up in the catalog, its props built with the host's own keys on top and validated,
 * its definition digest pinned, its rows read from the node — and stores the tree beside the sections
 * as nothing but arrangement.
 *
 * Nothing is trimmed to fit. A tree that is too deep, too large, names a widget this node does not
 * hold, or asks for a region the node has nothing to put in is refused with the reason, before
 * anything is written, so the model can say so or propose something else in the same turn.
 */

export const LAYOUT_TEMPLATE_ID = "layout";
export const LAYOUT_TEMPLATE_VERSION = "1";

/** What a model writes for one node. A leaf names a catalog widget; containers nest. */
export type ProposedLayoutNode =
  | { kind: "widget"; widget: string; props: Record<string, unknown>; label?: string; pictureAlts?: string[]; rows?: PartRows; on?: unknown[]; feed?: unknown[] }
  | { kind: "divider" }
  | { kind: LayoutContainerKind; label?: string; columns?: number; open?: boolean; children: ProposedLayoutNode[] };

/**
 * The widget families a leaf may be drawn from, and the region each one reads.
 *
 * The region is what decides where a section's rows come from, so a family is listed here only when
 * the node has a real source for it. Media is not a family here: of its widgets, only an imported image, a gallery or
 * carousel of the person's imported pictures and a document this conversation holds are placed (see `slotFor`).
 */
export const SLOT_BY_FAMILY: Readonly<Record<string, CompositionSlot>> = {
  metrics: "metrics",
  filter: "filter",
  trend: "trend",
  tables: "table",
  calendar: "calendar",
  cta: "cta",
  // A search box narrows the tables of the surface it sits in, on the page; a list shows the items the model wrote.
  search: "search",
  list: "list",
  // A status, progress or details card shows what the model wrote in its props; it reads nothing from the node.
  status: "status",
  // A timeline's entries and a map's features also come from their props.
  timeline: "timeline",
  map: "map",
  // These draw rows of the surface's own tables, or keep what was sketched beside them.
  track: "track",
  picks: "picks",
  sketch: "sketch",
};

/** The media widgets the node has a source for: the newest imported image, or the person's imported pictures as a set. */
const PICTURE_SLOT_BY_DEFINITION: Readonly<Record<string, CompositionSlot>> = {
  "canvas.image@1": "image",
  "canvas.gallery@1": "pictures",
  "canvas.carousel@1": "pictures",
};

/**
 * Widgets placed by their own definition rather than by family: what each shows is written in its props, stated in this
 * call, or read from a file of this conversation, and is checked as its own `show_view` checks it. None acts through a
 * binding here: a selection stays on the page unless the surface's graph reads it.
 */
const SLOT_BY_DEFINITION: Readonly<Record<string, CompositionSlot>> = {
  "canvas.area@1": "area",
  "canvas.scatter@1": "scatter",
  "canvas.code@1": "code",
  "canvas.diff@1": "diff",
  "canvas.tree@1": "tree",
  "canvas.diagram@1": "diagram",
  "canvas.document@1": "document",
};

/** How many pictures a gallery or carousel holds, from its own props schema. */
export function pictureLimit(definition: { propsSchema?: unknown }): number {
  const schema = definition.propsSchema as { properties?: { imageRefs?: { maxItems?: unknown } } } | undefined;
  const max = schema?.properties?.imageRefs?.maxItems;
  return typeof max === "number" && Number.isInteger(max) && max > 0 ? max : 1;
}

/** Choose from this person's entire published set. Only the default newest-first set may be truncated. */
function picturesForLeaf(
  pictures: NonNullable<CompileInput["pictureRefs"]>,
  alts: string[] | undefined,
  limit: number,
  where: string,
  problems: string[],
): CompileInput["pictureRefs"] {
  if (pictures.length === 0) {
    problems.push(`${where} asks for pictures, and there is no imported image on this node to show`);
    return undefined;
  }
  if (alts === undefined) return pictures.slice(0, limit);
  if (alts.length > limit) {
    problems.push(`${where} pictureAlts exceeds this widget's limit of ${String(limit)} pictures`);
    return undefined;
  }
  if (new Set(alts).size !== alts.length) {
    problems.push(`${where} pictureAlts must not repeat a description`);
    return undefined;
  }
  const selected = [];
  for (const [index, alt] of alts.entries()) {
    const matches = pictures.filter((picture) => picture.altText === alt);
    if (matches.length !== 1) {
      const reason = matches.length === 0 ? "does not match a recent import" : "is ambiguous among recent imports";
      problems.push(`${where} pictureAlts[${String(index)}] ${reason}. Use an exact, unique description`);
      return undefined;
    }
    selected.push(...matches);
  }
  return selected;
}

/** The widgets a layout leaf may name, for the model's instructions and for a refusal that lists them. */
export function layoutLeafWidgets(registry: CatalogRegistry): string[] {
  return registry
    .entries()
    .filter(
      (entry) =>
        SLOT_BY_FAMILY[entry.family] !== undefined ||
        entry.family === "choice" ||
        entry.family === "input" ||
        SLOT_BY_DEFINITION[entry.definition.id] !== undefined ||
        PICTURE_SLOT_BY_DEFINITION[entry.definition.id] !== undefined,
    )
    .map((entry) => entry.definition.id)
    .sort();
}

/* ------------------------------------------------------------------ *
 * Reading the proposal
 * ------------------------------------------------------------------ */

/**
 * Depth and node count of something that has not been read yet.
 *
 * Measured before anything else so a hostile tree costs no more to refuse than a small one: the walk
 * stops as soon as a bound is crossed.
 */
function measureProposal(value: unknown): { depth: number; nodes: number } {
  let nodes = 0;
  let depth = 0;
  const walk = (current: unknown, level: number): void => {
    nodes += 1;
    depth = Math.max(depth, level);
    if (nodes > MAX_LAYOUT_NODES || level > MAX_LAYOUT_DEPTH) return;
    if (typeof current !== "object" || current === null) return;
    const children = (current as { children?: unknown }).children;
    if (Array.isArray(children)) for (const child of children) walk(child, level + 1);
  };
  walk(value, 1);
  return { depth, nodes };
}

function readLabel(value: unknown, where: string, problems: string[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "" || value.trim().length > 120) {
    problems.push(`${where} has a label that is not 1 to 120 characters of text`);
    return undefined;
  }
  return value.trim();
}

/**
 * A leaf's `on` or `feed`: a short list of objects. Only the envelope is read here; what each entry may say is the
 * graph's to check, once the leaf has a section id to attach it to.
 */
function readWiring(value: unknown, name: "on" | "feed", max: number, where: string, problems: string[]): unknown[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    problems.push(`${where} has ${name} that is not a list of 1 to ${String(max)} entries`);
    return undefined;
  }
  if (value.some((entry) => typeof entry !== "object" || entry === null || Array.isArray(entry))) {
    problems.push(`${where} has ${name} entries that are not objects`);
    return undefined;
  }
  return value;
}

const NODE_KEYS: Readonly<Record<string, readonly string[]>> = {
  widget: ["kind", "widget", "props", "label", "pictureAlts", "rows", "on", "feed"],
  divider: ["kind"],
  container: ["kind", "label", "columns", "open", "children"],
};

/** Read one proposed node, collecting every problem rather than stopping at the first. */
function readNode(value: unknown, where: string, problems: string[]): ProposedLayoutNode | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    problems.push(`${where} is not a layout node`);
    return undefined;
  }
  const node = value as Record<string, unknown>;
  const kind = node.kind;
  const isContainer = typeof kind === "string" && (LAYOUT_CONTAINER_KINDS as readonly string[]).includes(kind);
  if (kind !== "widget" && kind !== "divider" && !isContainer) {
    problems.push(
      `${where} has kind ${JSON.stringify(kind)}; a node is a widget, a divider or one of ${LAYOUT_CONTAINER_KINDS.join(", ")}`,
    );
    return undefined;
  }
  const allowed = NODE_KEYS[isContainer ? "container" : String(kind)] ?? [];
  const extra = Object.keys(node).filter((key) => !allowed.includes(key));
  // A key the node does not have is refused rather than dropped: it is the one way a layout could
  // try to carry something other than arrangement.
  if (extra.length > 0) problems.push(`${where} (${String(kind)}) has fields a ${String(kind)} does not have: ${extra.join(", ")}`);

  if (kind === "divider") return { kind: "divider" };

  const label = readLabel(node.label, where, problems);
  if (kind === "widget") {
    if (typeof node.widget !== "string" || node.widget.trim() === "") {
      problems.push(`${where} is a widget that does not name one`);
      return undefined;
    }
    if (node.props !== undefined && (typeof node.props !== "object" || node.props === null || Array.isArray(node.props))) {
      problems.push(`${where} has props that are not an object`);
      return undefined;
    }
    const pictureAlts = node.pictureAlts;
    if (pictureAlts !== undefined) {
      if (PICTURE_SLOT_BY_DEFINITION[node.widget.trim()] !== "pictures") {
        problems.push(`${where} allows pictureAlts only on a gallery or carousel`);
        return undefined;
      }
      if (
        !Array.isArray(pictureAlts) || pictureAlts.length === 0 || pictureAlts.length > MAX_COMPOSED_PICTURES ||
        pictureAlts.some((alt) => typeof alt !== "string" || alt.trim() === "")
      ) {
        problems.push(`${where} pictureAlts must list 1 to ${String(MAX_COMPOSED_PICTURES)} nonblank descriptions`);
        return undefined;
      }
    }
    const rows = node.rows === undefined ? undefined : readPartRows(node.rows);
    if (rows?.ok === false) {
      problems.push(`${where}: ${rows.problem}`);
      return undefined;
    }
    const on = readWiring(node.on, "on", MAX_GRAPH_RULES, where, problems);
    const feed = readWiring(node.feed, "feed", MAX_GRAPH_FEEDS, where, problems);
    return {
      kind: "widget",
      widget: node.widget.trim(),
      props: (node.props ?? {}) as Record<string, unknown>,
      ...(pictureAlts === undefined ? {} : { pictureAlts }),
      ...(label === undefined ? {} : { label }),
      ...(rows === undefined ? {} : { rows: rows.rows }),
      ...(on === undefined ? {} : { on }),
      ...(feed === undefined ? {} : { feed }),
    };
  }

  const containerKind = kind as LayoutContainerKind;
  const children = node.children;
  if (!Array.isArray(children) || children.length === 0) {
    problems.push(`${where} (${containerKind}) has no children`);
    return undefined;
  }
  if (children.length > MAX_LAYOUT_CHILDREN) {
    problems.push(`${where} (${containerKind}) has ${String(children.length)} children; at most ${String(MAX_LAYOUT_CHILDREN)} are allowed`);
    return undefined;
  }
  const columns = node.columns;
  if (columns !== undefined && (typeof columns !== "number" || !Number.isInteger(columns) || columns < 1 || columns > MAX_GRID_COLUMNS)) {
    problems.push(`${where} (${containerKind}) has columns ${JSON.stringify(columns)}; a grid has 1 to ${String(MAX_GRID_COLUMNS)}`);
  }
  if (node.open !== undefined && typeof node.open !== "boolean") problems.push(`${where} (${containerKind}) has open that is not true or false`);

  const read = children.map((child, index) => readNode(child, `${where}.${String(index + 1)}`, problems));
  if (read.some((child) => child === undefined)) return undefined;
  return {
    kind: containerKind,
    ...(label === undefined ? {} : { label }),
    ...(typeof columns === "number" ? { columns } : {}),
    ...(typeof node.open === "boolean" ? { open: node.open } : {}),
    children: read as ProposedLayoutNode[],
  };
}

/* ------------------------------------------------------------------ *
 * The pure compiler
 * ------------------------------------------------------------------ */

export interface CompileLayoutInput {
  /** The tree as the model wrote it. Nothing about it is trusted. */
  proposal: unknown;
  registry: CatalogRegistry;
  rowsBySlot: Partial<Record<CompositionSlot, Record<string, unknown>[]>>;
  /** Only the names validated in this request, with the opaque ids the host reserved for them. */
  statedDatasets?: ReadonlyMap<string, StatedLayoutDataset>;
  initialState: CompileInput["initialState"];
  imageRef?: { imageId: string; altText: string };
  /** The person's imported pictures, newest first, for a gallery or carousel leaf. */
  pictureRefs?: { imageId: string; altText: string }[];
  /** The state the model declared for the surface, as it wrote it: `{ key: { type, initial } }`. Checked with the graph. */
  state?: unknown;
  /** The surface's own tables, already read and checked (`compose-tables.ts`). */
  tables?: CompiledTables;
  /**
   * Reads the file a document part names, for this conversation; throws with the reason. Absent where a part is changed
   * or a saved tool is filled, which read no file.
   */
  documentOf?: (props: Record<string, unknown>) => { props: Record<string, unknown>; fallback: string };
  /** The reader's interface language, for the titles, labels and text alternatives the host writes; Vietnamese when absent. */
  locale?: AppIntentLocale;
}

export type CompileLayoutResult =
  | { ok: true; sections: CompiledSection[]; layout: LayoutNode; textAlternative: string; graph?: CompositionGraph }
  | { ok: false; problems: string[] };

/**
 * Turn a proposed tree into validated sections and the arrangement that places them.
 *
 * Pure, like the template compiler, and held to the same checks per leaf: the widget must be in the
 * catalog, its props are built by the same function and pass the same validator, and its digest is
 * the one the catalog holds now. What the tree adds is only where each section goes.
 */
export function compileLayout(input: CompileLayoutInput): CompileLayoutResult {
  const { depth, nodes } = measureProposal(input.proposal);
  if (depth > MAX_LAYOUT_DEPTH || nodes > MAX_LAYOUT_NODES) {
    const problems: string[] = [];
    if (depth > MAX_LAYOUT_DEPTH) problems.push(`the layout is more than ${String(MAX_LAYOUT_DEPTH)} levels deep`);
    if (nodes > MAX_LAYOUT_NODES) problems.push(`the layout has more than ${String(MAX_LAYOUT_NODES)} nodes`);
    return { ok: false, problems };
  }

  const problems: string[] = [];
  const proposal = readNode(input.proposal, "layout", problems);
  if (proposal === undefined || problems.length > 0) return { ok: false, problems };

  const sections: CompiledSection[] = [];
  const countBySlot = new Map<CompositionSlot, number>();
  // What each leaf wired, with the section id the host gave it attached; the leaf never names one itself.
  const on: unknown[] = [];
  const feed: unknown[] = [];
  const place = (node: ProposedLayoutNode, where: string): LayoutNode | undefined => {
    if (node.kind === "divider") return { kind: "divider" };
    if (node.kind !== "widget") {
      const children = node.children.map((child, index) => place(child, `${where}.${String(index + 1)}`));
      if (children.some((child) => child === undefined)) return undefined;
      return {
        kind: node.kind,
        ...(node.label === undefined ? {} : { label: node.label }),
        ...(node.columns === undefined ? {} : { columns: node.columns }),
        ...(node.open === undefined ? {} : { open: node.open }),
        children: children as LayoutNode[],
      };
    }

    const leaf = compileLeaf(input, node, node.on !== undefined, where, problems);
    if (leaf === undefined) return undefined;
    const count = (countBySlot.get(leaf.slot) ?? 0) + 1;
    countBySlot.set(leaf.slot, count);
    const sectionId = `${leaf.slot}-${String(count)}`;
    for (const rule of node.on ?? []) on.push({ ...(rule as Record<string, unknown>), sectionId });
    for (const entry of node.feed ?? []) feed.push({ ...(entry as Record<string, unknown>), sectionId });
    sections.push({ sectionId, ...leaf });
    return { kind: "widget", sectionId, ...(node.label === undefined ? {} : { label: node.label }) };
  };

  const layout = place(proposal, "layout");
  if (layout === undefined || problems.length > 0) return { ok: false, problems };
  for (const dataset of input.statedDatasets?.values() ?? []) {
    if (!sections.some((section) => section.dataRefs.includes(dataset.datasetId)) && input.tables?.sources.some((source) => source.ref === dataset.datasetId) !== true) {
      problems.push(`data.${dataset.name} is unused. Name it in a table or chart leaf's props.datasetRef or remove it`);
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  if (sections.length === 0) return { ok: false, problems: ["the layout places no widget"] };
  if (sections.length > MAX_COMPOSITION_SECTIONS) {
    return { ok: false, problems: [`the layout places ${String(sections.length)} widgets; at most ${String(MAX_COMPOSITION_SECTIONS)} are allowed`] };
  }

  const structural = checkLayout(layout, new Set(sections.map((section) => section.sectionId)));
  if (structural.length > 0) return { ok: false, problems: structural };

  if (input.tables !== undefined && !sections.some((section) => section.rowsFrom !== undefined)) {
    return { ok: false, problems: [`no part shows the tables; give a leaf "rows" naming one. The parts that show rows are ${Object.keys(ROW_PARTS).join(", ")}`] };
  }

  const graph = graphOf(input.state, on, feed, sections, input.tables);
  if (!graph.ok) return { ok: false, problems: graph.problems };

  const textOf = new Map(sections.map((section) => [section.sectionId, section.textAlternative]));
  return {
    ok: true,
    sections,
    layout,
    // Twelve sections of up to 2000 characters each can say more than a snapshot keeps; past that the text says so.
    textAlternative: clipWithMarker(describeLayout(layout, (sectionId) => textOf.get(sectionId) ?? ""), SNAPSHOT_TEXT_LIMIT),
    ...(graph.graph === undefined ? {} : { graph: graph.graph }),
  };
}

/** One leaf, checked and filled, before it has a name on the surface. */
export type CompiledLeaf = Omit<CompiledSection, "sectionId">;

/**
 * Check one leaf against the catalog and give it its props, its rows and its words.
 *
 * The same function places a leaf in a new tree and replaces one part of a surface somebody is already using, so a part
 * changed later is held to exactly what it would have been held to at the start.
 */
export function compileLeaf(
  input: CompileLayoutInput,
  node: Extract<ProposedLayoutNode, { kind: "widget" }>,
  wired: boolean,
  where: string,
  problems: string[],
): CompiledLeaf | undefined {
  const entry = input.registry.get(node.widget);
  if (entry === undefined) {
    problems.push(`${where} names "${node.widget}", which is not a widget this node's catalog holds`);
    return undefined;
  }
  const slot = slotFor(entry.definition.id, entry.family, wired, where, problems);
  if (slot === undefined) return undefined;
  if (node.rows !== undefined) return rowsLeaf(input, node, node.rows, entry.definition, slot, where, problems);
  if (slot === "track" || slot === "picks") {
    problems.push(`${where} (${node.widget}) shows rows of the surface's own tables; give it "rows" naming one, and the layout "tables"`);
    return undefined;
  }
  if (slot === "sketch" && input.tables === undefined) {
    problems.push(`${where} (${node.widget}) keeps what is drawn with the surface's tables; give the layout "tables"`);
    return undefined;
  }
  if (slot === "image" && input.imageRef === undefined) {
    problems.push(`${where} asks for an image, and there is no imported image on this node to show`);
    return undefined;
  }
  // Resolve pictures once so the props, stored rows and text describe exactly the same ordered set.
  let pictures: CompileInput["pictureRefs"];
  if (slot === "pictures") {
    pictures = picturesForLeaf(input.pictureRefs ?? [], node.pictureAlts, pictureLimit(entry.definition), where, problems);
    if (pictures === undefined) return undefined;
  }
  // A diagram written as Mermaid is read into nodes and edges, as its own view reads it; a document is read from the file
  // it names.
  let proposed = node.props;
  let document: string | undefined;
  if (slot === "diagram") {
    const read = diagramPropsFromInput(node.props);
    if (!read.ok) {
      problems.push(`${where} (${entry.definition.id}) cannot be placed: ${read.problems.join("; ")}`);
      return undefined;
    }
    proposed = read.props as Record<string, unknown>;
  }
  if (slot === "document") {
    if (input.documentOf === undefined) {
      problems.push(`${where} (${entry.definition.id}) reads a file of this conversation; place it in a new view`);
      return undefined;
    }
    try {
      const read = input.documentOf(node.props);
      proposed = read.props;
      document = documentAlternative(read);
    } catch (error) {
      problems.push(`${where}: ${error instanceof Error ? error.message : "the document could not be read"}`);
      return undefined;
    }
  }
  // The recipe's defaults for a region, so a leaf that asks for metrics without a title gets the same one the
  // overview gives it, and a save button its label and description.
  const recipe = findTemplate("overview");
  const requested = { ...fixedRegionProps(recipe, slot, input.locale), ...proposed };
  // An area or scatter chart names its fields, so it draws only rows this call stated.
  const namesFields = XY_CHART_KIND[entry.definition.id] !== undefined;
  const readsRows = slot === "table" || slot === "trend" || namesFields;
  const name = node.props.datasetRef;
  const stated = typeof name === "string" ? input.statedDatasets?.get(name) : undefined;
  const hasStatedData = (input.statedDatasets?.size ?? 0) > 0;
  if (readsRows && (namesFields || name !== undefined || hasStatedData) && stated === undefined) {
    problems.push(`${where} (${node.widget}) needs props.datasetRef naming a dataset in this call's top-level data`);
    return undefined;
  }
  if (!readsRows && name !== undefined) {
    problems.push(`${where} (${node.widget}) cannot use stated data. Remove props.datasetRef or use a table, bar, line, donut, area or scatter leaf`);
    return undefined;
  }
  const props: Record<string, unknown> = stated === undefined
    ? leafProps(slot, requested, pictures === undefined ? input : { ...input, pictureRefs: pictures })
    : {
        ...(slot === "table" ? { columns: stated.columns } : {}),
        ...requested,
        datasetRef: stated.datasetId,
      };
  // Held to the whole schema — ranges, enums and item shapes — the same check every stored instance passes.
  const validation = validateProps(entry.definition, props);
  if (!validation.ok) {
    problems.push(`${where} (${entry.definition.id}) has props that do not fit its schema: ${validation.problems.join(", ")}`);
    return undefined;
  }
  if (stated !== undefined) {
    const problem = statedLeafProblem(node, stated, props);
    if (problem !== undefined) {
      problems.push(`${where} (${node.widget}) with data.${stated.name}: ${problem}`);
      return undefined;
    }
  }
  const meaning = primitivePropsProblems(entry.definition.id, props);
  if (meaning.length > 0) {
    problems.push(`${where} (${entry.definition.id}) cannot be placed: ${meaning.join("; ")}`);
    return undefined;
  }
  // A leaf binds no action, so a list inside a layout offers no item button: one would press nothing.
  if (slot === "list" && props.itemActionLabel !== undefined) {
    problems.push(`${where} (${entry.definition.id}) has an item action; a list whose items act is placed with its own show_view`);
    return undefined;
  }

  const rows = stated?.rows ?? pictures ?? input.rowsBySlot[slot];
  return {
    slot,
    definitionRef: { id: entry.definition.id, version: entry.definition.version, digest: definitionDigest(entry.definition) },
    props,
    dataRefs: props.datasetRef === undefined ? [] : [String(props.datasetRef)],
    ...(rows === undefined ? {} : { rows }),
    textAlternative: document ?? (stated === undefined || namesFields
      ? sectionText(entry.definition, slot, props, rows, input.locale)
      : hostText(input.locale).miniApp.describeSavedRows(String(props.title || hostText(input.locale).miniApp.slotTitle.other), stated.rows.length)),
  };
}

/** What a document part says to a reader who cannot see it: what it is, then as much of its text as a part keeps. */
export function documentAlternative(read: { props: Record<string, unknown>; fallback: string }): string {
  const pages = Array.isArray(read.props.pages) ? read.props.pages.filter((page): page is string => typeof page === "string") : [];
  const text = markHiddenCharacters(pages.join("\n")).text.trim();
  return clipWithMarker(text === "" ? read.fallback : `${read.fallback}\n${text}`, SECTION_TEXT_LIMIT);
}

function tableRefs(rows: PartRows, sources: CompiledTables["sources"]): string[] {
  return rows.tables.flatMap((table) => sources.find((source) => source.table === table)?.ref ?? []);
}

/** A leaf that shows the surface's own rows: what it draws follows from them, so it is given no data of its own. */
function rowsLeaf(
  input: CompileLayoutInput,
  node: Extract<ProposedLayoutNode, { kind: "widget" }>,
  rowsFrom: PartRows,
  definition: WidgetDefinition,
  slot: CompositionSlot,
  where: string,
  problems: string[],
): CompiledLeaf | undefined {
  if (input.tables === undefined) {
    problems.push(`${where} (${node.widget}) shows rows, and the layout has no "tables"`);
    return undefined;
  }
  const { data, rows, sources, current } = input.tables;
  const refused = [...partRowsProblems(data, definition.id, rowsFrom, node.props), ...chartRowsProblems(data, definition.id, rowsFrom)];
  if (refused.length > 0) {
    problems.push(...refused.map((problem) => `${where}: ${problem}`));
    return undefined;
  }
  const opened = current === undefined ? startCompositionDocument(data, rows) : { ok: true as const, document: { tables: current } };
  if (!opened.ok) {
    problems.push(...opened.problems);
    return undefined;
  }
  const locale = input.locale ?? "vi";
  const part = { sectionId: "", definitionId: definition.id, props: node.props, rows: rowsFrom };
  const derived = deriveTables(data, opened.document.tables);
  const drawn = projectPart(part, derived, undefined, {}, locale).props;
  // Held to the schema with its rows filled in. A details card with no row chosen yet has nothing to list, and says so.
  const checked = Array.isArray(drawn.items) && drawn.items.length === 0 ? { ok: true as const } : validateProps(definition, drawn);
  if (!checked.ok) {
    problems.push(`${where} (${definition.id}) cannot show these rows: ${checked.problems.join(", ")}`);
    return undefined;
  }
  return {
    slot,
    definitionRef: { id: definition.id, version: definition.version, digest: definitionDigest(definition) },
    props: node.props,
    dataRefs: tableRefs(rowsFrom, sources),
    rowsFrom,
    textAlternative: partText(part, derived, undefined, {}, locale, SECTION_TEXT_LIMIT),
  };
}

/** Refuse a missing field before a chart can fall back to a different numeric column. */
export function statedLeafProblem(
  node: Extract<ProposedLayoutNode, { kind: "widget" }>,
  dataset: StatedDataset,
  props: Record<string, unknown>,
): string | undefined {
  const fieldsKind = XY_CHART_KIND[node.widget];
  if (fieldsKind !== undefined) {
    const found = xyChartProblems(fieldsKind, props, dataset.rows, dataset.columns);
    return found.length === 0 ? undefined : found.join("; ");
  }
  if (node.widget === "canvas.table@1") {
    const columns = normalizeTableColumns(props.columns, dataset.rows);
    if (columns.length === 0) return "the table has no columns to show";
    const missing = columns.find(({ key }) => !dataset.columns.includes(key));
    if (missing !== undefined) return `column "${missing.key}" is missing from the rows`;
    for (const feed of node.feed ?? []) {
      const { op, field } = feed as Record<string, unknown>;
      if (op === "filter-equals" && typeof field === "string" && !dataset.columns.includes(field)) {
        return `filter field "${field}" is missing from the rows`;
      }
    }
    return undefined;
  }
  const first = dataset.rows[0] ?? {};
  const numeric = Object.keys(first).find((key) => typeof first[key] === "number") ?? "value";
  const series = Array.isArray(props.series) ? props.series as string[] : [];
  if (node.widget === "canvas.line@1" && series.length > 1) return "a line chart draws one series. Use a bar chart for multiple series";
  const fields = new Set(series);
  if (fields.size === 0) {
    // Match defaultLineSeries in the renderer. Bar and donut always default to the first numeric field.
    const countsRuns = typeof props.unit === "string" && (props.unit.includes("lần") || props.unit.includes("runs"));
    fields.add(node.widget === "canvas.line@1" && countsRuns && typeof first.runs === "number" ? "runs" : numeric);
  }
  // A series feed can select any column with at least one number, even after the first render.
  if (node.feed?.some((feed) => (feed as Record<string, unknown>).field === "series")) {
    for (const key of dataset.columns) {
      if (dataset.rows.some((row) => typeof row[key] === "number")) fields.add(key);
    }
  }
  for (const key of fields) {
    const index = dataset.rows.findIndex((row) => !Number.isFinite(row[key]));
    if (index !== -1) return `rows[${String(index)}].${key} must be a finite numeric field for this chart`;
  }
  if (node.widget === "canvas.donut@1" && series.length > 0 && (series.length !== 1 || series[0] !== numeric)) {
    return `a donut uses the first numeric field in rows[0] ("${numeric}")`;
  }
  return undefined;
}

/**
 * The graph a tree declares, or the one a search box implies.
 *
 * A tree that declares state or wires a leaf gets exactly what it declared, checked whole. A tree that declares nothing
 * and holds a search box gets the graph that box has always had: it writes the query, every table reads it. With a
 * declared graph a search box that writes nothing is refused rather than left as a box that silently does nothing.
 */
function graphOf(
  state: unknown,
  on: unknown[],
  feed: unknown[],
  sections: readonly CompiledSection[],
  tables: CompiledTables | undefined,
): { ok: true; graph?: CompositionGraph } | { ok: false; problems: string[] } {
  const leaves = graphSections({ sections, ...(tables === undefined ? {} : { data: tables.data }) });
  // Nothing declared: a search box narrows its tables on the page only, by the graph `implicitSearchGraph` gives the
  // page, and the node stores no graph and binds no event for it.
  if (state === undefined && on.length === 0 && feed.length === 0) return { ok: true };
  const graph = { state: state ?? {}, on, feed };
  const problems = checkCompositionGraph(graph, leaves);
  const wired = new Set(on.map((rule) => (rule as { sectionId: string }).sectionId));
  for (const section of sections) {
    if (section.slot === "search" && !wired.has(section.sectionId)) {
      problems.push(`${section.sectionId} is a search box that writes no state; give it an "on" rule for "query.change"`);
    }
  }
  if (problems.length === 0) problems.push(...unworkableControls(graph as CompositionGraph, sections, tables));
  return problems.length > 0 ? { ok: false, problems } : { ok: true, graph: graph as CompositionGraph };
}

/** A leaf's text alternative comes from its stated content or the rows the host supplied. */
export function sectionText(
  definition: Parameters<typeof describeSection>[0],
  slot: CompositionSlot,
  props: Record<string, unknown>,
  rows: Record<string, unknown>[] | undefined,
  locale: AppIntentLocale | undefined,
): string {
  if (slot === "timeline") {
    const timeline = readTimeline(props);
    if (timeline !== undefined) return timelineText(timeline, SECTION_TEXT_LIMIT);
  }
  if (slot === "map") {
    const map = readMap(props);
    if (map !== undefined) return mapText(map, SECTION_TEXT_LIMIT);
  }
  const kind = STATUS_CARD_KIND[definition.id];
  const card = kind === undefined ? undefined : readStatusCard(kind, props);
  if (card !== undefined) return statusCardText(card, SECTION_TEXT_LIMIT);
  return contentText(definition.id, props, rows) ?? describeSection(definition, slot, rows, locale);
}

/** The words of a part that carries its own content, or a chart that names its fields: the same its own card keeps. */
function contentText(definitionId: string, props: Record<string, unknown>, rows: Record<string, unknown>[] | undefined): string | undefined {
  const viewer = ARTIFACT_VIEWER_KIND[definitionId];
  if (viewer !== undefined) {
    const content = readArtifactViewer(viewer, props);
    return content === undefined ? undefined : artifactViewerText(content, SECTION_TEXT_LIMIT);
  }
  if (definitionId === "canvas.tree@1") {
    const tree = readTree(props);
    return tree === undefined ? undefined : treeText(tree, SECTION_TEXT_LIMIT);
  }
  if (definitionId === "canvas.diagram@1") {
    const diagram = readDiagram(props);
    return diagram === undefined ? undefined : diagramText(diagram, SECTION_TEXT_LIMIT);
  }
  const fields = XY_CHART_KIND[definitionId];
  const chart = fields === undefined || rows === undefined ? undefined : readXyChart(fields, props);
  return chart === undefined || rows === undefined ? undefined : xyChartText(chart, xyChartData(chart, rows), SECTION_TEXT_LIMIT);
}

function slotFor(definitionId: string, family: string, wired: boolean, where: string, problems: string[]): CompositionSlot | undefined {
  const slot = SLOT_BY_FAMILY[family];
  if (slot !== undefined) return slot;
  // A choice or an input placed on its own acts only through the surface's state, so it is placed only when it writes some.
  if ((family === "choice" || family === "input") && wired) return family;
  const own = SLOT_BY_DEFINITION[definitionId] ?? PICTURE_SLOT_BY_DEFINITION[definitionId];
  if (own !== undefined) return own;
  if (family === "layout") {
    problems.push(`${where} names the container "${definitionId}"; nest a ${LAYOUT_CONTAINER_KINDS.join(", ")} node instead`);
  } else if (family === "action") {
    problems.push(
      `${where} names "${definitionId}"; a button is placed with its own show_view, where its action is compiled, not inside a layout`,
    );
  } else if (family === "form") {
    problems.push(`${where} names "${definitionId}"; a form is placed with its own show_view, where what it sends is bound, not inside a layout`);
  } else if (family === "choice" || family === "input") {
    problems.push(
      `${where} names "${definitionId}", which sends its value nowhere on its own; give it an "on" rule that writes the surface's state, or make it a field of a canvas.form@1`,
    );
  } else if (definitionId === "canvas.audio@1" || definitionId === "canvas.video@1") {
    problems.push(
      `${where} names "${definitionId}"; it is placed with its own show_view, where the node checks its source and keeps where it was paused, not inside a layout`,
    );
  } else if (family === "board") {
    problems.push(`${where} names "${definitionId}"; a board keeps its cards' moves in its own widget, so place it with its own show_view`);
  } else if (family === "media") {
    problems.push(
      `${where} names "${definitionId}", and this node has no source for it yet; only an imported image, or a gallery or carousel of imported pictures, can be placed`,
    );
  } else {
    problems.push(`${where} names "${definitionId}", which cannot be placed in a layout`);
  }
  return undefined;
}

/* ------------------------------------------------------------------ *
 * Orchestration
 * ------------------------------------------------------------------ */

export interface ComposeLayoutInput extends ComposeInput {
  layout: unknown;
  statedDatasets?: readonly StatedDataset[];
  title?: string;
  /** The surface state the model declared, unread until the graph is checked. */
  state?: unknown;
  /** The tables the person can change, their saved transformations and what no part here can do, as the model wrote them. */
  tables?: unknown;
  transforms?: unknown;
  gaps?: unknown;
}

/**
 * An editable table may read a date or a picture where another table keeps the literal text.
 * Share a saved source only when the rows agree. A direct datasetRef always reads the original.
 */
function sourcesForCapture(
  datasets: StatedLayoutDataset[],
  tables: CompiledTables | undefined,
  sections: CompiledSection[],
  newId: ComposeDeps["newId"],
): Pick<PersistRequest, "statedDatasets" | "tables" | "sections"> {
  if (tables === undefined) return { statedDatasets: datasets, sections };
  const sources = tables.sources.map((source) => ({ ...source }));
  const statedDatasets = datasets.flatMap((dataset) => {
    const direct = sections.some((section) => section.rowsFrom === undefined && section.dataRefs.includes(dataset.datasetId));
    const kept = direct ? [dataset] : [];
    for (const source of sources) {
      if (source.ref !== dataset.datasetId) continue;
      const rows = tables.rows[source.table] as StatedDataset["rows"];
      const shared = kept.find((candidate) => isDeepStrictEqual(candidate.rows, rows));
      if (shared !== undefined) {
        source.ref = shared.datasetId;
      } else {
        if (kept.length > 0) source.ref = newId("stated");
        kept.push({ ...dataset, datasetId: source.ref, rows });
      }
    }
    return kept;
  });
  return {
    statedDatasets,
    tables: { ...tables, sources },
    sections: sections.map((section) => section.rowsFrom === undefined ? section : { ...section, dataRefs: tableRefs(section.rowsFrom, sources) }),
  };
}

/**
 * Compose one surface from a proposed tree.
 *
 * The same order as a template, without a selector: the tree is the choice. Rows are read once, the
 * tree compiles or is refused, and the shared tail checks coverage against the catalog and writes
 * everything in one transaction.
 */
export function composeLayout(deps: ComposeDeps, input: ComposeLayoutInput): ComposeOutcome {
  const overview = deps.registry.get("canvas.overview@1")?.definition;
  if (overview === undefined) {
    return { ok: false, code: "COMPILE_FAILED", message: "this node's catalog has no composed-surface container" };
  }
  const replayed = replayComposition(deps, input, overview);
  if (replayed !== undefined) return replayed;

  const timezone = deps.timezone();
  const period = input.period ?? "week";
  const locale = composeLocale(deps, input.principalId);
  const published = publishMiniAppData(dataDepsOf(deps), { principalId: input.principalId, period, timezone, locale });
  const statedDatasets = new Map(
    input.statedDatasets?.map((dataset) => [dataset.name, { ...dataset, datasetId: deps.newId("stated") }]),
  );

  const tables = readTables(input, statedDatasets, published.pictureRefs, locale, givenIn({ db: deps.db, nodeId: deps.nodeId, principalId: input.principalId, dataDir: deps.dataDir }, input.conversationId, locale));
  if (!tables.ok) {
    return { ok: false, code: "COMPILE_FAILED", message: "the tables did not compile", problems: tables.problems };
  }

  const compiled = compileLayout({
    proposal: input.layout,
    registry: deps.registry,
    rowsBySlot: rowsBySlotOf(published),
    statedDatasets,
    initialState: { period, timezone },
    ...(published.imageRefs[0] === undefined ? {} : { imageRef: published.imageRefs[0] }),
    pictureRefs: published.pictureRefs,
    ...(input.state === undefined ? {} : { state: input.state }),
    ...(tables.tables === undefined ? {} : { tables: tables.tables }),
    documentOf: (props) =>
      readDocumentProps(deps.db, deps.dataDir, { principalId: input.principalId, conversationId: input.conversationId }, props),
    locale,
  });
  if (!compiled.ok) {
    return { ok: false, code: "COMPILE_FAILED", message: "the layout did not compile", problems: compiled.problems };
  }

  return persistComposition(deps, input, overview, {
    templateId: LAYOUT_TEMPLATE_ID,
    templateVersion: LAYOUT_TEMPLATE_VERSION,
    ...sourcesForCapture([...statedDatasets.values()], tables.tables, compiled.sections, deps.newId),
    layout: compiled.layout,
    ...(compiled.graph === undefined ? {} : { graph: compiled.graph }),
    period,
    timezone,
    selector: { mode: "explicit" },
    title: input.title === undefined || input.title.trim() === "" ? hostText(locale).miniApp.layoutTitle : input.title.trim().slice(0, 200),
    textAlternative: compiled.textAlternative,
  });
}
