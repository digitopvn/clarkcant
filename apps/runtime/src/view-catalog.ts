/**
 * The views a model may ask for.
 *
 * This is the host's half of the `show_view` contract. The model supplies a view name and some
 * values; everything that turns those values into something renderable happens here. Nothing in
 * this file produces a host-owned card, and that is the point: the catalog is what makes a forged
 * approval unrepresentable rather than merely rejected. The model's vocabulary is exactly the
 * list below, and every entry in it is an ordinary surface.
 *
 * Two things are deliberately not here. There is no view that reports task or connection state —
 * the node builds those cards from its own records, and a model has no records to build one from.
 * The status, progress and details cards below are not that: they show what the model states about
 * something, carry no control and no freshness badge, and never stand in for the node's own cards.
 * And there is no way to pass rows inline: the catalog widgets take an opaque dataset reference,
 * so a large result set never enters the conversation transcript.
 */

import {
  type ActionBinding,
  type WidgetDefinition,
  CHOICE_KINDS,
  INPUT_KINDS,
  MAX_COMPOSITION_SECTIONS,
  MAX_FORM_FIELDS,
  MAX_TABLE_ROWS,
  MAX_GRAPH_KEYS,
  MAX_GRAPH_MAP_ENTRIES,
  MAX_GRID_COLUMNS,
  MAX_LAYOUT_DEPTH,
  MAX_LAYOUT_NODES,
  MAX_DETAIL_ITEMS,
  MAX_LIST_ITEMS,
  MAX_PROGRESS_STEPS,
  SNAPSHOT_TEXT_LIMIT,
  STATUS_TONES,
  STEP_STATUSES,
  DIFF_LINE_KINDS,
  MAX_CODE_CHARS,
  MAX_CODE_LINES,
  MAX_DIFF_FILES,
  MAX_DIFF_LINES,
  clipWithMarker,
  formInputSchema,
  parseFields,
  artifactViewerLimitProblems,
  artifactViewerText,
  parseListItems,
  readStatusCard,
  statusCardText,
  readArtifactViewer,
  CALENDAR_VIEWS,
  MAX_CALENDAR_EVENTS,
  MAX_CHART_POINTS,
  MAX_CHART_SERIES,
  calendarText,
  isKnownTimeZone,
  monthDates,
  readCalendarEvents,
  XY_CHART_KIND,
  XY_CHART_VIEW_OPERATION,
  MAX_TIMELINE_ACTOR,
  MAX_TIMELINE_DESCRIPTION,
  MAX_TIMELINE_ENTRIES,
  NOTE_BODY_MAX,
  MAX_TIMELINE_TITLE,
  COLUMN_TYPES,
  EXPRESSION_OPS,
  INTERVAL_ARRANGEMENTS,
  ROW_PARTS,
  VALUE_ORIGINS,
  TIMELINE_ORDERS,
  TIMELINE_PAGE_SIZES,
  TIMELINE_SELECT_OPERATION,
  TIMELINE_TIMEZONE_PATTERN,
  MAX_TIMELINE_TIMEZONE,
  readTimeline,
  timelineProblems,
  timelineText,
  MAP_ID,
  MAP_SELECT_OPERATION,
  MAP_VIEW_OPERATION,
  MAX_MAP_FEATURES,
  MAX_MAP_LABEL,
  MAX_MAP_VERTICES,
  MAP_MAX_ZOOM,
  mapProblems,
  mapText,
  readMap,
  TREE_ID,
  TREE_SELECT_OPERATION,
  TREE_TOGGLE_OPERATION,
  MAX_TREE_DEPTH,
  MAX_TREE_NODES,
  TREE_ICONS,
  readTree,
  treeProblems,
  treeText,
  DIAGRAM_ID,
  DIAGRAM_LAYOUTS,
  DIAGRAM_SELECT_OPERATION,
  DIAGRAM_SHAPES,
  MAX_DIAGRAM_EDGES,
  MAX_DIAGRAM_NODES,
  diagramProblems,
  diagramPropsFromInput,
  diagramText,
  readDiagram,
  BOARD_MOVE_OPERATION,
  BOARD_APPROVAL_OPERATION,
  BOARD_RESOLVE_OPERATION,
  BOARD_ACKNOWLEDGE_OPERATION,
  MEDIA_VIEW_OPERATION,
  MAX_BOARD_COLUMNS,
  MAX_BOARD_CARDS,
  readBoard,
  boardProblems,
  boardText,
  compileActionBinding,
  readXyChart,
  xyChartData,
  xyChartProblems,
  xyChartText,
} from "@clarkcant/contracts";
import { getDatasetForPrincipal } from "@clarkcant/storage";
import { type WidgetDeps, placeInstance } from "@clarkcant/core";
import {
  ACTION,
  ACTION_ICONS,
  AREA_CHART,
  ARTIFACT_VIEWER_KIND,
  CALENDAR,
  CHOICE,
  CODE,
  CTA,
  DETAILS,
  DIFF,
  FILE,
  FORM,
  INPUT,
  LIST,
  NOTE,
  OVERVIEW,
  PROGRESS,
  SCATTER_CHART,
  SEARCH,
  STATUS,
  STATUS_CARD_KIND,
  TIMELINE,
  TREE,
  DIAGRAM,
  BOARD,
  MAP,
  PICKS,
  SKETCH,
  TRACK,
  CAROUSEL,
  GALLERY,
  VIDEO,
  AUDIO,
  DOCUMENT,
  WIDGETS as CATALOG_WIDGETS,
  primitivePropsProblems,
} from "@clarkcant/data-canvas";
import {
  type ActionBindingDeps,
  type ActionInputSpec,
  type WidgetActionCompile,
  AGENT_ITEM_KEY,
  compileWidgetAction,
} from "./application/action-bindings.ts";
import { calendarViewBinding } from "./calendar-binding.ts";
import { noteSaveBinding } from "./note-binding.ts";
import { COMPOSITION_TEMPLATES, type ComposeDeps, type ComposeInput, composeMiniApp } from "./compose-mini-app.ts";
import { composeLayout, layoutLeafWidgets, pictureLimit } from "./compose-layout.ts";
import { MAX_COMPOSED_PICTURES } from "./mini-app-data.ts";
import { audioView, documentView, type MediaViewDeps, videoView } from "./media-views.ts";
import { definitionDigest, validateProps } from "@clarkcant/widget-host";

import type { ViewDescriptor } from "./model-turn.ts";

const ADJUSTMENT_NOTES =
  "For reversible calculations use a slider or number input with adjust as the only step on input.change. " +
  "Give each input its own pair of number keys with the same initial value within the bounds and step. " +
  "Place on and feed beside props. Give calculations unique labels. " +
  "Replace example facts with the person's own numbers. Example props: " +
  JSON.stringify({
    state: { units: { type: "number", initial: 2 }, prior: { type: "number", initial: 2 } },
    layout: {
      kind: "stack",
      children: [
        {
          kind: "widget", widget: "canvas.input@1",
          props: { kind: "slider", label: "Units", min: 1, max: 10, step: 1 },
          on: [{ event: "input.change", steps: [{ op: "adjust", key: "units", previous: "prior" }] }],
        },
        {
          kind: "widget", widget: "canvas.details@1",
          props: { items: [{ label: "Unit price", value: "3 USD" }, { label: "Target", value: "5 units" }] },
          feed: [
            { op: "scale", key: "units", label: "Cost", factor: 3, unit: "USD" },
            { op: "compare", key: "units", label: "Fit", expected: 5, equal: "On target", different: "Off target" },
          ],
        },
      ],
    },
  });

/** A whole tool over two tables, checked by a test: what a model copies has to compile. */
export const TABLE_EXAMPLE = {
  data: {
    scenes: { rows: [{ id: "s1", name: "Opening", start: 0, duration: 8, rate: 40 }, { id: "s2", name: "Shop", start: 8, duration: 12, rate: 55 }] },
    voice: { rows: [{ id: "v1", line: "Welcome", scene: "s1", start: 0, duration: 7 }] },
  },
  props: {
    title: "Shot plan",
    state: { scene: { type: "string", initial: "" } },
    tables: [
      {
        key: "scenes", label: "Scenes", source: "your message", origin: "user", rowId: "id",
        columns: [
          { key: "name", label: "Scene", type: "text" },
          { key: "duration", label: "Length", type: "number", unit: "s", min: 0.5, step: 0.5, required: true },
          { key: "rate", label: "Cost per second", type: "number", unit: "USD" },
          { key: "cost", label: "Cost", type: "number", unit: "USD", calculate: { op: "multiply", args: [{ field: "duration" }, { field: "rate" }] } },
        ],
        roles: { label: "name", interval: { start: "start", duration: "duration", arrange: "packed" } },
        totals: [{ label: "Total cost", total: "sum", of: "cost" }],
      },
      {
        key: "voice", label: "Voice-over", origin: "assumed", rowId: "id",
        roles: { label: "line", interval: { start: "start", duration: "duration", arrange: "free" } },
        follows: [{ table: "scenes", by: "scene", fields: ["start", "duration"], label: "recorded for the scene as it was" }],
      },
    ],
    transforms: [{ name: "Shorten every scene by 10%", table: "scenes", set: [{ field: "duration", to: { op: "multiply", args: [{ field: "duration" }, 0.9] } }] }],
    gaps: [{ id: "render", need: "Render the finished film", extension: { name: "Film renderer", does: "Turn the shot plan and clips into one video file", reach: ["the clips you choose"] }, manual: { step: "Export the shot plan and cut the film in your editor" } }],
    layout: {
      kind: "stack",
      children: [
        { kind: "widget", widget: "canvas.track@1", rows: ["scenes", "voice"], on: [{ event: "track.select", steps: [{ op: "select-field", key: "scene", field: "selectedId" }] }] },
        { kind: "widget", widget: "canvas.table@1", rows: { table: "scenes", fields: ["name", "duration", "rate", "cost"] }, feed: [{ op: "filter-equals", field: "id", key: "scene" }] },
        { kind: "widget", widget: "canvas.details@1", rows: "scenes" },
      ],
    },
  },
} as const;

const TABLE_NOTES =
  `Build connected editable tables and charts in one canvas.overview@1 call. Define props.tables over top-level data. ` +
  `Supply only input fields in data. Omit calculated fields from both rows and columns in data, even when blank. Define each only in props.tables[].columns with calculate. ` +
  `a leaf takes "rows" ("<table>", a list of tables on a track, or {"table","fields","label","value","group"}) instead of props that carry data. ` +
  `A bar, line or donut draws "value" (a bar several side by side with "fields") and names each row by "label"; with "group" it draws one mark for each value of that field, adding "value" up, or counting the rows when there is no "value". ` +
  `At most ${String(MAX_TABLE_ROWS)} rows a table. ` +
  `Parts that take rows: ${Object.keys(ROW_PARTS).join(", ")}; canvas.sketch@1 {title, prompt, examples} takes an optional drawing or example. ` +
  `Each table: "data" (the dataset, its key when left out), columns {key,label,type ${COLUMN_TYPES.join("|")},unit,options,min,max,step,required,editable,origin,calculate} ` +
  `(leave out only a column whose name already reads well to the person; label every other one in their language), roles {label,note,picture,crop,group,place{longitude,latitude},interval{start,duration,arrange ${INTERVAL_ARRANGEMENTS.join("|")}},choose{field,mode one|many}}, ` +
  `follows (rows that stop matching when another table's row changes), rank {by,order,label}, totals. ` +
  `A calculation is a value, {"field"}, {"input":"<state key>"}, {"op","args"}, {"lookup":{"table","by","field"}} or {"total":"sum|average|min|max|count","of","from","matching":{"theirs","mine"}}; ` +
  `ops: ${EXPRESSION_OPS.join("|")}. "mine" is a field of this row, never a value: to count or add up only some rows, total a calculated column such as {"op":"if","args":[{"field":"done"},1,0]}. Never a formula as text and never code. ` +
  `Amounts in two units are never added, subtracted or compared: multiply one by a rate first, and show the rate. ` +
  `Give a day the type date, copied as the person or the file wrote it or as YYYY-MM-DD; when 3/4/2026 could be two days you are told, and you ask. ` +
  `days-between takes the earlier and the later date and is the only thing worked out from dates. ` +
  `Set origin (${VALUE_ORIGINS.filter((origin) => origin !== "stated").join("|")}) truthfully; user stays only on a value in the person's own words or file, file only on one that stands in that file (name it in source), and the rest shows as assumed. Leave a value nobody gave null: rows without coordinates are listed as unmapped, and a required column is asked for on the surface. ` +
  `A picture column holds exact import descriptions. For candidates to choose from use canvas.picks@1. ` +
  `Rows are narrowed with "query", "filter-equals" or {"op":"filter-range","field","key","side":"from"|"to"}. Here filter-equals also takes a string-list key and keeps the rows that hold any of its values: ` +
  `a row.select on one part narrows another by "id", or by the field that holds those ids. Text compares with a number or true/false as it reads ("5", "false"). track.select and picks.select give {selectedId}, a row id or "". ` +
  `When part of the request has no operation here, build the rest and say so in props.gaps; never claim it was done, and nothing is installed by it. ` +
  `Change a view that is already shown with edit_view instead of drawing it again. Example call arguments: ${JSON.stringify(TABLE_EXAMPLE)}`;

/**
 * Build the catalog, or nothing when this node holds no widget definitions.
 *
 * Returning an empty list is what keeps the tool unregistered. A catalog that is present but
 * useless would have the model spend a turn discovering that every view is unavailable.
 *
 * The composed surface is registered last and is the only entry whose build is asynchronous: it
 * consults the selector and reads local records before it can say what to draw. The ordinary
 * entries are unchanged, which is what keeps the existing `show_view` path working exactly as it
 * did.
 */
export function buildViewCatalog(
  deps: WidgetDeps,
  compose?: ComposeDeps,
  actions?: () => ActionBindingDeps,
  media?: MediaViewDeps,
): ViewDescriptor[] {
  // The container is excluded: it is not a leaf a model may place, and registering it twice would
  // give the model a view name whose build knows nothing about the composition. The old call to action is
  // excluded because a model placing one got a button with nothing behind it; `canvas.action@1` replaces it and is
  // registered below, with the build that compiles its action. A form and a list are registered below as well, for the
  // same reason. A choice, an input and a search box do nothing on their own — a value set in one would go nowhere — so
  // a model places them as a form's fields and as a layout's search, never alone.
  //
  // The status cards are registered below too: what they show is all in their props, so their text alternative is
  // written from those props rather than from the definition's generic sentence. So are the code, diff and file
  // viewers: their text alternative is the content itself, written by the node rather than the model. So are the area and
  // scatter charts and the calendar, whose rows are read and checked before an instance exists.
  const placed = new Set([
    OVERVIEW.id,
    CTA.id,
    ACTION.id,
    CHOICE.id,
    INPUT.id,
    SEARCH.id,
    FORM.id,
    LIST.id,
    STATUS.id,
    PROGRESS.id,
    DETAILS.id,
    CODE.id,
    DIFF.id,
    FILE.id,
    AREA_CHART.id,
    SCATTER_CHART.id,
    CALENDAR.id,
    TIMELINE.id,
    TREE.id,
    DIAGRAM.id,
    BOARD.id,
    MAP.id,
    CAROUSEL.id,
    GALLERY.id,
    VIDEO.id,
    AUDIO.id,
    DOCUMENT.id,
    // These draw rows of a composed surface's own tables, so they are parts of a layout and never placed alone.
    TRACK.id,
    PICKS.id,
    SKETCH.id,
  ]);
  const simple: ViewDescriptor[] = CATALOG_WIDGETS.filter((definition) => !placed.has(definition.id)).map(
    (definition): ViewDescriptor => ({
    id: definition.id,
    label: definition.semanticDescription,
    ...(SIMPLE_VIEW_NOTES[definition.id] === undefined ? {} : { notes: SIMPLE_VIEW_NOTES[definition.id] }),

    /**
     * Create a real instance and capture it.
     *
     * The instance is real rather than a transient render: it is what gives a view an identity to
     * come back to, which is what makes the widget's own state survive reopening the conversation.
     * A snapshot is captured at the same time so the transcript keeps what the user actually saw
     * even after the widget's revision moves on.
     *
     * Invalid props throw, and the tool turns that into a refusal the model reads in the same turn. So does a
     * `datasetRef` that names no rows this person can read: a chart or a table over them would be drawn empty.
     * Storing props no renderer can use is how a timeline becomes unrenderable, so the failure is
     * better raised here than discovered by a user staring at a broken card.
     */
    build: ({ props, caption, principal, messageId }) => {
      const { datasetRef } = props;
      if (typeof datasetRef === "string" && getDatasetForPrincipal(deps.db, datasetRef, principal.principalId) === undefined) {
        throw new Error(`${definition.id} cannot be shown: dataset "${datasetRef}" is not on this node, or is not yours to read`);
      }
      // The caption is what a reader sees if the renderer is gone, so it wins over the
      // definition's generic fallback whenever the model supplied one.
      const textAlternative = keptText(definition.id, caption, definition.textFallback);
      const { snapshot } = placeInstance(deps, {
        definition,
        packageDigest: definitionDigest(definition),
        ownerPrincipalId: principal.principalId,
        props,
        messageId,
        textAlternative,
        presentationRef: `catalog:${definition.id}`,
      });

      return {
        type: "surface",
        definitionRef: { id: definition.id, version: definition.version },
        snapshot,
        };
      },
    }),
  );

  if (actions !== undefined) simple.push(actionView(deps, actions), formView(deps, actions));
  simple.push(
    noteView(deps),
    listView(deps, actions),
    ...statusCardViews(deps),
    ...artifactViews(deps),
    ...xyChartViews(deps),
    calendarView(deps),
    timelineView(deps, () => compose?.timezone() ?? nodeTimeZone()),
    treeView(deps),
    diagramView(deps),
    mapView(deps),
    ...[CAROUSEL, GALLERY].map((definition) => mediaView(deps, definition)),
    // With somewhere to keep files, a video can be one the conversation holds, checked before it is placed.
    media === undefined ? mediaView(deps, VIDEO) : videoView(deps, media),
    boardView(deps, actions),
  );
  // Only with somewhere to keep files: an audio player and a document preview are placed from bytes the node holds.
  if (media !== undefined) simple.push(audioView(deps, media), documentView(deps, media));
  // Only a view whose definition takes a `datasetRef` draws rows; `show_view` refuses data for the rest before keeping it.
  const drawing = new Set(CATALOG_WIDGETS.filter((definition) => takesDatasetRef(definition)).map(({ id }) => id));
  const described = simple.map((view) => ({ ...view, readsDatasetRef: drawing.has(view.id) }));
  if (compose === undefined) return described;

  const overview = OVERVIEW;
  const leaves = layoutLeafWidgets(compose.registry);
  const supportsAdjustments = compose.registry.has(overview.id) && leaves.includes(INPUT.id) && leaves.includes(DETAILS.id);
  return [
    ...described,
    {
      id: overview.id,
      label: overview.semanticDescription,
      supportsAdjustments,
      notes:
        `For the composed overview, pass props.templateId as one of: ${COMPOSITION_TEMPLATES.map((template) => template.templateId).join(", ")}, ` +
        `and props.period as "week" or "month". Naming a template is what skips the selector. ` +
        `To arrange it yourself, pass props.layout instead of a template: a tree of ` +
        `{"kind":"widget","widget":"<one of ${leaves.join(", ")}>","props":{...},"label":"..."}, ` +
        `{"kind":"divider"}, and containers {"kind":"stack"|"row"|"grid"|"card"|"tabs"|"split"|"collapsible","label":"...","children":[...]} ` +
        `(grid takes "columns" 1-${String(MAX_GRID_COLUMNS)}; collapsible needs a label and takes "open"; each tab needs a label; a split has two children). ` +
        `At most ${String(MAX_LAYOUT_DEPTH)} levels, ${String(MAX_LAYOUT_NODES)} nodes and ${String(MAX_COMPOSITION_SECTIONS)} widgets; ` +
        `the node supplies task rows and imported pictures. For your own rows use top-level data, e.g. {"photos":{"rows":[{"name":"Lake","bytes":120}]}}. ` +
        `Read-only table, bar, line, donut, area or scatter leaves can share props.datasetRef:"photos". For editable or calculated tables use leaf rows instead. ` +
        `Name numeric fields in props.series on a bar or line, and in props.x and props.y on an area or scatter. Never put datasets or rows in props. Templates only show host data. ` +
        `A canvas.code@1, canvas.diff@1, canvas.tree@1 or canvas.diagram@1 leaf takes the props its own show_view takes, and a canvas.document@1 leaf ` +
        `names a file of this conversation with props.attachmentId or props.artifactId. ` +
        `Give each map leaf its own props.features with unique ids and known coordinates. props.title names the surface. ` +
        `On a gallery or carousel leaf, put "pictureAlts":["exact import description",...] beside "props" to choose pictures in order. ` +
        `Use only known descriptions, each once and unique among the person's newest ${String(MAX_COMPOSED_PICTURES)} imports. ` +
        `Omit pictureAlts for newest first. Limits: ${String(pictureLimit(GALLERY))} per gallery, ${String(pictureLimit(CAROUSEL))} per carousel. Never supply imageRefs or alts in layout props. ` +
        `To connect widgets, declare props.state as {"<key>":{"type":"string"|"number"|"boolean"|"string-list","initial":...}} ` +
        `(at most ${String(MAX_GRAPH_KEYS)} keys) and give leaves "on" and "feed" lists. "on" entries are {"event":"...","steps":[...]}: ` +
        `canvas.search@1 {label} emits query.change {query}, canvas.choice@1 {label, kind, options:[{value,label}]} choice.change {value}, canvas.input@1 {label, kind, min, max, step} input.change {value}, ` +
        `canvas.list@1 selection.change {selected}, canvas.table@1 row.select {rowIds}, canvas.calendar@1 date.select {date}, canvas.timeline@1 timeline.select {selectedId}, canvas.tree@1 tree.select {selectedId} and tree.toggle {nodeId, expanded}, canvas.diagram@1 diagram.select {selectedId}, ` +
        `canvas.map@1 map.select {selectedId} (feature id or "" when cleared). Use select-field to keep selectedId in a string key initialized to "". When mapping ids to labels, include fallback "" to clear. ` +
        `Gallery and carousel leaves emit media.select {selectedIndex} (number from 0). To link pictures to a map, use map-field on selectedIndex with {"0":"<feature id>","1":"<another id>"} ` +
        `in picture order to write the same key as map.select. Map every index (up to ${String(MAX_GRAPH_MAP_ENTRIES)} entries) or give a fallback. ` +
        `Steps: {"op":"select-field","key","field"}, {"op":"set","key","value"}, {"op":"toggle","key","field"?}, {"op":"copy","key","from"}, ` +
        `{"op":"append"|"remove","key","field"}, {"op":"map-field","key","field","map":{...},"fallback"?}, {"op":"take","key","field","count"}, {"op":"count","key","field"}. ` +
        `A select or radio reports text, chips or a multiselect a list, a toggle or checkbox true/false, a number or slider a number, a date YYYY-MM-DD; the key has that type, or map-field turns one into the other. ` +
        `A key at "" or an empty list filters nothing, which is also what an emptied control gives: map an option that means everything to "", and a toggle that only narrows when on with {"true":"<value>","false":""}. ` +
        `"feed" entries are {"op":"query","key"} for a table or list, or {"op":"filter-equals","field","key"} for a table column, ` +
        `a list's title/subtitle/meta, or a chart's "series". A choice or input is placed only with an "on" rule; ` +
        `with no props.state, a search box narrows every table by itself.` +
        (leaves.includes(TRACK.id) ? ` ${TABLE_NOTES}` : "") +
        (supportsAdjustments ? ` ${ADJUSTMENT_NOTES}` : ""),
      build: async (request) => {
        const templateId = request.props.templateId;
        const period = request.props.period;
        for (const key of ["datasets", "data", "rows", "datasetRef"]) {
          if (Object.hasOwn(request.props, key)) {
            throw new Error(`Use top-level data instead of props.${key}, then name it in each table or chart leaf's props.datasetRef`);
          }
        }
        if (request.statedDatasets !== undefined && (request.props.layout === undefined || templateId !== undefined)) {
          throw new Error("A template only shows host data. To draw your rows, use props.layout without props.templateId");
        }
        const common: ComposeInput = {
          conversationId: request.conversationId,
          messageId: request.messageId,
          ...(request.toolCallId === undefined ? {} : { toolCallId: request.toolCallId }),
          principalId: request.principal.principalId,
          // The caption is the model's own sentence about what it is showing, and it is the only
          // free text the selector is offered. The user's raw message is not sent.
          intent: request.caption,
          ...(period === "week" || period === "month" ? { period } : {}),
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        };
        const outcome =
          request.props.layout === undefined
            ? await composeMiniApp(compose, { ...common, ...(typeof templateId === "string" ? { explicitTemplateId: templateId } : {}) })
            : composeLayout(compose, {
                ...common,
                layout: request.props.layout,
                ...(request.statedDatasets === undefined ? {} : { statedDatasets: request.statedDatasets }),
                ...(typeof request.props.title === "string" ? { title: request.props.title } : {}),
                ...(request.props.state === undefined ? {} : { state: request.props.state }),
                ...(request.props.tables === undefined ? {} : { tables: request.props.tables }),
                ...(request.props.transforms === undefined ? {} : { transforms: request.props.transforms }),
                ...(request.props.gaps === undefined ? {} : { gaps: request.props.gaps }),
              });

        if (!outcome.ok) {
          // Thrown rather than returned so the tool handler turns it into a refusal the model reads
          // in the same turn; a failed request must not leave a card behind that looks like success.
          throw new Error(
            outcome.problems === undefined
              ? outcome.message
              : `${outcome.message}: ${outcome.problems.join("; ")}`,
          );
        }
        return outcome.block;
      },
    },
  ];
}

function takesDatasetRef({ propsSchema }: WidgetDefinition): boolean {
  const { properties } = propsSchema as { properties?: Record<string, unknown> };
  return properties !== undefined && "datasetRef" in properties;
}

/** The context-reference grammar, as the model is told it (`application/action-context.ts`). */
const CONTEXT_REFS_NOTE =
  `"widget" or "widget:<instanceId>" for what a widget shows, "selection" or "selection:<instanceId>" for what is ` +
  `selected in it, "state:<key>" or "state:<instanceId>/<key>" for a composed view's state value, "artifact:<artifactId>" ` +
  `for a file the button's widget holds (its name, type, size, and the start of a text file); only widgets and files ` +
  `the same person owns`;

/** The workflow step vocabulary, as the model is told it (`application/workflow-executor.ts`). */
const WORKFLOW_NOTE =
  `each step {"stepId","kind","dependsOn":[...]}: "invoke" with "capabilityRef" and "args", where an arg may be ` +
  `{"$step":"<a step it depends on>"} (optionally with "field") or {"$input":"<a key the widget sends>"}; "transform" ` +
  `with "transform" select-field | map-field | filter-equals | take | count and its args (field, value, count); ` +
  `"condition" with {"field","operator","value"} — a false one skips the steps that depend on it`;

/**
 * The one button a model may place, with the action it performs.
 *
 * `props.action` is taken out before anything is stored: the host compiles it into a binding and keeps it, and the
 * instance holds only what the button shows. A proposal the host refuses is thrown before the instance exists, so the
 * model reads the refusal in the same turn and no button without an action is left in the conversation.
 */
function actionView(deps: WidgetDeps, bindingDeps: () => ActionBindingDeps): ViewDescriptor {
  return {
    id: ACTION.id,
    label: ACTION.semanticDescription,
    notes:
      `props.label is the button text (also the request sent to Clark for an agent action); optional props.description, ` +
      `props.emphasis ("primary" | "secondary") and props.icon (${ACTION_ICONS.join(" | ")}). ` +
      `props.action is required and is exactly one of: {"kind":"agent","intent":"<what Clark should do when pressed>"}, ` +
      `optionally with "contextRefs" the host reads for the request (${CONTEXT_REFS_NOTE}) and "background":true to run it ` +
      `as background work; {"kind":"invoke","capabilityRef":"<a package service capability>","args":{...}}; ` +
      `{"kind":"view","operation":"view.save","args":{}} to pin this button to the conversation; ` +
      `or {"kind":"workflow","steps":[...]} over package service capabilities (${WORKFLOW_NOTE}). ` +
      `An agent, invoke or workflow action may add "limits" to tighten the host's own: ` +
      `invoke and workflow {"deadlineMs","maxCallsPerMinute"}, agent {"maxTokens","maxCallsPerMinute"}.`,
    shownText:
      "Shown: canvas.action@1. The button is bound to that action; nothing has run yet, and it runs only when the person presses it.",
    build: ({ props, caption, principal, messageId }) => {
      const { action, ...shown } = props;
      if (action === undefined) throw new Error("canvas.action@1 needs props.action: the action the button performs");
      const definitionRef = { id: ACTION.id, version: ACTION.version, packageDigest: definitionDigest(ACTION) };
      const compiled = compileWidgetAction(bindingDeps(), {
        definitionRef,
        label: typeof shown.label === "string" ? shown.label : "",
        action,
        ownerPrincipalId: principal.principalId,
      });
      if (!compiled.ok) throw new Error(compiled.message);
      const textAlternative = keptText(ACTION.id, caption, `${String(shown.label)}. ${ACTION.textFallback}`);

      const { snapshot } = placeInstance(deps, {
        definition: ACTION,
        packageDigest: definitionRef.packageDigest,
        ownerPrincipalId: principal.principalId,
        props: shown,
        bind: compiled.bindTo,
        messageId,
        textAlternative,
        presentationRef: `catalog:${ACTION.id}`,
      });
      return { type: "surface", definitionRef: { id: ACTION.id, version: ACTION.version }, snapshot };
    },
  };
}

/** The action kinds a form or a list item may be bound to, as the model is told them. */
const SENDING_ACTIONS =
  `{"kind":"agent","intent":"<what Clark should do with what was sent>"}, or ` +
  `{"kind":"invoke","capabilityRef":"<a package service capability>","args":{...}}`;

type ViewRequest = Parameters<ViewDescriptor["build"]>[0];

/**
 * The text a widget's snapshot keeps: the model's caption, or the widget's own words when it wrote none.
 *
 * Checked before anything is stored. A snapshot with more text than a reader of the conversation accepts would make the
 * whole conversation fail to open. A caption that long is the model's to shorten, so it is refused in the same turn with
 * nothing left behind; the widget's own words are built by this node from props that already passed their schema, so
 * they are shortened, and say so, rather than refusing a widget the model placed correctly.
 */
export function keptText(definitionId: string, caption: string, fallback: string): string {
  if (caption.trim() === "") return clipWithMarker(fallback, SNAPSHOT_TEXT_LIMIT);
  if (caption.length > SNAPSHOT_TEXT_LIMIT) {
    throw new Error(
      `${definitionId} cannot be shown: its caption is ${String(caption.length)} characters and at most ${String(SNAPSHOT_TEXT_LIMIT)} are kept; write one short sentence`,
    );
  }
  return caption;
}

/**
 * Store one widget whose action sends something: compile the action with what it carries, then make the instance, bind
 * it and capture it.
 *
 * Props a model wrote are held to the whole schema and to what the schema cannot say before anything is compiled, so a
 * widget that could never be used is refused in the same turn and nothing is left behind.
 */
function placeSending(
  deps: WidgetDeps,
  bindingDeps: (() => ActionBindingDeps) | undefined,
  definition: WidgetDefinition,
  request: ViewRequest,
  sending: { action: unknown; label: string; carries: ActionInputSpec } | undefined,
  textAlternative: string,
): ReturnType<ViewDescriptor["build"]> {
  const full = validateProps(definition, request.props);
  if (!full.ok) throw new Error(`${definition.id} has props that do not fit its schema: ${full.problems.join(", ")}`);
  const problems = primitivePropsProblems(definition.id, request.props);
  if (problems.length > 0) throw new Error(`${definition.id} cannot be shown: ${problems.join("; ")}`);

  const definitionRef = { id: definition.id, version: definition.version, packageDigest: definitionDigest(definition) };
  let compiled: Extract<WidgetActionCompile, { ok: true }> | undefined;
  if (sending !== undefined) {
    if (bindingDeps === undefined) throw new Error(`this node cannot bind an action to ${definition.id}`);
    const result = compileWidgetAction(bindingDeps(), {
      definitionRef,
      label: sending.label,
      action: sending.action,
      carries: sending.carries,
      ownerPrincipalId: request.principal.principalId,
    });
    if (!result.ok) throw new Error(result.message);
    compiled = result;
  }
  const kept = keptText(definition.id, request.caption, textAlternative);

  const { snapshot } = placeInstance(deps, {
    definition,
    packageDigest: definitionRef.packageDigest,
    ownerPrincipalId: request.principal.principalId,
    props: request.props,
    ...(compiled === undefined ? {} : { bind: compiled.bindTo }),
    messageId: request.messageId,
    textAlternative: kept,
    presentationRef: `catalog:${definition.id}`,
  });
  return { type: "surface", definitionRef: { id: definition.id, version: definition.version }, snapshot };
}

/**
 * A form a person fills in and sends to one bound action.
 *
 * The binding records the form's own fields as the input it accepts, so the node checks every submission against them
 * before anything runs. An `invoke` action takes each field as the capability argument of the same name.
 */
function formView(deps: WidgetDeps, bindingDeps: () => ActionBindingDeps): ViewDescriptor {
  return {
    id: FORM.id,
    label: FORM.semanticDescription,
    notes:
      `props.submitLabel is the send button's text; optional props.title and props.description. ` +
      `props.fields is 1-${String(MAX_FORM_FIELDS)} of {"name":"<identifier>","label":"...","kind":"<kind>","required"?:true,"help"?,"placeholder"?}, ` +
      `kind one of ${[...CHOICE_KINDS, ...INPUT_KINDS].join(", ")}; a choice takes "options":[{"value","label"}], ` +
      `number and slider take min/max/step (a slider needs min and max), text takes minLength/maxLength/multiline. ` +
      `Never ask for a password, token, key or other secret in a field: such a form is refused. ` +
      `props.action is required and is exactly one of: ${SENDING_ACTIONS}; an invoke gets each field as the argument of the same name.`,
    shownText:
      "Shown: canvas.form@1. Nothing has been sent; the node checks what the person enters and sends it to the action only when they submit.",
    build: (request) => {
      const { action, ...shown } = request.props;
      if (action === undefined) throw new Error("canvas.form@1 needs props.action: what sending the form does");
      const fields = parseFields(shown.fields) ?? [];
      const carries: ActionInputSpec = {
        source: "user-input",
        noun: "form",
        keys: fields.map((field) => field.name),
        schema: () => formInputSchema(fields),
      };
      const submitLabel = typeof shown.submitLabel === "string" ? shown.submitLabel : "";
      const title = typeof shown.title === "string" && shown.title !== "" ? shown.title : submitLabel;
      const text = `${title}: ${fields.map((field) => `${field.label}${field.required === true ? " *" : ""}`).join(", ")}. ${FORM.textFallback}`;
      return placeSending(deps, bindingDeps, FORM, { ...request, props: shown }, { action, label: submitLabel, carries }, text);
    },
  };
}

/**
 * A list of items with stable ids, and optionally one action a person runs on an item.
 *
 * With an action, the binding records the list's own ids as the only values it accepts, so an item that is not in the
 * list is refused by the node whatever the page sends.
 */
function listView(deps: WidgetDeps, bindingDeps: (() => ActionBindingDeps) | undefined): ViewDescriptor {
  return {
    id: LIST.id,
    label: LIST.semanticDescription,
    notes:
      `props.items is up to ${String(MAX_LIST_ITEMS)} of {"id":"<stable id>","title":"...","subtitle"?,"meta"?}; ` +
      `optional props.title, props.selection ("none" | "single" | "multi"), props.pageSize and props.emptyText. ` +
      `To let a person act on one item, pass props.itemActionLabel (the button text) with props.action, one of: ${SENDING_ACTIONS}; ` +
      `an invoke names the argument that takes the item's id: "bindings":[{"target":"<argument>","source":"selected-row"}].`,
    shownText: "Shown: canvas.list@1. An item's action runs only when the person presses it on that item.",
    build: (request) => {
      const { action, ...shown } = request.props;
      const label = shown.itemActionLabel;
      if ((action === undefined) !== (label === undefined)) {
        throw new Error("canvas.list@1 takes props.itemActionLabel and props.action together: the button and what it does");
      }
      const items = parseListItems(shown.items) ?? [];
      const ids = items.map((item) => item.id);
      const carries: ActionInputSpec = {
        source: "selected-row",
        noun: "list",
        schema: (keys) => {
          const key = keys[0] ?? AGENT_ITEM_KEY;
          return { type: "object", additionalProperties: false, properties: { [key]: { type: "string", enum: ids } }, required: [key] };
        },
      };
      const title = typeof shown.title === "string" && shown.title !== "" ? `${shown.title}: ` : "";
      const shownItems = items.slice(0, 20).map((item) => item.title).join("; ");
      const more = items.length > 20 ? ` (+${String(items.length - 20)})` : "";
      const text = items.length === 0 ? `${title}${typeof shown.emptyText === "string" ? shown.emptyText : LIST.textFallback}` : `${title}${shownItems}${more}`;
      return placeSending(
        deps,
        bindingDeps,
        LIST,
        { ...request, props: shown },
        action === undefined ? undefined : { action, label: String(label), carries },
        text,
      );
    },
  };
}

/** What the model is told about each status card's props. */
const STATUS_CARD_NOTES: Readonly<Record<string, string>> = {
  [STATUS.id]:
    `props.label is the status in a few words and props.tone one of ${STATUS_TONES.join(", ")}; optional props.title, ` +
    `props.detail and props.asOf (a day like 2026-09-30, or an instant with its offset like 2026-09-30T09:00:00+07:00). ` +
    `Not for this node's own tasks, runs or connections: those already have live cards, and this card only repeats what you wrote.`,
  [PROGRESS.id]:
    `Either props.value and props.max (value 0 to max; optional props.unit), or props.steps: 1-${String(MAX_PROGRESS_STEPS)} of ` +
    `{"label":"...","status":"${STEP_STATUSES.join('" | "')}","detail"?} with at most one current step. ` +
    `Optional props.title, props.label (what is progressing) and props.asOf. Only a value you actually know: never a guess. ` +
    `Not for this node's own tasks and runs: those already have a live task card, and this card only repeats what you wrote.`,
  [DETAILS.id]:
    `props.items is 1-${String(MAX_DETAIL_ITEMS)} of {"label":"...","value":"..."}, each label once; optional props.title and props.asOf.`,
};

/**
 * The status, progress and details cards.
 *
 * Nothing on them acts and nothing on them is read from the node, so the model is told exactly that: the card shows what
 * it wrote, and says "as of" only when the model gave a time.
 */
function statusCardViews(deps: WidgetDeps): ViewDescriptor[] {
  return [STATUS, PROGRESS, DETAILS].map((definition) => ({
    id: definition.id,
    label: definition.semanticDescription,
    notes: STATUS_CARD_NOTES[definition.id] ?? "",
    shownText: `Shown: ${definition.id}. It shows what you wrote, not a live reading, and nothing on it acts.`,
    build: (request) => {
      const kind = STATUS_CARD_KIND[definition.id];
      if (kind === undefined) throw new Error(`${definition.id} is not a status card`);
      const content = readStatusCard(kind, request.props);
      const text = content === undefined ? definition.textFallback : statusCardText(content);
      // The card's own words are its text alternative: a caption would only repeat what the card says, less exactly.
      return placeSending(deps, undefined, definition, { ...request, caption: "" }, undefined, text);
    },
  }));
}

/** What the model is told about each artifact viewer's props. */
const ARTIFACT_VIEWER_NOTES: Readonly<Record<string, string>> = {
  [CODE.id]:
    `props.code is the code itself (at most ${String(MAX_CODE_LINES)} lines and ${String(MAX_CODE_CHARS)} characters); ` +
    `optional props.path (shown as text), props.language (a name like "ts" or "python"; the path's extension otherwise), ` +
    `props.startLine for an excerpt, props.title, and props.truncated:true when you cut the code to fit. A control, bidi or ` +
    `invisible character in the code is shown as a marker such as ⟨U+202E⟩, and the card warns about it.`,
  [DIFF.id]:
    `props.files is 1-${String(MAX_DIFF_FILES)} of {"path":"...","oldPath"?,"hunks":[{"oldStart":n,"newStart":n,"section"?,` +
    `"lines":[{"kind":"${DIFF_LINE_KINDS.join('" | "')}","text":"<one line, without its +/- sign>"}]}]}, hunks in file order; ` +
    `oldStart 0 for a new file, newStart 0 for a deleted one. Each hunk's numbers must follow from the hunks above it in the ` +
    `same file. At most ${String(MAX_DIFF_LINES)} lines in all: set props.truncated:true when you left part of the change out. ` +
    `The card counts additions and removals itself.`,
  [FILE.id]:
    `props.name is the file's own name; optional props.mediaType (type/subtype), props.sizeBytes, props.source (where it came from, in words), ` +
    `props.path (shown as text, never a URL), props.summary and props.title. Without props.artifactRef the card has no link and cannot ` +
    `open or download the file. With props.artifactRef — the {"v":1,"artifactId":"art_…",…} reference a widget or tool gave you, ` +
    `copied whole — the person can open the file or save it; the node checks each time that it is theirs.`,
};

/**
 * The code, diff and file viewers.
 *
 * Nothing on them is read from the node and nothing links anywhere, so the model is told exactly that. The copy button on
 * a code card copies the text already on the page and reaches nothing on the node. Props over a limit are refused first,
 * in words that say by how much and what to do, before the schema's generic "too long" could say it less usefully.
 */
function artifactViews(deps: WidgetDeps): ViewDescriptor[] {
  return [CODE, DIFF, FILE].map((definition) => ({
    id: definition.id,
    label: definition.semanticDescription,
    notes: ARTIFACT_VIEWER_NOTES[definition.id] ?? "",
    shownText: `Shown: ${definition.id}. It shows what you wrote, as text; it opens and fetches nothing.`,
    build: (request) => {
      const kind = ARTIFACT_VIEWER_KIND[definition.id];
      if (kind === undefined) throw new Error(`${definition.id} is not a code, diff or file viewer`);
      const limits = artifactViewerLimitProblems(kind, request.props);
      if (limits.length > 0) throw new Error(`${definition.id} cannot be shown: ${limits.join("; ")}`);
      const content = readArtifactViewer(kind, request.props);
      const text = content === undefined ? definition.textFallback : artifactViewerText(content);
      // The card's own content is its text alternative: a caption would say less than the code or diff it stands for.
      return placeSending(deps, undefined, definition, { ...request, caption: "" }, undefined, text);
    },
  }));
}

/**
 * What the model is told about the plainer charts' and the table's props.
 *
 * They had no notes, so a model that knew a bar chart existed did not know it could name the fields to draw, and a
 * comparison of two models across benchmarks had no way to become one chart.
 */
const SIMPLE_VIEW_NOTES: Readonly<Record<string, string>> = {
  "canvas.bar@1":
    `props.datasetRef names the rows; each row is a category, labelled by its first field (or a field called name, ` +
    `label or week). props.series lists 1-8 numeric fields as the rows spell them: one draws a bar per row, several ` +
    `draw each row's bars side by side with a legend (e.g. one series per model, one row per benchmark). Optional ` +
    `props.title and props.unit.`,
  "canvas.line@1":
    `props.datasetRef names the rows, in order along x; each row is labelled by its first field. props.series[0] is ` +
    `the numeric field drawn as the line; for several lines over the same x use canvas.area@1. Optional props.title and props.unit.`,
  "canvas.donut@1":
    `props.datasetRef names the rows; each row is a slice, named by its first field and sized by its first numeric field. ` +
    `Optional props.title.`,
  "canvas.table@1":
    `props.datasetRef names the rows. Optional props.columns (the fields in display order, or {key,label,type} objects) ` +
    `and props.title.`,
};

/** What the model is told about each chart's props. */
const XY_CHART_NOTES: Readonly<Record<string, string>> = {
  [AREA_CHART.id]:
    `props.datasetRef names a dataset on this node; props.x is the field on the x axis (text categories in row order, or ` +
    `numbers that rise row by row) and props.y is 1-${String(MAX_CHART_SERIES)} numeric fields, each drawn as a series. ` +
    `Name every field exactly as the rows spell it: nothing is guessed. Optional props.labels ({"<field>":"<what to call it>"}), ` +
    `props.unit, props.title, and props.stacked:true to stack the series (no negative values then). ` +
    `A chart draws the first ${String(MAX_CHART_POINTS)} rows and says how many it left out.`,
  [SCATTER_CHART.id]:
    `props.datasetRef names a dataset on this node; props.x is a numeric field and props.y is 1-${String(MAX_CHART_SERIES)} numeric ` +
    `fields, each drawn as its own series of points against x. Name every field exactly as the rows spell it: nothing is guessed. ` +
    `Optional props.pointLabel (a field other than x and y that names each point), props.labels ({"<field>":"<what to call it>"}), props.unit (y), ` +
    `props.xUnit and props.title. A chart draws the first ${String(MAX_CHART_POINTS)} rows and says how many it left out.`,
};

/**
 * The area and scatter charts.
 *
 * The rows are read here, before an instance exists, so a field the model named that the rows do not have, or a value
 * that is not a number, is refused in the same turn with the host's reason rather than drawn as an empty or zeroed
 * chart. Each chart is placed with the one view binding its legend and points write through; the binding is a view
 * operation, so it reads and re-renders and never acts outside the node's own state.
 */
function xyChartViews(deps: WidgetDeps): ViewDescriptor[] {
  return [AREA_CHART, SCATTER_CHART].map((definition) => ({
    id: definition.id,
    label: definition.semanticDescription,
    notes: XY_CHART_NOTES[definition.id] ?? "",
    shownText:
      `Shown: ${definition.id}, drawn from the dataset as it is now. A person can hide series and select a point; ` +
      `what they chose is in the chart's widget state.`,
    build: (request) => {
      const kind = XY_CHART_KIND[definition.id];
      if (kind === undefined) throw new Error(`${definition.id} is not an area or scatter chart`);
      const full = validateProps(definition, request.props);
      if (!full.ok) throw new Error(`${definition.id} has props that do not fit its schema: ${full.problems.join(", ")}`);
      const own = xyChartProblems(kind, request.props);
      if (own.length > 0) throw new Error(`${definition.id} cannot be shown: ${own.join("; ")}`);
      const chart = readXyChart(kind, request.props);
      if (chart === undefined) throw new Error(`${definition.id} cannot be shown: its props do not describe a chart`);

      const dataset = getDatasetForPrincipal(deps.db, chart.datasetRef, request.principal.principalId);
      if (dataset === undefined) {
        throw new Error(`${definition.id} cannot be shown: dataset "${chart.datasetRef}" is not on this node, or is not yours to read`);
      }
      const document = typeof dataset.document === "object" && dataset.document !== null ? (dataset.document as Record<string, unknown>) : {};
      const rows = Array.isArray(document.rows) ? (document.rows as unknown[]) : [];
      const columns = Array.isArray(document.columns) ? (document.columns as unknown[]) : undefined;
      const problems = xyChartProblems(kind, request.props, rows, columns);
      if (problems.length > 0) throw new Error(`${definition.id} cannot be shown: ${problems.join("; ")}`);

      const packageDigest = definitionDigest(definition);
      // The chart's own words are its text alternative: series, ranges and how many rows it drew, from the rows it read.
      const textAlternative = keptText(definition.id, "", xyChartText(chart, xyChartData(chart, rows)));
      const { snapshot } = placeInstance(deps, {
        definition,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props: request.props,
        bind: (instanceId) => {
          const compiled = compileActionBinding({
            bindingId: deps.newId("act"),
            instance: {
              instanceId,
              ownerNodeId: deps.nodeId,
              definitionRef: { id: definition.id, version: definition.version, packageDigest },
              actionBindingRevision: 1,
            },
            packageGeneration: packageDigest,
            label: "Chart view",
            proposal: { kind: "view", operation: XY_CHART_VIEW_OPERATION, args: {} },
            inputSchema: { type: "object" },
            allowedDataRefs: [chart.datasetRef],
            fixedConstraints: {},
            // A view operation reads and re-renders; it writes nothing outside the node's own state.
            effectCategory: "read",
            requiresApproval: false,
            limits: {},
            bindingDigest: `sha256:${XY_CHART_VIEW_OPERATION}:${instanceId}`,
            at: deps.now(),
            knownCapabilities: new Set(),
          });
          if (!compiled.ok) throw new Error(compiled.message);
          return compiled.binding;
        },
        messageId: request.messageId,
        textAlternative,
        presentationRef: `catalog:${definition.id}`,
      });
      return { type: "surface", definitionRef: { id: definition.id, version: definition.version }, snapshot };
    },
  }));
}

/**
 * The calendar.
 *
 * The month, the timezone and the dataset are checked here, before an instance exists, so a calendar that would open on
 * no month, in a timezone this node cannot place instants in, or over rows that are not the person's is refused in the
 * same turn with the reason. It is placed with the one view binding its view switcher, days and events write through;
 * the binding is a view operation, so it reads and re-renders and never changes an event. Adding, moving or removing an
 * event stays the capability of whatever owns the events.
 */
function calendarView(deps: WidgetDeps): ViewDescriptor {
  const definition = CALENDAR;
  return {
    id: definition.id,
    label: definition.semanticDescription,
    notes:
      `props.datasetRef names a dataset on this node whose rows are events: {title, startsAt, endsAt} with ISO instants, or ` +
      `{title, allDay:true, startDate, endDate} with endDate the day after the last day, or {title, date}; eventId and ` +
      `timezone are optional. props.month is YYYY-MM; props.timezone (an IANA name, default UTC) is the one the events are ` +
      `shown in; optional props.view (${CALENDAR_VIEWS.join(", ")}) is the view it opens in, and props.title. ` +
      `The calendar reads the first ${String(MAX_CALENDAR_EVENTS)} rows. It shows events; it does not add or change them.`,
    shownText:
      `Shown: ${definition.id}, drawn from the dataset as it is now. A person can switch between month, week and agenda ` +
      `and select a day or an event; what they chose is in the calendar's widget state.`,
    build: (request) => {
      const full = validateProps(definition, request.props);
      if (!full.ok) throw new Error(`${definition.id} has props that do not fit its schema: ${full.problems.join(", ")}`);
      const month = typeof request.props.month === "string" ? request.props.month : "";
      if (!/^\d{4}-\d{2}$/.test(month) || monthDates(month).length === 0) {
        throw new Error(`${definition.id} cannot be shown: props.month "${month}" is not a month in YYYY-MM form`);
      }
      const timeZone = request.props.timezone ?? "UTC";
      if (!isKnownTimeZone(timeZone)) {
        throw new Error(`${definition.id} cannot be shown: props.timezone "${String(timeZone)}" is not a timezone this node knows`);
      }
      const datasetRef = String(request.props.datasetRef);
      const dataset = getDatasetForPrincipal(deps.db, datasetRef, request.principal.principalId);
      if (dataset === undefined) {
        throw new Error(`${definition.id} cannot be shown: dataset "${datasetRef}" is not on this node, or is not yours to read`);
      }
      const document = typeof dataset.document === "object" && dataset.document !== null ? (dataset.document as Record<string, unknown>) : {};
      const rows = Array.isArray(document.rows) ? (document.rows as unknown[]) : [];
      const read = readCalendarEvents(rows, timeZone);
      const title = typeof request.props.title === "string" && request.props.title.trim() !== "" ? request.props.title : undefined;

      const packageDigest = definitionDigest(definition);
      // The calendar's own words are its text alternative: each event of the month and when it is, from the rows it read.
      const textAlternative = keptText(definition.id, "", calendarText({ month, timeZone, ...(title === undefined ? {} : { title }) }, read));
      const { snapshot } = placeInstance(deps, {
        definition,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props: request.props,
        bind: (instanceId) =>
          calendarViewBinding(deps, {
            instanceId,
            definitionRef: { id: definition.id, version: definition.version, packageDigest },
            datasetRef,
          }),
        messageId: request.messageId,
        textAlternative,
        presentationRef: `catalog:${definition.id}`,
      });
      return { type: "surface", definitionRef: { id: definition.id, version: definition.version }, snapshot };
    },
  };
}
/** The node's own display timezone, or UTC when the platform names none. */
function nodeTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/**
 * The timezone a timeline without one is placed in: the node's own, when it is a name the timeline's schema accepts
 * and this node can place instants in, and UTC otherwise.
 *
 * Written into the stored props rather than left for each reader to guess, so the node's semantic document, its text
 * alternative and the page all group entries into the same days.
 */
function timelineTimeZone(zone: string): string {
  return zone.length <= MAX_TIMELINE_TIMEZONE && new RegExp(TIMELINE_TIMEZONE_PATTERN).test(zone) && isKnownTimeZone(zone) ? zone : "UTC";
}

/**
 * A note: words the person edits and saves.
 *
 * It is placed with the one view binding its Save writes through. What they type before saving is their draft, kept by
 * the node for them and never shown to the model; what they saved is in the note's widget state.
 */
function noteView(deps: WidgetDeps): ViewDescriptor {
  const definition = NOTE;
  return {
    id: definition.id,
    label: definition.semanticDescription,
    notes:
      `props.title is the note's name (at most 120 characters); optional props.body is its starting text, plain, at most ` +
      `${String(NOTE_BODY_MAX)} characters. The person can edit it and press Save; you read what they saved in the note's ` +
      `widget state, never what they are still typing.`,
    shownText: `Shown: ${definition.id}. The person can edit it and press Save.`,
    build: (request) => {
      const checked = validateProps(definition, request.props);
      if (!checked.ok) throw new Error(`${definition.id} has props that do not fit its schema: ${checked.problems.join(", ")}`);
      const packageDigest = definitionDigest(definition);
      const body = typeof request.props.body === "string" ? request.props.body : "";
      const textAlternative = keptText(
        definition.id,
        request.caption,
        `${String(request.props.title)}${body === "" ? "" : `\n${body}`}`,
      );
      const { snapshot } = placeInstance(deps, {
        definition,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props: request.props,
        bind: (instanceId) =>
          noteSaveBinding(deps, { instanceId, definitionRef: { id: definition.id, version: definition.version, packageDigest } }),
        messageId: request.messageId,
        textAlternative,
        presentationRef: `catalog:${definition.id}`,
      });
      return { type: "surface", definitionRef: { id: definition.id, version: definition.version }, snapshot };
    },
  };
}

/**
 * The activity timeline.
 *
 * Everything it shows is in its props, so the props are held to the timeline's whole rule set here, before an instance
 * exists: a time that is not a real ISO 8601 instant with an offset or a date, an id used twice, an unknown tone, too many
 * entries or too much text, or a hidden character is refused in the same turn with the reason, and nothing is left
 * behind. It is placed with the one view binding a selection writes through; the binding is a view operation, so it
 * re-renders and never changes an entry.
 */
function timelineView(deps: WidgetDeps, timezone: () => string): ViewDescriptor {
  const definition = TIMELINE;
  return {
    id: definition.id,
    label: definition.semanticDescription,
    notes:
      `props.entries is a list of at most ${String(MAX_TIMELINE_ENTRIES)} entries {"id","at","title","description"?,"actor"?,"tone"?}: ` +
      `each id is unique; "at" is an ISO 8601 instant with an offset (2026-09-30T09:15:00+07:00 or ...Z) or a date (2026-09-30) ` +
      `for an all-day entry; title is one line of at most ${String(MAX_TIMELINE_TITLE)} characters; description is plain text of at ` +
      `most ${String(MAX_TIMELINE_DESCRIPTION)}; actor names who did it in at most ${String(MAX_TIMELINE_ACTOR)}; tone is one of ` +
      `${STATUS_TONES.join(", ")} (default neutral). Optional props.order (${TIMELINE_ORDERS.join(", ")}, default newest), ` +
      `props.pageSize (${String(TIMELINE_PAGE_SIZES.min)}-${String(TIMELINE_PAGE_SIZES.max)}, default ${String(TIMELINE_PAGE_SIZES.default)}), ` +
      `props.timezone (an IANA name the entries are grouped into days in; default this node's), props.title, and ` +
      `props.truncated: true when you left entries out. Text is plain: no HTML, links or hidden characters.`,
    shownText:
      `Shown: ${definition.id}, from the entries you gave. A person can page through it and select an entry; ` +
      `what they selected is in the timeline's widget state.`,
    build: (request) => {
      const full = validateProps(definition, request.props);
      if (!full.ok) throw new Error(`${definition.id} has props that do not fit its schema: ${full.problems.join(", ")}`);
      const problems = timelineProblems(request.props);
      if (problems.length > 0) throw new Error(`${definition.id} cannot be shown: ${problems.join("; ")}`);
      const props = request.props.timezone === undefined ? { ...request.props, timezone: timelineTimeZone(timezone()) } : request.props;
      const timeline = readTimeline(props);
      if (timeline === undefined) throw new Error(`${definition.id} cannot be shown: its props do not describe a timeline`);

      const packageDigest = definitionDigest(definition);
      // The timeline's own words are its text alternative: every day and entry it shows, written by the node.
      const textAlternative = keptText(definition.id, "", timelineText(timeline, SNAPSHOT_TEXT_LIMIT));
      const { snapshot } = placeInstance(deps, {
        definition,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props,
        bind: (instanceId) => {
          const compiled = compileActionBinding({
            bindingId: deps.newId("act"),
            instance: {
              instanceId,
              ownerNodeId: deps.nodeId,
              definitionRef: { id: definition.id, version: definition.version, packageDigest },
              actionBindingRevision: 1,
            },
            packageGeneration: packageDigest,
            label: "Timeline selection",
            proposal: { kind: "view", operation: TIMELINE_SELECT_OPERATION, args: {} },
            inputSchema: { type: "object" },
            // Everything the timeline shows is in its props; a selection reads no dataset.
            allowedDataRefs: [],
            fixedConstraints: {},
            effectCategory: "read",
            requiresApproval: false,
            limits: {},
            bindingDigest: `sha256:${TIMELINE_SELECT_OPERATION}:${instanceId}`,
            at: deps.now(),
            knownCapabilities: new Set(),
          });
          if (!compiled.ok) throw new Error(compiled.message);
          return compiled.binding;
        },
        messageId: request.messageId,
        textAlternative,
        presentationRef: `catalog:${definition.id}`,
      });
      return { type: "surface", definitionRef: { id: definition.id, version: definition.version }, snapshot };
    },
  };
}

function treeView(deps: WidgetDeps): ViewDescriptor {
  const definition = TREE;
  return {
    id: definition.id,
    label: definition.semanticDescription,
    notes:
      `props.nodes is a hierarchy of at most ${String(MAX_TREE_NODES)} nodes and ${String(MAX_TREE_DEPTH)} levels; ` +
      `each node has a unique id, a one-line label, optional secondary text, an icon from ${TREE_ICONS.join(", ")}, and children. ` +
      `Optional props.title and props.initiallyExpanded name branches to open. A person can select one node and expand or collapse branches; ` +
      `the selection and open branches are kept in widget state. It reads no files and changes no data.`,
    shownText: `Shown: ${TREE_ID}, a bounded hierarchy from the nodes you gave. Selection and expansion are view state.`,
    build: (request) => {
      const schema = validateProps(definition, request.props);
      if (!schema.ok) throw new Error(`${definition.id} has props that do not fit its schema: ${schema.problems.join(", ")}`);
      const problems = treeProblems(request.props);
      if (problems.length > 0) throw new Error(`${definition.id} cannot be shown: ${problems.join("; ")}`);
      const tree = readTree(request.props);
      if (tree === undefined) throw new Error(`${definition.id} cannot be shown: its props do not describe a hierarchy`);
      const packageDigest = definitionDigest(definition);
      const { snapshot } = placeInstance(deps, {
        definition,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props: request.props,
        messageId: request.messageId,
        textAlternative: keptText(definition.id, "", treeText(tree, SNAPSHOT_TEXT_LIMIT)),
        presentationRef: `catalog:${definition.id}`,
        bind: (instanceId) => {
          const compile = (operation: string, label: string) => compileActionBinding({
            bindingId: deps.newId("act"),
            instance: {
              instanceId,
              ownerNodeId: deps.nodeId,
              definitionRef: { id: definition.id, version: definition.version, packageDigest },
              actionBindingRevision: 1,
            },
            packageGeneration: packageDigest,
            label,
            proposal: { kind: "view", operation, args: {} },
            inputSchema: { type: "object" },
            allowedDataRefs: [],
            fixedConstraints: {},
            effectCategory: "read",
            requiresApproval: false,
            limits: {},
            bindingDigest: `sha256:${operation}:${instanceId}`,
            at: deps.now(),
            knownCapabilities: new Set(),
          });
          const select = compile(TREE_SELECT_OPERATION, "Tree selection");
          const toggle = compile(TREE_TOGGLE_OPERATION, "Tree expansion");
          if (!select.ok) throw new Error(select.message);
          if (!toggle.ok) throw new Error(toggle.message);
          return [select.binding, toggle.binding];
        },
      });
      return { type: "surface", definitionRef: { id: definition.id, version: definition.version }, snapshot };
    },
  };
}

/**
 * A diagram from nodes and edges, or from a Mermaid flowchart read on the node into the same nodes and edges.
 *
 * What is stored is the model either way: the Mermaid source is read here, refused by name when it uses anything the
 * subset does not read, and dropped, so the page never sees it and Mermaid's renderer is never involved.
 */
function diagramView(deps: WidgetDeps): ViewDescriptor {
  const definition = DIAGRAM;
  return {
    id: definition.id,
    label: definition.semanticDescription,
    notes:
      `props.nodes is at most ${String(MAX_DIAGRAM_NODES)} nodes, each {"id","label","shape"?,"group"?} with shape one of ${DIAGRAM_SHAPES.join(", ")}; ` +
      `props.edges is at most ${String(MAX_DIAGRAM_EDGES)} edges {"from","to","label"?,"direction"?: "forward"|"both"|"none"}. ` +
      `Optional props.title, props.layout (${DIAGRAM_LAYOUTS.join(" or ")}; a tree gives each node one parent) and props.direction ("TB" or "LR"). ` +
      `Instead of nodes and edges you may pass props.mermaid, a Mermaid flowchart: only nodes as A[box], A(round), A{diamond}, A((circle)), ` +
      `links -->, --- and <--> with |labels|, one level of subgraph, and accTitle are read; HTML labels, click, style, classDef, %%{init}%% and other diagram types are refused. ` +
      `Labels are plain one-line text. A person can select a node; the selection is kept in widget state. It reads no files and changes no data.`,
    shownText: `Shown: ${DIAGRAM_ID}, a diagram drawn by the host from the nodes and edges you gave. The selected node is view state.`,
    build: (request) => {
      const input = diagramPropsFromInput(request.props);
      if (!input.ok) throw new Error(`${definition.id} cannot be shown: ${input.problems.join("; ")}`);
      const props = input.props as Record<string, unknown>;
      // The diagram's own checks first: they name the count, the node or the character, where the schema says less.
      const problems = diagramProblems(props);
      if (problems.length > 0) throw new Error(`${definition.id} cannot be shown: ${problems.join("; ")}`);
      const schema = validateProps(definition, props);
      if (!schema.ok) throw new Error(`${definition.id} has props that do not fit its schema: ${schema.problems.join(", ")}`);
      const diagram = readDiagram(props);
      if (diagram === undefined) throw new Error(`${definition.id} cannot be shown: its props do not describe a diagram`);
      const packageDigest = definitionDigest(definition);
      const { snapshot } = placeInstance(deps, {
        definition,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props,
        messageId: request.messageId,
        textAlternative: keptText(definition.id, "", diagramText(diagram, SNAPSHOT_TEXT_LIMIT)),
        presentationRef: `catalog:${definition.id}`,
        bind: (instanceId) => {
          const select = compileActionBinding({
            bindingId: deps.newId("act"),
            instance: {
              instanceId,
              ownerNodeId: deps.nodeId,
              definitionRef: { id: definition.id, version: definition.version, packageDigest },
              actionBindingRevision: 1,
            },
            packageGeneration: packageDigest,
            label: "Diagram selection",
            proposal: { kind: "view", operation: DIAGRAM_SELECT_OPERATION, args: {} },
            inputSchema: { type: "object" },
            allowedDataRefs: [],
            fixedConstraints: {},
            effectCategory: "read",
            requiresApproval: false,
            limits: {},
            bindingDigest: `sha256:${DIAGRAM_SELECT_OPERATION}:${instanceId}`,
            at: deps.now(),
            knownCapabilities: new Set(),
          });
          if (!select.ok) throw new Error(select.message);
          return [select.binding];
        },
      });
      return { type: "surface", definitionRef: { id: definition.id, version: definition.version }, snapshot };
    },
  };
}

/**
 * A map of the places the model names, drawn by the host over its offline basemap.
 *
 * The props are checked for what the schema cannot say before anything else — a URL anywhere, an unknown geometry, more
 * features or vertices than a map holds, a hidden character — so the model reads the specific reason rather than a
 * schema's "additional property". It is placed with two view bindings, the selection and the view a person pans to;
 * both are view operations, so neither can cause an effect. Tiles are never named here: whether any are shown is the
 * node's own tile policy, which a person sets.
 */
function mapView(deps: WidgetDeps): ViewDescriptor {
  const definition = MAP;
  return {
    id: definition.id,
    label: definition.semanticDescription,
    notes:
      `props.features is at most ${String(MAX_MAP_FEATURES)} features with ${String(MAX_MAP_VERTICES)} positions in all; ` +
      `each is {"id","label" (one line, at most ${String(MAX_MAP_LABEL)} characters),"description"?,"geometry"} where geometry is ` +
      `{"type":"Point","coordinates":[lon,lat]}, {"type":"LineString","coordinates":[[lon,lat],...]} or ` +
      `{"type":"Polygon","coordinates":[[[lon,lat],...,the first position again]]} in WGS84 degrees, longitude first. ` +
      `Optional props.title and props.view {"center":[lon,lat],"zoom":0-${String(MAP_MAX_ZOOM)}}; without a view the map fits every feature. ` +
      `Props carry no URL of any kind: the basemap is offline and any tiles come only from the node's own tile policy. ` +
      `A person can pan, zoom and select one feature; those are view state. It reads no files and changes no data.`,
    shownText: `Shown: ${MAP_ID}, the features you gave over an offline basemap. Selection and the map view are view state.`,
    build: (request) => {
      const problems = mapProblems(request.props);
      if (problems.length > 0) throw new Error(`${definition.id} cannot be shown: ${problems.join("; ")}`);
      const schema = validateProps(definition, request.props);
      if (!schema.ok) throw new Error(`${definition.id} has props that do not fit its schema: ${schema.problems.join(", ")}`);
      const map = readMap(request.props);
      if (map === undefined) throw new Error(`${definition.id} cannot be shown: its props do not describe a map`);
      const packageDigest = definitionDigest(definition);
      const { snapshot } = placeInstance(deps, {
        definition,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props: request.props,
        messageId: request.messageId,
        // The map's own words — every feature with where it is — rather than the caption, so a reader without the
        // drawing still has the places.
        textAlternative: keptText(definition.id, "", mapText(map, SNAPSHOT_TEXT_LIMIT)),
        presentationRef: `catalog:${definition.id}`,
        bind: (instanceId) => {
          const compile = (operation: string, label: string) => compileActionBinding({
            bindingId: deps.newId("act"),
            instance: {
              instanceId,
              ownerNodeId: deps.nodeId,
              definitionRef: { id: definition.id, version: definition.version, packageDigest },
              actionBindingRevision: 1,
            },
            packageGeneration: packageDigest,
            label,
            proposal: { kind: "view", operation, args: {} },
            inputSchema: { type: "object" },
            allowedDataRefs: [],
            fixedConstraints: {},
            effectCategory: "read",
            requiresApproval: false,
            limits: {},
            bindingDigest: `sha256:${operation}:${instanceId}`,
            at: deps.now(),
            knownCapabilities: new Set(),
          });
          const select = compile(MAP_SELECT_OPERATION, "Map selection");
          const view = compile(MAP_VIEW_OPERATION, "Map view");
          if (!select.ok) throw new Error(select.message);
          if (!view.ok) throw new Error(view.message);
          return [select.binding, view.binding];
        },
      });
      return { type: "surface", definitionRef: { id: definition.id, version: definition.version }, snapshot };
    },
  };
}

function mediaView(deps: WidgetDeps, definition: WidgetDefinition): ViewDescriptor {
  return {
    id: definition.id,
    label: definition.semanticDescription,
    notes: `${definition.semanticDescription}. Playback and selection state are kept by the host when changed.`,
    shownText: `Shown: ${definition.id}. The host keeps its bounded view state.`,
    build: (request) => {
      const schema = validateProps(definition, request.props);
      if (!schema.ok) throw new Error(`${definition.id} has props that do not fit its schema: ${schema.problems.join(", ")}`);
      const packageDigest = definitionDigest(definition);
      const { snapshot } = placeInstance(deps, {
        definition,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props: request.props,
        messageId: request.messageId,
        textAlternative: keptText(definition.id, request.caption, definition.textFallback),
        presentationRef: `catalog:${definition.id}`,
        bind: (instanceId) => [mediaViewBinding(deps, definition, packageDigest, instanceId)],
      });
      return { type: "surface", definitionRef: { id: definition.id, version: definition.version }, snapshot };
    },
  };
}

/** The one view binding every media widget holds: its bounded view state (`media.view`), written by the host. */
export function mediaViewBinding(
  deps: WidgetDeps,
  definition: WidgetDefinition,
  packageDigest: string,
  instanceId: string,
): ActionBinding {
  const result = compileActionBinding({
    bindingId: deps.newId("act"),
    instance: {
      instanceId,
      ownerNodeId: deps.nodeId,
      definitionRef: { id: definition.id, version: definition.version, packageDigest },
      actionBindingRevision: 1,
    },
    packageGeneration: packageDigest,
    label: "Media view state",
    proposal: { kind: "view", operation: MEDIA_VIEW_OPERATION, args: {} },
    inputSchema: { type: "object" },
    allowedDataRefs: [],
    fixedConstraints: {},
    effectCategory: "read",
    requiresApproval: false,
    limits: {},
    bindingDigest: `sha256:${MEDIA_VIEW_OPERATION}:${instanceId}`,
    at: deps.now(),
    knownCapabilities: new Set(),
  });
  if (!result.ok) throw new Error(result.message);
  return result.binding;
}

function boardView(deps: WidgetDeps, bindingDeps: (() => ActionBindingDeps) | undefined): ViewDescriptor {
  return {
    id: BOARD.id,
    label: BOARD.semanticDescription,
    notes:
      `props.columns is 1-${String(MAX_BOARD_COLUMNS)} of {id,title,limit?}; props.cards is up to ${String(MAX_BOARD_CARDS)} of {id,columnId,title,description?,labels?,assignee?}. ` +
      `Card and column ids are unique. An optional props.action must be an invoke proposal that receives selected-event fields ` +
      `cardId, fromColumnId, toColumnId and position. Without it, moves change only this board's view state.`,
    shownText: `Shown: ${BOARD.id}. Moves change the view order; when an invoke action is bound, a move is pending until that action answers.`,
    build: (request) => {
      const { action, ...props } = request.props;
      const full = validateProps(BOARD, props);
      if (!full.ok) throw new Error(`${BOARD.id} has props that do not fit its schema: ${full.problems.join(", ")}`);
      const problems = boardProblems(props);
      if (problems.length > 0) throw new Error(`${BOARD.id} cannot be shown: ${problems.join("; ")}`);
      const board = readBoard(props);
      if (board === undefined) throw new Error(`${BOARD.id} cannot be shown: its props do not describe a board`);
      if (action !== undefined && (typeof action !== "object" || action === null || (action as { kind?: unknown }).kind !== "invoke")) {
        throw new Error(`${BOARD.id} only accepts an invoke action for externally bound moves`);
      }
      const packageDigest = definitionDigest(BOARD);
      const compiledExternal = action === undefined ? undefined : (() => {
        if (bindingDeps === undefined) throw new Error(`this node cannot bind an action to ${BOARD.id}`);
        const result = compileWidgetAction(bindingDeps(), {
          definitionRef: { id: BOARD.id, version: BOARD.version, packageDigest },
          label: "Board move",
          action,
          ownerPrincipalId: request.principal.principalId,
          carries: {
            source: "selected-event",
            noun: "board move",
            keys: ["cardId", "fromColumnId", "toColumnId", "position"],
            schema: () => ({ type: "object", additionalProperties: false, properties: {
              cardId: { type: "string", enum: board.cards.map((card) => card.id) },
              fromColumnId: { type: "string", enum: board.columns.map((column) => column.id) },
              toColumnId: { type: "string", enum: board.columns.map((column) => column.id) },
              position: { type: "integer", minimum: 0, maximum: MAX_BOARD_CARDS },
            }, required: ["cardId", "fromColumnId", "toColumnId", "position"] }),
          },
        });
        if (!result.ok) throw new Error(result.message);
        return result;
      })();
      const { snapshot } = placeInstance(deps, {
        definition: BOARD,
        packageDigest,
        ownerPrincipalId: request.principal.principalId,
        props,
        bind: (instanceId) => {
          const viewBindings = [BOARD_MOVE_OPERATION, BOARD_APPROVAL_OPERATION, BOARD_RESOLVE_OPERATION, BOARD_ACKNOWLEDGE_OPERATION].map((operation) => {
            const result = compileActionBinding({
              bindingId: deps.newId("act"),
              instance: { instanceId, ownerNodeId: deps.nodeId, definitionRef: { id: BOARD.id, version: BOARD.version, packageDigest }, actionBindingRevision: 1 },
              packageGeneration: packageDigest,
              label: operation,
              proposal: { kind: "view", operation, args: {} },
              inputSchema: { type: "object", additionalProperties: true },
              allowedDataRefs: [], fixedConstraints: {}, effectCategory: "read", requiresApproval: false, limits: {},
              bindingDigest: `sha256:${operation}:${instanceId}`, at: deps.now(), knownCapabilities: new Set(),
            });
            if (!result.ok) throw new Error(result.message);
            return result.binding;
          });
          return [...viewBindings, ...(compiledExternal === undefined ? [] : [compiledExternal.bindTo(instanceId)])];
        },
        messageId: request.messageId,
        textAlternative: keptText(BOARD.id, "", boardText(board, { order: Object.fromEntries(board.columns.map((column) => [column.id, board.cards.filter((card) => card.columnId === column.id).map((card) => card.id)])) })),
        presentationRef: `catalog:${BOARD.id}`,
      });
      return { type: "surface", definitionRef: { id: BOARD.id, version: BOARD.version }, snapshot };
    },
  };
}
