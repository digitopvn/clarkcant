import type { SavedToolRecipe, SavedToolRow, SavedToolWord, SavedToolWordEdit } from "@clarkcant/contracts";

/**
 * The words on a tool, and whether any of them came from the data it was made from.
 *
 * A layout's rows are left behind by building the recipe without them. Its words are the way they can still get out: a
 * model that wrote "Expenses for An Phú" as a title put a client's name on the tool itself. So every word that travels is
 * listed for the person, and one that repeats a value from the rows has to be changed or kept on purpose.
 */

const ROLES: Readonly<Record<string, SavedToolWord["role"]>> = {
  title: "title",
  label: "label",
  placeholder: "placeholder",
  description: "description",
  detail: "description",
  caption: "description",
  hint: "description",
  helpText: "description",
  equal: "text",
  different: "text",
  text: "text",
  content: "text",
  emptyText: "text",
};

/** Names and settings a layout uses to refer to itself. They are never words, whatever they spell. */
const STRUCTURE = new Set([
  "sectionId", "slot", "kind", "op", "event", "key", "field", "from", "previous", "type", "definitionRef", "provenance",
  "dataRefs", "datasetRef", "schemaVersion", "compositionId", "instanceId", "templateId", "templateVersion", "catalogDigest",
  "timezone", "period", "textAlternative", "actionId", "align", "style", "order", "tone", "selection", "fn", "rowIdField", "id",
]);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const pointer = (path: readonly string[]): string => path.map((part) => `/${part.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

/** Every string in a value, with where it is. Structure is skipped, so what is left is a word or a setting. */
function* strings(value: unknown, path: readonly string[], name: string): Generator<{ path: readonly string[]; name: string; text: string }> {
  if (typeof value === "string") {
    if (value.trim() !== "") yield { path, name, text: value };
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* strings(item, [...path, String(index)], name);
  } else if (record(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (!STRUCTURE.has(key)) yield* strings(item, [...path, key], key);
    }
  }
}

/** Values of the rows a tool was made from, folded so that case, spacing and accents written another way still match. */
export class RowValues {
  readonly #values = new Set<string>();
  readonly #long: string[] = [];

  add(rows: readonly SavedToolRow[]): void {
    for (const row of rows) for (const cell of Object.values(row)) this.#addCell(cell);
  }

  #addCell(cell: unknown): void {
    const text = typeof cell === "number" ? String(cell) : typeof cell === "string" ? fold(cell) : "";
    // One character and a small number are everywhere; finding them on a label says nothing about a row.
    if (text.length < 2 || (/^\d+$/u.test(text) && text.length < 4) || this.#values.has(text)) return;
    this.#values.add(text);
    if (text.length >= 4) this.#long.push(text);
  }

  same(text: string): boolean {
    return this.#values.has(fold(text));
  }

  trace(text: string): SavedToolWord["trace"] {
    if (this.same(text)) return "same";
    // "1.450.000 ₫" on a label is the 1450000 of a row, so digits are also read without what groups them.
    const ungrouped = fold(text).replace(/(?<=\d)[.,\s'’](?=\d{3}(?!\d))/gu, "");
    const said = [fold(text), ungrouped].map(spaced);
    return this.#long.some((value) => said.some((words) => words.includes(spaced(value)))) ? "contains" : undefined;
  }
}

/** The words of a text with one space around each, so a value is found as whole words and not inside another. */
const spaced = (text: string): string => ` ${text.replace(/[^\p{L}\p{N}.,]+/gu, " ").replace(/[.,]+(?= |$)/gu, "").trim()} `;

function fold(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
}

/** Every word a person can read on the tool, in the order they meet it. Its name is asked for apart, so it is not here. */
export function toolWords(recipe: SavedToolRecipe, values?: RowValues): SavedToolWord[] {
  const words: SavedToolWord[] = [];
  const add = (path: readonly string[], role: SavedToolWord["role"], text: string): void => {
    const trace = values?.trace(text);
    words.push({ path: pointer(path), text, role, ...(trace === undefined ? {} : { trace }) });
  };
  add(["title"], "title", recipe.title);
  for (const found of strings(recipe.composition, ["composition"], "composition")) {
    const role = Object.hasOwn(ROLES, found.name) ? ROLES[found.name] : undefined;
    if (role !== undefined) add(found.path, role, found.text);
  }
  recipe.inputs.forEach((input, index) => {
    const at = ["inputs", String(index)];
    add([...at, "label"], "label", input.label);
    if (input.description !== undefined && input.description !== "") add([...at, "description"], "description", input.description);
    input.fields.forEach((field, position) => add([...at, "fields", String(position), "label"], "label", field.label));
  });
  // A button is often named after what it was for: "Email the An Phú report".
  recipe.actions.forEach((action, index) => {
    if (!action.returns) add(["actions", String(index), "label"], "label", action.label);
  });
  return words;
}

/**
 * Text in the layout that repeats a row and is not a word anyone can edit: a setting, or a place in a part this code does
 * not know. There is no safe way to change one, so a tool that has one is not saved, and the answer names where it is.
 */
export function strayRowValues(recipe: SavedToolRecipe, values: RowValues, fieldNames: ReadonlySet<string>): string[] {
  const where = new Set<string>();
  for (const { path, name, text } of strings(recipe.composition, [], "composition")) {
    if (Object.hasOwn(ROLES, name) || fieldNames.has(text)) continue;
    // One word that is a value is the value. A sentence is searched, because a value inside one is still a value.
    if (/\s/u.test(text.trim()) ? values.trace(text) === undefined : !values.same(text)) continue;
    const section = path[0] === "sections" ? recipe.composition.sections[Number(path[1])] : undefined;
    where.add(section === undefined ? (path[0] ?? "composition") : `${section.sectionId} › ${name}`);
  }
  return [...where];
}

function setAt(root: unknown, path: string, text: string): boolean {
  const parts = path.split("/").slice(1).map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
  let at: unknown = root;
  for (const part of parts.slice(0, -1)) {
    if (!(Array.isArray(at) || record(at)) || !Object.hasOwn(at, part)) return false;
    at = (at as Record<string, unknown>)[part];
  }
  const last = parts.at(-1);
  if (last === undefined || !(Array.isArray(at) || record(at)) || !Object.hasOwn(at, last)) return false;
  if (typeof (at as Record<string, unknown>)[last] !== "string") return false;
  (at as Record<string, unknown>)[last] = text;
  return true;
}

export type WordResult = { ok: true; recipe: SavedToolRecipe } | { ok: false; path: string };

/** The recipe with the person's words in place. Only a listed word can be set, so an edit cannot reach a setting. */
export function editWords(recipe: SavedToolRecipe, edits: readonly SavedToolWordEdit[]): WordResult {
  if (edits.length === 0) return { ok: true, recipe };
  const allowed = new Set(toolWords(recipe).map((word) => word.path));
  const next = structuredClone(recipe);
  for (const { path, text } of edits) {
    // A title or a label with nothing in it leaves a part nobody can name, on screen or to a screen reader.
    if (!allowed.has(path) || text === "" || !setAt(next, path, text)) return { ok: false, path };
  }
  return { ok: true, recipe: next };
}
