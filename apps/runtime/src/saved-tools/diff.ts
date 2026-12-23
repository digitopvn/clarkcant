import {
  type CompositionSection,
  type SavedToolChange,
  type SavedToolField,
  type SavedToolRecipe,
  savedToolPartName,
} from "@clarkcant/contracts";

import { sameUnit, unitLabel } from "./values.ts";
import { toolWords } from "./words.ts";

/**
 * What is different between two versions of a tool, as things a person can see on it.
 *
 * Fields, parts and words are named by what they are called on the tool. A difference this code has no name for is still
 * reported, as "something else changed", because a comparison that stays silent about it reads as "nothing did".
 */
export function compareTools(before: SavedToolRecipe, after: SavedToolRecipe): SavedToolChange[] {
  const changes: SavedToolChange[] = [];
  const note = (kind: SavedToolChange["kind"], what?: string, from?: string, to?: string): void => {
    changes.push({ kind, ...(what === undefined ? {} : { what }), ...(from === undefined ? {} : { before: from }), ...(to === undefined ? {} : { after: to }) });
  };
  if (before.name !== after.name) note("name", undefined, before.name, after.name);
  if ((before.description ?? "") !== (after.description ?? "")) note("description", undefined, before.description ?? "", after.description ?? "");
  if (before.title !== after.title) note("title", undefined, before.title, after.title);

  /* What the tool asks for. */
  const oldInputs = new Map(before.inputs.map((input) => [input.inputId, input]));
  const newInputs = new Map(after.inputs.map((input) => [input.inputId, input]));
  for (const [inputId, input] of newInputs) if (!oldInputs.has(inputId)) note("input-added", input.label);
  for (const [inputId, input] of oldInputs) {
    const now = newInputs.get(inputId);
    if (now === undefined) {
      note("input-removed", input.label);
      continue;
    }
    const oldFields = new Map(input.fields.map((field) => [field.key, field]));
    for (const field of now.fields) {
      const was = oldFields.get(field.key);
      const what = `${now.label} › ${field.label}`;
      if (was === undefined) note("field-added", what);
      else compareFields(was, field, what, note);
      oldFields.delete(field.key);
    }
    for (const field of oldFields.values()) note("field-removed", `${now.label} › ${field.label}`);
  }

  /* What it is made of. */
  const oldParts = new Map(before.composition.sections.map((section) => [section.sectionId, section]));
  const newParts = new Map(after.composition.sections.map((section) => [section.sectionId, section]));
  for (const [id, part] of newParts) {
    const was = oldParts.get(id);
    if (was === undefined) note("part-added", savedToolPartName(part));
    else if (partKey(was) !== partKey(part)) note("part-replaced", savedToolPartName(part), partLabel(was), partLabel(part));
  }
  for (const [id, part] of oldParts) if (!newParts.has(id)) note("part-removed", savedToolPartName(part));

  /* The words on it, by where they are. */
  const oldWords = new Map(toolWords(before).map((word) => [word.path, word.text]));
  for (const { path, text } of toolWords(after)) {
    const was = oldWords.get(path);
    if (path !== "/title" && was !== undefined && was !== text) note("word", undefined, was, text);
  }
  const settings = (section: CompositionSection): string => JSON.stringify(withoutWords(section.props));
  for (const [id, part] of newParts) {
    const was = oldParts.get(id);
    if (was !== undefined && settings(was) !== settings(part)) note("part-setting", savedToolPartName(part));
  }
  const { sections: _oldSections, layout: oldLayout, graph: oldGraph, data: oldData, provenance: _oldProvenance, ...oldRest } = before.composition;
  const { sections: _newSections, layout: newLayout, graph: newGraph, data: newData, provenance: _newProvenance, ...newRest } = after.composition;
  // A table is named for what is different about it: a formula, a unit, a choice it no longer offers.
  for (const table of newData?.tables ?? []) {
    const was = oldData?.tables.find((entry) => entry.key === table.key);
    if (was !== undefined && JSON.stringify(withoutWords(was)) !== JSON.stringify(withoutWords(table))) note("part-setting", table.label);
  }
  if (JSON.stringify(withoutWords([oldData?.transforms, oldData?.gaps])) !== JSON.stringify(withoutWords([newData?.transforms, newData?.gaps]))) note("other");
  if (JSON.stringify(withoutWords(oldLayout)) !== JSON.stringify(withoutWords(newLayout))) note("layout");
  const linksOf = (recipe: SavedToolRecipe): string => JSON.stringify([recipe.fills, recipe.options]);
  if (JSON.stringify(withoutWords(oldGraph)) !== JSON.stringify(withoutWords(newGraph)) || linksOf(before) !== linksOf(after)) note("connections");
  if (JSON.stringify(before.needs) !== JSON.stringify(after.needs)) note("needs");
  if (JSON.stringify(before.sample) !== JSON.stringify(after.sample)) note("sample");
  if (JSON.stringify(withoutWords(oldRest)) !== JSON.stringify(withoutWords(newRest))) note("other");
  return changes;
}

function compareFields(
  was: SavedToolField,
  now: SavedToolField,
  what: string,
  note: (kind: SavedToolChange["kind"], what?: string, before?: string, after?: string) => void,
): void {
  if ((was.description ?? "") !== (now.description ?? "")) note("description", what, was.description ?? "", now.description ?? "");
  if (was.type !== now.type) note("field-type", what, was.type, now.type);
  if (!sameUnit(was.unit, now.unit)) {
    note("field-unit", what, was.unit === undefined ? "" : unitLabel(was.unit), now.unit === undefined ? "" : unitLabel(now.unit));
  }
  if (was.required !== now.required) note("field-required", what, String(was.required), String(now.required));
}

const partKey = ({ definitionRef: ref }: CompositionSection): string => `${ref.id}@${ref.version}#${ref.digest}`;
const partLabel = ({ definitionRef: ref }: CompositionSection): string => `${ref.id} ${ref.version}`;

const WORD_KEYS = new Set(["title", "label", "placeholder", "description", "detail", "caption", "hint", "helpText", "equal", "different", "text", "content", "emptyText", "prompt", "name"]);

/** A value without its words, so a reworded title is reported once, as a word, and not again as a setting. */
function withoutWords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutWords);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([key, item]) => !(WORD_KEYS.has(key) && typeof item === "string")).map(([key, item]) => [key, withoutWords(item)]));
}
