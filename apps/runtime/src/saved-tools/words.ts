import { ROW_ID_FIELD, type LayoutNode, type SavedToolRecipe, type SavedToolRow, type SavedToolWord, type SavedToolWordEdit, layoutSectionIds } from "@clarkcant/contracts";

import { NamedInRows, labelSays, renameColumn, renameNamed, saysMore } from "./column-names.ts";
import { sectionsReading } from "./prune.ts";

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
  prompt: "text",
  examples: "text",
};

/** Names and settings a layout uses to refer to itself. They are never words, whatever they spell. */
const STRUCTURE = new Set([
  "sectionId", "slot", "kind", "op", "event", "key", "field", "from", "previous", "type", "definitionRef", "provenance",
  "dataRefs", "datasetRef", "schemaVersion", "compositionId", "instanceId", "templateId", "templateVersion", "catalogDigest",
  "timezone", "period", "rowsFrom", "tableSources", "textAlternative", "actionId", "align", "style", "order", "tone", "selection", "fn", "rowIdField", "id",
]);

/** The words of a table the person can change. Its keys differ from a part's: `name` is a word here, and `args` holds the text a formula compares with. */
const TABLE_ROLES: Readonly<Record<string, SavedToolWord["role"]>> = {
  ...ROLES,
  name: "label",
  need: "description",
  does: "description",
  reach: "description",
  step: "description",
  options: "text",
  args: "text",
  calculate: "text",
  to: "text",
  where: "text",
};
const TABLE_STRUCTURE = new Set([...STRUCTURE, "roles", "rowId", "origin", "unit", "of", "total", "input", "lookup", "matching", "mode", "arrange", "table", "fields"]);
/** Where a formula keeps a text it compares with. One that is an option of a choice is that option's word. */
const LITERALS = new Set(["args", "calculate", "to", "where"]);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const pointer = (path: readonly string[]): string => path.map((part) => `/${part.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

/** Every string in a value, with where it is. Structure is skipped, so what is left is a word or a setting. */
function* strings(value: unknown, path: readonly string[], name: string, inTables = false): Generator<{ path: readonly string[]; name: string; text: string; role?: SavedToolWord["role"] }> {
  if (typeof value === "string") {
    const roles = inTables ? TABLE_ROLES : ROLES;
    const role = Object.hasOwn(roles, name) ? roles[name] : undefined;
    if (value.trim() !== "") yield { path, name, text: value, ...(role === undefined ? {} : { role }) };
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* strings(item, [...path, String(index)], name, inTables);
  } else if (record(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (!(inTables ? TABLE_STRUCTURE : STRUCTURE).has(key)) yield* strings(item, [...path, key], key, inTables);
    }
  }
}

/** Every string of a layout: its parts and wiring, then its tables, which name things in their own way. */
function* layoutStrings(composition: SavedToolRecipe["composition"], path: readonly string[]): ReturnType<typeof strings> {
  const { data, ...rest } = composition;
  yield* strings(rest, path, "composition");
  const options = new Set((data?.tables ?? []).flatMap((table) => table.columns.flatMap((column) => column.options ?? [])));
  for (const found of strings(data, [...path, "data"], "data", true)) if (!LITERALS.has(found.name) || !options.has(found.text)) yield found;
}

/** Values of the rows a tool was made from, folded so that case, spacing and accents written another way still match. */
export class RowValues {
  readonly #values = new Set<string>();
  readonly #long: string[] = [];
  readonly #names = new NamedInRows();

  add(rows: readonly SavedToolRow[]): void {
    this.#names.add(rows);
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

  /** The same question for a column's name in code, where "An Phú" is written `an_phu`. */
  traceName(key: string): SavedToolWord["trace"] {
    return this.#names.trace(key);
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

/** A column's name as code writes one, which is all a filter can name. Anything else is a heading somebody wrote to be read. */
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/u;

/**
 * Every word a person can read on the tool, in the order they meet it. Its name is asked for apart, so it is not here.
 *
 * With `headings`, also what the tool still calls its columns under another label: a heading of the first data, or a name
 * in code that says more than the label does, which is where a client's name goes unseen.
 */
export function toolWords(recipe: SavedToolRecipe, values?: RowValues, headings = true): SavedToolWord[] {
  const words: SavedToolWord[] = [];
  const add = (path: readonly string[], role: SavedToolWord["role"], text: string, trace = values?.trace(text)): void => {
    words.push({ path: pointer(path), text, role, ...(trace === undefined ? {} : { trace }) });
  };
  add(["title"], "title", recipe.title);
  for (const { path, role, text } of layoutStrings(recipe.composition, ["composition"])) if (role !== undefined) add(path, role, text);
  // What a table asks for is called what its columns are called, so those words are listed once and changed together.
  const tables = new Set((recipe.composition.tableSources ?? []).map((source) => source.ref));
  recipe.inputs.forEach((input, index) => {
    if (tables.has(`input:${input.inputId}`)) return;
    const at = ["inputs", String(index)];
    add([...at, "label"], "label", input.label);
    if (input.description !== undefined && input.description !== "") add([...at, "description"], "description", input.description);
    input.fields.forEach((field, position) => {
      add([...at, "fields", String(position), "label"], "label", field.label);
      if (!headings || field.key === field.label) return;
      const inCode = PLAIN_KEY.test(field.key);
      if (!inCode || saysMore(field.key, field.label)) add([...at, "fields", String(position), "key"], "label", field.key, inCode ? values?.traceName(field.key) : values?.trace(field.key));
    });
  });
  // Tables that read each other call a column the same, so its name in code is listed once and changed in all of them.
  const listed = new Set<string>();
  (headings ? recipe.composition.data?.tables ?? [] : []).forEach((table, index) => table.columns.forEach((column, position) => {
    if (listed.has(column.key) || !saysMore(column.key, column.label)) return;
    listed.add(column.key);
    add(["composition", "data", "tables", String(index), "columns", String(position), "key"], "label", column.key, values?.traceName(column.key));
  }));
  // A button is often named after what it was for: "Email the An Phú report".
  recipe.actions.forEach((action, index) => {
    if (!action.returns) add(["actions", String(index), "label"], "label", action.label);
  });
  return words;
}

/** Keep the draft's paths for both the person's decisions and any words they still need to review. */
export function wordsToSave(draft: SavedToolRecipe, saved: SavedToolRecipe, values: RowValues): SavedToolWord[] {
  const words = toolWords(draft, values);
  if (draft === saved) return words;
  const present = new Set(saved.composition.sections.map((section) => section.sectionId));
  const omitted: string[] = [];
  draft.composition.sections.forEach(({ sectionId }, index) => {
    if (!present.has(sectionId)) omitted.push(`/composition/sections/${String(index)}/`);
  });
  draft.actions.forEach(({ sectionId }, index) => {
    if (!present.has(sectionId)) omitted.push(`/actions/${String(index)}/`);
  });
  const visit = (node: LayoutNode, path: string): void => {
    if (!layoutSectionIds(node).some((id) => present.has(id))) omitted.push(`${path}/`);
    else if ("children" in node) node.children.forEach((child, index) => visit(child, `${path}/children/${String(index)}`));
  };
  if (draft.composition.layout !== undefined) visit(draft.composition.layout, "/composition/layout");
  return words.filter((word) => !omitted.some((prefix) => word.path.startsWith(prefix)));
}

/**
 * Text in the layout that repeats a row and is not a word anyone can edit: a setting, or a place in a part this code does
 * not know. There is no safe way to change one, so a tool that has one is not saved, and the answer names where it is.
 */
export function strayRowValues(recipe: SavedToolRecipe, values: RowValues, fieldNames: ReadonlySet<string>): string[] {
  const where = new Set<string>();
  for (const { path, name, text, role } of layoutStrings(recipe.composition, [])) {
    if (role !== undefined || fieldNames.has(text)) continue;
    // One word that is a value is the value. A sentence is searched, because a value inside one is still a value.
    if (/\s/u.test(text.trim()) ? values.trace(text) === undefined : !values.same(text)) continue;
    const section = path[0] === "sections" ? recipe.composition.sections[Number(path[1])] : undefined;
    where.add(section === undefined ? (path[0] ?? "composition") : `${section.sectionId} › ${name}`);
  }
  return [...where];
}

/** A formula that compares with an option goes on comparing with it under its new name. */
function renameOption(value: unknown, from: string, to: string, name = ""): unknown {
  if (value === from && LITERALS.has(name)) return to;
  if (Array.isArray(value)) return value.map((item) => renameOption(item, from, to, name));
  return record(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renameOption(item, from, to, key)])) : value;
}

/** The input that fills a table under the names the table has now. */
function inputsNamedByTables(recipe: SavedToolRecipe): SavedToolRecipe["inputs"] {
  const { data, tableSources = [] } = recipe.composition;
  return recipe.inputs.map((input) => {
    const table = data?.tables.find((entry) => tableSources.some((source) => source.table === entry.key && source.ref === `input:${input.inputId}`));
    if (table === undefined) return input;
    const twin = data?.tables.some((entry) => entry !== table && entry.label === table.label) === true;
    return {
      ...input, label: twin ? `${table.label} (${table.key})` : table.label,
      fields: input.fields.map((field) => ({ ...field, label: table.columns.find((column) => column.key === field.key)?.label ?? field.label })),
    };
  });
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

const HEADING = /^\/inputs\/(\d+)\/fields\/(\d+)\/key$/u;
const HEADING_OR_LABEL = /^\/inputs\/(\d+)\/fields\/(\d+)\/(?:key|label)$/u;
const COLUMN = /^\/composition\/data\/tables\/(\d+)\/columns\/(\d+)\/(key|label)$/u;

/** A name in code that a label said, once the label stops saying it: it would be the only place left that does. */
const leftBehind = (key: string, was: string, now: string): boolean => saysMore(key, now) && labelSays(was, key);

/** A name for code from a word for people: "Chi phí 2" is `chi-phi-2`. */
const plainKey = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/giu, "d").replace(/[^A-Za-z0-9]+/gu, "-").replace(/^[-\d]+|-+$/gu, "").toLowerCase().slice(0, 60) || "column";

/** The same column name wherever a setting holds it: a chart's series, a table's column, a sample row. Never in a word. */
function renameIn(value: unknown, from: string, to: string, name = ""): unknown {
  if (value === from) return Object.hasOwn(ROLES, name) ? value : to;
  if (Array.isArray(value)) return value.map((item) => renameIn(item, from, to, name));
  return record(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key === from ? to : key, renameIn(item, from, to, key)])) : value;
}

function renameField(recipe: SavedToolRecipe, inputId: string, from: string, to: string): SavedToolRecipe {
  const reading = new Set(sectionsReading(recipe, inputId));
  const same = <T extends { inputId: string }>(entry: T): boolean => entry.inputId === inputId;
  const wiring = <T extends { sectionId: string }>(rule: T): T => (reading.has(rule.sectionId)
    ? { ...rule, ...("field" in rule && rule.field === from ? { field: to } : {}), ...("steps" in rule && Array.isArray(rule.steps)
      ? { steps: rule.steps.map((step: unknown) => (record(step) && step.field === from ? { ...step, field: to } : step)) } : {}) }
    : rule);
  const { composition, sample } = recipe;
  return {
    ...recipe,
    inputs: recipe.inputs.map((input) => (same(input) ? { ...input, fields: input.fields.map((field) => (field.key === from ? { ...field, key: to } : field)) } : input)),
    composition: {
      ...composition,
      sections: composition.sections.map((section) => (reading.has(section.sectionId) ? { ...section, props: renameIn(section.props, from, to) as typeof section.props } : section)),
      ...(composition.graph === undefined ? {} : { graph: { ...composition.graph, on: composition.graph.on.map(wiring), feed: composition.graph.feed.map(wiring) } }),
    },
    fills: recipe.fills.map((fill) => (same(fill) ? { ...fill, places: Object.fromEntries(Object.entries(fill.places).map(([place, key]) => [place, key === from ? to : key])) } : fill)),
    options: recipe.options.map((choice) => (same(choice) && choice.field === from ? { ...choice, field: to } : choice)),
    ...(sample === undefined ? {} : { sample: { inputs: sample.inputs.map((entry) => (same(entry) ? { ...entry, rows: entry.rows.map((row) => renameIn(row, from, to, "row") as typeof row) } : entry)) } }),
  };
}

const freeName = (base: string, taken: ReadonlySet<string>): string => {
  let name = base;
  for (let count = 2; taken.has(name); count += 1) name = `${base}${PLAIN_KEY.test(base) ? "-" : " "}${String(count)}`;
  return name;
};

/** A column of the tables a person can change, renamed in every table that has it, in what fills them and in what shows them. */
function renameTableColumn(recipe: SavedToolRecipe, from: string, text: string): SavedToolRecipe {
  const { data, tableSources = [] } = recipe.composition;
  if (data === undefined) return recipe;
  const having = data.tables.filter((table) => table.columns.some((column) => column.key === from));
  const to = freeName(plainKey(text), new Set([ROW_ID_FIELD, ...data.tables.flatMap((table) => table.columns.map((column) => column.key)).filter((key) => key !== from)]));
  if (having.length === 0 || to === from) return recipe;
  let next = recipe;
  for (const { table, ref } of tableSources) if (having.some((entry) => entry.key === table)) next = renameField(next, ref.slice("input:".length), from, to);
  return { ...next, composition: {
    ...next.composition,
    data: renameColumn(data, from, to),
    sections: next.composition.sections.map((section) => (section.rowsFrom?.tables.some((key) => having.some((table) => table.key === key)) === true
      ? { ...section, rowsFrom: renameNamed(section.rowsFrom, from, to) } : section)),
  } };
}

/**
 * The columns a person renamed, renamed where the tool reads them too. A heading of the first data is also what a chart
 * writes in its legend and what a file would carry, so a client's name taken off the label has to go from there as well.
 */
export function renameHeadings(recipe: SavedToolRecipe, was: SavedToolRecipe, edits: readonly SavedToolWordEdit[]): SavedToolRecipe {
  const tables = new Set((was.composition.tableSources ?? []).map((source) => source.ref));
  let next = recipe;
  for (const { path, text } of edits) {
    const [, table, place, part] = COLUMN.exec(path) ?? [];
    const column = was.composition.data?.tables[Number(table)]?.columns[Number(place)];
    if (column !== undefined && (part === "key" || column.key === column.label || leftBehind(column.key, column.label, text))) {
      next = renameTableColumn(next, column.key, text);
      continue;
    }
    const [, input, position] = HEADING_OR_LABEL.exec(path) ?? [];
    const from = was.inputs[Number(input)];
    const field = from?.fields[Number(position)];
    if (from === undefined || field === undefined || tables.has(`input:${from.inputId}`) || (!HEADING.test(path) && field.key !== field.label && !(PLAIN_KEY.test(field.key) && leftBehind(field.key, field.label, text)))) continue;
    const others = new Set(next.inputs.find((entry) => entry.inputId === from.inputId)?.fields.map((entry) => entry.key).filter((key) => key !== field.key));
    const to = freeName(PLAIN_KEY.test(field.key) ? plainKey(text) : text.trim().slice(0, 60), others);
    if (to !== field.key) next = renameField(next, from.inputId, field.key, to);
  }
  return next;
}

export type WordResult = { ok: true; recipe: SavedToolRecipe } | { ok: false; path: string };

/** The recipe with the person's words in place. Only a listed word can be set, so an edit cannot reach a setting. */
export function editWords(recipe: SavedToolRecipe, edits: readonly SavedToolWordEdit[]): WordResult {
  if (edits.length === 0) return { ok: true, recipe };
  const next = structuredClone(recipe);
  const before = new Map(toolWords(recipe).map((word) => [word.path, word.text]));
  for (const { path, text } of edits) {
    // A title or a label with nothing in it leaves a part nobody can name, on screen or to a screen reader.
    if (!before.has(path) || text === "") return { ok: false, path };
    // What a column is called where it is read changes in every such place at once (`renameHeadings`).
    if (HEADING.test(path) || (COLUMN.test(path) && path.endsWith("/key"))) continue;
    if (!setAt(next, path, text)) return { ok: false, path };
    if (/^\/composition\/data\/tables\/\d+\/columns\/\d+\/options\/\d+$/u.test(path)) {
      next.composition = { ...next.composition, data: renameOption(next.composition.data, before.get(path) ?? text, text) as NonNullable<typeof next.composition.data> };
    }
  }
  return { ok: true, recipe: { ...next, inputs: inputsNamedByTables(next) } };
}
