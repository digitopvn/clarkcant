import type { CompositionDataSpec, CompositionTable, SavedToolRow, SavedToolWord, SurfaceCompositionSpec } from "@clarkcant/contracts";

/**
 * What a column is called in code, read as words.
 *
 * A model that names a column `gia_an_phu` and labels it "Đơn giá" has put a client on the tool where the label does not
 * show it. The host cannot know which words are a client, so it shows the person every such name that says more than its
 * label and is not made of words any table uses.
 */

/** Words columns are commonly named with, in English and in Vietnamese without its marks. Anything else is shown. */
const ORDINARY = new Set((
  "id key code sku no num number index row rank order name title label text type kind group category status state note notes comment description detail details " +
  "price cost fee fare rate amount total sum subtotal tax vat discount budget value unit units currency qty quantity count percent pct ratio share weight score rating " +
  "date day days week month quarter year time start end from to due duration length hours minutes seconds created updated " +
  "place zone city country region address lat lng lon latitude longitude picture image photo url link file " +
  "stay night booking trip visit quote order invoice payment expense item items product service job task stage step phase scene room seat line part client customer supplier vendor partner person people guest member team owner " +
  "width height depth size area distance color min max avg average average per of in on at by and is has use used done active net gross " +
  // Left out where the same letters are also somebody's name: "nam", "thanh", "anh", "chi", "thu", "han".
  "ma so stt ten loai nhom hang muc trang thai ghi chu gia don tien phi thue tong cong luong ty le ngay thang gio phut bat dau ket thuc dia pho cot"
).split(" "));

/** One of these words, or several of it: a table is often called "jobs". */
const ordinary = (word: string): boolean => ORDINARY.has(word) || ORDINARY.has(word.replace(/s$/u, ""));

/** The words of a name however it joins them: `gia_an_phu`, `giaAnPhu` and "Giá An Phú" are the same three. */
export function nameWords(text: string): string[] {
  return text.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/gu, (letter) => (letter === "đ" ? "d" : "D"))
    .replace(/(?<=[\p{Ll}\d])(?=\p{Lu})/gu, " ").toLowerCase().split(/[^\p{L}]+/u).filter((word) => word !== "");
}

/** Whether a label already says everything the name in code says, so there is nothing more to show. */
export function labelSays(label: string, key: string): boolean {
  const said = nameWords(label);
  const words = nameWords(key);
  return words.join("") === said.join("") || words.every((word) => said.includes(word));
}

/** Digits as long as a phone number, an amount or an account. A year or a counter is shorter. */
const LONG_NUMBER = /\d{5,}/gu;
const inOrder = (words: readonly string[], said: readonly string[]): boolean => {
  let at = 0;
  for (const word of said) if (word === words[at]) at += 1;
  return at === words.length;
};

/**
 * Whether a name in code says something a person should see: more than its label does, and more than any table would. The
 * letters of "an_phu" also stand in "Phụ phí ăn uống", so words that only the label shares count when it has them in the
 * same order.
 */
export function saysMore(key: string, label: string): boolean {
  if ((key.match(LONG_NUMBER) ?? []).some((digits) => !label.replace(/\D/gu, "").includes(digits))) return true;
  const said = nameWords(label);
  if (nameWords(key).join("") === said.join("")) return false;
  const own = nameWords(key).filter((word) => !ordinary(word));
  return own.length > 0 && !(labelSays(label, key) && inOrder(own, said));
}

/** The text values of the first rows, as the words a name in code could have been made from. */
export class NamedInRows {
  readonly #values = new Set<string>();

  add(rows: readonly SavedToolRow[]): void {
    for (const row of rows) {
      for (const cell of Object.values(row)) {
        const joined = typeof cell === "string" && cell.length <= 80 ? nameWords(cell).join("") : "";
        if (joined.length >= 4) this.#values.add(joined);
      }
    }
  }

  trace(key: string): SavedToolWord["trace"] {
    const words = nameWords(key);
    if (this.#values.has(words.join(""))) return "same";
    const runs = words.flatMap((_, from) => words.slice(from).map((_word, more) => words.slice(from, from + more + 1).join("")));
    return runs.some((run) => this.#values.has(run)) ? "contains" : undefined;
  }
}

/** Where a formula, a total or a relation names a column. A text it compares with is not one, whatever it spells. */
const NAMES_COLUMN = new Set(["field", "fields", "by", "of", "theirs", "mine"]);
const NOT_A_COLUMN = new Set(["arrange", "mode", "tables"]);

function renamed<T>(value: T, from: string, to: string, names: (key: string) => boolean, here = false): T {
  if (typeof value === "string") return (here && value === from ? to : value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => renamed(item, from, to, names, here && typeof item === "string")) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renamed(item, from, to, names, names(key))])) as T;
}

/** Column names said directly, as a part or a role does: every setting there is one but the few that say how to lay out. */
export const renameNamed = <T>(value: T, from: string, to: string): T => renamed(value, from, to, (key) => !NOT_A_COLUMN.has(key));
const inFormulas = <T>(value: T, from: string, to: string): T => renamed(value, from, to, (key) => NAMES_COLUMN.has(key));

/** A column under another name in every table that has one called that, and in every formula, order and change that reads it. */
export function renameColumn(data: CompositionDataSpec, from: string, to: string): CompositionDataSpec {
  const name = (key: string): string => (key === from ? to : key);
  const table = (was: CompositionTable): CompositionTable => ({
    ...inFormulas(was, from, to),
    columns: was.columns.map((column) => ({ ...inFormulas(column, from, to), key: name(column.key) })),
    ...(was.rowId === undefined ? {} : { rowId: name(was.rowId) }),
    ...(was.roles === undefined ? {} : { roles: renameNamed(was.roles, from, to) }),
  });
  return { ...data, tables: data.tables.map(table), ...(data.transforms === undefined ? {} : { transforms: inFormulas(data.transforms, from, to) }) };
}

/** Words the state behind a control is commonly named with, besides those of any table. */
const STATE_WORDS = new Set("query search filter find pick picked picker choice choose chosen select selected selection current active open shown show view focus mode tab toggle text input previous last first next all".split(" "));

/**
 * A layout whose tables, state and gaps have plain names in code where theirs said more than anybody sees.
 *
 * Nobody reads these names and nothing outside the layout uses them, so there is nothing to ask: `jobs_an_phu` becomes
 * `table-1` everywhere it is named, and what the layout does stays the same.
 */
export function withPlainNames(spec: SurfaceCompositionSpec): SurfaceCompositionSpec {
  const { data, graph } = spec;
  const plain = (keys: readonly string[], base: string, says: (key: string) => boolean): Map<string, string> => {
    const free = keys.map((_, index) => `${base}${String(index + 1)}`).concat(keys.map((_, index) => `${base}${String(keys.length + index + 1)}`)).filter((name) => !keys.includes(name));
    return new Map(keys.filter(says).map((key, index) => [key, free[index] ?? key] as const));
  };
  const labels = new Map(data?.tables.map((table) => [table.key, table.label]));
  const tables = plain([...labels.keys()], "table-", (key) => saysMore(key, labels.get(key) ?? ""));
  const state = plain(Object.keys(graph?.state ?? {}), "state", (key) => (key.match(LONG_NUMBER) ?? []).length > 0 || nameWords(key).some((word) => !ordinary(word) && !STATE_WORDS.has(word)));
  const gaps = plain((data?.gaps ?? []).map((gap) => gap.id), "gap-", (id) => saysMore(id, data?.gaps?.find((gap) => gap.id === id)?.need ?? ""));
  if (tables.size + state.size + gaps.size === 0) return spec;

  const swapped = <T>(value: T, names: ReadonlyMap<string, string>, at: ReadonlySet<string>): T =>
    [...names].reduce((next, [from, to]) => renamed(next, from, to, (key) => at.has(key)), value);
  const inTables = <T>(value: T): T => swapped(swapped(value, tables, NAMES_TABLE), state, NAMES_INPUT);
  const table = (key: string): string => tables.get(key) ?? key;
  return {
    ...spec,
    ...(data === undefined ? {} : { data: { ...inTables(data), tables: data.tables.map((entry) => ({ ...inTables(entry), key: table(entry.key) })), ...(data.gaps === undefined ? {} : { gaps: data.gaps.map((gap) => ({ ...gap, id: gaps.get(gap.id) ?? gap.id })) }) } }),
    ...(spec.tableSources === undefined ? {} : { tableSources: spec.tableSources.map((source) => ({ ...source, table: table(source.table) })) }),
    ...(graph === undefined ? {} : { graph: {
      ...graph,
      state: Object.fromEntries(Object.entries(graph.state).map(([key, declared]) => [state.get(key) ?? key, declared])),
      on: swapped(graph.on, state, NAMES_STATE), feed: swapped(graph.feed, state, NAMES_STATE),
    } }),
    sections: spec.sections.map((section) => (section.rowsFrom === undefined ? section : { ...section, rowsFrom: { ...section.rowsFrom, tables: section.rowsFrom.tables.map(table) } })),
  };
}
const NAMES_TABLE = new Set(["table", "from"]);
const NAMES_INPUT = new Set(["input"]);
const NAMES_STATE = new Set(["key", "from", "previous"]);
