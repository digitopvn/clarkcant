import { createHash } from "node:crypto";

import {
  type AppIntentLocale,
  type CompositionRow,
  type Instant,
  MAX_SAVED_TOOL_SAMPLE_ROWS,
  type MessageBlock,
  SAVED_TOOL_FORMAT,
  SAVED_TOOL_SCHEMA_VERSION,
  type SavedToolBlocker,
  type SavedToolChange,
  type SavedToolCompatibility,
  type SavedToolCreateRequest,
  type SavedToolDetail,
  type SavedToolDraft,
  type SavedToolEditRequest,
  type SavedToolFile,
  type SavedToolImportAnswer,
  type SavedToolOpenRequest,
  type SavedToolOpened,
  type SavedToolPreview,
  type SavedToolPreviewRequest,
  type SavedToolRecipe,
  type SavedToolRow,
  type SavedToolSourceView,
  type SavedToolSummary,
  type SavedToolUnit,
  type SavedToolVariantRequest,
  type SurfaceCompositionSpec,
  blueprintOf,
  currentPart,
  savedToolBlockers,
  savedToolPartName,
  savedToolProblems,
  savedToolRecipeSchema,
} from "@clarkcant/contracts";
import { type CompositionHost, liveStateOf, openCompositionData, readSavedToolText, savedToolDigest } from "@clarkcant/core";
import {
  type NewSavedToolVersion,
  type SavedToolRecord,
  appendSavedToolVersion,
  findCompositionByInstance,
  getDatasetForPrincipal,
  getSavedTool,
  getSavedToolVersion,
  getWidgetInstance,
  insertSavedTool,
  listSavedToolVersions,
  listSavedTools,
  setSavedToolDeleted,
} from "@clarkcant/storage";

import {
  type ComposeDeps,
  composeLocale,
  dataDepsOf,
  persistComposition,
  replayComposition,
  rowsBySlotOf,
} from "../compose-mini-app.ts";
import { publishMiniAppData } from "../mini-app-data.ts";
import { statedLayoutRows } from "../stated-data.ts";
import { type Assembled, assembleTool, partsLeftOut } from "./assemble.ts";
import { type BoundInput, type FilledInput, type ProfiledTable, bindInput, profileTable } from "./binding.ts";
import { checkTool, readTool, replaceParts } from "./compatibility.ts";
import { compareTools } from "./diff.ts";
import { type ToolSource, describeTool, extractTool } from "./extract.ts";
import { proposeTable } from "./matching.ts";
import { sectionsReading, withoutParts } from "./prune.ts";
import { SOURCE_LIMITS, readSource } from "./sources.ts";
import { tablesInUnits } from "./tables.ts";
import { savedToolText } from "./text.ts";
import { mentionsUnit, sameUnit, unitLabel, unitNamed } from "./values.ts";
import { editWords, renameHeadings, toolWords, wordsToSave } from "./words.ts";

/**
 * Everything a person can do with a saved tool.
 *
 * A tool is private to the person who saved it, and it is data: saving, editing, restoring, undoing and deleting write to
 * its own two tables and to nothing else, so none of them can start, send or repeat anything. Opening one makes a new view
 * the way a proposed layout does, from the rows given now, with no permission carried in from where the tool was made.
 */

export interface SavedToolDeps {
  compose: ComposeDeps;
  /** How a surface's own tables are read, as the person left them. */
  compositionHost?: CompositionHost;
  principalId: string;
  /** Put the opened view in the conversation. The caller's, because a message is also indexed for search there. */
  appendReply: (input: { conversationId: string; messageId: string; blocks: MessageBlock[]; at: Instant }) => void;
  hasMessage: (conversationId: string, messageId: string) => boolean;
  hasConversation: (conversationId: string) => boolean;
}

export interface SavedToolRefusal {
  ok: false;
  status: number;
  code: string;
  message: string;
  extra?: Record<string, unknown>;
}
export type SavedToolResult<T> = { ok: true; value: T } | SavedToolRefusal;

const refuse = (status: number, code: string, message: string, extra?: Record<string, unknown>): SavedToolRefusal => ({
  ok: false, status, code, message, ...(extra === undefined ? {} : { extra }),
});
const done = <T>(value: T): SavedToolResult<T> => ({ ok: true, value });

const noTool = (): SavedToolRefusal => refuse(404, "SAVED_TOOL_UNKNOWN", "there is no such saved tool");
const changedMeanwhile = (current: number): SavedToolRefusal =>
  refuse(409, "SAVED_TOOL_CHANGED", "the tool has a newer version than the one this was based on; nothing was written", { currentVersion: current });

const localeOf = (deps: SavedToolDeps): AppIntentLocale => composeLocale(deps.compose, deps.principalId);


/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

function stored(deps: SavedToolDeps, toolId: string, version?: number): SavedToolResult<{ tool: SavedToolRecord; version: number; document: unknown; schemaVersion: number; name: string }> {
  const tool = getSavedTool(deps.compose.db, toolId, deps.principalId);
  if (tool === undefined) return noTool();
  const wanted = version ?? tool.currentVersion;
  const found = getSavedToolVersion(deps.compose.db, toolId, wanted);
  if (found === undefined) return refuse(404, "SAVED_TOOL_VERSION_UNKNOWN", "the tool has no such version");
  return done({ tool, version: wanted, document: found.document, schemaVersion: found.schemaVersion, name: found.name });
}

/** A version this node can work with, or why it is only shown. */
function usable(deps: SavedToolDeps, toolId: string, version?: number): SavedToolResult<{ tool: SavedToolRecord; version: number; recipe: SavedToolRecipe }> {
  const found = stored(deps, toolId, version);
  if (!found.ok) return found;
  const read = readTool(found.value.document, found.value.schemaVersion);
  if (!read.ok) return refuse(409, "SAVED_TOOL_READ_ONLY", "this node cannot open this version of the tool; it is shown as words", { compatibility: read.compatibility });
  return done({ tool: found.value.tool, version: found.value.version, recipe: read.recipe });
}

const stateOf = (compatibility: SavedToolCompatibility): SavedToolSummary["state"] => compatibility.status;

export function savedToolSummary(deps: SavedToolDeps, tool: SavedToolRecord): SavedToolSummary {
  const { db, registry } = deps.compose;
  const current = getSavedToolVersion(db, tool.toolId, tool.currentVersion);
  const read = readTool(current?.document, current?.schemaVersion ?? 0);
  const origin = tool.variantOf === undefined ? undefined : getSavedTool(db, tool.variantOf, deps.principalId);
  const originName = origin === undefined ? undefined : getSavedToolVersion(db, origin.toolId, origin.currentVersion)?.name;
  return {
    toolId: tool.toolId,
    name: current?.name ?? "",
    ...(read.ok && read.recipe.description !== undefined && read.recipe.description !== "" ? { description: read.recipe.description } : {}),
    version: tool.currentVersion,
    updatedAt: tool.updatedAt,
    ...(origin === undefined || originName === undefined ? {} : { variantOf: { toolId: origin.toolId, name: originName } }),
    hasSample: read.ok && read.recipe.sample !== undefined,
    state: read.ok ? stateOf(checkTool(read.recipe, registry)) : "read-only",
  };
}

export function listTools(deps: SavedToolDeps): SavedToolSummary[] {
  return listSavedTools(deps.compose.db, deps.principalId).map((tool) => savedToolSummary(deps, tool));
}

export function toolDetail(deps: SavedToolDeps, toolId: string, version?: number): SavedToolResult<SavedToolDetail> {
  const found = stored(deps, toolId, version);
  if (!found.ok) return found;
  const read = readTool(found.value.document, found.value.schemaVersion);
  return done({
    summary: savedToolSummary(deps, found.value.tool),
    version: found.value.version,
    versions: listSavedToolVersions(deps.compose.db, toolId).map(({ version: number, origin, createdAt, fromVersion }) => ({
      version: number, origin, createdAt, ...(fromVersion === undefined ? {} : { fromVersion }),
    })),
    compatibility: read.ok ? checkTool(read.recipe, deps.compose.registry) : read.compatibility,
    textFallback: read.ok ? read.recipe.textFallback : read.textFallback ?? found.value.name,
    ...(read.ok ? { recipe: read.recipe } : {}),
    words: read.ok ? toolWords(read.recipe) : [],
  });
}

export function compareVersions(deps: SavedToolDeps, toolId: string, from: number, to: number): SavedToolResult<{ from: number; to: number; changes: SavedToolChange[] }> {
  const before = usable(deps, toolId, from);
  if (!before.ok) return before;
  const after = usable(deps, toolId, to);
  if (!after.ok) return after;
  return done({ from, to, changes: compareTools(before.value.recipe, after.value.recipe) });
}

/* ------------------------------------------------------------------ *
 * Saving
 * ------------------------------------------------------------------ */

const cellsOf = (rows: readonly CompositionRow[]): SavedToolRow[] => rows.map((row) => ({ ...row.cells }));

/** A surface's tables as the person left them: their order, their parts and their rows, and every row there was before. */
function tablesOf(deps: SavedToolDeps, instanceId: string, composition: SurfaceCompositionSpec): Partial<ToolSource> {
  if (composition.data === undefined) return {};
  const opened = openCompositionData(deps.compositionHost, composition, deps.principalId, liveStateOf(deps.compose, instanceId)?.body ?? {});
  if (!opened.ok) return {};
  const { document } = opened;
  const { blueprint } = blueprintOf(composition, document);
  const started = deps.compositionHost?.sourceRows(deps.principalId, composition);
  const steps = [...document.past, ...document.future].flatMap((step) => step.changes.flatMap(({ key, before, after }) => (key.startsWith("row:") ? [before, after] : [])));
  return {
    composition: { ...composition, sections: composition.sections.map((section) => currentPart(section, document)), ...(blueprint === undefined ? {} : { data: blueprint.data }) },
    tables: new Map(Object.entries(document.tables).map(([key, rows]) => [key, cellsOf(rows)])),
    earlierRows: [
      ...(started?.ok === true ? Object.values(started.rows).flat() as SavedToolRow[] : []),
      ...cellsOf(steps.filter((row) => row !== undefined) as CompositionRow[]),
    ],
  };
}

function sourceOf(deps: SavedToolDeps, instanceId: string): SavedToolResult<ToolSource> {
  const { db } = deps.compose;
  const composition = findCompositionByInstance(db, instanceId, deps.principalId);
  if (composition === undefined) return refuse(404, "SAVED_TOOL_SOURCE_UNKNOWN", "there is no such mini-app to save");
  const datasets = new Map<string, ToolSource["datasets"] extends ReadonlyMap<string, infer V> ? V : never>();
  for (const [ref, rows] of statedLayoutRows(db, deps.principalId, composition)) {
    if (rows === undefined) continue;
    const document = getDatasetForPrincipal(db, ref, deps.principalId, "owned")?.document as { columns?: unknown } | undefined;
    const columns = Array.isArray(document?.columns) ? document.columns.filter((name): name is string => typeof name === "string") : Object.keys(rows[0] ?? {});
    datasets.set(ref, { columns, rows });
  }
  const title = getWidgetInstance(db, instanceId)?.props.title;
  return done({ composition, datasets, title: typeof title === "string" ? title : "", ...tablesOf(deps, instanceId, composition) });
}

function draftOf(deps: SavedToolDeps, instanceId: string): SavedToolResult<Extract<ReturnType<typeof extractTool>, { ok: true }>> {
  const source = sourceOf(deps, instanceId);
  if (!source.ok) return source;
  const draft = extractTool(source.value, { locale: localeOf(deps), now: deps.compose.now() });
  if (draft.ok) return done(draft);
  return draft.code === "nothing-left"
    ? refuse(409, "SAVED_TOOL_NOTHING_LEFT", "no part of this mini-app can be used with other data", { where: draft.where })
    : refuse(409, "SAVED_TOOL_HOLDS_DATA", "a setting of this mini-app repeats its data and cannot be separated from it", { where: draft.where });
}

export function draftTool(deps: SavedToolDeps, instanceId: string): SavedToolResult<SavedToolDraft> {
  const draft = draftOf(deps, instanceId);
  return draft.ok ? done(draft.value.draft) : draft;
}

const entryOf = (recipe: SavedToolRecipe, origin: NewSavedToolVersion["origin"], fromVersion?: number): NewSavedToolVersion => ({
  origin, name: recipe.name, schemaVersion: recipe.schemaVersion, document: recipe, ...(fromVersion === undefined ? {} : { fromVersion }),
});

/**
 * The last check before a version is written, whatever made it. What a tool says about itself in words is written again
 * from the names it has now, so a name the person took out is not still there in a sentence nobody showed them.
 */
function finished(deps: SavedToolDeps, changed: SavedToolRecipe): SavedToolResult<SavedToolRecipe> {
  const recipe: SavedToolRecipe = { ...changed, composition: {
    ...changed.composition,
    sections: changed.composition.sections.map((section) => ({ ...section, textAlternative: savedToolPartName(section) })),
  } };
  const parsed = savedToolRecipeSchema.safeParse({ ...recipe, textFallback: describeTool(recipe, localeOf(deps)) });
  const problems = parsed.success ? savedToolProblems(parsed.data) : parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.map(String).join(".")}: ${issue.message}`);
  if (!parsed.success || problems.length > 0) return refuse(400, "SAVED_TOOL_INVALID", problems.slice(0, 3).join("; "));
  return done(parsed.data);
}

function insertTool(deps: SavedToolDeps, recipe: SavedToolRecipe, origin: NewSavedToolVersion["origin"], variantOf?: string, id?: string): SavedToolResult<SavedToolSummary> {
  const checked = finished(deps, recipe);
  if (!checked.ok) return checked;
  const { db, newId, now } = deps.compose;
  const toolId = id ?? newId("stool");
  insertSavedTool(db, { toolId, ownerPrincipalId: deps.principalId, first: entryOf(checked.value, origin), at: now(), ...(variantOf === undefined ? {} : { variantOf }) });
  return done(savedToolSummary(deps, getSavedTool(db, toolId, deps.principalId) as SavedToolRecord));
}

export function createTool(deps: SavedToolDeps, request: SavedToolCreateRequest): SavedToolResult<SavedToolSummary> {
  // Read again rather than taken from the page: what is stored is what the node took out, not what it was sent back.
  const draft = draftOf(deps, request.instanceId);
  if (!draft.ok) return draft;
  const { values, rows, shown } = draft.value;
  const { recipe, contents } = draft.value.draft;
  const edited = editWords(recipe, request.words ?? []);
  if (!edited.ok) return refuse(400, "SAVED_TOOL_WORD_UNKNOWN", "one of the words is empty or is not on this tool", { path: edited.path });
  // A part that carries its own content stays only when the person asked to keep what it shows.
  const asked = new Set(request.keepContent ?? []);
  const omitted = new Set(contents.map((part) => part.sectionId).filter((sectionId) => !asked.has(sectionId)));
  const content = edited.recipe.composition.sections.flatMap(({ sectionId }) => {
    const part = shown.get(sectionId);
    return part === undefined || !asked.has(sectionId) ? [] : [{ sectionId, ...part }];
  });
  const keep = new Set(request.keepWords ?? []);
  const sampled = edited.recipe.inputs.flatMap(({ inputId }) => {
    const first = (request.sampleInputs ?? []).includes(inputId) ? rows.get(inputId)?.slice(0, MAX_SAVED_TOOL_SAMPLE_ROWS) ?? [] : [];
    return first.length === 0 ? [] : [{ inputId, rows: first }];
  });
  // Renamed before the words are read again, or a column's old name would still be there to repeat the data.
  const named = renameHeadings({
    ...edited.recipe, name: request.name,
    ...(request.description === undefined || request.description === "" ? {} : { description: request.description }),
    ...(sampled.length === 0 ? {} : { sample: { inputs: sampled } }),
    ...(content.length === 0 ? {} : { kept: content }),
  }, recipe, request.words ?? []);
  const chosen = withoutParts(named, omitted);
  if (chosen === undefined) return refuse(409, "SAVED_TOOL_NO_PART_LEFT", "every part of this mini-app shows its own content; choose one to keep");
  const traces = wordsToSave(named, chosen, values).filter((word) => word.trace !== undefined && !keep.has(word.path));
  for (const [path, text] of [["name", named.name], ["description", named.description ?? ""]] as const) {
    const trace = values.trace(text);
    if (trace !== undefined && !keep.has(path)) traces.push({ path, text, role: path, trace });
  }
  if (traces.length > 0) {
    return refuse(409, "SAVED_TOOL_WORDS_REPEAT_DATA", "some words on the tool repeat its data; change them or keep them on purpose", { words: traces });
  }
  return insertTool(deps, chosen, "saved");
}

/* ------------------------------------------------------------------ *
 * Versions
 * ------------------------------------------------------------------ */

function append(deps: SavedToolDeps, toolId: string, expectedVersion: number, entry: NewSavedToolVersion): SavedToolResult<SavedToolSummary> {
  const { db, now } = deps.compose;
  if (appendSavedToolVersion(db, { toolId, ownerPrincipalId: deps.principalId, expectedVersion, entry, at: now() }) === undefined) {
    const tool = getSavedTool(db, toolId, deps.principalId);
    return tool === undefined ? noTool() : changedMeanwhile(tool.currentVersion);
  }
  return done(savedToolSummary(deps, getSavedTool(db, toolId, deps.principalId) as SavedToolRecord));
}

export function editTool(deps: SavedToolDeps, toolId: string, request: SavedToolEditRequest): SavedToolResult<SavedToolSummary> {
  const found = usable(deps, toolId);
  if (!found.ok) return found;
  if (found.value.version !== request.expectedVersion) return changedMeanwhile(found.value.version);
  const edited = editWords(found.value.recipe, request.words ?? []);
  if (!edited.ok) return refuse(400, "SAVED_TOOL_WORD_UNKNOWN", "one of the words is empty or is not on this tool", { path: edited.path });
  let next = edited.recipe;
  if (request.replace !== undefined) {
    const replaced = replaceParts(next, request.replace, deps.compose.registry);
    if (replaced === undefined) return refuse(409, "SAVED_TOOL_REPLACEMENT_REFUSED", "that part cannot stand in for the one the tool was made with");
    next = replaced;
  }
  for (const change of request.fields ?? []) {
    if (!next.inputs.some((input) => input.inputId === change.inputId && input.fields.some((field) => field.key === change.key))) {
      return refuse(400, "SAVED_TOOL_FIELD_UNKNOWN", "the tool has no such field");
    }
    next = { ...next, inputs: next.inputs.map((input) => (input.inputId !== change.inputId ? input : {
      ...input,
      fields: input.fields.map((field) => (field.key !== change.key ? field : {
        ...field,
        ...(change.required === undefined ? {} : { required: change.required }),
        ...(change.description === undefined ? {} : { description: change.description }),
      })),
    })) };
  }
  if (request.leaveOut !== undefined) {
    const known = new Set(next.composition.sections.map((section) => section.sectionId));
    if (request.leaveOut.some((id) => !known.has(id))) return refuse(400, "SAVED_TOOL_PART_UNKNOWN", "the tool has no such part");
    const left = withoutParts(next, new Set(request.leaveOut));
    if (left === undefined) return refuse(409, "SAVED_TOOL_NO_PART_LEFT", "a tool keeps at least one part; nothing was changed");
    next = left;
  }
  if (request.name !== undefined) next = { ...next, name: request.name };
  if (request.description !== undefined) next = { ...next, description: request.description };
  if (request.dropSample === true) {
    const { sample: _sample, ...rest } = next;
    next = rest;
  }
  const checked = finished(deps, renameHeadings(next, found.value.recipe, request.words ?? []));
  if (!checked.ok) return checked;
  if (compareTools(found.value.recipe, checked.value).length === 0) return done(savedToolSummary(deps, found.value.tool));
  return append(deps, toolId, request.expectedVersion, entryOf(checked.value, "edited"));
}

/** Bring an earlier version's content back as a new version. What came between stays in the history. */
export function restoreVersion(deps: SavedToolDeps, toolId: string, version: number, expectedVersion: number, origin: "restored" | "undone" = "restored"): SavedToolResult<SavedToolSummary> {
  const found = stored(deps, toolId, version);
  if (!found.ok) return found;
  if (found.value.tool.currentVersion !== expectedVersion) return changedMeanwhile(found.value.tool.currentVersion);
  const { document, schemaVersion, name } = found.value;
  return append(deps, toolId, expectedVersion, { origin, fromVersion: version, name, schemaVersion, document });
}

/** Take back the last change. Doing it again brings the change back, because the undo was itself the last change. */
export function undoTool(deps: SavedToolDeps, toolId: string, expectedVersion: number): SavedToolResult<SavedToolSummary> {
  if (getSavedTool(deps.compose.db, toolId, deps.principalId) === undefined) return noTool();
  if (expectedVersion < 2) return refuse(409, "SAVED_TOOL_NOTHING_TO_UNDO", "this is the tool's first version");
  return restoreVersion(deps, toolId, expectedVersion - 1, expectedVersion, "undone");
}

export function cloneTool(deps: SavedToolDeps, toolId: string, name: string): SavedToolResult<SavedToolSummary> {
  const found = usable(deps, toolId);
  if (!found.ok) return found;
  return insertTool(deps, { ...found.value.recipe, name }, "copied");
}

export function deleteTool(deps: SavedToolDeps, toolId: string, deleted: boolean): SavedToolResult<{ deleted: boolean }> {
  const { db, now } = deps.compose;
  return setSavedToolDeleted(db, { toolId, ownerPrincipalId: deps.principalId, deleted, at: now() }) ? done({ deleted }) : noTool();
}

/* ------------------------------------------------------------------ *
 * New data
 * ------------------------------------------------------------------ */

interface Bound {
  recipe: SavedToolRecipe;
  sources: SavedToolSourceView[];
  inputs: Map<string, BoundInput>;
  filled: Map<string, FilledInput>;
}

function bindTool(deps: SavedToolDeps, saved: SavedToolRecipe, request: SavedToolPreviewRequest): SavedToolResult<Bound> {
  const edited = editWords(saved, request.words ?? []);
  if (!edited.ok) return refuse(400, "SAVED_TOOL_WORD_UNKNOWN", "one of the words is empty or is not on this tool", { path: edited.path });
  const { recipe } = edited;
  const locale = localeOf(deps);
  const tables = new Map<string, ProfiledTable>();
  const sources = request.sources.map((source): SavedToolSourceView => {
    const read = readSource(source);
    if (!read.ok) {
      const limit = SOURCE_LIMITS[read.problem];
      return { sourceId: source.sourceId, name: source.name, rowCount: 0, columns: [], problem: read.problem, ...(limit === undefined ? {} : { limit }) };
    }
    const profiled = profileTable(read.table);
    tables.set(source.sourceId, profiled);
    return {
      sourceId: source.sourceId,
      name: source.name,
      rowCount: read.table.rows.length,
      columns: read.table.columns.map((name) => {
        const profile = profiled.profiles.get(name);
        const examples = read.table.rows.map((row) => row[name]).filter((cell) => cell !== null && cell !== undefined && cell !== "");
        return { name, type: profile?.type ?? "empty", units: profile?.units ?? [], examples: examples.slice(0, 3).map((cell) => String(cell).slice(0, 80)) };
      }),
    };
  });
  const partNames = new Map(recipe.composition.sections.map((section) => [section.sectionId, savedToolPartName(section)]));
  const [onlySource, ...otherSources] = request.sources;
  const readable = [...tables].map(([sourceId, { profiles }]) => ({ sourceId, columns: [...profiles].map(([name, profile]) => ({ name, profile })) }));
  const inputs = new Map<string, BoundInput>();
  const filled = new Map<string, FilledInput>();
  for (const input of recipe.inputs) {
    // One table usually fills the whole tool, so it is offered to every input until the person says otherwise. Of several,
    // an input is offered the one with its columns.
    const offered = otherSources.length === 0 ? onlySource : proposeTable(input.fields, readable);
    const binding = request.bindings?.find((candidate) => candidate.inputId === input.inputId)
      ?? (offered === undefined ? undefined : { inputId: input.inputId, sourceId: offered.sourceId });
    const map = recipe.fills.find((fill) => fill.inputId === input.inputId && fill.part === "map");
    const positions = new Map<string, "longitude" | "latitude">();
    for (const place of ["longitude", "latitude"] as const) {
      const key = map?.places[place];
      if (key !== undefined) positions.set(key, place);
    }
    const bound = bindInput({
      input,
      sourceName: request.sources.find((source) => source.sourceId === binding?.sourceId)?.name,
      editable: (recipe.composition.tableSources ?? []).some((source) => source.ref === `input:${input.inputId}`),
      parts: sectionsReading(recipe, input.inputId).map((id) => partNames.get(id) ?? id),
      positions,
      binding,
      source: binding === undefined || binding.sourceId === null ? undefined : tables.get(binding.sourceId),
      locale,
    });
    inputs.set(input.inputId, bound);
    if (bound.filled !== undefined) filled.set(input.inputId, bound.filled);
  }
  return done({ recipe, sources, inputs, filled });
}

function assemble(deps: SavedToolDeps, recipe: SavedToolRecipe, filled: ReadonlyMap<string, FilledInput>, allow: readonly string[]): Assembled {
  const { compose } = deps;
  const locale = localeOf(deps);
  const timezone = compose.timezone();
  const allowed = new Set(recipe.needs.map((need) => need.needId).filter((id) => allow.includes(id)));
  // This node's own records are read only when the person turned one of them on for this opening.
  const published = allowed.size === 0 ? undefined : publishMiniAppData(dataDepsOf(compose), {
    principalId: deps.principalId, period: recipe.composition.initialState.period, timezone, locale,
  });
  return assembleTool({
    recipe, filled, allowed, registry: compose.registry, newId: compose.newId, locale, timezone,
    rowsBySlot: published === undefined ? {} : rowsBySlotOf(published),
    pictureRefs: published?.pictureRefs ?? [],
    ...(published?.imageRefs[0] === undefined ? {} : { imageRef: published.imageRefs[0] }),
  });
}

/** Units the data is shown in that differ from the tool's own, from the old one to the new. */
function changedUnits(recipe: SavedToolRecipe, filled: ReadonlyMap<string, FilledInput>): { was: SavedToolUnit; now: SavedToolUnit }[] {
  return recipe.inputs.flatMap((input) => input.fields.flatMap((field) => {
    const now = filled.get(input.inputId)?.units.get(field.key);
    return field.unit === undefined || now === undefined || sameUnit(field.unit, now) ? [] : [{ was: field.unit, now }];
  }));
}

export function previewTool(deps: SavedToolDeps, toolId: string, request: SavedToolPreviewRequest): SavedToolResult<SavedToolPreview> {
  const found = usable(deps, toolId, request.version);
  if (!found.ok) return found;
  const bound = bindTool(deps, found.value.recipe, request);
  if (!bound.ok) return bound;
  const { recipe, sources, inputs, filled } = bound.value;
  const compatibility = checkTool(recipe, deps.compose.registry);
  const allow = request.allow ?? [];
  const settled = compatibility.status === "ready" && [...inputs.values()].every(({ preview }) => preview.ready);
  const trial = settled ? assemble(deps, recipe, filled, allow) : undefined;
  const { problems, reasons } = trial === undefined || trial.ok ? { problems: [], reasons: [] } : trial;
  const units = changedUnits(recipe, filled);
  const partNames = new Map(recipe.composition.sections.map((section) => [section.sectionId, savedToolPartName(section)]));
  return done({
    version: found.value.version,
    compatibility,
    sources,
    inputs: [...inputs.values()].map(({ preview }) => preview),
    needs: recipe.needs.map((need) => ({
      needId: need.needId, kind: need.kind, allowed: allow.includes(need.needId), parts: need.sectionIds.map((id) => partNames.get(id) ?? id),
    })),
    actionsNotCarried: recipe.actions.filter((action) => !action.returns).map(({ label }) => ({ label })),
    words: toolWords(recipe, undefined, false).map((word) => {
      const stale = units.find(({ was }) => mentionsUnit(word.text, was));
      return { ...word, ...(stale === undefined ? {} : { staleUnit: unitLabel(stale.now) }) };
    }),
    problems,
    reasons,
    ready: settled && problems.length === 0,
  });
}

const notReady = (preview: SavedToolPreview): SavedToolRefusal =>
  refuse(409, "SAVED_TOOL_NOT_READY", "something about the data still needs a choice; nothing was made", { preview });

/** The tool's own example rows as if a person had given them. */
function sampleRows(recipe: SavedToolRecipe): Map<string, FilledInput> {
  return new Map((recipe.sample?.inputs ?? []).flatMap(({ inputId, rows }) => {
    const input = recipe.inputs.find((candidate) => candidate.inputId === inputId);
    if (input === undefined) return [];
    return [[inputId, {
      inputId, rows, example: true,
      columns: new Map(input.fields.filter((field) => rows.some((row) => Object.hasOwn(row, field.key))).map((field) => [field.key, field.label])),
      units: new Map(input.fields.flatMap((field) => (field.unit === undefined ? [] : [[field.key, field.unit] as const]))),
    }] as const];
  }));
}

/** The message an opening writes to, named by the request so that asking twice opens one view. */
const messageIdFor = (principalId: string, toolId: string, requestId: string): string =>
  `msg_tool${createHash("sha256").update(JSON.stringify([principalId, toolId, requestId])).digest("hex").slice(0, 32)}`;

export function openTool(deps: SavedToolDeps, toolId: string, request: SavedToolOpenRequest): SavedToolResult<SavedToolOpened> {
  const { compose, principalId } = deps;
  if (!deps.hasConversation(request.conversationId)) return refuse(404, "CONVERSATION_NOT_FOUND", "there is no such conversation to open the tool in");
  const overview = compose.registry.get("canvas.overview@1")?.definition;
  if (overview === undefined) return refuse(409, "SAVED_TOOL_DOES_NOT_FIT", "this node cannot draw a mini-app");
  const messageId = messageIdFor(principalId, toolId, request.requestId);
  const call = { conversationId: request.conversationId, messageId, principalId, toolCallId: request.requestId };
  const place = (outcome: ReturnType<typeof persistComposition>): SavedToolResult<SavedToolOpened> => {
    if (!outcome.ok) return refuse(409, "SAVED_TOOL_DOES_NOT_FIT", outcome.message, { problems: outcome.problems ?? [] });
    if (!deps.hasMessage(request.conversationId, messageId)) {
      deps.appendReply({ conversationId: request.conversationId, messageId, blocks: [outcome.block], at: compose.now() });
    }
    return done({ conversationId: request.conversationId, messageId, instanceId: outcome.instanceId });
  };
  const replayed = replayComposition(compose, call, overview);
  if (replayed !== undefined) return place(replayed);

  const found = usable(deps, toolId, request.version);
  if (!found.ok) return found;
  let { recipe } = found.value;
  let filled: ReadonlyMap<string, FilledInput>;
  if (request.sample === true) {
    if (recipe.sample === undefined) return refuse(409, "SAVED_TOOL_NO_SAMPLE", "this tool keeps no example rows");
    const compatibility = checkTool(recipe, compose.registry);
    if (compatibility.status !== "ready") return refuse(409, "SAVED_TOOL_NEEDS_REPLACEMENT", "a part of this tool is not on this node", { compatibility });
    filled = sampleRows(recipe);
    recipe = { ...recipe, title: savedToolText(localeOf(deps)).sampleTitle(recipe.title).slice(0, 200) };
  } else {
    const preview = previewTool(deps, toolId, request);
    if (!preview.ok) return preview;
    if (preview.value.compatibility.status !== "ready") {
      return refuse(409, "SAVED_TOOL_NEEDS_REPLACEMENT", "a part of this tool is not on this node", { compatibility: preview.value.compatibility });
    }
    if (!preview.value.ready) return notReady(preview.value);
    const bound = bindTool(deps, recipe, request);
    if (!bound.ok) return bound;
    ({ recipe, filled } = bound.value);
  }

  const view = assemble(deps, recipe, filled, request.allow ?? []);
  if (!view.ok) return refuse(409, "SAVED_TOOL_DOES_NOT_FIT", "the parts cannot show this data", { problems: view.problems });
  const {
    schemaVersion: _schemaVersion, compositionId: _compositionId, instanceId: _instanceId, catalogDigest: _catalogDigest, sections: _sections,
    actions: _actions, provenance: _provenance, initialState, templateId, templateVersion, layout, graph,
    ...carried
  } = view.composition;
  // Refused before anything is stored: a view without one of its parts would be found again and shown as the tool.
  const unknown = Object.keys(carried);
  if (unknown.length > 0) return refuse(409, "SAVED_TOOL_DOES_NOT_FIT", "this node opens mini-apps without a part this tool needs", { problems: unknown });
  return place(persistComposition(compose, call, overview, {
    templateId, templateVersion,
    sections: view.sections,
    statedDatasets: view.datasets,
    ...(view.tables === undefined ? {} : { tables: view.tables }),
    ...(layout === undefined ? {} : { layout }),
    ...(graph === undefined ? {} : { graph }),
    period: initialState.period,
    timezone: compose.timezone(),
    selector: { mode: "explicit" },
    title: recipe.title,
    textAlternative: view.textAlternative,
  }));
}

/* ------------------------------------------------------------------ *
 * Variants
 * ------------------------------------------------------------------ */

/** A part's unit, where the tool now expects another one. */
function reunit(shown: unknown, units: readonly { was: SavedToolUnit; now: SavedToolUnit }[]): unknown {
  const named = typeof shown === "string" ? unitNamed(shown) : undefined;
  const change = named === undefined ? undefined : units.find(({ was }) => sameUnit(was, named));
  return change === undefined ? shown : unitLabel(change.now);
}

/**
 * A new tool shaped by how this one was just fitted to other data: the units kept, the parts left out, the words changed
 * and the names the columns had. The data itself is not read again and is not in it, and the first tool is not touched.
 */
export function saveVariant(deps: SavedToolDeps, toolId: string, request: SavedToolVariantRequest): SavedToolResult<SavedToolSummary> {
  const { name, ...fitted } = request;
  const found = usable(deps, toolId, request.version);
  if (!found.ok) return found;
  const bound = bindTool(deps, found.value.recipe, fitted);
  if (!bound.ok) return bound;
  const { recipe, inputs, filled } = bound.value;
  if (request.sources.length > 0) {
    const preview = previewTool(deps, toolId, fitted);
    if (!preview.ok) return preview;
    if (!preview.value.ready && preview.value.compatibility.status === "ready") return notReady(preview.value);
  }
  const units = changedUnits(recipe, filled);
  const leftOut = new Set([...inputs.values()].filter(({ preview }) => preview.leftOut).map(({ preview }) => preview.inputId));
  const stand = new Map(recipe.inputs.filter((input) => !leftOut.has(input.inputId)).map((input) =>
    [input.inputId, filled.get(input.inputId) ?? { inputId: input.inputId, rows: [], columns: new Map(), units: new Map() }] as const));
  // Needs are not allowed or refused by a variant: it still says what it could use, and is still given none of it.
  const gone = leftOut.size === 0 ? new Set<string>() : partsLeftOut(recipe, stand, new Set(recipe.needs.map((need) => need.needId)));
  const left = withoutParts(recipe, new Set([...gone, ...keptParts(recipe)]));
  if (left === undefined) return refuse(409, "SAVED_TOOL_NO_PART_LEFT", "every part of the tool is left out");
  const { sample: _sample, ...kept } = left;
  const { composition } = left;
  const variant: SavedToolRecipe = {
    ...kept,
    name,
    inputs: left.inputs.map((input) => ({
      ...input,
      fields: input.fields.map((field) => {
        const column = filled.get(input.inputId)?.columns.get(field.key);
        const shown = filled.get(input.inputId)?.units.get(field.key);
        const knownAs = [...new Set([...(column === undefined ? [] : [column]), ...(field.knownAs ?? [])])].slice(0, 8);
        return { ...field, ...(knownAs.length === 0 ? {} : { knownAs }), ...(field.unit === undefined || shown === undefined ? {} : { unit: shown }) };
      }),
    })),
    composition: {
      ...composition,
      ...(composition.data === undefined ? {} : { data: tablesInUnits(composition.data, composition.tableSources ?? [], left.inputs, (inputId) => filled.get(inputId)?.units, localeOf(deps)).data }),
      sections: units.length === 0 ? composition.sections : composition.sections.map((section) => ({
        ...section,
        props: {
          ...section.props,
          ...(section.props.unit === undefined ? {} : { unit: reunit(section.props.unit, units) }),
          ...(Array.isArray(section.props.columns) ? { columns: section.props.columns.map((column: unknown) => reunitColumn(column, units)) } : {}),
        },
      })),
    },
    provenance: { ...recipe.provenance, createdAt: deps.compose.now(), from: "saved-tool" },
  };
  return insertTool(deps, variant, "variant", toolId);
}

function reunitColumn(column: unknown, units: readonly { was: SavedToolUnit; now: SavedToolUnit }[]): unknown {
  if (typeof column !== "object" || column === null || !("format" in column)) return column;
  const { format } = column;
  return typeof format === "object" && format !== null && "unit" in format ? { ...column, format: { ...format, unit: reunit(format.unit, units) } } : column;
}

/* ------------------------------------------------------------------ *
 * Files
 * ------------------------------------------------------------------ */

export type SavedToolExport = { file: SavedToolFile; filename: string };

/** The parts whose content the person asked the tool to keep. */
const keptParts = (recipe: SavedToolRecipe): Set<string> => new Set(recipe.kept?.map((part) => part.sectionId));

const blocked = (blockers: SavedToolBlocker[]): SavedToolRefusal =>
  refuse(409, "SAVED_TOOL_NOT_PORTABLE", "the tool holds something a file must not carry; no file was made", { blockers });

/** A file name from the tool's name, in characters every system takes. */
function fileNameFor(name: string): string {
  const plain = name.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d").replaceAll("Đ", "D").replace(/[^A-Za-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").toLowerCase();
  return `${plain.slice(0, 60) || "tool"}.clark-tool.json`;
}

export function exportTool(deps: SavedToolDeps, toolId: string, options: { version?: number; withoutSample: boolean }): SavedToolResult<SavedToolExport> {
  const found = usable(deps, toolId, options.version);
  if (!found.ok) return found;
  // A part that kept what it showed stays behind with it: that content never leaves this node.
  const portable = withoutParts(found.value.recipe, keptParts(found.value.recipe));
  if (portable === undefined) return refuse(409, "SAVED_TOOL_NOTHING_PORTABLE", "every part of the tool keeps what it showed, which stays on this node; there is nothing to put in a file");
  const { sample, ...stored } = portable === found.value.recipe
    ? portable
    : { ...portable, textFallback: describeTool(portable, localeOf(deps)) };
  // The headings other data had help to match the next file here. No page lists them as words on the tool, so a file
  // carries none but the name the tool itself reads the column by.
  const tool = { ...stored, inputs: stored.inputs.map((input) => ({ ...input, fields: input.fields.map(({ knownAs, ...field }) =>
    (knownAs?.includes(field.key) === true ? { ...field, knownAs: [field.key] } : field)) })) };
  const blockers = savedToolBlockers(sample === undefined || options.withoutSample ? tool : { ...tool, sample });
  if (blockers.length > 0) return blocked(blockers);
  return done({
    filename: fileNameFor(tool.name),
    file: { format: SAVED_TOOL_FORMAT, schemaVersion: SAVED_TOOL_SCHEMA_VERSION, exportedAt: deps.compose.now(), tool, digest: savedToolDigest(tool) },
  });
}

/** What a file holds, read and not kept. Nothing in it is opened, fetched or run to answer this. */
export function inspectFile(deps: SavedToolDeps, text: string): SavedToolImportAnswer {
  const read = readSavedToolText(text);
  if (!read.ok) return read.answer;
  const { recipe } = read;
  return {
    status: "ok",
    name: recipe.name,
    inputs: recipe.inputs.map((input) => ({ label: input.label, fields: input.fields.map((field) => field.label) })),
    needs: recipe.needs.map((need) => need.kind),
    compatibility: checkTool(recipe, deps.compose.registry),
    textFallback: recipe.textFallback,
  };
}

export function importTool(deps: SavedToolDeps, text: string): SavedToolResult<SavedToolSummary> {
  const read = readSavedToolText(text);
  if (!read.ok) return refuse(409, "SAVED_TOOL_FILE_REFUSED", "the file cannot be kept as a tool; nothing was imported", { answer: read.answer });
  return keepImported(deps, read.recipe);
}

/** Keep a tool that was read from a file and passed its checks, under `toolId` when the caller names one. */
export function keepImported(deps: SavedToolDeps, recipe: SavedToolRecipe, toolId?: string): SavedToolResult<SavedToolSummary> {
  return insertTool(deps, { ...recipe, provenance: { ...recipe.provenance, from: "file" } }, "imported", undefined, toolId);
}
