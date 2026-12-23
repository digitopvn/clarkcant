import {
  AS_OF_PATTERN,
  type ArtifactViewerKind,
  CHOICE_KINDS,
  DIFF_LINE_KINDS,
  INPUT_KINDS,
  LANGUAGE_PATTERN,
  LIST_PAGE_SIZES,
  MAX_CODE_CHARS,
  MAX_DETAIL_ITEMS,
  MAX_DIFF_FILES,
  MAX_DIFF_HUNKS,
  MAX_DIFF_LINE_CHARS,
  MAX_DIFF_LINES,
  MAX_FIELD_OPTIONS,
  MAX_FORM_FIELDS,
  MAX_LIST_ITEMS,
  MAX_PROGRESS_STEPS,
  MAX_START_LINE,
  MAX_TEXT_LENGTH,
  MEDIA_TYPE_PATTERN,
  ONE_LINE_PATTERN,
  ONE_LINE_REQUIRED_PATTERN,
  STATUS_TONES,
  STEP_STATUSES,
  type StatusCardKind,
  type WidgetDefinition,
  AREA_CHART_ID,
  CALENDAR_ID,
  CALENDAR_STATE_MIGRATIONS,
  CALENDAR_STATE_VERSION,
  CALENDAR_VIEWS,
  CALENDAR_VIEW_OPERATION,
  MEDIA_STATE_VERSION,
  MEDIA_SELECTION_MIGRATION,
  MEDIA_VIDEO_MIGRATION,
  MEDIA_VIEW_OPERATION,
  AUDIO_MIME_TYPES,
  DOCUMENT_MIME_TYPES,
  DOCUMENT_PAGE_MIGRATION,
  HOST_FILE_REF_PATTERN,
  MAX_DOCUMENT_PAGES,
  MEDIA_CONTENT_LIMITS,
  MAX_EVENT_KEY,
  MAX_TIMELINE_ACTOR,
  MAX_TIMELINE_DESCRIPTION,
  MAX_TIMELINE_ENTRIES,
  MAX_TIMELINE_ID,
  MAX_TIMELINE_TIMEZONE,
  MAX_TIMELINE_TITLE,
  MULTI_LINE_PATTERN,
  TIMELINE_AT_PATTERN,
  TIMELINE_ID,
  TIMELINE_ORDERS,
  TIMELINE_PAGE_SIZES,
  TIMELINE_SELECT_OPERATION,
  TIMELINE_TIMEZONE_PATTERN,
  MAX_TREE_DEPTH,
  MAX_TREE_LABEL,
  MAX_TREE_NODES,
  MAX_TREE_SECONDARY,
  MAX_TREE_ID,
  TREE_ID,
  TREE_ICONS,
  timelineProblems,
  treeProblems,
  DIAGRAM_DIRECTIONS,
  DIAGRAM_EDGE_DIRECTIONS,
  DIAGRAM_ID,
  DIAGRAM_ID_PATTERN,
  DIAGRAM_LAYOUTS,
  DIAGRAM_SELECT_OPERATION,
  DIAGRAM_SHAPES,
  MAX_DIAGRAM_EDGE_LABEL,
  MAX_DIAGRAM_EDGES,
  MAX_DIAGRAM_GROUP,
  MAX_DIAGRAM_ID,
  MAX_DIAGRAM_LABEL,
  MAX_DIAGRAM_NODES,
  MAX_DIAGRAM_TITLE,
  diagramProblems,
  MAP_GEOMETRY_TYPES,
  MAP_ID,
  MAP_MAX_ZOOM,
  MAP_MIN_ZOOM,
  MAP_SELECT_OPERATION,
  MAP_VIEW_OPERATION,
  MAX_MAP_DESCRIPTION,
  MAX_MAP_FEATURES,
  MAX_MAP_ID,
  MAX_MAP_LABEL,
  MAX_MAP_TITLE,
  mapProblems,
  BOARD_ID,
  BOARD_MOVE_OPERATION,
  MAX_BOARD_COLUMNS,
  MAX_BOARD_CARDS,
  MAX_BOARD_ID,
  MAX_BOARD_TITLE,
  MAX_BOARD_DESCRIPTION,
  MAX_BOARD_ASSIGNEE,
  MAX_BOARD_LABELS,
  MAX_BOARD_LABEL,
  BOARD_LABEL_TONES,
  MAX_CHART_POINTS,
  MAX_CHART_SERIES,
  MAX_FIELD_NAME,
  MAX_SERIES_LABEL,
  SCATTER_CHART_ID,
  XY_CHART_KIND,
  XY_CHART_VIEW_OPERATION,
  artifactViewerProblems,
  checkField,
  checkFieldValue,
  checkFields,
  checkListItems,
  fieldFromProps,
  parseFields,
  parseListItems,
  statusCardProblems,
  xyChartProblems,
} from "@clarkcant/contracts";

import { PICKS, SKETCH, TRACK } from "./composition-widgets.ts";

/**
 * Data canvas pack: the catalog widget descriptors used for charts, tables, maps and
 * timelines over dataset references.
 *
 * Widgets take opaque dataset references rather than inline rows, so a large result
 * set never enters the conversation transcript and freshness can be reported next to
 * the view that depends on it.
 */

const datasetProp = {
  type: "string",
  description: "Opaque dataset reference resolved by the host, never an inline row set",
};

function chart(id: string, summary: string): WidgetDefinition {
  return {
    id,
    version: "1.0.0",
    renderer: "catalog",
    propsSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        title: { type: "string", maxLength: 200 },
        datasetRef: datasetProp,
        series: { type: "array", items: { type: "string" }, maxItems: 8 },
        unit: { type: "string", maxLength: 40 },
        timezone: { type: "string", maxLength: 60 },
      },
      required: ["datasetRef"],
    },
    eventSchemas: { "series.toggle": { type: "object" } },
    stateSchema: { type: "object", properties: { hiddenSeries: { type: "array" } } },
    stateVersion: 1,
    semanticDescription: summary,
    requestedCapabilities: [],
    sizing: { compact: true, expanded: true, minHeight: 180 },
    textFallback: `${summary} (the dataset is displayed as text when the chart cannot be rendered)`,
    effectCategories: ["read"],
    datasetRefs: [],
  };
}

export const LINE_CHART = chart("canvas.line@1", "Line chart over a dataset reference");
export const BAR_CHART = chart("canvas.bar@1", "Bar chart over a dataset reference");
export const DONUT_CHART = chart("canvas.donut@1", "Donut chart over a dataset reference");

const tableColumnKey = { type: "string", minLength: 1, maxLength: 200 };

const tableSortSchema = {
  type: "object",
  additionalProperties: false,
  properties: { column: tableColumnKey, direction: { type: "string", enum: ["asc", "desc"] } },
  required: ["column", "direction"],
};

const tableFiltersSchema = {
  type: "object",
  description: "Exact-match filters by field; values are strings, numbers, booleans or null (empty)",
  additionalProperties: { type: ["string", "number", "boolean", "null"] },
  maxProperties: 20,
};

/**
 * A table.
 *
 * Every property after `datasetRef` is optional and was added without changing the id, so a
 * `canvas.table@1` written before them still renders as it did. The view (sort, search,
 * filters, page, totals) is computed by `tableView` in `@clarkcant/contracts`, which the node
 * runs too: an export is a host route that re-reads the instance's own dataset and writes
 * the rows the person was looking at, with formula injection defused by the host rather
 * than by an in-widget implementation.
 */
export const TABLE: WidgetDefinition = {
  id: "canvas.table@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string", maxLength: 200 },
      datasetRef: datasetProp,
      pageSize: { type: "number", minimum: 5, maximum: 200, multipleOf: 1, default: 25 },
      columns: {
        type: "array",
        description: "Columns in display order; when absent, the first row's fields are shown",
        maxItems: 40,
        items: {
          oneOf: [
            tableColumnKey,
            {
              type: "object",
              additionalProperties: false,
              properties: {
                key: tableColumnKey,
                label: { type: "string", maxLength: 120 },
                type: { type: "string", enum: ["text", "number", "date", "datetime", "boolean"] },
                format: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    decimals: { type: "number", minimum: 0, maximum: 6, multipleOf: 1 },
                    unit: { type: "string", maxLength: 16 },
                    style: { type: "string", enum: ["percent"] },
                  },
                },
                align: { type: "string", enum: ["start", "center", "end"] },
              },
              required: ["key"],
            },
          ],
        },
      },
      rowIdField: {
        type: "string",
        maxLength: 200,
        description: "Field holding a stable row id; defaults to `id`, else rows are identified by position",
      },
      selection: { type: "string", enum: ["none", "single", "multi"], default: "single" },
      totals: {
        type: "array",
        maxItems: 40,
        items: {
          type: "object",
          additionalProperties: false,
          properties: { column: tableColumnKey, fn: { type: "string", enum: ["sum", "avg", "min", "max", "count"] } },
          required: ["column", "fn"],
        },
      },
      searchable: { type: "boolean" },
    },
    required: ["datasetRef"],
  },
  eventSchemas: {
    "row.select": {
      type: "object",
      description: "The selected rows by id; row contents never travel in the event",
      additionalProperties: false,
      properties: { rowIds: { type: "array", items: { type: "string", maxLength: 200 }, maxItems: 64 } },
      required: ["rowIds"],
    },
    "export.requested": {
      type: "object",
      description: "Asks the host for a CSV of the current view; the host reads the dataset itself",
      additionalProperties: false,
      properties: {
        sort: tableSortSchema,
        query: { type: "string", maxLength: 200 },
        filters: tableFiltersSchema,
        columns: { type: "array", items: tableColumnKey, maxItems: 40 },
      },
    },
  },
  stateSchema: {
    type: "object",
    properties: {
      sort: tableSortSchema,
      page: { type: "number", minimum: 1, multipleOf: 1 },
      query: { type: "string", maxLength: 200 },
      filters: tableFiltersSchema,
      selectedIds: { type: "array", items: { type: "string", maxLength: 200 }, maxItems: 64 },
    },
  },
  stateVersion: 1,
  semanticDescription:
    "Sortable, filterable and paged table over a dataset reference, with CSV export requested through the host",
  requestedCapabilities: [],
  sizing: { compact: false, expanded: true, minHeight: 240 },
  textFallback: "A table is displayed as text when it cannot be rendered.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/* ------------------------------------------------------------------ *
 * Composite surface
 * ------------------------------------------------------------------ */

/**
 * The host container.
 *
 * One logical instance holding several leaf sections. It owns no data and no actions of its own:
 * its props name the composition document the host compiled, and the document names the leaves.
 * That indirection is what keeps the container a layout rather than a widget that happens to be
 * large.
 */
export const OVERVIEW: WidgetDefinition = {
  id: "canvas.overview@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      compositionId: { type: "string", maxLength: 128 },
      templateId: { type: "string", maxLength: 120 },
      period: { type: "string", maxLength: 20 },
      title: { type: "string", maxLength: 200 },
    },
    required: ["compositionId"],
  },
  eventSchemas: {
    "period.change": { type: "object" },
    "date.select": { type: "object" },
    "view.save": { type: "object" },
  },
  stateSchema: {
    type: "object",
    properties: { period: { type: "string" }, selectedDate: { type: "string" } },
  },
  stateVersion: 1,
  semanticDescription:
    "Composed overview of local data: summary metrics, a period selector, a trend chart, a calendar, an image and a save action",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 320 },
  textFallback:
    "An overview of local work data is shown as text when it cannot be rendered: see the summary below each region.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** Summary figures. Values are computed by the host from local records, never invented. */
export const METRICS: WidgetDefinition = {
  id: "canvas.metrics@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      datasetRef: datasetProp,
      title: { type: "string", maxLength: 200 },
      unit: { type: "string", maxLength: 40 },
    },
    required: ["datasetRef"],
  },
  eventSchemas: {},
  sizing: { compact: true, expanded: true, minHeight: 96 },
  semanticDescription: "A row of summary figures over a dataset reference, each with its label and unit",
  requestedCapabilities: [],
  textFallback: "Summary figures are listed as text when the tiles cannot be rendered.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** Period selector. Changing it re-queries the host; it never calls a model. */
export const FILTER: WidgetDefinition = {
  id: "canvas.filter@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      period: { type: "string", maxLength: 20 },
      timezone: { type: "string", maxLength: 60 },
      title: { type: "string", maxLength: 200 },
    },
    required: ["period", "timezone"],
  },
  eventSchemas: { "period.change": { type: "object" } },
  stateSchema: { type: "object", properties: { period: { type: "string" } } },
  stateVersion: 1,
  sizing: { compact: true, expanded: false, minHeight: 48 },
  semanticDescription: "A week/month period selector that re-queries local data",
  requestedCapabilities: [],
  textFallback: "A period selector appears as text: the current period is named in the caption.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * Local calendar.
 *
 * Local events only. Nothing here reads a provider calendar, and the renderer says so rather than
 * letting a user assume a sync that does not exist.
 */
export const CALENDAR: WidgetDefinition = {
  id: CALENDAR_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      datasetRef: datasetProp,
      month: { type: "string", maxLength: 10 },
      timezone: { type: "string", maxLength: 60 },
      title: { type: "string", maxLength: 200 },
      /** The view it opens in; what a person picks after that is the calendar's state. */
      view: { type: "string", enum: [...CALENDAR_VIEWS] },
    },
    required: ["datasetRef", "month"],
  },
  eventSchemas: {
    "date.select": { type: "object" },
    [CALENDAR_VIEW_OPERATION]: {
      type: "object",
      properties: {
        view: { type: "string", enum: [...CALENDAR_VIEWS] },
        selectedDate: { type: "string" },
        selectedEventId: { type: "string" },
      },
    },
  },
  stateSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      view: { type: "string", enum: [...CALENDAR_VIEWS] },
      selectedDate: { type: "string", maxLength: 10 },
      selectedEventId: { type: "string", maxLength: MAX_EVENT_KEY },
    },
  },
  // Version 1 held only the selected day; a state saved then is a month view, which is what the step says.
  stateVersion: CALENDAR_STATE_VERSION,
  stateMigrations: [...CALENDAR_STATE_MIGRATIONS],
  sizing: { compact: true, expanded: true, minHeight: 260 },
  semanticDescription:
    "Local calendar events in a month, week or agenda view, with the selected day's events and a selected event's details",
  requestedCapabilities: [],
  textFallback: "Calendar events are listed as text when the month view cannot be rendered.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** An imported image, served by the host under an opaque reference. */
export const IMAGE: WidgetDefinition = {
  id: "canvas.image@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      imageRef: datasetProp,
      alt: { type: "string", maxLength: 300 },
      title: { type: "string", maxLength: 200 },
    },
    required: ["imageRef", "alt"],
  },
  eventSchemas: {},
  sizing: { compact: true, expanded: true, minHeight: 160 },
  semanticDescription: "A locally imported image, described by its required alt text",
  requestedCapabilities: [],
  textFallback: "An imported image is described in text when it cannot be displayed.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * Several imported images, seen one at a time.
 *
 * The alternative texts are required and paired with the pictures by position, because an image without one is
 * an image some people cannot use at all: the catalog's single-image widget already refuses to be drawn without
 * alt text, and a carousel that did not would be the same failure with more pictures.
 */
export const CAROUSEL: WidgetDefinition = {
  id: "canvas.carousel@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      imageRefs: { type: "array", items: datasetProp, minItems: 1, maxItems: 24 },
      alts: { type: "array", items: { type: "string", maxLength: 300 }, maxItems: 24 },
      title: { type: "string", maxLength: 200 },
    },
    required: ["imageRefs", "alts"],
  },
  eventSchemas: { "media.select": { type: "object", additionalProperties: false, properties: { selectedIndex: { type: "integer", minimum: 0, maximum: 23 } }, required: ["selectedIndex"] } },
  stateSchema: { type: "object", additionalProperties: false, properties: { selectedIndex: { type: "integer", minimum: 0, maximum: 23 } } },
  stateVersion: MEDIA_STATE_VERSION,
  stateMigrations: [MEDIA_SELECTION_MIGRATION],
  sizing: { compact: true, expanded: true, minHeight: 200 },
  semanticDescription: "A set of imported images shown one at a time, each with its own description",
  requestedCapabilities: [],
  textFallback: "The pictures in this set are listed in text when they cannot be displayed.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** The same pictures as a grid, for when seeing them together is the point. */
export const GALLERY: WidgetDefinition = {
  id: "canvas.gallery@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      imageRefs: { type: "array", items: datasetProp, minItems: 1, maxItems: 48 },
      alts: { type: "array", items: { type: "string", maxLength: 300 }, maxItems: 48 },
      title: { type: "string", maxLength: 200 },
    },
    required: ["imageRefs", "alts"],
  },
  eventSchemas: { "media.select": { type: "object", additionalProperties: false, properties: { selectedIndex: { type: "integer", minimum: 0, maximum: 47 } }, required: ["selectedIndex"] } },
  stateSchema: { type: "object", additionalProperties: false, properties: { selectedIndex: { type: "integer", minimum: 0, maximum: 47 } } },
  stateVersion: MEDIA_STATE_VERSION,
  stateMigrations: [MEDIA_SELECTION_MIGRATION],
  sizing: { compact: true, expanded: true, minHeight: 200 },
  semanticDescription: "A grid of imported images, each with its own description",
  requestedCapabilities: [],
  textFallback: "The pictures in this gallery are listed in text when they cannot be displayed.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * A video on YouTube, named by its identifier rather than by a URL.
 *
 * The model supplies the identifier and never the address, so the surface cannot be pointed at an arbitrary
 * page: an embed is a request the reader's browser makes to somebody else's server, and the vocabulary for
 * where it may point is the host's, not the model's.
 */
export const YOUTUBE: WidgetDefinition = {
  id: "canvas.youtube@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      videoId: { type: "string", pattern: "^[A-Za-z0-9_-]{6,20}$" },
      title: { type: "string", maxLength: 200 },
      description: { type: "string", maxLength: 300 },
    },
    required: ["videoId", "title"],
  },
  eventSchemas: {},
  sizing: { compact: true, expanded: true, minHeight: 220 },
  semanticDescription: "A YouTube video, embedded from YouTube when it is displayed",
  requestedCapabilities: [],
  textFallback: "A YouTube video is named in text, with its identifier, when it cannot be embedded.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** What a local video holds and reports: the coalesced playback state, never a stream of clock ticks. */
const VIDEO_PLAYBACK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    status: { type: "string", enum: ["playing", "paused", "ended"] },
    position: { type: "number", minimum: 0 },
    duration: { type: "number", minimum: 0 },
  },
} as const;

/** A video the host holds, served under an opaque reference like an imported image. */
export const VIDEO: WidgetDefinition = {
  id: "canvas.video@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      videoRef: datasetProp,
      alt: { type: "string", maxLength: 300 },
      title: { type: "string", maxLength: 200 },
      posterRef: datasetProp,
    },
    required: ["videoRef", "alt"],
  },
  eventSchemas: { [MEDIA_VIEW_OPERATION]: { ...VIDEO_PLAYBACK_SCHEMA, required: ["status", "position", "duration"] } },
  stateSchema: VIDEO_PLAYBACK_SCHEMA,
  stateVersion: MEDIA_STATE_VERSION,
  stateMigrations: [MEDIA_VIDEO_MIGRATION],
  sizing: { compact: true, expanded: true, minHeight: 220 },
  semanticDescription: "A video the host holds, described by its required description text",
  requestedCapabilities: [],
  textFallback: "A video is described in text when it cannot be played.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * One audio file the node holds, played by the browser's own controls.
 *
 * The props are what the node stored after it checked the source under the media content policy: a host reference the
 * page resolves through its node, never a URL. A model names the source (an ArtifactRef, an attachment, or an https URL
 * the policy allows) and the node fills in the type, size and duration it read from the bytes.
 */
export const AUDIO: WidgetDefinition = {
  id: "canvas.audio@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(200, 1),
      audioRef: { type: "string", pattern: HOST_FILE_REF_PATTERN },
      mimeType: { type: "string", enum: [...AUDIO_MIME_TYPES] },
      durationSeconds: { type: "number", minimum: 0, maximum: MEDIA_CONTENT_LIMITS.maxAudioSeconds },
      sizeBytes: { type: "integer", minimum: 0, maximum: MEDIA_CONTENT_LIMITS.maxAudioBytes },
      sourceOrigin: { type: "string", maxLength: 300, pattern: "^https://[^/?#@\\s]+$" },
      // No pattern, as with a code card's body: a pattern checks at most 1,000 characters, and a transcript may be
      // longer. Hidden characters are kept and shown as markers by the renderer and in what is read aloud.
      transcript: { type: "string", maxLength: MEDIA_CONTENT_LIMITS.maxTranscriptChars },
    },
    required: ["title", "audioRef", "mimeType"],
  },
  eventSchemas: { [MEDIA_VIEW_OPERATION]: { ...VIDEO_PLAYBACK_SCHEMA, required: ["status", "position", "duration"] } },
  stateSchema: VIDEO_PLAYBACK_SCHEMA,
  stateVersion: MEDIA_STATE_VERSION,
  stateMigrations: [MEDIA_VIDEO_MIGRATION],
  sizing: { compact: true, expanded: true, minHeight: 96 },
  semanticDescription: "An audio file the node holds, with native controls and an optional transcript",
  requestedCapabilities: [],
  textFallback: "An audio file is named in text, with its transcript when it has one, when it cannot be played.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * A read-only text preview of a PDF or text file the node holds.
 *
 * The node recovers the text and stores it bounded and already split into pages; the page draws those pages as text and
 * never the file itself, so nothing in a document can run in the reader's browser.
 */
export const DOCUMENT: WidgetDefinition = {
  id: "canvas.document@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(200),
      name: oneLineProp(255, 1),
      mimeType: { type: "string", enum: [...DOCUMENT_MIME_TYPES] },
      documentRef: { type: "string", pattern: HOST_FILE_REF_PATTERN },
      pages: {
        type: "array",
        minItems: 1,
        maxItems: MAX_DOCUMENT_PAGES,
        items: { type: "string", maxLength: MEDIA_CONTENT_LIMITS.documentPageChars },
      },
      sourcePages: { type: "integer", minimum: 1, maximum: 100_000 },
      totalChars: { type: "integer", minimum: 0 },
      truncated: { type: "boolean" },
    },
    required: ["name", "mimeType", "documentRef", "pages", "totalChars", "truncated"],
  },
  eventSchemas: {
    [MEDIA_VIEW_OPERATION]: {
      type: "object",
      additionalProperties: false,
      properties: { page: { type: "integer", minimum: 0, maximum: MAX_DOCUMENT_PAGES - 1 } },
      required: ["page"],
    },
  },
  stateSchema: {
    type: "object",
    additionalProperties: false,
    properties: { page: { type: "integer", minimum: 0, maximum: MAX_DOCUMENT_PAGES - 1 } },
  },
  stateVersion: MEDIA_STATE_VERSION,
  stateMigrations: [DOCUMENT_PAGE_MIGRATION],
  sizing: { compact: true, expanded: true, minHeight: 200 },
  semanticDescription: "A paged text preview of a PDF or text file the node holds",
  requestedCapabilities: [],
  textFallback: "A document is named in text when its preview cannot be shown.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * The M1 call to action, which could only save the current view and pin it.
 *
 * Superseded by `canvas.action@1` for anything a model places. It stays in `WIDGETS` because the composed overview
 * still uses it for its save region, and because every message that already shows one must keep rendering; it is
 * left out of the view vocabulary in the runtime, which is what stops new ones being asked for.
 */
export const CTA: WidgetDefinition = {
  id: "canvas.cta@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", maxLength: 120 },
      actionId: { type: "string", maxLength: 128 },
      description: { type: "string", maxLength: 300 },
    },
    required: ["label", "actionId"],
  },
  eventSchemas: { "view.save": { type: "object" } },
  sizing: { compact: true, expanded: true, minHeight: 56 },
  semanticDescription: "A single call to action that saves the current view; it starts no task",
  requestedCapabilities: [],
  textFallback: "An action was offered here. It is available again when the surface can be rendered.",
  effectCategories: ["local-write"],
  datasetRefs: [],
};

/** The icons an action may show: a closed set, so a model names one and never supplies a picture. */
export const ACTION_ICONS = ["none", "play", "send", "save", "add", "refresh", "open", "check"] as const;

/**
 * One button, bound by the host to one action.
 *
 * What the button does is not in its props. A model asks for the action alongside the props, the host compiles it into
 * a binding — `view`, `invoke`, `agent` or `workflow` — and keeps it; the renderer is told only what to show and whether
 * the binding can run now. That is what lets one renderer draw every kind without knowing any of them, and what stops a
 * stored prop from introducing an action after the fact.
 */
export const ACTION: WidgetDefinition = {
  id: "canvas.action@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, maxLength: 120 },
      description: { type: "string", maxLength: 300 },
      emphasis: { type: "string", enum: ["primary", "secondary"] },
      icon: { type: "string", enum: [...ACTION_ICONS] },
    },
    required: ["label"],
  },
  eventSchemas: { activate: { type: "object" } },
  sizing: { compact: true, expanded: true, minHeight: 56 },
  semanticDescription:
    "One button bound to one action the host runs: pinning this view, a package service capability, a new request to Clark, or a workflow",
  requestedCapabilities: [],
  textFallback: "An action was offered here. It can be used again when the button can be shown.",
  // A button can be bound to anything the node can run; the binding carries the category that actually applies.
  effectCategories: ["read", "local-write", "external-write", "destructive", "financial", "communication", "media-capture"],
  datasetRefs: [],
};

/* ------------------------------------------------------------------ *
 * Things a person fills in or picks from
 *
 * A choice, an input and a search box hold their value on the page; a form sends its values to the one action the host
 * bound to it, and a list may send the item a person picked. Neither the form nor the list learns what that action is:
 * like the action button, each is told only what to show and whether its binding can run now. The rules for a value
 * live in `@clarkcant/contracts` (`checkFieldValue`), which the node runs again before anything is sent on.
 * ------------------------------------------------------------------ */

const optionsSchema = {
  type: "array",
  maxItems: MAX_FIELD_OPTIONS,
  items: {
    type: "object",
    additionalProperties: false,
    properties: { value: { type: "string", minLength: 1, maxLength: 120 }, label: { type: "string", minLength: 1, maxLength: 120 } },
    required: ["value", "label"],
  },
};

/** What describes one field, beside its kind; shared by the standalone choice and input and by each field of a form. */
const fieldShape = {
  label: { type: "string", minLength: 1, maxLength: 120 },
  help: { type: "string", maxLength: 300 },
  placeholder: { type: "string", maxLength: 120 },
  options: optionsSchema,
  min: { type: "number" },
  max: { type: "number" },
  step: { type: "number", exclusiveMinimum: 0 },
  minLength: { type: "integer", minimum: 0, maximum: MAX_TEXT_LENGTH },
  maxLength: { type: "integer", minimum: 1, maximum: MAX_TEXT_LENGTH },
  multiline: { type: "boolean" },
};

/** Chips, a select, a multi-select, radio buttons, a checkbox or a toggle, holding its value on the page. */
export const CHOICE: WidgetDefinition = {
  id: "canvas.choice@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      label: fieldShape.label,
      kind: { type: "string", enum: [...CHOICE_KINDS] },
      help: fieldShape.help,
      options: optionsSchema,
      value: { description: "The value it starts with: an option's value, a list of them, or true/false" },
    },
    required: ["label", "kind"],
  },
  eventSchemas: { "choice.change": { type: "object" } },
  stateSchema: { type: "object", properties: { value: {} } },
  stateVersion: 1,
  sizing: { compact: true, expanded: false, minHeight: 48 },
  semanticDescription: "A choice a person makes: chips, a select, a multi-select, radio buttons, a checkbox or a toggle",
  requestedCapabilities: [],
  textFallback: "A choice appears as text: its label and the options it offers.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** A text, number, date, date-range, time or slider input, holding its value on the page. */
export const INPUT: WidgetDefinition = {
  id: "canvas.input@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      ...fieldShape,
      kind: { type: "string", enum: [...INPUT_KINDS] },
      value: { description: "The value it starts with" },
    },
    required: ["label", "kind"],
  },
  eventSchemas: { "input.change": { type: "object" } },
  stateSchema: { type: "object", properties: { value: {} } },
  stateVersion: 1,
  sizing: { compact: true, expanded: false, minHeight: 48 },
  semanticDescription: "One value a person types or sets: text, a number, a date, a date range, a time or a slider",
  requestedCapabilities: [],
  textFallback: "An input appears as text: its label and the value it holds.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** A search box. The query is local to the page, settles after typing pauses, and is the view's current query. */
export const SEARCH: WidgetDefinition = {
  id: "canvas.search@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, maxLength: 120 },
      placeholder: { type: "string", maxLength: 120 },
      query: { type: "string", maxLength: 200 },
    },
    required: ["label"],
  },
  eventSchemas: { "query.change": { type: "object" } },
  stateSchema: { type: "object", properties: { query: { type: "string" } } },
  stateVersion: 1,
  sizing: { compact: true, expanded: false, minHeight: 48 },
  semanticDescription: "A search box whose query stays on the page and names what the view is currently searching for",
  requestedCapabilities: [],
  textFallback: "A search box appears as text: its label and the current query.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * A form: fields described by a schema, checked as they are filled and again by the node, sent to one bound action.
 *
 * The draft stays on the page until it is sent, a refusal leaves it as it was, and no field can ask for a secret.
 */
export const FORM: WidgetDefinition = {
  id: "canvas.form@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string", maxLength: 200 },
      description: { type: "string", maxLength: 500 },
      submitLabel: { type: "string", minLength: 1, maxLength: 60 },
      fields: {
        type: "array",
        minItems: 1,
        maxItems: MAX_FORM_FIELDS,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            name: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_]{0,39}$" },
            kind: { type: "string", enum: [...CHOICE_KINDS, ...INPUT_KINDS] },
            required: { type: "boolean" },
            ...fieldShape,
          },
          required: ["name", "label", "kind"],
        },
      },
    },
    required: ["submitLabel", "fields"],
  },
  eventSchemas: { submit: { type: "object" } },
  stateSchema: { type: "object", properties: { draft: { type: "object" } } },
  stateVersion: 1,
  sizing: { compact: true, expanded: true, minHeight: 160 },
  semanticDescription: "A form whose fields a person fills in and sends to one action the host runs",
  requestedCapabilities: [],
  textFallback: "A form appears as text: its fields and what sending it does.",
  // A form can be bound to anything the node can run; the binding carries the category that actually applies.
  effectCategories: ["read", "local-write", "external-write", "destructive", "financial", "communication", "media-capture"],
  datasetRefs: [],
};

/** A list of items with stable ids: selection, pages, an empty state, and optionally one action a person runs per item. */
export const LIST: WidgetDefinition = {
  id: "canvas.list@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string", maxLength: 200 },
      items: {
        type: "array",
        maxItems: MAX_LIST_ITEMS,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string", minLength: 1, maxLength: 120 },
            title: { type: "string", minLength: 1, maxLength: 200 },
            subtitle: { type: "string", maxLength: 300 },
            meta: { type: "string", maxLength: 80 },
          },
          required: ["id", "title"],
        },
      },
      selection: { type: "string", enum: ["none", "single", "multi"] },
      pageSize: { type: "integer", minimum: LIST_PAGE_SIZES.min, maximum: LIST_PAGE_SIZES.max },
      emptyText: { type: "string", maxLength: 200 },
      itemActionLabel: { type: "string", minLength: 1, maxLength: 60 },
    },
    required: ["items"],
  },
  eventSchemas: { "selection.change": { type: "object" }, "item.activate": { type: "object" } },
  stateSchema: { type: "object", properties: { selected: { type: "array" }, page: { type: "number" } } },
  stateVersion: 1,
  sizing: { compact: true, expanded: true, minHeight: 120 },
  semanticDescription: "A list of items with stable ids that a person can page through, select from, and act on one at a time",
  requestedCapabilities: [],
  textFallback: "A list appears as text: one line per item.",
  // An item's action can be bound to anything the node can run; the binding carries the category that applies.
  effectCategories: ["read", "local-write", "external-write", "destructive", "financial", "communication", "media-capture"],
  datasetRefs: [],
};

function treeNodePropsSchema(depth: number): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      id: { type: "string", minLength: 1, maxLength: MAX_TREE_ID },
      label: { type: "string", minLength: 1, maxLength: MAX_TREE_LABEL, pattern: ONE_LINE_REQUIRED_PATTERN },
      secondary: { type: "string", maxLength: MAX_TREE_SECONDARY, pattern: ONE_LINE_PATTERN },
      icon: { type: "string", enum: TREE_ICONS },
      children: {
        type: "array",
        maxItems: MAX_TREE_NODES,
        items: depth >= MAX_TREE_DEPTH ? false : treeNodePropsSchema(depth + 1),
      },
    },
    required: ["id", "label"],
  };
}

/** A bounded, host-rendered hierarchy whose selection and expansion are durable view state. */
export const TREE: WidgetDefinition = {
  id: TREE_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string", maxLength: MAX_TREE_LABEL, pattern: ONE_LINE_PATTERN },
      nodes: { type: "array", maxItems: MAX_TREE_NODES, items: treeNodePropsSchema(1) },
      initiallyExpanded: { type: "array", maxItems: MAX_TREE_NODES, items: { type: "string", minLength: 1, maxLength: MAX_TREE_ID } },
    },
    required: ["nodes"],
  },
  eventSchemas: {
    "tree.select": { type: "object", properties: { selectedId: { type: "string", maxLength: MAX_TREE_ID } }, required: ["selectedId"] },
    "tree.toggle": { type: "object", properties: { nodeId: { type: "string", maxLength: MAX_TREE_ID }, expanded: { type: "boolean" } }, required: ["nodeId", "expanded"] },
  },
  stateSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      selectedId: { type: "string", maxLength: MAX_TREE_ID },
      expandedIds: { type: "array", maxItems: MAX_TREE_NODES, items: { type: "string", maxLength: MAX_TREE_ID } },
    },
  },
  stateVersion: 1,
  semanticDescription: "A bounded, keyboard-accessible hierarchy whose expanded and selected node are preserved",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 160 },
  textFallback: "A hierarchy appears as an indented outline when the tree cannot be drawn.",
  effectCategories: ["read"],
  datasetRefs: [],
};

const diagramIdProp = { type: "string", minLength: 1, maxLength: MAX_DIAGRAM_ID, pattern: DIAGRAM_ID_PATTERN };

/**
 * A bounded node-and-edge diagram the host lays out and draws as SVG text, never from markup.
 *
 * The props are the model only: a Mermaid flowchart given as `{ mermaid }` to `show_view` is read on the node into these
 * same props first, and its source is not stored. Selecting a node is the one thing a person does here, and it is view
 * state the node checks against the nodes it holds.
 */
export const DIAGRAM: WidgetDefinition = {
  id: DIAGRAM_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(MAX_DIAGRAM_TITLE),
      layout: { type: "string", enum: DIAGRAM_LAYOUTS },
      direction: { type: "string", enum: DIAGRAM_DIRECTIONS },
      nodes: {
        type: "array",
        maxItems: MAX_DIAGRAM_NODES,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: diagramIdProp,
            label: oneLineProp(MAX_DIAGRAM_LABEL, 1),
            shape: { type: "string", enum: DIAGRAM_SHAPES },
            group: oneLineProp(MAX_DIAGRAM_GROUP),
          },
          required: ["id", "label"],
        },
      },
      edges: {
        type: "array",
        maxItems: MAX_DIAGRAM_EDGES,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            from: diagramIdProp,
            to: diagramIdProp,
            label: oneLineProp(MAX_DIAGRAM_EDGE_LABEL),
            direction: { type: "string", enum: DIAGRAM_EDGE_DIRECTIONS },
          },
          required: ["from", "to"],
        },
      },
    },
    required: ["nodes"],
  },
  eventSchemas: {
    [DIAGRAM_SELECT_OPERATION]: {
      type: "object",
      additionalProperties: false,
      properties: { selectedId: { type: "string", maxLength: MAX_DIAGRAM_ID } },
      required: ["selectedId"],
    },
  },
  stateSchema: {
    type: "object",
    additionalProperties: false,
    properties: { selectedId: { type: "string", maxLength: MAX_DIAGRAM_ID } },
  },
  stateVersion: 1,
  semanticDescription: "A bounded diagram of nodes and edges, drawn by the host without running script, whose selected node is preserved",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 200 },
  textFallback: "A diagram appears as a list of its nodes and the edges each one starts when it cannot be drawn.",
  effectCategories: ["read"],
  datasetRefs: [],
};

const MAP_POSITION_SCHEMA = {
  type: "array",
  minItems: 2,
  maxItems: 2,
  items: { type: "number" },
  description: "[longitude, latitude] in WGS84 degrees",
};

/**
 * A bounded map of points, lines and areas, drawn by the host over an offline basemap. Its props hold no URL: the only
 * tiles it can show come from the node's own tile policy.
 */
export const MAP: WidgetDefinition = {
  id: MAP_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(MAX_MAP_TITLE),
      features: {
        type: "array",
        maxItems: MAX_MAP_FEATURES,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string", minLength: 1, maxLength: MAX_MAP_ID },
            label: oneLineProp(MAX_MAP_LABEL, 1),
            description: oneLineProp(MAX_MAP_DESCRIPTION),
            geometry: {
              type: "object",
              additionalProperties: false,
              properties: {
                type: { type: "string", enum: MAP_GEOMETRY_TYPES },
                coordinates: {
                  type: "array",
                  description: "Point: [lon, lat]; LineString: [[lon, lat], …]; Polygon: [[[lon, lat], …, first again], holes…]",
                },
              },
              required: ["type", "coordinates"],
            },
          },
          required: ["id", "label", "geometry"],
        },
      },
      view: {
        type: "object",
        additionalProperties: false,
        properties: {
          center: MAP_POSITION_SCHEMA,
          zoom: { type: "integer", minimum: MAP_MIN_ZOOM, maximum: MAP_MAX_ZOOM },
        },
        required: ["center", "zoom"],
      },
    },
    required: ["features"],
  },
  eventSchemas: {
    [MAP_SELECT_OPERATION]: { type: "object", properties: { selectedId: { type: "string", maxLength: MAX_MAP_ID } }, required: ["selectedId"] },
    [MAP_VIEW_OPERATION]: {
      type: "object",
      properties: { center: MAP_POSITION_SCHEMA, zoom: { type: "integer", minimum: MAP_MIN_ZOOM, maximum: MAP_MAX_ZOOM } },
      required: ["center", "zoom"],
    },
  },
  stateSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      selectedId: { type: "string", maxLength: MAX_MAP_ID },
      center: MAP_POSITION_SCHEMA,
      zoom: { type: "integer", minimum: MAP_MIN_ZOOM, maximum: MAP_MAX_ZOOM },
    },
  },
  stateVersion: 1,
  semanticDescription: "A bounded map of points, lines and areas over an offline basemap, with a keyboard-accessible feature table",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 240 },
  textFallback: "A map appears as a list of its features with their coordinates when it cannot be drawn.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** A bounded board whose view order is local unless an explicit invoke binding is supplied. */
export const BOARD: WidgetDefinition = {
  id: BOARD_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(MAX_BOARD_TITLE),
      columns: { type: "array", minItems: 1, maxItems: MAX_BOARD_COLUMNS, items: {
        type: "object", additionalProperties: false,
        properties: { id: { type: "string", minLength: 1, maxLength: MAX_BOARD_ID }, title: oneLineProp(MAX_BOARD_TITLE, 1), limit: { type: "integer", minimum: 0, maximum: MAX_BOARD_CARDS } },
        required: ["id", "title"],
      } },
      cards: { type: "array", maxItems: MAX_BOARD_CARDS, items: {
        type: "object", additionalProperties: false,
        properties: {
          id: { type: "string", minLength: 1, maxLength: MAX_BOARD_ID }, columnId: { type: "string", minLength: 1, maxLength: MAX_BOARD_ID },
          title: oneLineProp(MAX_BOARD_TITLE, 1), description: { type: "string", maxLength: MAX_BOARD_DESCRIPTION },
          labels: { type: "array", maxItems: MAX_BOARD_LABELS, items: { type: "object", additionalProperties: false, properties: { text: oneLineProp(MAX_BOARD_LABEL, 1), tone: { enum: BOARD_LABEL_TONES } }, required: ["text"] } },
          assignee: oneLineProp(MAX_BOARD_ASSIGNEE),
        }, required: ["id", "columnId", "title"],
      } },
      action: { type: "object", description: "Optional host-bound action run after a move; the action must be an invoke proposal." },
    }, required: ["columns", "cards"],
  },
  eventSchemas: {
    [BOARD_MOVE_OPERATION]: { type: "object", additionalProperties: false, properties: { cardId: { type: "string", maxLength: MAX_BOARD_ID }, fromColumnId: { type: "string", maxLength: MAX_BOARD_ID }, toColumnId: { type: "string", maxLength: MAX_BOARD_ID }, position: { type: "integer", minimum: 0, maximum: MAX_BOARD_CARDS } }, required: ["cardId", "fromColumnId", "toColumnId", "position"] },
  },
  stateSchema: { type: "object", additionalProperties: false },
  stateVersion: 1,
  semanticDescription: "A bounded kanban board with keyboard, pointer and touch card moves",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 220 },
  textFallback: "The board appears as a headed list of cards when it cannot be drawn.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/*
 * Status cards: a status, the progress of one thing, a few labelled facts.
 *
 * What they show is what the model wrote when it placed them; none reads a task, a connection or a dataset. The node's
 * own task and connection cards stay host-owned and are built from its records. So these carry no freshness badge and
 * no control, and an `asOf` is said in words: "as of" a time, never "live".
 */

/**
 * A one-line string with no control, bidi or invisible character; the node says which one it found. A required one
 * also holds something besides spaces, since the card reads it trimmed.
 */
function oneLineProp(maxLength: number, minLength?: number): Record<string, unknown> {
  return minLength === undefined
    ? { type: "string", maxLength, pattern: ONE_LINE_PATTERN }
    : { type: "string", minLength, maxLength, pattern: ONE_LINE_REQUIRED_PATTERN };
}

const asOfProp = {
  type: "string",
  maxLength: 40,
  pattern: AS_OF_PATTERN,
  description: "When the facts were true: a day (2026-09-30) or an instant with its offset (2026-09-30T09:00:00+07:00)",
};

/** One labelled state with a tone. The tone is said in words and a symbol as well as colour. */
export const STATUS: WidgetDefinition = {
  id: "canvas.status@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(200),
      label: oneLineProp(120, 1),
      tone: { type: "string", enum: [...STATUS_TONES] },
      detail: oneLineProp(500),
      asOf: asOfProp,
    },
    required: ["label", "tone"],
  },
  eventSchemas: {},
  sizing: { compact: true, expanded: true, minHeight: 72 },
  semanticDescription: "A status the model states: one label with a tone (neutral, info, success, warning or danger) and an optional detail",
  requestedCapabilities: [],
  textFallback: "A status appears as text: its label, its tone and its detail.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** Progress of one thing: a value of a maximum, or a short list of steps. Never a spinner with nothing behind it. */
export const PROGRESS: WidgetDefinition = {
  id: "canvas.progress@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(200),
      label: oneLineProp(200),
      value: { type: "number", minimum: 0 },
      max: { type: "number", exclusiveMinimum: 0 },
      unit: oneLineProp(20),
      steps: {
        type: "array",
        minItems: 1,
        maxItems: MAX_PROGRESS_STEPS,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            label: oneLineProp(120, 1),
            status: { type: "string", enum: [...STEP_STATUSES] },
            detail: oneLineProp(200),
          },
          required: ["label", "status"],
        },
      },
      asOf: asOfProp,
    },
  },
  eventSchemas: {},
  sizing: { compact: true, expanded: true, minHeight: 72 },
  semanticDescription: "Progress the model states for one thing: a value of a maximum, or steps each done, current, pending, failed or skipped",
  requestedCapabilities: [],
  textFallback: "Progress appears as text: the value of its maximum, or each step with its status.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** A few labelled facts, in the order the model gave them. */
export const DETAILS: WidgetDefinition = {
  id: "canvas.details@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(200),
      items: {
        type: "array",
        minItems: 1,
        maxItems: MAX_DETAIL_ITEMS,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            label: oneLineProp(80, 1),
            value: oneLineProp(300, 1),
          },
          required: ["label", "value"],
        },
      },
      asOf: asOfProp,
    },
    required: ["items"],
  },
  eventSchemas: {},
  sizing: { compact: true, expanded: true, minHeight: 72 },
  semanticDescription: "Labelled facts the model states about one thing, as label and value pairs",
  requestedCapabilities: [],
  textFallback: "Details appear as text: one label and value per line.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** Which kind of status card each definition draws. */
export const STATUS_CARD_KIND: Readonly<Record<string, StatusCardKind>> = {
  [STATUS.id]: "status",
  [PROGRESS.id]: "progress",
  [DETAILS.id]: "details",
};

/*
 * Artifact viewers: a block of code, a unified diff, a file.
 *
 * What they show is what the model wrote into their props, bounded here and in `artifactViewerProblems`. None fetches
 * anything and none links anywhere: a reference to a real artifact goes only through the node's own artifact broker,
 * which a model cannot name with a URL. The node's host-owned artifact and diff cards stay as they are, built from its
 * records; these are primitives beside them.
 */

/** A block of code with its line numbers, in a bounded scroll, with a copy button. */
export const CODE: WidgetDefinition = {
  id: "canvas.code@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(200),
      path: oneLineProp(300, 1),
      language: { type: "string", maxLength: 40, pattern: LANGUAGE_PATTERN },
      code: { type: "string", minLength: 1, maxLength: MAX_CODE_CHARS },
      startLine: { type: "integer", minimum: 1, maximum: MAX_START_LINE },
      truncated: { type: "boolean" },
    },
    required: ["code"],
  },
  eventSchemas: {},
  sizing: { compact: true, expanded: true, minHeight: 120 },
  semanticDescription: "A block of code the model shows: its path, language and line numbers, copyable as text",
  requestedCapabilities: [],
  textFallback: "Code appears as text: its path and language, then its lines.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** A unified diff: files, hunks, and each line added, removed or kept, with its old and new line numbers. */
export const DIFF: WidgetDefinition = {
  id: "canvas.diff@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(200),
      files: {
        type: "array",
        minItems: 1,
        maxItems: MAX_DIFF_FILES,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            path: oneLineProp(300, 1),
            oldPath: oneLineProp(300, 1),
            hunks: {
              type: "array",
              minItems: 1,
              maxItems: MAX_DIFF_HUNKS,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  oldStart: { type: "integer", minimum: 0, maximum: MAX_START_LINE },
                  newStart: { type: "integer", minimum: 0, maximum: MAX_START_LINE },
                  section: oneLineProp(200),
                  lines: {
                    type: "array",
                    minItems: 1,
                    maxItems: MAX_DIFF_LINES,
                    items: {
                      type: "object",
                      additionalProperties: false,
                      properties: {
                        kind: { type: "string", enum: [...DIFF_LINE_KINDS] },
                        text: { type: "string", maxLength: MAX_DIFF_LINE_CHARS },
                      },
                      required: ["kind", "text"],
                    },
                  },
                },
                required: ["oldStart", "newStart", "lines"],
              },
            },
          },
          required: ["path", "hunks"],
        },
      },
      truncated: { type: "boolean" },
    },
    required: ["files"],
  },
  eventSchemas: {},
  sizing: { compact: true, expanded: true, minHeight: 120 },
  semanticDescription: "A unified diff the model shows: each file's lines added and removed, with line numbers",
  requestedCapabilities: [],
  textFallback: "A diff appears as text: each file with its lines added (+) and removed (-).",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * A file named and described: its name, type, size and where it came from.
 *
 * With `artifactRef`, the file is one the node holds, and the host offers Open and Save As for it — host chrome, checked
 * by the node on every use. Without one, the card has no link, no open and no download, and says so.
 */
export const FILE: WidgetDefinition = {
  id: "canvas.file@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(200),
      name: oneLineProp(200, 1),
      mediaType: { type: "string", maxLength: 128, pattern: MEDIA_TYPE_PATTERN },
      sizeBytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      source: oneLineProp(200),
      path: oneLineProp(500, 1),
      summary: { type: "string", maxLength: 500 },
      artifactRef: {
        type: "object",
        additionalProperties: false,
        properties: {
          v: { const: 1 },
          artifactId: { type: "string", maxLength: 128, pattern: "^art_[A-Za-z0-9_-]{1,120}$" },
          kind: { enum: ["attachment", "working", "finalized", "external"] },
          mimeType: { type: "string", minLength: 3, maxLength: 120 },
          sizeBytes: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          name: { type: "string", minLength: 1, maxLength: 200 },
          digest: { type: "string", pattern: "^sha256:[a-f0-9]{64}$" },
        },
        required: ["v", "artifactId", "kind", "mimeType", "sizeBytes", "name"],
      },
    },
    required: ["name"],
  },
  eventSchemas: {},
  sizing: { compact: true, expanded: true, minHeight: 72 },
  semanticDescription:
    "A file the model names and describes: its name, type, size and source; with an artifactRef, the person can open it or save it",
  requestedCapabilities: [],
  textFallback: "A file appears as text: its name, type, size and source.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** Which kind of artifact viewer each definition draws. */
export const ARTIFACT_VIEWER_KIND: Readonly<Record<string, ArtifactViewerKind>> = {
  [CODE.id]: "code",
  [DIFF.id]: "diff",
  [FILE.id]: "file",
};

/*
 * Area and scatter charts: the fields they plot are named, never inferred.
 *
 * Both read an opaque dataset reference like the other charts, and both are refused at placement when a named field is
 * not in the rows or a value is not a number (`xyChartProblems`). What a person changes — the series hidden, the point
 * selected — is widget state the node holds, written through the one view binding each is placed with.
 */

const fieldNameProp = { ...oneLineProp(MAX_FIELD_NAME, 1), description: "A field of the dataset's rows, spelled exactly" };

function xyChartProps(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(200),
      datasetRef: { ...datasetProp, minLength: 1, maxLength: 200 },
      x: { ...fieldNameProp, description: "The field on the x axis" },
      y: { type: "array", minItems: 1, maxItems: MAX_CHART_SERIES, items: fieldNameProp, description: "The fields plotted as series" },
      labels: {
        type: "object",
        maxProperties: MAX_CHART_SERIES + 2,
        additionalProperties: oneLineProp(MAX_SERIES_LABEL, 1),
        description: "What to call a field on the axes and the legend, by field name",
      },
      unit: oneLineProp(20),
      ...extra,
    },
    required: ["datasetRef", "x", "y"],
  };
}

/** The state both charts hold: the series a person hid and the point they selected. */
const xyChartState = {
  type: "object",
  additionalProperties: false,
  properties: {
    hiddenSeries: { type: "array", maxItems: MAX_CHART_SERIES, items: { type: "string", maxLength: MAX_FIELD_NAME } },
    selected: {
      type: "object",
      additionalProperties: false,
      properties: {
        series: { type: "string", maxLength: MAX_FIELD_NAME },
        index: { type: "integer", minimum: 0, maximum: MAX_CHART_POINTS - 1 },
      },
      required: ["series", "index"],
    },
  },
};

const xyChartEvents = {
  [XY_CHART_VIEW_OPERATION]: {
    type: "object",
    properties: {
      hiddenSeries: { type: "array", items: { type: "string" } },
      selected: { type: ["object", "null"] },
    },
  },
};

/** An area chart of one or more named series over a named x field, optionally stacked. */
export const AREA_CHART: WidgetDefinition = {
  id: AREA_CHART_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: xyChartProps({ stacked: { type: "boolean" } }),
  eventSchemas: xyChartEvents,
  stateSchema: xyChartState,
  stateVersion: 1,
  sizing: { compact: true, expanded: true, minHeight: 180 },
  semanticDescription: "Area chart of named numeric fields (y) over a named x field of a dataset, optionally stacked",
  requestedCapabilities: [],
  textFallback: "An area chart appears as text: each series with its lowest and highest value, and a table of the rows.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/** A scatter plot of one or more named numeric series against a named numeric x field. */
export const SCATTER_CHART: WidgetDefinition = {
  id: SCATTER_CHART_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: xyChartProps({ xUnit: oneLineProp(20), pointLabel: { ...fieldNameProp, description: "The field that names each point" } }),
  eventSchemas: xyChartEvents,
  stateSchema: xyChartState,
  stateVersion: 1,
  sizing: { compact: true, expanded: true, minHeight: 180 },
  semanticDescription: "Scatter plot of named numeric fields (y) against a named numeric x field of a dataset",
  requestedCapabilities: [],
  textFallback: "A scatter plot appears as text: the range of x and of each series, and a table of the points.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * An activity timeline: dated entries the model states, sorted by time and grouped by day in the timeline's timezone.
 *
 * Everything on it is what the model wrote; nothing reads a feed, so it never says it is live. The selected entry is
 * widget state the node holds, written through the one view binding the timeline is placed with (`timeline.select`),
 * and the same event can feed a composed surface's state.
 */
export const TIMELINE: WidgetDefinition = {
  id: TIMELINE_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: oneLineProp(MAX_TIMELINE_TITLE),
      entries: {
        type: "array",
        maxItems: MAX_TIMELINE_ENTRIES,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string", minLength: 1, maxLength: MAX_TIMELINE_ID, pattern: ONE_LINE_REQUIRED_PATTERN, description: "Unique within the timeline" },
            at: {
              type: "string",
              maxLength: 40,
              pattern: TIMELINE_AT_PATTERN,
              description: "An instant with its offset (2026-09-30T09:15:00+07:00) or a date for an all-day entry (2026-09-30)",
            },
            title: oneLineProp(MAX_TIMELINE_TITLE, 1),
            description: { type: "string", maxLength: MAX_TIMELINE_DESCRIPTION, pattern: MULTI_LINE_PATTERN },
            actor: oneLineProp(MAX_TIMELINE_ACTOR),
            tone: { type: "string", enum: [...STATUS_TONES] },
          },
          required: ["id", "at", "title"],
        },
      },
      order: { type: "string", enum: [...TIMELINE_ORDERS], description: "newest (the default) or oldest first" },
      pageSize: { type: "integer", minimum: TIMELINE_PAGE_SIZES.min, maximum: TIMELINE_PAGE_SIZES.max },
      timezone: {
        type: "string",
        minLength: 1,
        maxLength: MAX_TIMELINE_TIMEZONE,
        pattern: TIMELINE_TIMEZONE_PATTERN,
        description: "The IANA timezone days are read in; the node's own when left out",
      },
      truncated: { type: "boolean", description: "Set when entries were left out" },
    },
    required: ["entries"],
  },
  eventSchemas: {
    [TIMELINE_SELECT_OPERATION]: {
      type: "object",
      additionalProperties: false,
      properties: { selectedId: { type: "string", maxLength: MAX_TIMELINE_ID } },
      required: ["selectedId"],
    },
  },
  stateSchema: {
    type: "object",
    additionalProperties: false,
    properties: { selectedId: { type: "string", minLength: 1, maxLength: MAX_TIMELINE_ID } },
  },
  stateVersion: 1,
  sizing: { compact: true, expanded: true, minHeight: 160 },
  semanticDescription:
    "Activity timeline the model states: dated entries with a tone and an actor, grouped by day, newest or oldest first, with one entry selected",
  requestedCapabilities: [],
  textFallback: "A timeline appears as text: each day, then its entries with their time, tone and actor.",
  effectCategories: ["read"],
  datasetRefs: [],
};

/**
 * A personal note.
 *
 * Exported here, beside the other descriptors, but deliberately **not** in `WIDGETS`: that list is
 * what the runtime turns into the model's callable view vocabulary, so joining it would change what
 * the model may ask for rather than only what the library can show. It also must not live in
 * `sample.ts`, because `sample.ts` imports `@clarkcant/core` and anything that reaches it would drag
 * a Node-only module graph into the browser bundle.
 */
export const NOTE: WidgetDefinition = {
  id: "canvas.note@1",
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string", maxLength: 120 },
      body: { type: "string", maxLength: 4000 },
    },
    required: ["title"],
  },
  eventSchemas: {
    "draft.changed": { type: "object" },
    "save.requested": { type: "object" },
  },
  stateSchema: {
    type: "object",
    properties: { body: { type: "string" }, revision: { type: "number" } },
  },
  stateVersion: 1,
  semanticDescription: "A personal note stored locally, with a preserved draft",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 160 },
  textFallback: "Personal note. The text is shown as plain text when the editor cannot be mounted.",
  effectCategories: ["read"],
  datasetRefs: [],
};

export { PICKS, SKETCH, TRACK };

export const WIDGETS = [
  LINE_CHART,
  BAR_CHART,
  DONUT_CHART,
  AREA_CHART,
  SCATTER_CHART,
  TABLE,
  OVERVIEW,
  METRICS,
  FILTER,
  CALENDAR,
  IMAGE,
  CAROUSEL,
  GALLERY,
  YOUTUBE,
  VIDEO,
  AUDIO,
  DOCUMENT,
  CTA,
  ACTION,
  CHOICE,
  INPUT,
  SEARCH,
  FORM,
  LIST,
  TREE,
  DIAGRAM,
  BOARD,
  MAP,
  STATUS,
  PROGRESS,
  DETAILS,
  CODE,
  DIFF,
  FILE,
  TIMELINE,
  TRACK,
  PICKS,
  SKETCH,
];

/**
 * Catalog family per definition.
 *
 * The family is what a candidate set filters on and what the release gate requires a fixture for
 * (docs/widgets-and-extensions.md §4). It lives beside the descriptors rather than inside the
 * contract because it is a property of this catalog, not of the widget format.
 */
export const FAMILY_BY_DEFINITION: Record<string, string> = {
  "canvas.overview@1": "layout",
  "canvas.metrics@1": "metrics",
  "canvas.filter@1": "filter",
  "canvas.line@1": "trend",
  "canvas.bar@1": "trend",
  "canvas.donut@1": "trend",
  "canvas.table@1": "tables",
  "canvas.calendar@1": "calendar",
  "canvas.image@1": "media",
  "canvas.carousel@1": "media",
  "canvas.gallery@1": "media",
  "canvas.youtube@1": "media",
  "canvas.video@1": "media",
  "canvas.audio@1": "media",
  "canvas.document@1": "media",
  "canvas.cta@1": "cta",
  // Its own family rather than `cta`: a composed template filling its save region must not be offered a button whose
  // action is not a view save.
  "canvas.action@1": "action",
  "canvas.choice@1": "choice",
  "canvas.input@1": "input",
  "canvas.search@1": "search",
  // A form and an item action each send something to a bound action; their own families keep them out of regions that
  // expect a control with no effect.
  "canvas.form@1": "form",
  "canvas.list@1": "list",
  // One family for the three: each says where something stands in the model's words, and a layout places any of them in
  // the same region.
  "canvas.status@1": "status",
  "canvas.progress@1": "status",
  "canvas.details@1": "status",
  // One family for the three: each shows a piece of work the model wrote out. No layout region reads this family, so
  // none of them is a layout leaf; each is placed on its own.
  "canvas.code@1": "artifact",
  "canvas.diff@1": "artifact",
  "canvas.file@1": "artifact",
  // Their own family rather than `trend`: a layout's trend region fills a chart with the surface's own rows and no named
  // fields, which these two refuse. No layout region reads this family, so each is placed on its own.
  "canvas.area@1": "chart",
  "canvas.scatter@1": "chart",
  // A timeline reads nothing from the node; a layout places it in its own region, where its selection can feed the
  // surface's state.
  "canvas.timeline@1": "timeline",
  [TREE.id]: "hierarchy",
  // No layout region reads this family yet, so a diagram is placed on its own.
  [DIAGRAM.id]: "diagram",
  [BOARD.id]: "board",
  // A map draws its own bounded features, including when placed in a layout.
  [MAP.id]: "map",
  // Each draws rows of a composed surface's own tables, so only a layout places them.
  [TRACK.id]: "track",
  [PICKS.id]: "picks",
  [SKETCH.id]: "sketch",
};

/**
 * What a primitive's props say that its schema cannot check: a field that asks for a secret or a choice with no
 * options, a starting value that does not fit its own field, two form fields with one name, two list items with one id.
 *
 * Run wherever a model's props become an instance — its own `show_view` and a layout leaf — so a widget that could
 * never be filled in, or whose selection could name two items at once, is refused with the reason instead of drawn.
 */
export function primitivePropsProblems(definitionId: string, props: Readonly<Record<string, unknown>>): string[] {
  if (definitionId === CHOICE.id || definitionId === INPUT.id) {
    const field = fieldFromProps(props);
    if (field === undefined) return ["the props do not describe a field"];
    const problems = checkField(field).map((problem) => problem.replace('field "value"', "the field"));
    const value = checkFieldValue(field, props.value);
    if (props.value !== undefined && value !== undefined) problems.push(`the starting value does not fit: ${value}`);
    return problems;
  }
  if (definitionId === FORM.id) {
    const fields = parseFields(props.fields);
    return fields === undefined ? ["the fields are not ones a form can hold"] : checkFields(fields);
  }
  if (definitionId === LIST.id) {
    const items = parseListItems(props.items);
    return items === undefined ? ["the items are not ones a list can hold"] : checkListItems(items);
  }
  const card = STATUS_CARD_KIND[definitionId];
  if (card !== undefined) return statusCardProblems(card, props);
  const viewer = ARTIFACT_VIEWER_KIND[definitionId];
  if (viewer !== undefined) return artifactViewerProblems(viewer, props);
  // The props alone; the rows are checked where they are read, by the chart's own view.
  const chart = XY_CHART_KIND[definitionId];
  if (chart !== undefined) return xyChartProblems(chart, props);
  if (definitionId === TIMELINE.id) return timelineProblems(props);
  if (definitionId === TREE.id) return treeProblems(props);
  if (definitionId === DIAGRAM.id) return diagramProblems(props);
  if (definitionId === MAP.id) return mapProblems(props);
  return [];
}
export function familyOf(definitionId: string): string {
  return FAMILY_BY_DEFINITION[definitionId] ?? "unknown";
}

/**
 * The descriptors, their prop schemas, sizing constraints and text alternatives are what the
 * catalog registry, the props validator and the sandbox policy consume. The React components that
 * draw each family live in `@clarkcant/conversation-client`, and the two are kept apart because a
 * pack describes a widget while the client is what draws one.
 */
export const RENDERER_STATUS = "descriptors-real-renderers-in-conversation-client";
