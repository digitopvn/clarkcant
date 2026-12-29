import { z } from "zod";

import { compositionActionRefSchema, surfaceCompositionSpecSchema, type CompositionSection, type SurfaceCompositionSpec, checkSurfaceCompositionSpec, MAX_COMPOSITION_SECTIONS, MAX_COMPOSITION_SPEC_BYTES, utf8Bytes } from "./surface-composition.ts";
import { instantSchema } from "./primitives.ts";
import { oneLineText } from "./text-rules.ts";

/**
 * A mini-app a person keeps to use again with other data.
 *
 * What is kept is the tool and never what it once showed: its layout, how its parts are connected, the words on it, the
 * parts it is drawn with, and a typed description of the data it expects. The rows it was made from, the state it was
 * left in, the pictures, the connections and every permission stay behind, because none of them has a field here.
 *
 * The layout is one `SurfaceCompositionSpec`, kept whole as a versioned value and checked with that contract's own
 * schema. A part a later version of the contract adds is kept and checked by it; nothing here lists those parts.
 *
 * Inside that value, data is named and never held: `input:<id>` stands where rows go, and `need:<kind>` where the node's
 * own records or pictures would be read.
 */

export const SAVED_TOOL_FORMAT = "clarkcant.saved-tool";
export const SAVED_TOOL_SCHEMA_VERSION = 1;

export const MAX_SAVED_TOOL_BYTES = MAX_COMPOSITION_SPEC_BYTES + 64 * 1024;
export const MAX_SAVED_TOOL_FILE_BYTES = MAX_SAVED_TOOL_BYTES + 16 * 1024;
/** How deeply a file may nest. A layout at its own limit, inside a tool, inside a file, stays well under it. */
export const MAX_SAVED_TOOL_FILE_DEPTH = 32;
export const MAX_SAVED_TOOL_INPUTS = 12;
export const MAX_SAVED_TOOL_FIELDS = 32;
export const MAX_SAVED_TOOL_NAME = 120;
export const MAX_SAVED_TOOL_FALLBACK = 6_000;
/** Example rows a person may choose to keep with a tool, per input. */
export const MAX_SAVED_TOOL_SAMPLE_ROWS = 5;
/** The longest text one example value may hold. */
export const MAX_SAVED_TOOL_CELL_TEXT = 500;
/** Data offered to a tool in one go. */
export const MAX_SAVED_TOOL_SOURCES = 4;
export const MAX_SAVED_TOOL_SOURCE_CHARS = 512 * 1024;

export const SAVED_TOOL_INPUT_PREFIX = "input:";
export const SAVED_TOOL_NEED_PREFIX = "need:";

/* ------------------------------------------------------------------ *
 * What a tool expects
 * ------------------------------------------------------------------ */

export const savedToolFieldTypeSchema = z.enum(["text", "number", "date", "datetime", "boolean"]);
export type SavedToolFieldType = z.infer<typeof savedToolFieldTypeSchema>;

/** What a number counts. Two currencies are never the same unit, and one is turned into another only by a stated rate. */
export const savedToolUnitSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("currency"), code: z.string().regex(/^[A-Z]{3}$/u, "a currency is its three-letter code") }),
  z.strictObject({ kind: z.literal("measure"), symbol: oneLineText(16, true) }),
]);
export type SavedToolUnit = z.infer<typeof savedToolUnitSchema>;

const inputIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u, "an input id is a short lowercase name");
/** A dataset's own field name. The layout's parts refer to it, so it is kept as it is and new columns are led to it. */
const fieldKeySchema = z.string().min(1).max(64).refine((key) => key !== "__proto__", "that name cannot hold a value");

export const savedToolFieldSchema = z.strictObject({
  key: fieldKeySchema,
  label: oneLineText(120, true),
  description: oneLineText(300, false).optional(),
  type: savedToolFieldTypeSchema,
  /** How the layout reads the value: a number drawn as written text keeps the text a source wrote. */
  cell: z.enum(["text", "number", "boolean"]),
  unit: savedToolUnitSchema.optional(),
  required: z.boolean(),
  /** Column names this field has been filled from, so the same source is recognised next time. Names only, never values. */
  knownAs: z.array(oneLineText(64, true)).max(8).optional(),
});
export type SavedToolField = z.infer<typeof savedToolFieldSchema>;

export const savedToolInputSchema = z.strictObject({
  inputId: inputIdSchema,
  label: oneLineText(120, true),
  description: oneLineText(300, false).optional(),
  /** `one` for a card that shows a single record. */
  rows: z.enum(["many", "one"]),
  maxRows: z.int().min(1).max(500),
  fields: z.array(savedToolFieldSchema).min(1).max(MAX_SAVED_TOOL_FIELDS),
});
export type SavedToolInput = z.infer<typeof savedToolInputSchema>;

const sectionIdSchema = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/u);

/** A part whose content is written in its own props: which field fills each place in an item. */
export const savedToolFillSchema = z.strictObject({
  sectionId: sectionIdSchema,
  part: z.enum(["list", "map", "timeline", "details", "status", "progress"]),
  inputId: inputIdSchema,
  /** The item's place (`title`, `longitude`, `code`) to the field that fills it. */
  places: z.record(z.string().min(1).max(40), fieldKeySchema),
});
export type SavedToolFill = z.infer<typeof savedToolFillSchema>;

/** A choice whose options are the different values of a field, read again from whatever data the tool is given. */
export const savedToolOptionsSchema = z.strictObject({
  sectionId: sectionIdSchema,
  inputId: inputIdSchema,
  field: fieldKeySchema,
});
export type SavedToolOptions = z.infer<typeof savedToolOptionsSchema>;

/**
 * What a tool would use beyond the data it is given. Listed and never granted: opening it anywhere starts with none, and
 * the person turns each one on for that one opening.
 */
export const savedToolNeedSchema = z.strictObject({
  needId: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u),
  kind: z.enum(["tasks", "calendar", "pictures"]),
  sectionIds: z.array(sectionIdSchema).min(1).max(12),
});
export type SavedToolNeed = z.infer<typeof savedToolNeedSchema>;

/** What a control on the tool was for. A record to read: it names no binding, and none is made from it. */
export const savedToolActionSchema = z.strictObject({
  sectionId: sectionIdSchema,
  label: compositionActionRefSchema.shape.label,
  kind: compositionActionRefSchema.shape.kind,
  effectCategory: compositionActionRefSchema.shape.effectCategory,
  /** Whether the host makes this control again by itself. Only its own view controls: nothing that has an effect. */
  returns: z.boolean(),
});
export type SavedToolAction = z.infer<typeof savedToolActionSchema>;

export const savedToolComponentSchema = z.strictObject({
  id: z.string().min(1).max(160),
  version: z.string().min(1).max(80),
  digest: z.string().min(1).max(120),
});
export type SavedToolComponent = z.infer<typeof savedToolComponentSchema>;

export const savedToolCellSchema = z.union([z.string().max(MAX_SAVED_TOOL_CELL_TEXT), z.number(), z.boolean(), z.null()]);
export type SavedToolCell = z.infer<typeof savedToolCellSchema>;
export type SavedToolRow = Record<string, SavedToolCell>;

/** Rows a person chose to keep as an example. Their own data: shown as a sample, and never written to a file. */
export const savedToolSampleSchema = z.strictObject({
  inputs: z.array(z.strictObject({
    inputId: inputIdSchema,
    rows: z.array(z.record(z.string().max(64), savedToolCellSchema)).min(1).max(MAX_SAVED_TOOL_SAMPLE_ROWS),
  })).min(1).max(MAX_SAVED_TOOL_INPUTS),
});
export type SavedToolSample = z.infer<typeof savedToolSampleSchema>;

export const savedToolProvenanceSchema = z.strictObject({
  createdAt: instantSchema,
  /** What the tool was made from, by kind. Never which conversation, message, person or device. */
  from: z.enum(["mini-app", "saved-tool", "file"]),
  templateId: z.string().min(1).max(120),
  templateVersion: z.string().min(1).max(80),
});
export type SavedToolProvenance = z.infer<typeof savedToolProvenanceSchema>;

/**
 * Parts that carry what they show in their own settings, with no rows behind them: the slot, and the settings the part
 * keeps when that content stays behind.
 */
export const SAVED_TOOL_CONTENT_PARTS: Readonly<Partial<Record<CompositionSection["slot"], readonly string[]>>> = {
  code: ["title"],
  diff: ["title"],
  tree: ["title"],
  diagram: ["title", "layout", "direction"],
  document: ["title"],
};

/** What such a part showed, for the parts the person asked to keep. Like example rows, it stays on this node. */
export const savedToolKeptSchema = z.array(z.strictObject({
  sectionId: sectionIdSchema,
  /** When the part first showed it, which the opened view goes on saying. */
  statedAt: instantSchema,
  props: z.record(z.string().max(64), z.unknown()),
})).min(1).max(MAX_COMPOSITION_SECTIONS);

/** One version of a tool. */
export const savedToolRecipeSchema = z.strictObject({
  schemaVersion: z.literal(SAVED_TOOL_SCHEMA_VERSION),
  name: oneLineText(MAX_SAVED_TOOL_NAME, true),
  description: oneLineText(500, false).optional(),
  /** The heading the mini-app is drawn under. */
  title: oneLineText(200, true),
  inputs: z.array(savedToolInputSchema).max(MAX_SAVED_TOOL_INPUTS),
  composition: surfaceCompositionSpecSchema,
  fills: z.array(savedToolFillSchema).max(12),
  options: z.array(savedToolOptionsSchema).max(12),
  components: z.array(savedToolComponentSchema).min(1).max(12),
  actions: z.array(savedToolActionSchema).max(32),
  needs: z.array(savedToolNeedSchema).max(3),
  provenance: savedToolProvenanceSchema,
  /** The tool in words, for a reader or a node that cannot draw it. */
  textFallback: z.string().min(1).max(MAX_SAVED_TOOL_FALLBACK),
  sample: savedToolSampleSchema.optional(),
  kept: savedToolKeptSchema.optional(),
});
export type SavedToolRecipe = z.infer<typeof savedToolRecipeSchema>;

/** Where a part's rows come from: an input of the tool, something the node would read, or nothing. */
export function savedToolRef(ref: unknown): { inputId: string } | { needId: string } | undefined {
  if (typeof ref !== "string") return undefined;
  if (ref.startsWith(SAVED_TOOL_INPUT_PREFIX)) return { inputId: ref.slice(SAVED_TOOL_INPUT_PREFIX.length) };
  if (ref.startsWith(SAVED_TOOL_NEED_PREFIX)) return { needId: ref.slice(SAVED_TOOL_NEED_PREFIX.length) };
  return undefined;
}

/** These parts and the controls that steer nothing else: one that stayed would move nothing. */
export function savedToolPartsGoneWith(composition: SurfaceCompositionSpec, gone: ReadonlySet<string>): Set<string> {
  const all = new Set(gone);
  const { graph } = composition;
  for (const section of composition.sections) {
    const keys = new Set((graph?.on ?? []).filter((rule) => rule.sectionId === section.sectionId).flatMap((rule) => rule.steps.map((step) => step.key)));
    if (keys.size === 0 || !["choice", "input", "search"].includes(section.slot)) continue;
    const steered = (graph?.feed ?? []).filter((feed) => keys.has(feed.key));
    if (steered.length > 0 && steered.every((feed) => all.has(feed.sectionId))) all.add(section.sectionId);
  }
  return all;
}

/** Every part a layout is drawn with, once each, in the order it first appears. */
export function savedToolComponents(composition: SurfaceCompositionSpec): SavedToolComponent[] {
  const seen = new Map<string, SavedToolComponent>();
  for (const { definitionRef } of composition.sections) {
    seen.set(`${definitionRef.id}@${definitionRef.version}#${definitionRef.digest}`, { ...definitionRef });
  }
  return [...seen.values()];
}

/**
 * What a schema cannot say about a tool: that every name in it leads somewhere, and that it holds no row, no binding and
 * no revision of anyone's data. Run before a version is stored and again on every one read from a file.
 */
export function savedToolProblems(recipe: SavedToolRecipe): string[] {
  const problems: string[] = [];
  const { composition } = recipe;
  const layout = checkSurfaceCompositionSpec(composition, { maxBytes: MAX_COMPOSITION_SPEC_BYTES });
  if (!layout.ok) problems.push(...layout.problems);
  if (utf8Bytes(recipe) > MAX_SAVED_TOOL_BYTES) problems.push(`the tool is larger than ${String(MAX_SAVED_TOOL_BYTES)} bytes`);
  if (composition.actions.length > 0) problems.push("a saved tool holds no action binding");
  if (composition.provenance.sourceRevisions.length > 0) problems.push("a saved tool names no revision of the data it was made from");

  const inputs = new Map<string, ReadonlySet<string>>();
  for (const input of recipe.inputs) {
    if (inputs.has(input.inputId)) problems.push(`input "${input.inputId}" is listed twice`);
    const keys = new Set(input.fields.map((field) => field.key));
    if (keys.size !== input.fields.length) problems.push(`input "${input.inputId}" lists a field twice`);
    inputs.set(input.inputId, keys);
  }
  const needs = new Set(recipe.needs.map((need) => need.needId));
  const sections = new Set(composition.sections.map((section) => section.sectionId));
  const fieldOf = (where: string, inputId: string, field: string): void => {
    const keys = inputs.get(inputId);
    if (keys === undefined) problems.push(`${where} names input "${inputId}", which the tool does not have`);
    else if (!keys.has(field)) problems.push(`${where} names field "${field}", which input "${inputId}" does not have`);
  };

  for (const section of composition.sections) {
    for (const ref of section.dataRefs) {
      const target = savedToolRef(ref);
      const known = target !== undefined && ("inputId" in target ? inputs.has(target.inputId) : needs.has(target.needId));
      if (!known) problems.push(`section "${section.sectionId}" reads data the tool does not name`);
    }
  }
  // A table opened over a dataset of the node it came from would show that node's rows as the ones just given.
  for (const source of composition.tableSources ?? []) {
    const target = savedToolRef(source.ref);
    if (target === undefined || !("inputId" in target) || !inputs.has(target.inputId)) problems.push(`table "${source.table}" reads data the tool does not name`);
  }
  const keptFor = new Set<string>();
  for (const { sectionId } of recipe.kept ?? []) {
    const section = composition.sections.find((candidate) => candidate.sectionId === sectionId);
    if (section === undefined || SAVED_TOOL_CONTENT_PARTS[section.slot] === undefined || keptFor.has(sectionId)) {
      problems.push(`what "${sectionId}" showed is kept for no part of the layout that holds its own content`);
    }
    keptFor.add(sectionId);
  }
  for (const fill of recipe.fills) {
    const where = `the content of "${fill.sectionId}"`;
    if (!sections.has(fill.sectionId)) problems.push(`${where} belongs to a part the layout does not have`);
    for (const field of Object.values(fill.places)) fieldOf(where, fill.inputId, field);
  }
  for (const options of recipe.options) {
    const where = `the options of "${options.sectionId}"`;
    if (!sections.has(options.sectionId)) problems.push(`${where} belong to a part the layout does not have`);
    fieldOf(where, options.inputId, options.field);
  }
  for (const need of recipe.needs) {
    if (need.sectionIds.some((id) => !sections.has(id))) problems.push(`need "${need.needId}" names a part the layout does not have`);
  }
  for (const action of recipe.actions) {
    if (!sections.has(action.sectionId)) problems.push("an action names a part the layout does not have");
  }
  const listed = new Set(recipe.components.map((part) => `${part.id}@${part.version}#${part.digest}`));
  const drawn = savedToolComponents(composition).map((part) => `${part.id}@${part.version}#${part.digest}`);
  if (listed.size !== drawn.length || drawn.some((part) => !listed.has(part))) {
    problems.push("the listed components are not the ones the layout is drawn with");
  }
  for (const { inputId, rows } of recipe.sample?.inputs ?? []) {
    for (const row of rows) for (const field of Object.keys(row)) fieldOf("the sample", inputId, field);
  }
  return [...new Set(problems)];
}

/* ------------------------------------------------------------------ *
 * Words
 * ------------------------------------------------------------------ */

/** A word on the tool, by where it is (a JSON pointer into the recipe), and what the person wants it to say. */
export const savedToolWordEditSchema = z.strictObject({
  path: z.string().min(1).max(300).regex(/^(?:\/[^/]{1,120}){1,24}$/u),
  text: oneLineText(500, false),
});
export type SavedToolWordEdit = z.infer<typeof savedToolWordEditSchema>;

export interface SavedToolWord {
  path: string;
  text: string;
  /** What kind of word it is, for the label beside its box. */
  role: "name" | "title" | "label" | "description" | "placeholder" | "text";
  /** Set when the word repeats something from the data the tool was made from. */
  trace?: "same" | "contains";
}

const wordEdits = z.array(savedToolWordEditSchema).max(200);

/* ------------------------------------------------------------------ *
 * Giving a tool new data
 * ------------------------------------------------------------------ */

const sourceIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u);

/** Text a person pasted or a file they picked. Read as a table and never kept unless the tool is opened with it. */
export const savedToolSourceSchema = z.strictObject({
  sourceId: sourceIdSchema,
  name: oneLineText(120, true),
  text: z.string().min(1).max(MAX_SAVED_TOOL_SOURCE_CHARS),
});
export type SavedToolSource = z.infer<typeof savedToolSourceSchema>;

export const savedToolFieldChoiceSchema = z.strictObject({
  /** The source's column, or null to leave an optional field empty. */
  column: z.string().min(1).max(64).nullable(),
  /** How the column writes numbers and dates, when the values alone do not say. */
  decimal: z.enum(["dot", "comma"]).optional(),
  dateOrder: z.enum(["day-first", "month-first"]).optional(),
  /** What the column is measured in, when it does not say or says it wrongly. */
  unit: savedToolUnitSchema.optional(),
  /**
   * What to do when the column is in another unit: `keep` shows the numbers as they are, under their own unit; a rate
   * multiplies them into the tool's unit. There is no default. Without one the tool does not open.
   */
  convert: z.discriminatedUnion("how", [
    z.strictObject({ how: z.literal("keep") }),
    z.strictObject({ how: z.literal("rate"), rate: z.number().positive().max(1e12) }),
  ]).optional(),
});
export type SavedToolFieldChoice = z.infer<typeof savedToolFieldChoiceSchema>;

export const savedToolBindingSchema = z.strictObject({
  inputId: inputIdSchema,
  /** The data this input reads, or null to leave the parts that need it out. */
  sourceId: sourceIdSchema.nullable(),
  /** The person's own choices; a field not named here takes the proposed column. */
  fields: z.record(z.string().max(64), savedToolFieldChoiceSchema).optional(),
  /** The person said to leave out rows with a blank in a required field. */
  skipBlank: z.boolean().optional(),
});
export type SavedToolBinding = z.infer<typeof savedToolBindingSchema>;

const bindingRequest = {
  version: z.int().min(1).optional(),
  sources: z.array(savedToolSourceSchema).max(MAX_SAVED_TOOL_SOURCES),
  bindings: z.array(savedToolBindingSchema).max(MAX_SAVED_TOOL_INPUTS).optional(),
  words: wordEdits.optional(),
  /** Needs the person turned on for this one opening. Absent is none. */
  allow: z.array(z.string().max(40)).max(3).optional(),
};

export const savedToolPreviewRequestSchema = z.strictObject(bindingRequest);
export type SavedToolPreviewRequest = z.infer<typeof savedToolPreviewRequestSchema>;

export const savedToolOpenRequestSchema = z.strictObject({
  ...bindingRequest,
  conversationId: z.string().min(1).max(128),
  /** Sent again, the same id answers with the view already opened. */
  requestId: z.string().regex(/^[A-Za-z0-9_-]{8,80}$/u),
  /** Open with the tool's own example rows instead of data. */
  sample: z.boolean().optional(),
});
export type SavedToolOpenRequest = z.infer<typeof savedToolOpenRequestSchema>;

export const savedToolVariantRequestSchema = z.strictObject({
  ...bindingRequest,
  name: oneLineText(MAX_SAVED_TOOL_NAME, true),
});
export type SavedToolVariantRequest = z.infer<typeof savedToolVariantRequestSchema>;

/* ------------------------------------------------------------------ *
 * Saving and changing
 * ------------------------------------------------------------------ */

export const savedToolDraftRequestSchema = z.strictObject({ instanceId: z.string().min(1).max(128) });

export const savedToolCreateRequestSchema = z.strictObject({
  instanceId: z.string().min(1).max(128),
  name: oneLineText(MAX_SAVED_TOOL_NAME, true),
  description: oneLineText(500, false).optional(),
  words: wordEdits.optional(),
  /** Words that repeat the data and that the person decided to keep, by path. */
  keepWords: z.array(z.string().max(300)).max(200).optional(),
  /** Inputs whose first rows the person chose to keep as an example. */
  sampleInputs: z.array(inputIdSchema).max(MAX_SAVED_TOOL_INPUTS).optional(),
  /** The parts from `contents` whose content the tool keeps, on this node only. */
  keepContent: z.array(sectionIdSchema).max(MAX_COMPOSITION_SECTIONS).optional(),
});
export type SavedToolCreateRequest = z.infer<typeof savedToolCreateRequestSchema>;

const expectedVersion = z.int().min(1);

export const savedToolEditRequestSchema = z.strictObject({
  expectedVersion,
  name: oneLineText(MAX_SAVED_TOOL_NAME, true).optional(),
  description: oneLineText(500, false).optional(),
  words: wordEdits.optional(),
  fields: z.array(z.strictObject({
    inputId: inputIdSchema,
    key: fieldKeySchema,
    required: z.boolean().optional(),
    description: oneLineText(300, false).optional(),
  })).max(100).optional(),
  /** A part the node can no longer draw as it was, and the one the person chose in its place. */
  replace: z.array(z.strictObject({ sectionId: sectionIdSchema, id: z.string().min(1).max(160), version: z.string().min(1).max(80) })).max(12).optional(),
  /** Parts the tool goes on without, with the data only they needed and the controls that only steered them. */
  leaveOut: z.array(sectionIdSchema).max(12).optional(),
  dropSample: z.boolean().optional(),
});
export type SavedToolEditRequest = z.infer<typeof savedToolEditRequestSchema>;

export const savedToolRestoreRequestSchema = z.strictObject({ expectedVersion, version: z.int().min(1) });
export const savedToolUndoRequestSchema = z.strictObject({ expectedVersion });
export const savedToolCloneRequestSchema = z.strictObject({ name: oneLineText(MAX_SAVED_TOOL_NAME, true) });
export const savedToolImportRequestSchema = z.strictObject({ text: z.string().min(1).max(MAX_SAVED_TOOL_FILE_BYTES + 1) });
/** Adds the tool an installed package carries. The node reads the file itself; the digest says which one was shown. */
export const savedToolOfferRequestSchema = z.strictObject({
  packageId: z.string().min(1).max(160),
  facetId: z.string().min(1).max(160),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
});
export type SavedToolOfferRequest = z.infer<typeof savedToolOfferRequestSchema>;

/* ------------------------------------------------------------------ *
 * What the node answers
 * ------------------------------------------------------------------ */

export type SavedToolOrigin = "saved" | "edited" | "restored" | "undone" | "copied" | "variant" | "imported";

export interface SavedToolVersionView {
  version: number;
  origin: SavedToolOrigin;
  createdAt: string;
  /** For a restore or an undo, the version whose content came back. */
  fromVersion?: number;
}

/** A tool in a list. */
export interface SavedToolSummary {
  toolId: string;
  name: string;
  description?: string;
  version: number;
  updatedAt: string;
  variantOf?: { toolId: string; name: string };
  hasSample: boolean;
  /** `ready` opens as it is; anything else says so before it is opened. */
  state: "ready" | "needs-replacement" | "read-only";
}

/** A tool an installed package carries that the person has not added to their own. */
export interface SavedToolOffer {
  packageId: string;
  /** The package's own name for itself, so the person can tell where the tool came from. */
  packageName: string;
  facetId: string;
  /** The digest of the tool that was read, sent back when it is added. */
  digest: string;
  name: string;
  description?: string;
  inputs: { label: string; fields: string[] }[];
  needs: SavedToolNeed["kind"][];
  state: SavedToolSummary["state"];
  /** The tool in words. */
  textFallback: string;
}

/** A package's tool file this node will not offer: unreadable, unsafe, changed, or from a newer format. */
export interface SavedToolOfferProblem {
  packageId: string;
  packageName: string;
  facetId: string;
  /** `newer-format` is fixed by updating ClarkCant, anything else by the package's publisher. */
  reason: "newer-format" | "unreadable";
}

export interface SavedToolOffers {
  offers: SavedToolOffer[];
  problems: SavedToolOfferProblem[];
}

/** A part this node cannot draw as the tool was made with it, and what could stand in its place. */
export interface SavedToolMissingPart {
  sectionId: string;
  title: string;
  id: string;
  version: string;
  /** `missing`: not on this node, because it was removed, turned off or withdrawn. `changed`: here, and not the same. */
  reason: "missing" | "changed";
  candidates: { id: string; version: string; name: string }[];
}

export type SavedToolCompatibility =
  | { status: "ready" }
  | { status: "needs-replacement"; parts: SavedToolMissingPart[] }
  | { status: "read-only"; reason: "newer-version" | "unreadable"; schemaVersion?: number };

export interface SavedToolDetail {
  summary: SavedToolSummary;
  version: number;
  versions: SavedToolVersionView[];
  compatibility: SavedToolCompatibility;
  textFallback: string;
  /** Absent when this node cannot read the version: `textFallback` is then all that is shown. */
  recipe?: SavedToolRecipe;
  words: SavedToolWord[];
}

export interface SavedToolLeftOut {
  what: string;
  reason: "pictures" | "shapes" | "content" | "link" | "value" | "steps" | "too-many";
}

export interface SavedToolDraft {
  recipe: SavedToolRecipe;
  words: SavedToolWord[];
  leftOut: SavedToolLeftOut[];
  /** The first rows of each input, so a person who keeps an example sees exactly what is kept. */
  samples: { inputId: string; label: string; columns: string[]; rows: string[][]; rowCount: number }[];
  /**
   * The parts that carry their own content: code, a diff, a tree, a diagram or a document. Each is left out unless the
   * person asks to keep what it shows; `preview` is that, in words.
   */
  contents: { sectionId: string; label: string; preview: string }[];
}

export type SavedToolIssueCode =
  | "missing"
  | "type"
  /** Numbers with more digits than one can hold, which stay text and are not rounded. */
  | "digits"
  | "unit-conflict"
  | "unit-mixed"
  | "unit-unknown"
  | "decimal"
  | "date-order"
  | "several"
  | "blank"
  | "shared-unit"
  | "place";

export interface SavedToolIssue {
  code: SavedToolIssueCode;
  /** Whether a choice settles it. Otherwise another column, or other data, is needed. */
  choice: boolean;
  /** Values the message names: a count, an example, the two units. */
  detail: { count?: number; total?: number; example?: string; expected?: string; found?: string; suggestedRate?: number };
}

export type SavedToolMatchReason = "same-name" | "known-name" | "similar-meaning" | "only-one-that-fits" | "chosen" | "several" | "none";

export interface SavedToolFieldPreview {
  key: string;
  label: string;
  description?: string;
  type: SavedToolFieldType;
  unit?: SavedToolUnit;
  required: boolean;
  column: string | null;
  why: SavedToolMatchReason;
  /** The column's own unit, as read or as the person said. */
  columnUnit?: SavedToolUnit;
  /** The unit the opened view shows. */
  shownUnit?: SavedToolUnit;
  choice: SavedToolFieldChoice;
  issues: SavedToolIssue[];
  /** The first values, as the source writes them and as the tool would show them. */
  examples: { from: string; to: string }[];
}

export interface SavedToolColumnView {
  name: string;
  type: SavedToolFieldType | "mixed" | "empty";
  units: SavedToolUnit[];
  examples: string[];
}

export interface SavedToolSourceView {
  sourceId: string;
  name: string;
  rowCount: number;
  columns: SavedToolColumnView[];
  problem?: "empty" | "not-a-table" | "too-many-rows" | "too-many-columns" | "bad-header" | "long-cell";
  /** The most rows, columns or letters this node reads, when that is the problem. */
  limit?: number;
}

export interface SavedToolInputPreview {
  inputId: string;
  label: string;
  description?: string;
  /** Titles of the parts that read this input. */
  parts: string[];
  /** The data it reads. None while nothing is chosen, and none when the person leaves its parts out. */
  sourceId: string | null;
  leftOut: boolean;
  fields: SavedToolFieldPreview[];
  rowCount: number;
  /** Rows with a blank in a required field, and whether they are left out. */
  blankRows: number;
  skipBlank: boolean;
  /** Rows beyond what the parts can show. */
  overLimit: number;
  ready: boolean;
}

export interface SavedToolPreviewWord extends SavedToolWord {
  /** The word names a unit, and the data is shown in this other one. */
  staleUnit?: string;
}

/**
 * Why a tool cannot open with data whose columns all fit, for a surface to word in the person's language. `what` is the
 * part, table or column it is about, by its name on the tool.
 */
export type SavedToolReason =
  | { kind: "nothing-left" }
  | { kind: "no-data" | "missing-part" | "one-scale"; what: string }
  /** Two rows of a table go by one name, so a choice of one would be a choice of both. */
  | { kind: "same-name"; what: string; value: string }
  /** Two units would be worked out together. */
  | { kind: "mixed-units"; what: string; units: [string, string] }
  /** A formula holds a number of its own in the first unit, and the data is in the second. */
  | { kind: "own-amount"; what: string; units: [string, string] }
  | { kind: "cannot-show"; what?: string };

export interface SavedToolPreview {
  version: number;
  compatibility: SavedToolCompatibility;
  sources: SavedToolSourceView[];
  inputs: SavedToolInputPreview[];
  needs: { needId: string; kind: SavedToolNeed["kind"]; parts: string[]; allowed: boolean }[];
  /** Controls the tool had that are not made again here. */
  actionsNotCarried: { label: string }[];
  words: SavedToolPreviewWord[];
  /** Why the parts cannot show this data although every column fits, in the node's words, for whoever builds tools. */
  problems: string[];
  /** The same for the person. Absent from a node that only has its own words. */
  reasons?: SavedToolReason[];
  /** Everything needed is chosen, and the tool would open. */
  ready: boolean;
}

export interface SavedToolOpened {
  conversationId: string;
  messageId: string;
  instanceId: string;
}

export type SavedToolChangeKind =
  | "name" | "description" | "title" | "word"
  | "input-added" | "input-removed"
  | "field-added" | "field-removed" | "field-type" | "field-unit" | "field-required"
  | "part-added" | "part-removed" | "part-replaced" | "part-setting"
  | "layout" | "connections" | "needs" | "sample" | "other";

export interface SavedToolChange {
  kind: SavedToolChangeKind;
  /** What changed, by its name on the tool. */
  what?: string;
  before?: string;
  after?: string;
}

/** Something that keeps a tool from being written to a file, or a file from being read as one. */
export interface SavedToolBlocker {
  kind: "path" | "token" | "personal" | "sample" | "code" | "link" | "reference";
  /** Where it is, by name. Never the value: a refusal that repeats a secret has leaked it. */
  where: string;
}

export type SavedToolImportAnswer =
  | { status: "ok"; name: string; inputs: { label: string; fields: string[] }[]; needs: SavedToolNeed["kind"][]; compatibility: SavedToolCompatibility; textFallback: string }
  | { status: "newer-version"; schemaVersion: number; name?: string; textFallback?: string }
  | { status: "refused"; code: "too-large" | "too-deep" | "not-json" | "not-a-tool" | "unknown-fields" | "invalid" | "changed"; fields?: string[] }
  | { status: "unsafe"; blockers: SavedToolBlocker[] };
