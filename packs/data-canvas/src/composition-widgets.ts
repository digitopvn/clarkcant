import {
  INTERVAL_ARRANGEMENTS,
  MAX_PICKS,
  MAX_SKETCH_POINTS,
  MAX_SKETCH_STROKES,
  MAX_TABLE_ROWS,
  MAX_TRACK_LANES,
  ONE_LINE_PATTERN,
  ONE_LINE_REQUIRED_PATTERN,
  PICKS_ID,
  PICKS_SELECT_EVENT,
  SKETCH_ID,
  TRACK_ID,
  TRACK_SELECT_EVENT,
  type WidgetDefinition,
} from "@clarkcant/contracts";

/**
 * Parts a composed surface draws its own rows with.
 *
 * They are placed only inside a layout, because what they show and what a person does with them are rows of the
 * surface's own tables: a stretch dragged on a track is a typed edit of a row, not a value a widget keeps for itself.
 */

const line = (maxLength: number, required = false) => ({
  type: "string",
  ...(required ? { minLength: 1 } : {}),
  maxLength,
  pattern: required ? ONE_LINE_REQUIRED_PATTERN : ONE_LINE_PATTERN,
});
const rowId = { type: "string", minLength: 1, maxLength: 80 };
const selection = (event: string) => ({
  eventSchemas: { [event]: { type: "object", additionalProperties: false, properties: { selectedId: { type: "string", maxLength: 80 } }, required: ["selectedId"] } },
  stateSchema: { type: "object", additionalProperties: false, properties: { selectedId: { type: "string", maxLength: 80 } } },
  stateVersion: 1,
});

export const TRACK: WidgetDefinition = {
  id: TRACK_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: line(200),
      lanes: {
        type: "array",
        maxItems: MAX_TRACK_LANES,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            table: { type: "string", minLength: 1, maxLength: 40 },
            label: line(80, true),
            unit: line(16, true),
            arrange: { type: "string", enum: [...INTERVAL_ARRANGEMENTS] },
            editable: { type: "boolean" },
            least: { type: "number" },
            most: { type: "number" },
            step: { type: "number", exclusiveMinimum: 0 },
            items: {
              type: "array",
              maxItems: MAX_TABLE_ROWS,
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  id: rowId,
                  label: { type: "string", minLength: 1, maxLength: 200 },
                  start: { type: "number" },
                  duration: { type: "number", minimum: 0 },
                  group: { type: "string", maxLength: 200 },
                  stale: line(120, true),
                },
                required: ["id", "label", "start", "duration"],
              },
            },
          },
          required: ["table", "label", "arrange", "editable", "items"],
        },
      },
    },
    required: ["lanes"],
  },
  ...selection(TRACK_SELECT_EVENT),
  semanticDescription: "Rows with a start and a length on one or more tracks, moved and resized by pointer or keyboard, with a mark on each row that no longer matches what it follows",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 160 },
  textFallback: "A track appears as a list of its rows with where each starts and how long it lasts.",
  effectCategories: ["read"],
  datasetRefs: [],
};

export const PICKS: WidgetDefinition = {
  id: PICKS_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: line(200),
      mode: { type: "string", enum: ["one", "many"] },
      pictures: { type: "boolean" },
      items: {
        type: "array",
        maxItems: MAX_PICKS,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: rowId,
            label: { type: "string", minLength: 1, maxLength: 200 },
            note: { type: "string", maxLength: 500 },
            picture: { type: "string", maxLength: 200, description: "An imported picture's reference, resolved by the host" },
            crop: { type: "string", maxLength: 40, description: "left,top,width,height as fractions of the picture" },
            chosen: { type: ["boolean", "null"] },
          },
          required: ["id", "label", "chosen"],
        },
      },
    },
    required: ["mode", "items"],
  },
  ...selection(PICKS_SELECT_EVENT),
  semanticDescription: "Candidates or shots in order, each with its picture, note and crop, to choose, leave out, reorder and refine before anything is done with them",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 200 },
  textFallback: "The candidates appear as a list, each with whether it is chosen or left out.",
  effectCategories: ["read"],
  datasetRefs: [],
};

export const SKETCH: WidgetDefinition = {
  id: SKETCH_ID,
  version: "1.0.0",
  renderer: "catalog",
  propsSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      title: line(200),
      /** What a sketch would help with, in words. */
      prompt: line(300),
      examples: { type: "array", maxItems: 8, uniqueItems: true, items: line(120, true) },
      strokes: { type: "array", maxItems: MAX_SKETCH_STROKES, items: { type: "array", maxItems: MAX_SKETCH_POINTS * 2, items: { type: "number", minimum: 0, maximum: 1 } } },
      example: line(120, true),
      note: { type: "string", maxLength: 1000 },
    },
  },
  eventSchemas: {},
  semanticDescription: "A place to draw a rough sketch, point at an example or write a note, all of it optional",
  requestedCapabilities: [],
  sizing: { compact: true, expanded: true, minHeight: 200 },
  textFallback: "What was sketched appears as the example that was chosen and the note that was written.",
  effectCategories: ["read"],
  datasetRefs: [],
};
