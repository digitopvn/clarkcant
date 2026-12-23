import {
  type CompositionSection,
  SAVED_TOOL_SCHEMA_VERSION,
  type SavedToolCompatibility,
  type SavedToolMissingPart,
  type SavedToolRecipe,
  LAYOUT_COMPOSITION_SCHEMA_VERSION,
  checkCompositionGraph,
  graphSections,
  partRowsProblems,
  readUnknownSavedTool,
  savedToolComponents,
  savedToolPartName,
  savedToolProblems,
  savedToolRecipeSchema,
} from "@clarkcant/contracts";
import { type CatalogRegistry, definitionDigest, validateProps } from "@clarkcant/widget-host";

import { SLOT_BY_FAMILY } from "../compose-layout.ts";

/**
 * Whether this node can still open a tool, and what to say when it cannot.
 *
 * A tool pins the exact parts it was made with. A part that was removed, turned off or withdrawn is not here, and one
 * that kept its name and changed is not the same part. Neither is replaced by itself: the tool is shown as words, and the
 * person picks a part that could stand in, if there is one.
 */

export type ReadTool =
  | { ok: true; recipe: SavedToolRecipe }
  | { ok: false; compatibility: Extract<SavedToolCompatibility, { status: "read-only" }>; name?: string; textFallback?: string };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A stored document as a tool. One a newer version wrote is not half-read: its name and words are, and nothing else. */
export function readTool(document: unknown, schemaVersion: number): ReadTool {
  const newer = schemaVersion > SAVED_TOOL_SCHEMA_VERSION;
  const layoutVersion = record(document) && record(document.composition) ? document.composition.schemaVersion : undefined;
  if (newer || (typeof layoutVersion === "number" && layoutVersion > LAYOUT_COMPOSITION_SCHEMA_VERSION)) {
    return { ok: false, compatibility: { status: "read-only", reason: "newer-version", ...(newer ? { schemaVersion } : {}) }, ...readUnknownSavedTool(document) };
  }
  const parsed = savedToolRecipeSchema.safeParse(document);
  if (parsed.success && savedToolProblems(parsed.data).length === 0) return { ok: true, recipe: parsed.data };
  return { ok: false, compatibility: { status: "read-only", reason: "unreadable" }, ...readUnknownSavedTool(document) };
}

export const slotOfFamily = (family: string): string | undefined =>
  Object.hasOwn(SLOT_BY_FAMILY, family) ? SLOT_BY_FAMILY[family] : family === "choice" || family === "input" ? family : undefined;

/** Parts on this node that take this one's settings, its data and its place in the wiring as they are. */
export function replacementsFor(recipe: SavedToolRecipe, section: CompositionSection, registry: CatalogRegistry): SavedToolMissingPart["candidates"] {
  const written = recipe.fills.some((fill) => fill.sectionId === section.sectionId) || recipe.options.some((options) => options.sectionId === section.sectionId);
  return registry.entries().flatMap(({ definition, family }) => {
    // Content is written for one part's own shape, so only another release of the same part can hold it.
    if (written ? definition.id !== section.definitionRef.id : slotOfFamily(family) !== section.slot && definition.id !== section.definitionRef.id) return [];
    const { rowsFrom } = section;
    if (rowsFrom !== undefined && (recipe.composition.data === undefined || partRowsProblems(recipe.composition.data, definition.id, rowsFrom, section.props).length > 0)) return [];
    const probe = { ...section.props, ...(section.dataRefs[0] === undefined ? {} : { datasetRef: section.dataRefs[0] }) };
    const pictures = section.slot === "image" || section.slot === "pictures";
    if (!written && !pictures && rowsFrom === undefined && !validateProps(definition, probe).ok) return [];
    if (recipe.composition.graph !== undefined) {
      const sections = recipe.composition.sections.map((part) => (part.sectionId !== section.sectionId ? part : { ...part, definitionRef: { ...part.definitionRef, id: definition.id } }));
      if (checkCompositionGraph(recipe.composition.graph, graphSections({ sections, data: recipe.composition.data })).length > 0) return [];
    }
    return [{ id: definition.id, version: definition.version, name: definition.id }];
  });
}

export function checkTool(recipe: SavedToolRecipe, registry: CatalogRegistry): SavedToolCompatibility {
  const parts = recipe.composition.sections.flatMap((section): SavedToolMissingPart[] => {
    const { id, version, digest } = section.definitionRef;
    const entry = registry.get(id, version);
    if (entry !== undefined && definitionDigest(entry.definition) === digest) return [];
    return [{
      sectionId: section.sectionId,
      title: savedToolPartName(section),
      id,
      version,
      reason: entry === undefined && registry.get(id) === undefined ? "missing" : "changed",
      candidates: replacementsFor(recipe, section, registry),
    }];
  });
  return parts.length === 0 ? { status: "ready" } : { status: "needs-replacement", parts };
}

/** The recipe with chosen parts in place of ones that are gone, or undefined when a choice was not one of the offered. */
export function replaceParts(
  recipe: SavedToolRecipe,
  choices: readonly { sectionId: string; id: string; version: string }[],
  registry: CatalogRegistry,
): SavedToolRecipe | undefined {
  let next = recipe;
  for (const choice of choices) {
    const section = next.composition.sections.find((candidate) => candidate.sectionId === choice.sectionId);
    const entry = registry.get(choice.id, choice.version);
    if (section === undefined || entry === undefined) return undefined;
    if (!replacementsFor(next, section, registry).some((offer) => offer.id === choice.id && offer.version === choice.version)) return undefined;
    const definitionRef = { id: entry.definition.id, version: entry.definition.version, digest: definitionDigest(entry.definition) };
    const composition = {
      ...next.composition,
      sections: next.composition.sections.map((candidate) => (candidate === section ? { ...section, definitionRef } : candidate)),
    };
    next = { ...next, composition, components: savedToolComponents(composition) };
  }
  return next;
}
